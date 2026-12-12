/**
 * Profile security regression suite (production-minded).
 * Usage: node scripts/testProfileSecurity.js
 */
require('dotenv').config();
const jwt = require('jsonwebtoken');
const { Client } = require('pg');

const BASE = process.env.PROFILE_TEST_BASE || 'http://127.0.0.1:3005';

function sign(user, secret, exp = '15m') {
  return jwt.sign(
    { sub: user.id, userId: user.id, id: user.id, role: user.role, email: user.email },
    secret,
    { expiresIn: exp }
  );
}

async function api(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function isAdminRole(role) {
  return String(role || '').toLowerCase().includes('admin');
}

async function main() {
  const checks = [];
  const secret = process.env.JWT_SECRET || process.env.SUPABASE_JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET missing');

  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: String(process.env.DB_PASSWORD || ''),
  });
  await c.connect();

  const { rows } = await c.query(
    `SELECT id, username, role, email, full_name
     FROM profiles
     ORDER BY username
     LIMIT 20`
  );
  if (rows.length < 2) throw new Error('Need at least 2 profiles for ownership tests');

  const self = rows.find((r) => r.username === 'adam') || rows[0];
  const other = rows.find((r) => r.id !== self.id) || rows[1];
  const token = sign(self, secret);
  const originalName = self.full_name || 'User';

  let attacker = rows.find((r) => r.id !== self.id && !isAdminRole(r.role));
  let restoredAttackerRole = null;
  if (!attacker) {
    attacker = { ...other };
    restoredAttackerRole = other.role;
    await c.query(`UPDATE profiles SET role = 'user' WHERE id = $1`, [attacker.id]);
    attacker.role = 'user';
  }
  const attackerToken = sign(attacker, secret);

  try {
    {
      const r = await api('GET', '/api/users/profile', token);
      checks.push({
        name: 'GET returns authenticated user from DB',
        ok: r.status === 200 && r.json?.username === self.username,
        detail: `${r.status} ${r.json?.username}`,
      });
    }

    {
      const marker = `Reg${Date.now().toString(36).slice(-5)}`;
      const put = await api('PUT', '/api/users/profile', token, { full_name: marker });
      const get = await api('GET', '/api/users/profile', token);
      checks.push({
        name: 'PUT full_name + GET match (partial update)',
        ok: put.status === 200 && get.json?.full_name === marker,
        detail: `put=${put.json?.full_name} get=${get.json?.full_name}`,
      });
      await api('PUT', '/api/users/profile', token, { full_name: originalName });
    }

    {
      const before = await api('GET', '/api/users/profile', token);
      const put = await api('PUT', '/api/users/profile', token, {});
      const after = await api('GET', '/api/users/profile', token);
      checks.push({
        name: 'Empty PUT does not wipe name/username',
        ok:
          put.status === 200 &&
          after.json?.username === before.json?.username &&
          Boolean(after.json?.full_name || after.json?.username),
        detail: `before=${before.json?.full_name} after=${after.json?.full_name}`,
      });
    }

    {
      const r = await api('PUT', '/api/users/profile', attackerToken, {
        targetId: self.id,
        full_name: 'Hacked',
      });
      const victim = await api('GET', '/api/users/profile', token);
      checks.push({
        name: 'Non-admin targetId blocked (ownership)',
        ok: r.status === 403 && victim.json?.full_name !== 'Hacked',
        detail: `status=${r.status} attacker=${attacker.username}/${attacker.role}`,
      });
    }

    {
      const r = await api('PUT', '/api/users/profile', token, { username: other.username });
      checks.push({
        name: 'Duplicate username rejected',
        ok: r.status === 400,
        detail: `${r.status} ${r.json?.error || ''}`,
      });
    }

    if (other.email && other.email !== self.email) {
      const r = await api('PUT', '/api/users/profile', token, { email: other.email });
      checks.push({
        name: 'Duplicate email rejected',
        ok: r.status === 400,
        detail: `${r.status} ${r.json?.error || ''}`,
      });
    } else {
      checks.push({
        name: 'Duplicate email rejected',
        ok: true,
        detail: 'skipped (no distinct other email)',
      });
    }

    {
      const put = await api('PUT', '/api/users/profile', token, { full_name: "O'Brien Marie" });
      const get = await api('GET', '/api/users/profile', token);
      checks.push({
        name: 'Apostrophe name via parameterized update',
        ok: put.status === 200 && get.json?.full_name === "O'Brien Marie",
        detail: `${put.status} ${get.json?.full_name}`,
      });
      await api('PUT', '/api/users/profile', token, { full_name: originalName });
    }

    {
      const r = await api('PUT', '/api/users/profile', token, {
        bio: "'; DROP TABLE profiles;--",
      });
      checks.push({
        name: 'SQLi-looking bio rejected',
        ok: r.status === 400,
        detail: `${r.status}`,
      });
    }

    {
      const forged = sign(self, 'not-the-real-secret');
      const r = await api('GET', '/api/users/profile', forged);
      checks.push({
        name: 'Forged JWT rejected',
        ok: r.status === 401,
        detail: `${r.status}`,
      });
    }

    {
      const expired = jwt.sign(
        { sub: self.id, email: self.email, role: self.role },
        secret,
        { expiresIn: -10 }
      );
      const r = await api('GET', '/api/users/profile', expired);
      checks.push({
        name: 'Expired JWT rejected',
        ok: r.status === 401,
        detail: `${r.status}`,
      });
    }

    {
      const subject = attacker;
      const subjectToken = sign(subject, secret);
      const beforeRole = 'user';
      const r = await api('PUT', '/api/users/profile', subjectToken, {
        role: 'super_admin',
        full_name: subject.full_name || subject.username,
      });
      const { rows: after } = await c.query('SELECT role FROM profiles WHERE id = $1', [
        subject.id,
      ]);
      const role = after[0]?.role;
      checks.push({
        name: 'Mass-assignment role ignored',
        ok: r.status === 200 && String(role) === beforeRole,
        detail: `before=${beforeRole} after=${role}`,
      });
    }
  } finally {
    if (restoredAttackerRole) {
      await c.query(`UPDATE profiles SET role = $1 WHERE id = $2`, [
        restoredAttackerRole,
        attacker.id,
      ]);
    }
    await c.end();
  }

  const failed = checks.filter((c) => !c.ok);
  for (const item of checks) {
    console.log(`${item.ok ? '✅' : '❌'} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  }
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
