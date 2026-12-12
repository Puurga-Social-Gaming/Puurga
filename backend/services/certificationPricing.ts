import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import {
  CERTIFICATION_TYPES,
  isPurchasableCertification,
  type CertificationType,
} from '../constants/certifications';
import { DEFAULT_CERT_MONEY_PRICES } from '../constants/paymentMethods';

export type PricingRow = {
  slug: string;
  price_points: number;
  price_cdf: number;
  price_usd: number;
  enabled: boolean;
};

function normalizePricingRow(row: PricingRow): PricingRow {
  if (row.slug === 'official' || !isPurchasableCertification(row.slug)) {
    return { ...row, price_points: 0, price_cdf: 0, price_usd: 0 };
  }
  return row;
}

function defaultRows(): PricingRow[] {
  return CERTIFICATION_TYPES.map((c: CertificationType) => {
    const d = DEFAULT_CERT_MONEY_PRICES[c.slug] || {
      price_points: c.price,
      price_cdf: c.price * 10,
      price_usd: Number((c.price / 250).toFixed(2)),
    };
    return normalizePricingRow({
      slug: c.slug,
      price_points: d.price_points,
      price_cdf: d.price_cdf,
      price_usd: d.price_usd,
      enabled: true,
    });
  });
}

export async function loadCertificationPricing(): Promise<PricingRow[]> {
  const defaults = defaultRows();
  try {
    const rows = await sequelize.query<{
      slug: string;
      price_points: number;
      price_cdf: number;
      price_usd: number;
      enabled: boolean;
    }>(
      `SELECT slug, price_points, price_cdf, price_usd, enabled
       FROM certification_pricing`,
      { type: QueryTypes.SELECT }
    );
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    return defaults.map((d) => {
      const row = bySlug.get(d.slug);
      if (!row) return d;
      return normalizePricingRow({
        slug: d.slug,
        price_points: Number(row.price_points ?? d.price_points),
        price_cdf: Number(row.price_cdf ?? d.price_cdf),
        price_usd: Number(row.price_usd ?? d.price_usd),
        enabled: row.enabled !== false,
      });
    });
  } catch (error: any) {
    if (/certification_pricing|42P01|42703/i.test(error?.message || '')) {
      return defaults;
    }
    throw error;
  }
}

export async function upsertCertificationPricing(
  rows: Array<{
    slug: string;
    price_points: number;
    price_cdf: number;
    price_usd: number;
    enabled?: boolean;
  }>,
  adminId: string
) {
  const saved: PricingRow[] = [];
  for (const r of rows) {
    const free = r.slug === 'official' || !isPurchasableCertification(r.slug);
    const payload = {
      slug: r.slug,
      price_points: free ? 0 : Math.max(0, Math.round(Number(r.price_points) || 0)),
      price_cdf: free ? 0 : Math.max(0, Math.round(Number(r.price_cdf) || 0)),
      price_usd: free ? 0 : Math.max(0, Number(Number(r.price_usd || 0).toFixed(2))),
      enabled: r.enabled !== false,
      adminId,
    };

    try {
      const result = await sequelize.query<PricingRow>(
        `INSERT INTO certification_pricing
           (slug, price_points, price_cdf, price_usd, enabled, updated_at, updated_by)
         VALUES
           (:slug, :price_points, :price_cdf, :price_usd, :enabled, NOW(), :adminId)
         ON CONFLICT (slug) DO UPDATE SET
           price_points = EXCLUDED.price_points,
           price_cdf = EXCLUDED.price_cdf,
           price_usd = EXCLUDED.price_usd,
           enabled = EXCLUDED.enabled,
           updated_at = NOW(),
           updated_by = EXCLUDED.updated_by
         RETURNING slug, price_points, price_cdf, price_usd, enabled`,
        { replacements: payload, type: QueryTypes.SELECT }
      );
      if (result[0]) saved.push(normalizePricingRow(result[0]));
    } catch (error: any) {
      if (/certification_pricing|42P01/i.test(error?.message || '')) {
        const err: any = new Error(
          'Pricing table missing. Run migration 20261126210000_certification_tables'
        );
        err.code = 'CERT_PRICING_MIGRATION_REQUIRED';
        throw err;
      }
      throw error;
    }
  }
  return saved;
}
