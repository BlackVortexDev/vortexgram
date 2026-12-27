(function () {
  'use strict';
  var api = window.VXMiniApp;
  var box = document.getElementById('poll-options');
  var addBtn = document.getElementById('poll-add');
  var submitBtn = document.getElementById('poll-submit');
  var countEl = document.getElementById('poll-count');
  var questionEl = document.getElementById('poll-question');
  var MAX = 6;

  function rows() { return Array.prototype.slice.call(box.querySelectorAll('.vx-ma-option-row')); }
  function addRow(value) {
    if (rows().length >= MAX) return;
    var row = document.createElement('div');
    row.className = 'vx-ma-option-row';
    var input = document.createElement('input');
    input.className = 'vx-ma-input';
    input.type = 'text';
    input.maxLength = 80;
    input.placeholder = 'گزینه ' + (rows().length + 1);
    if (value) input.value = String(value);
    input.addEventListener('input', refresh);
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'vx-ma-chip-del';
    del.setAttribute('aria-label', 'حذف گزینه');
    del.textContent = '×';
    del.addEventListener('click', function () {
      if (rows().length <= 2) return;
      row.remove();
      refresh();
    });
    row.appendChild(input);
    row.appendChild(del);
    box.appendChild(row);
    refresh();
  }
  function values() {
    return rows().map(function (r) { return r.querySelector('input').value.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  }
  function refresh() {
    var n = rows().length;
    countEl.textContent = n + ' از ' + MAX + ' گزینه';
    addBtn.disabled = n >= MAX;
    submitBtn.disabled = !questionEl.value.trim() || values().length < 2;
  }
  addBtn.addEventListener('click', function () { addRow(''); });
  questionEl.addEventListener('input', refresh);
  submitBtn.addEventListener('click', function () {
    var q = questionEl.value.replace(/\s+/g, ' ').trim();
    var opts = values();
    if (!q || opts.length < 2) return;
    api.submit({ question: q, options: opts.slice(0, MAX) });
    api.showResult('نظرسنجی ارسال شد: «' + q + '» با ' + opts.length + ' گزینه.');
  });

  api.onReady(function (ctx) {
    var src = ctx && ctx.poll && Array.isArray(ctx.poll.options) ? ctx.poll : null;
    if (src && src.question) questionEl.value = String(src.question);
    if (src && src.options && src.options.length >= 2) {
      src.options.slice(0, MAX).forEach(function (o) { addRow(o); });
    } else {
      addRow('');
      addRow('');
    }
    refresh();
  });
})();
