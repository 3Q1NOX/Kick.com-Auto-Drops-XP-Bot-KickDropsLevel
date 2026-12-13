(function () {
  console.log('[Kick Drops & Level] v1.3.192 loaded');

  function isFarming() {
    try {
      const s = window.KickControl && window.KickControl.settings;
      return !!(s && (s.drops_enabled || s.level_bot || s.bg_watch || s.aggressive_presence));
    } catch (_) {
      return false;
    }
  }

  function playAllVideos() {
    try {
      const vids = document.querySelectorAll('video-player video, video.vjs-tech, main video, video');
      for (const v of vids) {
        if (!(v instanceof HTMLVideoElement)) continue;
        if (v.ended) continue;
        // paused veya boş player — v1.3.156: video.load() KALDIRILDI (IVS/MSE öldürüyordu → sekme kilitlenmesi)
        const dead = (v.readyState || 0) < 2;
        if (v.paused || dead) {
          try {
            if (window.KickControl && typeof window.KickControl.resumeVideo === 'function') {
              window.KickControl.resumeVideo(v);
            } else {
              const p = v.play();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  function pulsePresence() {
    // v1.3.156: requestIdleCallback ile ana thread’i yormadan çalıştır (yoksa setTimeout fallback)
    const run = () => {
      try {
        window.dispatchEvent(
          new MouseEvent('mousemove', {
            bubbles: true,
            clientX: 2 + (Date.now() % 7),
            clientY: 2 + (Date.now() % 5)
          })
        );
      } catch (_) {}
      try {
        const agg =
          !!(window.KickControl && window.KickControl.settings && window.KickControl.settings.aggressive_presence) &&
          !(window.KickControl && window.KickControl._aggPausedUntil && Date.now() < window.KickControl._aggPausedUntil);
        window.postMessage(
          {
            source: 'kickcontrol-activity',
            enabled: true,
            aggressive: agg
          },
          '*'
        );
      } catch (_) {}
      try {
        window.postMessage({ source: 'kickcontrol-bgwatch', enabled: true }, '*');
      } catch (_) {}
    };
    try {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(run, { timeout: 1200 });
      } else {
        setTimeout(run, 0);
      }
    } catch (_) {
      try { run(); } catch (_) {}
    }
  }

  function nudge(why) {
    if (!isFarming()) return;
    playAllVideos();
    pulsePresence();
  }

  // chrome.alarms → content
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'kc:keepalive' || msg.type === 'kc:bg-nudge' || msg.type === 'kc:keepalive-nudge') {
        try {
          nudge(msg.type);
        } catch (_) {}
      }
    });
  } catch (_) {}

  // v1.3.151: pencere alta / blur — hemen play + presence
  // (minimize veya başka uygulamaya geçince video pause oluyor)
  try {
    let lastBlurNudge = 0;
    window.addEventListener(
      'blur',
      () => {
        try {
          if (!isFarming()) return;
          const now = Date.now();
          if (now - lastBlurNudge < 3000) return;
          lastBlurNudge = now;
          // Hemen + birkaç kez daha (Kick applyRPC gecikmeli pause atabiliyor)
          nudge('blur');
          setTimeout(() => nudge('blur+2s'), 2000);
          setTimeout(() => nudge('blur+6s'), 6000);
          setTimeout(() => nudge('blur+15s'), 15000);
        } catch (_) {}
      },
      true
    );

    function emptyVideo() {
      try {
        const v =
          document.querySelector('video-player video') ||
          document.querySelector('video.vjs-tech') ||
          document.querySelector('main video') ||
          document.querySelector('video');
        if (!(v instanceof HTMLVideoElement)) return true;
        return (
          (v.readyState || 0) <= 1 &&
          !(v.buffered && v.buffered.length) &&
          (Number(v.currentTime) || 0) < 0.5
        );
      } catch (_) {
        return true;
      }
    }
    // v1.3.169: Ön plana dönüş — EMPTY'de kademeli kurtarma (play → overlay → reload)
    // Arka plana alınca Chrome MediaSource'u öldürüyor; sadece play() yetmez.
    let fgRecoverUntil = 0;
    function recoverForeground(why) {
      try {
        if (!isFarming()) return;
        const now = Date.now();
        if (now < fgRecoverUntil) return; // spam koruması
        fgRecoverUntil = now + 12000;
        playAllVideos();
        pulsePresence();
        // Kick player container'a tık — kendi recover yolunu tetikle
        try {
          const box =
            document.querySelector('video-player') ||
            document.querySelector('[class*="video-player" i]') ||
            document.querySelector('main video');
          if (box) box.click();
        } catch (_) {}
        const steps = [800, 2500, 5000, 8000];
        steps.forEach((ms, i) => {
          setTimeout(() => {
            try {
              if (!isFarming()) return;
              if (!emptyVideo()) return; // toparlandı
              playAllVideos();
              pulsePresence();
              if (i === 1) {
                try {
                  const box =
                    document.querySelector('video-player') ||
                    document.querySelector('[class*="video-player" i]');
                  if (box) box.click();
                } catch (_) {}
              }
              // Son adım: hâlâ EMPTY → soft reload (tarayıcı medyayı öldürmüş)
              if (i === steps.length - 1 && emptyVideo()) {
                console.log('[KC] foreground EMPTY after ' + why + ' → reload');
                try {
                  const key = 'kc_fg_reload';
                  const arr = JSON.parse(sessionStorage.getItem(key) || '[]').filter(
                    (x) => Date.now() - x < 10 * 60 * 1000
                  );
                  if (arr.length < 4) {
                    arr.push(Date.now());
                    sessionStorage.setItem(key, JSON.stringify(arr));
                    location.reload();
                  } else {
                    console.log('[KC] foreground EMPTY reload limit — stay');
                  }
                } catch (_) {
                  location.reload();
                }
              }
            } catch (_) {}
          }, ms);
        });
      } catch (_) {}
    }

    window.addEventListener(
      'focus',
      () => {
        try {
          if (!isFarming()) return;
          setTimeout(() => recoverForeground('focus'), 150);
        } catch (_) {}
      },
      true
    );

    document.addEventListener(
      'visibilitychange',
      () => {
        try {
          if (!isFarming()) return;
          if (document.hidden) {
            // Arka plana girince hemen ve tekrarlı play — MediaSource ölmesin
            nudge('vis-hidden');
            setTimeout(() => nudge('vis-hidden+2s'), 2000);
            setTimeout(() => nudge('vis-hidden+5s'), 5000);
            setTimeout(() => nudge('vis-hidden+12s'), 12000);
            setTimeout(() => nudge('vis-hidden+25s'), 25000);
            return;
          }
          // görünür oldu
          setTimeout(() => recoverForeground('visible'), 200);
        } catch (_) {}
      },
      true
    );

    // Page Lifecycle: tarayıcı sekmeyi "freeze" etmeden önce
    document.addEventListener(
      'freeze',
      () => {
        try {
          if (isFarming()) nudge('freeze');
        } catch (_) {}
      },
      true
    );
    document.addEventListener(
      'resume',
      () => {
        try {
          if (!isFarming()) return;
          setTimeout(() => recoverForeground('resume'), 150);
        } catch (_) {}
      },
      true
    );

    // v1.3.169: gizli sekmedeyken periyodik play (Chrome timer throttle'a rağmen)
    setInterval(() => {
      try {
        if (!isFarming()) return;
        if (document.hidden || !document.hasFocus()) {
          playAllVideos();
        }
      } catch (_) {}
    }, 8000);
  } catch (_) {}

  // v1.3.151: farm açıkken hafif silent audio — Chrome/Brave arka plan throttle'ını azaltır
  // (sekme "ses çalıyor" sayılır, timer daha az yavaşlar)
  try {
    let audioCtx = null;
    let osc = null;
    let gain = null;
    let audioOn = false;

    function startSilentAudio() {
      if (audioOn || !isFarming()) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audioCtx = new AC();
        osc = audioCtx.createOscillator();
        gain = audioCtx.createGain();
        gain.gain.value = 0.00001; // neredeyse sessiz
        osc.frequency.value = 20;
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
        audioOn = true;
        // suspended ise resume dene
        if (audioCtx.state === 'suspended') {
          audioCtx.resume().catch(() => {});
        }
      } catch (_) {}
    }

    function stopSilentAudio() {
      try {
        if (osc) {
          try {
            osc.stop();
          } catch (_) {}
          osc = null;
        }
        if (audioCtx) {
          try {
            audioCtx.close();
          } catch (_) {}
          audioCtx = null;
        }
        gain = null;
        audioOn = false;
      } catch (_) {}
    }

    function syncAudio() {
      try {
        if (isFarming()) startSilentAudio();
        else stopSilentAudio();
      } catch (_) {}
    }

    // Kullanıcı jesti sonrası başlat (autoplay policy)
    const bootAudio = () => {
      syncAudio();
      try {
        window.removeEventListener('pointerdown', bootAudio, true);
        window.removeEventListener('keydown', bootAudio, true);
      } catch (_) {}
    };
    window.addEventListener('pointerdown', bootAudio, true);
    window.addEventListener('keydown', bootAudio, true);
    setTimeout(syncAudio, 5000);

    // Ayar değişince
    try {
      if (window.KickControl && window.KickControl.settingsReady) {
        window.KickControl.settingsReady.then(() => {
          syncAudio();
          ['drops_enabled', 'level_bot', 'bg_watch', 'aggressive_presence'].forEach((k) => {
            try {
              window.KickControl.on('setting:' + k, syncAudio);
            } catch (_) {}
          });
        });
      }
    } catch (_) {}

    // Periyodik: suspended kaldıysa resume
    setInterval(() => {
      try {
        if (!isFarming()) return;
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        if (!audioOn) startSilentAudio();
        // v1.3.193: ön planda stall-guard zaten play hallediyor; play sadece arka planda/blur'da
        if (document.hidden || !document.hasFocus()) playAllVideos();
      } catch (_) {}
    }, 4000); // v1.3.179: arka plan siyah ekran — daha sık play
  } catch (_) {}
})();
