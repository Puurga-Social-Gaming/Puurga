import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { isSupabaseAvailable, supabase } from '../config/supabase';

interface ErrorLogOptions {
  message: string;
  level?: 'ERROR' | 'WARNING' | 'CRITICAL' | 'INFO';
  stack?: string;
  path?: string;
  method?: string;
  userId?: string;
  ipAddress?: string;
  metadata?: any;
}

/**
 * Logs a system error for Super Admin (Postgres primary).
 */
export const logSystemError = async (options: ErrorLogOptions) => {
  try {
    const {
      message,
      level = 'ERROR',
      stack,
      path,
      method,
      userId,
      ipAddress,
      metadata = {},
    } = options;

    try {
      await sequelize.query(
        `INSERT INTO system_error_logs
           (id, level, message, stack_trace, route, user_id, created_at)
         VALUES
           (gen_random_uuid(), :level, :message, :stack, :path, :userId, NOW())`,
        {
          replacements: {
            level,
            message: message || 'Unknown error',
            stack: stack || null,
            path: path || method || null,
            userId: userId || null,
          },
          type: QueryTypes.INSERT,
        }
      );
      return;
    } catch (pgErr: any) {
      // Try extended schema columns if present
      try {
        await sequelize.query(
          `INSERT INTO system_error_logs
             (id, level, message, stack, path, method, user_id, ip_address, metadata, created_at)
           VALUES
             (gen_random_uuid(), :level, :message, :stack, :path, :method, :userId, :ipAddress,
              CAST(:metadata AS JSONB), NOW())`,
          {
            replacements: {
              level,
              message: message || 'Unknown error',
              stack: stack || null,
              path: path || null,
              method: method || null,
              userId: userId || null,
              ipAddress: ipAddress || null,
              metadata: JSON.stringify(metadata || {}),
            },
            type: QueryTypes.INSERT,
          }
        );
        return;
      } catch {
        console.warn('⚠️ Error logging (Postgres) failed:', pgErr?.message);
      }
    }

    if (!isSupabaseAvailable || !supabase) {
      console.error('Original Error:', message, stack);
      return;
    }

    const { error } = await supabase.from('system_error_logs').insert({
      message,
      level,
      stack,
      path,
      method,
      user_id: userId,
      ip_address: ipAddress,
      metadata,
    });
    if (error) {
      console.error('CRITICAL: Failed to log system error to database:', error);
      console.error('Original Error:', message, stack);
    }
  } catch (err) {
    console.error('CRITICAL: Error log helper failed:', err);
  }
};
