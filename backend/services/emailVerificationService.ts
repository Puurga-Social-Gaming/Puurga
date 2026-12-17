import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';

function hashCode(code: string): Promise<string> {
  return bcrypt.hash(code, 10);
}

export async function createEmailVerification(userId: string, email: string) {
  const code = String(crypto.randomInt(100000, 999999));
  const code_hash = await hashCode(code);
  const expires_at = new Date(Date.now() + 15 * 60 * 1000);

  await sequelize.query(
    `DELETE FROM email_verifications WHERE user_id = :userId AND verified_at IS NULL`,
    { replacements: { userId }, type: QueryTypes.DELETE }
  );

  await sequelize.query(
    `INSERT INTO email_verifications (user_id, email, code_hash, expires_at)
     VALUES (:userId, :email, :code_hash, :expires_at)`,
    {
      replacements: {
        userId,
        email: email.toLowerCase(),
        code_hash,
        expires_at: expires_at.toISOString(),
      },
      type: QueryTypes.INSERT,
    }
  );

  // No SMTP configured yet — always log for ops; expose in API only when IDENTITY_DEBUG=1
  console.info(`[identity] email OTP for ${email} (user ${userId}): ${code}`);

  return {
    code: process.env.IDENTITY_DEBUG === '1' ? code : undefined,
    expiresAt: expires_at.toISOString(),
  };
}

export async function verifyEmailCode(userId: string, code: string) {
  const rows = await sequelize.query<{
    id: string;
    code_hash: string;
    attempts: number;
    expires_at: string;
    email: string;
  }>(
    `SELECT id, code_hash, attempts, expires_at, email
     FROM email_verifications
     WHERE user_id = :userId AND verified_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    { replacements: { userId }, type: QueryTypes.SELECT }
  );

  const row = rows[0];
  if (!row) {
    return { ok: false as const, error: 'Aucun code de vérification en attente' };
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false as const, error: 'Code expiré — demandez un nouveau code' };
  }
  if (Number(row.attempts) >= 5) {
    return { ok: false as const, error: 'Trop de tentatives — demandez un nouveau code' };
  }

  const match = await bcrypt.compare(String(code || '').trim(), row.code_hash);
  await sequelize.query(
    `UPDATE email_verifications SET attempts = attempts + 1 WHERE id = :id`,
    { replacements: { id: row.id }, type: QueryTypes.UPDATE }
  );

  if (!match) {
    return { ok: false as const, error: 'Code incorrect' };
  }

  await sequelize.query(
    `UPDATE email_verifications SET verified_at = NOW() WHERE id = :id`,
    { replacements: { id: row.id }, type: QueryTypes.UPDATE }
  );
  await sequelize.query(
    `UPDATE profiles
     SET email_verified = TRUE, identity_status = 'accept', email = :email, updated_at = NOW()
     WHERE id = :userId`,
    { replacements: { userId, email: row.email }, type: QueryTypes.UPDATE }
  );

  return { ok: true as const, email: row.email };
}
