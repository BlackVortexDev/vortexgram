// Shared mini-app bridge. Runs inside a sandboxed iframe (allow-scripts
// allow-forms, NO allow-same-origin) so it has an opaque origin and cannot read
// the parent's cookies/localStorage/token. Communication is postMessage only,
// restricted by the parent to these command names and small JSON payloads.
(function () {
  'use strict';
  var params = new URLSearchParams(location.search || '');
  var theme = params.get('theme') === 'day' ? 'day' : 'night';
  document.documentElement.setAttribute('data-theme', theme);
  var APP = params.get('app') || '';
  var context = null;
  var submitted = false;

  function post(msg) {
    try { parent.postMessage(Object.assign({ vx: 1, app: APP }, msg), '*'); } catch (e) {}
  }
  function onReady(fn) {
    window.addEventListener('message', function (ev) {
      if (ev.source !== parent) return;
      var d = ev.data;
      if (!d || typeof d !== 'object' || d.vx !== 1) return;
      if (d.type === 'vx-miniapp-context') {
        context = d.context && typeof d.context === 'object' ? d.context : {};
        fn(context);
      }
    });
    post({ type: 'vx-miniapp-ready' });
  }
  function submit(data) {
    if (submitted) return;
    submitted = true;
    post({ type: 'vx-miniapp-submit', data: data });
    setTimeout(function () { submitted = false; }, 1200);
  }
  function showResult(text) {
    var box = document.getElementById('ma-result');
    if (!box) return;
    box.hidden = false;
    box.textContent = text;
  }
  function close() { post({ type: 'vx-miniapp-close' }); }
  window.VXMiniApp = { app: APP, post: post, onReady: onReady, submit: submit, showResult: showResult, close: close };
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-ma-close]') : null;
    if (btn) close();
  });
  // Escape while focus is inside the sandboxed iframe still closes the sheet:
  // keydown inside the frame never reaches the parent document, so the bridge
  // forwards it through the allow-listed `vx-miniapp-close` message.
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
})();
