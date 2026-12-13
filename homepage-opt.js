/**
 * homepage-opt.js — Kick ana sayfa performans optimizasyonu
 * Featured preview + hover önizlemelerini durdurur.
 * Sadece pathname === '/' üzerinde çalışır.
 * v1.3.193 — SPA kanal geçişinde observer + interval teardown eklendi
 */
(function () {
  'use strict';

  function isHomepage() {
    try {
      const p = location.pathname || '';
      return p === '/' || p === '';
    } catch (_) {
      return false;
    }
  }

  if (!isHomepage()) return;
  if (window.__kcHomeOptInstalled) return;
  window.__kcHomeOptInstalled = true;

  console.log('[KC HomeOpt] Ana sayfa optimizasyonu aktif (v1.3.193)');

  function killVideo(video) {
    if (!video || !(video instanceof HTMLVideoElement)) return;
    try {
      if (video.dataset.kcHomeOpt === '1') {
        if (!video.paused) {
          video.pause();
          video.muted = true;
        }
        return;
      }
      video.pause();
      video.muted = true;
      video.volume = 0;
      video.preload = 'none';
      video.autoplay = false;
      video.removeAttribute('autoplay');
      video.dataset.kcHomeOpt = '1';

      const stop = () => {
        try {
          if (!video.paused) video.pause();
          video.muted = true;
        } catch (_) {}
      };
      video.addEventListener('play', stop, { passive: true });
      video.addEventListener('playing', stop, { passive: true });
    } catch (_) {}
  }

  function processAll() {
    if (!isHomepage()) return;
    try {
      document.querySelectorAll('video').forEach(killVideo);
    } catch (_) {}
  }

  // MutationObserver — rAF ile coalescing (CPU dostu)
  let scheduled = false;
  const obs = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      processAll();
    });
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });

  processAll();

  // İlk 15 sn agresif (carousel + lazy load)
  let n = 0;
  const iv = setInterval(() => {
    processAll();
    if (++n > 20) clearInterval(iv);
  }, 750);

  // SPA: kanal sayfasına geçince observer + interval'ı söküp bırak
  // (Kanal sayfasında chat DOM mutasyonları obs'ü sürekli tetikler → main thread blok)
  let spaLast = location.href;
  const spaObs = new MutationObserver(() => {
    try {
      if (location.href === spaLast) return;
      spaLast = location.href;
      if (isHomepage()) {
        // Ana sayfaya döndük
        window.__kcHomeOptInstalled = true;
        setTimeout(processAll, 300);
        setTimeout(processAll, 1000);
        setTimeout(processAll, 2500);
      } else {
        // Kanal sayfasına geçtik — ağır observer'ı durdur
        try { obs.disconnect(); } catch (_) {}
        try { spaObs.disconnect(); } catch (_) {}
        try { clearInterval(iv); } catch (_) {}
        window.__kcHomeOptInstalled = false; // tekrar ana sayfaya gelince yeniden kurulsun
      }
    } catch (_) {}
  });
  spaObs.observe(document, { childList: true, subtree: true });
})();
