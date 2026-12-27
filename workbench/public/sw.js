// The offline page contains no account data. Reconnect only navigates, never posts.
const landing = `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Contractor · 连接中断</title>
<style>
:root{color-scheme:light dark}body{font:16px/1.7 system-ui;background:Canvas;color:CanvasText;margin:0}
main{margin:18vh auto 0;max-width:26rem;padding:24px}
strong{color:light-dark(#1558d1,#96c2ff)}h1{font-size:1.5rem;margin:12px 0}
button{font:inherit;border:0;padding:12px 20px;border-radius:10px;background:#1558d1;color:white;cursor:pointer}
button:focus-visible{outline:3px solid currentColor;outline-offset:4px}
</style></head><body><main><strong>Contractor</strong><h1>连接中断</h1>
<p>联网后会重新核对账号和权限，回到刚才的位置。没有自动提交任何操作。</p>
<button type="button">重新连接</button></main>
<script>
// A new document can miss the browser's online event. Check only the public
// app shell, without cookies or a saved URL, before returning to the route.
const internal=/^#\\/(?:[a-zA-Z0-9_-]+\\/(?:home|chat|inbox|work|knowledge|project|agents|accounts)(?:\\/[a-zA-Z0-9_-]+)?|personal-chat(?:\\/[a-f0-9]{32})?|account|platform)(?:\\?[^#\\s]*)?$/;
function cleanRoute(){
  const fragment = location.hash;
  if (fragment.length > 1000 || !internal.test(fragment)) history.replaceState(history.state, '', '/');
}
cleanRoute();
let timer, checking = false, leaving = false;
function reconnect(){
  if (leaving) return;
  leaving = true;
  clearTimeout(timer);
  cleanRoute();
  history.replaceState({ ...history.state, contractorRecovering: true }, '');
  location.reload();
}
const delays = [250, 900, 2000, 6000, 15000];
function schedule(n = 0){
  if (checking || leaving || n >= delays.length || document.hidden || !navigator.onLine) return;
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (document.hidden || !navigator.onLine || leaving) return;
    checking = true;
    const controller = new AbortController();
    const limit = setTimeout(() => controller.abort(), 4500);
    try {
      const response = await fetch('/', { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
        redirect: 'error', signal: controller.signal });
      if (response.ok && (await response.text()).includes('name="workbench-style-nonce"')
          && !document.hidden && navigator.onLine) reconnect();
    } catch { /* Offline or captive portal. Keep the manual button available. */ }
    finally { clearTimeout(limit); checking = false; }
    schedule(n + 1);
  }, delays[n]);
}
document.querySelector('button').addEventListener('click',reconnect);
window.addEventListener('online', () => schedule());
document.addEventListener('visibilitychange', () => schedule());
// If the probe worked but the actual navigation failed, avoid a reload loop.
if (!history.state?.contractorRecovering) schedule();
</script></body></html>`;

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET'
      || url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith(fetch(event.request).catch(() => new Response(landing, {
    status: 503, headers: { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" }
  })));
});
