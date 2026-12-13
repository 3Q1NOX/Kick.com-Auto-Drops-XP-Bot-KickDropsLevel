(function () {
  /* Yayın sessize alınmasın + play sırasında ses tercihi.
     v1.3.124: Kick tekrar muted=true yapsa bile sık denetim + muted setter engeli + UI unmute. */
  const KC = (window.KickControl = window.KickControl || {});
  let pref = null;
  let busyUntil = 0;
  let mutedByUs = false;
  let lastVol = 0.8;
  let lastEnforce = 0;
  let mutedSetterPatched = false;

  // agresif presence açıkken de sessize izin verme (çift tarayıcıda sayılma şansı)
  const noMute = () =>
    !!(KC.settings && (KC.settings.no_mute === true || KC.settings.aggressive_presence === true));

  const hasGesture = () => {
    try {
      if (navigator.userActivation && navigator.userActivation.hasBeenActive) return true;
    } catch (_) {}
    return !!KC._userGestured;
  };

  try {
    const mark = () => { KC._userGestured = true; };
    window.addEventListener('pointerdown', mark, true);
    window.addEventListener('keydown', mark, true);
    window.addEventListener('touchstart', mark, true);
  } catch (_) {}

  function getVideo() {
    try {
      const list = [];
      document.querySelectorAll('video-player video, video.vjs-tech, main video, video').forEach((v) => {
        if (!(v instanceof HTMLVideoElement)) return;
        let w = 0, h = 0;
        try {
          const r = v.getBoundingClientRect();
          w = r.width || 0;
          h = r.height || 0;
        } catch (_) {}
        if (w < 40 && h < 40) return;
        list.push(v);
      });
      if (!list.length) return null;
      list.sort((a, b) => {
        const sc = (v) => {
          let w = 0, h = 0;
          try {
            const r = v.getBoundingClientRect();
            w = r.width || 0;
            h = r.height || 0;
          } catch (_) {}
          let s = w * h;
          if (!v.paused) s += 5e6;
          if (!v.ended) s += 1e6;
          return s;
        };
        return sc(b) - sc(a);
      });
      return list[0];
    } catch (_) {
      return null;
    }
  }

  /** Kick player UI'daki sessiz düğmesine bas (video.muted yetmezse) */
  function clickUnmuteUi() {
    try {
      const sels = [
        'button[aria-label*="n mute" i]',
        'button[aria-label*="Unmute" i]',
        'button[aria-label*="Sesi aç" i]',
        'button[aria-label*="Sessizden" i]',
        'button[aria-label*="unmute" i]',
        'button[title*="Unmute" i]',
        'button[title*="Sesi aç" i]'
      ];
      for (const sel of sels) {
        const btn = document.querySelector(sel);
        if (btn) {
          btn.click();
          return true;
        }
      }
      // muted ikonlu volume butonu (Kick controls)
      const controls = document.querySelector('[class*="z-controls"], [class*="controls"]');
      if (controls) {
        const buttons = controls.querySelectorAll('button');
        for (const b of buttons) {
          const al = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).toLowerCase();
          if (/unmute|sesi aç|unsilence|sound on/.test(al)) {
            b.click();
            return true;
          }
          // muted durumda "Mute" yazan buton aslında unmute yapar (toggle)
          if (/^mute$|sessiz|muted/.test(al) && /mute|sessiz/.test(al)) {
            // sadece açıkça "mute" (şu an sesli → sessize al) değil, muted state
            const pressed = b.getAttribute('aria-pressed');
            if (pressed === 'true' || b.className.toString().includes('muted')) {
              b.click();
              return true;
            }
          }
        }
      }
    } catch (_) {}
    return false;
  }

  function enforceUnmute(v) {
    if (!noMute()) return;
    v = v || getVideo();
    if (!v) return;
    // Otomatik oynatma politikası: jest yoksa muted=false video'yu pause eder
    if (!hasGesture()) return;
    const now = Date.now();
    if (now - lastEnforce < 120) return;
    try {
      let changed = false;
      if (v.muted) {
        v.muted = false;
        changed = true;
      }
      const vol = Number(v.volume);
      if (!(vol > 0.01)) {
        v.volume = lastVol > 0.01 ? lastVol : 0.7;
        changed = true;
      }
      if (changed) {
        lastEnforce = now;
        busyUntil = now + 350;
        mutedByUs = false;
        // UI tarafı da sessizse aç
        setTimeout(() => {
          try {
            if (v.muted || Number(v.volume) < 0.01) clickUnmuteUi();
          } catch (_) {}
        }, 80);
        try {
          if (v.paused && !v.ended && typeof KC.resumeVideo === 'function') KC.resumeVideo(v);
        } catch (_) {}
      }
    } catch (_) {}
  }

  /** muted=true yazımını engelle (no_mute açıkken) */
  function patchMutedSetter() {
    if (mutedSetterPatched) return;
    try {
      const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'muted');
      if (!desc || !desc.configurable) return;
      const origGet = desc.get;
      const origSet = desc.set;
      Object.defineProperty(HTMLMediaElement.prototype, 'muted', {
        configurable: true,
        enumerable: true,
        get: function () {
          return origGet ? origGet.call(this) : false;
        },
        set: function (val) {
          if (noMute() && val && hasGesture() && this instanceof HTMLVideoElement) {
            // Kick sessize almaya çalışıyor → reddet, false yaz
            try {
              if (origSet) origSet.call(this, false);
            } catch (_) {}
            busyUntil = Date.now() + 200;
            return;
          }
          if (origSet) origSet.call(this, val);
        }
      });
      mutedSetterPatched = true;
    } catch (_) {}
  }

  document.addEventListener(
    'volumechange',
    (e) => {
      const v = e.target;
      if (!(v instanceof HTMLVideoElement)) return;
      if (Number(v.volume) > 0.01) lastVol = Number(v.volume);
      if (Date.now() < busyUntil) return;
      if (noMute()) {
        pref = { muted: false, volume: lastVol > 0.01 ? lastVol : 0.7 };
        if (v.muted || Number(v.volume) < 0.01) {
          setTimeout(() => enforceUnmute(v), 0);
        }
      } else {
        mutedByUs = false;
        pref = { muted: !!v.muted, volume: Number(v.volume) };
      }
    },
    true
  );

  function restore(v) {
    if (!v) return;
    try {
      if (noMute()) {
        if (hasGesture()) {
          if (v.muted) v.muted = false;
          if (Number(v.volume) < 0.01) v.volume = lastVol > 0.01 ? lastVol : 0.7;
        }
        return;
      }
      if (!pref) return;
      if (!pref.muted && v.muted && hasGesture()) v.muted = false;
      if (!pref.muted && pref.volume > 0.01 && v.volume < 0.01) v.volume = pref.volume;
    } catch (_) {}
  }
  const restoreLater = (v) => [0, 200, 600, 1500].forEach((d) => setTimeout(() => restore(v), d));

  KC.resumeVideo = function (v) {
    if (!v || v.ended) return Promise.resolve(false);
    if (!v.paused) {
      if (noMute()) restore(v);
      return Promise.resolve(true);
    }
    if (!pref) pref = { muted: !!v.muted, volume: Number(v.volume) || lastVol };
    busyUntil = Date.now() + 2500;
    let p;
    try {
      p = v.play();
    } catch (_) {
      p = null;
    }
    return Promise.resolve(p).then(
      () => {
        restoreLater(v);
        return true;
      },
      (err) => {
        if (err && err.name === 'NotAllowedError') {
          // Tarayıcı sesli play engelledi — jest yoksa sessiz dene; jest varsa unmute'a zorla
          if (!hasGesture()) {
            mutedByUs = true;
            try {
              v.muted = true;
              return v.play().then(() => true, () => false);
            } catch (_) {
              return false;
            }
          }
          try {
            v.muted = false;
            if (Number(v.volume) < 0.01) v.volume = lastVol > 0.01 ? lastVol : 0.7;
            return v.play().then(
              () => {
                restoreLater(v);
                return true;
              },
              () => false
            );
          } catch (_) {
            return false;
          }
        }
        restoreLater(v);
        return false;
      }
    );
  };
  KC.safePlayVideo = KC.resumeVideo;

  const onGesture = (e) => {
    if (!e.isTrusted) return;
    KC._userGestured = true;
    if (noMute()) {
      setTimeout(() => enforceUnmute(getVideo()), 30);
      setTimeout(() => enforceUnmute(getVideo()), 200);
      setTimeout(() => enforceUnmute(getVideo()), 800);
    }
    if (mutedByUs) {
      mutedByUs = false;
      const v = getVideo();
      busyUntil = Date.now() + 800;
      try {
        if (v) {
          v.muted = false;
          if (Number(v.volume) < 0.01) v.volume = lastVol > 0.01 ? lastVol : 0.7;
        }
      } catch (_) {}
    }
  };
  window.addEventListener('pointerdown', onGesture, true);
  window.addEventListener('keydown', onGesture, true);

  // Sık gözcü — Kick hemen tekrar mute ederse yakala
  setInterval(() => {
    if (!noMute()) return;
    enforceUnmute(getVideo());
  }, 700);

  function onNoMuteSetting(on) {
    if (on) {
      patchMutedSetter();
      enforceUnmute(getVideo());
      setTimeout(() => enforceUnmute(getVideo()), 300);
    }
  }

  if (KC.on) KC.on('setting:no_mute', onNoMuteSetting);
  if (KC.settingsReady) {
    KC.settingsReady.then(() => {
      if (noMute()) patchMutedSetter();
      enforceUnmute(getVideo());
    });
  } else {
    setTimeout(() => {
      if (noMute()) patchMutedSetter();
    }, 500);
  }
})();
