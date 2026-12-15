import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';

async function boot() {
  if (import.meta.env.MODE === 'demo') {
    // Demo: Matrix-Server und Backend laufen simuliert im Browser
    const demo = await import('./demo/backend');
    await demo.install();
  } else if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('Service Worker nicht registriert', err));
    navigator.serviceWorker.addEventListener('message', (e) => {
      const data = e.data as { type?: string; url?: string } | undefined;
      if (data?.type === 'navigate' && data.url) location.hash = new URL(data.url, location.href).hash;
    });
  }
  const { App } = await import('./App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
