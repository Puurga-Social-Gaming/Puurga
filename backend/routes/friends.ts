import express from 'express';
import { supabaseAuth as auth, AuthRequest } from '../middleware/supabaseAuth';
import { normalizeImageUrl } from '../utils/url';
import { getAcceptedFriendIds, removeFriendship } from '../utils/friendRelations';
import { Profile, FriendRequest, Follower, Op } from '../models';

const router = express.Router();

// Get suggested friends
// Resolved against the local PostgreSQL database. The previous version went
// through a Supabase RPC; in local mode `requireSupabase()` returns a noop
// proxy that resolves to `[]`, which is truthy — so the route short-circuited
// and every caller always received an empty list.
router.get('/suggestions', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    // Exclude self, existing friends, and anyone with a request in flight
    const excluded = new Set<string>([user.id]);

    for (const id of await getAcceptedFriendIds(user.id)) {
      excluded.add(id);
    }

    const requests = await FriendRequest.findAll({
      where: {
        [Op.or]: [{ sender_id: user.id }, { receiver_id: user.id }],
      },
      attributes: ['sender_id', 'receiver_id', 'status'],
    });

    const requestMap = new Map<string, string>();
    for (const r of requests) {
      const otherUserId = r.sender_id === user.id ? r.receiver_id : r.sender_id;
      if (!otherUserId) continue;
      // Prioritize 'pending' if multiple requests exist (e.g. one rejected, one pending)
      if (r.status === 'pending' || !requestMap.has(otherUserId)) {
        requestMap.set(otherUserId, r.status);
      }
      // Never suggest someone we already have a pending/accepted exchange with
      if (r.status === 'pending' || r.status === 'accepted') {
        excluded.add(otherUserId);
      }
    }

    const suggestions = await Profile.findAll({
      where: {
        id: { [Op.notIn]: Array.from(excluded) },
        hide_from_suggestions: false,
        is_blocked: false,
      },
      attributes: ['id', 'full_name', 'username', 'avatar_url', 'certification_slug', 'logo_certified'],
      order: [['created_at', 'DESC']],
      limit: 20,
    });

    res.set('Cache-Control', 'no-store');
    res.json(
      suggestions.map((s) => ({
        id: s.id,
        name: s.full_name || 'Unknown',
        username: s.username || 'user',
        avatar: normalizeImageUrl(s.avatar_url),
        certification_slug: s.certification_slug || null,
        certificationSlug: s.certification_slug || null,
        logo_certified: Boolean(s.logo_certified),
        logoCertified: Boolean(s.logo_certified),
        status: requestMap.get(s.id) === 'pending' ? 'pending' : 'none',
      })),
    );
  } catch (error) {
    console.error('Error fetching friend suggestions:', error);
    res.status(500).json({
      error: 'Failed to fetch friend suggestions',
      details: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

// Get pending friend requests for the current user
router.get('/requests', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const requests = await FriendRequest.findAll({
      where: { receiver_id: user.id, status: 'pending' },
      attributes: ['id', 'sender_id'],
      order: [['created_at', 'DESC']],
      limit: 100,
    });

    const senderIds = requests.map((r) => r.sender_id).filter(Boolean);
    const profiles =
      senderIds.length > 0
        ? await Profile.findAll({
            where: { id: senderIds },
            attributes: ['id', 'full_name', 'username', 'avatar_url'],
          })
        : [];
    const byId = new Map(profiles.map((p: any) => [p.id, p]));

    res.json(
      requests.map((r) => {
        const p = byId.get(r.sender_id);
        return {
          id: r.id,
          sender_id: r.sender_id,
          sender_name: p?.full_name || '',
          sender_username: p?.username || '',
          sender_avatar: normalizeImageUrl(p?.avatar_url) || '',
        };
      })
    );
  } catch (error) {
    console.error('Error fetching friend requests:', error);
    res.status(500).json({ error: 'Failed to fetch friend requests' });
  }
});

// Get accepted friends (for online friends section)
router.get('/accepted', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const friendIds = await getAcceptedFriendIds(user.id);
    if (friendIds.length === 0) return res.json([]);

    const users = await Profile.findAll({
      where: { id: friendIds },
      attributes: ['id', 'full_name', 'username', 'avatar_url'],
      limit: 150,
    });

    res.json(
      (users || []).map((u: any) => ({
        id: u.id,
        name: u.full_name,
        username: u.username,
        avatar: normalizeImageUrl(u.avatar_url),
        online: undefined,
      }))
    );
  } catch (error) {
    console.error('Error fetching accepted friends:', error);
    res.status(500).json({ error: 'Failed to fetch accepted friends' });
  }
});

// Get friends' public stats
router.get('/stats', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const friendIds = await getAcceptedFriendIds(user.id);
    if (friendIds.length === 0) return res.json([]);

    const profiles = await Profile.findAll({
      where: { id: friendIds },
      attributes: ['id', 'full_name', 'username', 'avatar_url', 'credits', 'purga_points'],
      limit: 50,
    });

    res.json(
      (profiles || []).map((p: any) => ({
        id: p.id,
        full_name: p.full_name,
        username: p.username,
        avatar_url: normalizeImageUrl(p.avatar_url),
        credits: Number(p.purga_points ?? p.credits ?? 0),
        purge_streak: 0,
        stats_public: true,
      }))
    );
  } catch (error) {
    console.error('Error fetching friends stats:', error);
    res.status(500).json({ error: 'Failed to fetch friends stats' });
  }
});

// Outgoing pending friend requests (sent by me)
router.get('/requests/outgoing', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    const requests = await FriendRequest.findAll({
      where: { sender_id: user.id, status: 'pending' },
      attributes: ['id', 'receiver_id'],
      order: [['created_at', 'DESC']],
      limit: 100,
    });

    const receiverIds = requests.map((r) => r.receiver_id).filter(Boolean);
    const profiles =
      receiverIds.length > 0
        ? await Profile.findAll({
            where: { id: receiverIds },
            attributes: ['id', 'full_name', 'username', 'avatar_url'],
          })
        : [];
    const byId = new Map(profiles.map((p: any) => [p.id, p]));

    res.json(
      requests.map((r) => {
        const p = byId.get(r.receiver_id);
        return {
          id: r.id,
          receiver_id: r.receiver_id,
          name: p?.full_name || 'Unknown',
          username: p?.username || 'user',
          avatar: normalizeImageUrl(p?.avatar_url),
        };
      })
    );
  } catch (error) {
    console.error('Error fetching outgoing requests:', error);
    res.status(500).json({ error: 'Failed to fetch outgoing requests' });
  }
});

async function mapProfilesByIds(ids: string[]) {
  if (!ids.length) return [];
  const profiles = await Profile.findAll({
    where: { id: ids },
    attributes: ['id', 'full_name', 'username', 'avatar_url'],
    limit: 200,
  });
  return profiles.map((u: any) => ({
    id: u.id,
    name: u.full_name,
    username: u.username,
    avatar: normalizeImageUrl(u.avatar_url),
  }));
}

// Followers list
router.get('/followers', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    try {
      const rows = await Follower.findAll({
        where: { following_id: user.id },
        attributes: ['follower_id'],
        limit: 200,
      });
      const ids = rows.map((r: any) => r.follower_id).filter(Boolean);
      if (ids.length > 0) return res.json(await mapProfilesByIds(ids));
    } catch {
      /* followers table / model may differ — fall through */
    }

    const friendIds = await getAcceptedFriendIds(user.id);
    return res.json(await mapProfilesByIds(friendIds.slice(0, 200)));
  } catch (error) {
    console.error('Error fetching followers:', error);
    res.status(500).json({ error: 'Failed to fetch followers' });
  }
});

// Following list
router.get('/following', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    try {
      const rows = await Follower.findAll({
        where: { follower_id: user.id },
        attributes: ['following_id'],
        limit: 200,
      });
      const ids = rows.map((r: any) => r.following_id).filter(Boolean);
      if (ids.length > 0) return res.json(await mapProfilesByIds(ids));
    } catch {
      /* fall through */
    }

    const friendIds = await getAcceptedFriendIds(user.id);
    return res.json(await mapProfilesByIds(friendIds.slice(0, 200)));
  } catch (error) {
    console.error('Error fetching following:', error);
    res.status(500).json({ error: 'Failed to fetch following' });
  }
});

// Unfriend
router.delete('/:friendId', auth, async (req: AuthRequest, res) => {
  try {
    const { user } = req;
    const { friendId } = req.params;
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    if (!friendId || friendId === user.id) {
      return res.status(400).json({ error: 'Invalid friend id' });
    }

    await removeFriendship(user.id, friendId);
    res.json({ success: true, message: 'Friend removed' });
  } catch (error) {
    console.error('Error removing friend:', error);
    res.status(500).json({ error: 'Failed to remove friend' });
  }
});

export default router;