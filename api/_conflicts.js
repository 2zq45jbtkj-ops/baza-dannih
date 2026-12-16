/* ============================================================
   Накладки в календаре + уведомления (Николай, 16.12).

   Накладка — два любых события в один день, которые пересекаются по времени:
   мой урок, урок ЛЗ, личное время — всё считается. Не считаются только
   отменённые/перенесённые в HolliHop (canceled или «(перенос/пропуск)»).

   checkConflicts() зовётся после каждого изменения календаря и после синка ЛЗ.
   Смотрит на 90 дней вперёд. Что уже известно — лежит в field_dicts
   (ключ __conflicts, added = ключи пар), чтобы о каждой накладке писать
   в Telegram ОДИН раз, и один раз — «накладка решена».

   Кому писать: env TEACHER_CHAT_ID, иначе chat_id из field_dicts __teacher
   (added[0]). Бот тот же — TELEGRAM_BOT_TOKEN (@your_vocal_teacher_bot).

   notifyMove() — кнопка «Уведомить ученика» после переноса урока: ученику
   в Telegram уходит «Урок перенесён: было … → стало …». Только по нажатию.
   Файл с «_» — не serverless-функция (лимит 12).
   ============================================================ */
const { query } = require('./_db');
const { sendTelegramMessage } = require('./_telegram');
const auth = require('./_auth');

// Ключ бота может жить только в приложении (your-vocal): тогда шлём через его
// hw-admin action:notify, подписываясь токеном преподавателя этой базы.
async function tgSend(to, text) {
  if (process.env.TELEGRAM_BOT_TOKEN && to !== 'teacher') {
    const t = await sendTelegramMessage(to, text);
    if (t && t.ok) return t;
  }
  try {
    const r = await fetch('https://your-vocal.vercel.app/api/hw-admin', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Site-Auth': auth.teacherToken() },
      body: JSON.stringify({ action: 'notify', to: String(to), text })
    });
    return await r.json();
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

const DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const DOW_FULL = ['воскресенье', 'понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу'];
const hm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const dstr = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d || '').slice(0, 10));
const localToday = () => new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = (iso) => new Date(iso + 'T00:00:00Z').getUTCDay();
const dmy = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7);

async function dictGet(key) {
  const r = await query('SELECT added FROM field_dicts WHERE field_key = $1', [key]);
  return (r.rows[0] && r.rows[0].added) || [];
}
async function dictSet(key, arr) {
  await query(
    `INSERT INTO field_dicts (field_key, pinned, added, updated_at) VALUES ($1, '{}', $2, now())
     ON CONFLICT (field_key) DO UPDATE SET added = EXCLUDED.added, updated_at = now()`,
    [key, arr]
  );
}

async function teacherChat() {
  if (process.env.TEACHER_CHAT_ID) return process.env.TEACHER_CHAT_ID;
  const a = await dictGet('__teacher');
  return a[0] || 'teacher'; // 'teacher' = ADMIN_CHAT_ID приложения
}

function evName(e, names) {
  if (e.source === 'life') return (e.title || 'Личное время');
  const who = e.student_id && names[e.student_id];
  if (e.source === 'studio') return e.title || 'ЛЗ';
  return who ? who + (e.title ? ' (' + e.title + ')' : '') : (e.title || 'Урок');
}
const isOff = (e) => !!e.canceled || /\(перенос\/пропуск\)/.test(e.title || '');

// Все накладки в окне [from, to]: [{key, day, a:{id,name,start,end}, b:{…}}]
async function findConflicts(from, to) {
  const r = await query(
    `SELECT * FROM calendar_events
      WHERE (repeat_weekly IS NOT TRUE AND day BETWEEN $1 AND $2)
         OR (repeat_weekly IS TRUE AND day <= $2 AND (repeat_until IS NULL OR repeat_until >= $1))`,
    [from, to]
  );
  const st = await query('SELECT id, name FROM students', []);
  const names = {}; st.rows.forEach((s) => { names[s.id] = s.name; });

  const perDay = {};
  for (const e of r.rows) {
    if (isOff(e)) continue;
    const day0 = dstr(e.day);
    const push = (d) => { (perDay[d] = perDay[d] || []).push(e); };
    if (!e.repeat_weekly) { push(day0); continue; }
    const until = e.repeat_until ? dstr(e.repeat_until) : to;
    let d = day0;
    while (d < from) d = addDays(d, 7);
    for (; d <= to && d <= until; d = addDays(d, 7)) push(d);
  }
  const out = [];
  Object.keys(perDay).sort().forEach((d) => {
    const list = perDay[d].slice().sort((x, y) => x.start_min - y.start_min);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (b.start_min >= a.end_min) break;
        if (a.start_min < b.end_min && b.start_min < a.end_min) {
          const ids = [a.id, b.id].sort();
          out.push({
            key: d + '|' + ids.join('|'), day: d,
            a: { id: a.id, name: evName(a, names), start: a.start_min, end: a.end_min, source: a.source },
            b: { id: b.id, name: evName(b, names), start: b.start_min, end: b.end_min, source: b.source }
          });
        }
      }
    }
  });
  return out;
}

const line = (c) => DOW[dow(c.day)] + ' ' + dmy(c.day) + ': ' +
  hm(c.a.start) + '–' + hm(c.a.end) + ' ' + c.a.name + '  ⟷  ' + hm(c.b.start) + '–' + hm(c.b.end) + ' ' + c.b.name;

// Проверить и разослать. Возвращает текущий список накладок.
async function checkConflicts() {
  const from = localToday(), to = addDays(from, 90);
  const list = await findConflicts(from, to);
  const prev = new Set(await dictGet('__conflicts'));
  const now = new Set(list.map((c) => c.key));
  const fresh = list.filter((c) => !prev.has(c.key));
  // «решена» — только для накладок, чей день ещё не прошёл (прошедшие просто забываем)
  const solved = [...prev].filter((k) => !now.has(k) && k.slice(0, 10) >= from);

  const chat = (fresh.length || solved.length) ? await teacherChat() : null;
  if (chat && fresh.length) {
    const head = fresh.length === 1 ? '⚠️ Накладка в расписании' : '⚠️ Накладки в расписании (' + fresh.length + ')';
    const body = fresh.slice(0, 15).map((c) => '• ' + line(c)).join('\n') + (fresh.length > 15 ? '\n…и ещё ' + (fresh.length - 15) : '');
    await tgSend(chat, head + '\n\n' + body + '\n\nОткрой календарь в базе: baza-dannih.vercel.app');
  }
  if (chat && solved.length) {
    const body = solved.slice(0, 15).map((k) => { const d = k.slice(0, 10); return '• ' + DOW[dow(d)] + ' ' + dmy(d); }).join('\n');
    await tgSend(chat, '✅ Накладка решена\n\n' + body);
  }
  await dictSet('__conflicts', [...now]);
  return list;
}

// Ученику: «урок перенесён». body: {id, oldDay, oldStart}
async function notifyMove(body) {
  const r = await query('SELECT * FROM calendar_events WHERE id = $1', [body.id]);
  const e = r.rows[0];
  if (!e) return { ok: false, error: 'not_found' };
  if (!e.student_id) return { ok: false, error: 'no_student' };
  const s = (await query('SELECT name, telegram_chat_id FROM students WHERE id = $1', [e.student_id])).rows[0];
  if (!s || !s.telegram_chat_id) return { ok: false, error: 'no_telegram', name: s && s.name };
  const nd = dstr(e.day);
  let text = 'Привет! Николай перенёс твой урок 🗓\n\n';
  if (body.oldDay && body.oldStart != null) {
    text += 'Было: ' + DOW_FULL[dow(body.oldDay)] + ' ' + dmy(body.oldDay) + ' в ' + hm(Number(body.oldStart)) + '\n';
  }
  text += 'Стало: ' + DOW_FULL[dow(nd)] + ' ' + dmy(nd) + ' в ' + hm(e.start_min) +
    (e.repeat_weekly ? ' (и дальше каждую неделю в это время)' : '') +
    '\n\nЕсли время не подходит — напиши Николаю.';
  const t = await tgSend(s.telegram_chat_id, text);
  return t && t.ok ? { ok: true, name: s.name } : { ok: false, error: 'send_failed', detail: t && (t.description || t.error) };
}

module.exports = { checkConflicts, findConflicts, notifyMove, localToday, addDays };
