// Only handle the app shell. No offline copy of user data and no replay of mutations.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET'
      || url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>Contractor · 连接中断</title><style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:17px system-ui;padding:18vh 7vw}a{display:inline-block;padding:12px 20px;border-radius:12px;background:#1558d1;color:white;text-decoration:none}</style>'
    + '<main><strong>Contractor</strong><h1>连接中断</h1><p>请检查网络，连上后再打开工作台。</p><a href="">重新连接</a></main></html>',
    { status: 503, headers: { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});
