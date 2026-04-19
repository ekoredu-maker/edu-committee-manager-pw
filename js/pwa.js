// PWA 등록 스크립트
(function(){
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', function(){
    navigator.serviceWorker.register('./sw.js')
      .then(function(reg){ console.info('[PWA] service worker registered', reg.scope); })
      .catch(function(err){ console.warn('[PWA] service worker registration failed', err); });
  });
})();
