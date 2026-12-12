import express from 'express';
import { Op, QueryTypes } from 'sequelize';
import { auth, AuthRequest } from '../middleware/auth';
import { Profile, Post, sequelize } from '../models';
import { normalizeImageUrl } from '../utils/url';
import {
  getAcceptedFriendIds,
  getBidirectionalBlockedIds,
  getMutedIds,
} from '../utils/friendRelations';

const router = express.Router();

const MAX_QUERY_LEN = 80;
const MIN_QUERY_LEN = 2;
const PEOPLE_LIMIT = 8;
const POSTS_LIMIT = 8;

function sanitizeSearchQuery(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .slice(0, MAX_QUERY_LEN)
    .replace(/[%_,.()"'\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function snippet(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

/**
 * GET /api/search?q=
 * Authenticated global search: people (profiles) + visible posts (Postgres).
 */
router.get('/', auth, async (req: AuthRequest, res) => {
  try {
    const currentUserId = req.user?.id;
    if (!currentUserId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const q = sanitizeSearchQuery(req.query.q);
    if (q.length < MIN_QUERY_LEN) {
      return res.json({ query: q, people: [], posts: [] });
    }

    const pattern = `%${q}%`;
    const friendIds = new Set(await getAcceptedFriendIds(currentUserId));

    const [peopleRows, postRows] = await Promise.all([
      Profile.findAll({
        where: {
          id: { [Op.ne]: currentUserId },
          [Op.or]: [
            { username: { [Op.iLike]: pattern } },
            { full_name: { [Op.iLike]: pattern } },
          ],
        },
        attributes: ['id', 'full_name', 'username', 'avatar_url', 'bio', 'certification_slug', 'logo_certified'],
        limit: PEOPLE_LIMIT * 2,
      }),
      sequelize.query(
        `SELECT id, content, created_at, user_id, media_url, COALESCE(visibility, 'public') AS visibility
         FROM posts
         WHERE content ILIKE :pattern
         ORDER BY created_at DESC
         LIMIT 40`,
        { replacements: { pattern }, type: QueryTypes.SELECT }
      ) as Promise<
        Array<{
          id: string;
          content: string | null;
          created_at: string;
          user_id: string;
          media_url: string | null;
          visibility: string;
        }>
      >,
    ]);

    const [blockedIds, mutedIds] = await Promise.all([
      getBidirectionalBlockedIds(currentUserId),
      getMutedIds(currentUserId),
    ]);
    const blockedSet = new Set(blockedIds);
    const mutedSet = new Set(mutedIds);

    const peopleMap = new Map<string, any>();
    for (const row of peopleRows as any[]) {
      if (row?.id) peopleMap.set(row.id, row);
    }

    const people = Array.from(peopleMap.values())
      .filter((p) => !blockedSet.has(p.id))
      .map((p) => {
        const isFriend = friendIds.has(p.id);
        return {
          id: p.id,
          name: p.full_name || p.username || 'User',
          username: p.username || '',
          avatar: normalizeImageUrl(p.avatar_url),
          bio: p.bio ? snippet(p.bio, 80) : '',
          isFriend,
          certification_slug: p.certification_slug || null,
          certificationSlug: p.certification_slug || null,
          logo_certified: Boolean(p.logo_certified),
          logoCertified: Boolean(p.logo_certified),
        };
      })
      .sort((a, b) => {
        if (a.isFriend !== b.isFriend) return a.isFriend ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, PEOPLE_LIMIT);

    const visiblePosts = (postRows || [])
      .filter((post) => {
        if (blockedSet.has(post.user_id) || mutedSet.has(post.user_id)) return false;
        const visibility = post.visibility || 'public';
        if (visibility === 'public') return true;
        if (visibility === 'private') return post.user_id === currentUserId;
        if (visibility === 'friends') {
          return post.user_id === currentUserId || friendIds.has(post.user_id);
        }
        return true;
      })
      .slice(0, POSTS_LIMIT);

    const authorIds = Array.from(new Set(visiblePosts.map((p) => p.user_id).filter(Boolean)));
    const authors =
      authorIds.length > 0
        ? await Profile.findAll({
            where: { id: authorIds },
            attributes: ['id', 'full_name', 'username', 'avatar_url', 'certification_slug', 'logo_certified'],
          })
        : [];
    const authorMap = new Map((authors as any[]).map((a) => [a.id, a]));

    const posts = visiblePosts.map((post) => {
      const author = authorMap.get(post.user_id);
      const media =
        typeof post.media_url === 'string'
          ? post.media_url.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      return {
        id: post.id,
        content: snippet(post.content || '', 140),
        createdAt: post.created_at || null,
        hasMedia: media.length > 0,
        author: {
          id: post.user_id,
          name: author?.full_name || author?.username || 'User',
          username: author?.username || '',
          avatar: normalizeImageUrl(author?.avatar_url),
          certification_slug: author?.certification_slug || null,
          certificationSlug: author?.certification_slug || null,
          logo_certified: Boolean(author?.logo_certified),
          logoCertified: Boolean(author?.logo_certified),
        },
      };
    });

    res.set('Cache-Control', 'no-store');
    return res.json({ query: q, people, posts });
  } catch (error) {
    console.error('Search error:', error);
    return res.status(500).json({ error: 'Search failed' });
  }
});

export default router;
