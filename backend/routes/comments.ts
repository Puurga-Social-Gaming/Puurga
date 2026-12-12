import express from 'express';
import { auth, AuthRequest } from '../middleware/auth';
import { Comment, Profile, Post, sequelize } from '../models';
import { normalizeImageUrl } from '../utils/url';
import { logSuperAdminAction } from '../utils/auditLogger';
import { POST_PURGE_THRESHOLD, PROFILE_PURGE_THRESHOLD } from '../constants/purgeConstants';
import { CreditService } from '../services/creditService';
import { NotificationService } from '../services/notificationService';
import { validateNotGhosted } from '../middleware/restrictGhosted';
import { areBlocked, getBidirectionalBlockedIds } from '../utils/friendRelations';
import { requireSupabase, requireSupabaseAdmin } from '../config/supabase';
import { QueryTypes } from 'sequelize';
import { DailyMissionService } from '../services/dailyMissionService';
import { progressionEngine } from '../services/progressionEngine';

const router = express.Router();

// GET /api/posts/:postId/comments - Get all comments for a post
router.get('/posts/:postId/comments', auth, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const { postId } = req.params;
    const viewerId = req.user?.id;

    let comments: any[] = [];
    try {
      comments = await Comment.findAll({
        where: { post_id: postId, is_purged: false },
        order: [['created_at', 'ASC']]
      });
    } catch (err: any) {
      if (err.name === 'SequelizeDatabaseError' && err.message.includes('is_purged')) {
        comments = await Comment.findAll({
          where: { post_id: postId },
          order: [['created_at', 'ASC']]
        });
      } else {
        throw err;
      }
    }

    let safeComments = comments || [];
    if (safeComments.length === 0) {
      return res.json([]);
    }

    // Hide comments from blocked users (either direction)
    if (viewerId) {
      const blocked = await getBidirectionalBlockedIds(viewerId);
      if (blocked.length > 0) {
        const blockedSet = new Set(blocked);
        safeComments = safeComments.filter((c) => !blockedSet.has(c.user_id));
      }
    }

    if (safeComments.length === 0) {
      return res.json([]);
    }

    // Get unique user IDs
    const userIds = Array.from(new Set(safeComments.map(c => c.user_id).filter(Boolean)));

    // Fetch user profiles
    const profiles = await Profile.findAll({
      where: { id: userIds },
      attributes: ['id', 'full_name', 'username', 'avatar_url', 'certification_slug', 'logo_certified']
    });

    const profileMap = new Map();
    (profiles || []).forEach(p => profileMap.set(p.id, p));

    // Map comments with user data + like counts + purge counts
    const commentIds = safeComments.map((c) => c.id);
    const likesByComment = new Map<string, { count: number; likedByMe: boolean }>();
    if (commentIds.length > 0) {
      let likeRows: any[] = [];
      try {
        likeRows = (await sequelize.query(
          `SELECT comment_id, user_id FROM comment_likes WHERE comment_id IN (:commentIds)`,
          { replacements: { commentIds }, type: QueryTypes.SELECT }
        )) as any[];
      } catch (err: any) {
        // Ignore if table doesn't exist
      }

      if (likeRows.length > 0) {
        for (const row of likeRows) {
          const prev = likesByComment.get(row.comment_id) || { count: 0, likedByMe: false };
          prev.count += 1;
          if (viewerId && row.user_id === viewerId) prev.likedByMe = true;
          likesByComment.set(row.comment_id, prev);
        }
      }
    }

    const purgesByComment = new Map<string, { count: number; purgedByMe: boolean }>();
    if (commentIds.length > 0) {
      let purgeRows: any[] = [];
      try {
        const [rows] = await sequelize.query(
          `SELECT target_id, actor_id FROM purges WHERE target_type = 'comment' AND target_id IN (:commentIds)`,
          { replacements: { commentIds } }
        );
        purgeRows = rows as any[];
      } catch (err: any) {
        // Ignore if table doesn't exist
      }
      if (purgeRows.length > 0) {
        for (const row of purgeRows) {
          const prev = purgesByComment.get(row.target_id) || { count: 0, purgedByMe: false };
          prev.count += 1;
          if (viewerId && row.actor_id === viewerId) prev.purgedByMe = true;
          purgesByComment.set(row.target_id, prev);
        }
      }
    }

    const mappedComments = safeComments.map((comment) => {
      const likes = likesByComment.get(comment.id) || { count: 0, likedByMe: false };
      const purges = purgesByComment.get(comment.id) || { count: 0, purgedByMe: false };
      const createdAt = comment.created_at;
      const updatedAt = comment.updated_at || comment.created_at;
      return {
        id: comment.id,
        content: comment.content,
        createdAt,
        updatedAt,
        isEdited: Boolean(updatedAt && createdAt && updatedAt !== createdAt),
        parentId: comment.parent_id || null,
        language: comment.language || 'en',
        likes: likes.count,
        likedByMe: likes.likedByMe,
        purges: purges.count,
        purgedByMe: purges.purgedByMe,
        user: {
          id: comment.user_id,
          name: profileMap.get(comment.user_id)?.full_name || 'Unknown User',
          username: profileMap.get(comment.user_id)?.username || 'unknown',
          avatar: normalizeImageUrl(profileMap.get(comment.user_id)?.avatar_url) || '',
          certificationSlug: profileMap.get(comment.user_id)?.certification_slug || null,
          certification_slug: profileMap.get(comment.user_id)?.certification_slug || null,
          logoCertified: Boolean(profileMap.get(comment.user_id)?.logo_certified),
          logo_certified: Boolean(profileMap.get(comment.user_id)?.logo_certified),
        },
      };
    });

    res.json(mappedComments);
  } catch (error) {
    console.error('Error fetching comments:', error);
    res.status(500).json({ error: 'Failed to fetch comments' });
  }
});

// POST /api/posts/:postId/comments - Create a new comment
router.post('/posts/:postId/comments', auth, validateNotGhosted, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const { postId } = req.params;
    const { content, parentId, language: bodyLanguage } = req.body;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    const isRestricted = await CreditService.checkRestricted(userId);
    if (isRestricted) {
      return res.status(403).json({ error: 'Account restricted. Cannot comment.' });
    }

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Comment content is required' });
    }

    // Check if post exists
    const postResults = await sequelize.query(
      `SELECT id, user_id FROM posts WHERE id = ? LIMIT 1`,
      {
        replacements: [postId],
        type: QueryTypes.SELECT
      }
    );
    const post = (postResults as any)[0];

    if (!post) {
      return res.status(404).json({ error: 'Post not found' });
    }

    if (await areBlocked(userId, post.user_id)) {
      return res.status(403).json({
        error: 'Cannot comment due to a block',
        code: 'USER_BLOCKED',
      });
    }

    const requestedParentId: string | null = parentId || req.body?.parent_id || null;
    let replyNotifyUserId: string | null = null;
    let resolvedParentId: string | null = null;

    if (requestedParentId) {
      // Walk up to the principal (root) comment so all secondary replies nest under it
      type CommentParentRow = {
        id: string;
        user_id: string;
        post_id: string;
        parent_id?: string | null;
      };

      let currentId: string | null = requestedParentId;
      let guard = 0;
      let firstParent: CommentParentRow | null = null;

      while (currentId && guard < 5) {
        guard += 1;
        const lookupId = currentId;
        let row: any = null;
        let fetchError = false;
        try {
          row = await Comment.findByPk(lookupId, { attributes: ['id', 'user_id', 'post_id', 'parent_id'] });
        } catch (err: any) {
          fetchError = true;
        }

        if (fetchError || !row || row.post_id !== postId) {
          // Column parent_id may be absent — validate without it once
          if (guard === 1) {
            row = await Comment.findByPk(requestedParentId, { attributes: ['id', 'user_id', 'post_id'] });
            if (!row || row.post_id !== postId) {
              return res.status(400).json({ error: 'Invalid parent comment' });
            }
            firstParent = { id: row.id, user_id: row.user_id, post_id: row.post_id };
            resolvedParentId = row.id;
            replyNotifyUserId = row.user_id;
          }
          break;
        }

        if (!firstParent) {
          firstParent = row;
          replyNotifyUserId = row.user_id;
        }

        if (!row.parent_id) {
          resolvedParentId = row.id;
          break;
        }
        currentId = row.parent_id;
      }

      if (!resolvedParentId) {
        return res.status(400).json({ error: 'Invalid parent comment' });
      }
    }

    const insertPayload: Record<string, unknown> = {
      post_id: postId,
      user_id: userId,
      content: content.trim(),
      created_at: new Date().toISOString(),
    };
    if (resolvedParentId) insertPayload.parent_id = resolvedParentId;
    if (bodyLanguage) insertPayload.language = String(bodyLanguage).split(/[-_]/)[0];    // Create the comment — if parent_id column missing, fail clearly (do not orphan replies)
    let comment: any = null;
    try {
      comment = await Comment.create(insertPayload as any);
    } catch (err: any) {
      if (err.name === 'SequelizeDatabaseError' && /column.*does not exist/i.test(err.message)) {
        const fallbackPayload = { ...insertPayload };
        delete fallbackPayload.language;
        comment = await Comment.create(fallbackPayload as any);
      } else {
        throw err;
      }
    }

    // Award credits for comments
    const canComment = await CreditService.checkAndIncrementCommentCount(userId);
    if (canComment) {
      await CreditService.awardCredits(userId, 2, 'comment', 'Comment on post');
      
      // Award +3 to post owner
      if (post?.user_id && post.user_id !== userId) {
        await CreditService.awardCredits(post.user_id, 3, 'comment', 'Receive comment');
      }
    }

    // Emit progression event
    progressionEngine.safeEmit('CommentCreated', {
      userId,
      postId,
      postAuthorId: post?.user_id,
    });

    // Track daily mission progress
    DailyMissionService.trackProgress(userId, 'comment').catch(() => {});

    await CreditService.updateLastActiveAt(userId);

    // Get user profile
    const { data: profile } = await supabaseClient
      .from('profiles')
      .select('id, full_name, username, avatar_url')
      .eq('id', userId)
      .single();

    // Create notification for post owner (if not commenting on own post)
    if (post.user_id !== userId) {
      await NotificationService.comment(userId, post.user_id, postId, comment.id, content.trim());
    }
    // Notify parent comment author on reply
    if (replyNotifyUserId && replyNotifyUserId !== userId && replyNotifyUserId !== post.user_id) {
      try {
        await NotificationService.comment(
          userId,
          replyNotifyUserId,
          postId,
          comment.id,
          content.trim()
        );
      } catch {
        // non-fatal
      }
    }

    // Return formatted comment
    res.status(201).json({
      id: comment.id,
      content: comment.content,
      createdAt: comment.created_at,
      updatedAt: comment.created_at,
      isEdited: false,
      parentId: comment.parent_id || resolvedParentId || null,
      language: comment.language || bodyLanguage || 'en',
      likes: 0,
      likedByMe: false,
      purges: 0,
      purgedByMe: false,
      user: {
        id: userId,
        name: profile?.full_name || 'Unknown User',
        username: profile?.username || 'unknown',
        avatar: normalizeImageUrl(profile?.avatar_url) || '',
      },
    });
  } catch (error) {
    console.error('Error creating comment:', error);
    res.status(500).json({ error: 'Failed to create comment' });
  }
});

// PUT /api/comments/:id - Update a comment
router.put('/comments/:id', auth, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const { id } = req.params;
    const { content } = req.body;
    const userId = req.user?.id;

    console.log('Update comment request:', { id, userId, content });

    if (!userId) {
      console.log('No user ID found');
      return res.status(401).json({ error: 'User not authenticated' });
    }

    if (!content || !content.trim()) {
      console.log('No content provided');
      return res.status(400).json({ error: 'Comment content is required' });
    }

    // Check if comment exists and belongs to user
    console.log('Fetching comment:', id);
    const { data: comment, error: fetchError } = await supabaseClient
      .from('comments')
      .select('user_id, post_id')
      .eq('id', id)
      .single();

    console.log('Fetch result:', { comment, fetchError });

    if (fetchError) {
      console.error('Fetch error:', fetchError);
      return res.status(404).json({ error: 'Comment not found', details: fetchError.message });
    }

    if (!comment) {
      console.log('Comment not found');
      return res.status(404).json({ error: 'Comment not found' });
    }

    const isSuperAdmin = req.user.role === 'super_admin' || req.user.role === 'superadmin';

    if (comment.user_id !== userId && !isSuperAdmin) {
      console.log('User ID mismatch:', { commentUserId: comment.user_id, userId, role: req.user.role });
      return res.status(403).json({ error: 'Not authorized to edit this comment' });
    }

    if (comment.user_id !== userId && isSuperAdmin) {
      await logSuperAdminAction({
        superadminId: userId,
        action: 'EDIT_COMMENT_BYPASS',
        targetId: id,
        targetType: 'comment',
        details: { original_author: comment.user_id, post_id: comment.post_id },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      });
    }

    // Update the comment — always bump updated_at so clients can show "edited"
    console.log('Updating comment...');
    const updatedAt = new Date().toISOString();
    const { data: updatedComment, error: updateError } = await supabaseClient
      .from('comments')
      .update({
        content: content.trim(),
        updated_at: updatedAt,
      })
      .eq('id', id)
      .select()
      .single();

    console.log('Update result:', { updatedComment, updateError });

    if (updateError) {
      console.error('Update error:', updateError);
      throw updateError;
    }

    res.json({
      id: updatedComment.id,
      content: updatedComment.content,
      createdAt: updatedComment.created_at,
      updatedAt: updatedComment.updated_at || updatedAt,
      isEdited: true,
    });
  } catch (error: any) {
    console.error('Error updating comment:', error);
    res.status(500).json({
      error: 'Failed to update comment',
      details: error?.message || 'Unknown error'
    });
  }
});

// POST /api/comments/:id/like — toggle like on a comment
router.post('/comments/:id/like', auth, validateNotGhosted, async (req: AuthRequest, res) => {
  try {
    const { id: commentId } = req.params;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const comment = await Comment.findByPk(commentId, {
      attributes: ['id', 'user_id', 'post_id'],
    });
    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    if (await areBlocked(userId, (comment as any).user_id)) {
      return res.status(403).json({ error: 'Cannot like due to a block', code: 'USER_BLOCKED' });
    }

    let liked = false;
    try {
      const existing = await sequelize.query(
        `SELECT id FROM comment_likes WHERE comment_id = :commentId AND user_id = :userId LIMIT 1`,
        { replacements: { commentId, userId }, type: QueryTypes.SELECT }
      ) as Array<{ id: string }>;

      if (existing.length > 0) {
        await sequelize.query(
          `DELETE FROM comment_likes WHERE id = :id`,
          { replacements: { id: existing[0].id } }
        );
        liked = false;
      } else {
        await sequelize.query(
          `INSERT INTO comment_likes (comment_id, user_id, created_at)
           VALUES (:commentId, :userId, NOW())
           ON CONFLICT (comment_id, user_id) DO NOTHING`,
          { replacements: { commentId, userId } }
        );
        liked = true;
      }
    } catch (err: any) {
      const msg = String(err?.message || err?.parent?.message || '');
      if (err?.parent?.code === '42P01' || /comment_likes/i.test(msg)) {
        return res.status(503).json({
          error: 'Comment likes not available yet. Apply comment_likes migration.',
        });
      }
      throw err;
    }

    const countRows = await sequelize.query(
      `SELECT COUNT(*)::int AS count FROM comment_likes WHERE comment_id = :commentId`,
      { replacements: { commentId }, type: QueryTypes.SELECT }
    ) as Array<{ count: number }>;

    res.json({
      liked,
      likes: countRows[0]?.count || 0,
      commentId,
    });
  } catch (error) {
    console.error('Error toggling comment like:', error);
    res.status(500).json({ error: 'Failed to like comment' });
  }
});

// DELETE /api/comments/:id - Delete a comment
router.delete('/comments/:id', auth, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    // Check if comment exists and belongs to user
    const { data: comment, error: fetchError } = await supabaseClient
      .from('comments')
      .select('user_id, post_id')
      .eq('id', id)
      .single();

    if (fetchError || !comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    // Check if user owns the comment OR owns the post
    const { data: post } = await supabaseClient
      .from('posts')
      .select('user_id')
      .eq('id', comment.post_id)
      .single();

    const isCommentOwner = comment.user_id === userId;
    const isPostOwner = post?.user_id === userId;

    const isSuperAdmin = req.user.role === 'super_admin' || req.user.role === 'superadmin';

    if (!isCommentOwner && !isPostOwner && !isSuperAdmin) {
      return res.status(403).json({ error: 'Not authorized to delete this comment' });
    }

    if (!isCommentOwner && !isPostOwner && isSuperAdmin) {
      await logSuperAdminAction({
        superadminId: userId,
        action: 'DELETE_COMMENT_BYPASS',
        targetId: id,
        targetType: 'comment',
        details: { original_author: comment.user_id, post_id: comment.post_id },
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      });
    }

    // Delete the comment
    const { error: deleteError } = await supabaseClient
      .from('comments')
      .delete()
      .eq('id', id);

    if (deleteError) throw deleteError;

    res.json({ message: 'Comment deleted successfully' });
  } catch (error) {
    console.error('Error deleting comment:', error);
    res.status(500).json({ error: 'Failed to delete comment' });
  }
});

// POST /api/comments/:id/purge - Purge a comment (Postgres)
router.post('/comments/:id/purge', auth, validateNotGhosted, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    const comment = await Comment.findByPk(id);
    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    const targetUserId = comment.user_id;
    if (String(userId) === String(targetUserId)) {
      return res.status(403).json({ error: 'You cannot purge your own comment' });
    }

    const existingRows = (await sequelize.query(
      `SELECT id FROM purges
       WHERE target_type = 'comment' AND target_id = :id AND actor_id = :userId
       LIMIT 1`,
      { replacements: { id, userId }, type: QueryTypes.SELECT }
    )) as Array<{ id: string }>;

    let purged = false;

    if (existingRows[0]?.id) {
      await sequelize.query(`DELETE FROM purges WHERE id = :purgeId`, {
        replacements: { purgeId: existingRows[0].id },
      });
      purged = false;
    } else {
      await sequelize.query(
        `INSERT INTO purges (actor_id, target_user_id, target_type, target_id, comment_id, created_at)
         VALUES (:userId, :targetUserId, 'comment', :id, :id, NOW())
         ON CONFLICT (actor_id, target_type, target_id) DO NOTHING`,
        { replacements: { userId, targetUserId, id } }
      );
      purged = true;
    }

    const countRows = (await sequelize.query(
      `SELECT COUNT(*)::int AS count FROM purges
       WHERE target_type = 'comment' AND target_id = :id`,
      { replacements: { id }, type: QueryTypes.SELECT }
    )) as Array<{ count: number }>;
    const totalPurges = countRows[0]?.count || 0;
    const commentHidden = totalPurges >= POST_PURGE_THRESHOLD;

    await Comment.update(
      { is_purged: commentHidden },
      { where: { id } }
    );

    try {
      const userCountRows = (await sequelize.query(
        `SELECT COUNT(*)::int AS count FROM purges WHERE target_user_id = :targetUserId`,
        { replacements: { targetUserId }, type: QueryTypes.SELECT }
      )) as Array<{ count: number }>;
      const userTotalPurges = userCountRows[0]?.count || 0;

      const profileUpdate: Record<string, unknown> = {
        purge_count: userTotalPurges,
        updated_at: new Date(),
      };
      if (userTotalPurges >= PROFILE_PURGE_THRESHOLD) {
        profileUpdate.is_ghost = true;
        profileUpdate.is_ghost_mode = true;
        profileUpdate.ghosted_at = new Date();
      }
      await Profile.update(profileUpdate, { where: { id: targetUserId } });
    } catch (profileErr) {
      console.warn('Comment purge: profile counter update skipped:', profileErr);
    }

    res.json({
      purged,
      purges: totalPurges,
      commentHidden,
    });
  } catch (error) {
    console.error('Error handling comment purge:', error);
    res.status(500).json({ error: 'Failed to purge comment' });
  }
});

export default router;
