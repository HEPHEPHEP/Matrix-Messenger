/** Umfragen: Anzeige in der Zeitleiste und Dialog zum Erstellen. */
import { type FormEvent, useMemo, useState } from 'react';
import { endPoll, sendPoll, votePoll } from '../lib/actions';
import { MAX_ANSWERS, parsePoll, tallyPoll } from '../lib/polls';
import { memberName, type RoomData } from '../lib/room';
import type { Json, LocalEvent, MatrixEvent } from '../lib/types';
import { closeModal, confirmAction, errorToast, toast, useStore } from '../store';
import { ModalFrame, Spinner, Toggle } from './common';
import { Icon } from './Icon';

const NO_RELATIONS: Record<string, MatrixEvent> = {};

const people = (n: number) => (n === 1 ? '1 Person hat abgestimmt' : `${n} Personen haben abgestimmt`);

export function PollBody({ ev, content, room }: { ev: LocalEvent; content: Json; room: RoomData }) {
  const me = useStore((s) => s.session?.userId ?? '');
  const related = useStore((s) => s.timelines[room.id]?.relations.polls[ev.event_id] ?? NO_RELATIONS);
  const poll = useMemo(() => parsePoll(content), [content]);
  const result = useMemo(() => (poll ? tallyPoll(ev, poll, Object.values(related), me) : null), [ev, poll, related, me]);

  if (!poll || !result) {
    return <div className="msg-text msg-placeholder">Diese Umfrage kann nicht angezeigt werden.</div>;
  }

  const real = !ev.event_id.startsWith('~');
  const multiple = poll.maxSelections > 1;
  const voted = result.mine.length > 0;
  // Wie bei Element: eigene Stimme zuerst, dann die Ergebnisse; verdeckte Umfragen erst nach dem Ende
  const showResults = result.ended || (!poll.undisclosed && voted);
  const canVote = real && !result.ended;
  const isCreator = ev.sender === me;

  const choose = (id: string) => {
    if (!canVote) return;
    let next: string[];
    if (multiple) {
      next = result.mine.includes(id) ? result.mine.filter((a) => a !== id) : [...result.mine, id];
      if (next.length > poll.maxSelections) {
        toast(`Höchstens ${poll.maxSelections} Antworten möglich`);
        return;
      }
    } else {
      next = result.mine[0] === id ? [] : [id];
    }
    void votePoll(room.id, ev.event_id, next);
  };

  const finish = () =>
    confirmAction({
      title: 'Umfrage beenden',
      message: 'Danach kann niemand mehr abstimmen, und alle sehen das Ergebnis.',
      confirmLabel: 'Beenden',
      onConfirm: () => endPoll(room.id, ev.event_id, poll.question),
    });

  let status: string;
  if (result.ended) status = `Beendet · ${people(result.voters)}`;
  else if (poll.undisclosed) status = `${people(result.voters)} · Ergebnis nach dem Ende`;
  else if (!voted) status = `${people(result.voters)} · Ergebnis nach deiner Stimme`;
  else status = people(result.voters);

  return (
    <div className={`poll${result.ended ? ' ended' : ''}`}>
      <div className="poll-question">
        <Icon name="poll" size={16} />
        <span>{poll.question}</span>
      </div>
      <div className="poll-mode">{multiple ? `Mehrere Antworten möglich${poll.maxSelections < poll.answers.length ? ` (bis zu ${poll.maxSelections})` : ''}` : 'Eine Antwort'}</div>
      <div className="poll-answers" role={multiple ? 'group' : 'radiogroup'} aria-label={poll.question}>
        {poll.answers.map((a) => {
          const votes = result.votes[a.id];
          const chosen = result.mine.includes(a.id);
          const winner = result.ended && result.winners.includes(a.id);
          const pct = result.voters ? Math.round((votes.length / result.voters) * 100) : 0;
          const names = votes.map((id) => (id === me ? 'Du' : memberName(room, id))).join(', ');
          return (
            <button
              key={a.id}
              type="button"
              className={`poll-answer${chosen ? ' chosen' : ''}${winner ? ' winner' : ''}${multiple ? ' multi' : ''}`}
              role={multiple ? 'checkbox' : 'radio'}
              aria-checked={chosen}
              disabled={!canVote}
              onClick={() => choose(a.id)}
              title={showResults && names ? names : undefined}
            >
              {showResults && <span className="poll-bar" style={{ width: `${pct}%` }} aria-hidden="true" />}
              <span className="poll-mark" aria-hidden="true">{chosen && <Icon name="check" size={12} />}</span>
              <span className="poll-text">{a.text}</span>
              {winner && <Icon name="award" size={14} className="poll-winner-icon" />}
              {showResults && (
                <span className="poll-count">
                  {votes.length} <small>({pct} %)</small>
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="poll-footer">
        <span>{status}</span>
        {isCreator && canVote && (
          <button type="button" className="link-btn" onClick={finish}>
            Umfrage beenden
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Dialog ─────────────────────────────────────────────────────────────── */

export function CreatePollModal({ roomId }: { roomId: string }) {
  const [question, setQuestion] = useState('');
  const [answers, setAnswers] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [undisclosed, setUndisclosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const filled = answers.map((a) => a.trim()).filter(Boolean);
  const unique = new Set(filled.map((a) => a.toLowerCase())).size === filled.length;
  const ready = !!question.trim() && filled.length >= 2 && unique;

  const setAnswer = (i: number, v: string) => setAnswers((list) => list.map((a, j) => (j === i ? v : a)));
  const addAnswer = () => {
    setAnswers((list) => [...list, '']);
    // Neues Feld gleich fokussieren
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.poll-form .poll-answer-row:last-of-type input')?.focus());
  };
  const removeAnswer = (i: number) => setAnswers((list) => list.filter((_, j) => j !== i));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      closeModal();
      await sendPoll(roomId, question.trim(), filled, { multiple, undisclosed });
    } catch (err) {
      errorToast(err, 'Umfrage nicht erstellt');
    }
  };

  return (
    <ModalFrame
      title="Umfrage erstellen"
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeModal}>Abbrechen</button>
          <button className="btn btn-primary" form="create-poll" disabled={!ready || busy}>
            {busy ? <Spinner size={16} /> : 'Umfrage starten'}
          </button>
        </>
      }
    >
      <form id="create-poll" className="form poll-form" onSubmit={submit}>
        <label className="field">
          <span>Frage</span>
          <input autoFocus value={question} maxLength={340} onChange={(e) => setQuestion(e.target.value)} placeholder="z. B. Wann machen wir die Weihnachtsfeier?" />
        </label>
        <div className="field">
          <span>Antworten</span>
          {answers.map((a, i) => (
            <div key={i} className="poll-answer-row">
              <input
                value={a}
                maxLength={340}
                onChange={(e) => setAnswer(i, e.target.value)}
                placeholder={`Antwort ${i + 1}`}
                aria-label={`Antwort ${i + 1}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && i === answers.length - 1 && a.trim() && answers.length < MAX_ANSWERS) {
                    e.preventDefault();
                    addAnswer();
                  }
                }}
              />
              {answers.length > 2 && (
                <button type="button" className="icon-btn" onClick={() => removeAnswer(i)} title="Antwort entfernen" aria-label={`Antwort ${i + 1} entfernen`}>
                  <Icon name="x" size={16} />
                </button>
              )}
            </div>
          ))}
          {answers.length < MAX_ANSWERS && (
            <button type="button" className="link-btn poll-add" onClick={addAnswer}>
              <Icon name="plus" size={14} /> Antwort hinzufügen
            </button>
          )}
          {!unique && <small className="muted">Jede Antwort darf nur einmal vorkommen.</small>}
        </div>
        <Toggle checked={multiple} onChange={setMultiple} label="Mehrere Antworten erlauben" />
        <Toggle
          checked={undisclosed}
          onChange={setUndisclosed}
          label="Ergebnis erst nach dem Ende zeigen"
          hint="Bis du die Umfrage beendest, sieht niemand, wie die anderen abgestimmt haben."
        />
      </form>
    </ModalFrame>
  );
}
