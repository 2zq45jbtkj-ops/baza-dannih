const { query } = require('./_db');
const { randomUUID } = require('crypto');
const auth = require('./_auth');

function rowToJson(row) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    schedule: row.schedule,
    scheduleFormat: row.schedule_format,
    trialNote: row.trial_note,
    packageSize: row.package_size,
    packageStartDate: row.package_start_date,
    telegramToken: row.telegram_token || null,
    createdAt: row.created_at,
    free: !!row.free,
    tgId: row.tg_id != null ? String(row.tg_id) : null,
    inviteUsername: row.invite_username || null,
    studioName: row.studio_name || null,
    freeWelcomeAt: row.free_welcome_at || null
  };
}

// Telegram Mini App («Режим админа» → выбор ученика) живёт на другом домене,
// поэтому без этих заголовков браузер резал запрос ещё до ответа, фронт падал
// в catch и показывал пустой список — выглядело как «учеников нет».
// Origin указан точечно, а не '*': эндпоинт отдаёт всех учеников целиком.
const ALLOWED_ORIGINS = ['https://your-vocal.vercel.app'];
// Локальные превью-серверы поднимаются на случайном свободном порту.
const LOCAL_ORIGIN = /^http:\/\/localhost:\d+$/;

// Весь файл — только для преподавателя (X-Site-Auth, см. api/_auth.js).
// Проверка CORS выше от чтения не защищала вообще: Origin смотрит браузер, а
// curl его просто не присылает — и получал список всех учеников вместе с их
// telegram_token, то есть готовые коды доступа к боту, Mini App и плееру.
// Токен выдают site-login.js (пароль от сайта) и admin-auth.js (два ключа,
// ими входит «Режим админа» в Mini App).
module.exports = async (req, res) => {
  const origin = req.headers && req.headers.origin;
  if (origin && (ALLOWED_ORIGINS.indexOf(origin) !== -1 || LOCAL_ORIGIN.test(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', auth.CORS_HEADERS);
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  // 17.12 (Коля): кнопка «➕ Добавить ученика бесплатно» в боте (vocal-bot free_add.py).
  // Бот шлёт X-Bot-Auth = sha256("baza-invite:" + токен бота) — оба проекта знают токен,
  // новой переменной не нужно. Пускает ТОЛЬКО в POST ?invite=1, остальное — как было.
  let botInvite = false;
  try {
    const iq = new URL(req.url, 'http://x').searchParams;
    const bt = process.env.TELEGRAM_BOT_TOKEN;
    const got = String((req.headers && req.headers['x-bot-auth']) || '');
    if (bt && got && req.method === 'POST' && iq.get('invite')) {
      const want = require('crypto').createHash('sha256').update('baza-invite:' + bt).digest('hex');
      const A = Buffer.from(got), B = Buffer.from(want);
      botInvite = A.length === B.length && require('crypto').timingSafeEqual(A, B);
    }
  } catch (e) { botInvite = false; }
  if (!botInvite && !auth.requireTeacher(req, res)) return;

  try {
    // Объединение двух карточек (страница /merge.html): ?merge=preview|run
    const mq = new URL(req.url, 'http://x').searchParams;
    if (mq.get('find') && req.method === 'GET') {
      res.status(200).json(await require('./_find').find(mq.get('find')));
      return;
    }
    // 16.12: бесплатный доступ к приложению по никнейму (api/_free.js)
    if (mq.get('invite') && req.method === 'POST') {
      let ib = req.body;
      if (!ib || typeof ib === 'string') { try { ib = JSON.parse(ib || '{}'); } catch (e) { ib = {}; } }
      const out = await require('./_free').invite(ib || {});
      res.status(out.status).json(out.error ? { error: out.error } : { student: rowToJson(out.student), found: out.found, welcome: out.welcome });
      return;
    }
    if (mq.get('merge')) {
      const merge = require('./_merge');
      if (mq.get('merge') === 'preview') {
        res.status(200).json(await merge.preview(mq.get('keep'), mq.get('drop')));
        return;
      }
      if (mq.get('merge') === 'run' && req.method === 'POST') {
        let mb = req.body;
        if (!mb || typeof mb === 'string') { try { mb = JSON.parse(mb || '{}'); } catch (e) { mb = {}; } }
        const out = await merge.run(mb.keep, mb.drop, mb.name);
        res.status(out.error ? 500 : 200).json(out);
        return;
      }
    }
    if (req.method === 'GET') {
      // приглашения, которые ждали, пока человек нажмёт Start в боте
      try { await require('./_free').resolvePending(); } catch (e) { console.error('free resolve:', e.message); }
      const r = await query('SELECT * FROM students ORDER BY created_at ASC, id ASC', []);
      res.status(200).json({ students: r.rows.map(rowToJson) });
      return;
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (!body || typeof body === 'string') {
        try { body = JSON.parse(body || '{}'); } catch (e) { body = {}; }
      }
      const b = body || {};
      if (!b.name || !String(b.name).trim()) {
        res.status(400).json({ error: 'name required' });
        return;
      }
      const id = b.id || ('s' + Date.now() + Math.floor(Math.random() * 1000));
      const status = b.status || 'trial';
      const token = randomUUID();
      const r = await query(
        'INSERT INTO students (id, name, status, telegram_token) VALUES ($1,$2,$3,$4) RETURNING *',
        [id, String(b.name).trim(), status, token]
      );
      res.status(200).json({ student: rowToJson(r.rows[0]) });
      return;
    }

    if (req.method === 'PATCH' || req.method === 'PUT') {
      const url = new URL(req.url, 'http://x');
      const id = (req.query && req.query.id) || url.searchParams.get('id');
      if (!id) { res.status(400).json({ error: 'id required' }); return; }
      let body = req.body;
      if (!body || typeof body === 'string') {
        try { body = JSON.parse(body || '{}'); } catch (e) { body = {}; }
      }
      const b = body || {};
      const sets = [];
      const values = [];
      let i = 1;
      if (b.name !== undefined && String(b.name).trim()) { sets.push(`name = $${i++}`); values.push(String(b.name).trim()); }
      if (b.status !== undefined) { sets.push(`status = $${i++}`); values.push(b.status); }
      if (b.free !== undefined) { sets.push(`free = $${i++}`); values.push(!!b.free); }
      if (b.studioName !== undefined) { sets.push(`studio_name = $${i++}`); values.push(String(b.studioName || '').trim() || null); }
      if (b.schedule !== undefined) { sets.push(`schedule = $${i++}`); values.push(b.schedule); }
      if (b.scheduleFormat !== undefined) { sets.push(`schedule_format = $${i++}`); values.push(b.scheduleFormat || null); }
      if (b.trialNote !== undefined) { sets.push(`trial_note = $${i++}`); values.push(b.trialNote || null); }
      if (b.packageSize !== undefined) { sets.push(`package_size = $${i++}`); values.push(b.packageSize === null || b.packageSize === '' ? null : Number(b.packageSize)); }
      if (b.packageStartDate !== undefined) { sets.push(`package_start_date = $${i++}`); values.push(b.packageStartDate || null); }
      // regenerateToken: true → выдаём новый UUID (старый перестаёт работать в боте)
      if (b.regenerateToken) { sets.push(`telegram_token = $${i++}`); values.push(randomUUID()); }
      if (!sets.length) { res.status(400).json({ error: 'nothing to update' }); return; }
      values.push(id);
      const r = await query(`UPDATE students SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`, values);
      if (!r.rows.length) { res.status(404).json({ error: 'not found' }); return; }
      res.status(200).json({ student: rowToJson(r.rows[0]) });
      return;
    }

    if (req.method === 'DELETE') {
      const url = new URL(req.url, 'http://x');
      const id = (req.query && req.query.id) || url.searchParams.get('id');
      if (!id) { res.status(400).json({ error: 'id required' }); return; }
      await query('DELETE FROM students WHERE id = $1', [id]);
      res.status(200).json({ ok: true });
      return;
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    const status = (err.code === 'DB_NOT_CONFIGURED' || err.code === 'AUTH_NOT_CONFIGURED') ? 503 : 500;
    res.status(status).json({ error: err.message || String(err) });
  }
};
