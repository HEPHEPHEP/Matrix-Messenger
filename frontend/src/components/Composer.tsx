import { type ClipboardEvent, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatSize, plainText, sendEdit, sendFiles, sendText, stopTyping, userTyping } from '../lib/actions';
import { prepareRoomKey } from '../lib/crypto';
import { EMOJI_CATEGORIES } from '../lib/emoji-data';
import { canSendMessage, isEncrypted, memberName, members } from '../lib/room';
import * as T from '../lib/timeline';
import { getState, openModal, setDraft, setState, useStore } from '../store';
import { Avatar } from './common';
import { EmojiPickerPopover, rememberEmoji } from './EmojiPicker';
import { Icon } from './Icon';

interface Suggestion {
  key: string;
  label: string;
  detail?: string;
  insert: string;
  mention?: { name: string; userId: string };
  image?: string;
  avatar?: { mxc?: string; id: string };
}

/** Erwähnungen (angezeigter Name → Benutzer-ID) aus dem formatierten Text einer Nachricht. */
function mentionsIn(content: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof content.formatted_body !== 'string') return out;
  const doc = new DOMParser().parseFromString(content.formatted_body, 'text/html');
  for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href^="https://matrix.to/#/@"]')) {
    const name = a.textContent?.trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(a.getAttribute('href')!.slice('https://matrix.to/#/'.length).split('?')[0]);
    } catch {
      /* ungültige Adresse */
    }
  }
  return out;
}

const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export function Composer({ roomId, files, setFiles }: { roomId: string; files: File[]; setFiles: (f: File[]) => void }) {
  const room = useStore((s) => s.rooms[roomId]);
  const me = useStore((s) => s.session?.userId ?? '');
  const replyId = useStore((s) => s.replyTo[roomId]);
  const editId = useStore((s) => s.editing[roomId]);
  const tl = useStore((s) => s.timelines[roomId]);
  const prefs = useStore((s) => s.prefs);
  const customEmoji = useStore((s) => s.emoji);
  const [text, setText] = useState(() => getState().drafts[roomId] ?? '');
  const [toolbar, setToolbar] = useState(false);
  const [picker, setPicker] = useState<DOMRect | null>(null);
  const [suggest, setSuggest] = useState<{ items: Suggestion[]; index: number; start: number; end: number } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mentions = useRef<Record<string, string>>({});
  const draftBeforeEdit = useRef<string | null>(null);
  const mentionsBeforeEdit = useRef<Record<string, string>>({});

  const replyEvent = replyId ? tl?.events.find((e) => e.event_id === replyId) : undefined;
  const editEvent = editId ? tl?.events.find((e) => e.event_id === editId) : undefined;
  const encrypted = isEncrypted(room);
  const cryptoFailed = useStore((s) => s.crypto.status === 'failed');
  const allowed = canSendMessage(room, me) && !(encrypted && cryptoFailed);

  // Entwurf je Raum sichern
  useEffect(() => {
    const t = setTimeout(() => !editId && setDraft(roomId, text), 300);
    return () => clearTimeout(t);
  }, [text, roomId, editId]);

  // Bearbeiten: Text der Nachricht übernehmen, danach den alten Entwurf wiederherstellen
  useEffect(() => {
    if (editEvent && tl) {
      draftBeforeEdit.current = text;
      mentionsBeforeEdit.current = mentions.current;
      const content = T.displayContent(tl, editEvent).content;
      // Vorhandene Erwähnungen übernehmen, damit sie beim Speichern erhalten bleiben
      mentions.current = mentionsIn(content);
      setText(String(content.body ?? ''));
      requestAnimationFrame(() => {
        const el = ref.current;
        el?.focus();
        el?.setSelectionRange(el.value.length, el.value.length);
      });
    } else if (!editId && draftBeforeEdit.current !== null) {
      setText(draftBeforeEdit.current);
      mentions.current = mentionsBeforeEdit.current;
      draftBeforeEdit.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  useEffect(() => {
    if (!isTouch()) ref.current?.focus();
  }, [roomId, replyId]);

  const memberList = useMemo(() => members(room, ['join']), [room]);

  /* ── Vorschläge für @Erwähnungen und :Emojis: ───────────────────────── */
  const updateSuggestions = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const at = /(^|\s)@([^\s@]{0,30})$/.exec(before);
    if (at) {
      const q = at[2].toLowerCase();
      const items = memberList
        .filter((m) => m.userId !== me && (m.name.toLowerCase().includes(q) || m.userId.toLowerCase().includes(q)))
        .slice(0, 8)
        .map<Suggestion>((m) => ({
          key: m.userId,
          label: m.name,
          detail: m.userId,
          insert: `@${m.name} `,
          mention: { name: m.name, userId: m.userId },
          avatar: { mxc: m.avatar, id: m.userId },
        }));
      setSuggest(items.length ? { items, index: 0, start: caret - at[2].length - 1, end: caret } : null);
      return;
    }
    const colon = /(^|\s):([a-z0-9_+-]{2,30})$/i.exec(before);
    if (colon) {
      const q = colon[2].toLowerCase();
      const own = customEmoji
        .filter((e) => e.shortcode.includes(q))
        .slice(0, 5)
        .map<Suggestion>((e) => ({ key: e.id, label: `:${e.shortcode}:`, insert: `:${e.shortcode}: `, image: e.url }));
      const std = EMOJI_CATEGORIES.flatMap((c) => c.items)
        .filter(([, kw]) => kw.split(' ').some((w) => w.startsWith(q)))
        .slice(0, 8 - own.length)
        .map<Suggestion>(([e, kw]) => ({ key: e, label: e, detail: kw.split(' ').slice(0, 3).join(' '), insert: e }));
      const items = [...own, ...std];
      setSuggest(items.length ? { items, index: 0, start: caret - q.length - 1, end: caret } : null);
      return;
    }
    setSuggest(null);
  };

  const applySuggestion = (s: Suggestion) => {
    if (!suggest) return;
    const value = text.slice(0, suggest.start) + s.insert + text.slice(suggest.end);
    if (s.mention) mentions.current[s.mention.name] = s.mention.userId;
    if (!s.mention) rememberEmoji(s.insert.trim());
    setText(value);
    setSuggest(null);
    const caret = suggest.start + s.insert.length;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(caret, caret);
    });
  };

  /* ── Einfügen an der Cursorposition ─────────────────────────────────── */
  const insertAtCursor = (insert: string) => {
    const el = ref.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const value = text.slice(0, start) + insert + text.slice(end);
    setText(value);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + insert.length, start + insert.length);
    });
  };

  const wrap = (before: string, after = before, placeholder = 'Text') => {
    const el = ref.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = text.slice(start, end) || placeholder;
    const value = text.slice(0, start) + before + selected + after + text.slice(end);
    setText(value);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const prefixLines = (prefix: string) => {
    const el = ref.current;
    if (!el) return;
    const start = text.lastIndexOf('\n', el.selectionStart - 1) + 1;
    const end = el.selectionEnd;
    const block = text.slice(start, end) || '';
    const replaced = (block || 'Text').split('\n').map((l) => prefix + l).join('\n');
    setText(text.slice(0, start) + replaced + text.slice(end));
    requestAnimationFrame(() => el.focus());
  };

  const cancelMode = () => setState((s) => ({ replyTo: { ...s.replyTo, [roomId]: undefined }, editing: { ...s.editing, [roomId]: undefined } }));

  /* ── Senden ─────────────────────────────────────────────────────────── */
  const send = () => {
    const value = text.replace(/^\s*\n|\s+$/g, '');
    if (!allowed) return;
    if (editEvent) {
      const old = tl ? String(T.displayContent(tl, editEvent).content.body ?? '') : '';
      if (value && value !== old) void sendEdit(roomId, editEvent, value, mentions.current);
      // Danach den vorherigen Entwurf wiederherstellen (siehe Effekt oben)
      cancelMode();
      return;
    }
    if (files.length) {
      void sendFiles(roomId, files, value, replyId);
      setFiles([]);
    } else if (value) {
      void sendText(roomId, value, { replyTo: replyId, mentions: mentions.current });
    } else return;
    mentions.current = {};
    setText('');
    setDraft(roomId, '');
    cancelMode();
    stopTyping(roomId);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setSuggest({ ...suggest, index: (suggest.index + d + suggest.items.length) % suggest.items.length });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applySuggestion(suggest.items[suggest.index]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSuggest(null);
        return;
      }
    }
    if (e.key === 'Escape' && (replyId || editId)) {
      e.preventDefault();
      cancelMode();
      return;
    }
    if (e.key === 'ArrowUp' && !text && !editId && tl) {
      const last = [...tl.events].reverse().find(
        (ev) => ev.sender === me && ev.type === 'm.room.message' && !ev.local && !T.isRedacted(ev) &&
          ['m.text', 'm.emote'].includes(String(ev.content.msgtype)),
      );
      if (last) {
        e.preventDefault();
        setState((s) => ({ editing: { ...s.editing, [roomId]: last.event_id } }));
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      if (e.ctrlKey || e.metaKey || (prefs.enterToSend && !isTouch())) {
        e.preventDefault();
        send();
      }
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
      if (e.key === 'b') {
        e.preventDefault();
        wrap('**');
      } else if (e.key === 'i') {
        e.preventDefault();
        wrap('*');
      } else if (e.key === 'u') {
        e.preventDefault();
        wrap('~~');
      }
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(e.clipboardData.files);
    if (pasted.length) {
      e.preventDefault();
      setFiles([...files, ...pasted]);
    }
  };

  if (!room) return null;

  if (encrypted && cryptoFailed) {
    return (
      <div className="composer composer-disabled">
        <Icon name="lock" size={16} /> Dieser Raum ist Ende-zu-Ende-verschlüsselt, die Verschlüsselung ist auf diesem Gerät aber nicht verfügbar.
      </div>
    );
  }
  if (!allowed) {
    return (
      <div className="composer composer-disabled">
        <Icon name="lock" size={16} /> Du hast in diesem Raum keine Berechtigung zum Schreiben.
      </div>
    );
  }

  return (
    <div className="composer">
      {(replyEvent || editEvent) && (
        <div className="composer-mode">
          <Icon name={editEvent ? 'edit' : 'reply'} size={16} />
          <div>
            <strong>{editEvent ? 'Nachricht bearbeiten' : `Antwort an ${memberName(room, replyEvent!.sender)}`}</strong>
            {replyEvent && tl && <span>{plainText(T.displayContent(tl, replyEvent).content).slice(0, 140)}</span>}
          </div>
          <button className="icon-btn" onClick={cancelMode} aria-label="Abbrechen" title="Abbrechen (Esc)">
            <Icon name="x" size={16} />
          </button>
        </div>
      )}
      {files.length > 0 && <Attachments files={files} setFiles={setFiles} />}
      {toolbar && (
        <div className="format-bar" role="toolbar" aria-label="Formatierung">
          <button onClick={() => wrap('**')} title="Fett (Strg+B)" aria-label="Fett"><Icon name="bold" size={16} /></button>
          <button onClick={() => wrap('*')} title="Kursiv (Strg+I)" aria-label="Kursiv"><Icon name="italic" size={16} /></button>
          <button onClick={() => wrap('~~')} title="Unterstrichen (Strg+U)" aria-label="Unterstrichen"><Icon name="underline" size={16} /></button>
          <button onClick={() => wrap('`', '`', 'Code')} title="Code" aria-label="Code"><Icon name="code" size={16} /></button>
          <button onClick={() => wrap('```\n', '\n```', 'Code')} title="Codeblock" aria-label="Codeblock"><Icon name="file" size={16} /></button>
          <button onClick={() => prefixLines('> ')} title="Zitat" aria-label="Zitat"><Icon name="quote" size={16} /></button>
          <button onClick={() => prefixLines('- ')} title="Liste" aria-label="Liste"><Icon name="list" size={16} /></button>
          <button onClick={() => wrap('[', '](https://)', 'Linktext')} title="Link" aria-label="Link"><Icon name="link" size={16} /></button>
        </div>
      )}
      <div className="composer-row">
        <button className={`icon-btn${toolbar ? ' active' : ''}`} onClick={() => setToolbar((t) => !t)} title="Formatierung" aria-label="Formatierung" aria-pressed={toolbar}>
          <Icon name="bold" />
        </button>
        <button className="icon-btn" onClick={() => fileInput.current?.click()} title="Datei anhängen" aria-label="Datei anhängen" disabled={!!editId}>
          <Icon name="paperclip" />
        </button>
        <button className="icon-btn" onClick={() => openModal({ kind: 'createPoll', roomId })} title="Umfrage erstellen" aria-label="Umfrage erstellen" disabled={!!editId}>
          <Icon name="poll" />
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            setFiles([...files, ...Array.from(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <div className="composer-input">
          {suggest && (
            <ul className="suggestions" role="listbox">
              {suggest.items.map((s, i) => (
                <li key={s.key} role="option" aria-selected={i === suggest.index}>
                  <button onMouseDown={(e) => { e.preventDefault(); applySuggestion(s); }}>
                    {s.avatar && <Avatar mxc={s.avatar.mxc} name={s.label} id={s.avatar.id} size={22} />}
                    {s.image ? <img src={s.image} alt="" className="emoji-custom" /> : !s.avatar && <span className="suggest-emoji">{s.label}</span>}
                    {(s.avatar || s.image) && <span>{s.label}</span>}
                    {s.detail && <small>{s.detail}</small>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={ref}
            rows={1}
            value={text}
            placeholder={
              files.length
                ? 'Beschriftung hinzufügen …'
                : editId
                  ? 'Nachricht bearbeiten …'
                  : encrypted
                    ? 'Verschlüsselte Nachricht schreiben …'
                    : 'Nachricht schreiben …'
            }
            aria-label="Nachricht"
            onChange={(e) => {
              setText(e.target.value);
              updateSuggestions(e.target.value, e.target.selectionStart);
              userTyping(roomId, e.target.value.trim().length > 0);
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onFocus={() => encrypted && prepareRoomKey(roomId)}
            onBlur={() => setTimeout(() => setSuggest(null), 150)}
          />
        </div>
        <button className="icon-btn" onClick={(e) => setPicker(e.currentTarget.getBoundingClientRect())} title="Emoji" aria-label="Emoji einfügen">
          <Icon name="smile" />
        </button>
        <button className="send-btn" onClick={send} disabled={!text.trim() && !files.length} title="Senden" aria-label="Senden">
          <Icon name={editId ? 'check' : 'send'} />
        </button>
      </div>
      {picker && (
        <EmojiPickerPopover
          anchor={picker}
          onPick={(emoji) => {
            insertAtCursor(emoji);
            setPicker(null);
          }}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
  );
}

function Attachments({ files, setFiles }: { files: File[]; setFiles: (f: File[]) => void }) {
  const previews = useMemo(() => files.map((f) => (f.type.startsWith('image/') ? URL.createObjectURL(f) : null)), [files]);
  useEffect(() => () => previews.forEach((u) => u && URL.revokeObjectURL(u)), [previews]);
  return (
    <div className="attachments">
      {files.map((f, i) => (
        <div className="attachment" key={`${f.name}-${i}`}>
          {previews[i] ? <img src={previews[i]!} alt="" /> : <Icon name="file" size={26} />}
          <span className="attachment-name" title={f.name}>{f.name}</span>
          <small>{formatSize(f.size)}</small>
          <button className="attachment-remove" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`${f.name} entfernen`}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
