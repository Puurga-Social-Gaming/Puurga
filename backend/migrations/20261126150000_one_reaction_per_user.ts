import type { QueryInterface } from 'sequelize';

/**
 * Enforce a single reaction per user per post (switching love→fire replaces, never stacks).
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    DELETE FROM reactions a
    USING reactions b
    WHERE a.post_id = b.post_id
      AND a.user_id = b.user_id
      AND a.ctid < b.ctid;

    ALTER TABLE reactions DROP CONSTRAINT IF EXISTS reactions_post_id_user_id_type_key;
    ALTER TABLE reactions DROP CONSTRAINT IF EXISTS reactions_post_id_user_id_key;
    ALTER TABLE reactions ADD CONSTRAINT reactions_post_id_user_id_key UNIQUE (post_id, user_id);
  `);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    ALTER TABLE reactions DROP CONSTRAINT IF EXISTS reactions_post_id_user_id_key;
    ALTER TABLE reactions ADD CONSTRAINT reactions_post_id_user_id_type_key UNIQUE (post_id, user_id, type);
  `);
}
