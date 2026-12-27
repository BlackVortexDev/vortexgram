(function () {
  'use strict';
  var api = window.VXMiniApp;
  var titleEl = document.getElementById('cal-title');
  var dateEl = document.getElementById('cal-date');
  var timeEl = document.getElementById('cal-time');
  var reminderEl = document.getElementById('cal-reminder');
  var noteEl = document.getElementById('cal-note');
  var submitBtn = document.getElementById('cal-submit');

  function pad(n) { return String(n).length < 2 ? '0' + n : String(n); }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function refresh() {
    submitBtn.disabled = !titleEl.value.trim() || !dateEl.value || !timeEl.value;
  }
  [titleEl, dateEl, timeEl].forEach(function (el) { el.addEventListener('input', refresh); });
  submitBtn.addEventListener('click', function () {
    var data = {
      title: titleEl.value.replace(/\s+/g, ' ').trim(),
      date: dateEl.value,
      time: timeEl.value,
      reminder: reminderEl.value || 'none',
      note: noteEl.value.replace(/\s+/g, ' ').trim(),
    };
    if (!data.title || !data.date || !data.time) return;
    api.submit(data);
    api.showResult('رویداد «' + data.title + '» برای ' + data.date + ' ساعت ' + data.time + ' ثبت شد.');
  });

  api.onReady(function (ctx) {
    dateEl.value = today();
    var c = ctx && ctx.event ? ctx.event : null;
    if (c) {
      if (c.title) titleEl.value = String(c.title);
      if (c.date) dateEl.value = String(c.date);
      if (c.time) timeEl.value = String(c.time);
      if (c.reminder) reminderEl.value = String(c.reminder);
      if (c.note) noteEl.value = String(c.note);
    }
    refresh();
  });
})();
