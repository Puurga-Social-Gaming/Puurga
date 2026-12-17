require('dotenv').config();
const jwt = require('jsonwebtoken');
const { Client } = require('pg');

(async () => {
  const c = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: String(process.env.DB_PASSWORD || ''),
  });
  await c.connect();
  const { rows: admins } = await c.query(
    `SELECT id, email, role FROM profiles WHERE role ILIKE '%super%' LIMIT 1`
  );
  const { rows: targets } = await c.query(
    `SELECT id, username, is_blocked FROM profiles
     WHERE COALESCE(role, 'user') = 'user'
     ORDER BY created_at DESC LIMIT 1`
  );
  if (!admins[0] || !targets[0]) {
    console.error('missing admin/target');
    process.exit(1);
  }
  const secret = process.env.JWT_SECRET || process.env.SUPABASE_JWT_SECRET;
  const token = jwt.sign(
    { sub: admins[0].id, email: admins[0].email, role: admins[0].role },
    secret,
    { expiresIn: '10m' }
  );
  const url = `http://127.0.0.1:3005/api/admin/users/${targets[0].id}/toggle-block`;
  const r1 = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  const j1 = await r1.json();
  console.log('toggle1', r1.status, j1, 'user', targets[0].username, 'was', targets[0].is_blocked);
  const r2 = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  console.log('toggle2', r2.status, await r2.json());
  await c.end();
  if (r1.status !== 200) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
