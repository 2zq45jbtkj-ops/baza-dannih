/* ============================================================
   mobile.js — база на телефоне (16.12, Николай).
   Подключён в <head> синхронно, ДО скрипта замка (#site-lock):
   1) вход из приложения ДЗ: ссылка вида baza-dannih.vercel.app/?m=1#t=<токен>
      — токен преподавателя кладём туда же, куда его кладёт форма пароля
      (bd_auth_token + bd_auth_ts), и сразу стираем из адреса;
   2) на узком экране (или ?m=1) включаем режим телефона: viewport по ширине
      устройства (по умолчанию сайт зафиксирован на 1280) и класс html.apt-m;
   3) в режиме телефона: верхняя панель с кнопкой списка учеников (список
      выезжает слева), календарь показывает один день — полоска Пн…Вс сверху
      и свайп влево/вправо; всё остальное раскладывает mobile.css.
   Логику index.html не трогаем.
   ============================================================ */
(function () {
  var html = document.documentElement;
  var qs = new URLSearchParams(location.search);

  // --- 1. токен из приложения ---
  var m = /(?:^#|&)t=([^&]+)/.exec(location.hash || '');
  if (m) {
    try {
      localStorage.setItem('bd_auth_token', decodeURIComponent(m[1]));
      localStorage.setItem('bd_auth_ts', String(Date.now()));
    } catch (e) {}
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  }

  // --- 2. режим телефона ---
  var inApp = qs.get('m') === '1';
  try { if (inApp) sessionStorage.setItem('apt_m', '1'); } catch (e) {}
  var forced = inApp; try { forced = forced || sessionStorage.getItem('apt_m') === '1'; } catch (e) {}
  var small = Math.min(screen.width || 9999, window.innerWidth || 9999) < 760;
  if (!(forced || small)) return;
  html.classList.add('apt-m');
  if (inApp || forced) html.classList.add('apt-inapp');
  var vp = document.querySelector('meta[name="viewport"]');
  if (vp) vp.setAttribute('content', 'width=device-width, initial-scale=1, viewport-fit=cover');

  // --- 3. интерфейс ---
  var DOW = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  var calDay = null; // индекс 0..6 выбранного дня на текущей неделе

  function bar() {
    if (document.getElementById('aptMBar')) return;
    var b = document.createElement('div');
    b.id = 'aptMBar';
    b.innerHTML = '<button id="aptMMenu" aria-label="Ученики"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>' +
      '<div id="aptMTitle">База учеников</div>' +
      '<button id="aptMCal" aria-label="Календарь"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></button>';
    document.body.appendChild(b);
    var sh = document.createElement('div'); sh.id = 'aptMShade'; document.body.appendChild(sh);
    document.getElementById('aptMMenu').onclick = function () { html.classList.toggle('apt-m-open'); };
    sh.onclick = function () { html.classList.remove('apt-m-open'); };
    document.getElementById('aptMCal').onclick = function () {
      html.classList.remove('apt-m-open');
      var c = document.getElementById('calendarNavBtn'); c && c.click();
    };
  }

  // Выбрали ученика или календарь в списке — список закрываем.
  document.addEventListener('click', function (e) {
    if (!html.classList.contains('apt-m-open')) return;
    var t = e.target.closest && e.target.closest('.sidebar .student-item, #calendarNavBtn');
    if (t && !e.target.closest('.sb-head')) setTimeout(function () { html.classList.remove('apt-m-open'); }, 60);
  }, true);

  function title() {
    var t = document.getElementById('aptMTitle'); if (!t) return;
    var n = document.querySelector('#mainArea .student-header-name, #mainArea #nameField');
    var c = document.querySelector('#mainArea .cal-title');
    t.textContent = c ? 'Календарь' : (n ? n.textContent.trim() : 'База учеников');
  }

  // --- календарь: один день ---
  function todayIdx(heads) {
    for (var i = 0; i < heads.length; i++) if (heads[i].classList.contains('cal-head-today')) return i;
    return -1;
  }
  function calendar() {
    var grid = document.querySelector('#mainArea .cal-grid'); if (!grid) { calDay = null; return; }
    var heads = grid.querySelectorAll('.cal-head'), cols = grid.querySelectorAll('.cal-col');
    if (heads.length !== 7 || cols.length !== 7) return;
    if (calDay == null) { var t = todayIdx(heads); calDay = t >= 0 ? t : 0; }
    var strip = document.getElementById('aptDayStrip');
    if (!strip || strip.parentNode !== grid.parentNode) {
      strip = document.createElement('div'); strip.id = 'aptDayStrip';
      grid.parentNode.insertBefore(strip, grid);
      strip.addEventListener('click', function (e) {
        var b = e.target.closest('[data-d]'); if (!b) return;
        calDay = +b.getAttribute('data-d'); calendar();
      });
      swipe(grid);
    }
    var h = '';
    for (var i = 0; i < 7; i++) {
      var num = (heads[i].querySelector('.cal-head-num') || {}).textContent || '';
      var busy = cols[i].querySelectorAll('.cal-ev').length;
      h += '<button data-d="' + i + '" class="' + (i === calDay ? 'on' : '') + (heads[i].classList.contains('cal-head-today') ? ' today' : '') + '"><span>' + DOW[i] + '</span><b>' + num + '</b><i>' + (busy ? busy : '') + '</i></button>';
    }
    if (strip.innerHTML !== h) strip.innerHTML = h;
    for (var k = 0; k < 7; k++) {
      heads[k].classList.toggle('apt-m-day', k === calDay);
      cols[k].classList.toggle('apt-m-day', k === calDay);
    }
  }
  function swipe(el) {
    var x0 = null, y0 = 0;
    el.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (x0 == null) return;
      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      if (dx < 0) { if (calDay < 6) { calDay++; calendar(); } else { calDay = 0; var n = document.getElementById('calNext'); n && n.click(); } }
      else { if (calDay > 0) { calDay--; calendar(); } else { calDay = 6; var p = document.getElementById('calPrev'); p && p.click(); } }
    }, { passive: true });
  }

  function enhance() { bar(); title(); calendar(); }
  function start() {
    enhance();
    var busy = false, mo = new MutationObserver(function () { if (busy) return; busy = true; try { enhance(); } finally { mo.takeRecords(); busy = false; } });
    mo.observe(document.body, { childList: true, subtree: true });
    // Кнопка «Сегодня» в календаре: возвращаем выбор на сегодняшний день.
    document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('#calToday')) calDay = null; }, true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
