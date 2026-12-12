/**
 * Block + hard-delete a spam/junk account by username or email.
 * Usage: node scripts/purgeBadAccount.js --username fdfsdfsf
 *        node scripts/purgeBadAccount.js --email chrissiku5@gmail.com
 */
require('dotenv').config();
const { Client } = require('pg');

async function main() {
  const args = process.argv.slice(2);
  const get = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const username = get('--username');
  const email = get('--email');
  if (!username && !email) {
    console.error('Pass --username or --email');
    process.exit(1);
  }

  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: String(process.env.DB_PASSWORD || ''),
  });
  await c.connect();

  const { rows } = await c.query(
    `SELECT id, username, full_name, email, role, is_blocked
     FROM profiles
     WHERE ($1::text IS NOT NULL AND username ILIKE $1)
        OR ($2::text IS NOT NULL AND email ILIKE $2)`,
    [username, email]
  );
  if (!rows.length) {
    console.log('No matching profile');
    await c.end();
    return;
  }

  for (const row of rows) {
    if (String(row.role || '').toLowerCase().includes('admin')) {
      console.log('SKIP admin', row.username);
      continue;
    }
    console.log('Purging', row);

    await c.query(`UPDATE profiles SET is_blocked = TRUE, updated_at = NOW() WHERE id = $1`, [
      row.id,
    ]);

    // Prefer service if compiled; else SQL cascade-ish cleanup
    try {
      const { deleteUserAccount } = require('../dist/services/accountDeletionService');
      const result = await deleteUserAccount(row.id);
      console.log('deleteUserAccount', result);
    } catch (e) {
      console.warn('Service delete failed, falling back to SQL:', e.message);
      await c.query('BEGIN');
      try {
        await c.query(`DELETE FROM notifications WHERE receiver_id = $1 OR sender_id = $1`, [
          row.id,
        ]).catch(() => null);
        await c.query(`DELETE FROM friendships WHERE user_id = $1 OR friend_id = $1`, [
          row.id,
        ]).catch(() => null);
        await c.query(`DELETE FROM friend_requests WHERE sender_id = $1 OR receiver_id = $1`, [
          row.id,
        ]).catch(() => null);
        await c.query(`DELETE FROM comments WHERE user_id = $1`, [row.id]).catch(() => null);
        await c.query(`DELETE FROM posts WHERE user_id = $1`, [row.id]).catch(() => null);
        await c.query(`DELETE FROM profiles WHERE id = $1`, [row.id]);
        await c.query(`DELETE FROM users WHERE id = $1`, [row.id]).catch(() => null);
        await c.query('COMMIT');
        console.log('SQL purge done', row.id);
      } catch (err) {
        await c.query('ROLLBACK');
        throw err;
      }
    }
  }

  const check = await c.query(
    `SELECT id, username, email FROM profiles
     WHERE ($1::text IS NOT NULL AND username ILIKE $1)
        OR ($2::text IS NOT NULL AND email ILIKE $2)`,
    [username, email]
  );
  console.log('Remaining matches:', check.rows);
  await c.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
