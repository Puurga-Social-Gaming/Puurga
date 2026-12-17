import { QueryInterface } from 'sequelize';

/** Certification requests + pricing for Super Admin (Postgres) */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    CREATE TABLE IF NOT EXISTS certification_pricing (
      slug TEXT PRIMARY KEY,
      price_points INTEGER NOT NULL DEFAULT 0,
      price_cdf INTEGER NOT NULL DEFAULT 0,
      price_usd NUMERIC(10, 2) NOT NULL DEFAULT 0,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by UUID REFERENCES profiles(id) ON DELETE SET NULL
    );

    INSERT INTO certification_pricing (slug, price_points, price_cdf, price_usd) VALUES
      ('blue', 500, 5000, 2.00),
      ('gold', 1500, 15000, 6.00),
      ('business', 2500, 25000, 10.00),
      ('elite', 4000, 40000, 15.00),
      ('official', 0, 0, 0.00)
    ON CONFLICT (slug) DO NOTHING;

    UPDATE certification_pricing
    SET price_points = 0, price_cdf = 0, price_usd = 0, updated_at = NOW()
    WHERE slug = 'official';

    CREATE TABLE IF NOT EXISTS certification_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      certification_slug TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'paid_pending', 'payment_pending', 'approved', 'rejected', 'cancelled')),
      paid BOOLEAN NOT NULL DEFAULT FALSE,
      amount_paid INTEGER NOT NULL DEFAULT 0,
      message TEXT,
      admin_note TEXT,
      reviewed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      payment_method TEXT DEFAULT 'points',
      payment_network TEXT,
      payment_phone TEXT,
      amount_cdf INTEGER NOT NULL DEFAULT 0,
      amount_usd NUMERIC(10, 2) NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'CDF',
      cardholder_name TEXT,
      card_last4 TEXT,
      card_brand TEXT,
      payment_reference TEXT,
      payment_status TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_cert_requests_user
      ON certification_requests(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cert_requests_status
      ON certification_requests(status, created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cert_requests_active_unique
      ON certification_requests(user_id, certification_slug)
      WHERE status IN ('pending', 'paid_pending', 'payment_pending');

    -- Align system_error_logs with app writer fields when baseline only has stack_trace/route
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS stack TEXT;
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS path TEXT;
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS method TEXT;
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS ip_address TEXT;
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS level TEXT DEFAULT 'ERROR';
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS message TEXT;
    ALTER TABLE system_error_logs ADD COLUMN IF NOT EXISTS user_id UUID;
  `);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    DROP TABLE IF EXISTS certification_requests CASCADE;
    DROP TABLE IF EXISTS certification_pricing CASCADE;
  `);
}
