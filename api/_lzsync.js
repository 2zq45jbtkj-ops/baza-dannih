/* ============================================================
   Синк расписания студии «Лаборатория звука» (school-lz.ru → calendar_events)

   Кабинет педагога school-lz.ru — SPA поверх api.php, первоисточник HolliHop.
   Вход: api.php?a=tlogin (сессия в HttpOnly-куке), всё расписание —
   api.php?a=overview → lessons[] {date,time,end,unit,room,discipline,pass,
   trial,students:[{id,name}]}. Время уже местное (+05:00), не конвертируем.

   Логин и пароль педагога — в env Vercel: LZ_LOGIN, LZ_PASSWORD.
   Файл с «_» — не serverless-функция (лимит 12), вызывается из lessons.js:
     ?part=studio-sync         — преподаватель (кнопка/открытие календаря)
     /api/cron/lz-sync         — Vercel Cron раз в сутки (CRON_SECRET)
   Чаще раза в 10 минут в студию не ходим: отметка времени — в field_dicts
   под ключом __lzsync (схему базы не трогаем).
   ============================================================ */
const { query } = require('./_db');

const BASE = 'https://school-lz.ru/teacher/api.php';
// Ставка на сессию: куки кабинета живут долго (remember:true), поэтому
// между синками держим их в памяти тёплой функции и логинимся заново,
// только если overview ответил 401.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
const MIN_GAP_MS = 10 * 60 * 1000;
const warmJar = {};

function cookiesFrom(resp, jar) {
  const list = typeof resp.headers.getSetCookie === 'function'
    ? resp.headers.getSetCookie()
    : (resp.headers.get('set-cookie') ? [resp.headers.get('set-cookie')] : []);
  list.forEach((c) => {
    const kv = String(c).split(';')[0];
    const i = kv.indexOf('=');
    if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  });
  return jar;
}
const jarStr = (jar) => Object.keys(jar).map((k) => k + '=' + jar[k]).join('; ');

async function lzFetch(path, jar, opts) {
  const o = opts || {};
  const headers = Object.assign({
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Referer': 'https://school-lz.ru/teacher/',
    'Origin': 'https://school-lz.ru',
    'X-Requested-With': 'XMLHttpRequest'
  }, o.headers || {});
  if (Object.keys(jar).length) headers.Cookie = jarStr(jar);
  const r = await fetch(BASE + path, { method: o.method || 'GET', headers, body: o.body, redirect: 'manual' });
  cookiesFrom(r, jar);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { status: r.status, text, json };
}

// Вход — как форма «Логин/пароль» кабинета: POST api.php?a=plogin, JSON,
// заголовок X-LZ:1. У школы лимит попыток (429 на ~15 минут), поэтому
// ровно ОДНА попытка за синк, без перебора вариантов.
async function login(jar) {
  const r = await lzFetch('?a=plogin', jar, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-LZ': '1' },
    body: JSON.stringify({ login: process.env.LZ_LOGIN, password: process.env.LZ_PASSWORD, remember: true })
  });
  if (r.status === 429) return { ok: false, error: 'rate_limited', retryAfter: r.json && r.json.retry_after };
  if (r.status < 200 || r.status >= 400) return { ok: false, error: 'login_failed', status: r.status };
  const ov = await lzFetch('?a=overview', jar);
  if (ov.json && Array.isArray(ov.json.lessons)) return { ok: true, overview: ov.json };
  return { ok: false, error: 'overview_failed', status: ov.status, sample: ov.text.slice(0, 160) };
}

const toMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const isoDay = (d) => d.toISOString().slice(0, 10);

async function getMark() {
  const r = await query("SELECT added FROM field_dicts WHERE field_key = '__lzsync'");
  const a = (r.rows[0] && r.rows[0].added) || [];
  return { at: Number(a[0] || 0), info: a[1] || '' };
}
async function setMark(at, info) {
  await query(
    `INSERT INTO field_dicts (field_key, pinned, added, updated_at) VALUES ('__lzsync', '{}', $1, now())
     ON CONFLICT (field_key) DO UPDATE SET added = EXCLUDED.added, updated_at = now()`,
    [[String(at), String(info || '')]]
  );
}

async function runSync(force) {
  if (!process.env.LZ_LOGIN || !process.env.LZ_PASSWORD) {
    return { ok: false, error: 'no_credentials', message: 'В Vercel не заданы LZ_LOGIN и LZ_PASSWORD' };
  }
  const mark = await getMark();
  if (!force && Date.now() - mark.at < MIN_GAP_MS) {
    return { ok: true, skipped: true, lastSync: new Date(mark.at).toISOString(), info: mark.info };
  }
  // Отметку ставим заранее, чтобы параллельные открытия календаря не долбили студию.
  await setMark(Date.now(), 'идёт синк');

  let res;
  try {
    if (Object.keys(warmJar).length) {
      const ov = await lzFetch('?a=overview', warmJar);
      if (ov.json && Array.isArray(ov.json.lessons)) res = { ok: true, overview: ov.json };
    }
    if (!res) { for (const k of Object.keys(warmJar)) delete warmJar[k]; res = await login(warmJar); }
  } catch (e) {
    await setMark(Date.now(), 'ошибка сети: ' + (e.message || e));
    return { ok: false, error: 'network', message: String(e.message || e) };
  }
  if (!res.ok) {
    await setMark(Date.now(), 'вход не удался: ' + res.error);
    return Object.assign({ ok: false }, res);
  }

  const today = new Date(Date.now() + 5 * 3600 * 1000); // местная дата (+05:00)
  const from = isoDay(new Date(today.getTime() - 14 * 86400000));
  const to = isoDay(new Date(today.getTime() + 90 * 86400000));

  const seen = [];
  let upserted = 0;
  for (const l of res.overview.lessons || []) {
    if (!l || !l.date || l.unit == null) continue;
    const day = String(l.date).slice(0, 10);
    if (day < from || day > to) continue;
    const s = toMin(l.time), e = toMin(l.end) != null ? toMin(l.end) : (s != null && l.minutes ? s + Number(l.minutes) : null);
    if (s == null || e == null || e <= s) continue;
    // «Онлайн Ельсукова Валерия Николаевна» → «Ельсукова Валерия (онлайн)»: в блоке календаря мало места.
    const names = (l.students || []).map((x) => {
      let n = String(x.name || '').trim(); const onl = /^Онлайн\s+/i.test(n);
      n = n.replace(/^Онлайн\s+/i, '').split(/\s+/).slice(0, 2).join(' ');
      return n ? n + (onl ? ' (онлайн)' : '') : '';
    }).filter(Boolean);
    const who = names.length ? names.join(', ') : (l.group || (l.trial ? 'Пробный' : ''));
    const title = ('ЛЗ' + (who ? ': ' + who : '')) + (l.pass ? ' (перенос/пропуск)' : '');
    const note = [l.discipline, l.trial ? 'пробный' : '', l.pass ? 'перенос или пропуск в HolliHop' : '']
      .filter(Boolean).join(' · ');
    // unit в HolliHop — это запись ученика (одна на все недели), а не урок:
    // отдельный урок = unit + дата + время начала.
    const key = l.unit + ':' + day + ':' + s;
    const ext = 'lz:' + key;
    seen.push(ext);
    await query(
      `INSERT INTO calendar_events (id, student_id, source, title, day, start_min, end_min, location, note,
                                    repeat_weekly, external_id, canceled, updated_at)
       VALUES ($1, NULL, 'studio', $2, $3, $4, $5, $6, $7, false, $8, $9, now())
       ON CONFLICT (source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
         title = EXCLUDED.title, start_min = EXCLUDED.start_min,
         end_min = EXCLUDED.end_min, location = EXCLUDED.location, note = EXCLUDED.note,
         canceled = EXCLUDED.canceled, updated_at = now()`,
      ['lz:' + key, title, day, s, e, String(l.room || '').trim(), note, ext, !!l.pass]
    );
    upserted++;
  }
  // Занятия, которые исчезли из студии (отменили/перенесли на другой unit), убираем —
  // только наши lz:-события и только в окне, которое студия нам показала.
  const del = await query(
    `DELETE FROM calendar_events WHERE source = 'studio' AND external_id LIKE 'lz:%'
       AND day >= $1 AND day <= $2 AND NOT (external_id = ANY($3))`,
    [from, to, seen]
  );
  try { await require('./_conflicts').checkConflicts(); } catch (e) {}
  const info = 'ок: ' + upserted + ' занятий, убрано ' + del.rowCount;
  await setMark(Date.now(), info);
  return { ok: true, upserted, removed: del.rowCount, from, to, lastSync: new Date().toISOString(), info };
}

async function handle(req, res, url, viaCron) {
  const force = viaCron || url.searchParams.get('force') === '1';
  try {
    if (req.method === 'GET' && url.searchParams.get('status') === '1') {
      const m = await getMark();
      res.status(200).json({ ok: true, lastSync: m.at ? new Date(m.at).toISOString() : null, info: m.info,
        configured: !!(process.env.LZ_LOGIN && process.env.LZ_PASSWORD) });
      return;
    }
    const out = await runSync(force);
    res.status(200).json(out);
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
}

module.exports = { handle, runSync };
