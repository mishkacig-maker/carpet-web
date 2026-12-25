const C='carpet-98a67d92';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin)return;
 const net=()=>fetch(e.request.mode==='navigate'?u.href:e.request,{cache:'no-cache'}).then(r=>{if(r.ok){const c=r.clone();e.waitUntil(caches.open(C).then(k=>k.put(e.request,c)))}return r});
 e.respondWith(u.pathname.endsWith('data.js')?caches.match(e.request).then(r=>r||net()):net().catch(()=>caches.match(e.request)))});
