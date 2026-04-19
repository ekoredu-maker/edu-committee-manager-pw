// PWA 등록 스크립트 - v13.5
(function(){
  if (!('serviceWorker' in navigator)) return;
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', function(){
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });
  window.addEventListener('load', function(){
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(function(reg){
        console.info('[PWA] service worker registered', reg.scope);
        reg.update().catch(function(){});
        if (reg.waiting) reg.waiting.postMessage({type:'SKIP_WAITING'});
        reg.addEventListener('updatefound', function(){
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', function(){
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              worker.postMessage({type:'SKIP_WAITING'});
            }
          });
        });
      })
      .catch(function(err){ console.warn('[PWA] service worker registration failed', err); });
  });
})();
