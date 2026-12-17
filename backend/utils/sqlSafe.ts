/**
 * SQL identifier safety — never interpolate user input into SQL identifiers.
 * Tables/columns must come from an allowlist.
 */

const IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

export function assertSafeSqlIdentifier(
  value: string,
  allowlist: readonly string[],
  label = 'identifier'
): string {
  const v = String(value || '').trim();
  if (!IDENT_RE.test(v) || !allowlist.includes(v)) {
    const err: any = new Error(`Unsafe SQL ${label}: ${v}`);
    err.status = 400;
    err.code = 'UNSAFE_SQL_IDENTIFIER';
    throw err;
  }
  return v;
}

/** Allowlisted analytics / count tables used by Super Admin. */
export const SAFE_COUNT_TABLES = [
  'profiles',
  'posts',
  'comments',
  'reactions',
  'post_purges',
  'messages',
  'conversations',
  'groups',
  'group_messages',
  'game_sessions',
  'game_challenges',
  'matches',
  'matchmaking_queue',
  'credit_transactions',
  'users',
  'notifications',
  'statuses',
  'reports',
  'superadmin_audit_logs',
  'system_error_logs',
] as const;

/** Content tables used by translate / reports (never from raw client strings). */
export const SAFE_CONTENT_TABLES = [
  'posts',
  'comments',
  'messages',
  'group_messages',
  'notifications',
  'statuses',
  'users',
  'profiles',
] as const;

export const SAFE_GROUP_UPDATE_COLUMNS = [
  'name',
  'description',
  'is_private',
  'updated_at',
  'profile_image',
  'avatar_url',
] as const;

/**
 * Build `col = :col` SET fragments from an allowlisted key list.
 * Values must still be passed via replacements / bind params.
 */
export function buildSafeSetClause(
  keys: string[],
  allowlist: readonly string[]
): string {
  const safeKeys = keys.map((k) => assertSafeSqlIdentifier(k, allowlist, 'column'));
  if (!safeKeys.length) {
    const err: any = new Error('No safe columns to update');
    err.status = 400;
    throw err;
  }
  return safeKeys.map((k) => `"${k}" = :${k}`).join(', ');
}
