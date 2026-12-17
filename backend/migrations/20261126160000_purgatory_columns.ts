import type { QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    ALTER TABLE user_survival_state
      ADD COLUMN IF NOT EXISTS purgatory_status BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS purgatory_entered_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS redemption_progress INTEGER DEFAULT 0,
      ADD COLUMN IF NOT EXISTS redemption_requested BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS redemption_request_at TIMESTAMPTZ;

    CREATE TABLE IF NOT EXISTS redemption_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      progress_at_request INTEGER DEFAULT 0,
      supporter_id UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_redemption_requests_status
      ON redemption_requests(status);

    INSERT INTO user_survival_state (user_id)
    SELECT id FROM users u
    WHERE NOT EXISTS (
      SELECT 1 FROM user_survival_state s WHERE s.user_id = u.id
    )
    ON CONFLICT (user_id) DO NOTHING;
  `);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    ALTER TABLE user_survival_state
      DROP COLUMN IF EXISTS purgatory_status,
      DROP COLUMN IF EXISTS purgatory_entered_at,
      DROP COLUMN IF EXISTS redemption_progress,
      DROP COLUMN IF EXISTS redemption_requested,
      DROP COLUMN IF EXISTS redemption_request_at;
  `);
}
