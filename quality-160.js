(function () {
  // Kalite SABİT 160p — asıl iş page-hook.js (m3u8 rewrite + IVS worker sarmalama).
  // v1.3.158: menü tıklama YOK (donduruyordu). Açılınca page-hook bir kez soft reload yapar.
  // Kapalıyken Worker'a hiç dokunulmaz → siyah ekran / kilit riski yok.
  const KC = (window.KickControl = window.KickControl || {});
  const CAP = 160;

  const enabled = () => KC.settings?.quality_160 === true;

  function ping() {
    const h = enabled() ? CAP : null;
    try {
      if (h) localStorage.setItem('kc_q160_on', '1');
      else {
        localStorage.removeItem('kc_q160_on');
        localStorage.setItem('kc_q160_off', '1');
      }
    } catch (_) {}
    try {
      window.postMessage(
        { source: 'kickcontrol-quality', maxHeight: h, pref: h ? String(h) : 'auto' },
        '*'
      );
    } catch (_) {}
    try {
      const bc = new BroadcastChannel('kc-smart1080');
      bc.postMessage({ enabled: !!h, maxHeight: h });
      try {
        bc.close();
      } catch (_) {}
    } catch (_) {}
  }

  function getVideo() {
    try {
      const v =
        document.querySelector('video-player video') ||
        document.querySelector('video.vjs-tech') ||
        document.querySelector('main video') ||
        document.querySelector('video');
      return v instanceof HTMLVideoElement ? v : null;
    } catch (_) {
      return null;
    }
  }

  // Açıkken video hâlâ yüksek çözünürlükteyse — sayfa başına en fazla 1 log (x311 spam önlemi)
  let heightLogged = false;
  function watchHeight() {
    if (!enabled() || heightLogged) return;
    try {
      const v = getVideo();
      if (!v || !v.videoHeight) return;
      heightLogged = true;
      if (v.videoHeight > 200) {
        if (typeof KC.elog === 'function') {
          KC.elog(
            'info',
            'quality',
            '160p açık ama videoHeight=' +
              v.videoHeight +
              ' (playlist’te ≤160 yoksa en düşük kademe; BANDWIDTH tahmini v1.3.159 — bir kez yenile)'
          );
        }
      }
    } catch (_) {}
  }

  KC.settingsReady.then(() => {
    // Reload döngüsü koruması: az önce 160p için yenilendiyse bayrağı temizle
    try {
      if (sessionStorage.getItem('kc_q160_reload') === '1') {
        sessionStorage.removeItem('kc_q160_reload');
        window.__kcQ160Reloaded = true;
      }
    } catch (_) {}

    ping();
    setTimeout(ping, 800);
    setTimeout(ping, 3000);
    setInterval(ping, 20000);
    setTimeout(watchHeight, 10000);
    setTimeout(watchHeight, 25000);

    KC.on('setting:quality_160', () => {
      heightLogged = false;
      ping();
      setTimeout(ping, 300);
      if (enabled() && typeof KC.elog === 'function') {
        KC.elog('info', 'quality', '160p açıldı — oynatıcı için sayfa bir kez yenilenecek');
      }
    });
  });
  KC.QUALITY_CAP = CAP;
})();
