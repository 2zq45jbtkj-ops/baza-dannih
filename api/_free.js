// Бесплатный доступ к приложению «СЕПТ · ДЗ» (16.12, Коля).
// Николай вписывает в базе @никнейм — человек становится учеником с флагом
// students.free: темы открываются как у всех (с «Дыхания», дальше по сданным
// ДЗ), а вместо абонемента в Кабинете ∞ и ряд из 8 точек посещаемости.
// Точка = урок в студии ЛЗ (календарь, «ЛЗ: <studio_name>…») или сданное ДЗ
// в приложении (все 4 шага урока). Заполнились 8 — начинается новый ряд.
//
// Человек находится по таблице бота users (он хоть раз нажал Start). Если
// его там ещё нет, приглашение ждёт: resolvePending() привязывает его при
// каждом открытии базы и раз в сутки по крону — и сразу шлёт приветствие.
// Не функция Vercel (имя с «_»), лимит 12 не тратит.
const { query } = require('./_db');
const { randomUUID } = require('crypto');
const { sendTelegramMessage } = require('./_telegram');
const auth = require('./_auth');

// Ключ бота может жить только в приложении (your-vocal) — тогда шлём через его
// hw-admin action:notify, как «Уведомить ученика» в api/_conflicts.js.
async function tgSend(to, text) {
  if (process.env.TELEGRAM_BOT_TOKEN) {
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

const BOT = 'your_vocal_teacher_bot';
const ROW = 8;

function normUser(u) { return String(u || '').trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '').toLowerCase(); }
function appLink(token) { return 'https://t.me/' + BOT + '?startapp=k_' + token; }

function welcomeText(student, custom) {
  const link = appLink(student.telegram_token);
  if (custom) return String(custom).split('{link}').join(link);
  const name = String(student.name || '').split(' ')[0];
  return (name ? name + ', привет! 👋' : 'Привет! 👋') + '\n\n' +
    'Я открыл тебе бесплатный доступ к своему приложению с домашними заданиями по вокалу 🎉\n\n' +
    'Сейчас открыта первая тема — «Дыхание». Выполнишь задание по ней — откроется следующий урок. ' +
    'Не переживай, как получится: главное — сдать, а разберёмся вместе.\n\n' +
    'Буду очень благодарен за обратную связь: что удобно, что непонятно, где что-то сломалось. Любая мелочь важна.\n\n' +
    '1. Открой приложение по ссылке: ' + link + '\n' +
    '2. Чтобы приложение было под рукой, открой в нём «Ещё» → «Значок на экран «Домой»». Значок будет открывать сразу твой кабинет. Не копируй ссылку в Safari вручную — откроется пробный режим.\n\n' +
    'Если что-то не откроется — пиши прямо сюда, я на связи 🙂\n\nНиколай';
}

async function ensureCols() {
  await query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS free BOOLEAN DEFAULT false`, []);
  await query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS studio_name TEXT`, []);
  await query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS invite_username TEXT`, []);
  await query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS free_welcome_at TIMESTAMPTZ`, []);
  await query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS free_welcome_text TEXT`, []);
}

// Человек с бесплатным доступом мог раньше начать запись на пробный и не оплатить
// (так Евгения нажимала Start). Закрываем такие брони: бот больше не шлёт ему
// напоминаний об оплате, а сама запись удаляется из календаря. Уроки студии ЛЗ не трогаем.
async function closeUnpaid(tgId) {
  if (!tgId) return 0;
  const b = await query(
    `UPDATE bot_bookings SET abandoned_notified = true, drip_24h_sent = true, drip_48h_sent = true,
            drip_72h_sent = true, drip_14d_sent = true, reminded_6h_at = COALESCE(reminded_6h_at, now()), updated_at = now()
      WHERE tg_id::text = $1 AND status = 'pending_payment' RETURNING calendar_event_id`, [String(tgId)]);
  const ids = b.rows.map((r) => r.calendar_event_id).filter(Boolean);
  if (ids.length) await query(`DELETE FROM calendar_events WHERE id = ANY($1::text[]) AND source <> 'studio'`, [ids]);
  return b.rows.length;
}

async function sendWelcome(s) {
  if (!s.tg_id || s.free_welcome_at) return { sent: false };
  const r = await tgSend(String(s.tg_id), welcomeText(s, s.free_welcome_text));
  if (r && r.ok) {
    await query('UPDATE students SET free_welcome_at = now() WHERE id = $1', [s.id]);
    return { sent: true };
  }
  return { sent: false, error: (r && (r.description || r.error)) || 'не отправилось' };
}

// Привязать приглашения, которые ждут, к пользователям бота, и отправить приветствия.
async function resolvePending() {
  await ensureCols();
  const p = await query(
    `SELECT s.*, u.tg_id AS u_tg, u.first_name AS u_name
       FROM students s JOIN users u ON lower(u.username) = lower(s.invite_username)
      WHERE s.free = true AND s.tg_id IS NULL AND s.invite_username IS NOT NULL`, []);
  for (const s of p.rows) {
    const busy = await query('SELECT id FROM students WHERE tg_id = $1', [s.u_tg]);
    if (busy.rows.length) continue;
    await query('UPDATE students SET tg_id = $1, telegram_chat_id = COALESCE(telegram_chat_id, $2) WHERE id = $3', [s.u_tg, String(s.u_tg), s.id]);
    try { await closeUnpaid(s.u_tg); } catch (e) { console.error('free closeUnpaid:', e.message); }
  }
  const w = await query(`SELECT * FROM students WHERE free = true AND invite_username IS NOT NULL AND tg_id IS NOT NULL AND free_welcome_at IS NULL`, []);
  const out = [];
  for (const s of w.rows) out.push(Object.assign({ id: s.id }, await sendWelcome(s)));
  return out;
}

// Пригласить по никнейму: { username, name?, studioName?, welcomeText? }
async function invite(b) {
  await ensureCols();
  const user = normUser(b.username);
  if (!/^[a-z0-9_]{4,32}$/.test(user)) return { status: 400, error: 'Нужен никнейм Telegram, например @ivan_petrov' };
  const u = (await query('SELECT tg_id, first_name, username FROM users WHERE lower(username) = $1', [user])).rows[0] || null;
  let s = null;
  if (u) s = (await query('SELECT * FROM students WHERE tg_id = $1', [u.tg_id])).rows[0] || null;
  if (!s) s = (await query('SELECT * FROM students WHERE lower(invite_username) = $1', [user])).rows[0] || null;
  const name = String(b.name || '').trim() || (u && u.first_name) || ('@' + user);
  const studio = String(b.studioName || '').trim() || null;
  const text = b.welcomeText ? String(b.welcomeText) : null;
  if (s) {
    const r = await query(
      `UPDATE students SET free = true, status = CASE WHEN status IN ('done','paused') THEN 'active' ELSE status END,
              invite_username = $2, studio_name = COALESCE($3, studio_name),
              free_welcome_text = COALESCE($4, free_welcome_text),
              tg_id = COALESCE(tg_id, $5), telegram_chat_id = COALESCE(telegram_chat_id, $6),
              telegram_token = COALESCE(telegram_token, $7)
        WHERE id = $1 RETURNING *`,
      [s.id, user, studio, text, u ? u.tg_id : null, u ? String(u.tg_id) : null, randomUUID()]);
    s = r.rows[0];
  } else {
    const id = 's' + Date.now() + Math.floor(Math.random() * 1000);
    const r = await query(
      `INSERT INTO students (id, name, status, telegram_token, free, invite_username, studio_name, free_welcome_text, tg_id, telegram_chat_id)
       VALUES ($1,$2,'active',$3,true,$4,$5,$6,$7,$8) RETURNING *`,
      [id, name, randomUUID(), user, studio, text, u ? u.tg_id : null, u ? String(u.tg_id) : null]);
    s = r.rows[0];
  }
  try { await closeUnpaid(s.tg_id); } catch (e) { console.error('free closeUnpaid:', e.message); }
  const w = s.tg_id ? await sendWelcome(s) : { sent: false, pending: true };
  return { status: 200, student: s, found: !!u, welcome: w };
}

// ---- Кабинет: ∞ и ряды по 8 точек ----
function ymd(d) { return new Date(d).toISOString().slice(0, 10); }
async function cabinet(student, out, today, nowMin) {
  const sid = String(student.id);
  const marks = [];
  const seen = new Set();
  const add = (day, kind, label, key) => { if (seen.has(key)) return; seen.add(key); marks.push({ day, kind, label }); };
  // уроки в студии ЛЗ (синк расписания: «ЛЗ: Фамилия …», student_id пустой) и свои уроки
  const sn = String(student.studio_name || '').trim();
  const ev = await query(
    `SELECT day::text AS day, start_min, end_min, title, source
       FROM calendar_events
      WHERE COALESCE(canceled, false) = false
        AND COALESCE(lesson_type, '') <> 'trial'
        AND ( ($2 <> '' AND source = 'studio' AND title ILIKE ('ЛЗ: ' || $2 || '%'))
           OR (student_id::text = $1 AND lesson_outcome = 'completed') )
        AND (day < $3::date OR (day = $3::date AND end_min <= $4))
      ORDER BY day, start_min`,
    [sid, sn, today, nowMin]);
  ev.rows.forEach((e) => add(String(e.day).slice(0, 10), 'studio', e.source === 'studio' ? 'Урок в студии' : 'Урок', 'l|' + String(e.day).slice(0, 10) + '|' + e.start_min));
  // сданные ДЗ: все 4 шага урока
  const hw = await query(
    `SELECT lesson_number, updated_at FROM lesson_progress
      WHERE student_id = $1 AND lecture_done AND quiz_done AND warmups_done AND song_done`, [sid]);
  hw.rows.forEach((h) => add(ymd(h.updated_at || Date.now()), 'hw', 'ДЗ сдано · урок ' + h.lesson_number, 'h|' + h.lesson_number));
  marks.sort((a, b) => a.day.localeCompare(b.day));

  const n = marks.length;
  const used = n === 0 ? 0 : ((n - 1) % ROW) + 1;
  out.subscription = { lessonsTotal: ROW, lessonsLeft: ROW - used, unlimited: true, started: false,
                       termDays: null, termEnd: null, extraLabel: null, extraEnd: null };
  out.history = [];
  const rows = Math.max(1, Math.ceil(n / ROW));
  for (let r = rows - 1; r >= 0; r--) {
    const part = marks.slice(r * ROW, r * ROW + ROW);
    out.history.push({
      free: true, row: r + 1, current: r === rows - 1,
      bought: ymd(student.created_at || Date.now()), lessonsTotal: ROW, lessonsUsed: part.length, format: 45,
      firstLesson: part[0] ? part[0].day : null, lastLesson: part.length ? part[part.length - 1].day : null, termEnd: null,
      lessons: part.map((m) => ({ day: m.day, s: 'ok', kind: m.kind, label: m.label })),
    });
  }
  return out;
}

module.exports = { invite, resolvePending, cabinet, ensureCols, appLink };
