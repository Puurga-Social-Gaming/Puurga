import { QueryInterface } from 'sequelize';

/** Video/audio call invitations (Postgres — replaces Supabase-only table) */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`
    CREATE TABLE IF NOT EXISTS call_invites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      caller_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      callee_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
      room_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'missed', 'ended')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      accepted_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_call_invites_callee_pending
      ON call_invites(callee_id) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_call_invites_caller
      ON call_invites(caller_id);
    CREATE INDEX IF NOT EXISTS idx_call_invites_conversation
      ON call_invites(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_call_invites_room
      ON call_invites(room_id);
    CREATE INDEX IF NOT EXISTS idx_call_invites_created_at
      ON call_invites(created_at DESC);
  `);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS call_invites CASCADE;`);
}
