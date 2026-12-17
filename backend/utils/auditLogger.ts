import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { isSupabaseAvailable, supabase } from '../config/supabase';

export interface AuditLogOptions {
  superadminId: string;
  action: string;
  targetId?: string;
  targetType?: string;
  details?: any;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Logs a Super Admin action to the superadmin_audit_logs table (Postgres primary).
 */
export const logSuperAdminAction = async (options: AuditLogOptions) => {
  try {
    const {
      superadminId,
      action,
      targetId,
      targetType,
      details = {},
      ipAddress,
      userAgent,
    } = options;

    try {
      await sequelize.query(
        `INSERT INTO superadmin_audit_logs
           (id, superadmin_id, action, target_id, target_type, details, ip_address, user_agent, created_at)
         VALUES
           (gen_random_uuid(), :superadminId, :action, :targetId, :targetType,
            CAST(:details AS JSONB), :ipAddress, :userAgent, NOW())`,
        {
          replacements: {
            superadminId,
            action,
            targetId: targetId || null,
            targetType: targetType || null,
            details: JSON.stringify(details || {}),
            ipAddress: ipAddress || null,
            userAgent: userAgent || null,
          },
          type: QueryTypes.INSERT,
        }
      );
      return;
    } catch (pgErr: any) {
      if (!/42P01|superadmin_audit_logs/i.test(pgErr?.message || '')) {
        console.warn('⚠️ Audit logging (Postgres) failed:', pgErr?.message);
      }
    }

    // Optional Supabase fallback
    if (!isSupabaseAvailable || !supabase) return;
    const { error } = await supabase.from('superadmin_audit_logs').insert({
      superadmin_id: superadminId,
      action,
      target_id: targetId,
      target_type: targetType,
      details,
      ip_address: ipAddress,
      user_agent: userAgent,
    });
    if (error) {
      console.warn('⚠️ Audit logging failed:', error.message);
    }
  } catch (error: any) {
    console.warn('⚠️ Audit logging failed:', error.message);
  }
};
