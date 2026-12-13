(function () {
  /* Özellikler penceresi: eklentideki tüm özelliklerin kısa özeti (Menü çubuğu › Özellikler) */
  const KC = (window.KickControl = window.KickControl || {});
  const ID = 'kc-features';

  const GROUPS = [
    ['Farm — Drops', [
      ['Drop farm', 'Seçtiğin kampanyaların drop yayınlarını otomatik izler; hedef bitince sıradakine geçer.'],
      ['Otomatik claim', 'Hazır olan ödülleri kendiliğinden alır.'],
      ['Drop HUD / Kompakt HUD', 'Drop ilerlemesini ekranda küçük bir panelde gösterir (kompakt = daha küçük).'],
      ['Kampanya paneli', 'Aktif kampanyaları listeler, hangilerini farmlayacağını seçersin.'],
      ['Yenile / Claim / Log', 'Kampanyaları yeniler, ödül almayı dener, kanal geçişlerinin kaydını açar.']
    ]],
    ['Farm — Level', [
      ['Level Bot', 'Canlı kanalları gezerek izleme XP\'si (level) kazandırır; yayın kapanır ya da bozulursa kanalı değiştirir.'],
      ['Level XP paneli', 'Seviye, yüzde, saatlik XP, tahmini süre ve oturum kazancını gösterir; profil resminde ilerleme halkası çıkar.'],
      ['Min. izleyici', 'Level bot yalnızca bu sayıdan fazla izleyicisi olan kanallara girer.']
    ]],
    ['Koruma', [
      ['Anti-stuck', 'Yayın durursa, kare donarsa ya da siyah ekranda kalırsa videoyu yeniden oynatır; 3 kademeli müdahale + sayfa yenileme.'],
      ['Sekmeyi aktif tut', 'Sekme arka planda ya da başka pencerede bile Kick\'in izleniyor saymasını (XP/drop) sürdürür: visibilityState, hasFocus ve visibilitychange olaylarını spoof\'lar.'],
      ['Yayın sessize alınmasın', 'Video sessize alınırsa sesi geri açar (kapatırsan elle sessize alabilirsin).'],
      ['Drop activity (sürekli tetik)', 'Farm açıkken ~6 sn\'de bir hafif pointermove/mousemove üretir; agresif presence açıksa ~4 sn\'de bir pointerdown/up da eklenir. Drops API güncel adresine (web.kick.com) gönderilir.'],
      ['Agresif presence (çift tarayıcı)', 'Bu sekmenin sayılma şansını artırır: ~4 sn\'de bir pointerdown/up + ses zorlama + no_mute/bg_watch otomatik açılır. Kick presence sistemi oturum bazlı çalışır — garanti değil.'],
      ['Onarıcı (pencere küçülünce)', 'Takılma/dondurma durumunu 2.5–5 sn ticklerle izler; 3 kademede müdahale eder (boşluk atla → yeniden oynat → güçlü onarım). Pencere küçülünce de çalışır.'],
      ['Gecikmede otomatik onar', 'Yayın belirlenen eşik saniyesinden fazla geride kalırsa seekToLive ile otomatik canlıya geçer.'],
      ['Gecikme eşiği (sn)', 'Otomatik canlıya geçişin kaç saniye gecikmede başlayacağı. Altında Gecikme rakamı canlı görünür.'],
      ['Gecikmeyi düzelt', 'Anında canlı yayına geçer ("Canlı Yayına Geç"); kısayol atanabilir.'],
      ['Durum kutusu', 'Tampon, çözünürlük ve takılma durumunu gösteren küçük kutu.']
    ]],
    ['Yayın kontrolü', [
      ['Yayını düzelt', 'Oynatıcıyı toparlar; takılmışsa canlıya atlatıp yeniden başlatır.'],
      ['Sonraki yayın', 'Hemen başka bir yayına geçer.'],
      ['Yayın: 160p kalite', 'Veri/CPU tasarrufu için yayını en düşük kaliteye sabitler.']
    ]],
    ['Ekstra', [
      ['Kick Adblock', 'Sayfadaki reklam ve sponsor bannerlarını gizler.'],
      ['Koordinat seçici', 'Ekranda bir nokta/kare seçip koordinatını verir; pencere konumlarını ayarlamak için kullanılır.']
    ]],
    ['Pencereler ve ayarlar', [
      ['Dashboard', 'Yayın, Drops ve Level durumunu, drop ilerlemesini (%) ve kısayol listesini tek küçük pencerede toplar (Düzelt / Sonraki / Claim düğmeleriyle).'],
      ['Hata günlüğü', 'Eklenti uyarı/hatalarını ve drop farm kararlarının nedenlerini kaydeder; kopyala / indir / temizle.'],
      ['Geçiş logu', 'Son kanal geçişlerini ve nedenlerini listeler.'],
      ['Kısayollar', 'Menüyü açma, farm/bot, sonraki yayın, yayını/gecikmeyi düzelt vb. için tuş atarsın (çift tıkla = sil).'],
      ['Saydamlık / Menü boyutu', 'Her pencerenin arka plan, başlık, dış çerçeve ve yazı saydamlığını ve menü boyutunu ayarlar.'],
      ['Config', 'Tüm ayarları JSON dosyasına yedekler, geri yükler ya da sıfırlar.']
    ]]
  ];

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

  function build() {
    if (document.getElementById(ID)) return;
    const el = document.createElement('div');
    el.id = ID;
    el.innerHTML =
      '<div class="kf-title" id="kf-title"><span>Özellikler</span><span class="kf-x" id="kf-x" title="Kapat">×</span></div>' +
      '<div class="kf-body">' +
      GROUPS.map((g) =>
        '<div class="kf-g"><div class="kf-gh">' + esc(g[0]) + '</div>' +
        g[1].map((r) => '<div class="kf-r"><b>' + esc(r[0]) + '</b><span>' + esc(r[1]) + '</span></div>').join('') +
        '</div>'
      ).join('') +
      '</div>';
    document.documentElement.appendChild(el);
    try { KC.applyPos && KC.applyPos(el, 'pos_features', { x: 120, y: 90 }); } catch (_) {}
    try { KC.makeDraggable && KC.makeDraggable(el, el.querySelector('#kf-title'), 'pos_features'); } catch (_) {}
    el.querySelector('#kf-x').onclick = () => el.remove();
  }

  KC.toggleFeatures = function () {
    const old = document.getElementById(ID);
    if (old) old.remove();
    else build();
  };
})();
