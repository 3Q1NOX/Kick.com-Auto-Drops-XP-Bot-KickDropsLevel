(function () {
  'use strict';
  /**
   * v1.3.149 — Ana thread donma dedektörü (yanlış alarm düzeltmesi)
   *
   * SORUN (v1.3.148 log): drift≈58–59sn + longTasks=0 + hidden=false
   * → document.hidden spoof yüzünden arka plan throttle "donma" sanılıyordu.
   *
   * ÇÖZÜM:
   * - Gerçek arka plan: requestAnimationFrame durur (spoof edilemez)
   * - ~60sn gap + rAF yok = Chrome timer throttle, DONMA DEĞİL
   * - Gerçek donma: rAF çalışırken uzun drift VEYA Long Task API
   */
  const KC = (window.KickControl = window.KickControl || {});

  const HEART_MS = 1000;
  const WARN_MS = 2000;
  const ERR_MS = 5000;
  const CRIT_MS = 10000;
  const LONG_TASK_MIN = 150;
  const LOG_COOL_MS = 12000;
  // Chrome arka plan throttle ~1 dk; spoof yüzünden hidden=false olsa bile
  const THROTTLE_GAP_MIN = 45000; // 45sn+
  const THROTTLE_GAP_MAX = 70000; // 70sn

  let lastBeat = performance.now();
  let lastRafAt = performance.now();
  let lastLogAt = 0;
  let lastLvl = '';
  let beats = 0;
  let maxDrift = 0;
  let longTaskCount = 0;
  let longTaskMax = 0;
  let throttleHits = 0;
  let realFreezeHits = 0;

  function elog(lvl, msg) {
    try {
      if (typeof KC.elog === 'function') KC.elog(lvl, 'freeze', msg);
      else console[lvl === 'error' ? 'error' : 'warn']('[KC freeze]', msg);
    } catch (_) {}
  }

  function slug() {
    try {
      const p = location.pathname.split('/').filter(Boolean);
      return p[0] || '/';
    } catch (_) {
      return '?';
    }
  }

  function farming() {
    try {
      const s = KC.settings;
      return !!(s && (s.drops_enabled || s.level_bot || s.bg_watch || s.aggressive_presence));
    } catch (_) {
      return false;
    }
  }

  /** Spoof edilemeyen arka plan: rAF >1.5sn gelmediyse sekme gerçekten arka planda */
  function reallyBackground() {
    return performance.now() - lastRafAt > 1500;
  }

  function rafBeat() {
    lastRafAt = performance.now();
    try {
      requestAnimationFrame(rafBeat);
    } catch (_) {}
  }
  try {
    requestAnimationFrame(rafBeat);
  } catch (_) {}

  function beat() {
    const now = performance.now();
    const gap = now - lastBeat;
    lastBeat = now;
    beats++;
    if (beats < 4) return;

    const drift = gap - HEART_MS;
    if (drift > maxDrift) maxDrift = drift;
    if (drift < WARN_MS) return;

    // 1) Gerçek arka plan (rAF durmuş) → Chrome throttle; donma logu YAZMA
    if (reallyBackground()) {
      throttleHits++;
      lastBeat = performance.now();
      return;
    }

    // 2) ~60sn gap ama rAF az önce vardı / spoof: klasik timer throttle deseni
    //    longtask yoksa bu da donma değil
    if (gap >= THROTTLE_GAP_MIN && gap <= THROTTLE_GAP_MAX && longTaskCount === 0) {
      throttleHits++;
      // Nadir info (spam yok): sadece her 10. throttle
      if (throttleHits % 10 === 1) {
        elog(
          'info',
          'timer-throttle (donma değil) · gap=' +
            Math.round(gap) +
            'ms · rAF_ago=' +
            Math.round(performance.now() - lastRafAt) +
            'ms · spoof_hidden=' +
            !!document.hidden +
            ' · farm=' +
            farming() +
            ' · @' +
            slug()
        );
      }
      return;
    }

    // 3) Gerçek donma adayı: rAF canlı + anlamlı drift
    let lvl = 'warn';
    if (drift >= CRIT_MS) lvl = 'error';
    else if (drift >= ERR_MS) lvl = 'error';

    const rank = { info: 0, warn: 1, error: 2 };
    if (Date.now() - lastLogAt < LOG_COOL_MS && (rank[lvl] || 0) <= (rank[lastLvl] || 0)) return;
    lastLogAt = Date.now();
    lastLvl = lvl;
    realFreezeHits++;

    elog(
      lvl,
      'main-thread blok · drift=' +
        Math.round(drift) +
        'ms (gap=' +
        Math.round(gap) +
        'ms) · maxDrift=' +
        Math.round(maxDrift) +
        'ms · longTasks=' +
        longTaskCount +
        '(max ' +
        Math.round(longTaskMax) +
        'ms) · rAF_ago=' +
        Math.round(performance.now() - lastRafAt) +
        'ms · bg=' +
        reallyBackground() +
        ' · farm=' +
        farming() +
        ' · @' +
        slug() +
        (drift >= CRIT_MS
          ? ' · IPUCU=Chrome_Yanit_Vermiyor_riski'
          : drift >= ERR_MS
            ? ' · IPUCU=agir_JS_veya_dongu'
            : ' · IPUCU=kisa_takilma')
    );
  }

  setInterval(() => {
    try {
      beat();
    } catch (_) {}
  }, HEART_MS);

  try {
    document.addEventListener(
      'visibilitychange',
      () => {
        lastBeat = performance.now();
        lastRafAt = performance.now();
        beats = 0;
      },
      true
    );
  } catch (_) {}

  // Long Task API — gerçek JS blokları (spoof'tan etkilenmez)
  // v1.3.156: ≥1200 ms longtask → agresif presence 45 sn geçici kapat (sekme kilitlenmesi önlemi)
  try {
    if (typeof PerformanceObserver === 'function') {
      const po = new PerformanceObserver((list) => {
        try {
          if (reallyBackground()) return;
          for (const e of list.getEntries()) {
            const d = e.duration || 0;
            if (d < LONG_TASK_MIN) continue;
            longTaskCount++;
            if (d > longTaskMax) longTaskMax = d;
            if (d >= 1200) {
              const now = Date.now();
              if (now - lastLogAt < 6000) continue;
              lastLogAt = now;
              lastLvl = d >= 4000 ? 'error' : 'warn';
              realFreezeHits++;
              // Agresif presence yükü longtask üretiyorsa geçici sustur
              try {
                if (d >= 1200 && KC.settings && KC.settings.aggressive_presence) {
                  KC._aggPausedUntil = Date.now() + 45000;
                  elog(
                    'warn',
                    'longtask → agresif presence 45sn duraklatıldı · ' +
                      Math.round(d) +
                      'ms · @' +
                      slug()
                  );
                }
              } catch (_) {}
              elog(
                lastLvl,
                'longtask · ' +
                  Math.round(d) +
                  'ms · name=' +
                  (e.name || '') +
                  ' · farm=' +
                  farming() +
                  ' · @' +
                  slug() +
                  (d >= 4000 ? ' · IPUCU=Chrome_Yanit_Vermiyor_riski' : '')
              );
            }
          }
        } catch (_) {}
      });
      po.observe({ type: 'longtask', buffered: true });
    }
  } catch (_) {}

  // 5 dk özet — throttle vs gerçek ayrımı
  setInterval(() => {
    try {
      if (typeof KC.elog !== 'function') return;
      if (maxDrift < WARN_MS && longTaskCount === 0 && throttleHits === 0) {
        maxDrift = 0;
        return;
      }
      KC.elog(
        'info',
        'freeze',
        'özet · son5dk maxDrift=' +
          Math.round(maxDrift) +
          'ms · longTasks=' +
          longTaskCount +
          '(max ' +
          Math.round(longTaskMax) +
          'ms) · throttleHits=' +
          throttleHits +
          ' · realFreezeHits=' +
          realFreezeHits +
          ' · farm=' +
          farming() +
          ' · @' +
          slug()
      );
      maxDrift = 0;
      longTaskCount = 0;
      longTaskMax = 0;
      throttleHits = 0;
      realFreezeHits = 0;
    } catch (_) {}
  }, 5 * 60 * 1000);

  KC.freezeWatch = {
    reallyBackground,
    maxDrift: () => maxDrift
  };
})();
