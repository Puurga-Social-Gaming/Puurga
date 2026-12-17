/**
 * Profile security regression suite (production-minded).
 *
 * Usage (on VPS or local with API up):
 *   npx ts-node scripts/testProfileSecurity.ts
 *
 * Covers: ownership, prepared-statement path (no crash on special chars),
 * empty/partial updates, duplicate email/username, expired/forged tokens,
 * GET vs PUT semantics.
 */
import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { Client } from 'pg';

const BASE = process.env.PROFILE_TEST_BASE || 'http://127.0.0.1:3005';

type Check = { name: string; ok: boolean; detail?: string };

function sign(user: { id: string; email: string; role: string }, secret: string, exp = '15m') {
  return jwt.sign(
    { sub: user.id, userId: user.id, id: user.id, role: user.role, email: user.email },
    secret,
    { expiresIn: exp } as jwt.SignOptions
  );
}

async function api(
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function main() {
  const checks: Check[] = [];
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
     WHERE role IN ('super_admin', 'superadmin', 'user')
     ORDER BY CASE WHEN role ILIKE '%admin%' THEN 0 ELSE 1 END, username
     LIMIT 5`
  );
  if (rows.length < 2) {
    throw new Error('Need at least 2 profiles for ownership tests');
  }

  const self = rows.find((r: any) => r.username === 'adam') || rows[0];
  const other = rows.find((r: any) => r.id !== self.id) || rows[1];
  const token = sign(self, secret);
  const otherToken = sign(other, secret);
  const originalName = self.full_name || 'User';

  // 1) GET ignores body (must return self, not body spoof)
  {
    const r = await api('GET', '/api/users/profile', token);
    checks.push({
      name: 'GET returns authenticated user from DB',
      ok: r.status === 200 && r.json?.username === self.username,
      detail: `${r.status} ${r.json?.username}`,
    });
  }

  // 2) Partial update with full_name (Postman-style)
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

  // 3) Empty body partial — must not wipe profile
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

  // 4) Ownership — non-admin cannot update via targetId
  {
    const r = await api('PUT', '/api/users/profile', otherToken, {
      targetId: self.id,
      full_name: 'Hacked',
    });
    const victim = await api('GET', '/api/users/profile', token);
    checks.push({
      name: 'Non-admin targetId blocked (ownership)',
      ok: r.status === 403 && victim.json?.full_name !== 'Hacked',
      detail: `status=${r.status}`,
    });
  }

  // 5) Duplicate username
  {
    const r = await api('PUT', '/api/users/profile', token, {
      username: other.username,
    });
    checks.push({
      name: 'Duplicate username rejected',
      ok: r.status === 400,
      detail: `${r.status} ${r.json?.error || ''}`,
    });
  }

  // 6) Duplicate email (if other has email)
  if (other.email && other.email !== self.email) {
    const r = await api('PUT', '/api/users/profile', token, {
      email: other.email,
    });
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

  // 7) Apostrophe name — prepared statements must accept O'Brien-style safely
  {
    const put = await api('PUT', '/api/users/profile', token, {
      full_name: "O'Brien Test",
    });
    const get = await api('GET', '/api/users/profile', token);
    checks.push({
      name: 'Apostrophe name via parameterized update',
      ok: put.status === 200 && get.json?.full_name === "O'Brien Test",
      detail: `${put.status} ${get.json?.full_name}`,
    });
    await api('PUT', '/api/users/profile', token, { full_name: originalName });
  }

  // 8) Classic SQLi bio rejected (defense in depth; values still parameterized)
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

  // 9) Forged JWT
  {
    const forged = sign(self, 'not-the-real-secret');
    const r = await api('GET', '/api/users/profile', forged);
    checks.push({
      name: 'Forged JWT rejected',
      ok: r.status === 401,
      detail: `${r.status}`,
    });
  }

  // 10) Expired JWT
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

  // 11) Mass-assignment role ignored (use a non-admin subject when possible)
  {
    const subject =
      rows.find(
        (r: any) =>
          r.id !== self.id &&
          !String(r.role || '').toLowerCase().includes('admin')
      ) || other;
    const subjectToken = sign(subject, secret);
    const beforeRole = subject.role;
    const r = await api('PUT', '/api/users/profile', subjectToken, {
      role: 'super_admin',
      full_name: subject.full_name || subject.username,
    });
    const { rows: after } = await c.query(`SELECT role FROM profiles WHERE id = $1`, [
      subject.id,
    ]);
    const role = after[0]?.role;
    checks.push({
      name: 'Mass-assignment role ignored',
      ok: r.status === 200 && String(role) === String(beforeRole),
      detail: `before=${beforeRole} after=${role}`,
    });
  }

  await c.end();

  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) {
    console.log(`${c.ok ? '✅' : '❌'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
