-- Generic purges ledger (comments / future targets). Posts still use post_purges.
CREATE TABLE IF NOT EXISTS purges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('comment', 'post', 'user')),
  target_id UUID NOT NULL,
  comment_id UUID REFERENCES comments(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (actor_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_purges_target ON purges (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_purges_actor ON purges (actor_id);
CREATE INDEX IF NOT EXISTS idx_purges_target_user ON purges (target_user_id);
