// Riscaldamento della cache (tutte le pagine, solo in produzione).
// Dopo il primo paint legge regions.json e chiede al service worker di mettere in Cache Storage
// tutti i dataset (indirizzi .sqlite.gz + mappe .pmtiles): l'utente visita il sito e lo trova pronto,
// anche offline, senza aspettare lo scaricamento alla prima area selezionata.
// Avanzamento: il SW risponde {type:'warm', state, done, total} → evento window 'scuolabus-warm'.
(function () {
  var src = document.currentScript && document.currentScript.src;
  if (!src) return;
  var base = src.replace(/warm\.js(\?.*)?$/, '');
  var started = false;

  function emit(detail) {
    try {
      window.dispatchEvent(new CustomEvent('scuolabus-warm', { detail: detail }));
    } catch (e) {}
  }

  // Senza service worker (o se non arriva a controllare la pagina) resta la cache HTTP del browser.
  function fetchAll(urls) {
    var i = 0;
    var n = urls.length;
    if (!n) return;
    emit({ state: 'start', done: 0, total: n });
    (function next() {
      if (i >= n) {
        emit({ state: 'done', done: n, total: n });
        return;
      }
      var url = urls[i++];
      fetch(url, { priority: 'low' })
        .catch(function () {})
        .then(function () {
          emit({ state: 'progress', done: i, total: n });
          next();
        });
    })();
  }

  function waitController(ms) {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    return navigator.serviceWorker.ready
      .then(function () {
        if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
        return new Promise(function (res) {
          var t = setTimeout(function () {
            res(null);
          }, ms);
          navigator.serviceWorker.addEventListener(
            'controllerchange',
            function () {
              clearTimeout(t);
              res(navigator.serviceWorker.controller);
            },
            { once: true }
          );
        });
      })
      .catch(function () {
        return null;
      });
  }

  function start() {
    if (started) return;
    started = true;
    fetch(base + 'data/regions.json', { cache: 'no-store' })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (man) {
        var regs = (man && Array.isArray(man.regioni) ? man.regioni : []).filter(Boolean);
        var addr = [];
        var maps = [];
        regs.forEach(function (r) {
          if (r.addr) addr.push(new URL(r.addr, base).href);
          if (r.map) maps.push(new URL(r.map, base).href);
        });
        var urls = addr.concat(maps); // prima gli indici (leggeri), poi le mappe
        if (!urls.length) return;
        waitController(6000).then(function (controller) {
          if (!controller) {
            fetchAll(urls);
            return;
          }
          emit({ state: 'start', done: 0, total: urls.length });
          controller.postMessage({ type: 'warm', urls: urls });
        });
      })
      .catch(function () {});
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (ev) {
      var d = ev.data;
      if (d && d.type === 'warm') emit(d);
    });
  }
  window.addEventListener('load', function () {
    setTimeout(start, 400);
  });
})();
