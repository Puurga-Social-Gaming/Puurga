/**
 * Smart Identity & Email Validation suite
 * Usage: node scripts/testIdentityValidation.js
 */
require('dotenv').config();
const jwt = require('jsonwebtoken');

const BASE = process.env.PROFILE_TEST_BASE || process.env.API_URL || 'http://127.0.0.1:3005';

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

async function main() {
  let evaluateIdentity;
  let scoreNameLike;
  try {
    ({ evaluateIdentity, scoreNameLike } = require('../dist/services/identityValidation'));
  } catch {
    console.error('Build backend first (npm run build) so dist/services/identityValidation.js exists');
    process.exit(1);
  }

  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  // Display names
  add('reject 3-letter name', scoreNameLike('Ali', 'full_name').level === 'reject', scoreNameLike('Ali', 'full_name').level);
  add('accept Christian', scoreNameLike('Christian', 'full_name').level === 'accept', scoreNameLike('Christian', 'full_name').level);
  add('accept Aïcha', scoreNameLike('Aïcha', 'full_name').level === 'accept', scoreNameLike('Aïcha', 'full_name').level);
  add('accept Jean Dupont', scoreNameLike('Jean Dupont', 'full_name').level === 'accept', scoreNameLike('Jean Dupont', 'full_name').level);
  add('accept Ngoma (African)', scoreNameLike('Ngoma', 'full_name').level !== 'reject', scoreNameLike('Ngoma', 'full_name').level);
  add('accept Kwame', scoreNameLike('Kwame', 'full_name').level === 'accept', scoreNameLike('Kwame', 'full_name').level);
  add("accept O'Brien", scoreNameLike("O'Brien", 'full_name').level === 'accept', scoreNameLike("O'Brien", 'full_name').level);
  add('accept Jean-Pierre', scoreNameLike('Jean-Pierre', 'full_name').level === 'accept', scoreNameLike('Jean-Pierre', 'full_name').level);
  add("accept D'Angelo", scoreNameLike("D'Angelo", 'full_name').level === 'accept', scoreNameLike("D'Angelo", 'full_name').level);
  add('accept Marie-Claire', scoreNameLike('Marie-Claire', 'full_name').level === 'accept', scoreNameLike('Marie-Claire', 'full_name').level);
  add('reject aaaaaaa', scoreNameLike('aaaaaaa', 'full_name').level === 'reject', scoreNameLike('aaaaaaa', 'full_name').level);
  add('reject 12345678', scoreNameLike('12345678', 'full_name').level === 'reject', scoreNameLike('12345678', 'full_name').level);
  add('reject test', scoreNameLike('Test User', 'full_name').level === 'reject', scoreNameLike('Test User', 'full_name').level);
  add('reject insult', scoreNameLike('connard', 'full_name').level === 'reject', scoreNameLike('connard', 'full_name').level);

  // Usernames
  add('reject fdfsdfsf', scoreNameLike('fdfsdfsf', 'username').level === 'reject', scoreNameLike('fdfsdfsf', 'username').level);
  add('reject abc', scoreNameLike('abc', 'username').level === 'reject', scoreNameLike('abc', 'username').level);
  add('reject qwerty', scoreNameLike('qwerty', 'username').level === 'reject', scoreNameLike('qwerty', 'username').level);
  add('accept mashiyane', scoreNameLike('mashiyane', 'username').level === 'accept', scoreNameLike('mashiyane', 'username').level);

  // Full evaluate + email (DNS)
  {
    const ok = await evaluateIdentity({
      fullName: 'Christian',
      username: 'christianok',
      email: 'christian.ok.test@gmail.com',
    });
    add('gmail MX accept/verify not reject', ok.level !== 'reject', ok.level);
  }
  {
    const bad = await evaluateIdentity({
      fullName: 'Christian',
      username: 'christianok2',
      email: 'user@gmail',
      checkEmailDns: false,
    });
    add('reject user@gmail syntax', bad.level === 'reject', bad.level);
  }
  {
    const disp = await evaluateIdentity({
      fullName: 'Christian',
      username: 'christianok3',
      email: 'someone@mailinator.com',
    });
    add('reject disposable mailinator', disp.level === 'reject', disp.level);
  }
  {
    const smash = await evaluateIdentity({
      fullName: 'Christian',
      username: 'christianok4',
      email: 'fdfsdfsf@gmail.com',
    });
    add('smash local → verify or reject (not silent accept)', smash.level !== 'accept', smash.level);
  }
  {
    const fake = await evaluateIdentity({
      fullName: 'Christian',
      username: 'christianok5',
      email: 'person@this-domain-should-not-exist-xyz123.invalid',
    });
    add('unresolvable domain reject/verify', fake.level !== 'accept', fake.level);
  }

  // API bypass (Postman-style) — must hit live backend
  {
    const smashReg = await api('POST', '/api/auth/register', null, {
      full_name: 'Christian',
      username: 'fdfsdfsf',
      email: `bypass.smash.${Date.now()}@gmail.com`,
      password: 'Password123!',
    });
    add(
      'API reject register username fdfsdfsf',
      smashReg.status === 400 &&
        (smashReg.json?.code === 'IDENTITY_REJECTED' || /pseudo|identit|autoris/i.test(String(smashReg.json?.message || ''))),
      `${smashReg.status} ${smashReg.json?.code || smashReg.json?.message}`
    );
  }
  {
    const badMail = await api('POST', '/api/auth/register', null, {
      full_name: 'Christian Ok',
      username: `christok${Date.now().toString(36).slice(-6)}`,
      email: 'user@gmail',
      password: 'Password123!',
    });
    add(
      'API reject register user@gmail',
      badMail.status === 400,
      `${badMail.status} ${badMail.json?.code || badMail.json?.message}`
    );
  }
  {
    const disp = await api('POST', '/api/auth/register', null, {
      full_name: 'Christian Ok',
      username: `christok${Date.now().toString(36).slice(-5)}x`,
      email: `temp.${Date.now()}@mailinator.com`,
      password: 'Password123!',
    });
    add(
      'API reject register mailinator',
      disp.status === 400 &&
        (disp.json?.code === 'IDENTITY_REJECTED' || /e-mail|email|temporaire|incorrect/i.test(String(disp.json?.message || ''))),
      `${disp.status} ${disp.json?.code || disp.json?.message}`
    );
  }
  {
    const secret = process.env.JWT_SECRET || process.env.SUPABASE_JWT_SECRET;
    if (!secret) {
      add('API email_verify token scoped off profile', false, 'JWT_SECRET missing');
    } else {
      const verifyOnly = jwt.sign(
        {
          sub: '00000000-0000-4000-8000-000000000099',
          email: 'pending-verify@example.com',
          purpose: 'email_verify',
        },
        secret,
        { expiresIn: '15m' }
      );
      const profileHit = await api('GET', '/api/users/profile', verifyOnly);
      add(
        'API email_verify token blocked on profile',
        profileHit.status === 403 &&
          (profileHit.json?.code === 'EMAIL_VERIFICATION_REQUIRED' ||
            profileHit.json?.requiresVerification === true),
        `${profileHit.status} ${profileHit.json?.code || profileHit.json?.message}`
      );
    }
  }

  const failed = checks.filter((c) => !c.ok);
  for (const c of checks) {
    console.log(`${c.ok ? '✅' : '❌'} ${c.name} — ${c.detail}`);
  }
  console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
