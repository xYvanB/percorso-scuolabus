// Registra il service worker. Script esterno (la CSP non ammette script inline).
(function () {
  if (!('serviceWorker' in navigator)) return;
  var src = document.currentScript && document.currentScript.src;
  if (!src) return;
  var base = src.replace(/register-sw\.js(\?.*)?$/, '');
  window.addEventListener('load', function () {
    navigator.serviceWorker.register(base + 'sw.js', { scope: base }).catch(function () {});
  });
})();
