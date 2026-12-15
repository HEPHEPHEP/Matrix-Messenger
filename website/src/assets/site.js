/* Matrix Messenger – Produktseite: Navigation, Einblenden beim Scrollen, Bildansicht und Kopieren. Ohne Fremdbibliotheken. */
(() => {
  'use strict';

  const doc = document.documentElement;
  doc.classList.add('js');
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Kopfzeile ---------- */
  const header = $('.site-header');
  const onScroll = () => header && header.classList.toggle('scrolled', window.scrollY > 24);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  const nav = $('#nav');
  const menuBtn = $('.menu-btn');
  const setMenu = (open) => {
    if (!nav || !menuBtn) return;
    nav.classList.toggle('open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Menü schließen' : 'Menü öffnen');
    const use = $('use', menuBtn);
    if (use) use.setAttribute('href', open ? '#i-x' : '#i-menu');
  };
  menuBtn?.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
  nav?.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

  /* aktiver Menüpunkt */
  const links = $$('#nav a[href^="#"]');
  const byId = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
  if ('IntersectionObserver' in window && links.length) {
    const seen = new Map();
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => seen.set(en.target.id, en.isIntersecting ? en.intersectionRatio : 0));
      let best = null, ratio = 0;
      seen.forEach((r, id) => { if (r > ratio) { ratio = r; best = id; } });
      links.forEach((a) => a.classList.toggle('active', best !== null && a === byId.get(best)));
    }, { rootMargin: '-35% 0px -55% 0px', threshold: [0, 0.01, 0.5, 1] });
    byId.forEach((_, id) => { const s = document.getElementById(id); if (s) io.observe(s); });
  }

  /* ---------- Einblenden beim Scrollen ---------- */
  const rv = $$('.rv');
  if (!reduced && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    rv.forEach((el) => io.observe(el));
  } else rv.forEach((el) => el.classList.add('in'));

  /* ---------- Schwebende Kacheln nur animieren, solange sie zu sehen sind ---------- */
  if ('IntersectionObserver' in window) {
    const still = new IntersectionObserver((entries) => entries.forEach((en) => en.target.classList.toggle('still', !en.isIntersecting)), { rootMargin: '60px 0px' });
    $$('.hero').forEach((el) => still.observe(el));
  }

  /* ---------- Befehle kopieren ---------- */
  $$('[data-copy]').forEach((btn) => {
    const label = $('span', btn);
    btn.addEventListener('click', async () => {
      const src = document.getElementById(btn.dataset.copy);
      if (!src || !navigator.clipboard) return;
      // Kommentare (# …) nicht mitkopieren
      const text = src.textContent.split('\n').map((l) => l.replace(/\s+#.*$/, '')).join('\n').trim() + '\n';
      try {
        await navigator.clipboard.writeText(text);
        btn.classList.add('done');
        if (label) label.textContent = 'Kopiert';
        setTimeout(() => { btn.classList.remove('done'); if (label) label.textContent = 'Kopieren'; }, 2000);
      } catch {
        if (label) label.textContent = 'Nicht möglich';
      }
    });
  });

  /* ---------- Bildansicht ---------- */
  const lb = $('#lightbox');
  if (lb && typeof lb.showModal === 'function') {
    lb.addEventListener('click', (e) => { if (e.target === lb || e.target.closest('[data-close]')) lb.close(); });
    $$('img[data-zoom]').forEach((img) => {
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', 'Vergrößern: ' + img.alt);
      const open = () => { const big = $('img', lb); big.src = img.dataset.zoom; big.alt = img.alt; lb.showModal(); };
      img.addEventListener('click', open);
      img.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
  } else $$('img[data-zoom]').forEach((img) => img.classList.remove('zoomable'));
})();
