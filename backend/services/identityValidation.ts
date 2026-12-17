import dns from 'dns/promises';
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import {
  DISPOSABLE_EMAIL_DOMAINS,
  EMAIL_DOMAIN_TYPOS,
} from '../constants/disposableEmailDomains';
import {
  containsBlockedNameWord,
  isValidEmail,
  isValidUsername,
  letterCount,
  looksLikeSqlInjection,
} from '../utils/inputSanitize';

export type IdentityLevel = 'accept' | 'verify' | 'reject';

export type IdentitySignal = {
  code: string;
  weight: number;
  detail?: string;
};

export type FieldScore = {
  field: 'full_name' | 'username' | 'email';
  score: number;
  signals: IdentitySignal[];
  level: IdentityLevel;
  message?: string;
};

export type IdentityDecision = {
  level: IdentityLevel;
  accepted: boolean;
  requiresVerification: boolean;
  message: string;
  fields: FieldScore[];
  emailSuggestion?: string;
  domainHasMx?: boolean;
};

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function compactAlnum(value: string): string {
  return normalize(value).replace(/[^a-z0-9]/g, '');
}

function levelFromScore(score: number): IdentityLevel {
  if (score >= 70) return 'reject';
  if (score >= 35) return 'verify';
  return 'accept';
}

function worstLevel(a: IdentityLevel, b: IdentityLevel): IdentityLevel {
  const rank = { accept: 0, verify: 1, reject: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/**
 * Multi-signal name/username risk score.
 * Single consonant/vowel runs alone do NOT reject — African/EU names stay valid.
 */
export function scoreNameLike(
  raw: string,
  field: 'full_name' | 'username'
): FieldScore {
  const value = raw.trim();
  const signals: IdentitySignal[] = [];
  let score = 0;
  const letters = (value.match(/[a-zA-ZÀ-ÿ]/g) || []).length;
  const compact = compactAlnum(value);

  if (letters < 4) {
    signals.push({ code: 'too_short', weight: 100, detail: '<4 letters' });
    score += 100;
  }

  if (field === 'full_name') {
    if (!/^[a-zA-ZÀ-ÿ][a-zA-ZÀ-ÿ0-9 .'\-]*$/.test(value)) {
      signals.push({ code: 'invalid_charset', weight: 80 });
      score += 80;
    }
  } else if (!isValidUsername(value.toLowerCase())) {
    signals.push({ code: 'invalid_username_charset', weight: 80 });
    score += 80;
  }

  const blocked = containsBlockedNameWord(value);
  if (blocked) {
    signals.push({ code: 'blocked_word', weight: 100, detail: blocked });
    score += 100;
  }

  if (looksLikeSqlInjection(value)) {
    signals.push({ code: 'sql_payload', weight: 100 });
    score += 100;
  }

  // Digits-only
  if (compact.length >= 4 && /^[0-9]+$/.test(compact)) {
    signals.push({ code: 'digits_only', weight: 90 });
    score += 90;
  }

  // Excessive repetition aaaaa / 1111
  if (/(.)\1{3,}/i.test(compact)) {
    signals.push({ code: 'char_repeat', weight: 55 });
    score += 55;
  }

  // Alternating spam fdfdfd
  if (compact.length >= 6 && /^([a-z0-9]{2})\1+$/i.test(compact)) {
    signals.push({ code: 'alternating_spam', weight: 70 });
    score += 70;
  }

  // Keyboard rows
  const rows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890'];
  for (const row of rows) {
    for (let i = 0; i <= row.length - 4; i++) {
      const slice = row.slice(i, i + 4);
      const rev = [...slice].reverse().join('');
      if (compact.includes(slice) || compact.includes(rev)) {
        signals.push({ code: 'keyboard_sequence', weight: 65, detail: slice });
        score += 65;
        break;
      }
    }
  }

  // Vowel ratio — soft for African/EU names; zero-vowel smash (fdfsdfsf) is hard
  if (compact.length >= 6) {
    const vowels = (compact.match(/[aeiouy]/g) || []).length;
    const ratio = vowels / compact.length;
    if (vowels === 0) {
      signals.push({ code: 'zero_vowels_smash', weight: 75, detail: String(ratio) });
      score += 75;
    } else if (ratio < 0.12) {
      signals.push({ code: 'very_low_vowels', weight: 40, detail: String(ratio) });
      score += 40;
    } else if (ratio < 0.2) {
      signals.push({ code: 'low_vowels', weight: 18, detail: String(ratio) });
      score += 18;
    }
  }

  // Long runs: soft unless combined with other signals
  if (/[aeiouy]{4,}/i.test(compact)) {
    signals.push({ code: 'vowel_run', weight: 15 });
    score += 15;
  }
  if (/[bcdfghjklmnpqrstvwxz]{5,}/i.test(compact)) {
    signals.push({ code: 'consonant_run', weight: 18 });
    score += 18;
  }

  // Entropy-ish: high unique-char diversity in short smash strings
  if (compact.length >= 7) {
    const unique = new Set(compact).size;
    if (unique / compact.length > 0.85 && !/[aeiouy]/.test(compact.slice(0, 3))) {
      signals.push({ code: 'high_entropy_smash', weight: 25 });
      score += 25;
    }
  }

  score = Math.min(100, score);
  const level = levelFromScore(score);

  const messages: Record<IdentityLevel, string> = {
    accept: '',
    verify:
      field === 'username'
        ? 'Ce pseudonyme présente des caractéristiques inhabituelles. Veuillez en choisir un autre ou confirmer votre identité.'
        : 'Le nom renseigné semble inhabituel. Veuillez utiliser votre véritable nom ou un pseudonyme identifiable.',
    reject:
      letters < 4
        ? 'Les noms de moins de quatre lettres ne sont pas acceptés.'
        : field === 'username'
          ? 'Ce pseudonyme n’est pas autorisé. Choisissez un identifiant clair (pas de caractères aléatoires).'
          : 'Le nom renseigné semble invalide. Veuillez utiliser votre véritable nom ou un pseudonyme identifiable.',
  };

  return {
    field,
    score,
    signals,
    level,
    message: messages[level] || undefined,
  };
}

export async function scoreEmail(raw: string): Promise<FieldScore & { suggestion?: string; hasMx?: boolean }> {
  const email = raw.trim().toLowerCase();
  const signals: IdentitySignal[] = [];
  let score = 0;
  let suggestion: string | undefined;
  let hasMx: boolean | undefined;

  if (!isValidEmail(email)) {
    signals.push({ code: 'invalid_syntax', weight: 100 });
    return {
      field: 'email',
      score: 100,
      signals,
      level: 'reject',
      message: 'Cette adresse e-mail semble incorrecte. Veuillez vérifier votre saisie.',
    };
  }

  const [local, domain] = email.split('@');
  if (!domain || !domain.includes('.')) {
    signals.push({ code: 'bad_domain', weight: 100 });
    score += 100;
  }

  if (EMAIL_DOMAIN_TYPOS[domain]) {
    suggestion = `${local}@${EMAIL_DOMAIN_TYPOS[domain]}`;
    signals.push({ code: 'domain_typo', weight: 40, detail: suggestion });
    score += 40;
  }

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    signals.push({ code: 'disposable_domain', weight: 100, detail: domain });
    score += 100;
  }

  // Local-part junk
  if (/^(test|teste|asdf|qwerty|admin|user|fake|xxx)[0-9]*$/i.test(local)) {
    signals.push({ code: 'junk_local', weight: 55 });
    score += 55;
  }
  if (/(.)\1{4,}/.test(local) || /^[0-9]+$/.test(local)) {
    signals.push({ code: 'junk_local_pattern', weight: 35 });
    score += 35;
  }
  // Very smashy local (fdfsdfsf@…) → verify, not auto-accept
  const localCompact = compactAlnum(local);
  if (localCompact.length >= 6) {
    const vowels = (localCompact.match(/[aeiouy]/g) || []).length;
    if (vowels / localCompact.length < 0.15) {
      signals.push({ code: 'smash_local', weight: 40 });
      score += 40;
    }
  }

  // MX / DNS check
  try {
    const mx = await dns.resolveMx(domain);
    hasMx = Array.isArray(mx) && mx.length > 0;
    if (!hasMx) {
      signals.push({ code: 'no_mx', weight: 70 });
      score += 70;
    }
  } catch {
    // Fallback: A/AAAA record sometimes used without MX
    try {
      await dns.resolve4(domain);
      hasMx = false;
      signals.push({ code: 'no_mx_has_a', weight: 45 });
      score += 45;
    } catch {
      hasMx = false;
      signals.push({ code: 'domain_not_resolvable', weight: 90 });
      score += 90;
    }
  }

  score = Math.min(100, score);
  const level = levelFromScore(score);
  const message =
    level === 'reject'
      ? 'Cette adresse e-mail semble incorrecte ou non autorisée. Veuillez vérifier votre saisie.'
      : level === 'verify'
        ? 'Cette adresse e-mail nécessite une confirmation avant l’activation du compte.'
        : undefined;

  return { field: 'email', score, signals, level, message, suggestion, hasMx };
}

export async function evaluateIdentity(input: {
  fullName?: string | null;
  username?: string | null;
  email?: string | null;
  checkEmailDns?: boolean;
}): Promise<IdentityDecision> {
  const fields: FieldScore[] = [];
  let level: IdentityLevel = 'accept';
  let emailSuggestion: string | undefined;
  let domainHasMx: boolean | undefined;

  if (input.fullName != null && String(input.fullName).trim() !== '') {
    const s = scoreNameLike(String(input.fullName), 'full_name');
    fields.push(s);
    level = worstLevel(level, s.level);
  }
  if (input.username != null && String(input.username).trim() !== '') {
    const s = scoreNameLike(String(input.username), 'username');
    fields.push(s);
    level = worstLevel(level, s.level);
  }
  if (input.email != null && String(input.email).trim() !== '') {
    if (input.checkEmailDns === false) {
      const email = String(input.email).trim().toLowerCase();
      const s: FieldScore = !isValidEmail(email)
        ? {
            field: 'email',
            score: 100,
            signals: [{ code: 'invalid_syntax', weight: 100 }],
            level: 'reject',
            message: 'Cette adresse e-mail semble incorrecte. Veuillez vérifier votre saisie.',
          }
        : DISPOSABLE_EMAIL_DOMAINS.has(email.split('@')[1] || '')
          ? {
              field: 'email',
              score: 100,
              signals: [{ code: 'disposable_domain', weight: 100 }],
              level: 'reject',
              message: 'Les adresses e-mail temporaires ne sont pas acceptées.',
            }
          : { field: 'email', score: 0, signals: [], level: 'accept' };
      fields.push(s);
      level = worstLevel(level, s.level);
    } else {
      const s = await scoreEmail(String(input.email));
      fields.push(s);
      level = worstLevel(level, s.level);
      emailSuggestion = s.suggestion;
      domainHasMx = s.hasMx;
    }
  }

  const primaryMessage =
    fields.find((f) => f.level === level && f.message)?.message ||
    (level === 'reject'
      ? 'Les informations d’identité fournies ne sont pas acceptables.'
      : level === 'verify'
        ? 'Cette adresse e-mail nécessite une confirmation avant l’activation du compte.'
        : 'OK');

  return {
    level,
    accepted: level !== 'reject',
    requiresVerification: level === 'verify',
    message: primaryMessage,
    fields,
    emailSuggestion,
    domainHasMx,
  };
}

export async function logIdentityDecision(opts: {
  action: string;
  userId?: string | null;
  ip?: string | null;
  decision: IdentityDecision;
  payload?: Record<string, unknown>;
}) {
  try {
    await sequelize.query(
      `INSERT INTO system_error_logs (id, level, message, stack_trace, route, user_id, created_at)
       VALUES (gen_random_uuid(), :level, :message, :stack, :route, :userId, NOW())`,
      {
        replacements: {
          level: opts.decision.level === 'accept' ? 'INFO' : 'WARNING',
          message: `identity:${opts.action}:${opts.decision.level} — ${opts.decision.message}`,
          stack: JSON.stringify({
            fields: opts.decision.fields.map((f) => ({
              field: f.field,
              score: f.score,
              level: f.level,
              signals: f.signals.map((s) => s.code),
            })),
            payload: opts.payload || {},
            ip: opts.ip || null,
          }).slice(0, 4000),
          route: `identity/${opts.action}`,
          userId: opts.userId || null,
        },
        type: QueryTypes.INSERT,
      }
    );
  } catch (e: any) {
    console.warn('identity log failed:', e?.message);
  }
}

/** Re-export helpers used by older call sites */
export { isValidEmail, isValidUsername, letterCount };
