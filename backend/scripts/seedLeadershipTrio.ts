/**
 * Seed: Adam + Christopher + Glodi as friends,
 * rename Glodi → "Glodi Luwawa Donguele",
 * create private trio group chat + welcome message + notifications.
 *
 * Usage (from backend/): npx ts-node scripts/seedLeadershipTrio.ts
 */
import dotenv from 'dotenv';
import path from 'path';
import { QueryTypes } from 'sequelize';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

import sequelize from '../config/database';

const USERNAMES = ['adam', 'luwawa', 'mashiyane'] as const;
const GROUP_NAME = 'Leadership';
const WELCOME =
  'Bienvenue Adam, Christopher et Glodi Luwawa Donguele — notre groupe privé. On discute ici entre nous trois.';

async function ensureFriendship(a: string, b: string) {
  const existing = await sequelize.query(
    `SELECT id FROM friendships
     WHERE (user_id = :a AND friend_id = :b) OR (user_id = :b AND friend_id = :a)
     LIMIT 1`,
    { replacements: { a, b }, type: QueryTypes.SELECT }
  );
  if ((existing as any[]).length > 0) return;

  await sequelize.query(
    `INSERT INTO friendships (id, user_id, friend_id, status, created_at, updated_at)
     VALUES (gen_random_uuid(), :a, :b, 'accepted', NOW(), NOW())`,
    { replacements: { a, b } }
  );

  // Mirror accepted friend_request so fallback lookups also work
  const req = await sequelize.query(
    `SELECT id, status FROM friend_requests
     WHERE (sender_id = :a AND receiver_id = :b) OR (sender_id = :b AND receiver_id = :a)
     LIMIT 1`,
    { replacements: { a, b }, type: QueryTypes.SELECT }
  );
  if ((req as any[]).length === 0) {
    await sequelize.query(
      `INSERT INTO friend_requests (id, sender_id, receiver_id, status, created_at, updated_at)
       VALUES (gen_random_uuid(), :a, :b, 'accepted', NOW(), NOW())`,
      { replacements: { a, b } }
    );
  } else if ((req as any[])[0].status !== 'accepted') {
    await sequelize.query(
      `UPDATE friend_requests SET status = 'accepted', updated_at = NOW() WHERE id = :id`,
      { replacements: { id: (req as any[])[0].id } }
    );
  }
}

async function main() {
  try {
    await sequelize.authenticate();

    const profiles = (await sequelize.query(
      `SELECT id, username, full_name FROM profiles
       WHERE lower(username) IN (:usernames)`,
      {
        replacements: { usernames: [...USERNAMES] },
        type: QueryTypes.SELECT,
      }
    )) as Array<{ id: string; username: string; full_name: string }>;

    const byUser = new Map(profiles.map((p) => [p.username.toLowerCase(), p]));
    for (const u of USERNAMES) {
      if (!byUser.has(u)) {
        throw new Error(`Missing profile username=${u}`);
      }
    }

    const adam = byUser.get('adam')!;
    const glodi = byUser.get('luwawa')!;
    const chris = byUser.get('mashiyane')!;

    // Rename Glodi
    await sequelize.query(
      `UPDATE profiles SET full_name = :name WHERE id = :id`,
      { replacements: { name: 'Glodi Luwawa Donguele', id: glodi.id } }
    );
    console.log('✓ Renamed Glodi → Glodi Luwawa Donguele');

    // Mutual friendships
    const ids = [adam.id, chris.id, glodi.id];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        await ensureFriendship(ids[i], ids[j]);
      }
    }
    console.log('✓ Friendships Adam ↔ Christopher ↔ Glodi');

    // Find existing Leadership group with exactly these 3
    const existingGroups = (await sequelize.query(
      `SELECT c.id
       FROM conversations c
       WHERE c.is_group = true AND c.name = :name
       ORDER BY c.created_at DESC
       LIMIT 5`,
      { replacements: { name: GROUP_NAME }, type: QueryTypes.SELECT }
    )) as Array<{ id: string }>;

    let conversationId: string | null = null;
    for (const g of existingGroups) {
      const members = (await sequelize.query(
        `SELECT user_id FROM conversation_participants WHERE conversation_id = :id`,
        { replacements: { id: g.id }, type: QueryTypes.SELECT }
      )) as Array<{ user_id: string }>;
      const memberSet = new Set(members.map((m) => m.user_id));
      if (
        memberSet.size === 3 &&
        ids.every((id) => memberSet.has(id))
      ) {
        conversationId = g.id;
        break;
      }
    }

    if (!conversationId) {
      const created = (await sequelize.query(
        `INSERT INTO conversations (id, name, is_group, created_at, updated_at)
         VALUES (gen_random_uuid(), :name, true, NOW(), NOW())
         RETURNING id`,
        { replacements: { name: GROUP_NAME }, type: QueryTypes.SELECT }
      )) as Array<{ id: string }>;
      conversationId = created[0].id;

      for (const uid of ids) {
        await sequelize.query(
          `INSERT INTO conversation_participants (id, conversation_id, user_id, created_at, updated_at)
           VALUES (gen_random_uuid(), :cid, :uid, NOW(), NOW())
           ON CONFLICT (conversation_id, user_id) DO NOTHING`,
          { replacements: { cid: conversationId, uid } }
        );
      }
      console.log('✓ Created group conversation', conversationId);
    } else {
      console.log('✓ Reusing group conversation', conversationId);
    }

    // Welcome message (from Glodi)
    const existingMsg = (await sequelize.query(
      `SELECT id FROM messages
       WHERE conversation_id = :cid AND content = :content
       LIMIT 1`,
      {
        replacements: { cid: conversationId, content: WELCOME },
        type: QueryTypes.SELECT,
      }
    )) as Array<{ id: string }>;

    let messageId: string;
    if (existingMsg.length > 0) {
      messageId = existingMsg[0].id;
      console.log('✓ Welcome message already present');
    } else {
      const msg = (await sequelize.query(
        `INSERT INTO messages (id, conversation_id, sender_id, content, read, created_at, updated_at)
         VALUES (gen_random_uuid(), :cid, :sid, :content, false, NOW(), NOW())
         RETURNING id`,
        {
          replacements: {
            cid: conversationId,
            sid: glodi.id,
            content: WELCOME,
          },
          type: QueryTypes.SELECT,
        }
      )) as Array<{ id: string }>;
      messageId = msg[0].id;
      await sequelize.query(
        `UPDATE conversations SET updated_at = NOW() WHERE id = :cid`,
        { replacements: { cid: conversationId } }
      );
      console.log('✓ Welcome message created');
    }

    // Notify Adam + Christopher (and refresh Glodi’s own copy as system note)
    for (const receiver of [adam, chris, glodi]) {
      const already = (await sequelize.query(
        `SELECT id FROM notifications
         WHERE receiver_id = :rid
           AND conversation_id = :cid
           AND type IN ('group_message', 'welcome', 'message')
           AND (message ILIKE '%bienvenue%' OR content ILIKE '%bienvenue%')
         LIMIT 1`,
        {
          replacements: { rid: receiver.id, cid: conversationId },
          type: QueryTypes.SELECT,
        }
      )) as any[];
      if (already.length > 0) continue;

      await sequelize.query(
        `INSERT INTO notifications (
           id, type, title, message, sender_id, receiver_id, user_id, from_user_id,
           read, is_read, conversation_id, message_id, metadata, created_at, updated_at
         ) VALUES (
           gen_random_uuid(), 'group_message', 'Nouveau groupe — Leadership',
           :msg, :sid, :rid, :rid, :sid,
           false, false, :cid, :mid, '{}'::jsonb, NOW(), NOW()
         )`,
        {
          replacements: {
            msg: WELCOME.slice(0, 150),
            sid: glodi.id,
            rid: receiver.id,
            cid: conversationId,
            mid: messageId,
          },
        }
      );
    }
    console.log('✓ Welcome notifications sent');

    console.log('Done.');
    process.exit(0);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

main();
