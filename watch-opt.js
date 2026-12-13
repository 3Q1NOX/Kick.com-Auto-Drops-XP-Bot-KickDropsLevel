/**
 * watch-opt.js — Yayın izlerken performans
 * - Ana videoya dokunmaz
 * - Chat animasyonlarını hafifletir (fps_boost yoksa bile CSS)
 * - Gereksiz about:blank frame script gürültüsünü azaltmaz (tarayıcı)
 * v1.3.193
 */
(function () {
  'use strict';
  try {
    const p = location.pathname || '';
    if (p === '/' || p === '') return; // homepage ayrı
    if (!/^\/[A-Za-z0-9_-]+\/?$/.test(p) && !p.includes('/')) return;
  } catch (_) { return; }

  if (window.__kcWatchOpt) return;
  window.__kcWatchOpt = true;

  // Hafif CSS: animasyonlu emote / heavy transition (fps_boost beklemeden)
  const style = document.createElement('style');
  style.id = 'kc-watch-opt';
  style.textContent = `
    /* Chat emote GIF / video animasyon yükünü azalt */
    #chatroom-messages img[src*="emote"],
    #chatroom-messages video,
    #chatroom-messages .animate-spin,
    [class*="chat"] img[src*=".gif"] {
      content-visibility: auto;
    }
    /* Hover transition maliyetini düşür (sohbet) */
    #channel-chatroom * {
      transition-duration: 0.01ms !important;
      animation-duration: 0.01ms !important;
    }
    /* Ana player'a dokunma */
    video-player, video-player * {
      transition-duration: revert !important;
      animation-duration: revert !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  console.log('[KC WatchOpt] Yayın izleme optimizasyonu aktif');
})();
