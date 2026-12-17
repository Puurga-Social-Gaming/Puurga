import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';

const ACTIVE_STATUSES = ['pending', 'paid_pending', 'payment_pending'] as const;

export function isActiveCertStatus(status: string): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(status);
}

export function migrationRequiredError(message: string, code = 'CERT_REQUESTS_MIGRATION_REQUIRED') {
  const err: any = new Error(message);
  err.code = code;
  err.status = 503;
  return err;
}

function isMissingTable(error: any): boolean {
  return /certification_requests|42P01|42703/i.test(error?.message || '');
}

export async function listUserCertificationRequests(userId: string, limit = 30) {
  try {
    return await sequelize.query(
      `SELECT * FROM certification_requests
       WHERE user_id = :userId
       ORDER BY created_at DESC
       LIMIT :limit`,
      { replacements: { userId, limit }, type: QueryTypes.SELECT }
    );
  } catch (error: any) {
    if (isMissingTable(error)) throw migrationRequiredError(
      'Certification requests table missing. Run migration 20261126210000_certification_tables'
    );
    throw error;
  }
}

export async function findActiveCertificationRequest(userId: string, slug: string) {
  try {
    const rows = await sequelize.query<{ id: string; status: string }>(
      `SELECT id, status FROM certification_requests
       WHERE user_id = :userId
         AND certification_slug = :slug
         AND status IN ('pending', 'paid_pending', 'payment_pending')
       LIMIT 1`,
      { replacements: { userId, slug }, type: QueryTypes.SELECT }
    );
    return rows[0] || null;
  } catch (error: any) {
    if (isMissingTable(error)) throw migrationRequiredError(
      'Certification requests table missing. Run migration 20261126210000_certification_tables'
    );
    throw error;
  }
}

export async function insertCertificationRequest(payload: Record<string, unknown>) {
  const replacements: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined) replacements[key] = value;
  }
  const cols = Object.keys(replacements);
  const values = cols.map((c) => `:${c}`).join(', ');

  try {
    const rows = await sequelize.query(
      `INSERT INTO certification_requests (${cols.join(', ')}, updated_at)
       VALUES (${values}, NOW())
       RETURNING *`,
      { replacements, type: QueryTypes.SELECT }
    );
    return rows[0] as any;
  } catch (error: any) {
    if (isMissingTable(error)) throw migrationRequiredError(
      'Certification requests table missing. Run migration 20261126210000_certification_tables'
    );
    throw error;
  }
}

export async function getCertificationRequestById(id: string, userId?: string) {
  try {
    const rows = await sequelize.query(
      `SELECT * FROM certification_requests
       WHERE id = :id ${userId ? 'AND user_id = :userId' : ''}
       LIMIT 1`,
      { replacements: { id, userId: userId || null }, type: QueryTypes.SELECT }
    );
    return (rows[0] as any) || null;
  } catch (error: any) {
    if (isMissingTable(error)) throw migrationRequiredError(
      'Certification requests table missing. Run migration 20261126210000_certification_tables'
    );
    throw error;
  }
}

export async function updateCertificationRequest(
  id: string,
  fields: Record<string, unknown>
) {
  const keys = Object.keys(fields);
  if (!keys.length) return getCertificationRequestById(id);

  const sets = keys.map((k) => `${k} = :${k}`).join(', ');
  try {
    const rows = await sequelize.query(
      `UPDATE certification_requests
       SET ${sets}, updated_at = NOW()
       WHERE id = :id
       RETURNING *`,
      { replacements: { ...fields, id }, type: QueryTypes.SELECT }
    );
    return (rows[0] as any) || null;
  } catch (error: any) {
    if (isMissingTable(error)) throw migrationRequiredError(
      'Certification requests table missing. Run migration 20261126210000_certification_tables'
    );
    throw error;
  }
}

export async function listCertificationRequestsForAdmin(status?: string) {
  try {
    const statusFilter =
      status && status !== 'all'
        ? `WHERE cr.status = :status`
        : `WHERE cr.status IN ('pending', 'paid_pending', 'payment_pending')`;

    const rows = await sequelize.query(
      `SELECT
         cr.*,
         json_build_object(
           'id', p.id,
           'username', p.username,
           'full_name', p.full_name,
           'avatar_url', p.avatar_url,
           'purga_points', p.purga_points,
           'posts_count', p.posts_count,
           'certification_slug', p.certification_slug,
           'logo_certified', p.logo_certified
         ) AS profiles
       FROM certification_requests cr
       LEFT JOIN profiles p ON p.id = cr.user_id
       ${statusFilter}
       ORDER BY cr.created_at DESC
       LIMIT 100`,
      {
        replacements: { status: status || null },
        type: QueryTypes.SELECT,
      }
    );
    return rows as any[];
  } catch (error: any) {
    if (isMissingTable(error)) throw migrationRequiredError(
      'Certification requests table missing. Run migration 20261126210000_certification_tables'
    );
    throw error;
  }
}

export async function listGrantedCertifiedUsers(limit = 100) {
  const rows = await sequelize.query(
    `SELECT id, username, full_name, avatar_url, certification_slug, logo_certified,
            purga_points, posts_count, role, created_at, updated_at
     FROM profiles
     WHERE logo_certified = TRUE
        OR (certification_slug IS NOT NULL
            AND certification_slug NOT IN ('', 'none'))
     ORDER BY updated_at DESC NULLS LAST, created_at DESC
     LIMIT :limit`,
    { replacements: { limit }, type: QueryTypes.SELECT }
  );
  return rows as any[];
}
