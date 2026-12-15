import { confirmAction } from '../store';
import { resetDemo } from './backend';
import './demo.css';

/** Hinweisleiste der Demo (wie bei den anderen Demos auf pliete.it). */
export default function DemoBar() {
  const reset = () =>
    confirmAction({
      title: 'Demo zurücksetzen',
      message: 'Alle Ihre Änderungen in der Demo werden verworfen und die Beispieldaten neu geladen.',
      confirmLabel: 'Zurücksetzen',
      danger: true,
      onConfirm: resetDemo,
    });
  return (
    <div className="demo-bar" role="region" aria-label="Hinweis zur Demo">
      <b>Demo</b>
      <span>
        Alles hier ist simuliert und läuft nur in Ihrem Browser: erfundene Personen und Nachrichten, keine echten
        Verbindungen. Probieren Sie alles aus – Ihre Änderungen sieht niemand sonst.
      </span>
      <div className="demo-actions">
        <a href="../">Zur Website</a>
        <button type="button" onClick={reset}>
          Demo zurücksetzen
        </button>
      </div>
    </div>
  );
}
