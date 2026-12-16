// Синхронизация с приложением «СЕПТ · ДЗ» (your-vocal.vercel.app).
// Не функция Vercel (имя с «_»): вызывается из api/lessons.js?part=app, потому
// что в api/ уже 12 функций — потолок тарифа.
//
// Сдачи ДЗ из приложения и заявки на наставничество хранятся в базе приложения.
// База сайта их не копирует, а читает на лету через API приложения: приложение
// уже принимает токен преподавателя из этой базы (X-Site-Auth → isTeacher),
// поэтому проверка «это Николай» остаётся одной и той же в обоих местах,
// а отметка «проверено» или ответ ученику из базы виден в админ-режиме
// приложения сразу, и наоборот.
//
// Ученик базы ↔ сдачи приложения: ключ сдачи в приложении — «tg:<chat_id>»
// или «code:<код ученика>», заявки наставничества — tg_id. Сопоставляем по
// students.telegram_chat_id / tg_id / telegram_token.
const { query } = require('./_db');

const APP = 'https://your-vocal.vercel.app';

function hdr(req) {
return { 'X-Site-Auth': String(req.headers['x-site-auth'] || ''), 'content-type': 'application/json' };
}
async function appGet(req, path) {
const r = await fetch(APP + path, { headers: hdr(req) });
const d = await r.json().catch(() => null);
if (!r.ok || !d) throw new Error('приложение ответило ' + r.status);
return d;
}
async function appPost(req, path, body) {
const r = await fetch(APP + path, { method: 'POST', headers: hdr(req), body: JSON.stringify(body) });
const d = await r.json().catch(() => null);
return { status: r.status, data: d || { ok: false } };
}

async function studentKeys() {
const r = await query('SELECT id, telegram_chat_id, tg_id, telegram_token FROM students', []);
const bySkey = {}, byTg = {};
r.rows.forEach((s) => {
[s.telegram_chat_id, s.tg_id].forEach((t) => {
if (t != null && String(t).trim()) { bySkey['tg:' + String(t).trim()] = s.id; byTg[String(t).trim()] = s.id; }
});
if (s.telegram_token) bySkey['code:' + String(s.telegram_token).trim().toLowerCase()] = s.id;
});
return { bySkey, byTg, rows: r.rows };
}

function mentorView(m) {
const plan = Number(m.plan);
return {
id: m.id, plan, planTitle: plan === 2 ? '2 раза в неделю' : '1 раз в неделю',
reviews: plan === 2 ? 8 : 4, amount: m.amount, status: m.status,
createdAt: m.created_at, endsOn: m.ends_on, name: m.name, username: m.username, tgId: String(m.tg_id || ''),
};
}

async function handleApp(req, res, url) {
const view = url.searchParams.get('view') || 'summary';

if (req.method === 'POST') {
let b = req.body;
if (!b || typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; } }
// Действия со сдачами — те же, что в админ-режиме приложения.
if (['check', 'uncheck', 'reply'].includes(b.action)) {
const out = await appPost(req, '/api/hw-admin', { action: b.action, id: b.id, text: b.text });
res.status(out.status).json(out.data); return;
}
if (b.action === 'checkAll' && b.studentId) {
const keys = await studentKeys();
const skeys = Object.keys(keys.bySkey).filter((k) => keys.bySkey[k] === b.studentId);
for (const k of skeys) await appPost(req, '/api/hw-admin', { action: 'checkAll', skey: k });
res.status(200).json({ ok: true }); return;
}
if (b.action === 'mentorConfirm' || b.action === 'mentorReject') {
const out = await appPost(req, '/api/bot?path=mentor', { action: b.action === 'mentorConfirm' ? 'confirm' : 'reject', id: b.id });
res.status(out.status).json(out.data); return;
}
res.status(400).json({ ok: false, error: 'Неизвестное действие' }); return;
}

const keys = await studentKeys();
const [hw, mentor] = await Promise.all([
appGet(req, '/api/hw-admin').catch((e) => ({ ok: false, error: String(e.message || e) })),
appGet(req, '/api/bot?path=mentor&list=1').catch((e) => ({ ok: false, error: String(e.message || e) })),
]);
const mentors = ((mentor && mentor.list) || []).map((m) => Object.assign(mentorView(m), { studentId: keys.byTg[String(m.tg_id || '').trim()] || null }));

if (view === 'student') {
const studentId = url.searchParams.get('studentId');
if (!studentId) { res.status(400).json({ error: 'studentId required' }); return; }
const skeys = Object.keys(keys.bySkey).filter((k) => keys.bySkey[k] === studentId);
let items = [];
for (const k of skeys) {
const d = await appGet(req, '/api/hw-admin?student=' + encodeURIComponent(k)).catch(() => null);
if (d && d.items) items = items.concat(d.items.map((it) => Object.assign({}, it, { src: it.src ? APP + it.src : '' })));
}
items.sort((a, b) => new Date(b.at) - new Date(a.at));
res.status(200).json({
ok: true, linked: skeys.length > 0, items,
mentor: mentors.filter((m) => m.studentId === studentId),
appError: hw && hw.ok === false ? hw.error || 'нет связи с приложением' : null,
});
return;
}

// summary: счётчики непроверенного по ученикам базы + наставничество
const byStudent = {}, unlinked = [];
((hw && hw.students) || []).forEach((s) => {
const sid = keys.bySkey[s.key];
if (!sid) { if (s.fresh > 0 && !s.test) unlinked.push({ key: s.key, name: s.name, fresh: s.fresh }); return; }
const cur = byStudent[sid] || (byStudent[sid] = { fresh: 0, total: 0, last: null });
cur.fresh += s.fresh;
Object.values(s.cats || {}).forEach((c) => { cur.total += c.total; });
if (!cur.last || new Date(s.last) > new Date(cur.last)) cur.last = s.last;
});
res.status(200).json({
ok: true, byStudent, unlinked, mentors,
appError: hw && hw.ok === false ? hw.error || 'нет связи с приложением' : null,
});
}

module.exports = { handleApp };
