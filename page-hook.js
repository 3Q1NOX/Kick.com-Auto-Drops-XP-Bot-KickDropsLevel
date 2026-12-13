(function () {
  try {
    // v1.3.154: WebSocket hook KALDIRILDI — her mesajı JSON.parse + 2x dispatch ediyordu, dinleyen hiçbir kod yoktu (sohbet yoğun kanallarda CPU/bellek yükü).

    // --- Adblock fetch hook ---
    if (!window.__kcAdFetch) {
      window.__kcAdFetch = true;
      let adblockEnabled = false; // off by default — stripping broke Kick 2026 playback_url
      window.addEventListener('kc:adblock', (e) => {
        adblockEnabled = !!e.detail;
      });
      const AD_URL_RE =
        /doubleclick|googlesyndication|googleadservices|imasdk|ima3\.js|dai\.google|securepubads|pagead2|adservice\.google|adsafeprotected|moatads|amazon-adsystem|kickads|kick-ads|\/ad\/vast|\/vast\/|\/vmap\/|\/midroll|\/preroll|ads\.kick|adsense|pubads|aniview|spotx|freewheel|ad-delivery/i;

      const AD_SDK_KEYS = [
        'datazoom_sdk',
        'google_ads_sdk',
        'pal_sdk',
        'ima_sdk',
        'dai_sdk',
        'ssai_sdk',
        'sgai_sdk',
        'ads_sdk',
        'kick_ads_sdk',
        'ad_sdk_url',
        'ad_tag_url',
        'ima_sdk_url'
      ];

      function stripAdPayload(data) {
        let mod = false;
        if (!data || typeof data !== 'object') return { data, mod };
        // ONLY strip explicit ad SDK keys — never touch playback_url / source / HLS
        if (data.video_player && typeof data.video_player === 'object') {
          AD_SDK_KEYS.forEach((k) => {
            if (data.video_player[k]) {
              delete data.video_player[k];
              mod = true;
            }
          });
          ['ads', 'ad_config', 'advertising'].forEach((k) => {
            if (data.video_player[k] != null) {
              data.video_player[k] = null;
              mod = true;
            }
          });
        }
        // DO NOT null playback_url.live — that IS the stream URL (Kick 2026)
        if (data.video_session && typeof data.video_session === 'object') {
          ['auto_ads_enabled', 'ads_enabled', 'midroll_enabled', 'preroll_enabled'].forEach((k) => {
            if (data.video_session[k] !== undefined) {
              data.video_session[k] = false;
              mod = true;
            }
          });
        }
        ['ad_breaks', 'ad_config', 'midrolls', 'prerolls'].forEach((k) => {
          if (data[k] != null) {
            data[k] = Array.isArray(data[k]) ? [] : null;
            mod = true;
          }
        });
        return { data, mod };
      }

      const origFetch = window.fetch.bind(window);
      window.fetch = function (...args) {
        const url =
          typeof args[0] === 'string' ? args[0] : args[0] && args[0].url;
        if (adblockEnabled && typeof url === 'string' && AD_URL_RE.test(url)) {
          window.dispatchEvent(new CustomEvent('kc:ad-blocked'));
          return Promise.resolve(
            new Response('{}', {
              status: 204,
              statusText: 'No Content',
              headers: { 'content-type': 'application/json' }
            })
          );
        }
        if (
          adblockEnabled &&
          typeof url === 'string' &&
          (/\/playback(?:[/?#]|$)/.test(url) ||
            /\/video[-_]player/.test(url) ||
            /\/livestream/.test(url) ||
            /\/video_session/.test(url) ||
            /\/player\/session/.test(url))
        ) {
          return origFetch(...args).then(async (response) => {
            try {
              const ct = (response.headers.get('content-type') || '').toLowerCase();
              if (!ct.includes('json')) return response;
              const raw = await response.clone().json();
              const { data, mod } = stripAdPayload(raw);
              if (mod) {
                window.dispatchEvent(new CustomEvent('kc:ad-blocked'));
                return new Response(JSON.stringify(data), {
                  status: response.status,
                  statusText: response.statusText,
                  headers: response.headers
                });
              }
            } catch (_) {}
            return response;
          });
        }
        return origFetch(...args);
      };

      // Block Kick Ads SDK script tags (IMA / PAL / DataZoom / Kick Ads)
      try {
        const NativeCreate = Document.prototype.createElement;
        Document.prototype.createElement = function (tag, opts) {
          const el = NativeCreate.call(this, tag, opts);
          // v1.3.193: guard — zero overhead when adblock off (default)
          if (!adblockEnabled) return el;
          if (String(tag).toLowerCase() === 'script') {
            const desc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
            if (desc && desc.set) {
              Object.defineProperty(el, 'src', {
                configurable: true,
                enumerable: true,
                get() {
                  return desc.get.call(this);
                },
                set(v) {
                  if (AD_URL_RE.test(String(v || ''))) {
                    window.dispatchEvent(new CustomEvent('kc:ad-blocked'));
                    return;
                  }
                  desc.set.call(this, v);
                }
              });
            }
          }
          return el;
        };
      } catch (_) {}
    }

    // --- Stream quality cap (m3u8 rewrite) ---
    // maxHeight: null = auto (no rewrite); number = keep only streams <= height
    if (!window.__kcSmart1080) {
      window.__kcSmart1080 = true;
      const FIXED_CAP = 160; // 160p sınırı (açık/kapalı)
      // v1.3.142: varsayılan KAPALI — yanlış m3u8 rewrite / erken cap siteyi bozabiliyordu
      let capOn = false;
      try { capOn = localStorage.getItem('kc_q160_on') === '1'; } catch (_) {}
      let maxHeight = capOn ? FIXED_CAP : null;
      window.__kcQualityMax = maxHeight;

      let lastCapOn = maxHeight != null;
      function applyQualityCap(h) {
        const next = h == null || h === 'auto' ? null : FIXED_CAP;
        const turningOn = next != null && !lastCapOn;
        maxHeight = next;
        lastCapOn = next != null;
        window.__kcQualityMax = maxHeight;
        const payload = { enabled: maxHeight != null, maxHeight: maxHeight };
        const ping = () => {
          try {
            const bc = new BroadcastChannel('kc-smart1080');
            bc.postMessage(payload);
            try { bc.close(); } catch (_) {}
          } catch (_) {}
        };
        ping();
        setTimeout(ping, 300);
        setTimeout(ping, 1200);
        setTimeout(ping, 3000);
        // v1.3.158: 160p AÇILINCA mevcut IVS worker sarmalanmamış olur → bir kez yumuşak yenile
        // (kapalıyken worker'a dokunmuyoruz; açılınca yeni worker için reload şart)
        if (turningOn && !window.__kcQ160Reloaded) {
          window.__kcQ160Reloaded = true;
          try {
            sessionStorage.setItem('kc_q160_reload', '1');
          } catch (_) {}
          setTimeout(() => {
            try {
              if (window.__kcQualityMax == null) return; // kullanıcı hemen kapattıysa iptal
              location.reload();
            } catch (_) {}
          }, 1200);
        }
      }

      window.addEventListener('kc:quality', (e) => {
        try {
          const d = e && e.detail;
          if (!d) return;
          if (d.pref === 'auto' || d.height == null || d.enabled === false) applyQualityCap(null);
          else applyQualityCap(d.height);
        } catch (_) {}
      });
      window.addEventListener('kc:smart1080', (e) => {
        // legacy: true → 1080, false → auto
        applyQualityCap(e.detail === false ? null : 1080);
      });
      window.addEventListener('message', (e) => {
        try {
          if (e.source !== window) return;
          const d = e.data;
          if (!d) return;
          if (d.source === 'kickcontrol-quality') {
            applyQualityCap(d.maxHeight);
            return;
          }
          if (d.source === 'kickcontrol-smart1080') {
            applyQualityCap(d.enabled ? (d.maxHeight || 1080) : null);
          }
        } catch (_) {}
      });
      try {
        const bcIn = new BroadcastChannel('kc-smart1080');
        bcIn.onmessage = (ev) => {
          if (!ev || !ev.data) return;
          maxHeight = ev.data.maxHeight == null ? null : FIXED_CAP;
          window.__kcQualityMax = maxHeight;
        };
      } catch (_) {}

      function parseAttrs(line) {
        const out = {};
        const s = line.slice(line.indexOf(':') + 1);
        const re = /([A-Z0-9-]+)=("(?:[^"\\]|\\.)*"|[^,]*)/g;
        let m;
        while ((m = re.exec(s))) out[m[1]] = m[2].replace(/^"|"$/g, '');
        return out;
      }

      function heightOf(streamAttrs) {
        // RESOLUTION=1280x720 veya 720x1280 (nadiren)
        const r = String(streamAttrs.RESOLUTION || '');
        let m = r.match(/^(\d+)x(\d+)$/i);
        if (m) {
          const a = Number(m[1]);
          const b = Number(m[2]);
          return Math.min(a, b); // dikey/yatay fark etmez — kısa kenar ≈ height
        }
        m = r.match(/(?<!\d)(160|180|240|360|480|540|720|1080|1440|2160)(?!\d)/);
        return m ? Number(m[1]) : 0;
      }

      function nameHeight(name) {
        const m = String(name || '').match(/(?<!\d)(160|180|240|360|480|540|720|1080|1440|2160)(?!\d)/i);
        return m ? Number(m[1]) : 0;
      }

      function bandwidthOf(streamAttrs) {
        const n = parseInt(streamAttrs['AVERAGE-BANDWIDTH'] || streamAttrs.BANDWIDTH || '0', 10);
        return isFinite(n) && n > 0 ? n : 0;
      }

      // BANDWIDTH → tahmini yükseklik (Kick / IVS kademeleri kabaca)
      function heightFromBw(bw) {
        if (!bw) return 0;
        if (bw < 300000) return 160;
        if (bw < 600000) return 240;
        if (bw < 1200000) return 360;
        if (bw < 2500000) return 480;
        if (bw < 5000000) return 720;
        if (bw < 9000000) return 1080;
        return 1440;
      }

      function optimizeStreams(text) {
        if (maxHeight == null) return text;
        if (!text.includes('#EXTM3U') || !text.includes('#EXT-X-STREAM-INF')) return text;
        const lines = text.replace(/\r\n?/g, '\n').split('\n');
        const head = [];
        const media = [];
        const streams = [];
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line.startsWith('#EXT-X-MEDIA:')) {
            media.push({ line, attrs: parseAttrs(line) });
            continue;
          }
          if (line.startsWith('#EXT-X-STREAM-INF:')) {
            streams.push({ info: line, uri: lines[++i] || '', attrs: parseAttrs(line) });
            continue;
          }
          if (line) head.push(line);
        }
        if (!streams.length) return text;

        function streamH(s) {
          let h = heightOf(s.attrs);
          if (h) return h;
          const group = s.attrs.VIDEO || '';
          const related = media.find(
            (m) => m.attrs.TYPE === 'VIDEO' && m.attrs['GROUP-ID'] === group
          );
          h = nameHeight(related && related.attrs.NAME) || nameHeight(group) || nameHeight(s.info);
          if (h) return h;
          // v1.3.159: RESOLUTION yoksa BANDWIDTH ile tahmin (Kick bazen sadece BW verir)
          return heightFromBw(bandwidthOf(s.attrs));
        }

        // Keep streams at or below maxHeight; if none, keep the lowest available
        let kept = streams.filter((s) => {
          const h = streamH(s);
          return h > 0 && h <= maxHeight;
        });
        if (!kept.length) {
          let lowest = null;
          let lowestScore = Infinity;
          for (const s of streams) {
            const h = streamH(s);
            const bw = bandwidthOf(s.attrs);
            // Önce bilinen height, yoksa bandwidth
            const score = h > 0 ? h : bw > 0 ? bw / 1000 : Infinity;
            if (score < lowestScore) {
              lowestScore = score;
              lowest = s;
            }
          }
          if (lowest) kept = [lowest];
          else return text;
        }
        // Prefer highest among kept as DEFAULT
        kept.sort((a, b) => streamH(b) - streamH(a));
        const primary = kept[0];
        const validGroups = new Set(
          kept.map((s) => s.attrs.VIDEO).filter(Boolean)
        );

        const finalStreams = [];
        for (let i = 0; i < kept.length; i++) {
          let info = kept[i].info.replace(/,?DEFAULT=(YES|NO)/gi, '');
          info += i === 0 ? ',DEFAULT=YES' : ',DEFAULT=NO';
          finalStreams.push(info, kept[i].uri);
        }

        const keptMedia = media
          .filter((m) => {
            if (m.attrs.TYPE !== 'VIDEO') return true;
            if (validGroups.size && !validGroups.has(m.attrs['GROUP-ID'])) return false;
            const name = String(m.attrs.NAME || '').toLowerCase();
            if (/^auto$|adaptive|otomatik/.test(name)) return false;
            return true;
          })
          .map((m) => {
            let line = m.line;
            if (/AUTOSELECT=YES/i.test(line) && m.attrs.TYPE === 'VIDEO') {
              line = line.replace(/AUTOSELECT=YES/gi, 'AUTOSELECT=NO');
            }
            if (/DEFAULT=YES/i.test(line) && m.attrs.TYPE === 'VIDEO') {
              const hName = String(m.attrs.NAME || m.attrs['GROUP-ID'] || '');
              const nh = nameHeight(hName);
              if (nh && nh !== streamH(primary)) {
                line = line.replace(/DEFAULT=YES/gi, 'DEFAULT=NO');
              }
            }
            return { ...m, line };
          });

        return [...head, ...keptMedia.map((m) => m.line), ...finalStreams, ''].join('\n');
      }

      // Page-level m3u8
      const prevFetch = window.fetch;
      window.fetch = async function (input, init) {
        const res = await prevFetch.apply(this, arguments);
        try {
          if (maxHeight == null) return res;
          const url =
            typeof input === 'string'
              ? input
              : input && input.url
                ? input.url
                : '';
          if (!/\.m3u8(?:[?#]|$)/i.test(url)) return res;
          const text = await res.clone().text();
          const rewritten = optimizeStreams(text);
          if (rewritten === text) return res;
          const headers = new Headers(res.headers);
          headers.delete('content-length');
          headers.set('content-type', 'application/vnd.apple.mpegurl');
          return new Response(rewritten, {
            status: res.status,
            statusText: res.statusText,
            headers
          });
        } catch (_) {
          return res;
        }
      };

      // IVS wasm worker patch — same maxHeight filter
      const NativeWorker = window.Worker;
      if (NativeWorker && !NativeWorker.__kcSmartPatched) {
        const IVS_WORKER_RE = /amazon-ivs-wasmworker|ivs-player|amazon-ivs/i;

        function makeWorkerBlob(originalWorkerUrl) {
          const code =
            "(() => {\n" +
            "'use strict';\n" +
            "const ORIGINAL_WORKER_URL = " +
            JSON.stringify(originalWorkerUrl) +
            ";\n" +
            "const ORIGIN = new URL(ORIGINAL_WORKER_URL);\n" +
            "// v1.3.74: göreli istekler için Worker dosyasının DİZİNİNİ taban al (sadece origin değil)\n" +
            "const WORKER_DIR = ORIGIN.origin + ORIGIN.pathname.replace(/[^/]*$/, '');\n" +
            "const nativeFetch = self.fetch.bind(self);\n" +
            "let maxHeight = " + JSON.stringify(maxHeight) + ";\n" +
            "try {\n" +
            "  const bc = new BroadcastChannel('kc-smart1080');\n" +
            "  bc.onmessage = (e) => {\n" +
            "    if (!e || !e.data) return;\n" +
            "    if (typeof e.data.maxHeight !== 'undefined') {\n" +
            "      maxHeight = e.data.maxHeight == null ? null : (parseInt(e.data.maxHeight, 10) || null);\n" +
            "    } else if (e.data.enabled === false) maxHeight = null;\n" +
            "    else if (e.data.enabled === true && e.data.maxHeight == null) maxHeight = 1080;\n" +
            "  };\n" +
            "} catch (_) {}\n" +
            "function abs(input) {\n" +
            "  if (typeof input === 'string') return new URL(input, WORKER_DIR).href;\n" +
            "  if (input instanceof Request) {\n" +
            "    const url = new URL(input.url, WORKER_DIR).href;\n" +
            "    return url === input.url ? input : new Request(url, input);\n" +
            "  }\n" +
            "  return input;\n" +
            "}\n" +
            "function urlOf(input) {\n" +
            "  if (typeof input === 'string') return new URL(input, WORKER_DIR).href;\n" +
            "  if (input instanceof Request) return new URL(input.url, WORKER_DIR).href;\n" +
            "  if (input && typeof input.url === 'string') return new URL(input.url, WORKER_DIR).href;\n" +
            "  return '';\n" +
            "}\n" +
            "function attrs(line) {\n" +
            "  const out = {};\n" +
            "  const s = line.slice(line.indexOf(':') + 1);\n" +
            "  const re = /([A-Z0-9-]+)=(\\\"(?:[^\\\"\\\\]|\\\\.)*\\\"|[^,]*)/g;\n" +
            "  let m;\n" +
            "  while ((m = re.exec(s))) out[m[1]] = m[2].replace(/^\\\"|\\\"$/g, '');\n" +
            "  return out;\n" +
            "}\n" +
            "function heightOf(streamAttrs) {\n" +
            "  const r = String(streamAttrs.RESOLUTION || '');\n" +
            "  let m = r.match(/^(\\d+)x(\\d+)$/i);\n" +
            "  if (m) return Math.min(Number(m[1]), Number(m[2]));\n" +
            "  m = r.match(/(?<!\\d)(160|180|240|360|480|540|720|1080|1440|2160)(?!\\d)/);\n" +
            "  return m ? Number(m[1]) : 0;\n" +
            "}\n" +
            "function nameHeight(name) {\n" +
            "  const m = String(name || '').match(/(?<!\\d)(160|180|240|360|480|540|720|1080|1440|2160)(?!\\d)/i);\n" +
            "  return m ? Number(m[1]) : 0;\n" +
            "}\n" +
            "function bandwidthOf(a) {\n" +
            "  const n = parseInt(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH || '0', 10);\n" +
            "  return isFinite(n) && n > 0 ? n : 0;\n" +
            "}\n" +
            "function heightFromBw(bw) {\n" +
            "  if (!bw) return 0;\n" +
            "  if (bw < 300000) return 160; if (bw < 600000) return 240; if (bw < 1200000) return 360;\n" +
            "  if (bw < 2500000) return 480; if (bw < 5000000) return 720; if (bw < 9000000) return 1080; return 1440;\n" +
            "}\n" +
            "function optimizeStreams(text) {\n" +
            "  if (maxHeight == null) return text;\n" +
            "  if (!text.includes('#EXTM3U') || !text.includes('#EXT-X-STREAM-INF')) return text;\n" +
            "  const lines = text.replace(/\\r\\n?/g, '\\n').split('\\n');\n" +
            "  const head = [], media = [], streams = [];\n" +
            "  for (let i = 0; i < lines.length; i++) {\n" +
            "    const line = lines[i];\n" +
            "    if (line.startsWith('#EXT-X-MEDIA:')) { media.push({ line, attrs: attrs(line) }); continue; }\n" +
            "    if (line.startsWith('#EXT-X-STREAM-INF:')) {\n" +
            "      streams.push({ info: line, uri: lines[++i] || '', attrs: attrs(line) });\n" +
            "      continue;\n" +
            "    }\n" +
            "    if (line) head.push(line);\n" +
            "  }\n" +
            "  if (!streams.length) return text;\n" +
            "  function streamH(s) {\n" +
            "    let h = heightOf(s.attrs);\n" +
            "    if (h) return h;\n" +
            "    const group = s.attrs.VIDEO || '';\n" +
            "    const related = media.find(m => m.attrs.TYPE === 'VIDEO' && m.attrs['GROUP-ID'] === group);\n" +
            "    h = nameHeight(related && related.attrs.NAME) || nameHeight(group) || nameHeight(s.info);\n" +
            "    if (h) return h;\n" +
            "    return heightFromBw(bandwidthOf(s.attrs));\n" +
            "  }\n" +
            "  let kept = streams.filter(s => { const h = streamH(s); return h > 0 && h <= maxHeight; });\n" +
            "  if (!kept.length) {\n" +
            "    let lowest = null, lowestScore = Infinity;\n" +
            "    for (const s of streams) {\n" +
            "      const h = streamH(s); const bw = bandwidthOf(s.attrs);\n" +
            "      const score = h > 0 ? h : (bw > 0 ? bw / 1000 : Infinity);\n" +
            "      if (score < lowestScore) { lowestScore = score; lowest = s; }\n" +
            "    }\n" +
            "    if (lowest) kept = [lowest]; else return text;\n" +
            "  }\n" +
            "  kept.sort((a, b) => streamH(b) - streamH(a));\n" +
            "  const validGroups = new Set(kept.map(s => s.attrs.VIDEO).filter(Boolean));\n" +
            "  const finalStreams = [];\n" +
            "  for (let i = 0; i < kept.length; i++) {\n" +
            "    let info = kept[i].info.replace(/,?DEFAULT=(YES|NO)/gi, '');\n" +
            "    info += i === 0 ? ',DEFAULT=YES' : ',DEFAULT=NO';\n" +
            "    finalStreams.push(info, kept[i].uri);\n" +
            "  }\n" +
            "  const keptMedia = media.filter(m => {\n" +
            "    if (m.attrs.TYPE !== 'VIDEO') return true;\n" +
            "    if (validGroups.size && !validGroups.has(m.attrs['GROUP-ID'])) return false;\n" +
            "    const name = String(m.attrs.NAME || '').toLowerCase();\n" +
            "    if (/^auto$|adaptive|otomatik/.test(name)) return false;\n" +
            "    return true;\n" +
            "  }).map(m => {\n" +
            "    let line = m.line;\n" +
            "    if (/AUTOSELECT=YES/i.test(line) && m.attrs.TYPE === 'VIDEO') line = line.replace(/AUTOSELECT=YES/gi, 'AUTOSELECT=NO');\n" +
            "    return Object.assign({}, m, { line: line });\n" +
            "  });\n" +
            "  return head.concat(keptMedia.map(m => m.line), finalStreams, ['']).join('\\n');\n" +
            "}\n" +
            "self.fetch = async function(input, init) {\n" +
            "  const response = await nativeFetch(abs(input), init);\n" +
            "  if (maxHeight == null) return response;\n" +
            "  const url = urlOf(input);\n" +
            "  if (!/\\.m3u8(?:[?#]|$)/i.test(url)) return response;\n" +
            "  try {\n" +
            "    const text = await response.clone().text();\n" +
            "    const rewritten = optimizeStreams(text);\n" +
            "    if (rewritten === text) return response;\n" +
            "    const headers = new Headers(response.headers);\n" +
            "    headers.delete('content-length');\n" +
            "    headers.set('content-type', 'application/vnd.apple.mpegurl');\n" +
            "    return new Response(rewritten, { status: response.status, statusText: response.statusText, headers });\n" +
            "  } catch (_) { return response; }\n" +
            "};\n" +
            "importScripts(ORIGINAL_WORKER_URL);\n" +
            "})();\n";
          return URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
        }

        // v1.3.75: Klasik IVS Worker'ları HER ZAMAN sarmala — kalite sonradan açılırsa mevcut
        // Worker'ın kendi fetch'inde filtre kayboluyordu (constructor'da kapalı kalıyordu).
        // Karar Worker'ın kendi fetch yolunda güncel maxHeight (BroadcastChannel) üzerinden verilir.
        // Module worker (type:'module') sarmalanmaz — importScripts() module worker'da çalışmaz.
        // v1.3.158: blob sarmalama hata verirse native'e düş — oynatıcı ölmesin / sekme kilitlenmesin
        window.Worker = class extends NativeWorker {
          constructor(url, options) {
            const absoluteUrl = new URL(String(url), location.href).href;
            const isModule = !!(options && options.type === 'module');
            // Kalite KAPALIYKEN IVS Worker'a hiç dokunma (readyState=1 / siyah ekran riski)
            if (!isModule && maxHeight != null && IVS_WORKER_RE.test(absoluteUrl)) {
              try {
                super(makeWorkerBlob(absoluteUrl), options);
                return;
              } catch (err) {
                try {
                  console.warn('[KC quality] IVS worker blob failed, native fallback', err);
                } catch (_) {}
              }
            }
            super(url, options);
          }
        };
        window.Worker.__kcSmartPatched = true;
      }

      let lastPosted = null;
      setInterval(() => {
        try {
          const key = maxHeight == null ? 'auto' : String(maxHeight);
          if (lastPosted === key) return;
          lastPosted = key;
          const bc = new BroadcastChannel('kc-smart1080');
          bc.postMessage({ enabled: maxHeight != null, maxHeight: maxHeight });
          try { bc.close(); } catch (_) {}
        } catch (_) {}
      }, 5000);
    }



    // --- Background watch: spoof visibility so Kick keeps counting XP ---
    // v1.3.142: DEFAULT OFF — sayfa açılışında spoof + event engeli Kick UI'yi siyah bırakıyordu.
    // Content script farm açılınca kickcontrol-bgwatch ile açar. blur/pagehide ASLA engellenmez.
    // v1.3.145: daha uzun boot grace + readyState kontrolü — "Sayfa Yanıt Vermiyor" / siyah ekran azaltıldı.
    if (!window.__kcVisSpoof) {
      window.__kcVisSpoof = true;
      let visSpoofOn = false; // v1.3.142: default OFF (eski true siteyi bozuyordu)
      window.__kcBgWatchOn = false;
      const pageBootAt = Date.now();
      // v1.3.145: 4→8 sn + document ready — Kick hydrate bitmeden spoof/activity yok
      const BOOT_GRACE_MS = 8000;

      function bootOk() {
        try {
          if (Date.now() - pageBootAt <= BOOT_GRACE_MS) return false;
          const rs = document.readyState;
          if (rs !== 'complete' && rs !== 'interactive') return false;
          return true;
        } catch (_) {
          return Date.now() - pageBootAt > BOOT_GRACE_MS;
        }
      }

      function applyVisSpoof(on) {
        visSpoofOn = !!on;
        window.__kcBgWatchOn = visSpoofOn;
      }

      window.addEventListener('message', (e) => {
        try {
          if (e.source !== window) return;
          const d = e.data;
          if (!d || d.source !== 'kickcontrol-bgwatch') return;
          if (typeof d.enabled === 'boolean') applyVisSpoof(d.enabled);
        } catch (_) {}
      });

      try {
        const proto = Document.prototype;
        const patch = (name, valueFn) => {
          const desc = Object.getOwnPropertyDescriptor(proto, name);
          if (desc && !desc.configurable) return;
          Object.defineProperty(proto, name, {
            configurable: true,
            enumerable: true,
            get: function () {
              // v1.3.145: spoof sadece boot bitti + farm açıkken
              if (visSpoofOn && bootOk()) return valueFn();
              return desc && desc.get ? desc.get.call(this) : valueFn();
            }
          });
        };
        patch('hidden', () => false);
        patch('visibilityState', () => 'visible');
        try {
          patch('webkitHidden', () => false);
          patch('webkitVisibilityState', () => 'visible');
        } catch (_) {}
      } catch (_) {}

      try {
        const origHasFocus = Document.prototype.hasFocus;
        if (typeof origHasFocus === 'function') {
          Document.prototype.hasFocus = function () {
            if (visSpoofOn && bootOk()) return true;
            return origHasFocus.call(this);
          };
        }
      } catch (_) {}

      try {
        // Sadece visibilitychange — blur/pagehide Kick UI / odak için gerekli, engelleme!
        const stopVis = (e) => {
          if (!visSpoofOn || !bootOk()) return;
          try {
            e.stopImmediatePropagation();
          } catch (_) {}
        };
        ['visibilitychange', 'webkitvisibilitychange'].forEach((ev) => {
          document.addEventListener(ev, stopVis, true);
          window.addEventListener(ev, stopVis, true);
        });
        // freeze: Page Lifecycle — sadece farm açıkken ve boot bittikten sonra
        // v1.3.145: stopImmediatePropagation yerine sadece preventDefault (daha az agresif)
        document.addEventListener('freeze', (e) => {
          if (!visSpoofOn || !bootOk()) return;
          try { e.preventDefault(); } catch (_) {}
        }, true);
      } catch (_) {}
    }

    // --- v1.3.140: Drop activity keepalive — güçlendirilmiş presence
    // normal: ~12 sn; aggressive: ~5 sn + down/up + scroll + focus + play + touch
    if (!window.__kcActivityKeep) {
      window.__kcActivityKeep = true;
      let actOn = false;
      let actAggressive = false;
      let actTimer = null;
      let actIntervalMs = 12000;
      let lastFireAt = 0;
      window.__kcActivityLastFire = 0;

      function pickVideo() {
        try {
          const list = [];
          document.querySelectorAll('video-player video, video.vjs-tech, main video, #video-player video, video').forEach((v) => {
            if (!(v instanceof HTMLVideoElement)) return;
            let w = 0, h = 0;
            try {
              const r = v.getBoundingClientRect();
              w = r.width || 0;
              h = r.height || 0;
            } catch (_) {}
            if (w < 40 && h < 40) return;
            list.push({ v, s: w * h + (!v.paused ? 5e6 : 0) + (v.readyState >= 2 ? 1e5 : 0) });
          });
          list.sort((a, b) => b.s - a.s);
          return list[0] ? list[0].v : null;
        } catch (_) {
          return null;
        }
      }

      function dispatchAll(target, type, opts) {
        try {
          if (type.indexOf('pointer') === 0 && typeof PointerEvent === 'function') {
            target.dispatchEvent(new PointerEvent(type, opts));
          } else if (type.indexOf('mouse') === 0 || type === 'click') {
            target.dispatchEvent(new MouseEvent(type, opts));
          } else if (type.indexOf('touch') === 0 && typeof TouchEvent === 'function') {
            try {
              const touch = new Touch({
                identifier: 1,
                target: target,
                clientX: opts.clientX,
                clientY: opts.clientY,
                screenX: opts.screenX,
                screenY: opts.screenY,
                pageX: opts.clientX,
                pageY: opts.clientY
              });
              target.dispatchEvent(new TouchEvent(type, {
                bubbles: true,
                cancelable: true,
                touches: type === 'touchend' ? [] : [touch],
                targetTouches: type === 'touchend' ? [] : [touch],
                changedTouches: [touch]
              }));
            } catch (_) {}
          } else {
            target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
          }
        } catch (_) {}
      }

      // v1.3.143: kullanıcı etkileşimi varken presence YAPMA (odak çalma / donma hissi)
      let lastUserActAt = 0;
      try {
        ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((t) => {
          document.addEventListener(t, (e) => {
            if (e.isTrusted) lastUserActAt = Date.now();
          }, true);
        });
      } catch (_) {}

      function fireActivity() {
        if (!actOn) return;
        try {
          // v1.3.145: boot / hydrate bitmeden presence yok (Sayfa Yanıt Vermiyor önlemi)
          try {
            if (typeof window.__kcVisSpoof !== 'undefined') {
              // pageBootAt + BOOT_GRACE aynı scope'ta değil; zaman + readyState ile koru
              if (document.readyState !== 'complete' && document.readyState !== 'interactive') return;
            }
          } catch (_) {}
          // v1.3.144: kullanıcı sohbet yazarken atla (2 sn); presence yine de düzenli çalışsın (drop ilerlemesi)
          if (Date.now() - lastUserActAt < 2000) return;
          const ae = document.activeElement;
          if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;

          const v = pickVideo();
          if (!v) return;
          // Sadece video — player parent'a event yok (daha az DOM / UI donması)
          const targets = [v];
          const baseX = 120 + Math.floor(Math.random() * 40);
          const baseY = 90 + Math.floor(Math.random() * 30);

          // v1.3.145: adım sayısı düşürüldü (agresif 2, normal 1) — main thread yükü azaltıldı
          const steps = actAggressive ? 2 : 1;
          for (let i = 0; i < steps; i++) {
            const x = baseX + i;
            const y = baseY + (i % 2);
            const opts = {
              bubbles: true,
              cancelable: true,
              view: window,
              clientX: x,
              clientY: y,
              screenX: x,
              screenY: y,
              pageX: x,
              pageY: y,
              movementX: i === 0 ? 0 : 1,
              movementY: 0,
              pointerId: 1,
              pointerType: 'mouse',
              isPrimary: true,
              buttons: 0
            };
            dispatchAll(v, 'pointermove', opts);
            dispatchAll(v, 'mousemove', opts);
          }

          // v1.3.145: normal modda sadece pointermove + play; down/up sadece agresif
          // (pointerdown/up bazı Kick UI handler'larını tetikleyip kilitliyordu)
          if (actAggressive) {
            const opts = {
              bubbles: true,
              cancelable: true,
              view: window,
              clientX: baseX,
              clientY: baseY,
              screenX: baseX,
              screenY: baseY,
              pointerId: 1,
              pointerType: 'mouse',
              isPrimary: true,
              button: 0,
              buttons: 1
            };
            dispatchAll(v, 'pointerdown', opts);
            dispatchAll(v, 'mousedown', opts);
            opts.buttons = 0;
            dispatchAll(v, 'pointerup', opts);
            dispatchAll(v, 'mouseup', opts);
          }
          try {
            // v1.3.179: paused VEYA EMPTY (readyState<2) — arka plan siyah ekran
            if (v && !v.ended && typeof v.play === 'function') {
              const dead = (v.readyState || 0) < 2 || (!(v.buffered && v.buffered.length) && (Number(v.currentTime)||0) < 0.5);
              if (v.paused || dead) {
                const p = v.play();
                if (p && typeof p.catch === 'function') p.catch(() => {});
              }
            }
          } catch (_) {}

          // visibility re-assert — sadece gerçekten gizliyse ve spoof açıksa (defineProperty spam yok)
          try {
            if (window.__kcBgWatchOn && document.visibilityState !== 'visible') {
              Object.defineProperty(document, 'visibilityState', {
                configurable: true, get: () => 'visible'
              });
              Object.defineProperty(document, 'hidden', {
                configurable: true, get: () => false
              });
            }
          } catch (_) {}

          lastFireAt = Date.now();
          window.__kcActivityLastFire = lastFireAt;
        } catch (_) {}
      }

      function setActivity(on, aggressive, intervalMs) {
        actOn = !!on;
        actAggressive = !!aggressive;
        if (typeof intervalMs === 'number' && intervalMs >= 3000) {
          actIntervalMs = intervalMs;
        } else {
          // v1.3.145: normal 10 sn (daha az main-thread yükü), agresif 6 sn
          actIntervalMs = actAggressive ? 3000 : 5000; // v1.3.183 arka plan — daha sık atış
        }
        if (actTimer) {
          clearInterval(actTimer);
          actTimer = null;
        }
        if (actOn) {
          // İlk ateş: boot grace sonrası (sayfa donmasın)
          setTimeout(() => { try { fireActivity(); } catch (_) {} }, 8500);
          actTimer = setInterval(fireActivity, actIntervalMs);
          // sekme gizlenince de tetikle
          try {
            document.addEventListener('visibilitychange', fireActivity, true);
          } catch (_) {}
        }
      }

      window.addEventListener('message', (e) => {
        try {
          if (e.source !== window) return;
          const d = e.data;
          if (!d || d.source !== 'kickcontrol-activity') return;
          if (typeof d.enabled === 'boolean') {
            setActivity(d.enabled, !!d.aggressive, d.intervalMs);
          }
        } catch (_) {}
      });
      // v1.3.183: pencere focus / sekme görünür olunca anında fire
      try {
        window.addEventListener('focus', () => { if (actOn) { try { fireActivity(); } catch (_) {} } }, true);
        document.addEventListener('visibilitychange', () => {
          if (actOn && document.visibilityState === 'visible') {
            setTimeout(() => { try { fireActivity(); } catch (_) {} }, 200);
          }
        }, true);
      } catch (_) {}

      // freeze / resume — Page Lifecycle
      try {
        document.addEventListener('resume', () => {
          if (actOn) fireActivity();
        }, true);
      } catch (_) {}
    }

    // --- v1.3.85: video.pause() çağıranı izle (kim duraklattı?) ---
    try {
      const MP = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
      if (MP && !MP.__kcPauseTrace) {
        const origPause = MP.pause;
        MP.pause = function () {
          try {
            const __n = Date.now();
            if (this && this.tagName === 'VIDEO' && !this.paused && !this.ended && (__n - (MP.__kcPT || 0) > 1000)) {
              MP.__kcPT = __n;
              const frames = String(new Error().stack || '').split('\n').slice(2, 6).map((x) =>
                x.trim().replace(/^at\s+/, '').replace(/https?:\/\/[^\s)]*\/([^\/\s)]+)/g, '$1')
              );
              window.postMessage({ source: 'kickcontrol-pause', stack: frames.join(' ← ').slice(0, 420) }, '*');
            }
          } catch (_) {}
          return origPause.apply(this, arguments);
        };
        MP.__kcPauseTrace = true;
      }
    } catch (_) {}


    // --- v1.3.110: Kick'in KENDİ gamification/ödül isteklerini pasif dinle (panel açılmadan gerçek süre için) ---
    try {
      if (!window.__kcGamiSniff) {
        window.__kcGamiSniff = true;
        const GAMI_RE = /kick\.com\/api\/.*(gamification|challenge|daily|reward|streak|watch[-_]?time|loyalty)/i;
        const prevF = window.fetch;
        window.fetch = function (input, init) {
          const p = prevF.apply(this, arguments);
          try {
            const url = String((input && input.url) || input || '');
            if (GAMI_RE.test(url) && !/\/claim(\?|$)/i.test(url)) {
              p.then((r) => {
                try {
                  r.clone().json().then((j) => {
                    try { window.postMessage({ source: 'kickcontrol-gami', url: url.replace(/\?.*$/, ''), json: j }, '*'); } catch (_) {}
                  }).catch(() => {});
                } catch (_) {}
              }).catch(() => {});
            }
          } catch (_) {}
          return p;
        };
      }
    } catch (_) {}

  } catch (e) {
    console.warn('[KC] page-hook', e);
  }
})();
