import { QueryInterface } from 'sequelize';

/** Email verification + identity status for Smart Identity Validation */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    ALTER TABLE profiles
      ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS identity_status TEXT NOT NULL DEFAULT 'accept'
        CHECK (identity_status IN ('accept', 'verify', 'reject', 'pending'));

    -- Existing accounts stay fully usable
    UPDATE profiles SET email_verified = TRUE, identity_status = 'accept'
    WHERE email_verified IS DISTINCT FROM TRUE OR identity_status IS NULL;

    CREATE TABLE IF NOT EXISTS email_verifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      verified_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_email_verifications_user
      ON email_verifications(user_id, created_at DESC);
  `);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    DROP TABLE IF EXISTS email_verifications CASCADE;
    ALTER TABLE profiles DROP COLUMN IF EXISTS email_verified;
    ALTER TABLE profiles DROP COLUMN IF EXISTS identity_status;
  `);
}
