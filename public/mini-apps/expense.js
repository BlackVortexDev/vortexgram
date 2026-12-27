(function () {
  'use strict';
  var api = window.VXMiniApp;
  var list = document.getElementById('exp-people');
  var addBtn = document.getElementById('exp-add');
  var submitBtn = document.getElementById('exp-submit');
  var totalEl = document.getElementById('exp-total');
  var titleEl = document.getElementById('exp-title');
  var summary = document.getElementById('exp-summary');
  var MAX = 20;
  var fa = function (n) { try { return Number(n).toLocaleString('fa-IR'); } catch (e) { return String(n); } };

  function rows() { return Array.prototype.slice.call(list.querySelectorAll('.vx-ma-option-row')); }
  function addPerson(name) {
    if (rows().length >= MAX) return;
    var row = document.createElement('div');
    row.className = 'vx-ma-option-row';
    var input = document.createElement('input');
    input.className = 'vx-ma-input';
    input.type = 'text';
    input.maxLength = 40;
    input.placeholder = 'نام نفر ' + (rows().length + 1);
    input.value = name || '';
    input.addEventListener('input', refresh);
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'vx-ma-chip-del';
    del.setAttribute('aria-label', 'حذف نفر');
    del.textContent = '×';
    del.addEventListener('click', function () {
      if (rows().length <= 2) return;
      row.remove();
      refresh();
    });
    row.appendChild(input);
    row.appendChild(del);
    list.appendChild(row);
    refresh();
  }
  function names() {
    return rows().map(function (r, i) {
      return (r.querySelector('input').value || '').replace(/\s+/g, ' ').trim() || ('نفر ' + fa(i + 1));
    });
  }
  function refresh() {
    var n = rows().length;
    addBtn.disabled = n >= MAX;
    var total = Number(totalEl.value);
    var valid = Number.isFinite(total) && total > 0 && n >= 2;
    submitBtn.disabled = !valid;
    if (valid) {
      var share = Math.round(total / n);
      summary.hidden = false;
      summary.textContent = 'سهم هر نفر: ' + fa(share) + ' تومان — ' + fa(total) + ' تومان بین ' + fa(n) + ' نفر';
    } else {
      summary.hidden = true;
    }
  }
  addBtn.addEventListener('click', function () { addPerson(''); });
  totalEl.addEventListener('input', refresh);
  submitBtn.addEventListener('click', function () {
    var total = Number(totalEl.value);
    var people = names();
    if (!Number.isFinite(total) || total <= 0 || people.length < 2) return;
    var perPerson = Math.round(total / people.length);
    var data = {
      title: (titleEl.value || '').replace(/\s+/g, ' ').trim() || 'تقسیم هزینه',
      total: total,
      perPerson: perPerson,
      people: people,
    };
    api.submit(data);
    api.showResult('ارسال شد: ' + data.title + ' — سهم هر نفر ' + fa(perPerson) + ' تومان.');
  });

  api.onReady(function (ctx) {
    if (ctx && ctx.expense && Array.isArray(ctx.expense.people)) {
      if (ctx.expense.title) titleEl.value = String(ctx.expense.title);
      if (ctx.expense.total) totalEl.value = String(ctx.expense.total);
      ctx.expense.people.slice(0, MAX).forEach(function (p) { addPerson(String(p)); });
      if (rows().length < 2) { addPerson(''); addPerson(''); }
    } else {
      addPerson('من');
      addPerson('');
    }
    refresh();
  });
})();
