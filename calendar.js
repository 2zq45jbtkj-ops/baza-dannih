/* ============================================================
   КАЛЕНДАРЬ — недельная сетка с уроками.

   Отдельный файл, а не очередная тысяча строк в index.html: всё,
   что календарю нужно от основного приложения, перечислено здесь
   в одном месте (см. «Контракт» ниже). Остальной код про него
   знает ровно две вещи — state.view и renderCalendarView().

   Контракт с index.html:
     state.view            'student' | 'calendar'
     state.data.students   [{id, name, status}]
     state.activeStudentId
     render()              перерисовать всё приложение
     apiGet / apiSend      тонкие обёртки над fetch
     setStudentView(id)    открыть карточку ученика (см. index.html)

   Время НЕ хранится как timestamptz: событие — это локальная дата
   плюс минуты от полуночи (см. комментарий к calendar_events в
   api/_db.js). Благодаря этому здесь нет ни одного перевода часовых
   поясов, а урок «вторник 18:00» остаётся вторником 18:00.
   ============================================================ */

const CAL_DAY_START = 7;   // первый час в сетке
const CAL_DAY_END   = 23;  // последний (граница, не рисуется строкой)
const CAL_PX_PER_MIN = 0.85;

// Три категории, а не две: «личное время» — это НЕ урок (спорт, семья,
// отдых), поэтому у него свой цвет и ученик к нему не привязывается.
// Порядок ключей задаёт порядок в легенде и в выпадающем списке.
const CAL_SOURCES = {
  personal: { label: 'МОИ',           color: 'var(--terracotta)', option: 'МОИ',               blank: 'Урок' },
  studio:   { label: 'ЛЗ',            color: 'var(--blue)',       option: 'ЛЗ',                blank: 'Занятие в студии' },
  life:     { label: 'Личное время',  color: 'var(--cal-life)',   option: 'Личное время',      blank: 'Личное время' }
};

// У «личного времени» нет ученика: поле «Кто» для него прячется, а уже
// проставленный studentId обнуляется при сохранении.
function calIsLesson(source){ return source !== 'life'; }

const calState = {
  weekStart: calMonday(new Date()),
  events: [],
  loading: false,
  error: null,
  editing: null,     // черновик события в модалке, либо null
  conflicts: [],     // накладки на 90 дней вперёд (с сервера, part=conflicts)
  notify: null,      // {id, oldDay, oldStart, name} — после переноса урока ученика
  tick: null         // id интервала, двигающего бегунок
};

/* ---------- мелкие помощники ---------- */

function calEsc(s){
  return String(s == null ? '' : s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function calMonday(d){
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  // getDay(): воскресенье = 0, а неделя у нас начинается с понедельника
  const shift = (x.getDay() + 6) % 7;
  x.setDate(x.getDate() - shift);
  return x;
}

function calAddDays(d, n){
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

// Локальный ISO-день. Намеренно НЕ toISOString(): тот переводит в UTC и
// в Москве до 03:00 возвращает вчерашнюю дату.
function calISO(d){
  const p = (n)=> String(n).padStart(2,'0');
  return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate());
}

function calHM(min){
  const p = (n)=> String(n).padStart(2,'0');
  return p(Math.floor(min/60)) + ':' + p(min%60);
}

function calParseHM(s){
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s||'').trim());
  if(!m) return null;
  const h = Number(m[1]), mm = Number(m[2]);
  if(h > 23 || mm > 59) return null;
  return h*60 + mm;
}

function calNowMin(){
  const n = new Date();
  return n.getHours()*60 + n.getMinutes();
}

// Дробные минуты — для заливки и бегунка. Целых минут мало: при шаге в
// минуту заливка дёргалась бы рывками, а весь смысл в плавности.
function calNowMinF(){
  const n = new Date();
  return n.getHours()*60 + n.getMinutes() + n.getSeconds()/60;
}

function calIsRunning(ev){
  const m = calNowMinF();
  return m >= ev.startMin && m < ev.endMin;
}

// Сколько события уже прошло, в процентах от его длительности.
function calProgressPct(ev){
  const span = ev.endMin - ev.startMin;
  if(span <= 0) return 0;
  return Math.max(0, Math.min(100, ((calNowMinF() - ev.startMin) / span) * 100));
}

// Подпись у идущего события: не диапазон времени, а сколько осталось —
// на ходу это единственное, что хочется знать. Коротко («ещё 39 мин»,
// не «осталось 39 мин»): колонка дня узкая, длинная строка переносилась
// на две и выдавливала название с местом за край блока.
function calLeftLabel(ev){
  const left = Math.max(0, Math.ceil(ev.endMin - calNowMinF()));
  return left >= 60
    ? `ещё ${Math.floor(left/60)} ч ${left%60} мин`
    : `ещё ${left} мин`;
}

const CAL_DOW = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
const CAL_MONTHS = ['января','февраля','марта','апреля','мая','июня',
                    'июля','августа','сентября','октября','ноября','декабря'];

function calStudentName(id){
  const s = (state.data.students || []).find(x => x.id === id);
  return s ? s.name : '';
}

// Что показать в блоке: явный заголовок, иначе имя ученика, иначе «Урок».
function calTitleOf(ev){
  const src = CAL_SOURCES[ev.source] || CAL_SOURCES.personal;
  // Бот записи сохраняет студийные занятия как «ЛЗ: Имя» (или просто «ЛЗ»):
  // метка ЛЗ уже стоит в подписи «преподаватель», в названии остаётся только имя.
  const title = (ev.title || '').replace(/^ЛЗ:\s*/, '').replace(/^ЛЗ$/, '');
  return title || calStudentName(ev.studentId) || src.blank;
}

// Маленькая подпись под именем: чей это урок (Коля, 11.11). У личного времени её нет.
function calTeacherOf(ev){
  if (!calIsLesson(ev.source)) return '';
  return (CAL_SOURCES[ev.source] || CAL_SOURCES.personal).label;
}

function calColorOf(ev){
  return ev.color || (CAL_SOURCES[ev.source] || CAL_SOURCES.personal).color;
}

/* ---------- разворачивание повторов ---------- */

// Превращает хранимые события в конкретные «этот день — этот блок».
// Повторы недельные, поэтому достаточно сверить день недели и границы.
function calOccurrences(days){
  const out = days.map(()=> []);
  days.forEach((dayDate, i) => {
    const iso = calISO(dayDate);
    calState.events.forEach(ev => {
      if(!ev.day) return;
      let hits;
      if(ev.repeatWeekly){
        const base = new Date(ev.day + 'T00:00:00');
        hits = base.getDay() === dayDate.getDay()
            && iso >= ev.day
            && (!ev.repeatUntil || iso <= ev.repeatUntil);
      } else {
        hits = ev.day === iso;
      }
      if(hits) out[i].push(Object.assign({}, ev, { _day: iso }));
    });
    out[i].sort((a,b)=> a.startMin - b.startMin || a.endMin - b.endMin);
  });
  return out;
}

// Пересекающиеся по времени события делят ширину колонки. Простая
// жадная раскладка: копим «пачку» налезающих друг на друга блоков и
// раздаём им слоты. Для расписания педагога этого достаточно —
// настоящий interval-graph тут оверкилл.
function calLayout(list){
  let batch = [], batchEnd = -1;
  const flush = ()=>{
    batch.forEach((ev, i) => { ev._lane = i; ev._lanes = batch.length; });
    batch = []; batchEnd = -1;
  };
  list.forEach(ev => {
    if(batch.length && ev.startMin >= batchEnd) flush();
    batch.push(ev);
    batchEnd = Math.max(batchEnd, ev.endMin);
  });
  flush();
  return list;
}

/* ---------- загрузка ---------- */

async function calLoad(){
  const from = calISO(calState.weekStart);
  const to = calISO(calAddDays(calState.weekStart, 6));
  calState.loading = true;
  calState.error = null;
  try{
    const r = await apiGet('/api/lessons?part=calendar&from=' + from + '&to=' + to);
    calState.events = (r && r.events) || [];
    try{ const c = await apiGet('/api/lessons?part=conflicts'); calState.conflicts = (c && c.conflicts) || []; }catch(e){}
  } catch(err){
    calState.error = String(err.message || err);
    calState.events = [];
  }
  calState.loading = false;
}

/* ---------- отрисовка ---------- */

/* ---------- синк расписания студии ЛЗ (school-lz.ru) ----------
   Сервер сам решает, пора ли идти в студию (не чаще раза в 10 минут):
   при каждом открытии календаря просто спрашиваем. Кнопка «ЛЗ ⟳» — принудительно. */
const calLz = { busy:false, last:null, info:'', err:'' };
function calLzLabel(){
  if(calLz.busy) return 'ЛЗ ⟳ …';
  if(calLz.err) return 'ЛЗ ⚠';
  if(calLz.last){ const d = new Date(calLz.last); return 'ЛЗ ✓ ' + String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0'); }
  return 'ЛЗ ⟳';
}
function calLzTitle(){
  if(calLz.err) return 'Расписание студии не обновилось: ' + calLz.err + '. Нажми, чтобы повторить.';
  return 'Расписание студии «Лаборатория звука»' + (calLz.info ? ' — ' + calLz.info : '') + '. Обновляется само при открытии календаря (не чаще раза в 10 минут). Нажми, чтобы обновить сейчас.';
}
function calLzPaintBtn(){
  const b = document.getElementById('calLzSync'); if(!b) return;
  b.textContent = calLzLabel(); b.title = calLzTitle();
  b.classList.toggle('cal-lz-err', !!calLz.err);
}
async function calLzSync(force){
  if(calLz.busy) return;
  calLz.busy = true; calLzPaintBtn();
  try{
    const r = await apiSend('/api/lessons?part=studio-sync' + (force ? '&force=1' : ''), 'POST', {});
    if(r && r.ok){
      calLz.err = ''; calLz.last = r.lastSync || calLz.last; calLz.info = r.info || '';
      if(!r.skipped && state.view === 'calendar'){ await calLoad(); calLz.busy = false; paintCalendar(); return; }
    } else {
      calLz.err = r && r.error === 'no_credentials' ? 'не задан вход в кабинет школы'
        : r && r.error === 'login_failed' ? 'школа не пустила с этим логином/паролем'
        : r && r.error === 'rate_limited' ? 'школа временно заблокировала вход за частые попытки, подожди 15 минут'
        : (r && (r.message || r.error)) || 'ошибка';
    }
  }catch(e){ calLz.err = String(e.message || e); }
  calLz.busy = false; calLzPaintBtn();
}

/* ---------- накладки ---------- */
function calIsClash(ev){
  const day = ev._day || ev.day;
  return (calState.conflicts || []).some(c => c.day === day && (c.a.id === ev.id || c.b.id === ev.id));
}
const CAL_DOW_SHORT = ['вс','пн','вт','ср','чт','пт','сб'];
function calClashBarHTML(){
  const list = calState.conflicts || [];
  if(!list.length) return '';
  const items = list.slice(0, 6).map(c => {
    const dt = new Date(c.day + 'T00:00:00');
    return `<span class="cal-clash-item" data-clash-day="${calEsc(c.day)}">${CAL_DOW_SHORT[dt.getDay()]} ${c.day.slice(8,10)}.${c.day.slice(5,7)}: `
      + `${calHM(c.a.start)}–${calHM(c.a.end)} ${calEsc(c.a.name)} ⟷ ${calHM(c.b.start)}–${calHM(c.b.end)} ${calEsc(c.b.name)}</span>`;
  }).join('');
  return `<div class="cal-clash-bar"><b>⚠️ ${list.length === 1 ? 'Накладка в расписании' : 'Накладки в расписании: ' + list.length}</b>`
    + ` — на 3 месяца вперёд. Нажми, чтобы открыть неделю.${items}${list.length > 6 ? `<span>…и ещё ${list.length - 6}</span>` : ''}</div>`;
}

/* ---------- «Уведомить ученика» после переноса ---------- */
function calNotifyBarHTML(){
  const n = calState.notify;
  if(!n) return '';
  const dt = new Date(n.newDay + 'T00:00:00');
  const when = `${CAL_DOW_SHORT[dt.getDay()]} ${n.newDay.slice(8,10)}.${n.newDay.slice(5,7)} в ${calHM(n.newStart)}`;
  if(n.status === 'sent') return `<div class="cal-notify-bar">✅ ${calEsc(n.name)} получил(а) сообщение о переносе на ${when}.<button class="cal-btn" id="calNotifySkip">Закрыть</button></div>`;
  return `<div class="cal-notify-bar">Урок ${calEsc(n.name)} перенесён на ${when}.${n.status ? ' <span style="color:#F08A86">' + calEsc(n.status) + '</span>' : ''}`
    + `<button class="cal-btn cal-btn-primary" id="calNotifySend">Уведомить ученика</button><button class="cal-btn" id="calNotifySkip">Не надо</button></div>`;
}
async function calNotifySend(){
  const n = calState.notify; if(!n) return;
  const b = document.getElementById('calNotifySend'); if(b){ b.disabled = true; b.textContent = 'Отправляю…'; }
  try{
    const r = await apiSend('/api/lessons?part=calendar-notify', 'POST', { id: n.id, oldDay: n.oldDay, oldStart: n.oldStart });
    if(r && r.ok) n.status = 'sent';
    else n.status = r && r.error === 'no_telegram' ? 'У ученика не подключён Telegram-бот — напиши ему сам.'
      : r && r.error === 'no_student' ? 'К уроку не привязан ученик.' : 'Не отправилось, попробуй ещё раз.';
  }catch(e){ n.status = 'Не отправилось: ' + String(e.message || e); }
  paintCalendar();
}

function renderCalendarView(){
  const main = document.getElementById('mainArea');
  if(!main) return;
  main.innerHTML = `<div class="cal-wrap"><div class="kb-loading">Загружаю календарь…</div></div>`;
  calLoad().then(()=>{ paintCalendar(); calLzSync(false); });
}

// 17.12 (Николай): солнце и луна — как на его образце, цвета прежние (солнце жёлтое,
// луна голубая, середина солнца светло-жёлтая, звёзды холодно-белые). Те же значки, что в приложении ДЗ и на странице-ссылке.
// Утро — часы до 12:00, вечер — с 18:00.
const CAL_DN_SUN = "M12.00 0.40 L13.98 3.32 L17.03 1.55 L17.55 5.04 L21.07 4.77 L20.02 8.14 L23.31 9.42 L20.90 12.00 L23.31 14.58 L20.02 15.86 L21.07 19.23 L17.55 18.96 L17.03 22.45 L13.98 20.68 L12.00 23.60 L10.02 20.68 L6.97 22.45 L6.45 18.96 L2.93 19.23 L3.98 15.86 L0.69 14.58 L3.10 12.00 L0.69 9.42 L3.98 8.14 L2.93 4.77 L6.45 5.04 L6.97 1.55 L10.02 3.32ZM19.2 12A7.2 7.2 0 1 0 4.8 12A7.2 7.2 0 1 0 19.2 12Z", CAL_DN_SUN_CORE = "M19.2 12A7.2 7.2 0 1 0 4.8 12A7.2 7.2 0 1 0 19.2 12Z", CAL_DN_MOON = "M15.2 5.0A7.5 7.5 0 1 0 17.6 15.6A6.2 6.2 0 1 1 15.2 5.0Z", CAL_DN_STARS = "M18.6 9.5Q19.18 11.82 21.5 12.4Q19.18 12.98 18.6 15.3Q18.020000000000003 12.98 15.700000000000001 12.4Q18.020000000000003 11.82 18.6 9.5ZM6.0 1.8Q6.36 3.24 7.8 3.6Q6.36 3.96 6.0 5.4Q5.64 3.96 4.2 3.6Q5.64 3.24 6.0 1.8ZM13.0 20.5Q13.3 21.7 14.5 22.0Q13.3 22.3 13.0 23.5Q12.7 22.3 11.5 22.0Q12.7 21.7 13.0 20.5Z";
function calDnIcon(kind, px){
  return `<svg class="cal-dn" viewBox="0 0 24 24" width="${px}" height="${px}" aria-hidden="true" style="display:inline-block;flex:none;vertical-align:-${Math.round(px*0.14)}px">${kind === 'sun'
    ? `<path fill="#FBE29A" d="${CAL_DN_SUN_CORE}"/><path fill="#F4C55B" fill-rule="evenodd" d="${CAL_DN_SUN}"/>`
    : `<path fill="#AFC3E6" d="${CAL_DN_MOON}"/><path fill="#EEF4FF" d="${CAL_DN_STARS}"/>`}</svg>`;
}
function calDnKind(h){ return h < 12 ? 'sun' : h >= 18 ? 'moon' : ''; }

function paintCalendar(){
  const main = document.getElementById('mainArea');
  if(!main || state.view !== 'calendar') return;

  const days = [];
  for(let i = 0; i < 7; i++) days.push(calAddDays(calState.weekStart, i));
  const todayISO = calISO(new Date());
  const perDay = calOccurrences(days).map(calLayout);

  const first = days[0], last = days[6];
  const rangeLabel = first.getMonth() === last.getMonth()
    ? `${first.getDate()}–${last.getDate()} ${CAL_MONTHS[first.getMonth()]} ${first.getFullYear()}`
    : `${first.getDate()} ${CAL_MONTHS[first.getMonth()]} — ${last.getDate()} ${CAL_MONTHS[last.getMonth()]} ${last.getFullYear()}`;

  const gridH = (CAL_DAY_END - CAL_DAY_START) * 60 * CAL_PX_PER_MIN;

  let hourRows = '', hourLabels = '';
  for(let h = CAL_DAY_START; h < CAL_DAY_END; h++){
    const top = (h - CAL_DAY_START) * 60 * CAL_PX_PER_MIN;
    hourRows += `<div class="cal-hline" style="top:${top}px"></div>`;
    const dk = calDnKind(h);
    hourLabels += `<div class="cal-hlabel" style="top:${top}px;display:flex;align-items:center;gap:3px;white-space:nowrap">${dk ? calDnIcon(dk, 10) : ''}${calHM(h*60)}</div>`;
  }

  const columns = days.map((d, i) => {
    const iso = calISO(d);
    const isToday = iso === todayISO;
    const blocks = perDay[i].map(ev => {
      const top = (ev.startMin - CAL_DAY_START*60) * CAL_PX_PER_MIN;
      const h = Math.max(18, (ev.endMin - ev.startMin) * CAL_PX_PER_MIN);
      const lanes = ev._lanes || 1, lane = ev._lane || 0;
      const w = 100 / lanes;
      const color = calColorOf(ev);
      const sub = ev.location || (ev.studentId && ev.title ? calStudentName(ev.studentId) : '');
      // Идущее сейчас событие наливается цветом снизу вверх по мере того,
      // как уходит время (как в Structured). Заливка — отдельный слой под
      // текстом: так её высоту можно двигать каждую секунду, не трогая
      // ни текст, ни позицию самого блока.
      const running = isToday && calIsRunning(ev);
      // Три строки (время, название, место) требуют ~48px. В блоке короче
      // этого место обрезалось по нижнему краю и выглядело как баг —
      // поэтому у коротких событий третью строку прячем совсем.
      const tight = h < 52;
      const teacher = calTeacherOf(ev);
      return `<div class="cal-ev cal-ev-${calEsc(ev.source)}${running ? ' cal-ev-now' : ''}${tight ? ' cal-ev-tight' : ''}${ev.canceled ? ' cal-ev-canceled' : ''}${calIsClash(ev) ? ' cal-ev-clash' : ''}"
                   data-ev="${calEsc(ev.id)}"
                   data-start="${ev.startMin}" data-end="${ev.endMin}"
                   style="top:${top}px;height:${h}px;left:${lane*w}%;width:calc(${w}% - 3px);
                          --ev-color:${color}">
                <div class="cal-ev-fill" style="height:${running ? calProgressPct(ev) : 0}%"></div>
                <div class="cal-ev-body">
                  <div class="cal-ev-time">${running
                    ? calLeftLabel(ev)
                    : calHM(ev.startMin) + '–' + calHM(ev.endMin)}${teacher
                    ? `<span class="cal-ev-tl"> · ${calEsc(teacher)}</span>` : ''}</div>
                  <div class="cal-ev-title">${calEsc(calTitleOf(ev))}</div>
                  ${sub ? `<div class="cal-ev-sub">${calEsc(sub)}</div>` : ''}
                  ${teacher ? `<div class="cal-ev-teacher">преподаватель: ${calEsc(teacher)}</div>` : ''}
                </div>
              </div>`;
    }).join('');

    const nowLine = isToday ? calNowLineHTML() : '';

    return `<div class="cal-col${isToday ? ' cal-col-today' : ''}" data-day="${iso}"
                 style="height:${gridH}px">
              ${hourRows}
              ${blocks}
              ${nowLine}
            </div>`;
  }).join('');

  const heads = days.map(d => {
    const iso = calISO(d);
    const isToday = iso === todayISO;
    return `<div class="cal-head${isToday ? ' cal-head-today' : ''}">
              <span class="cal-head-dow">${CAL_DOW[(d.getDay()+6)%7]}</span>
              <span class="cal-head-num">${d.getDate()}</span>
            </div>`;
  }).join('');

  main.innerHTML = `
    <div class="cal-wrap">
      <div class="cal-toolbar">
        <div class="cal-toolbar-left">
          <h1 class="cal-title">Календарь</h1>
          <span class="cal-range">${calEsc(rangeLabel)}</span>
        </div>
        <div class="cal-toolbar-right">
          <div class="cal-legend">
            ${Object.values(CAL_SOURCES).map(s =>
              `<span class="cal-dot" style="--ev-color:${s.color}"></span>${calEsc(s.label)}`
            ).join('')}
            <span style="margin-left:8px;display:inline-flex;align-items:center;gap:4px">${calDnIcon('sun', 13)}утро</span>
            <span style="margin-left:6px;display:inline-flex;align-items:center;gap:4px">${calDnIcon('moon', 13)}вечер</span>
          </div>
          <button class="cal-btn cal-bell${calNotifyOn() ? ' active' : ''}" id="calBell"
                  title="${calNotifyOn()
                    ? `Напоминания включены: за ${CAL_NOTIFY.beforeStart} мин до начала и за ${CAL_NOTIFY.beforeEnd} мин до конца. Приходят, пока вкладка сайта открыта.`
                    : 'Включить напоминания об уроках'}">${calNotifyOn() ? '🔔' : '🔕'}</button>
          <button class="cal-btn cal-lz" id="calLzSync" title="${calEsc(calLzTitle())}">${calEsc(calLzLabel())}</button>
          <button class="cal-btn" id="calPrev" title="Предыдущая неделя">←</button>
          <button class="cal-btn" id="calToday">Сегодня</button>
          <button class="cal-btn" id="calNext" title="Следующая неделя">→</button>
          <button class="cal-btn cal-btn-primary" id="calAdd">+ Добавить</button>
        </div>
      </div>

      <div class="cal-now-bar" id="calNowBar">${calNowSummary()}</div>
      ${calNotifyBarHTML()}
      ${calClashBarHTML()}

      ${calState.error ? `<div class="card-error">Не удалось загрузить календарь: ${calEsc(calState.error)}</div>` : ''}

      <div class="cal-grid">
        <div class="cal-head-row">
          <div class="cal-gutter-head"></div>
          <div class="cal-heads">${heads}</div>
        </div>
        <!-- Шкала часов и колонки лежат ВНУТРИ одного скроллера: если
             прокручивать их по отдельности, подписи часов разъезжаются с
             сеткой. Шапка дней снаружи и остаётся на месте. -->
        <div class="cal-body" id="calBody">
          <div class="cal-body-inner" style="height:${gridH}px">
            <div class="cal-gutter">${hourLabels}</div>
            <div class="cal-cols">${columns}</div>
          </div>
        </div>
      </div>
    </div>
  `;

  wireCalendar();
  calStartTick();
}

// Бегунок: линия на позиции текущего времени внутри сегодняшней колонки.
// Часы висят на самой линии, её дочерним узлом: так их не приходится
// двигать отдельным кодом — плашка едет вместе с линией, и они не могут
// разъехаться. Плашка прижата к левому краю колонки и приподнята над
// линией, чтобы не ложиться на название идущего урока.
function calNowLineHTML(){
  const m = calNowMin();
  if(m < CAL_DAY_START*60 || m > CAL_DAY_END*60) return '';
  const top = (m - CAL_DAY_START*60) * CAL_PX_PER_MIN;
  return `<div class="cal-now" id="calNowLine" style="top:${top}px">
            <span class="cal-now-pin" id="calNowPin">${calHM(m)}</span>
          </div>`;
}

// «Что сейчас» — текстовая строка над сеткой. Отвечает на вопрос
// «что у меня прямо в эту минуту и что следующее», не заставляя
// вглядываться в сетку.
function calNowSummary(){
  const nowISO = calISO(new Date());
  const m = calNowMin();
  const today = calOccurrences([new Date()])[0];

  const current = today.find(ev => m >= ev.startMin && m < ev.endMin);
  const next = today.find(ev => ev.startMin > m);

  if(current){
    const left = current.endMin - m;
    return `<span class="cal-now-badge" style="--ev-color:${calColorOf(current)}">сейчас</span>
            <b>${calEsc(calTitleOf(current))}</b>
            <span class="cal-now-dim">${calHM(current.startMin)}–${calHM(current.endMin)},
            осталось ${left} мин</span>`
         + (next ? ` <span class="cal-now-sep">·</span> <span class="cal-now-dim">далее
            ${calHM(next.startMin)} ${calEsc(calTitleOf(next))}</span>` : '');
  }
  if(next){
    const inMin = next.startMin - m;
    const h = Math.floor(inMin/60), mm = inMin%60;
    const when = h ? `через ${h} ч ${mm} мин` : `через ${mm} мин`;
    return `<span class="cal-now-badge cal-now-badge-idle">далее</span>
            <b>${calEsc(calTitleOf(next))}</b>
            <span class="cal-now-dim">${calHM(next.startMin)}–${calHM(next.endMin)}, ${when}</span>`;
  }
  return `<span class="cal-now-badge cal-now-badge-idle">сегодня</span>
          <span class="cal-now-dim">${today.length ? 'уроки на сегодня закончились' : 'уроков нет'}</span>`;
}

// Раз в секунду двигаем бегунок и доливаем идущее событие. Сетка при этом
// НЕ перерисовывается — меняются только inline-стили, иначе каждый тик
// сбрасывал бы скролл и закрывал открытую модалку.
// Секунда, а не полминуты: при шаге в 30 с заливка шла бы ступенями, а
// просили плавность. Между тиками движение сглаживает CSS-transition.
function calStartTick(){
  if(calState.tick) clearInterval(calState.tick);
  let lastMinute = -1;
  calState.tick = setInterval(()=>{
    if(state.view !== 'calendar'){ clearInterval(calState.tick); calState.tick = null; return; }
    const mf = calNowMinF();

    if(mf >= CAL_DAY_START*60 && mf <= CAL_DAY_END*60){
      const top = ((mf - CAL_DAY_START*60) * CAL_PX_PER_MIN) + 'px';
      // Плашка с часами — ребёнок линии, собственной координаты у неё нет.
      const line = document.getElementById('calNowLine');
      if(line) line.style.top = top;
    }

    // Заливка идущего события. Ищем по data-атрибутам в DOM, а не по
    // calState: повторы там уже развёрнуты в конкретные дни.
    document.querySelectorAll('.cal-col-today .cal-ev').forEach(el => {
      const s = Number(el.dataset.start), e = Number(el.dataset.end);
      const running = mf >= s && mf < e;
      el.classList.toggle('cal-ev-now', running);
      const fill = el.querySelector('.cal-ev-fill');
      if(fill) fill.style.height = running ? (((mf - s) / (e - s)) * 100) + '%' : '0%';
    });

    // Текст трогаем не чаще раза в минуту: в подписях только минуты,
    // переписывать innerHTML каждую секунду незачем.
    const m = Math.floor(mf);
    if(m !== lastMinute){
      lastMinute = m;
      const pin = document.getElementById('calNowPin');
      if(pin) pin.textContent = calHM(m);
      const bar = document.getElementById('calNowBar');
      if(bar) bar.innerHTML = calNowSummary();
      document.querySelectorAll('.cal-col-today .cal-ev-now .cal-ev-time').forEach(t => {
        // метку «· ЛЗ/МОИ» после времени (в коротком блоке) не стираем
        const tl = t.querySelector('.cal-ev-tl');
        t.textContent = calLeftLabel({ endMin: Number(t.closest('.cal-ev').dataset.end) });
        if(tl) t.appendChild(tl);
      });
    }
  }, 1000);
}

/* ============================================================
   УВЕДОМЛЕНИЯ: за 10 минут до начала и за 5 минут до конца.

   ВАЖНОЕ ОГРАНИЧЕНИЕ, которое надо понимать: это обычные
   браузерные Notification, они приходят, только пока вкладка
   сайта открыта (можно свернуть, но не закрыть). Настоящий push
   на закрытый браузер потребовал бы service worker + VAPID +
   хранение подписок на сервере — это отдельная задача.

   Таймер свой, не общий с сеткой: уведомления должны работать и
   когда открыта карточка ученика, а тик сетки на уходе с экрана
   календаря сам себя гасит.
   ============================================================ */

const CAL_NOTIFY = {
  beforeStart: 10,   // минут до начала
  beforeEnd: 5,      // минут до конца
  events: [],
  timer: null,
  lastFetch: 0
};

const CAL_NOTIFY_ON_KEY = 'bd_cal_notify';
const CAL_NOTIFY_FIRED_KEY = 'bd_cal_notify_fired';

function calNotifyOn(){
  return localStorage.getItem(CAL_NOTIFY_ON_KEY) === '1'
      && typeof Notification !== 'undefined'
      && Notification.permission === 'granted';
}

// Отметки «уже показано» живут одним днём: иначе список рос бы вечно,
// а напоминания о повторяющихся уроках перестали бы приходить завтра.
function calFiredSet(){
  try{
    const raw = JSON.parse(localStorage.getItem(CAL_NOTIFY_FIRED_KEY) || '{}');
    if(raw.day !== calISO(new Date())) return new Set();
    return new Set(raw.keys || []);
  } catch(e){ return new Set(); }
}
function calMarkFired(key){
  const s = calFiredSet();
  s.add(key);
  localStorage.setItem(CAL_NOTIFY_FIRED_KEY,
    JSON.stringify({ day: calISO(new Date()), keys: [...s] }));
}

// Сегодняшние события тянем отдельно от сетки: на экране может быть
// открыта любая неделя, а напоминать надо всегда про сегодня.
async function calNotifyRefresh(){
  const today = calISO(new Date());
  try{
    const r = await apiGet('/api/lessons?part=calendar&from=' + today + '&to=' + today);
    const all = (r && r.events) || [];
    const d = new Date();
    CAL_NOTIFY.events = all.filter(ev => {
      if(!ev.day) return false;
      if(!ev.repeatWeekly) return ev.day === today;
      const base = new Date(ev.day + 'T00:00:00');
      return base.getDay() === d.getDay() && today >= ev.day
          && (!ev.repeatUntil || today <= ev.repeatUntil);
    });
    CAL_NOTIFY.lastFetch = Date.now();
  } catch(e){ /* сеть отвалилась — попробуем на следующем круге */ }
}

function calShowNotification(title, body){
  try{
    new Notification(title, { body, tag: title + '|' + body, icon: '/favicon.ico' });
  } catch(e){ /* браузер может запретить — молча пропускаем */ }
}

function calNotifyCheck(){
  if(!calNotifyOn()) return;
  // Раз в 5 минут обновляем список: урок могли передвинуть или отменить.
  if(Date.now() - CAL_NOTIFY.lastFetch > 5*60*1000) calNotifyRefresh();

  const m = calNowMin();
  const fired = calFiredSet();

  CAL_NOTIFY.events.forEach(ev => {
    const what = calTitleOf(ev);
    const where = ev.location ? ' · ' + ev.location : '';

    const startAt = ev.startMin - CAL_NOTIFY.beforeStart;
    const kStart = ev.id + '|start';
    if(m >= startAt && m < ev.startMin && !fired.has(kStart)){
      calMarkFired(kStart);
      calShowNotification(
        `Через ${ev.startMin - m} мин — ${what}`,
        `${calHM(ev.startMin)}–${calHM(ev.endMin)}${where}`
      );
    }

    const endAt = ev.endMin - CAL_NOTIFY.beforeEnd;
    const kEnd = ev.id + '|end';
    if(m >= endAt && m < ev.endMin && !fired.has(kEnd)){
      calMarkFired(kEnd);
      calShowNotification(
        `Заканчивается через ${ev.endMin - m} мин — ${what}`,
        `до ${calHM(ev.endMin)}${where}`
      );
    }
  });
}

function calNotifyStart(){
  if(CAL_NOTIFY.timer) return;
  if(!calNotifyOn()) return;
  calNotifyRefresh();
  // 20 секунд: достаточно часто, чтобы не проехать нужную минуту, и
  // достаточно редко, чтобы не мешать.
  CAL_NOTIFY.timer = setInterval(calNotifyCheck, 20000);
  calNotifyCheck();
}

function calNotifyStop(){
  if(CAL_NOTIFY.timer){ clearInterval(CAL_NOTIFY.timer); CAL_NOTIFY.timer = null; }
}

// Тумблер в шапке. Разрешение браузер спрашивает только по клику
// пользователя — поэтому запрос живёт именно здесь, а не на загрузке.
async function calNotifyToggle(){
  if(typeof Notification === 'undefined'){
    alert('Браузер не умеет уведомления.');
    return;
  }
  if(calNotifyOn()){
    localStorage.setItem(CAL_NOTIFY_ON_KEY, '0');
    calNotifyStop();
    paintCalendar();
    return;
  }
  if(Notification.permission === 'denied'){
    alert('Уведомления запрещены для этого сайта в настройках браузера.\n' +
          'Нажмите на замок слева от адреса и разрешите их, потом включите тумблер снова.');
    return;
  }
  if(Notification.permission !== 'granted'){
    const res = await Notification.requestPermission();
    if(res !== 'granted'){ paintCalendar(); return; }
  }
  localStorage.setItem(CAL_NOTIFY_ON_KEY, '1');
  calNotifyStart();
  calShowNotification('Напоминания включены',
    `За ${CAL_NOTIFY.beforeStart} мин до начала и за ${CAL_NOTIFY.beforeEnd} мин до конца. Работают, пока вкладка сайта открыта.`);
  paintCalendar();
}

/* ---------- обработчики ---------- */

function wireCalendar(){
  document.getElementById('calPrev').onclick = ()=>{
    calState.weekStart = calAddDays(calState.weekStart, -7);
    renderCalendarView();
  };
  document.getElementById('calNext').onclick = ()=>{
    calState.weekStart = calAddDays(calState.weekStart, 7);
    renderCalendarView();
  };
  document.getElementById('calToday').onclick = ()=>{
    calState.weekStart = calMonday(new Date());
    renderCalendarView();
  };
  document.getElementById('calAdd').onclick = ()=> calOpenEditor(null, calISO(new Date()), 18*60);
  document.getElementById('calBell').onclick = calNotifyToggle;
  document.getElementById('calLzSync').onclick = ()=> calLzSync(true);
  document.querySelectorAll('[data-clash-day]').forEach(el => el.onclick = ()=>{
    calState.weekStart = calMonday(new Date(el.dataset.clashDay + 'T00:00:00'));
    renderCalendarView();
  });
  const nb = document.getElementById('calNotifySend');
  if(nb) nb.onclick = calNotifySend;
  const nx = document.getElementById('calNotifySkip');
  if(nx) nx.onclick = ()=>{ calState.notify = null; paintCalendar(); };
  // Если тумблер уже был включён в прошлый раз — поднимаем таймер молча.
  calNotifyStart();

  document.querySelectorAll('.cal-ev').forEach(el => {
    el.onclick = (e)=>{
      e.stopPropagation();
      const ev = calState.events.find(x => x.id === el.dataset.ev);
      if(ev) calOpenEditor(ev);
    };
  });

  // Клик по пустому месту колонки — новое событие с этого получаса.
  document.querySelectorAll('.cal-col').forEach(col => {
    col.onclick = (e)=>{
      if(e.target.closest('.cal-ev')) return;
      const rect = col.getBoundingClientRect();
      const min = CAL_DAY_START*60 + Math.round((e.clientY - rect.top) / CAL_PX_PER_MIN / 30) * 30;
      calOpenEditor(null, col.dataset.day, Math.min(min, CAL_DAY_END*60 - 60));
    };
  });

  // Прокручиваем к текущему времени, чтобы не открываться на 7 утра.
  const body = document.getElementById('calBody');
  if(body){
    const m = calNowMin();
    body.scrollTop = Math.max(0, (m - CAL_DAY_START*60 - 90) * CAL_PX_PER_MIN);
  }
}

/* ---------- редактор события ---------- */

function calOpenEditor(ev, dayISO, startMin){
  calState.editing = ev
    ? Object.assign({}, ev)
    : { id: null, source: 'personal', studentId: null, title: '',
        day: dayISO || calISO(new Date()),
        startMin: startMin != null ? startMin : 18*60,
        endMin: (startMin != null ? startMin : 18*60) + 60,
        location: '', note: '', repeatWeekly: false, repeatUntil: null };
  calPaintEditor();
}

// Переносит то, что сейчас введено в форме, обратно в calState.editing.
// Нужно при перерисовке модалки (смена категории) — без этого набранное
// название и время сбрасывались бы к исходным.
function calSnapshotEditor(){
  const d = calState.editing;
  if(!d || !document.getElementById('calModal')) return;
  const val = (id)=> { const el = document.getElementById(id); return el ? el.value : null; };
  const start = calParseHM(val('calStart'));
  const end = calParseHM(val('calEnd'));
  d.studentId = val('calStudent') || null;
  d.title = (val('calTitle') || '').trim();
  d.day = val('calDay') || d.day;
  if(start != null) d.startMin = start;
  if(end != null) d.endMin = end;
  d.location = (val('calLoc') || '').trim();
  d.note = (val('calNote') || '').trim();
  const rep = document.getElementById('calRepeat');
  d.repeatWeekly = rep ? rep.checked : d.repeatWeekly;
  d.repeatUntil = d.repeatWeekly ? (val('calUntil') || null) : null;
}

function calPaintEditor(){
  const d = calState.editing;
  document.getElementById('calModal')?.remove();
  if(!d) return;

  const studentOpts = `<option value="">— без ученика —</option>` +
    (state.data.students || [])
      .map(s => `<option value="${calEsc(s.id)}" ${d.studentId===s.id?'selected':''}>${calEsc(s.name)}</option>`)
      .join('');

  const wrap = document.createElement('div');
  wrap.id = 'calModal';
  wrap.className = 'cal-modal-backdrop';
  wrap.innerHTML = `
    <div class="cal-modal">
      <div class="cal-modal-head">
        <h2>${calIsLesson(d.source)
          ? (d.id ? 'Урок' : 'Новый урок')
          : (d.id ? 'Личное время' : 'Новое личное время')}</h2>
        <button class="cal-modal-x" id="calClose">✕</button>
      </div>

      <label class="cal-field${calIsLesson(d.source) ? '' : ' cal-hidden'}" id="calStudentWrap">
        <span>Кто</span>
        <select id="calStudent">${studentOpts}</select>
      </label>

      <label class="cal-field">
        <span>Название ${calIsLesson(d.source)
          ? '<i>(необязательно — подставится имя ученика)</i>'
          : '<i>(например «Спортзал» или «Семья»)</i>'}</span>
        <input type="text" id="calTitle" value="${calEsc(d.title)}"
               placeholder="${calIsLesson(d.source) ? 'Урок вокала' : 'Личное время'}">
      </label>

      <div class="cal-field-row">
        <label class="cal-field">
          <span>Дата</span>
          <input type="date" lang="ru" id="calDay" value="${calEsc(d.day)}">
        </label>
        <label class="cal-field cal-field-sm">
          <span>С</span>
          <input type="time" id="calStart" value="${calHM(d.startMin)}">
        </label>
        <label class="cal-field cal-field-sm">
          <span>До</span>
          <input type="time" id="calEnd" value="${calHM(d.endMin)}">
        </label>
      </div>

      <label class="cal-field">
        <span>Что это</span>
        <select id="calSource">
          ${Object.entries(CAL_SOURCES).map(([k, s]) =>
            `<option value="${k}" ${d.source===k?'selected':''}>${calEsc(s.option)}</option>`
          ).join('')}
        </select>
      </label>

      <label class="cal-field">
        <span>Место</span>
        <input type="text" id="calLoc" value="${calEsc(d.location)}" placeholder="Кабинет 3 / онлайн">
      </label>

      <label class="cal-check">
        <input type="checkbox" id="calRepeat" ${d.repeatWeekly?'checked':''}>
        <span>Каждую неделю в этот день</span>
      </label>
      <label class="cal-field ${d.repeatWeekly?'':'cal-hidden'}" id="calUntilWrap">
        <span>До какой даты повторять <i>(пусто — бессрочно)</i></span>
        <input type="date" lang="ru" id="calUntil" value="${calEsc(d.repeatUntil||'')}">
      </label>

      <label class="cal-field">
        <span>Заметка</span>
        <textarea id="calNote" rows="2">${calEsc(d.note)}</textarea>
      </label>

      <div class="cal-modal-foot">
        ${d.id ? `<button class="cal-btn cal-btn-danger" id="calDelete">Удалить</button>` : '<span></span>'}
        <div class="cal-modal-foot-right">
          ${d.studentId ? `<button class="cal-btn" id="calGoStudent">К карточке</button>` : ''}
          <button class="cal-btn cal-btn-primary" id="calSave">Сохранить</button>
        </div>
      </div>
      <div class="cal-modal-err" id="calErr"></div>
    </div>
  `;
  document.body.appendChild(wrap);

  const close = ()=>{ calState.editing = null; wrap.remove(); };
  document.getElementById('calClose').onclick = close;
  wrap.onclick = (e)=>{ if(e.target === wrap) close(); };

  document.getElementById('calRepeat').onchange = (e)=>{
    document.getElementById('calUntilWrap').classList.toggle('cal-hidden', !e.target.checked);
  };

  // Смена категории меняет не только цвет, но и подписи с плейсхолдерами
  // («Кто» исчезает у личного времени), поэтому модалка перерисовывается.
  // Введённое при этом не теряется: сначала снимаем форму в черновик.
  document.getElementById('calSource').onchange = (e)=>{
    calSnapshotEditor();
    calState.editing.source = e.target.value;
    calPaintEditor();
  };

  const goBtn = document.getElementById('calGoStudent');
  if(goBtn) goBtn.onclick = ()=>{ const id = d.studentId; close(); setStudentView(id); };

  const delBtn = document.getElementById('calDelete');
  if(delBtn) delBtn.onclick = async ()=>{
    if(!confirm('Удалить эту запись из календаря?')) return;
    await apiSend('/api/lessons?part=calendar&id=' + encodeURIComponent(d.id), 'DELETE', {});
    close();
    renderCalendarView();
  };

  document.getElementById('calSave').onclick = async ()=>{
    const err = document.getElementById('calErr');
    const startMin = calParseHM(document.getElementById('calStart').value);
    const endMin = calParseHM(document.getElementById('calEnd').value);
    const day = document.getElementById('calDay').value;
    if(!day){ err.textContent = 'Укажите дату.'; return; }
    if(startMin == null || endMin == null){ err.textContent = 'Укажите время начала и конца.'; return; }
    if(endMin <= startMin){ err.textContent = 'Конец должен быть позже начала.'; return; }

    const repeatWeekly = document.getElementById('calRepeat').checked;
    const source = document.getElementById('calSource').value;
    const payload = {
      id: d.id,
      // У личного времени ученика нет. Обнуляем явно: поле «Кто» скрыто,
      // но если категорию переключили после выбора ученика, в нём осталось
      // бы значение — и событие молча привязалось бы к человеку.
      studentId: calIsLesson(source)
        ? (document.getElementById('calStudent').value || null)
        : null,
      title: document.getElementById('calTitle').value.trim(),
      source,
      day, startMin, endMin,
      location: document.getElementById('calLoc').value.trim(),
      note: document.getElementById('calNote').value.trim(),
      repeatWeekly,
      repeatUntil: repeatWeekly ? (document.getElementById('calUntil').value || null) : null
    };
    if(/^lz/.test(String(d.id || ''))){
      err.textContent = 'Это урок студии «Лаборатория звука» — его переносят в кабинете школы, сюда изменения подтянутся сами.';
      return;
    }
    // Был ли это перенос урока ученика? Сравниваем с тем, что лежало до правки.
    const before = d.id ? calState.events.find(x => x.id === d.id) : null;
    const moved = before && payload.studentId && (before.day !== day || before.startMin !== startMin);
    err.textContent = '';
    try{
      await apiSend('/api/lessons?part=calendar', 'POST', payload);
      calState.notify = moved ? { id: d.id, oldDay: before.day, oldStart: before.startMin,
        name: calStudentName(payload.studentId) || 'ученик', newDay: day, newStart: startMin, status: '' } : null;
      close();
      renderCalendarView();
    } catch(e){
      err.textContent = 'Не удалось сохранить: ' + String(e.message || e);
    }
  };
}
