import { useMemo, useRef, useState } from 'react';
import { EMOJI_CATEGORIES } from '../lib/emoji-data';
import { useStore } from '../store';
import { Popover } from './common';
import { Icon } from './Icon';

const RECENT_KEY = 'mm.recentEmoji';

function recent(): string[] {
  try {
    return (JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]).slice(0, 24);
  } catch {
    return [];
  }
}

export function rememberEmoji(emoji: string) {
  const list = [emoji, ...recent().filter((e) => e !== emoji)].slice(0, 24);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
}

export function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const custom = useStore((s) => s.emoji);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState('recent');
  const listRef = useRef<HTMLDivElement>(null);
  const recents = useMemo(recent, []);

  const pick = (emoji: string) => {
    rememberEmoji(emoji);
    onPick(emoji);
  };

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const words = q.split(/\s+/);
    const std = EMOJI_CATEGORIES.flatMap((c) => c.items).filter(([, kw]) => words.every((w) => kw.includes(w)));
    const own = custom.filter((e) => e.shortcode.includes(q.replace(/:/g, '')));
    return { std: std.slice(0, 120).map(([e]) => e), own };
  }, [query, custom]);

  const tabs = [
    { id: 'recent', icon: '🕘', label: 'Zuletzt verwendet' },
    ...(custom.length ? [{ id: 'custom', icon: '⭐', label: 'Eigene Emojis' }] : []),
    ...EMOJI_CATEGORIES.map((c) => ({ id: c.id, icon: c.icon, label: c.label })),
  ];

  const scrollTo = (id: string) => {
    setActive(id);
    listRef.current?.querySelector(`[data-cat="${id}"]`)?.scrollIntoView({ block: 'start' });
  };

  return (
    <div className="emoji-picker">
      <div className="emoji-search">
        <Icon name="search" size={15} />
        <input autoFocus placeholder="Emoji suchen (z. B. daumen, herz)" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {!results && (
        <div className="emoji-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={active === t.id} title={t.label} onClick={() => scrollTo(t.id)}>
              {t.icon}
            </button>
          ))}
        </div>
      )}
      <div className="emoji-list" ref={listRef}>
        {results ? (
          <>
            {results.own.length > 0 && (
              <div className="emoji-grid">
                {results.own.map((e) => (
                  <button key={e.id} title={`:${e.shortcode}:`} onClick={() => pick(`:${e.shortcode}:`)}>
                    <img src={e.url} alt={`:${e.shortcode}:`} />
                  </button>
                ))}
              </div>
            )}
            <div className="emoji-grid">
              {results.std.map((e) => (
                <button key={e} onClick={() => pick(e)}>
                  {e}
                </button>
              ))}
            </div>
            {!results.std.length && !results.own.length && <p className="muted center">Nichts gefunden</p>}
          </>
        ) : (
          <>
            <h4 data-cat="recent">Zuletzt verwendet</h4>
            <div className="emoji-grid">
              {(recents.length ? recents : ['👍', '❤️', '😂', '🎉', '🙏', '😊', '👀', '✅']).map((e) => {
                const m = /^:([a-z0-9_+-]+):$/i.exec(e);
                const own = m ? custom.find((c) => c.shortcode === m[1]) : undefined;
                if (m && !own) return null;
                return (
                  <button key={e} title={e} onClick={() => pick(e)}>
                    {own ? <img src={own.url} alt={e} /> : e}
                  </button>
                );
              })}
            </div>
            {custom.length > 0 && (
              <>
                <h4 data-cat="custom">Eigene Emojis</h4>
                <div className="emoji-grid">
                  {custom.map((e) => (
                    <button key={e.id} title={`:${e.shortcode}:`} onClick={() => pick(`:${e.shortcode}:`)}>
                      <img src={e.url} alt={`:${e.shortcode}:`} loading="lazy" />
                    </button>
                  ))}
                </div>
              </>
            )}
            {EMOJI_CATEGORIES.map((cat) => (
              <div key={cat.id}>
                <h4 data-cat={cat.id}>{cat.label}</h4>
                <div className="emoji-grid">
                  {cat.items.map(([e, kw]) => (
                    <button key={e} title={kw.split(' ').slice(0, 3).join(' ')} onClick={() => pick(e)}>
                      {e}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** Emoji-Auswahl als schwebendes Fenster an einem Element (Position wird im Fenster gehalten). */
export function EmojiPickerPopover({ anchor, onPick, onClose }: { anchor: DOMRect; onPick: (e: string) => void; onClose: () => void }) {
  return (
    <Popover anchor={anchor} onClose={onClose} className="emoji-popover">
      <EmojiPicker onPick={onPick} />
    </Popover>
  );
}
