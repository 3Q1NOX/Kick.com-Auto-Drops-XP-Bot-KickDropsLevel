/* Kick Günlük Ödül (Daily Reward) otomatik alma — API tabanlı (v1.3.88 · gerçek ilerleme v1.3.109, pasif dinleme v1.3.110)
 * Düğmeye tıklamaz. Kick'in kendi web API'sini kullanır:
 *   GET  https://web.kick.com/api/v1/gamification/challenges           → recurrence:"daily" olanın durumu
 *        status: "in_progress" | "claimable" | "claimed"
 *   POST https://web.kick.com/api/v1/gamification/challenges/{id}/claim
 * Yöntem: greasyfork "Kick Auto-Claim: Daily Rewards & Drops" (MIT) betiğinden esinlenildi, kod bu eklentiye göre yeniden yazıldı.
 * Ayar: daily_reward_auto · Kayıtlar: Hata günlüğü (kaynak: daily) · Durum: Dashboard "Günlük ödül" satırı
 */
(function () {
  const KC = (window.KickControl = window.KickControl || {});
  const API = 'https://web.kick.com/api/v1/gamification/challenges';
  const KEY = 'kcDailyReward';
  const TIMEOUT_MS = 20000; // zayıf internet için uzun
  const IDLE_MS = 15 * 60000;
  const NEAR_MS = 30000;
  const ERR_MS = 15 * 60000;
  const MAX_SLEEP_MS = 6 * 3600000;

  let timer = null;
  let running = false;
  let nextAt = 0;
  const st = { phase: 'init', remainingMin: null, reward: null, rarity: null, claimedUntil: 0, err: '',
    threshold: null, progress: null, endsAt: 0, lastCheckAt: 0, lastClaimAt: 0 };
  const AKEY = 'kcDailyAnchor';
  let anchor = null; // Kick panelinden okunan "X dk daha izleyin" çapası {rem, thr, at, watched, tick}
  const events = []; // HUD için son olaylar (en yeni önce)
  function ev(msg, lvl) { events.unshift({ t: Date.now(), lvl: lvl || 'info', msg: String(msg) }); if (events.length > 12) events.length = 12; }

  const enabled = () => !(KC.settings && KC.settings.daily_reward_auto === false);
  const log = (lvl, msg) => { ev(msg, lvl); try { KC.elog && KC.elog(lvl, 'daily', msg); } catch (_) {} };

  function token() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)session_token=([^;]+)/);
      return m ? decodeURIComponent(m[1]) : null;
    } catch (_) { return null; }
  }
  function loadState() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s && typeof s.claimedUntil === 'number') { st.claimedUntil = s.claimedUntil; st.reward = s.reward || null; st.rarity = s.rarity || null; st.lastClaimAt = s.lastClaimAt || 0; }
    } catch (_) {}
  }
  function saveState() {
    try { localStorage.setItem(KEY, JSON.stringify({ claimedUntil: st.claimedUntil, reward: st.reward, rarity: st.rarity, lastClaimAt: st.lastClaimAt })); } catch (_) {}
  }

  /* ---- v1.3.109: gerçek ilerleme ----
   * Kick'in API'si 'condition.progress' alanını geç/0 verebiliyor; Kick'in kendi paneli ise "46 dakika daha izleyin" yazıyor.
   * Panel açıkken o metni okuyup çapa (anchor) yapıyoruz; çapadan sonra video OYNARKEN geçen süreyi düşüyoruz.
   * Gösterilen ilerleme = max(API, çapa). Talep yine sadece API 'claimable' olunca yapılır. */
  function loadAnchor() {
    try { const a = JSON.parse(localStorage.getItem(AKEY) || 'null'); if (a && Number.isFinite(a.rem) && Number.isFinite(a.at)) anchor = a; } catch (_) {}
  }
  function saveAnchor() { try { if (anchor) localStorage.setItem(AKEY, JSON.stringify(anchor)); else localStorage.removeItem(AKEY); } catch (_) {} }
  function anchorValid() {
    if (!anchor) return false;
    const age = Date.now() - anchor.at;
    if (age > 24 * 3600000) return false;
    if (st.endsAt && anchor.at < st.endsAt - 24 * 3600000 - 60000) return false; // önceki günün çapası
    return true;
  }
  const anchorRem = () => (anchorValid() ? Math.max(0, anchor.rem - (anchor.watched || 0) / 60000) : null);

  function parsePanel(t) {
    let m = t.match(/(?:(\d+)\s*(?:saat|sa|hours?|hrs?|h)\b[\s,]*)?(\d+)\s*(?:dakika|dk|minutes?|mins?)\s*(?:daha|more)/i);
    if (!m) m = t.match(/(?:daha|more)\s*(?:(\d+)\s*(?:saat|hours?)[\s,]*)?(\d+)\s*(?:dakika|dk|minutes?|mins?)/i);
    if (!m) { const e = t.match(/(\d+)\s*more\s*(?:minutes?|mins?)/i); return e ? Number(e[1]) : null; }
    const v = (Number(m[1]) || 0) * 60 + Number(m[2]);
    return Number.isFinite(v) ? v : null;
  }
  function scrapePanel() {
    try {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.nodeValue && n.nodeValue.length < 120 && /daha\s*izle|more\b.*claim|izleyin|to claim/i.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
      });
      let n;
      while ((n = w.nextNode())) {
        const v = parsePanel(n.nodeValue);
        if (v != null) return v;
      }
    } catch (_) {}
    return null;
  }
  function anchorTick() {
    try {
      if (document.visibilityState !== 'hidden' || true) {
        const rem = scrapePanel();
        const now = Date.now();
        if (rem != null && !claimedNow()) {
          const cur = anchorRem();
          if (cur == null || Math.abs(cur - rem) >= 1) {
            anchor = { rem, thr: st.threshold || 60, at: now, watched: 0, tick: now };
            saveAnchor();
          }
        }
        if (anchorValid()) {
          const playing = Array.prototype.some.call(document.querySelectorAll('video'), (v) => !v.paused && !v.ended && v.readyState >= 2);
          if (playing) {
            anchor.watched = (anchor.watched || 0) + Math.min(Math.max(0, now - (anchor.tick || now)), 10000);
            anchor.tick = now;
            saveAnchor();
          } else anchor.tick = now;
        }
      }
    } catch (_) {}
  }
  /* birleşik ilerleme: tüm HUD/halka/dashboard buradan okur */
  function merged() {
    const thr = st.threshold || (anchorValid() ? anchor.thr : null) || null;
    const api = Number.isFinite(st.progress) ? st.progress : null;
    const ar = anchorRem();
    const ap = thr != null && ar != null ? thr - ar : null;
    let progress = null, src = null;
    if (api != null) { progress = api; src = 'api'; }
    if (ap != null && (progress == null || ap > progress)) { progress = ap; src = 'panel'; }
    let rem = null, eta = 0;
    if (thr != null && progress != null) {
      progress = Math.max(0, Math.min(thr, progress));
      rem = Math.max(0, Math.ceil(thr - progress));
      eta = Date.now() + rem * 60000;
    }
    return { threshold: thr, progress: progress != null ? Math.floor(progress) : null, remainingMin: rem, etaAt: eta, src };
  }
  const claimedNow = () => st.claimedUntil && Date.now() < st.claimedUntil;

  async function api(method, url, tok) {
    const headers = { Accept: 'application/json', 'x-app-platform': 'web', Authorization: 'Bearer ' + tok };
    if (method === 'POST') headers['Content-Type'] = 'application/json';
    const doFetch = KC.netFetch ? KC.netFetch : (u, o) => fetch(u, o);
    const r = await doFetch(url, { method, headers, credentials: 'include', body: method === 'POST' ? null : undefined }, TIMEOUT_MS);
    let json = null;
    try { json = await r.json(); } catch (_) {}
    return { ok: r.ok, status: r.status, json };
  }

  async function getDaily(tok) {
    const r = await api('GET', API, tok);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = r.json;
    const list = Array.isArray(j) ? j : j && (j.data || j.challenges);
    if (!Array.isArray(list)) throw new Error('beklenmeyen yanıt biçimi');
    return list.find((c) => c && c.recurrence === 'daily') || null;
  }
  const resetMs = (ch) => {
    const t = ch && ch.window && ch.window.ends_at ? Date.parse(ch.window.ends_at) : NaN;
    if (Number.isFinite(t)) return t + 60000;
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 2, 0, 0); // yedek: 00:02 UTC
  };
  const winnerName = (w) => {
    try {
      if (!w) return null;
      const n = w.name || w.title || w.emote_name || w.label;
      if (typeof n === 'string' && n.trim()) return n.trim();
      const m = String(w.card_url || '').match(/\/cards\/([^/?#]+?)_[A-Za-z]+_card_/);
      return m ? decodeURIComponent(m[1]).replace(/_/g, ' ') : null;
    } catch (_) { return null; }
  };
  function markClaimed(ch) {
    st.phase = 'claimed';
    st.claimedUntil = resetMs(ch);
    const w = ch && ch.winner;
    if (w) { st.reward = winnerName(w) || st.reward; st.rarity = w.rarity || st.rarity; }
    st.remainingMin = null;
    anchor = null; saveAnchor();
    saveState();
  }


  /* ---- v1.3.110: Kick'in kendi isteklerini dinleyerek (page-hook → postMessage) paneli açmadan süreyi yakala ---- */
  const seenUrl = {};
  const MAXMIN = 24 * 60;
  function walk(o, fn, d) {
    if (!o || typeof o !== 'object' || (d || 0) > 6) return;
    fn(o);
    for (const k in o) { const v = o[k]; if (v && typeof v === 'object') walk(v, fn, (d || 0) + 1); }
  }
  function setAnchor(rem, why) {
    if (!Number.isFinite(rem) || rem < 0 || rem > MAXMIN || claimedNow()) return;
    const cur = anchorRem();
    if (cur != null && Math.abs(cur - rem) < 1) return;
    anchor = { rem, thr: st.threshold || 60, at: Date.now(), watched: 0, tick: Date.now(), via: why };
    saveAnchor();
  }
  function onGami(url, json) {
    try {
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      if (!seenUrl[path]) { // keşif: her yeni uç nokta için ham yanıtın özeti hata günlüğüne (ne döndüğünü görmek için)
        seenUrl[path] = 1;
        let raw = ''; try { raw = JSON.stringify(json); } catch (_) {}
        log('info', 'Kick isteği ' + path + ' → ' + raw.slice(0, 700));
      }
      walk(json, (o) => {
        if (o.recurrence === 'daily' && o.condition) { // günlük challenge nesnesi
          const th = Number(o.condition.threshold), pg = Number(o.condition.progress);
          if (Number.isFinite(th)) st.threshold = th;
          if (Number.isFinite(pg) && pg > (Number.isFinite(st.progress) ? st.progress : -1)) st.progress = pg;
        }
        for (const k in o) {
          const v = o[k];
          if (typeof v !== 'number' || !Number.isFinite(v)) continue;
          if (/^(remaining|left|minutes_?left|remaining_?minutes?|mins?_?left)$/i.test(k) || /remaining.*min|min.*remaining/i.test(k)) setAnchor(v, k);
          else if (/remaining.*(sec|seconds)|(sec|seconds).*remaining|seconds?_?left/i.test(k)) setAnchor(Math.ceil(v / 60), k);
        }
      });
    } catch (_) {}
  }
  window.addEventListener('message', (e) => {
    const d = e && e.data;
    if (d && d.source === 'kickcontrol-gami' && e.source === window) onGami(d.url, d.json);
  });

  function schedule(ms) {
    const d = Math.max(1000, Math.min(Number.isFinite(ms) ? ms : IDLE_MS, MAX_SLEEP_MS));
    if (timer) clearTimeout(timer);
    nextAt = Date.now() + d;
    timer = setTimeout(() => { timer = null; void cycle(); }, d);
  }

  async function run() {
    if (running) return;
    running = true;
    try {
      if (!enabled()) { st.phase = 'off'; return schedule(60000); }
      const tok = token();
      if (!tok) { st.phase = 'nologin'; return schedule(IDLE_MS); }
      if (claimedNow()) { st.phase = 'claimed'; return schedule(st.claimedUntil - Date.now()); }

      const ch = await getDaily(tok);
      st.lastCheckAt = Date.now();
      if (ch) {
        const cc = ch.condition || {};
        st.threshold = Number.isFinite(Number(cc.threshold)) ? Number(cc.threshold) : null;
        st.progress = Number.isFinite(Number(cc.progress)) ? Number(cc.progress) : null;
        const ea = ch.window && ch.window.ends_at ? Date.parse(ch.window.ends_at) : NaN;
        st.endsAt = Number.isFinite(ea) ? ea : 0;
      }
      if (!ch) { st.phase = 'none'; log('info', 'API\'de günlük ödül bulunamadı — 15 dk sonra tekrar'); return schedule(IDLE_MS); }

      if (ch.status === 'claimed') {
        markClaimed(ch);
        log('info', 'Günlük ödül bugün zaten alınmış · sıfırlanma: ' + new Date(st.claimedUntil).toLocaleString());
        return schedule(st.claimedUntil - Date.now());
      }
      if (ch.status === 'claimable') {
        const ends = Date.parse(ch.window && ch.window.ends_at);
        if (!ch.id || (Number.isFinite(ends) && ends <= Date.now())) return schedule(NEAR_MS);
        st.phase = 'claiming';
        log('info', 'Günlük ödül hazır — API ile alınıyor');
        const cr = await api('POST', API + '/' + encodeURIComponent(ch.id) + '/claim', tok);
        if (!cr.ok) {
          // başka sekme/cihaz önce almış olabilir: durumu yeniden oku
          const again = await getDaily(tok);
          if (again && again.id === ch.id && again.status === 'claimed') {
            markClaimed(again);
            log('info', 'Günlük ödül başka yerden alınmış (sıfırlanma: ' + new Date(st.claimedUntil).toLocaleString() + ')');
            return schedule(st.claimedUntil - Date.now());
          }
          throw new Error('claim HTTP ' + cr.status);
        }
        markClaimed(ch);
        st.lastClaimAt = Date.now();
        saveState();
        try { // ne çıktığı alındıktan SONRA challenge.winner içinde
          const after = await getDaily(tok);
          if (after && after.id === ch.id && after.status === 'claimed') markClaimed(after);
        } catch (_) {}
        log('info', 'Günlük ödül ALINDI' + (st.reward ? ' · çıkan: ' + st.reward + (st.rarity ? ' (' + st.rarity + ')' : '') : '') +
          ' · sıfırlanma: ' + new Date(st.claimedUntil).toLocaleString());
        return schedule(st.claimedUntil - Date.now());
      }
      if (ch.status === 'in_progress') {
        const M = merged();
        st.phase = 'progress';
        st.remainingMin = M.remainingMin;
        ev('Kontrol: ' + (M.progress != null ? M.progress : '?') + '/' + (M.threshold != null ? M.threshold : '?') + ' dk · kalan ~' + (M.remainingMin != null ? M.remainingMin : '?') + ' dk · kaynak: ' + (M.src || '—'));
        const rem = M.remainingMin != null ? M.remainingMin : 15;
        return schedule(rem <= 1 ? NEAR_MS : Math.min(IDLE_MS, Math.max(NEAR_MS, rem * 30000)));
      }
      throw new Error('bilinmeyen durum: ' + ch.status);
    } catch (e) {
      st.phase = 'error';
      st.err = (e && e.message) || String(e);
      log('warn', 'Günlük ödül kontrolü başarısız: ' + st.err + ' — 15 dk sonra tekrar');
      return schedule(ERR_MS);
    } finally {
      running = false;
    }
  }

  async function cycle() {
    // birden çok sekme aynı anda istek atmasın
    try {
      if (navigator.locks && typeof navigator.locks.request === 'function') {
        return await navigator.locks.request('kcDailyReward', { ifAvailable: true }, (lock) => (lock ? run() : schedule(NEAR_MS)));
      }
    } catch (_) {}
    return run();
  }

  KC.getDailyRewardStatus = function () {
    if (!enabled()) return null;
    switch (st.phase) {
      case 'claimed': return 'Alındı' + (st.reward ? ' · ' + st.reward : '');
      case 'claiming': return 'Alınıyor…';
      case 'progress': { const M = merged(); return M.remainingMin ? 'Kalan ~' + M.remainingMin + ' dk' : 'Hazır olmak üzere'; }
      case 'error': return 'Hata — tekrar denenecek';
      case 'nologin': return 'Giriş yapılmamış';
      case 'none': return 'Bulunamadı';
      default: return 'Kontrol ediliyor…';
    }
  };
  KC.dailyRewardCheck = () => { ev('Elle kontrol istendi'); schedule(500); };
  KC.getDailyRewardDetail = () => { const M = merged(); return { ...st, threshold: M.threshold, progress: M.progress, remainingMin: st.phase === 'progress' ? M.remainingMin : st.remainingMin, etaAt: M.etaAt, src: M.src, enabled: enabled(), nextAt, events: events.slice() }; };
  KC.dailyRewardInfo = () => ({ ...st, nextCheck: nextAt ? new Date(nextAt).toISOString() : null, claimedUntilISO: st.claimedUntil ? new Date(st.claimedUntil).toISOString() : null });

  const wake = () => { if (document.visibilityState !== 'hidden' && !running && enabled()) schedule(2000); };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);

  const start = () => {
    loadState(); loadAnchor();
    anchorTick(); setInterval(anchorTick, 5000);
    if (claimedNow()) { st.phase = 'claimed'; schedule(st.claimedUntil - Date.now()); }
    else schedule(5000 + Math.floor(Math.random() * 4000));
  };
  try { (KC.settingsReady || Promise.resolve()).then(start); } catch (_) { start(); }
})();
