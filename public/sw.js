/* HM Calibration Log service worker: offline shell + expiry notifications. */
const CACHE = 'hm-shell-v11';
// spoken announcements (one file per item / tank): "please check now" (time is up) and "please check in five minutes"; kept for offline use
const VOICE = ['espresso', 'espresso_hot', 'espresso_cold']
  .concat(['hot_drip', 'iced_drip'].flatMap((st) => ['ethiopian', 'brazilian'].flatMap((b) => [`${st}_${b}`, ...[1, 2, 3, 4, 5, 6].map((n) => `${st}_${b}_t${n}`)])))
  .flatMap((n) => [`/voice/v2/expired_${n}.mp3`, `/voice/v2/soon_${n}.mp3`]);
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', ...VOICE];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    // network first, cached shell when offline
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  if (url.pathname.startsWith('/voice/')) {
    // spoken announcements: cache first, and answer Range requests with 206 (Safari/iPad audio needs it)
    e.respondWith(
      (async () => {
        let res = await caches.match(url.pathname);
        if (!res) {
          res = await fetch(url.pathname);
          if (res.ok) caches.open(CACHE).then((c) => c.put(url.pathname, res.clone()));
        }
        const range = /^bytes=(\d+)-(\d*)$/.exec(e.request.headers.get('range') || '');
        if (!range || !res.ok) return res;
        const buf = await res.arrayBuffer();
        const start = Number(range[1]);
        const end = Math.min(range[2] ? Number(range[2]) : buf.byteLength - 1, buf.byteLength - 1);
        if (start >= buf.byteLength) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${buf.byteLength}` } });
        return new Response(buf.slice(start, end + 1), {
          status: 206,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Range': `bytes ${start}-${end}/${buf.byteLength}`, 'Content-Length': String(end - start + 1) },
        });
      })(),
    );
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/ocr/')) {
    // hashed files never change: cache first
    e.respondWith(
      caches.match(e.request).then(
        (hit) =>
          hit ||
          fetch(e.request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(e.request, copy));
            }
            return res;
          }),
      ),
    );
  }
});

const LABELS = {
  en: { espresso_hot: 'Espresso · Machine 1', espresso_cold: 'Espresso · Machine 2', espresso: 'Espresso · Machine', hot_drip: 'Hot drip', iced_drip: 'Iced drip', ethiopian: 'Ethiopian', brazilian: 'Brazilian', expired: 'please check now', title: 'Please check now', body: 'Open the board to check.', okTitle: 'HM Calibration Log', okBody: 'Notifications are working on this device.', gcTitle: 'Grind check due', gcBody: 'Do the KRUVE + TDS check for this shift:' },
  ar: { espresso_hot: 'إسبريسو · ماكينة 1', espresso_cold: 'إسبريسو · ماكينة 2', espresso: 'إسبريسو · الماكينة', hot_drip: 'مقطّرة ساخنة', iced_drip: 'مقطّرة مثلّجة', ethiopian: 'إثيوبي', brazilian: 'برازيلي', expired: 'يرجى التحقق الآن', title: 'يرجى التحقق الآن', body: 'افتح اللوحة للتحقق.', okTitle: 'سجل المعايرة', okBody: 'الإشعارات تعمل على هذا الجهاز.', gcTitle: 'فحص الطحن مطلوب', gcBody: 'قم بفحص كروفي و TDS لهذه الوردية:' },
};

function label(L, slot) {
  const [st, bean] = slot.split(':');
  return bean ? `${L[st]} · ${L[bean]}` : L[st];
}

self.addEventListener('push', (e) => {
  e.waitUntil(
    (async () => {
      const lang = (self.navigator.language || 'en').startsWith('ar') ? 'ar' : 'en';
      const L = LABELS[lang];
      let title = L.title;
      let body = L.body;
      try {
        const res = await fetch('/api/state', { credentials: 'same-origin' });
        if (res.ok) {
          const s = await res.json();
          const now = s.now;
          const latest = {};
          for (const b of s.batches) {
            const key = b.s + '#' + (b.k || 1); // each drip tank has its own batch
            if (!b.v && (!latest[key] || latest[key].t < b.t)) latest[key] = b;
          }
          // same rules as the board: an emptied tank, a machine that is off and an item marked N/A are not expired
          const na = (s.store && s.store.na) || [];
          const off = (slot) => (s.downs || []).some((d) => d.s === slot && d.on == null);
          const expired = Object.values(latest).filter((b) => !b.e && b.x <= now && now - b.x < 10 * 60 * 1000 && !na.includes(b.s) && !off(b.s));
          if (expired.length) body = expired.map((b) => `${label(L, b.s)}${b.k > 1 ? ' #' + b.k : ''} — ${L.expired}`).join('\n');
          else if (s.due && s.due.length) {
            title = L.gcTitle;
            body = `${L.gcBody} ${s.due.map((b) => L[b]).join(', ')}`;
          } else {
            // nothing expired just now: this was a test from the More screen
            title = L.okTitle;
            body = L.okBody;
          }
        }
      } catch {
        /* show generic text */
      }
      await self.registration.showNotification(title, {
        body,
        tag: 'hm-expired',
        renotify: true,
        requireInteraction: true,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        vibrate: [300, 120, 300, 120, 300],
      });
    })(),
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) if ('focus' in c) return c.focus();
      return self.clients.openWindow('/');
    }),
  );
});
