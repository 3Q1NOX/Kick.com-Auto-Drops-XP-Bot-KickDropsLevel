(function () {
  const KC = (window.KickControl = window.KickControl || {});

  let botTimer = null;
  let switchCooldownUntil = 0;
  let liveCache = [];
  let liveCacheAt = 0;
  let goNextBusy = false; // goNextLive re-entrancy guard
  let tickBotBusy = false; // tickBot re-entrancy guard
  let liveFailStreak = 0; // consecutive total fetch failures (backoff)
  let liveBlockedUntil = 0;
  let consecutiveBad = 0;
  let lastLiveCheckAt = 0;
  let lastLiveCheckResult = null; // true=live, false=offline, null=unknown
  let lastLiveCheckSlug = '';
  let lastVideoTime = 0;
  let lastVideoProgressAt = 0;
  let lastVideoFrames = -1;
  let channelArrivedAt = Date.now();
  let emptyReloadTried = false;
  let statusText = 'Kapalı';
  const BAD_NEED = 7; // v1.3.187: 5→7 ticks — 7×8sn=56sn sürekli sorun olmadan geçmiyor
  const TICK_MS = 8000; // normal (patched: daha seyrek tick); aggressive presence ayrı MAIN world timer kullanır
  const STUCK_MS = 55000; // patched: 35→55 sn — daha sabırlı takılma tespiti — IVS yavaş hydrate / false video-takili
  let lastPathname = '';
  try { lastPathname = location.pathname || ''; } catch (_) {}

  function onLevelNav(reason) {
    try {
      channelArrivedAt = Date.now();
      emptyReloadTried = false;
      consecutiveBad = 0;
      lastVideoTime = 0;
      lastVideoProgressAt = 0;
      lastVideoFrames = -1;
      try { window.__kcNoVideoSince = 0; } catch (_) {}
      // Eski video dataset temizliği yeni elemanda zaten sıfır
      console.log('[KC] level-bot nav reset', reason || 'path');
    } catch (_) {}
  }

  try {
    setInterval(() => {
      try {
        const p = location.pathname || '';
        if (p !== lastPathname) {
          const prevPath = lastPathname;
          lastPathname = p;
          // v1.3.178: eklenti dışı (Kick raid/host yönlendirmesi veya tıklama) kanal değişimini günlüğe yaz
          try {
            if (typeof KC.elog === 'function') {
              KC.elog('info', 'switch', 'SAYFA İÇİ GEÇİŞ (eklenti değil — Kick raid/host veya tıklama) ' +
                (prevPath || '?') + ' → ' + p);
              KC.elogFlush && KC.elogFlush();
            }
          } catch (_) {}
          onLevelNav('spa-path');
        }
      } catch (_) {}
    }, 1000);
    window.addEventListener('popstate', () => onLevelNav('popstate'));
  } catch (_) {}

  // ── Keep tab "active" so Kick still awards watch level XP ──
  (function keepAwake() {
    // v1.3.143: sadece gerçek farm (drops/level) açıkken spoof — bg_watch tek başına siteyi donduruyordu
    function farmingActive() {
      return !!(
        KC.settings?.level_bot ||
        KC.settings?.drops_enabled ||
        KC.settings?.aggressive_presence
      );
    }

    // Hafif visibility okuma spoof — event ENGELLEME YOK, hasFocus override YOK
    function forceVisible() {
      if (!farmingActive()) return;
      try {
        const targets = [
          [Document.prototype, 'hidden', false],
          [Document.prototype, 'visibilityState', 'visible'],
          [document, 'hidden', false],
          [document, 'visibilityState', 'visible']
        ];
        for (const [obj, prop, val] of targets) {
          try {
            const d = Object.getOwnPropertyDescriptor(obj, prop);
            if (!d || d.configurable) {
              Object.defineProperty(obj, prop, {
                configurable: true,
                enumerable: true,
                get: () => val
              });
            }
          } catch (_) {}
        }
      } catch (_) {}
      // hasFocus / blur / visibilitychange'e DOKUNMA — Kick UI odak ve tıklama için bunlara ihtiyaç duyuyor
    }

    // Farm açıkken sadece property spoof (event engeli yok)
    setTimeout(forceVisible, 2000);
    setTimeout(forceVisible, 8000);

    try {
      document.addEventListener(
        'visibilitychange',
        () => {
          if (!farmingActive()) return;
          forceVisible();
        },
        true
      );
    } catch (_) {}
    // blur dinleyicisi KALDIRILDI (stopImmediatePropagation siteyi donduruyordu)

    // Edge/Chrome: unmute without user gesture pauses the video
    let _userGestured = false;
    function markUserGesture() {
      _userGestured = true;
    }
    try {
      const mark = (e) => {
        if (e && e.isTrusted) markUserGesture();
      };
      window.addEventListener('pointerdown', mark, true);
      window.addEventListener('keydown', mark, true);
      window.addEventListener('touchstart', mark, true);
    } catch (_) {}

    function canUnmute() {
      try {
        if (_userGestured) return true;
        if (navigator.userActivation && navigator.userActivation.hasBeenActive) return true;
      } catch (_) {}
      return false;
    }

    function safePlay(v) {
      if (!v || v.ended) return;
      // Ses tercihini koruyan ortak oynatıcı (audio-guard.js): reddedilen play() artık videoyu sessize ALMAZ
      if (typeof KC.resumeVideo === 'function') {
        if (v.paused) KC.resumeVideo(v);
        return;
      }
      try {
        if (v.paused) {
          const p = v.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } catch (_) {}
    }

    function nudgePlayer() {
      try {
        const v =
          document.querySelector('video-player video') ||
          document.querySelector('video.vjs-tech') ||
          document.querySelector('main video') ||
          document.querySelector('video[src], video');
        if (!(v instanceof HTMLVideoElement)) return;
        safePlay(v);
      } catch (_) {}
    }
    try { if (!KC.safePlayVideo) KC.safePlayVideo = safePlay; } catch (_) {}

    // Human-like presence: move/scroll/hover — NEVER real .click() on UI
    let _mx = 120 + Math.random() * 200;
    let _my = 100 + Math.random() * 150;
    let _scrollTick = 0;

    function fireMouse(type, x, y, target) {
      try {
        const opts = {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: Math.round(x),
          clientY: Math.round(y),
          screenX: Math.round(x),
          screenY: Math.round(y),
          buttons: 0,
          button: 0
        };
        const ev = new MouseEvent(type, opts);
        (target || document).dispatchEvent(ev);
        window.dispatchEvent(new MouseEvent(type, opts));
      } catch (_) {}
      try {
        const pev = new PointerEvent(
          type === 'mousemove' ? 'pointermove' : type === 'mouseover' ? 'pointerover' : 'pointermove',
          {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: Math.round(x),
            clientY: Math.round(y),
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true
          }
        );
        (target || document).dispatchEvent(pev);
      } catch (_) {}
    }

    function safeVideoTarget() {
      try {
        return (
          document.getElementById('video-player') ||
          document.querySelector('video#video-player, video[src], video') ||
          document.body
        );
      } catch (_) {
        return document.body;
      }
    }

    let _lastUserAt = 0;
    try {
      const onUser = (e) => {
        if (e && e.isTrusted) _lastUserAt = Date.now();
      };
      ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach((ev) => {
        window.addEventListener(ev, onUser, { capture: true, passive: true });
      });
    } catch (_) {}

    function botsFarming() {
      // Heavy sim only when actual farm bots are on — not mere anti_stuck alone
      return !!(KC.settings?.level_bot || KC.settings?.drops_enabled);
    }

    function userIsActive() {
      // User watched / moved in last 45s → don't interfere
      return Date.now() - _lastUserAt < 45000;
    }

    function synthActivity() {
      if (!farmingActive()) return;
      // Never fight the user while they are watching
      if (userIsActive()) return;
      // Full presence sim only with level/drops bots
      if (!botsFarming() && !KC.settings?.bg_watch) return;
      // When only bg_watch (no bots): skip mouse/scroll — nudgePlayer is enough
      if (!botsFarming()) {
        nudgePlayer();
        return;
      }

      // Smooth random walk over video area (not near edges / buttons)
      const w = Math.max(320, window.innerWidth || 800);
      const h = Math.max(240, window.innerHeight || 600);
      const tx = 80 + Math.random() * Math.min(w * 0.55, 700);
      const ty = 60 + Math.random() * Math.min(h * 0.45, 420);
      // interpolate a few steps so it looks like movement, not teleport
      const steps = 2 + Math.floor(Math.random() * 3);
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const x = _mx + (tx - _mx) * t;
        const y = _my + (ty - _my) * t;
        fireMouse('mousemove', x, y, safeVideoTarget());
      }
      _mx = tx;
      _my = ty;

      // Occasional hover over video only (no click)
      if (Math.random() < 0.35) {
        const v = safeVideoTarget();
        fireMouse('mouseover', _mx, _my, v);
        fireMouse('mouseenter', _mx, _my, v);
      }

      // v1.3.153: scroll/focus/Shift pulse kaldırıldı (odak çalma + layout yükü; page-hook zaten presence üretiyor)

      nudgePlayer();
    }

    // Variable cadence ~6–10s so pattern is less robotic
    function scheduleActivity() {
      if (!farmingActive()) {
        setTimeout(scheduleActivity, 10000);
        return;
      }
      synthActivity();
      const next = 6000 + Math.floor(Math.random() * 4000);
      setTimeout(scheduleActivity, next);
    }
    scheduleActivity();

    // Extra player health check — sadece farm açıkken
    setInterval(() => {
      if (!farmingActive()) return;
      nudgePlayer();
    }, 12000);
    // Re-assert visibility — sadece farm açıkken
    setInterval(() => {
      if (!farmingActive()) return;
      forceVisible();
    }, 30000);

    // Initial kick
    setTimeout(synthActivity, 1500);
    setTimeout(nudgePlayer, 2500);
  })();

  function setStatus(msg) {
    try {
      if (typeof msg === 'string' && KC.t && /^[a-z0-9_]+$/i.test(msg)) {
        const tr = KC.t(msg);
        if (tr) msg = tr;
      }
    } catch (_) {}
    statusText = msg;
    try {
      KC.emit('bot:status', msg);
    } catch (_) {}
    try {
      const el = document.getElementById('kc-lhud-status');
      if (el) el.textContent = msg || '';
    } catch (_) {}
  }

  function currentSlug() {
    try {
      const p = location.pathname.split('/').filter(Boolean);
      if (
        p.length === 1 &&
        !/^(categories|category|video|videos|browse|search|following|dashboard|settings|login|signup|community|clips)$/i.test(
          p[0]
        )
      ) {
        return p[0].toLowerCase();
      }
    } catch (_) {}
    return '';
  }

  function getVideo() {
    // v1.3.178: sayfada birden fazla <video> olabilir (reklam/önizleme/gizli IVS kopyası).
    // Eskiden İLK eşleşen alınıyordu → oynayan yayın yerine boş/duran video izleniyor,
    // yayın akarken "video-takili" sanılıp kanal değiştiriliyordu. Artık en iyi aday seçiliyor.
    try {
      const seen = new Set();
      const list = [];
      document.querySelectorAll('video-player video, video.vjs-tech, main video, video').forEach((v) => {
        if (!(v instanceof HTMLVideoElement) || seen.has(v)) return;
        seen.add(v);
        list.push(v);
      });
      if (!list.length) return null;
      if (list.length === 1) return list[0];
      const sc = (v) => {
        let w = 0, h = 0;
        try { const r = v.getBoundingClientRect(); w = r.width || 0; h = r.height || 0; } catch (_) {}
        let s = Math.min(w * h, 4e6);
        if (w >= 80 || h >= 80) s += 2e7;
        if (!v.ended) s += 1e7;
        if (!v.paused) s += 5e6;
        s += (v.readyState || 0) * 1e6;
        if ((v.videoWidth || 0) > 0) s += 2e6;
        if ((Number(v.currentTime) || 0) > 0.5) s += 1e5;
        return s;
      };
      list.sort((x, y) => sc(y) - sc(x));
      return list[0];
    } catch (_) {
      return null;
    }
  }

  /** Media is actually advancing — canlı IVS'te currentTime yavaş artabilir / edge'de reset olabilir */
  function hasBuffer(v) {
    try {
      const b = v.buffered;
      if (b && b.length) {
        const end = b.end(b.length - 1);
        const t = Number(v.currentTime) || 0;
        if (end > t + 0.15) return true;
        if (end > 0.3) return true;
      }
    } catch (_) {}
    return false;
  }

  function isVideoHealthy() {
    const v = getVideo();
    if (!v) return false;
    const now = Date.now();
    const t = Number(v.currentTime) || 0;
    const rs = v.readyState || 0;
    let frames = -1;
    try {
      const q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality();
      if (q) frames = q.totalVideoFrames | 0;
    } catch (_) {}
    const framesAdvanced = frames >= 0 && lastVideoFrames >= 0 && frames > lastVideoFrames;
    if (frames >= 0) lastVideoFrames = frames;

    // v1.3.170: küçük currentTime artışı da say (0.12) — IVS live edge 0.004'ten yavaş ilerler
    const timeAdvanced = t > lastVideoTime + 0.12 || (lastVideoTime > 0 && Math.abs(t - lastVideoTime) > 0.12);
    if (timeAdvanced || framesAdvanced) {
      lastVideoTime = t;
      lastVideoProgressAt = now;
      return true;
    }
    // Oynuyor + tampon veya enough data → sağlıklı (currentTime takılsa bile)
    if (!v.paused && !v.ended && (rs >= 3 || (rs >= 2 && hasBuffer(v)))) {
      lastVideoProgressAt = now;
      lastVideoTime = t;
      return true;
    }
    // Grace: son ilerlemeden 25 sn
    if (lastVideoProgressAt && now - lastVideoProgressAt < 25000) {
      return !v.ended && (rs >= 2 || !v.paused || hasBuffer(v));
    }
    // İlk açılış: oynuyor + readyState≥2 → 40 sn izin (IVS hydrate yavaş olabiliyor)
    if (!lastVideoProgressAt && !v.paused && !v.ended && rs >= 2) {
      if (!v.dataset.kcHealthGrace) v.dataset.kcHealthGrace = String(now);
      if (now - Number(v.dataset.kcHealthGrace) < 40000) return true;
      return false;
    }
    // Tampon var, paused değil → yükleniyor say
    if (!v.paused && !v.ended && hasBuffer(v)) {
      lastVideoProgressAt = now;
      return true;
    }
    return false;
  }

  function isVideoStuck() {
    const v = getVideo();
    if (!v) return true;
    if (v.ended) return true;
    const now = Date.now();
    const rs = v.readyState || 0;
    // v1.3.170: yeni video 30 sn takılı sayma
    const seenAt = v.dataset?.kcSeenAt ? Number(v.dataset.kcSeenAt) : now;
    if (now - seenAt < 30000) return false;
    // Oynuyor + tampon/data varsa ASLA takılı sayma
    if (!v.paused && !v.ended && (rs >= 3 || (rs >= 2 && hasBuffer(v)))) return false;
    if (!v.paused && hasBuffer(v)) return false;
    // Never seen progress
    if (!lastVideoProgressAt) {
      return now - seenAt > Math.max(STUCK_MS, 45000);
    }
    return now - lastVideoProgressAt > STUCK_MS;
  }

  function pageSaysOffline() {
    // v1.3.177: video gerçekten oynuyorsa sayfa çevrimdışı olamaz (sohbet/başlık metni yanıltıyordu)
    if (videoPlayingNow()) return false;
    try {
      // Normalize Turkish I/İ variants for matching
      const norm = (s) =>
        String(s || '')
          .toLowerCase()
          .replace(/ı/g, 'i')
          .replace(/İ/g, 'i')
          .replace(/I/g, 'i')
          .replace(/\s+/g, ' ')
          .trim();
      const offlineRe = /\b(offline|cevrim\s*disi|host\s*is\s*offline|channel\s*is\s*offline)\b/i;

      // Banner / badge text (Kick shows "ÇEVRİM DIŞI")
      // v1.3.129: sol menüdeki "Takip Edilen Kanallar" listesinde başka kanallar için "Çevrimdışı" yazar —
      // bunlar bu yayını offline saymamalı: sadece ana içerikte (main) ara, yan menü/nav/aside hariç.
      const SIDE = 'aside, nav, [class*="sidebar" i], [id*="sidebar" i], [data-testid*="sidebar" i], [class*="following" i], [class*="recommended" i], #channel-chatroom, #chatroom, [id*="chat" i], [class*="chat" i], [data-testid*="chat" i]';
      const root = document.querySelector('main') || document.body;
      const tight = root.querySelectorAll(
        '[class*="offline" i], [data-testid*="offline" i], [class*="Offline" i], [class*="badge" i], span, div, p, h1, h2, h3'
      );
      let checked = 0;
      for (const el of tight) {
        if (checked++ > 80) break;
        try { if (el.closest(SIDE)) continue; } catch (_) {}
        const raw = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (!raw || raw.length > 120) continue;
        if (offlineRe.test(norm(raw))) return true;
      }
      // Visible main area sample (yan menü hariç)
      let mainText = '';
      try {
        const clone = root.cloneNode(true);
        clone.querySelectorAll(SIDE).forEach((n) => n.remove());
        mainText = clone.innerText || clone.textContent || '';
      } catch (_) { mainText = root.innerText || ''; }
      const bodySlice = norm(String(mainText).slice(0, 6000));
      if (offlineRe.test(bodySlice)) return true;
      // v1.3.173: Kick offline sayfasında "Son canlı yayın: X gün önce" / "Last live:" metni bulunur
      if (/son\s+canl[iı]\s+yay[iı]n|last\s+live\s*:/i.test(bodySlice)) return true;
      // v1.3.173: video-player alanında "offline" class'lı bir öğe varsa (Kick offline overlay)
      try {
        const playerRoot = document.querySelector('#video-holder, video-player, [class*="player" i]');
        if (playerRoot) {
          const offEl = playerRoot.querySelector('[class*="offline" i], [data-testid*="offline" i]');
          if (offEl) return true;
        }
      } catch (_) {}
      // No live video player + offline-looking empty state
      const v = getVideo();
      if (!v || v.ended || (v.readyState < 2 && v.paused)) {
        if (/cevrim\s*disi|offline|son\s+canl[iı]/.test(bodySlice)) return true;
      }
    } catch (_) {}
    return false;
  }

  /**
   * live = healthy progressive video
   * bad  = offline UI / no video / stuck
   */
  function getWatchState() {
    const slug = currentSlug();
    if (!slug) return { ok: false, reason: 'kanal-degil', slug: '' };

    // v1.3.171: arka planda bad-tick biriktirme — Chrome timer throttle false stuck üretir
    try {
      if (document.hidden) {
        return { ok: true, reason: 'bg-pause', slug };
      }
    } catch (_) {}

    const v = getVideo();
    if (v && !v.dataset.kcSeenAt) v.dataset.kcSeenAt = String(Date.now());
    // Video elemanı değiştiyse seen sıfırla
    try {
      if (v && window.__kcLastVideoEl && window.__kcLastVideoEl !== v) {
        v.dataset.kcSeenAt = String(Date.now());
        lastVideoTime = 0;
        lastVideoProgressAt = 0;
        lastVideoFrames = -1;
      }
      window.__kcLastVideoEl = v;
    } catch (_) {}

    if (pageSaysOffline()) return { ok: false, reason: 'offline-ui', slug };

    if (isVideoHealthy()) return { ok: true, reason: 'video-ok', slug };

    // Player yok — yükleme grace 20 sn
    if (!v) {
      try {
        if (!window.__kcNoVideoSince) window.__kcNoVideoSince = Date.now();
        if (Date.now() - window.__kcNoVideoSince < 20000) {
          return { ok: true, reason: 'player-yukleniyor', slug };
        }
      } catch (_) {}
      return { ok: false, reason: 'video-yok', slug };
    }
    try { window.__kcNoVideoSince = 0; } catch (_) {}

    const rs = v.readyState || 0;
    const seenMs = Date.now() - Number(v.dataset.kcSeenAt || Date.now());

    // v1.3.171: oynuyor veya tampon var → yükleniyor/ok (stuck değil)
    if (!v.ended && (!v.paused || hasBuffer(v))) {
      if (rs >= 2 || hasBuffer(v) || seenMs < 45000) {
        return { ok: true, reason: rs >= 2 || hasBuffer(v) ? 'video-ok' : 'player-yukleniyor', slug };
      }
    }

    // Yeni video / düşük readyState — 45 sn grace
    if (seenMs < 45000 && rs < 2) {
      return { ok: true, reason: 'player-yukleniyor', slug };
    }

    if (isVideoStuck()) return { ok: false, reason: 'video-takili', slug };

    if (v.paused || rs < 2) return { ok: false, reason: 'video-durdu', slug };

    return { ok: true, reason: 'buffer', slug };
  }

  /** fetch with hard timeout so a hung request can never freeze the bot loop */
  async function fetchTimeout(url, opts, ms) {
    if (KC.netFetch) return KC.netFetch(url, opts, ms || 6000);
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 6000);
    try {
      return await fetch(url, Object.assign({}, opts, { signal: ctl.signal }));
    } finally {
      clearTimeout(t);
    }
  }

  async function fetchLives() {
    // Cache: array of { slug, viewers }
    if (Date.now() - liveCacheAt < 60000 && liveCache.length >= 3) return liveCache; // patched: live cache 25→60sn
    // Backoff: son denemeler tamamen başarısızsa bir süre ağa gitme, eski listeyi kullan
    if (Date.now() < liveBlockedUntil && liveCache.length) return liveCache;
    const bySlug = new Map(); // slug -> max viewers

    function addSlug(slug, viewers) {
      if (!slug || typeof slug !== 'string') return;
      slug = String(slug).toLowerCase().trim();
      if (slug.length > 30 && /[0-9a-f]{8}-/.test(slug)) return;
      if (slug.length < 2 || slug.length > 28) return;
      if (
        /^(categories|category|video|videos|browse|search|dashboard|settings|login|signup|following|community|clips)$/.test(
          slug
        )
      )
        return;
      const v = Math.max(0, Number(viewers) || 0);
      const prev = bySlug.get(slug);
      if (prev == null || v > prev) bySlug.set(slug, v);
    }

    const urls = [
      // v1.3.175: web.kick önce (daha stabil), sonra stream endpointleri
      'https://web.kick.com/api/v1/livestreams?limit=40&sort=viewer_count_desc',
      'https://web.kick.com/api/v1/livestreams?limit=30',
      'https://kick.com/stream/livestreams/en?limit=40&sort=desc',
      'https://kick.com/stream/livestreams/tr?limit=30&sort=desc',
      'https://kick.com/stream/livestreams/en?limit=40',
      'https://kick.com/stream/livestreams/tr?limit=30',
      'https://kick.com/stream/livestreams/en?page=2&limit=25&sort=desc',
      'https://kick.com/stream/livestreams/es?limit=20&sort=desc',
      'https://kick.com/api/v1/livestreams?limit=30'
    ];

    let anyOk = false;
    function ingest(json) {
      // stream API: { data: [...] } | web.kick: { data: { livestreams: [...] } }
      let arr = [];
      if (Array.isArray(json?.data?.livestreams)) arr = json.data.livestreams;
      else if (Array.isArray(json?.data)) arr = json.data;
      else if (Array.isArray(json?.livestreams)) arr = json.livestreams;
      else if (Array.isArray(json)) arr = json;
      for (const item of arr) {
        if (item?.is_live === false) continue;
        const rawSlug = item?.slug;
        // Kick stream API: top-level slug is often session id — prefer channel
        const s =
          item?.channel?.slug ||
          item?.channel?.user?.username ||
          item?.user?.username ||
          item?.broadcaster_user?.username ||
          (rawSlug &&
          !/^[0-9a-f]{8}-/i.test(String(rawSlug)) &&
          String(rawSlug).length < 40
            ? rawSlug
            : null);
        const viewers =
          item?.viewer_count ??
          item?.viewers ??
          item?.channel?.viewer_count ??
          0;
        addSlug(s, viewers);
      }
    }
    async function one(url) {
      try {
        const res = await fetchTimeout(
          url,
          {
            credentials: 'include',
            headers: {
              Accept: 'application/json',
              'x-app-platform': 'web',
              'X-Client-Token':
                'e1393935a959b4020a4491574f6490129f678acdaa92760471263db43487f823'
            },
            cache: 'no-store'
          },
          6000
        );
        if (!res.ok) return;
        ingest(await res.json());
        anyOk = true;
      } catch (e) {
        KCwarn('[KC] live fetch fail', url, e && e.name === 'AbortError' ? 'timeout' : e);
      }
    }

    // 1. dalga: ilk 3 URL aynı anda (en yavaşı 6 sn ile sınırlı)
    await Promise.all(urls.slice(0, 3).map(one));
    // 2. dalga: yeterli kanal yoksa kalanları sırayla dene
    for (const url of urls.slice(3)) {
      if (bySlug.size >= 15) break;
      await one(url);
    }

    // Sidebar / following DOM fallback (viewers unknown → 0) — sadece API az sonuç verdiyse
    try {
      if (bySlug.size < 5) document.querySelectorAll('a[href^="/"]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const parts = href.split('/').filter(Boolean);
        if (parts.length !== 1) return;
        const s = parts[0].toLowerCase();
        if (
          /^(categories|category|video|videos|browse|search|dashboard|settings|login|signup|following|community|clips)$/.test(
            s
          )
        )
          return;
        const row = a.closest('div, li') || a.parentElement || a;
        const txt = (row.textContent || '').toLowerCase();
        if (txt.includes('offline') || txt.includes('çevrim')) return;
        if (/\blive\b|\d/.test(txt) || a.querySelector('img, [class*="live" i]')) {
          // try parse viewer count from row text
          let vc = 0;
          const m = (row.textContent || '').match(/(\d[\d.,]*)\s*(k|b)?/i);
          if (m) {
            let n = parseFloat(m[1].replace(',', '.'));
            if (/k/i.test(m[2] || '')) n *= 1000;
            if (/b/i.test(m[2] || '')) n *= 1000000;
            if (!isNaN(n)) vc = Math.floor(n);
          }
          addSlug(s, vc);
        }
      });
    } catch (_) {}

    const fresh = [...bySlug.entries()]
      .map(([slug, viewers]) => ({ slug, viewers }))
      .sort((a, b) => b.viewers - a.viewers);
    if (anyOk && fresh.length) {
      liveFailStreak = 0;
      liveBlockedUntil = 0;
      liveCache = fresh;
      liveCacheAt = Date.now();
    } else {
      // başarısız: iyi eski listeyi silme, üstel bekleme uygula (15s → 30s → 60s … max 2dk)
      liveFailStreak++;
      liveBlockedUntil = Date.now() + Math.min(120000, 15000 * Math.pow(2, liveFailStreak - 1));
      if (!liveCache.length) liveCache = fresh;
      KCwarn('[KC] live list refresh failed, backoff', liveFailStreak);
    }
    console.log(
      '[KC] live cache',
      liveCache.length,
      liveCache.slice(0, 8).map((x) => x.slug + ':' + x.viewers)
    );
    return liveCache;
  }

  /** Optional: confirm channel is still live before navigating
   * v1.3.177: uç noktaya özel ayrıştırma.
   *  - /api/v2/channels/{slug}/livestream → canlı: {data:{id,...}} · çevrimdışı: {data:null}
   *  - /api/v2/channels/{slug}            → {id, livestream: null | {is_live:true,...}}
   * Eski sürüm kanal nesnesinin kendi "id" alanını yayın sanıyordu (çevrimdışı = true),
   * "data:null" durumunu da belirsiz sayıyordu.
   */
  async function isSlugLive(slug) {
    if (!slug) return null;
    const headers = {
      Accept: 'application/json',
      'x-app-platform': 'web',
      'X-Client-Token':
        'e1393935a959b4020a4491574f6490129f678acdaa92760471263db43487f823'
    };
    const getJson = async (url) => {
      try {
        const res = await fetchTimeout(
          url,
          { credentials: 'include', headers, cache: 'no-store' },
          4000
        );
        if (!res.ok) return undefined; // 403/429/5xx → bilinmiyor
        return await res.json();
      } catch (_) {
        return undefined;
      }
    };
    const s = encodeURIComponent(slug);

    // 1) Kanal nesnesi — en güvenilir kaynak (livestream alanı açıkça null/obje)
    const ch = await getJson('https://kick.com/api/v2/channels/' + s);
    if (ch && typeof ch === 'object' && (ch.id || ch.slug || 'livestream' in ch)) {
      const ls = ch.livestream;
      if (ls && typeof ls === 'object') return ls.is_live !== false;
      if (ls === null) return false;
    }

    // 2) Livestream uç noktası
    const lj = await getJson('https://kick.com/api/v2/channels/' + s + '/livestream');
    if (lj && typeof lj === 'object' && 'data' in lj) {
      const d = lj.data;
      if (d && typeof d === 'object') {
        if (d.is_live === false) return false;
        if (d.id || d.session_title || d.playback_url || d.viewers != null || d.viewer_count != null) return true;
      }
      // data:null tek başına kesin değil (ara sıra hatalı boş döner) → bilinmiyor
    }
    return null;
  }

  /** v1.3.177: video gerçekten oynuyor mu? (yan etkisiz) */
  function videoPlayingNow() {
    try {
      const v = getVideo();
      if (!v || v.ended || v.paused) return false;
      if ((v.readyState || 0) < 3) return false;
      // tampon da varsa kesin oynuyor
      return hasBuffer(v) || (Number(v.currentTime) || 0) > 0.5;
    } catch (_) {
      return false;
    }
  }

  /**
   * v1.3.177: CANLI YAYIN KORUMASI
   * Otomatik geçiş nedenlerinde (manuel / ana sayfa hariç) mevcut kanal canlıysa geçme.
   *  - video oynuyorsa → kal
   *  - API canlı diyorsa → kal; oynatıcı ölüyse en fazla 3 kez yenile (3 dk arayla), sonra izin ver
   * true = kal (geçiş iptal)
   */
  const LIVE_GUARD_BYPASS = /^(manual|manual-next|manual-drop-fallback|home-start|not-channel|boot-home)$/i;
  async function stayBecauseLive(reason) {
    if (LIVE_GUARD_BYPASS.test(String(reason || ''))) return false;
    const cur = currentSlug();
    if (!cur) return false;
    if (videoPlayingNow()) {
      console.log('[KC] live-guard: video oynuyor, geçiş iptal', cur, reason);
      setStatus('İzleniyor: ' + cur + ' · canlı (geçiş iptal)');
      consecutiveBad = 0;
      return true;
    }
    const live = await isSlugLive(cur);
    lastLiveCheckSlug = cur;
    lastLiveCheckAt = Date.now();
    lastLiveCheckResult = live;
    if (live !== true) return false;
    // API canlı ama oynatıcı sorunlu → kanalda kal, sınırlı yenileme
    let n = 0, at = 0;
    try {
      const raw = JSON.parse(sessionStorage.getItem('kc_live_guard') || '{}');
      if (raw.slug === cur) { n = raw.n | 0; at = Number(raw.at) || 0; }
    } catch (_) {}
    if (n >= 3) {
      console.log('[KC] live-guard: canlı ama oynatıcı 3 yenilemede düzelmedi → geçişe izin', cur, reason);
      try { sessionStorage.removeItem('kc_live_guard'); } catch (_) {}
      return false;
    }
    consecutiveBad = 0;
    if (Date.now() - at > 180000) {
      try { sessionStorage.setItem('kc_live_guard', JSON.stringify({ slug: cur, n: n + 1, at: Date.now() })); } catch (_) {}
      console.log('[KC] live-guard: kanal canlı, oynatıcı sorunlu → yenileniyor (' + (n + 1) + '/3)', cur, reason);
      setStatus('İzleniyor: ' + cur + ' · canlı, oynatıcı yenileniyor');
      try { sessionStorage.setItem('kc_empty_reload', '1'); } catch (_) {}
      setTimeout(() => { try { location.reload(); } catch (_) {} }, 400);
    } else {
      setStatus('İzleniyor: ' + cur + ' · canlı (geçiş iptal)');
    }
    return true;
  }

  /** Confirm current channel live status via API (cached ~12s). */
  async function checkCurrentLive() {
    const slug = currentSlug();
    if (!slug) return false;
    const now = Date.now();
    if (slug === lastLiveCheckSlug && now - lastLiveCheckAt < 30000) { // patched: live check cache 12→30sn
      return lastLiveCheckResult;
    }
    lastLiveCheckSlug = slug;
    lastLiveCheckAt = now;
    const ok = await isSlugLive(slug);
    lastLiveCheckResult = ok;
    return ok;
  }

  async function goNextLive(reason) {
    if (goNextBusy) return;
    goNextBusy = true;
    try {
      await goNextLiveInner(reason);
    } finally {
      goNextBusy = false;
    }
  }

  async function goNextLiveInner(reason) {
    const urgent = /offline|api-offline|video-yok/i.test(String(reason || ''));
    if (!urgent && Date.now() < switchCooldownUntil) {
      setStatus('Bekleniyor…');
      return;
    }
    // v1.3.177: canlı yayın koruması — yayın sürüyorsa otomatik geçiş yok
    if (await stayBecauseLive(reason)) return;
    const cur = currentSlug();
    setStatus('Canlı aranıyor…');
    const lives = await fetchLives(); // [{slug, viewers}, ...] sorted desc
    const minV = Math.max(0, parseInt(KC.settings?.min_viewers, 10) || 0);

    let pool = lives.filter((x) => x.slug !== cur);
    if (!pool.length) pool = lives.slice();

    // Prefer channels at/above min viewers
    let filtered = minV > 0 ? pool.filter((x) => x.viewers >= minV) : pool.slice();
    if (!filtered.length && minV > 0) {
      // fallback: take top half by viewers anyway
      filtered = pool.slice(0, Math.max(3, Math.ceil(pool.length / 2)));
      KCwarn('[KC] Level bot: no channel >= min_viewers', minV, '— using top by viewers');
    }
    if (!filtered.length) {
      setStatus('Canlı kanal yok');
      KCwarn('[KC] Level bot: no live channels', reason);
      switchCooldownUntil = Date.now() + 20000; // patched: boş liste cooldown 10→20sn
      return;
    }

    // Already sorted by viewers desc from fetchLives — bias pick toward top
    // Weighted random: higher viewers more likely
    const top = filtered.slice(0, 20);
    const weights = top.map((x, i) => {
      // rank weight + log viewers
      const rankW = top.length - i;
      const viewW = Math.log10(Math.max(1, x.viewers) + 1) * 3;
      return rankW + viewW;
    });
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    let r = Math.random() * sum;
    let pickObj = top[0];
    for (let i = 0; i < top.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        pickObj = top[i];
        break;
      }
    }

    // Verify a few candidates are still live (prefer higher in list)
    let pick = pickObj.slug;
    const candidates = [pickObj, ...top.filter((x) => x.slug !== pickObj.slug)].slice(0, 3);
    for (const c of candidates) {
      const ok = await isSlugLive(c.slug);
      if (ok === true) {
        pick = c.slug;
        pickObj = c;
        break;
      }
      if (ok === false) continue;
      // null = unknown — accept
      pick = c.slug;
      pickObj = c;
      break;
    }

    switchCooldownUntil = Date.now() + (urgent ? 20000 : 45000); // patched: geçiş sonrası bekleme uzatıldı
    consecutiveBad = 0;
    lastVideoTime = 0;
    lastVideoProgressAt = 0;
    lastVideoFrames = -1;
    channelArrivedAt = Date.now();
    emptyReloadTried = false;
    const vLabel = pickObj && pickObj.viewers != null ? ' · ' + pickObj.viewers + ' izl.' : '';
    setStatus('Geçiliyor: ' + pick + vLabel);
    KC.logSwitch(currentSlug() || '', pick, reason || 'level-bot');
    console.log('[KC] Level bot switch', {
      from: cur,
      to: pick,
      viewers: pickObj?.viewers,
      min_viewers: minV,
      reason
    });
    // v1.3.178: geçiş kaydı depolamaya yazılsın diye kısa gecikme
    try { KC.elogFlush && KC.elogFlush(); } catch (_) {}
    setTimeout(() => { location.href = 'https://kick.com/' + encodeURIComponent(pick); }, 350);
  }

  function tickAntiStuck() {
    // Also keep stream healthy while farming drops / level
    if (
      !KC.settings?.anti_stuck &&
      !KC.settings?.level_bot &&
      !KC.settings?.drops_enabled &&
      !KC.settings?.bg_watch
    )
      return;
    const v = getVideo();
    if (!v) return;
    try {
      if (typeof KC.safePlayVideo === 'function') KC.safePlayVideo(v);
      else {
        try {
          if (v.paused && !v.ended) {
            const p = v.play();
            if (p && p.catch) p.catch(() => {});
          }
        } catch (_) {}
      }
      // Gecikme (canlıdan geri kalma) düzeltmesi artık stall-guard.js › autoLagTick'te
    } catch (_) {}
  }

  async function tickBot() {
    if (tickBotBusy) return;
    tickBotBusy = true;
    try {
      await tickBotInner();
    } finally {
      tickBotBusy = false;
    }
  }

  async function tickBotInner() {
    // v1.3.171: arka planda kanal değiştirme / bad-tick yok
    try {
      if (document.hidden) {
        setStatus('İzleniyor: ' + (currentSlug() || '?') + ' · arka plan');
        return;
      }
    } catch (_) {}

    // ONLY Level Bot switches channels. Level Koruması (anti_stuck) never navigates.
    if (!KC.settings?.level_bot) {
      if (KC.settings?.anti_stuck) {
        setStatus('İzleniyor: ' + (currentSlug() || '?'));
      } else {
        setStatus('Kapalı');
      }
      return;
    }

    // v1.3.175: https://kick.com/ (ana sayfa / browse / kategori) → hemen canlı yayına git
    // Eskiden reason=kanal-degil ile consecutiveBad birikip MIN_DWELL'de takılıyordu.
    const here = currentSlug();
    if (!here) {
      setStatus('Ana sayfa · canlı aranıyor…');
      switchCooldownUntil = 0;
      consecutiveBad = 0;
      goNextLive('home-start');
      return;
    }

    // Drop izle öncelikli — EMPTY siyah ekranda dropsShouldControl false döner (v1.3.162)
    try {
      if (KC.settings?.drops_enabled && typeof KC.dropsShouldControl === 'function' && KC.dropsShouldControl()) {
        consecutiveBad = 0;
        setStatus('İzleniyor: ' + (currentSlug() || '?') + ' · drops');
        return;
      }
    } catch (_) {}

    const state = getWatchState();

    // kanal-degil yedek (path değiştiyse)
    if (state.reason === 'kanal-degil') {
      setStatus('Kanal dışı · canlı aranıyor…');
      switchCooldownUntil = 0;
      consecutiveBad = 0;
      goNextLive('not-channel');
      return;
    }

    // Offline UI → hemen API doğrula ve geç
    if (state.reason === 'offline-ui' || pageSaysOffline()) {
      setStatus('Çevrimdışı · geçiliyor…');
      const live = await checkCurrentLive();
      // v1.3.176: live===false durumunda da video sağlıklıysa geçme — UI false positive + API false positive örtüşebilir
      if ((live === false || live === null) && !isVideoHealthy()) {
        // null: API belirsiz + video da sağlıksız ise geç (v1.3.129: video akıyorsa UI yazısına güvenme)
        consecutiveBad = BAD_NEED;
        console.log('[KC] offline detected, switching', state.slug, live);
        try {
          if (KC.settings?.drops_enabled && typeof KC.dropsShouldControl === 'function' && KC.dropsShouldControl()) {
            consecutiveBad = 0;
            return;
          }
        } catch (_) {}
        goNextLive('offline');
        return;
      }
      // API says still live — UI false positive, keep watching
      consecutiveBad = 0;
      setStatus('İzleniyor: ' + (state.slug || '?'));
      return;
    }

    // Periyodik API canlı kontrolü (video "ok" görünse bile kanal bitmiş olabilir)
    if (state.ok) {
      const now = Date.now();
      if (now - lastLiveCheckAt > 45000) { // patched: periyodik live check 20→45sn
        const live = await checkCurrentLive();
        // v1.3.172: video sağlıklıyken tek false yeterli değil — Kick API ara sıra false pozitif
        // döndürüyor (data:null veya geçici 2xx+boş). 10 saniye bekleyip tekrar sor.
        // v1.3.176: bekleme 10→25sn (CDN hiccup 10sn aşabilir); her adımda isVideoHealthy() kısa-devre
        if (live === false) {
          // İlk false: video hâlâ akıyorsa API false positive — geçme, sıfırla
          if (isVideoHealthy()) {
            consecutiveBad = 0;
            setStatus('İzleniyor: ' + (state.slug || '?') + ' · api-fp');
            return;
          }
          await new Promise((r) => setTimeout(r, 40000)); // patched: false-positive bekleme 25→40sn
          // Bu sürede kanal değiştiyse çık
          if (currentSlug() !== state.slug) return;
          // Bekleme sonrası video düzelmiş olabilir
          if (isVideoHealthy()) {
            consecutiveBad = 0;
            setStatus('İzleniyor: ' + (state.slug || '?'));
            return;
          }
          const live2 = await isSlugLive(state.slug);
          if (live2 === false && !isVideoHealthy()) {
            setStatus('Yayın bitti · geçiliyor…');
            consecutiveBad = BAD_NEED;
            goNextLive('api-offline');
            return;
          }
        }
      }
      consecutiveBad = 0;
      setStatus('İzleniyor: ' + (state.slug || '?'));
      return;
    }

    consecutiveBad++;
    // video yok / takılı: offline olabilir — 2 tick sonra API
    if (consecutiveBad >= 2 && (state.reason === 'video-yok' || state.reason === 'video-takili' || state.reason === 'video-durdu')) {
      const live = await checkCurrentLive();
      if (live === false) {
        setStatus('Çevrimdışı · geçiliyor…');
        goNextLive('api-offline');
        return;
      }
      // v1.3.173: API belirsiz (null/data:null) + video uzun süredir yok → yine de geç
      // Gerçekten canlı kanallar video üretir; uzun süre yok = offline
      const videoGoneSince = lastVideoProgressAt ? Date.now() - lastVideoProgressAt : (channelArrivedAt ? Date.now() - channelArrivedAt : 0);
      if (live === null && videoGoneSince > 60000 && pageSaysOffline()) {
        setStatus('Çevrimdışı (api-belirsiz) · geçiliyor…');
        goNextLive('api-offline');
        return;
      }
    }

    setStatus(
      'Sorun ' + consecutiveBad + '/' + BAD_NEED + ' · ' + (state.slug || '?')
    );
    console.log('[KC] bad tick', consecutiveBad, state);

    if (consecutiveBad >= BAD_NEED) {
      const vNow = getVideo();
      const emptyDead =
        !!vNow &&
        (vNow.readyState || 0) <= 1 &&
        !(vNow.buffered && vNow.buffered.length) &&
        (Number(vNow.currentTime) || 0) < 0.5;
      const frozenMs = lastVideoProgressAt
        ? Date.now() - lastVideoProgressAt
        : vNow && vNow.dataset && vNow.dataset.kcSeenAt
          ? Date.now() - Number(vNow.dataset.kcSeenAt)
          : 0;

      // v1.3.162: EMPTY değilse drops sahipliğine saygı; EMPTY ise engelleme
      try {
        if (
          !emptyDead &&
          frozenMs < 60000 &&
          KC.settings?.drops_enabled &&
          typeof KC.dropsShouldControl === 'function' &&
          KC.dropsShouldControl()
        ) {
          consecutiveBad = 0;
          return;
        }
      } catch (_) {}

      const liveNow = await checkCurrentLive();

      if (liveNow !== true && frozenMs >= 90000) {
        console.log('[KC] video ' + Math.round(frozenMs / 1000) + 's donuk, API canlı demiyor → geçiliyor', state.slug, liveNow);
        goNextLive('offline');
        return;
      }

      // v1.3.168: kanalda minimum kalış — her 55 sn geçiş ölüm döngüsü (EMPTY player hiç yüklenmeden)
      const onChannelMs = Date.now() - (channelArrivedAt || Date.now());
      const MIN_DWELL_MS = 300000; // patched: 2dk → 5dk — kanalda minimum kalış

      // EMPTY: önce 160p kapat + soft reload (bir kez), sonra bekle, en son geç
      if (emptyDead && frozenMs >= 60000) { // v1.3.187: 45→60sn
        // 160p açıksa ve player EMPTY → kalite kapatıp yenile (m3u8/worker kırığı)
        if (KC.settings?.quality_160 && !emptyReloadTried) {
          emptyReloadTried = true;
          console.log('[KC] EMPTY + 160p → 160p kapatılıp soft reload', state.slug);
          try {
            if (typeof KC.saveSetting === 'function') KC.saveSetting('quality_160', false);
            else if (KC.settings) KC.settings.quality_160 = false;
            try { localStorage.removeItem('kc_q160_on'); localStorage.setItem('kc_q160_off', '1'); } catch (_) {}
            try { sessionStorage.setItem('kc_empty_reload', '1'); } catch (_) {}
            setTimeout(() => { try { location.reload(); } catch (_) {} }, 500);
            consecutiveBad = 0;
            return;
          } catch (_) {}
        }
        if (!emptyReloadTried && onChannelMs < MIN_DWELL_MS) {
          emptyReloadTried = true;
          console.log('[KC] EMPTY player ' + Math.round(frozenMs / 1000) + 's → soft reload (kanalda kal)', state.slug);
          try { sessionStorage.setItem('kc_empty_reload', '1'); } catch (_) {}
          setTimeout(() => { try { location.reload(); } catch (_) {} }, 400);
          consecutiveBad = 0;
          return;
        }
        if (onChannelMs < MIN_DWELL_MS) {
          console.log('[KC] EMPTY ama min dwell (' + Math.round(onChannelMs/1000) + 's/' + (MIN_DWELL_MS/1000) + 's) — kalınıyor', state.slug);
          consecutiveBad = Math.max(0, BAD_NEED - 1);
          setStatus('İzleniyor: ' + (state.slug || '?') + ' · yükleniyor…');
          return;
        }
        console.log('[KC] EMPTY player ' + Math.round(frozenMs / 1000) + 's + dwell OK → kanal değiştir', state.slug, liveNow);
        try {
          if (KC.settings?.drops_enabled && typeof KC.forceDropSwitch === 'function') {
            if (await stayBecauseLive('player-stuck')) { consecutiveBad = 0; return; }
            KC.forceDropSwitch();
            consecutiveBad = 0;
            return;
          }
        } catch (_) {}
        goNextLive('player-empty');
        return;
      }

      // Takılı kare: min dwell dolmadan geçme; API canlıysa daha sabırlı
      const stuckNeed = liveNow === true ? 120000 : 100000;
      if (
        frozenMs >= stuckNeed &&
        onChannelMs >= MIN_DWELL_MS &&
        (state.reason === 'video-takili' || state.reason === 'video-durdu' || state.reason === 'video-yok')
      ) {
        console.log('[KC] video ' + Math.round(frozenMs / 1000) + 's takılı → kanal değiştir', state.slug, state.reason);
        try {
          if (KC.settings?.drops_enabled && typeof KC.forceDropSwitch === 'function') {
            if (await stayBecauseLive('player-stuck')) { consecutiveBad = 0; return; }
            KC.forceDropSwitch();
            consecutiveBad = 0;
            return;
          }
        } catch (_) {}
        goNextLive('player-stuck');
        return;
      }

      // API canlı veya belirsiz / henüz dwell dolmadı → kal
      if (
        onChannelMs < MIN_DWELL_MS ||
        frozenMs < stuckNeed ||
        liveNow === true ||
        (liveNow === null && state.reason !== 'video-yok' && !emptyDead)
      ) {
        console.log('[KC] bad ticks but staying', state.slug, state.reason, liveNow, 'frozen=' + Math.round(frozenMs / 1000) + 's dwell=' + Math.round(onChannelMs/1000) + 's');
        consecutiveBad = Math.max(0, BAD_NEED - 1);
        setStatus('İzleniyor: ' + (state.slug || '?') + (emptyDead ? ' · yükleniyor…' : ' · takılma, yayın canlı'));
        return;
      }
      goNextLive(state.reason);
    }
  }

  function start() {
    if (!KC.settings?.level_bot && !KC.settings?.anti_stuck) {
      stop();
      return;
    }
    if (botTimer) clearInterval(botTimer);
    consecutiveBad = 0;
    lastVideoTime = 0;
    lastVideoProgressAt = 0;
    botTimer = setInterval(() => {
      if (!KC.settings?.level_bot && !KC.settings?.anti_stuck) {
        stop();
        return;
      }
      tickAntiStuck();
      tickBot();
    }, TICK_MS);
    setTimeout(tickAntiStuck, 800);
    setTimeout(tickBot, 1500);
    setStatus('Başladı…');
    console.log('[KC] Level bot started', {
      level_bot: !!KC.settings?.level_bot,
      anti_stuck: !!KC.settings?.anti_stuck,
      slug: currentSlug() || '(home)'
    });
    try { forceVisible(); } catch (_) {}
    // v1.3.175: kick.com ana sayfadayken açılır açılmaz canlıya geç
    if (KC.settings?.level_bot && !currentSlug()) {
      setTimeout(() => {
        try {
          if (!KC.settings?.level_bot) return;
          if (currentSlug()) return;
          switchCooldownUntil = 0;
          goNextLive('boot-home');
        } catch (_) {}
      }, 1200);
    }
  }

  function stop() {
    if (botTimer) clearInterval(botTimer);
    botTimer = null;
    consecutiveBad = 0;
    setStatus('Kapalı');
  }

  KC.startLevelBot = start;
  KC.stopLevelBot = stop;
  KC.getBotStatus = () => statusText;
  /** API: mevcut kanal hâlâ canlı mı? (önbellekli ~12 sn). true/false/null */
  KC.checkCurrentLive = checkCurrentLive;
  KC.isSlugLive = isSlugLive;
  KC.stayBecauseLive = stayBecauseLive;
  KC._goNextLive = (reason) => {
    switchCooldownUntil = 0;
    consecutiveBad = 0;
    return goNextLive(reason || 'manual');
  };
  KC.forceSwitchChannel = () => {
    // Drops açıksa drop yayınına git; yoksa level listesi
    try {
      if (typeof KC.forceNextStream === 'function') {
        return KC.forceNextStream('manual');
      }
    } catch (_) {}
    switchCooldownUntil = 0;
    consecutiveBad = 0;
    return goNextLive('manual');
  };



  // ── Level verisi (birleşik HUD için) ──
  let sessionStartedAt = Date.now();
  let watchSeconds = 0;
  let lastTickAt = Date.now();

  function fmtDur(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0) return h + 's ' + m + 'dk';
    if (m > 0) return m + 'dk ' + s + 'sn';
    return s + 'sn';
  }

  KC.getLevelHudSnapshot = function () {
    const slug = currentSlug() || '—';
    const v = getVideo();
    let health = 'Bekleniyor';
    let healthClass = 'wait';
    try {
      if (v) {
        if (isVideoHealthy()) {
          health = 'Sağlıklı izleme';
          healthClass = 'ok';
        } else if (v.paused) {
          health = 'Duraklatıldı';
          healthClass = 'bad';
        } else {
          health = 'Takılma riski';
          healthClass = 'warn';
        }
      } else {
        health = 'Video yok';
        healthClass = 'bad';
      }
    } catch (_) {}

    const now = Date.now();
    if (healthClass === 'ok') {
      watchSeconds += (now - lastTickAt) / 1000;
    }
    lastTickAt = now;

    // Anlık faaliyet özeti (HUD "Şu an")
    let nowDoing = 'Beklemede';
    try {
      const st = String(statusText || '');
      const dropsOn = !!KC.settings?.drops_enabled;
      const levelOn = !!KC.settings?.level_bot;
      const antiOn = !!KC.settings?.anti_stuck;
      const S = KC.getStreamStatusSnapshot && KC.getStreamStatusSnapshot();
      const streamBad =
        S &&
        (S.statusClass === 'bad' ||
          S.statusClass === 'warn' ||
          (S.status && /takıl|yüklen|durak|hata/i.test(String(S.status))));

      // Kısa özet: yayın durumu · kanal (gereksiz uzun metin yok)
      const streamOk = !streamBad && S && S.status && !/takıl|yüklen|durak|kapalı/i.test(String(S.status));
      if (streamBad && (antiOn || levelOn || dropsOn)) {
        nowDoing =
          (S && S.status ? S.status : 'Yayın onarılıyor') +
          (slug ? ' · ' + slug : '') +
          (S && S.next && S.next !== 'İzleniyor' && S.next !== '—'
            ? ' → ' + S.next
            : '');
      } else if (streamOk || (S && S.status)) {
        // Örn: "Akıyor · cyberrulztv"
        nowDoing = (S.status || st || 'İzleniyor') + (slug ? ' · ' + slug : '');
      } else if (/geçiliyor|aranıyor|bekleniyor|canlı/i.test(st)) {
        nowDoing = st + (slug && !st.includes(slug) ? ' · ' + slug : '');
      } else if (dropsOn && KC.getDropsNowDoing) {
        const d = KC.getDropsNowDoing();
        if (d) nowDoing = d;
        else nowDoing = (levelOn ? 'Level' : 'Drops') + (slug ? ' · ' + slug : '');
      } else if (levelOn) {
        nowDoing = 'Level' + (slug ? ' · ' + slug : '');
      } else if (st && st !== 'Kapalı') {
        nowDoing = st + (slug ? ' · ' + slug : '');
      } else {
        nowDoing = 'Kapalı';
      }
      try {
        KC.nowDoing = nowDoing;
      } catch (_) {}
    } catch (_) {
      nowDoing = statusText || '—';
    }

    return {
      status: statusText || 'Kapalı',
      nowDoing: nowDoing,
      slug: slug,
      health: health,
      healthClass: healthClass,
      session: fmtDur((Date.now() - sessionStartedAt) / 1000),
      watch: fmtDur(watchSeconds),
      sessionSec: Math.round((Date.now() - sessionStartedAt) / 1000),
      watchSec: Math.round(watchSeconds),
      levelBot: !!KC.settings?.level_bot,
      antiStuck: !!KC.settings?.anti_stuck,
      bgWatch: !!KC.settings?.bg_watch
    };
  };

  function removeSeparateLevelHud() {
    try {
      const old = document.getElementById('kc-level-hud');
      if (old) old.remove();
    } catch (_) {}
  }

  function refreshCombinedHud() {
    removeSeparateLevelHud();
    try {
      if (typeof KC.renderDropsHud === 'function') KC.renderDropsHud();
      else if (typeof renderDropsHud === 'function') renderDropsHud();
    } catch (_) {}
  }

  setInterval(() => {
    try {
      if (document.hidden || (KC.freezeWatch && KC.freezeWatch.reallyBackground && KC.freezeWatch.reallyBackground())) return;
      if (document.getElementById('kc-drops-hud')) refreshCombinedHud();
    } catch (_) {}
  }, 1200); // v1.3.121: 2.5→1.2 sn — bilgi hızlı; DOM aynıysa yazılmaz

  KC.on('bot:status', () => {
    try {
      if (KC.settings?.level_bot || KC.settings?.anti_stuck || KC.settings?.drops_enabled) {
        refreshCombinedHud();
      }
    } catch (_) {}
  });

  KC.settingsReady.then(() => {
    removeSeparateLevelHud();
    if (KC.settings.level_bot || KC.settings.anti_stuck) start();
    else stop();
  });

  KC.on('setting:level_bot', (on) => {
    try { refreshCombinedHud(); } catch (_) {}
    if (on || KC.settings.anti_stuck) start();
    else stop();
  });
  KC.on('setting:anti_stuck', (on) => {
    try { refreshCombinedHud(); } catch (_) {}
    if (on || KC.settings.level_bot) start();
    else stop();
  });

  /** MAIN world visibility spoof (page-hook) — v1.3.143: sadece drops/level farm açıkken.
   *  bg_watch tek başına event engeli açmıyor (site donuyordu). */
  function syncBgWatchToPage() {
    try {
      const on = !!(
        KC.settings?.drops_enabled ||
        KC.settings?.level_bot ||
        KC.settings?.aggressive_presence
      );
      window.postMessage({ source: 'kickcontrol-bgwatch', enabled: on }, '*');
    } catch (_) {}
  }
  try {
    KC.settingsReady.then(() => {
      syncBgWatchToPage();
      ['bg_watch', 'drops_enabled', 'level_bot', 'anti_stuck', 'aggressive_presence'].forEach((k) => {
        try { KC.on('setting:' + k, syncBgWatchToPage); } catch (_) {}
      });
    });
  } catch (_) {}

})();
