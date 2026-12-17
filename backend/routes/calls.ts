import express from 'express';
import { QueryTypes } from 'sequelize';
import { supabaseAuth as auth, AuthRequest } from '../middleware/supabaseAuth';
import { generateZegoToken04 } from '../utils/zegoToken';
import { areBlocked } from '../utils/friendRelations';
import sequelize from '../config/database';
import { Profile } from '../models';
import { wsManager } from '../websocketManager';

const router = express.Router();

function getZegoCredentials(): { appId: number; serverSecret: string } | null {
  const isProd = process.env.NODE_ENV === 'production';
  const appIdRaw = process.env.ZEGO_APP_ID || (!isProd ? process.env.VITE_ZEGO_APP_ID : '') || '';
  const serverSecret =
    process.env.ZEGO_SERVER_SECRET || (!isProd ? process.env.VITE_ZEGO_SERVER_SECRET : '') || '';

  const appId = Number(appIdRaw);
  if (!appId || !serverSecret || serverSecret.length !== 32) {
    return null;
  }
  return { appId, serverSecret };
}

type CallInviteRow = {
  id: string;
  caller_id: string;
  callee_id: string;
  conversation_id: string;
  call_type: 'audio' | 'video';
  room_id: string;
  status: string;
  created_at: string;
  updated_at: string;
  accepted_at: string | null;
  ended_at: string | null;
};

async function getInviteById(id: string): Promise<CallInviteRow | null> {
  const rows = await sequelize.query<CallInviteRow>(
    `SELECT id, caller_id, callee_id, conversation_id, call_type, room_id, status,
            created_at, updated_at, accepted_at, ended_at
     FROM call_invites WHERE id = :id LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT }
  );
  return rows[0] || null;
}

function formatInvite(row: CallInviteRow) {
  return {
    id: row.id,
    caller_id: row.caller_id,
    callee_id: row.callee_id,
    conversation_id: row.conversation_id,
    call_type: row.call_type,
    room_id: row.room_id,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    accepted_at: row.accepted_at,
    ended_at: row.ended_at,
  };
}

// POST /api/calls/token — mint a Zego Token04 for the authenticated user
router.post('/token', auth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { roomId, userName, targetUserId } = req.body || {};
    if (!roomId || typeof roomId !== 'string') {
      return res.status(400).json({ error: 'roomId is required' });
    }

    if (targetUserId && typeof targetUserId === 'string') {
      if (await areBlocked(req.user.id, targetUserId)) {
        return res.status(403).json({
          error: 'Cannot call this user due to a block',
          code: 'USER_BLOCKED',
        });
      }
    }

    const creds = getZegoCredentials();
    if (!creds) {
      return res.status(503).json({
        error: 'Video calls are not configured. Set ZEGO_APP_ID and ZEGO_SERVER_SECRET on the server.',
        code: 'ZEGO_NOT_CONFIGURED',
      });
    }

    const token = generateZegoToken04(
      creds.appId,
      req.user.id,
      creds.serverSecret,
      3600
    );

    res.json({
      token,
      appID: creds.appId,
      roomId,
      userId: req.user.id,
      userName: userName || req.user.username || req.user.id,
    });
  } catch (error: any) {
    console.error('Error generating Zego token:', error);
    res.status(500).json({ error: error?.message || 'Failed to generate call token' });
  }
});

// GET /api/calls/status — whether calls are configured (no secrets)
router.get('/status', auth, async (_req: AuthRequest, res) => {
  const creds = getZegoCredentials();
  res.json({
    configured: !!creds,
    message: creds
      ? 'Call service ready'
      : 'Set ZEGO_APP_ID and ZEGO_SERVER_SECRET on the server',
  });
});

// POST /api/calls/invite — create a call invite + notify callee over WS
router.post('/invite', auth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

    const {
      callee_id,
      conversation_id,
      call_type,
      room_id,
      caller_id,
    } = req.body || {};

    const callerId = req.user.id;
    if (caller_id && String(caller_id) !== String(callerId)) {
      return res.status(403).json({ error: 'caller_id must match authenticated user' });
    }
    if (!callee_id || !conversation_id || !room_id) {
      return res.status(400).json({ error: 'callee_id, conversation_id and room_id are required' });
    }
    if (!['audio', 'video'].includes(call_type)) {
      return res.status(400).json({ error: 'call_type must be audio or video' });
    }
    if (String(callee_id) === String(callerId)) {
      return res.status(400).json({ error: 'Cannot call yourself' });
    }
    if (await areBlocked(callerId, callee_id)) {
      return res.status(403).json({ error: 'Cannot call this user due to a block', code: 'USER_BLOCKED' });
    }

    // Cancel any still-pending invites in this room from this caller
    await sequelize.query(
      `UPDATE call_invites
       SET status = 'cancelled', ended_at = NOW(), updated_at = NOW()
       WHERE room_id = :roomId AND caller_id = :callerId AND status = 'pending'`,
      { replacements: { roomId: room_id, callerId } }
    );

    const inserted = await sequelize.query<CallInviteRow>(
      `INSERT INTO call_invites
         (id, caller_id, callee_id, conversation_id, call_type, room_id, status, created_at, updated_at)
       VALUES (gen_random_uuid(), :callerId, :calleeId, :conversationId, :callType, :roomId, 'pending', NOW(), NOW())
       RETURNING id, caller_id, callee_id, conversation_id, call_type, room_id, status,
                 created_at, updated_at, accepted_at, ended_at`,
      {
        replacements: {
          callerId,
          calleeId: callee_id,
          conversationId: conversation_id,
          callType: call_type,
          roomId: room_id,
        },
        type: QueryTypes.SELECT,
      }
    );

    const invite = inserted[0];
    if (!invite) {
      return res.status(500).json({ error: 'Failed to create invite' });
    }

    const caller = await Profile.findByPk(callerId, {
      attributes: ['id', 'full_name', 'username', 'avatar_url'],
    });

    const payload = {
      invite: formatInvite(invite),
      caller: caller
        ? {
            id: caller.id,
            full_name: caller.full_name,
            username: caller.username,
            avatar_url: caller.avatar_url,
          }
        : null,
    };

    wsManager.sendToUser(String(callee_id), {
      type: 'call_invite_update',
      payload: { ...payload, action: 'incoming' },
    });

    res.status(201).json(formatInvite(invite));
  } catch (error: any) {
    console.error('Error creating call invite:', error);
    res.status(500).json({ error: error?.message || 'Failed to create call invite' });
  }
});

// GET /api/calls/invite/pending — pending invites for current user (callee)
router.get('/invite/pending', auth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });

    const rows = await sequelize.query<CallInviteRow>(
      `SELECT id, caller_id, callee_id, conversation_id, call_type, room_id, status,
              created_at, updated_at, accepted_at, ended_at
       FROM call_invites
       WHERE callee_id = :userId AND status = 'pending'
         AND created_at > NOW() - INTERVAL '2 minutes'
       ORDER BY created_at DESC
       LIMIT 5`,
      { replacements: { userId: req.user.id }, type: QueryTypes.SELECT }
    );

    const invites = await Promise.all(
      rows.map(async (row) => {
        const caller = await Profile.findByPk(row.caller_id, {
          attributes: ['id', 'full_name', 'username', 'avatar_url'],
        });
        return {
          ...formatInvite(row),
          caller: caller
            ? {
                id: caller.id,
                full_name: caller.full_name,
                username: caller.username,
                avatar_url: caller.avatar_url,
              }
            : null,
        };
      })
    );

    res.json(invites);
  } catch (error: any) {
    console.error('Error listing pending invites:', error);
    res.status(500).json({ error: 'Failed to list pending invites' });
  }
});

// POST /api/calls/invite/:id/accept
router.post('/invite/:id/accept', auth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    const invite = await getInviteById(req.params.id);
    if (!invite) return res.status(404).json({ error: 'Invite not found' });
    if (String(invite.callee_id) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Only the callee can accept' });
    }
    if (invite.status !== 'pending') {
      return res.status(409).json({ error: `Invite is already ${invite.status}` });
    }

    const updated = await sequelize.query<CallInviteRow>(
      `UPDATE call_invites
       SET status = 'accepted', accepted_at = NOW(), updated_at = NOW()
       WHERE id = :id AND status = 'pending'
       RETURNING id, caller_id, callee_id, conversation_id, call_type, room_id, status,
                 created_at, updated_at, accepted_at, ended_at`,
      { replacements: { id: invite.id }, type: QueryTypes.SELECT }
    );

    const row = updated[0] || invite;
    wsManager.sendToUser(String(row.caller_id), {
      type: 'call_invite_update',
      payload: { invite: formatInvite(row), action: 'accepted' },
    });

    res.json(formatInvite(row));
  } catch (error: any) {
    console.error('Error accepting call invite:', error);
    res.status(500).json({ error: 'Failed to accept invite' });
  }
});

// POST /api/calls/invite/:id/decline
router.post('/invite/:id/decline', auth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    const invite = await getInviteById(req.params.id);
    if (!invite) return res.status(404).json({ error: 'Invite not found' });
    if (
      String(invite.callee_id) !== String(req.user.id) &&
      String(invite.caller_id) !== String(req.user.id)
    ) {
      return res.status(403).json({ error: 'Not allowed' });
    }
    if (invite.status !== 'pending') {
      return res.status(409).json({ error: `Invite is already ${invite.status}` });
    }

    const updated = await sequelize.query<CallInviteRow>(
      `UPDATE call_invites
       SET status = 'declined', ended_at = NOW(), updated_at = NOW()
       WHERE id = :id AND status = 'pending'
       RETURNING id, caller_id, callee_id, conversation_id, call_type, room_id, status,
                 created_at, updated_at, accepted_at, ended_at`,
      { replacements: { id: invite.id }, type: QueryTypes.SELECT }
    );

    const row = updated[0] || invite;
    const notifyId =
      String(req.user.id) === String(row.callee_id) ? row.caller_id : row.callee_id;
    wsManager.sendToUser(String(notifyId), {
      type: 'call_invite_update',
      payload: { invite: formatInvite(row), action: 'declined' },
    });

    res.json(formatInvite(row));
  } catch (error: any) {
    console.error('Error declining call invite:', error);
    res.status(500).json({ error: 'Failed to decline invite' });
  }
});

// POST /api/calls/end — mark invite as ended / missed
router.post('/end', auth, async (req: AuthRequest, res) => {
  try {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    const { roomId, status } = req.body || {};
    if (!roomId) return res.status(400).json({ error: 'roomId required' });

    const finalStatus = ['ended', 'missed', 'cancelled', 'declined'].includes(status)
      ? status
      : 'ended';

    await sequelize.query(
      `UPDATE call_invites
       SET status = :status, ended_at = NOW(), updated_at = NOW()
       WHERE room_id = :roomId
         AND status IN ('pending', 'accepted')
         AND (caller_id = :userId OR callee_id = :userId)`,
      { replacements: { status: finalStatus, roomId, userId: req.user.id } }
    );

    res.json({ success: true });
  } catch (error) {
    console.error('Error ending call:', error);
    res.status(500).json({ error: 'Failed to end call' });
  }
});

export default router;
