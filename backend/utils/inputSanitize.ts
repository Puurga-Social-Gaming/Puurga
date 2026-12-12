/**
 * Input sanitization for user-controlled profile / text fields.
 * Complements parameterized queries — never a substitute for them.
 */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Strip control characters and trim. */
export function cleanText(raw: unknown, maxLen: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(CONTROL_CHARS, '').trim();
  if (!cleaned) return '';
  return cleaned.slice(0, maxLen);
}

/** Username: 4–30 chars, letters/numbers/._ — no 3-letter handles */
export function isValidUsername(username: string): boolean {
  return /^[a-zA-Z0-9._]{4,30}$/.test(username);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

/**
 * Defense-in-depth only. Primary SQL safety = parameterized queries / Sequelize.
 */
export function looksLikeSqlInjection(value: string): boolean {
  const v = value.toLowerCase();
  if (/;|\b(union|select|insert|update|delete|drop|alter|exec|execute|truncate)\b/.test(v)) {
    if (/--|\/\*|\*\/|;|\bor\b\s+['"]?\d|'\s*or\s*'|sleep\s*\(|benchmark\s*\(/.test(v)) {
      return true;
    }
    if (/\bunion\b.+\bselect\b|\bdrop\b\s+table|\binsert\b\s+into|\bdelete\b\s+from/.test(v)) {
      return true;
    }
  }
  if (/--|\/\*|\*\//.test(value)) return true;
  return false;
}

/** Placeholder / junk / insult / test handles — FR + EN (word-boundary match). */
const BLOCKED_NAME_WORDS = [
  'test',
  'teste',
  'tester',
  'testing',
  'demo',
  'sample',
  'asdf',
  'qwerty',
  'admin',
  'administrator',
  'root',
  'null',
  'undefined',
  'anonymous',
  'inconnu',
  'unknown',
  'user',
  'username',
  'fuck',
  'fucking',
  'shit',
  'bitch',
  'asshole',
  'bastard',
  'slut',
  'whore',
  'nigger',
  'nigga',
  'pute',
  'putain',
  'salope',
  'encule',
  'enculé',
  'connard',
  'connasse',
  'merde',
  'pd',
  'fdp',
  'ntm',
  'tg',
  'idiot',
  'imbecile',
  'imbécile',
  'stupid',
  'dumbass',
];

function normalizeNameToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function letterCount(value: string): number {
  return (value.match(/[a-zA-ZÀ-ÿ]/g) || []).length;
}

/** Keyboard-smash / random handle heuristic (e.g. fdfsdfsf). */
export function looksLikeGibberish(value: string): boolean {
  const compact = value.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  if (compact.length < 4) return false;

  // Too many identical chars: aaaa, xxx11
  if (/(.)\1{3,}/.test(compact)) return true;

  // Alternating 2-char spam: fdfdfd, ababab
  if (compact.length >= 6 && /^([a-z0-9]{2})\1+$/.test(compact)) return true;

  const vowels = (compact.match(/[aeiouy]/g) || []).length;
  const vowelRatio = vowels / compact.length;
  // Mostly consonants with almost no vowels → smash typing
  if (compact.length >= 6 && vowelRatio < 0.18) return true;

  // Long consonant clusters
  if (/[bcdfghjklmnpqrstvwxz]{5,}/i.test(compact)) return true;

  // Sequential keyboard rows
  const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];
  for (const row of rows) {
    for (let i = 0; i <= row.length - 4; i++) {
      const slice = row.slice(i, i + 4);
      if (compact.includes(slice) || compact.includes([...slice].reverse().join(''))) {
        return true;
      }
    }
  }

  return false;
}

export function containsBlockedNameWord(value: string): string | null {
  const tokens = normalizeNameToken(value).split(/\s+/).filter(Boolean);
  for (const token of tokens) {
    if (BLOCKED_NAME_WORDS.includes(token)) return token;
  }
  // Also match glued forms: test123, user_01
  const glued = normalizeNameToken(value).replace(/\s+/g, '');
  for (const word of BLOCKED_NAME_WORDS) {
    if (word.length >= 3 && (glued === word || glued.startsWith(word) || glued.endsWith(word))) {
      // Avoid false positives on short FR particles already covered by tokens
      if (word.length <= 2) continue;
      if (glued === word || new RegExp(`(^|[^a-z])${word}([^a-z]|$)`).test(glued)) {
        return word;
      }
    }
  }
  return null;
}

export type NameValidationResult = { ok: true } | { ok: false; error: string };

/** Display name: real-looking, ≥4 letters, no insults/test/gibberish. */
export function validateDisplayName(raw: string): NameValidationResult {
  const name = raw.trim();
  if (letterCount(name) < 4) {
    return { ok: false, error: 'Full name must contain at least 4 letters' };
  }
  if (name.length > 100) {
    return { ok: false, error: 'Full name is too long' };
  }
  if (!/^[a-zA-ZÀ-ÿ][a-zA-ZÀ-ÿ0-9 .'\-]*$/.test(name)) {
    return {
      ok: false,
      error: 'Full name may only use letters, spaces, hyphens, or apostrophes',
    };
  }
  const blocked = containsBlockedNameWord(name);
  if (blocked) {
    return { ok: false, error: `This name is not allowed (${blocked})` };
  }
  if (looksLikeGibberish(name)) {
    return { ok: false, error: 'Please use a real name — random characters are not allowed' };
  }
  return { ok: true };
}

/** Username: ≥4 chars, charset, no insults/test/gibberish. */
export function validateUsername(raw: string): NameValidationResult {
  const username = raw.trim().toLowerCase();
  if (username.length < 4) {
    return { ok: false, error: 'Username must be at least 4 characters' };
  }
  if (!isValidUsername(username)) {
    return {
      ok: false,
      error: 'Username must be 4–30 characters (letters, numbers, . or _)',
    };
  }
  const blocked = containsBlockedNameWord(username);
  if (blocked) {
    return { ok: false, error: `This username is not allowed (${blocked})` };
  }
  if (looksLikeGibberish(username)) {
    return {
      ok: false,
      error: 'Username looks random — choose a clear handle (no keyboard smash)',
    };
  }
  return { ok: true };
}
