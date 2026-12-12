/**
 * Re-link profiles.avatar_url from files on disk (avatar-{userId}-*).
 * Usage: npx ts-node --transpile-only scripts/syncProfileAvatarsFromDisk.ts
 */
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { QueryTypes } from 'sequelize';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

import sequelize from '../config/database';
import { getUploadPath } from '../config/storage';

async function main() {
  await sequelize.authenticate();
  const dir = getUploadPath();
  if (!fs.existsSync(dir)) {
    console.error('Upload dir missing:', dir);
    process.exit(1);
  }

  const files = fs.readdirSync(dir).filter((f) => f.startsWith('avatar-'));
  const byUser = new Map<string, { file: string; mtime: number }>();

  for (const f of files) {
    const m = f.match(/^avatar-([0-9a-f-]{36})-/i);
    if (!m) continue;
    const id = m[1];
    const st = fs.statSync(path.join(dir, f));
    const prev = byUser.get(id);
    if (!prev || st.mtimeMs > prev.mtime) {
      byUser.set(id, { file: f, mtime: st.mtimeMs });
    }
  }

  let updated = 0;
  for (const [id, info] of byUser) {
    const url = `/uploads/${info.file}`;
    const rows = (await sequelize.query(
      `UPDATE profiles
       SET avatar_url = :url
       WHERE id = :id
         AND (avatar_url IS NULL OR avatar_url = '' OR avatar_url <> :url)
       RETURNING username`,
      { replacements: { url, id }, type: QueryTypes.SELECT }
    )) as Array<{ username: string }>;
    if (rows.length) {
      updated += 1;
      console.log('✓', rows[0].username, '→', url);
    }
  }

  console.log(`Done. Updated ${updated} / ${byUser.size} profiles with disk avatars.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
