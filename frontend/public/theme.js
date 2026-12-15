// Farbschema vor dem ersten Zeichnen setzen (kein weißes Aufblitzen im dunklen Modus)
(function () {
  try {
    var t = localStorage.getItem('mm.theme') || 'system';
    if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
  } catch (e) {}
})();
