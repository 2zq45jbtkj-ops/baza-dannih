// Поиск по всей общей базе (бот записи + сайт), только чтение, только для
// преподавателя: ?find=<текст> в students.js. Нужен, чтобы найти человека,
// который записался только в боте и ещё не стал учеником базы.
const { query } = require('./_db');

async function find(text) {
  const q = String(text || '').trim();
  if (q.length < 3) return { error: 'too short' };
  const cols = await query(
    `SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`, []);
  const byTable = {}, schema = {};
  cols.rows.forEach((c) => {
    (schema[c.table_name] = schema[c.table_name] || []).push(c.column_name + ':' + c.data_type);
    if (['text', 'character varying', 'jsonb', 'json'].includes(c.data_type)) (byTable[c.table_name] = byTable[c.table_name] || []).push(c.column_name);
  });
  const hits = [];
  for (const t of Object.keys(byTable)) {
    const where = byTable[t].map((c) => `"${c}"::text ILIKE $1`).join(' OR ');
    try {
      const r = await query(`SELECT * FROM "${t}" WHERE ${where} LIMIT 20`, ['%' + q + '%']);
      r.rows.forEach((row) => hits.push({ table: t, row }));
    } catch (e) { hits.push({ table: t, error: String(e.message || e) }); }
  }
  return { schema, hits };
}

module.exports = { find };
