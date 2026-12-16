const { query } = require('./_db');
const { sendTelegramMessage } = require('./_telegram');
const auth = require('./_auth');

function fmtDue(due) {
  if (!due) return '';
  const parts = String(due).slice(0, 10).split('-');
  return parts.length === 3 ? ' — до ' + parts[2] + '.' + parts[1] + '.' + parts[0] : '';
}

// Отправляет ученику уведомление о домашнем задании в Telegram, если у него
// сохранён chat_id (см. POST /api/student-public). Ошибка отправки не должна
// ронять сохранение урока — поэтому исключения здесь гасятся молча.
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля',
  'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// «20 ноября» — дедлайн словами, без сокращений (Николай, 13.11).
function dueWords(due) {
  if (!due) return '';
  const p = String(due).slice(0, 10).split('-');
  if (p.length !== 3) return '';
  const m = parseInt(p[1], 10), d = parseInt(p[2], 10);
  return m >= 1 && m <= 12 && d ? d + ' ' + MONTHS_GEN[m - 1] : '';
}

// Николай (13.11): когда он открывает ученику тему, ученику приходит только
// «Тема «Дыхание» открыта до 20 ноября» — по строке на каждую открытую тему.
function topicOpenText(items) {
  return items.map((it) => {
    const due = dueWords(it.due);
    return 'Тема «' + String(it.title || '').trim() + '» открыта' + (due ? ' до ' + due : '');
  }).join('\n');
}

async function notifyHomeworkSent(studentId, hwItems) {
  try {
    const items = (Array.isArray(hwItems) ? hwItems : []).filter((it) => it && String(it.title || '').trim());
    if (!items.length) return;
    // chat_id из Mini App, а если его нет — Telegram, привязанный в боте записи.
    const sr = await query('SELECT telegram_chat_id, tg_id FROM students WHERE id = $1', [studentId]);
    const row = sr.rows[0] || {};
    const chatId = row.telegram_chat_id || (row.tg_id ? String(row.tg_id) : null);
    if (!chatId) return;
    await sendTelegramMessage(chatId, topicOpenText(items));
  } catch (e) {
    // намеренно молча — доставка в Telegram не должна блокировать сохранение
  }
}

/* ---------- ежедневное напоминание о домашнем задании ----------

   GET /api/lessons?part=hw-reminder — дёргается Vercel Cron раз в сутки
   (расписание в vercel.json). Отдельным файлом в api/ эту ручку сделать
   нельзя: проект на Hobby-плане и уже занимает все 12 serverless-функций,
   тринадцатая роняет деплой целиком. Поэтому — ветка внутри lessons.js, тем
   же приёмом, что api/intake.js?part=srezy. Домашние задания и так лежат в
   lesson_log, который обслуживает именно этот файл.

   Пишем ученику, только если выполнены ОБА условия: задание не отмечено
   выполненным И ученик сутки не открывал Mini App. Тому, кто заходит и
   занимается, бот не пишет вовсе. */

const REMINDER_LOOKBACK_DAYS = 7;

function hwIsDone(item) {
  return /выполнен/i.test(String((item && item.status) || ''));
}

// Сколько дней осталось до дедлайна: >0 — ещё есть время, 0 — сегодня,
// <0 — просрочено. Считаем в календарных днях по UTC: due хранится как
// дата без времени, и разница часовых поясов сдвинула бы её на сутки.
function daysUntil(due, todayMs) {
  if (!due) return null;
  const t = Date.parse(String(due).slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(t)) return null;
  return Math.round((t - todayMs) / 86400000);
}

function reminderText(name, items, todayMs) {
  const lines = items.map((it) => {
    const left = daysUntil(it.due, todayMs);
    // Хвост в скобках, а не через тире: fmtDue уже начинается с « — до …»,
    // и два тире подряд в одной строке читаются как опечатка.
    let tail = '';
    if (left === null) tail = '';
    else if (left < 0) tail = ` (просрочено на ${-left} дн.)`;
    else if (left === 0) tail = ' (сегодня последний день)';
    else if (left === 1) tail = ' (остался 1 день)';
    else tail = ` (осталось ${left} дн.)`;
    return `• [Уровень ${it.level || '?'}] ${it.title}${fmtDue(it.due)}${tail}`;
  });
  const hello = name ? `${String(name).trim().split(' ')[0]}, ` : '';
  return `🎤 ${hello}не вижу тебя в приложении, а домашнее задание ждёт:\n\n` +
    `${lines.join('\n')}\n\n` +
    'Открой мини-приложение и отметь выполненное — тогда я перестану напоминать.';
}

async function runHomeworkReminders(req, res) {
  // Vercel Cron сам подставляет заголовок Authorization: Bearer $CRON_SECRET,
  // если переменная CRON_SECRET задана в проекте. Без неё ручка закрыта
  // наглухо: иначе разослать сообщения всем ученикам смог бы любой, кто
  // угадает адрес — ручка-то живёт внутри публичного /api/lessons.
  const secret = process.env.CRON_SECRET;
  if (!secret) { res.status(503).json({ error: 'CRON_SECRET not configured' }); return; }
  if ((req.headers.authorization || '') !== `Bearer ${secret}`) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }

  const todayMs = Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');

  // Отбор кандидатов целиком в SQL: «есть chat_id», «учится», «сутки не
  // заходил», «сегодня уже не писали». Порог последнего условия 20 часов,
  // а не 24: Vercel запускает крон в пределах часа, и при ровно 24 время
  // отправки уползало бы вперёд, пока в какие-то сутки не пропустилось бы.
  const cands = await query(
    `SELECT id, name, telegram_chat_id
       FROM students
      WHERE telegram_chat_id IS NOT NULL AND telegram_chat_id <> ''
        AND status IN ('active', 'trial')
        AND (last_seen_at IS NULL OR last_seen_at < now() - interval '24 hours')
        AND (hw_reminder_sent_at IS NULL OR hw_reminder_sent_at < now() - interval '20 hours')`
  );

  let sent = 0;
  let noPendingHw = 0;
  let failed = 0;
  for (const st of cands.rows) {
    const lr = await query(
      `SELECT hw_items FROM lesson_log
        WHERE student_id = $1 AND hw_items IS NOT NULL AND jsonb_array_length(hw_items) > 0
        ORDER BY lesson_date DESC LIMIT 20`,
      [st.id]
    );

    // Дубли по title+due убираем так же, как в GET /api/student-public:
    // одно и то же задание может быть выписано на нескольких уроках подряд.
    const seen = new Set();
    const pending = [];
    for (const row of lr.rows) {
      for (const it of (Array.isArray(row.hw_items) ? row.hw_items : [])) {
        const key = `${it.title}|${it.due}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (hwIsDone(it)) continue;
        const left = daysUntil(it.due, todayMs);
        // Про задания без дедлайна и просроченные больше чем на неделю не
        // напоминаем: иначе бот пишет ученику бесконечно и его перестают
        // читать вовсе. Такое задание Николай либо закроет, либо выдаст заново.
        if (left === null || left < -REMINDER_LOOKBACK_DAYS) continue;
        pending.push(it);
      }
    }
    if (!pending.length) { noPendingHw += 1; continue; }

    pending.sort((a, b) => (String(a.due || '9999') < String(b.due || '9999') ? -1 : 1));
    const r = await sendTelegramMessage(st.telegram_chat_id, reminderText(st.name, pending, todayMs));
    // Штамп ставим только на реально доставленное сообщение: если ученик
    // заблокировал бота или chat_id протух, строка останется кандидатом и
    // попытка повторится завтра, а не «отметится отправленной» навсегда.
    if (r && r.ok) {
      await query('UPDATE students SET hw_reminder_sent_at = now() WHERE id = $1', [st.id]);
      sent += 1;
    } else {
      failed += 1;
    }
  }

  res.status(200).json({ ok: true, candidates: cands.rows.length, sent, noPendingHw, failed });
}

function rowToJson(row) {
  return {
    id: row.id,
    studentId: row.student_id,
    lessonDate: row.lesson_date instanceof Date
      ? row.lesson_date.toISOString().slice(0, 10)
      : row.lesson_date,
    topic: row.topic,
    workLow: row.work_low,
    workHigh: row.work_high,
    goal: row.goal,
    structures: row.structures || [],
    intensity: row.intensity,
    grade: row.grade,
    cvtModes: row.cvt_modes || [],
    anchors: row.anchors || [],
    newProblem: row.new_problem,
    hw: row.homework,
    takes: row.takes || [],
          lessonSteps: row.lesson_steps || [],
          newProblems: row.new_problems || [],
          hwItems: row.hw_items || [],
          hwSent: row.hw_sent || false,
          warmupIds: row.warmup_ids || [],
    // Legacy fields from the old (unused, improvised) Дневник занятий UI —
    // kept for backward compatibility, not written to by the current form.
    effortLevel: row.effort_level,
    rangeWorked: row.range_worked,
    whatWorked: row.what_worked,
    whatDidnt: row.what_didnt,
    newTension: row.new_tension,
    mediaUrl: row.media_url,
    progressFlag: row.progress_flag,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

// ---------------------------------------------------------------------------
// КАЛЕНДАРЬ (?part=calendar)
// ---------------------------------------------------------------------------

// Категории события. 'life' — личное время, не урок: ученика у него нет,
// и фронтенд обнуляет student_id сам, но подстраховываемся и здесь.
// Неизвестное значение сводится к 'personal', а не пишется как есть —
// иначе опечатка в клиенте дала бы событие без цвета и без легенды.
const CAL_SOURCES = ['personal', 'studio', 'life'];

// Колонку типа DATE драйвер pg отдаёт объектом Date, а не строкой. Наивное
// String(дата).slice(0,10) превращало её в "Wed Nov 04" — фронтенд сравнивал
// это с "2026-11-04", не находил совпадений, и сохранённые уроки просто не
// появлялись в сетке. Поэтому Date форматируем руками, а уже готовую строку
// (если драйвер однажды начнёт отдавать строку) просто подрезаем.
//
// getFullYear/getMonth/getDate, а не toISOString: pg создаёт Date на
// локальную полночь, и перевод в UTC сдвинул бы дату на сутки назад для
// любого часового пояса восточнее Гринвича.
function calDayStr(v) {
  if (!v) return null;
  if (v instanceof Date) {
    const p = (n) => String(n).padStart(2, '0');
    return v.getFullYear() + '-' + p(v.getMonth() + 1) + '-' + p(v.getDate());
  }
  return String(v).slice(0, 10);
}

function calRow(r) {
  return {
    id: r.id,
    studentId: r.student_id || null,
    source: r.source || 'personal',
    title: r.title || '',
    day: calDayStr(r.day),
    startMin: r.start_min,
    endMin: r.end_min,
    location: r.location || '',
    note: r.note || '',
    color: r.color || null,
    repeatWeekly: !!r.repeat_weekly,
    repeatUntil: calDayStr(r.repeat_until),
    externalId: r.external_id || null,
    canceled: !!r.canceled
  };
}

function calBody(req) {
  let body = req.body;
  if (!body || typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch (e) { body = {}; }
  }
  return body || {};
}

async function handleCalendar(req, res, url) {
  const q = (k) => (req.query && req.query[k]) || url.searchParams.get(k);

  if (req.method === 'GET') {
    // Разовые события берём по пересечению с окном, повторяющиеся — все,
    // что ещё не закончились: развернуть их по дням должен фронтенд,
    // который и так знает, какую неделю рисует.
    const from = q('from');
    const to = q('to');
    if (!from || !to) { res.status(400).json({ error: 'from and to required' }); return; }
    const r = await query(
      `SELECT * FROM calendar_events
        WHERE (repeat_weekly IS NOT TRUE AND day BETWEEN $1 AND $2)
           OR (repeat_weekly IS TRUE AND day <= $2
               AND (repeat_until IS NULL OR repeat_until >= $1))
        ORDER BY day, start_min`,
      [from, to]
    );
    res.status(200).json({ events: r.rows.map(calRow) });
    return;
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    const b = calBody(req);
    if (!b.day || b.startMin == null || b.endMin == null) {
      res.status(400).json({ error: 'day, startMin and endMin required' });
      return;
    }
    if (Number(b.endMin) <= Number(b.startMin)) {
      res.status(400).json({ error: 'endMin must be greater than startMin' });
      return;
    }
    const id = b.id || ('ce' + Date.now() + Math.random().toString(36).slice(2, 7));
    const r = await query(
      `INSERT INTO calendar_events
         (id, student_id, source, title, day, start_min, end_min,
          location, note, color, repeat_weekly, repeat_until, external_id, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now())
       ON CONFLICT (id) DO UPDATE SET
         student_id = EXCLUDED.student_id, source = EXCLUDED.source,
         title = EXCLUDED.title, day = EXCLUDED.day,
         start_min = EXCLUDED.start_min, end_min = EXCLUDED.end_min,
         location = EXCLUDED.location, note = EXCLUDED.note,
         color = EXCLUDED.color, repeat_weekly = EXCLUDED.repeat_weekly,
         repeat_until = EXCLUDED.repeat_until, updated_at = now()
       RETURNING *`,
      [
        id,
        b.source === 'life' ? null : (b.studentId || null),
        CAL_SOURCES.includes(b.source) ? b.source : 'personal',
        b.title || '',
        String(b.day).slice(0, 10),
        Number(b.startMin),
        Number(b.endMin),
        b.location || '',
        b.note || '',
        b.color || null,
        !!b.repeatWeekly,
        b.repeatUntil ? String(b.repeatUntil).slice(0, 10) : null,
        b.externalId || null
      ]
    );
    // Накладки проверяем сразу после записи: Николаю в Telegram уходит сообщение
    // о новой накладке (один раз), фронту — актуальный список для плашки.
    let conflicts = null;
    if (q('bulk') !== '1') { try { conflicts = await require('./_conflicts').checkConflicts(); } catch (e) {} }
    res.status(200).json({ event: calRow(r.rows[0]), conflicts });
    return;
  }

  if (req.method === 'DELETE') {
    const id = q('id');
    if (!id) { res.status(400).json({ error: 'id required' }); return; }
    await query('DELETE FROM calendar_events WHERE id = $1', [id]);
    let conflicts = null;
    if (q('bulk') !== '1') { try { conflicts = await require('./_conflicts').checkConflicts(); } catch (e) {} }
    res.status(200).json({ ok: true, conflicts });
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}

module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const part = (req.query && req.query.part) || url.searchParams.get('part');

    // Крон-ручка, а не CRUD: проверяется до всего остального и не трогает
    // ни studentId, ни тело запроса. См. runHomeworkReminders выше.
    if (part === 'hw-reminder') {
      // 16.12: заодно привязать ждущие бесплатные приглашения (api/_free.js)
      try { await require('./_free').resolvePending(); } catch (e) { console.error('free resolve:', e.message); }
      await runHomeworkReminders(req, res);
      return;
    }

    // Синк расписания студии по крону (раз в сутки). Своя защита по CRON_SECRET,
    // как у hw-reminder; из календаря тот же синк зовётся ниже, под requireTeacher.
    // Занятое время для бота записи / приложения / страниц-ссылок (16.12).
    // Без имён: только дни и интервалы. Защита — заголовок X-Busy-Secret
    // (env BUSY_SECRET; у бота тот же). Перед ответом подтягиваем ЛЗ, если
    // с прошлого синка прошло больше 10 минут — человек видит свежие окна.
    if (part === 'busy') {
      const secret = process.env.BUSY_SECRET;
      if (!secret || (req.headers['x-busy-secret'] || '') !== secret) { res.status(401).json({ error: 'unauthorized' }); return; }
      try { await require('./_lzsync').runSync(false); } catch (e) {}
      const C = require('./_conflicts');
      const from = url.searchParams.get('from') || C.localToday();
      const to = url.searchParams.get('to') || C.addDays(from, 90);
      const r = await query(
        `SELECT day, start_min, end_min, repeat_weekly, repeat_until, source, canceled, title, student_id FROM calendar_events
          WHERE (repeat_weekly IS NOT TRUE AND day BETWEEN $1 AND $2)
             OR (repeat_weekly IS TRUE AND day <= $2 AND (repeat_until IS NULL OR repeat_until >= $1))`, [from, to]);
      const busy = [];
      for (const e of r.rows) {
        if (e.canceled || /\(перенос\/пропуск\)/.test(e.title || '')) continue;
        const d0 = (e.day instanceof Date ? e.day.toISOString() : String(e.day)).slice(0, 10);
        const until = e.repeat_until ? (e.repeat_until instanceof Date ? e.repeat_until.toISOString() : String(e.repeat_until)).slice(0, 10) : to;
        if (!e.repeat_weekly) { busy.push({ day: d0, start: e.start_min, end: e.end_min, kind: e.source }); continue; }
        for (let d = d0; d <= to && d <= until; d = C.addDays(d, 7)) if (d >= from) busy.push({ day: d, start: e.start_min, end: e.end_min, kind: e.source });
      }
      busy.sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.start - b.start);
      res.status(200).json({ ok: true, from, to, tz: '+05:00', busy });
      return;
    }

    if (part === 'lz-cron') {
      const secret = process.env.CRON_SECRET;
      if (!secret || (req.headers.authorization || '') !== `Bearer ${secret}`) { res.status(401).json({ error: 'unauthorized' }); return; }
      await require('./_lzsync').handle(req, res, url, true);
      return;
    }

    // Всё остальное — Дневник занятий, только преподавателю. Проверка стоит
    // ПОСЛЕ ветки hw-reminder намеренно: у крона своя защита по CRON_SECRET,
    // а Vercel Cron шлёт Authorization: Bearer, не X-Site-Auth — поставь
    // requireTeacher выше, и ежедневные напоминания молча перестали бы ходить.
    if (!auth.requireTeacher(req, res)) return;

    // Календарь живёт здесь, а не в api/calendar.js, потому что в api/ уже
    // ровно 12 serverless-функций — потолок тарифа. Тот же приём, что и у
    // hw-reminder: ветка по ?part=, а не новый файл. Стоит ПОСЛЕ
    // requireTeacher: в событиях лежат имена учеников.
    if (part === 'conflicts') { const C = require('./_conflicts'); res.status(200).json({ conflicts: await C.checkConflicts() }); return; }
    if (part === 'calendar-notify') { let b = req.body; if (!b || typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; } } res.status(200).json(await require('./_conflicts').notifyMove(b || {})); return; }
    if (part === 'teacher-chat') { let b = req.body; if (!b || typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; } } let id = String((b && b.chatId) || '').trim(); if (!id && b && b.fromStudent) { const rr = await query('SELECT telegram_chat_id, tg_id FROM students WHERE id = $1', [String(b.fromStudent)]); id = String((rr.rows[0] && (rr.rows[0].telegram_chat_id || rr.rows[0].tg_id)) || ''); } if (!/^-?\d{5,}$/.test(id)) { res.status(400).json({ error: 'chatId' }); return; } await query(`INSERT INTO field_dicts (field_key, pinned, added, updated_at) VALUES ('__teacher','{}',$1,now()) ON CONFLICT (field_key) DO UPDATE SET added = EXCLUDED.added, updated_at = now()`, [[id]]); await query(`DELETE FROM field_dicts WHERE field_key = '__conflicts'`); let n = 0; try { n = (await require('./_conflicts').checkConflicts()).length; } catch (e) {} res.status(200).json({ ok: true, conflicts: n }); return; }
    if (part === 'studio-sync') { await require('./_lzsync').handle(req, res, url, false); return; } if (part === 'app') { await require('./_appsync').handleApp(req, res, url); return; } if (part === 'calendar') {
      await handleCalendar(req, res, url);
      return;
    }

    if (req.method === 'GET') {
      const studentId = (req.query && req.query.studentId) || url.searchParams.get('studentId');
      if (!studentId) { res.status(400).json({ error: 'studentId required' }); return; }
      const r = await query(
        'SELECT * FROM lesson_log WHERE student_id = $1 ORDER BY lesson_date DESC, id DESC',
        [studentId]
      );
      res.status(200).json({ lessons: r.rows.map(rowToJson) });
      return;
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (!body || typeof body === 'string') {
        try { body = JSON.parse(body || '{}'); } catch (e) { body = {}; }
      }
      const b = body || {};
      if (!b.studentId || !b.lessonDate) {
        res.status(400).json({ error: 'studentId and lessonDate required' });
        return;
      }
      const r = await query(
        `INSERT INTO lesson_log (
           student_id, lesson_date, topic, work_low, work_high, goal,
           structures, intensity, grade, cvt_modes, anchors, new_problem,
           homework, takes, lesson_steps, new_problems, hw_items, hw_sent, warmup_ids
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         RETURNING *`,
        [
          b.studentId,
          b.lessonDate,
          b.topic || null,
          b.workLow || null,
          b.workHigh || null,
          b.goal || null,
          Array.isArray(b.structures) ? b.structures : [],
          b.intensity === undefined || b.intensity === null || b.intensity === '' ? null : Number(b.intensity),
          b.grade === undefined || b.grade === null || b.grade === '' ? null : Number(b.grade),
          Array.isArray(b.cvtModes) ? b.cvtModes : [],
          Array.isArray(b.anchors) ? b.anchors : [],
          b.newProblem || null,
          b.hw || null,
          JSON.stringify(Array.isArray(b.takes) ? b.takes : []),
                    JSON.stringify(Array.isArray(b.lessonSteps) ? b.lessonSteps : []),
                    Array.isArray(b.newProblems) ? b.newProblems : [],
                    JSON.stringify(Array.isArray(b.hwItems) ? b.hwItems : []),
                    !!b.hwSent,
                    Array.isArray(b.warmupIds) ? b.warmupIds : []
        ]
      );
      if (b.hwSent) {
        await notifyHomeworkSent(r.rows[0].student_id, r.rows[0].hw_items);
      }
      res.status(200).json({ lesson: rowToJson(r.rows[0]) });
      return;
    }

    if (req.method === 'PATCH') {
      const id = (req.query && req.query.id) || url.searchParams.get('id');
      if (!id) { res.status(400).json({ error: 'id required' }); return; }
      let body = req.body;
      if (!body || typeof body === 'string') {
        try { body = JSON.parse(body || '{}'); } catch (e) { body = {}; }
      }
      const b = body || {};

      const cols = [];
      const vals = [];
      let i = 1;

      if (Object.prototype.hasOwnProperty.call(b, 'lessonDate')) { cols.push(`lesson_date = $${i++}`); vals.push(b.lessonDate); }
      if (Object.prototype.hasOwnProperty.call(b, 'topic')) { cols.push(`topic = $${i++}`); vals.push(b.topic || null); }
      if (Object.prototype.hasOwnProperty.call(b, 'workLow')) { cols.push(`work_low = $${i++}`); vals.push(b.workLow || null); }
      if (Object.prototype.hasOwnProperty.call(b, 'workHigh')) { cols.push(`work_high = $${i++}`); vals.push(b.workHigh || null); }
      if (Object.prototype.hasOwnProperty.call(b, 'goal')) { cols.push(`goal = $${i++}`); vals.push(b.goal || null); }
      if (Object.prototype.hasOwnProperty.call(b, 'structures')) { cols.push(`structures = $${i++}`); vals.push(Array.isArray(b.structures) ? b.structures : []); }
      if (Object.prototype.hasOwnProperty.call(b, 'intensity')) { cols.push(`intensity = $${i++}`); vals.push(b.intensity === null || b.intensity === '' ? null : Number(b.intensity)); }
      if (Object.prototype.hasOwnProperty.call(b, 'grade')) { cols.push(`grade = $${i++}`); vals.push(b.grade === null || b.grade === '' ? null : Number(b.grade)); }
      if (Object.prototype.hasOwnProperty.call(b, 'cvtModes')) { cols.push(`cvt_modes = $${i++}`); vals.push(Array.isArray(b.cvtModes) ? b.cvtModes : []); }
      if (Object.prototype.hasOwnProperty.call(b, 'anchors')) { cols.push(`anchors = $${i++}`); vals.push(Array.isArray(b.anchors) ? b.anchors : []); }
      if (Object.prototype.hasOwnProperty.call(b, 'newProblem')) { cols.push(`new_problem = $${i++}`); vals.push(b.newProblem || null); }
      if (Object.prototype.hasOwnProperty.call(b, 'hw')) { cols.push(`homework = $${i++}`); vals.push(b.hw || null); }
      if (Object.prototype.hasOwnProperty.call(b, 'takes')) { cols.push(`takes = $${i++}`); vals.push(JSON.stringify(Array.isArray(b.takes) ? b.takes : [])); }
            if (Object.prototype.hasOwnProperty.call(b, 'lessonSteps')) { cols.push(`lesson_steps = $${i++}`); vals.push(JSON.stringify(Array.isArray(b.lessonSteps) ? b.lessonSteps : [])); }
            if (Object.prototype.hasOwnProperty.call(b, 'newProblems')) { cols.push(`new_problems = $${i++}`); vals.push(Array.isArray(b.newProblems) ? b.newProblems : []); }
            if (Object.prototype.hasOwnProperty.call(b, 'hwItems')) { cols.push(`hw_items = $${i++}`); vals.push(JSON.stringify(Array.isArray(b.hwItems) ? b.hwItems : [])); }
            if (Object.prototype.hasOwnProperty.call(b, 'hwSent')) { cols.push(`hw_sent = $${i++}`); vals.push(!!b.hwSent); }
            if (Object.prototype.hasOwnProperty.call(b, 'warmupIds')) { cols.push(`warmup_ids = $${i++}`); vals.push(Array.isArray(b.warmupIds) ? b.warmupIds : []); }

      if (!cols.length) {
        const cur = await query('SELECT * FROM lesson_log WHERE id = $1', [id]);
        if (!cur.rows[0]) { res.status(404).json({ error: 'not found' }); return; }
        res.status(200).json({ lesson: rowToJson(cur.rows[0]) });
        return;
      }

      cols.push(`updated_at = now()`);
      vals.push(id);
      const r = await query(
        `UPDATE lesson_log SET ${cols.join(', ')} WHERE id = $${i} RETURNING *`,
        vals
      );
      if (!r.rows[0]) { res.status(404).json({ error: 'not found' }); return; }
      if (Object.prototype.hasOwnProperty.call(b, 'hwSent') && b.hwSent) {
        await notifyHomeworkSent(r.rows[0].student_id, r.rows[0].hw_items);
      }
      res.status(200).json({ lesson: rowToJson(r.rows[0]) });
      return;
    }

    if (req.method === 'DELETE') {
      const id = (req.query && req.query.id) || url.searchParams.get('id');
      if (!id) { res.status(400).json({ error: 'id required' }); return; }
      await query('DELETE FROM lesson_log WHERE id = $1', [id]);
      res.status(200).json({ ok: true });
      return;
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    const status = err.code === 'DB_NOT_CONFIGURED' ? 503 : 500;
    res.status(status).json({ error: err.message || String(err) });
  }
};
