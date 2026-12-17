import express from 'express';
import { Op, QueryTypes } from 'sequelize';
import bcrypt from 'bcrypt';
import { v4 as uuidv4 } from 'uuid';
import { supabaseAuth } from '../middleware/supabaseAuth';
import { superAdminAuth } from '../middleware/superAdminAuth';
import { logSuperAdminAction } from '../utils/auditLogger';
import {
  CERTIFICATION_TYPES,
  getCertification,
} from '../constants/certifications';
import {
  listCertificationRequests,
  reviewCertificationRequest,
} from './certifications';
import {
  loadCertificationPricing,
  upsertCertificationPricing,
} from '../services/certificationPricing';
import { listGrantedCertifiedUsers } from '../services/certificationRequests';
import { RDC_MOBILE_MONEY_NETWORKS } from '../constants/paymentMethods';
import { ChangelogService } from '../services/changelogService';
import { Profile, User } from '../models';
import sequelize from '../config/database';
import { assertSafeSqlIdentifier, SAFE_COUNT_TABLES } from '../utils/sqlSafe';
import {
  evaluateIdentity,
  logIdentityDecision,
} from '../services/identityValidation';
import { createEmailVerification } from '../services/emailVerificationService';
import { deleteUserAccount } from '../services/accountDeletionService';
import { invalidateAuthCacheForUser } from '../middleware/supabaseAuth';

const router = express.Router();

// Apply auth middleware to all routes in this router
router.use(supabaseAuth);
router.use(superAdminAuth);

/**
 * GET /api/admin/certifications
 * Catalog of certification types + prices for Super Admin UI.
 */
router.get('/certifications', (_req, res) => {
  res.json({ types: CERTIFICATION_TYPES, mobileMoneyNetworks: RDC_MOBILE_MONEY_NETWORKS });
});

/**
 * GET /api/admin/certification-pricing
 */
router.get('/certification-pricing', async (_req: any, res) => {
  try {
    const pricing = await loadCertificationPricing();
    const types = CERTIFICATION_TYPES.map((t) => {
      const p = pricing.find((row) => row.slug === t.slug);
      return {
        ...t,
        price: p?.price_points ?? t.price,
        price_points: p?.price_points ?? t.price,
        price_cdf: p?.price_cdf ?? 0,
        price_usd: p?.price_usd ?? 0,
        enabled: p?.enabled !== false,
      };
    });
    res.json({ pricing: types });
  } catch (error: any) {
    console.error('admin certification-pricing', error);
    res.status(500).json({ error: error.message || 'Failed to load pricing' });
  }
});

/**
 * PUT /api/admin/certification-pricing
 * body: { pricing: [{ slug, price_points, price_cdf, price_usd, enabled }] }
 */
router.put('/certification-pricing', async (req: any, res) => {
  try {
    const rows = Array.isArray(req.body?.pricing) ? req.body.pricing : null;
    if (!rows?.length) {
      return res.status(400).json({ error: 'pricing array required' });
    }
    const allowed = new Set(CERTIFICATION_TYPES.map((t) => t.slug));
    const clean = rows
      .filter((r: any) => allowed.has(r.slug))
      .map((r: any) => ({
        slug: r.slug,
        price_points: Number(r.price_points),
        price_cdf: Number(r.price_cdf),
        price_usd: Number(r.price_usd),
        enabled: r.enabled !== false,
      }));

    const saved = await upsertCertificationPricing(clean, req.user.id);
    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'CERTIFICATION_PRICING_UPDATE',
      details: { count: clean.length },
    }).catch(() => null);

    res.json({ pricing: saved });
  } catch (error: any) {
    if (error?.code === 'CERT_PRICING_MIGRATION_REQUIRED') {
      return res.status(503).json({ error: error.message, code: error.code });
    }
    console.error('admin certification-pricing save', error);
    res.status(500).json({ error: error.message || 'Failed to save pricing' });
  }
});

/**
 * GET /api/admin/certification-requests
 * Pending / filtered certification requests queue.
 */
router.get('/certification-requests', async (req: any, res) => {
  try {
    const status = (req.query.status as string) || undefined;
    const requests = await listCertificationRequests(status);
    res.json({
      requests: requests.map((r: any) => ({
        ...r,
        certification: getCertification(r.certification_slug),
      })),
    });
  } catch (error: any) {
    if (/certification_requests|42P01/i.test(error.message || '')) {
      return res.status(503).json({
        error:
          'Certification requests table missing. Run migration 20260725_certification_requests.sql',
        code: 'CERT_REQUESTS_MIGRATION_REQUIRED',
      });
    }
    console.error('admin certification-requests', error);
    res.status(500).json({ error: error.message || 'Failed to load requests' });
  }
});

/**
 * POST /api/admin/certification-requests/:id/review
 * body: { action: 'approve' | 'reject', admin_note? }
 */
router.post('/certification-requests/:id/review', async (req: any, res) => {
  try {
    const { id } = req.params;
    const action = String(req.body?.action || '').trim();
    const adminNote =
      typeof req.body?.admin_note === 'string' ? req.body.admin_note.trim().slice(0, 500) : undefined;

    if (action !== 'approve' && action !== 'reject') {
      return res.status(400).json({ error: 'action must be approve or reject' });
    }

    const updated = await reviewCertificationRequest({
      requestId: id,
      adminId: req.user.id,
      action,
      adminNote,
    });

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: action === 'approve' ? 'CERTIFICATION_APPROVE' : 'CERTIFICATION_REJECT',
      targetId: updated.user_id,
      details: {
        requestId: id,
        certification_slug: updated.certification_slug,
        admin_note: adminNote || null,
      },
    }).catch(() => null);

    res.json({ request: updated });
  } catch (error: any) {
    const status = error.status || 500;
    if (error?.code === 'CERT_MIGRATION_REQUIRED') {
      return res.status(503).json({
        error: 'Certification columns missing. Run migration 20260725_user_certifications.sql',
        code: 'CERT_MIGRATION_REQUIRED',
      });
    }
    console.error('admin certification review', error);
    res.status(status).json({ error: error.message || 'Failed to review request' });
  }
});

/**
 * GET /api/admin/users
 * Returns paginated list of users with stats.
 */
router.get('/users', async (req: any, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      search = '',
      status = 'all',
      role = 'all',
      startDate,
      endDate,
      minPosts,
      minPurges,
      sortBy = 'created_at',
      sortOrder = 'desc',
    } = req.query;

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(100, Math.max(1, Number(limit) || 10));
    const offset = (pageNum - 1) * limitNum;

    const { Op } = await import('sequelize');
    const where: any = {};
    const andClauses: any[] = [];

    if (search) {
      const isUUID =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          String(search)
        );
      if (isUUID) {
        where.id = search;
      } else {
        andClauses.push({
          [Op.or]: [
            { username: { [Op.iLike]: `%${search}%` } },
            { full_name: { [Op.iLike]: `%${search}%` } },
            { email: { [Op.iLike]: `%${search}%` } },
          ],
        });
      }
    }

    if (status === 'ghosted') where.is_ghost = true;
    else if (status === 'active') {
      where.is_ghost = false;
      where.is_blocked = false;
    } else if (status === 'blocked') where.is_blocked = true;
    else if (status === 'certified') {
      andClauses.push({
        [Op.or]: [
          { logo_certified: true },
          {
            certification_slug: {
              [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }, { [Op.ne]: 'none' }],
            },
          },
        ],
      });
    }

    if (andClauses.length) where[Op.and] = andClauses;

    if (role && role !== 'all') where.role = role;
    if (startDate || endDate) {
      where.created_at = {};
      if (startDate) where.created_at[Op.gte] = startDate;
      if (endDate) where.created_at[Op.lte] = endDate;
    }
    if (minPosts) where.posts_count = { [Op.gte]: Number(minPosts) };
    if (minPurges) where.purges_count = { [Op.gte]: Number(minPurges) };

    const allowedSort = new Set([
      'created_at',
      'updated_at',
      'username',
      'full_name',
      'posts_count',
      'purge_count',
      'purga_points',
      'credits',
    ]);
    const orderCol = allowedSort.has(String(sortBy)) ? String(sortBy) : 'created_at';
    const orderDir = String(sortOrder).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const { rows, count } = await Profile.findAndCountAll({
      where,
      order: [[orderCol, orderDir]],
      limit: limitNum,
      offset,
    });

    res.json({
      users: rows.map((u: any) => u.toJSON()),
      total: count,
      page: pageNum,
      limit: limitNum,
    });
  } catch (error: any) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

/**
 * POST /api/admin/users/:id/reset-password
 * Securely updates password for target user.
 */
router.post('/users/:id/reset-password', async (req: any, res) => {
  try {
    const { id } = req.params;
    const { password } = req.body;

    if (!password || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const user = await User.findByPk(id);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const hashed = await bcrypt.hash(password, 10);
    await user.update({ password: hashed });
    invalidateAuthCacheForUser(id);

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'RESET_PASSWORD',
      targetId: id,
      targetType: 'user',
      details: { message: 'Password reset by Super Admin (Postgres)' },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: 'Password reset successfully' });
  } catch (error: any) {
    console.error('Error resetting password:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

/**
 * POST /api/admin/users
 * Creates a new user account directly via Admin API.
 */
router.post('/users', async (req: any, res) => {
  try {
    const { password, role = 'user', force_identity_accept } = req.body;
    const full_name = String(req.body?.full_name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const username = String(req.body?.username || '').trim().toLowerCase();

    if (!email || !password || !full_name || !username) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    const usernameRegex = /^[a-z0-9._]{4,30}$/;
    if (!usernameRegex.test(username)) {
      return res.status(400).json({
        error: 'Username must be 4-30 characters, lowercase letters, numbers, dots and underscores only',
      });
    }

    const validRoles = ['user', 'admin', 'super_admin', 'moderator', 'business'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }

    const decision = await evaluateIdentity({
      fullName: full_name,
      username,
      email,
      checkEmailDns: true,
    });
    await logIdentityDecision({
      action: 'admin_create_user',
      userId: req.user?.id,
      ip: req.ip,
      decision,
      payload: { username, emailDomain: email.split('@')[1], force: Boolean(force_identity_accept) },
    });

    if (!decision.accepted) {
      return res.status(400).json({
        error: decision.message,
        code: 'IDENTITY_REJECTED',
        level: decision.level,
        suggestion: decision.emailSuggestion || undefined,
      });
    }

    const forceAccept = Boolean(force_identity_accept);
    const needsVerify = decision.requiresVerification && !forceAccept;

    const existing = await Profile.findOne({
      where: { [Op.or]: [{ username }, { email }] },
    });
    if (existing) {
      return res.status(409).json({ error: 'Username or email already exists' });
    }

    const userId = uuidv4();
    const hashedPassword = await bcrypt.hash(password, 10);

    await User.create({
      id: userId,
      name: full_name,
      username,
      email,
      password: hashedPassword,
      role,
      is_private: false,
      hide_from_suggestions: false,
      message_requests: 'everyone',
      show_read_receipts: true,
      show_online_status: true,
      comment_privacy: 'everyone',
      story_privacy: 'everyone',
      is_blocked: false,
    } as any);

    await Profile.create({
      id: userId,
      email,
      full_name,
      username,
      role,
      is_private: false,
      hide_from_suggestions: false,
      message_requests: 'everyone',
      show_read_receipts: true,
      show_online_status: true,
      comment_privacy: 'everyone',
      story_privacy: 'everyone',
      is_blocked: false,
      email_verified: !needsVerify,
      identity_status: needsVerify ? 'pending' : 'accept',
    } as any);

    let otpMeta: { expiresAt?: string } = {};
    if (needsVerify) {
      const otp = await createEmailVerification(userId, email);
      otpMeta = { expiresAt: otp.expiresAt };
    }

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'CREATE_USER',
      targetId: userId,
      targetType: 'user',
      details: {
        email,
        username,
        role,
        identity_level: decision.level,
        force_identity_accept: forceAccept,
        needs_verification: needsVerify,
      },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({
      success: true,
      message: needsVerify
        ? 'User created — email verification required'
        : 'User created successfully',
      requiresVerification: needsVerify,
      ...otpMeta,
      user: {
        id: userId,
        email,
        username,
        role,
        email_verified: !needsVerify,
        identity_status: needsVerify ? 'pending' : 'accept',
      },
    });
  } catch (error: any) {
    console.error('Error creating user:', error);
    res.status(500).json({ error: error.message || 'Failed to create user' });
  }
});

/**
 * PUT /api/admin/users/:id
 * Update user info (status, role, profile data).
 */
router.put('/users/:id', async (req: any, res) => {
  try {
    console.log('🔧 PUT /users/:id called');
    console.log('🔧 Params:', req.params);
    console.log('🔧 Body:', req.body);
    console.log('🔧 User:', req.user);
    
    const { id } = req.params;
    const {
      role,
      is_ghost,
      is_blocked,
      bio,
      certification_slug,
      logo_certified,
      force_identity_accept,
    } = req.body;

    const full_name =
      req.body.full_name !== undefined ? String(req.body.full_name).trim() : undefined;
    const username =
      req.body.username !== undefined
        ? String(req.body.username).trim().toLowerCase()
        : undefined;
    const email =
      req.body.email !== undefined
        ? String(req.body.email).trim().toLowerCase()
        : undefined;

    if (
      (full_name !== undefined && full_name !== '') ||
      (username !== undefined && username !== '') ||
      (email !== undefined && email !== '')
    ) {
      const decision = await evaluateIdentity({
        fullName: full_name || undefined,
        username: username || undefined,
        email: email || undefined,
        checkEmailDns: Boolean(email),
      });
      await logIdentityDecision({
        action: 'admin_update_user',
        userId: id,
        ip: req.ip,
        decision,
        payload: {
          adminId: req.user?.id,
          force: Boolean(force_identity_accept),
          changed: {
            fullName: full_name !== undefined,
            username: username !== undefined,
            email: email !== undefined,
          },
        },
      });
      if (!decision.accepted) {
        return res.status(400).json({
          error: decision.message,
          code: 'IDENTITY_REJECTED',
          level: decision.level,
          suggestion: decision.emailSuggestion || undefined,
        });
      }
      if (decision.requiresVerification && !force_identity_accept) {
        // Name/username orange: refuse unless admin forces accept
        const nameField = decision.fields.find(
          (f) =>
            (f.field === 'full_name' || f.field === 'username') && f.level === 'verify'
        );
        if (nameField && !email) {
          return res.status(400).json({
            error:
              nameField.message ||
              'Identité inhabituelle — utilisez force_identity_accept pour forcer.',
            code: 'IDENTITY_VERIFY',
            level: 'verify',
          });
        }
      }
    }

    const updateData: any = {};
    let authUpdateNeeded = false;
    let emailNeedsOtp = false;

    if (email !== undefined) {
      updateData.email = email;
      authUpdateNeeded = true;
      if (!force_identity_accept) {
        emailNeedsOtp = true;
        updateData.email_verified = false;
        updateData.identity_status = 'pending';
      } else {
        updateData.email_verified = true;
        updateData.identity_status = 'accept';
      }
    }

    if (username !== undefined) {
      if (!/^[a-z0-9._]{4,30}$/.test(username)) {
        return res.status(400).json({
          error: 'Username must be 4-30 characters, lowercase letters, numbers, dots and underscores only',
        });
      }
      updateData.username = username;
      authUpdateNeeded = true;
    }

    if (full_name !== undefined) {
      updateData.full_name = full_name;
      authUpdateNeeded = true;
    }

    if (role !== undefined) updateData.role = role;
    if (is_ghost !== undefined) {
      updateData.is_ghost = is_ghost;
      if (is_ghost) {
        updateData.ghosted_at = new Date().toISOString();
      } else {
        updateData.ghosted_at = null;
      }
    }
    if (is_blocked !== undefined) {
      updateData.is_blocked = Boolean(is_blocked);
    }
    if (bio !== undefined) updateData.bio = bio;

    // Certifications (Super Admin grant / revoke)
    const allowedChecks = ['blue', 'gold', 'business', 'elite'];
    if (certification_slug !== undefined) {
      if (certification_slug === null || certification_slug === '' || certification_slug === 'none') {
        updateData.certification_slug = null;
      } else if (allowedChecks.includes(String(certification_slug))) {
        updateData.certification_slug = certification_slug;
      } else {
        return res.status(400).json({ error: 'Invalid certification_slug' });
      }
    }
    if (logo_certified !== undefined) {
      updateData.logo_certified = Boolean(logo_certified);
    }
    // Note: certified_at / certified_by columns are not in local Postgres schema —
    // grant via certification_slug + logo_certified only.
    
    updateData.updated_at = new Date();

    // Sync local users table (Postgres) — never Supabase Auth
    if (authUpdateNeeded) {
      const userPatch: Record<string, unknown> = {};
      if (updateData.email !== undefined) userPatch.email = updateData.email;
      if (updateData.username !== undefined) userPatch.username = updateData.username;
      if (updateData.full_name !== undefined) userPatch.name = updateData.full_name;
      if (updateData.role !== undefined) userPatch.role = updateData.role;
      if (updateData.is_blocked !== undefined) userPatch.is_blocked = updateData.is_blocked;
      if (Object.keys(userPatch).length) {
        await User.update(userPatch as any, { where: { id } });
      }
    }

    let profileError: any = null;
    try {
      const [count] = await Profile.update(updateData as any, { where: { id } });
      if (!count) {
        profileError = { message: 'Profile not found' };
      }
    } catch (e: any) {
      profileError = e;
    }

    invalidateAuthCacheForUser(id);

    if (profileError && /certification_slug|logo_certified|certified_at|certified_by|42703/i.test(profileError.message || '')) {
      return res.status(503).json({
        error: 'Certification columns missing. Run migration 20260725_user_certifications.sql',
        code: 'CERT_MIGRATION_REQUIRED',
        details: profileError.message,
      });
    }

    if (profileError) {
      console.error('Profile update error:', profileError);
      throw profileError;
    }

    let otpMeta: { requiresVerification?: boolean; expiresAt?: string } = {};
    if (emailNeedsOtp && email) {
      const otp = await createEmailVerification(id, email);
      otpMeta = { requiresVerification: true, expiresAt: otp.expiresAt };
    }

    // Log the action
    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'UPDATE_USER',
      targetId: id,
      targetType: 'user',
      details: {
        updatedFields: Object.keys(updateData),
        force_identity_accept: Boolean(force_identity_accept),
        email_needs_otp: emailNeedsOtp,
      },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({
      success: true,
      message: emailNeedsOtp
        ? 'User updated — email verification required'
        : 'User updated successfully',
      ...otpMeta,
    });
  } catch (error: any) {
    console.error('❌ Error updating user:', error);
    console.error('❌ Error stack:', error.stack);
    console.error('❌ Error details:', {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint
    });
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

/**
 * POST /api/admin/users/:id/warn
 * Send an official admin warning notification to a user.
 */
router.post('/users/:id/warn', async (req: any, res) => {
  try {
    const { id } = req.params;
    const message =
      (typeof req.body?.message === 'string' && req.body.message.trim()) ||
      'You have received an official warning from Puurga Super Admin. Please review the community guidelines.';

    const profile = await Profile.findByPk(id, { attributes: ['id', 'username'] });
    if (!profile) {
      return res.status(404).json({ error: 'User not found' });
    }

    const { NotificationService } = await import('../services/notificationService');
    await NotificationService.securityAlert(id, message, {
      source: 'super_admin',
      kind: 'admin_warning',
      adminId: req.user.id,
    });

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'WARN_USER',
      targetId: id,
      targetType: 'user',
      details: { message, username: profile.username },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({ success: true, message: 'Warning sent' });
  } catch (error: any) {
    console.error('Warn user error:', error);
    res.status(500).json({ error: error.message || 'Failed to warn user' });
  }
});

/**
 * PUT /api/admin/users/:id/toggle-block
 * Toggle is_blocked on a user profile.
 */
router.put('/users/:id/toggle-block', async (req: any, res) => {
  try {
    const { id } = req.params;
    const profile = await Profile.findByPk(id, {
      attributes: ['id', 'is_blocked', 'username'],
    });
    if (!profile) {
      return res.status(404).json({ error: 'User not found' });
    }

    const nextBlocked = !Boolean(profile.is_blocked);
    await profile.update({ is_blocked: nextBlocked, updated_at: new Date() } as any);
    await User.update({ is_blocked: nextBlocked } as any, { where: { id } });
    invalidateAuthCacheForUser(id);

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: nextBlocked ? 'BLOCK_USER' : 'UNBLOCK_USER',
      targetId: id,
      targetType: 'user',
      details: { username: profile.username, is_blocked: nextBlocked },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({ success: true, is_blocked: nextBlocked });
  } catch (error: any) {
    console.error('Toggle block error:', error);
    res.status(500).json({ error: error.message || 'Failed to toggle block' });
  }
});

/**
 * POST /api/admin/users/bulk-update
 * Updates multiple users at once.
 */
router.post('/users/bulk-update', async (req: any, res) => {
  try {
    const { ids, updates } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Valid user IDs array required' });
    }

    const { is_ghost, role, is_blocked } = updates || {};
    const finalUpdates: any = { updated_at: new Date() };
    
    if (is_ghost !== undefined) {
      finalUpdates.is_ghost = is_ghost;
      finalUpdates.ghosted_at = is_ghost ? new Date() : null;
    }
    if (role !== undefined) finalUpdates.role = role;
    if (is_blocked !== undefined) finalUpdates.is_blocked = Boolean(is_blocked);

    await Profile.update(finalUpdates, { where: { id: { [Op.in]: ids } } });
    const userPatch: any = {};
    if (role !== undefined) userPatch.role = role;
    if (is_blocked !== undefined) userPatch.is_blocked = Boolean(is_blocked);
    if (Object.keys(userPatch).length) {
      await User.update(userPatch, { where: { id: { [Op.in]: ids } } });
    }
    for (const uid of ids) invalidateAuthCacheForUser(String(uid));

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'BULK_UPDATE_USERS',
      targetId: 'multiple',
      targetType: 'user',
      details: { count: ids.length, fields: Object.keys(finalUpdates), userIds: ids },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: `Updated ${ids.length} users successfully` });
  } catch (error: any) {
    console.error('Bulk update error:', error);
    res.status(500).json({ error: error.message || 'Bulk update failed' });
  }
});

/**
 * POST /api/admin/users/bulk-reset-password
 * Resets passwords for multiple users.
 */
router.post('/users/bulk-reset-password', async (req: any, res) => {
  try {
    const { ids, password } = req.body;
    if (!Array.isArray(ids) || !password || password.length < 6) {
      return res.status(400).json({ error: 'Valid IDs and secure password required' });
    }

    const hashed = await bcrypt.hash(password, 10);
    const [successCount] = await User.update(
      { password: hashed } as any,
      { where: { id: { [Op.in]: ids } } }
    );
    for (const uid of ids) invalidateAuthCacheForUser(String(uid));
    const failureCount = Math.max(0, ids.length - Number(successCount || 0));

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'BULK_RESET_PASSWORD',
      targetId: 'multiple',
      targetType: 'user',
      details: { count: ids.length, successCount, failureCount },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ 
      success: failureCount === 0, 
      message: `Reset passwords for ${successCount} users. ${failureCount} failed.`,
      failures: [],
    });
  } catch (error: any) {
    console.error('Bulk password reset error:', error);
    res.status(500).json({ error: error.message || 'Bulk password reset failed' });
  }
});

/**
 * POST /api/admin/users/bulk-delete
 * Permanently deletes multiple users.
 */
router.post('/users/bulk-delete', async (req: any, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Valid user IDs array required' });
    }

    const protectedRows = await Profile.findAll({
      where: {
        id: { [Op.in]: ids },
        role: { [Op.in]: ['super_admin', 'superadmin'] },
      },
      attributes: ['id'],
    });
    if (protectedRows.length) {
      return res.status(403).json({ error: 'Cannot delete superadmin accounts' });
    }

    let deleted = 0;
    for (const id of ids) {
      await deleteUserAccount(String(id));
      invalidateAuthCacheForUser(String(id));
      deleted += 1;
    }

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'BULK_DELETE_USERS',
      targetId: 'multiple',
      targetType: 'user',
      details: { count: deleted, userIds: ids },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: `Permanently deleted ${deleted} users` });
  } catch (error: any) {
    console.error('Bulk delete error:', error);
    res.status(500).json({ error: error.message || 'Bulk deletion failed' });
  }
});

/**
 * DELETE /api/admin/users/:id
 * Permanently deletes a user from the system.
 */
router.delete('/users/:id', async (req: any, res) => {
  try {
    const { id } = req.params;

    const targetUser = await Profile.findByPk(id, {
      attributes: ['id', 'role', 'full_name', 'username'],
    });
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (targetUser.role === 'super_admin' || targetUser.role === 'superadmin') {
      return res.status(403).json({ 
        error: 'Cannot delete superadmin account',
        message: 'Superadmin accounts cannot be deleted for security reasons.'
      });
    }

    await deleteUserAccount(id);
    invalidateAuthCacheForUser(id);

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'DELETE_USER',
      targetId: id,
      targetType: 'user',
      details: { deletedUserId: id, username: targetUser.username },
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: 'User permanently deleted' });
  } catch (error: any) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: error.message || 'Failed to delete user' });
  }
});

/**
 * GET /api/admin/changelog
 * Changelog entries (newest first).
 */
router.get('/changelog', async (_req: any, res) => {
  try {
    const entries = await ChangelogService.listEntries(100);
    res.json({ entries });
  } catch (error: any) {
    console.error('admin changelog list', error);
    res.status(500).json({ error: error.message || 'Failed to load changelog' });
  }
});

/**
 * POST /api/admin/changelog
 * Create a changelog entry and notify every user.
 * body: { title, message?, kind?: 'added'|'fixed'|'changed'|'improved', route?, version? }
 * `route` is the in-app path users are sent to when they click the notification.
 */
router.post('/changelog', async (req: any, res) => {
  try {
    const { title, message, kind, route, version } = req.body || {};
    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({ error: 'title is required' });
    }

    const result = await ChangelogService.createEntry({
      title,
      message,
      kind,
      route,
      version,
      createdBy: req.user.id,
    });

    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'CHANGELOG_ENTRY_CREATE',
      details: { entryId: result.entry.id, title: result.entry.title, notified: result.notified },
    }).catch(() => null);

    res.status(201).json(result);
  } catch (error: any) {
    console.error('admin changelog create', error);
    res.status(500).json({ error: error.message || 'Failed to create changelog entry' });
  }
});

/**
 * DELETE /api/admin/changelog/:id
 * Remove a changelog entry (and its notifications) everywhere.
 */
router.delete('/changelog/:id', async (req: any, res) => {
  try {
    await ChangelogService.deleteEntry(req.params.id);
    await logSuperAdminAction({
      superadminId: req.user.id,
      action: 'CHANGELOG_ENTRY_DELETE',
      details: { entryId: req.params.id },
    }).catch(() => null);
    res.json({ success: true });
  } catch (error: any) {
    console.error('admin changelog delete', error);
    res.status(500).json({ error: error.message || 'Failed to delete changelog entry' });
  }
});

/**
 * GET /api/admin/certified-users
 * Roster of users who already hold a certification badge.
 */
router.get('/certified-users', async (_req: any, res) => {
  try {
    const users = await listGrantedCertifiedUsers(200);
    res.json({ users, total: users.length });
  } catch (error: any) {
    console.error('admin certified-users', error);
    res.status(500).json({ error: error.message || 'Failed to load certified users' });
  }
});

/**
 * GET /api/admin/logs
 * Returns recent audit logs for the Super Admin dashboard.
 */
router.get('/logs', async (req: any, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const offset = (page - 1) * limit;

    const [countRow] = await sequelize.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM superadmin_audit_logs`,
      { type: QueryTypes.SELECT }
    );
    const logs = await sequelize.query(
      `SELECT
         l.*,
         json_build_object(
           'username', p.username,
           'full_name', p.full_name,
           'avatar_url', p.avatar_url
         ) AS profiles
       FROM superadmin_audit_logs l
       LEFT JOIN profiles p ON p.id = l.superadmin_id
       ORDER BY l.created_at DESC
       LIMIT :limit OFFSET :offset`,
      { replacements: { limit, offset }, type: QueryTypes.SELECT }
    );

    res.json({
      logs,
      total: Number(countRow?.count || 0),
      page,
      limit,
    });
  } catch (error: any) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

/**
 * GET /api/admin/error-logs
 * Returns system error logs for the dashboard.
 */
router.get('/error-logs', async (req: any, res) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const offset = (page - 1) * limit;

    const [countRow] = await sequelize.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM system_error_logs`,
      { type: QueryTypes.SELECT }
    );
    const logs = await sequelize.query(
      `SELECT
         e.id,
         e.level,
         e.message,
         COALESCE(e.stack_trace, '') AS stack,
         COALESCE(e.route, '') AS path,
         e.user_id,
         e.created_at,
         json_build_object('username', p.username) AS profiles
       FROM system_error_logs e
       LEFT JOIN profiles p ON p.id = e.user_id
       ORDER BY e.created_at DESC
       LIMIT :limit OFFSET :offset`,
      { replacements: { limit, offset }, type: QueryTypes.SELECT }
    );

    res.json({
      logs,
      total: Number(countRow?.count || 0),
      page,
      limit,
    });
  } catch (error: any) {
    console.error('Error fetching system logs:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

/**
 * GET /api/admin/stats
 * Returns high-level system metrics.
 */
router.get('/stats', async (_req: any, res) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayIso = today.toISOString();
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

    const soft = async (sql: string, replacements: Record<string, unknown> = {}) => {
      try {
        const [row] = await sequelize.query<{ count: string }>(sql, {
          replacements,
          type: QueryTypes.SELECT,
        });
        return Number(row?.count || 0);
      } catch {
        return 0;
      }
    };

    const [totalUsers, activeUsers, totalPosts, totalPurges, newUsersToday, certifiedUsers] =
      await Promise.all([
        soft(`SELECT COUNT(*)::text AS count FROM profiles`),
        soft(`SELECT COUNT(*)::text AS count FROM profiles WHERE COALESCE(is_ghost, false) = false`),
        soft(`SELECT COUNT(*)::text AS count FROM posts`),
        soft(`SELECT COUNT(*)::text AS count FROM post_purges`),
        soft(`SELECT COUNT(*)::text AS count FROM profiles WHERE created_at >= :today`, {
          today: todayIso,
        }),
        soft(
          `SELECT COUNT(*)::text AS count FROM profiles
           WHERE logo_certified = TRUE
              OR (certification_slug IS NOT NULL AND certification_slug NOT IN ('', 'none'))`
        ),
      ]);

    let recentPosts: { created_at: string }[] = [];
    try {
      recentPosts = await sequelize.query<{ created_at: string }>(
        `SELECT created_at FROM posts WHERE created_at >= :since`,
        { replacements: { since: sevenDaysAgo.toISOString() }, type: QueryTypes.SELECT }
      );
    } catch {
      recentPosts = [];
    }

    const postsPerDay = new Array(7)
      .fill(0)
      .map((_, i) => {
        const date = new Date();
        date.setDate(date.getDate() - i);
        const dateStr = date.toISOString().split('T')[0];
        const count = recentPosts.filter((p) => String(p.created_at).startsWith(dateStr)).length;
        return { date: dateStr, count };
      })
      .reverse();

    res.json({
      totalUsers,
      activeUsers,
      totalPosts,
      totalPurges,
      newUsersToday,
      certifiedUsers,
      postsPerDay,
      health: 'healthy',
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error('Error fetching admin stats:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

/** Soft count helper — returns 0 if table/column missing. Table must be allowlisted. */
async function softCount(table: string, whereSql = ''): Promise<number> {
  try {
    const safeTable = assertSafeSqlIdentifier(table, SAFE_COUNT_TABLES, 'table');
    // whereSql is only ever a hardcoded constant from this file — never user input
    if (whereSql && /;|--|\/\*|\b(union|insert|update|delete|drop)\b/i.test(whereSql)) {
      return 0;
    }
    const [row] = await sequelize.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM ${safeTable} ${whereSql}`,
      { type: QueryTypes.SELECT }
    );
    return Number(row?.count || 0);
  } catch {
    return 0;
  }
}

function dayKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return String(iso).slice(0, 10);
}

function emptySeries(days: number): { date: string; label: string; users: number; posts: number; comments: number; messages: number; purges: number; reactions: number }[] {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const date = d.toISOString().slice(0, 10);
    out.push({
      date,
      label: d.toLocaleDateString('en', { month: 'short', day: 'numeric' }),
      users: 0,
      posts: 0,
      comments: 0,
      messages: 0,
      purges: 0,
      reactions: 0,
    });
  }
  return out;
}

function bump(map: Record<string, number>, key: string | null, n = 1) {
  if (!key) return;
  map[key] = (map[key] || 0) + n;
}

function toSortedPie(map: Record<string, number>, limit = 12) {
  return Object.entries(map)
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}

async function softSelect<T = any>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> {
  try {
    return (await sequelize.query(sql, {
      replacements,
      type: QueryTypes.SELECT,
    })) as T[];
  } catch {
    return [];
  }
}

/**
 * GET /api/admin/analytics?range=7d|30d|90d
 * Full platform analytics for Super Admin (Postgres, soft-fail missing tables).
 */
router.get('/analytics', async (req: any, res) => {
  try {
    const rangeParam = String(req.query.range || '30d');
    const days = rangeParam === '7d' ? 7 : rangeParam === '90d' ? 90 : 30;
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    since.setDate(since.getDate() - (days - 1));
    const sinceIso = since.toISOString();

    const [
      totalUsers,
      activeUsers,
      ghostUsers,
      premiumUsers,
      certifiedUsers,
      totalPosts,
      totalComments,
      totalReactions,
      totalPurges,
      totalMessages,
      totalConversations,
      totalGroups,
      totalGroupMessages,
      gameSessions,
      gameChallenges,
      matchesMade,
      queueSize,
      creditTx,
    ] = await Promise.all([
      softCount('profiles'),
      softCount('profiles', 'WHERE COALESCE(is_ghost, false) = false'),
      softCount('profiles', 'WHERE is_ghost = true'),
      softCount('profiles', 'WHERE is_premium = true'),
      softCount(
        'profiles',
        `WHERE logo_certified = TRUE
            OR (certification_slug IS NOT NULL AND certification_slug NOT IN ('', 'none'))`
      ),
      softCount('posts'),
      softCount('comments'),
      softCount('reactions'),
      softCount('post_purges'),
      softCount('messages'),
      softCount('conversations'),
      softCount('groups'),
      softCount('group_messages'),
      softCount('game_sessions'),
      softCount('game_challenges'),
      softCount('matches'),
      softCount('matchmaking_queue'),
      softCount('credit_transactions'),
    ]);

    let profiles = await softSelect(
      `SELECT id, created_at, location, country, gender, language, relationship, role,
              is_ghost, is_premium, posts_count, username, full_name, avatar_url
       FROM profiles
       ORDER BY created_at DESC
       LIMIT 5000`
    );
    if (!profiles.length) {
      profiles = await softSelect(
        `SELECT id, created_at, location, language, relationship, role,
                is_ghost, posts_count, username, full_name, avatar_url
         FROM profiles
         ORDER BY created_at DESC
         LIMIT 5000`
      );
    }

    const byCountry: Record<string, number> = {};
    const byGender: Record<string, number> = {};
    const byLanguage: Record<string, number> = {};
    const byRelationship: Record<string, number> = {};
    const byRole: Record<string, number> = {};
    const usersByDay: Record<string, number> = {};

    for (const p of profiles) {
      const country =
        (typeof p.country === 'string' && p.country.trim()) ||
        (typeof p.location === 'string' && p.location.trim()) ||
        'Unknown';
      bump(byCountry, country);
      bump(byGender, (typeof p.gender === 'string' && p.gender.trim()) || 'Not set');
      bump(byLanguage, (p.language && String(p.language).trim()) || 'Unknown');
      bump(byRelationship, (p.relationship && String(p.relationship).trim()) || 'Not set');
      bump(byRole, (p.role && String(p.role).trim()) || 'user');
      const dk = dayKey(p.created_at);
      if (dk && dk >= sinceIso.slice(0, 10)) bump(usersByDay, dk);
    }

    const [postsRows, commentsRows, messagesRows, purgesRows, reactionsRows, challengesRows, sessionsRows] =
      await Promise.all([
        softSelect(
          `SELECT id, created_at, user_id FROM posts WHERE created_at >= :since LIMIT 10000`,
          { since: sinceIso }
        ),
        softSelect(
          `SELECT id, created_at, post_id FROM comments WHERE created_at >= :since LIMIT 10000`,
          { since: sinceIso }
        ),
        softSelect(
          `SELECT id, created_at FROM messages WHERE created_at >= :since LIMIT 10000`,
          { since: sinceIso }
        ),
        softSelect(
          `SELECT id, created_at, post_id FROM post_purges WHERE created_at >= :since LIMIT 10000`,
          { since: sinceIso }
        ),
        softSelect(
          `SELECT id, created_at, post_id FROM reactions WHERE created_at >= :since LIMIT 10000`,
          { since: sinceIso }
        ),
        softSelect(
          `SELECT id, game_id, game_title, status, created_at, stake FROM game_challenges LIMIT 2000`
        ),
        softSelect(`SELECT id, game_id, status, created_at FROM game_sessions LIMIT 2000`),
      ]);

    const series = emptySeries(days);
    const seriesIndex = new Map(series.map((s, i) => [s.date, i]));
    const applySeries = (rows: any[] | null | undefined, field: keyof (typeof series)[0]) => {
      if (!Array.isArray(rows)) return;
      for (const row of rows) {
        const dk = dayKey(row.created_at);
        if (!dk || !seriesIndex.has(dk)) continue;
        const idx = seriesIndex.get(dk)!;
        (series[idx] as any)[field] = ((series[idx] as any)[field] || 0) + 1;
      }
    };

    for (const s of series) s.users = usersByDay[s.date] || 0;
    applySeries(postsRows, 'posts');
    applySeries(commentsRows, 'comments');
    applySeries(messagesRows, 'messages');
    applySeries(purgesRows, 'purges');
    applySeries(reactionsRows, 'reactions');

    const topPosters = [...profiles]
      .sort((a, b) => (b.posts_count || 0) - (a.posts_count || 0))
      .slice(0, 8)
      .map((p) => ({
        id: p.id,
        username: p.username,
        full_name: p.full_name,
        avatar_url: p.avatar_url,
        posts_count: p.posts_count || 0,
      }));

    const commentsByPost: Record<string, number> = {};
    const reactionsByPost: Record<string, number> = {};
    const purgesByPost: Record<string, number> = {};
    commentsRows.forEach((c: any) => bump(commentsByPost, c.post_id));
    reactionsRows.forEach((r: any) => bump(reactionsByPost, r.post_id));
    purgesRows.forEach((p: any) => bump(purgesByPost, p.post_id));

    const postsInRange = postsRows.length;
    const commentsInRange = commentsRows.length;
    const reactionsInRange = reactionsRows.length;
    const purgesInRange = purgesRows.length;

    const engagement = {
      avgCommentsPerPost: postsInRange ? +(commentsInRange / postsInRange).toFixed(2) : 0,
      avgReactionsPerPost: postsInRange ? +(reactionsInRange / postsInRange).toFixed(2) : 0,
      purgeRate: postsInRange ? +((purgesInRange / postsInRange) * 100).toFixed(1) : 0,
      postsInRange,
      commentsInRange,
      reactionsInRange,
      purgesInRange,
      mostCommentedPosts: toSortedPie(commentsByPost, 5).map((x) => ({
        postId: x.name,
        comments: x.value,
      })),
      mostPurgedPosts: toSortedPie(purgesByPost, 5).map((x) => ({
        postId: x.name,
        purges: x.value,
      })),
    };

    const byGame: Record<string, number> = {};
    const challengeStatus: Record<string, number> = {};
    for (const c of challengesRows as any[]) {
      bump(byGame, c.game_title || c.game_id || 'Unknown game');
      bump(challengeStatus, c.status || 'unknown');
    }
    for (const s of sessionsRows as any[]) {
      bump(byGame, s.game_id || 'Unknown game');
    }

    const pageActivity = [
      { page: 'Home / Feed', metric: 'Posts', value: totalPosts },
      { page: 'Comments', metric: 'Comments', value: totalComments },
      { page: 'Messages', metric: 'DMs', value: totalMessages },
      { page: 'Groups', metric: 'Groups', value: totalGroups },
      { page: 'Group Chat', metric: 'Messages', value: totalGroupMessages },
      { page: 'Games', metric: 'Sessions', value: gameSessions },
      { page: 'Challenges', metric: 'Challenges', value: gameChallenges },
      { page: 'Matchmaking', metric: 'Matches', value: matchesMade },
      { page: 'Credits', metric: 'Transactions', value: creditTx },
      { page: 'Purges', metric: 'Purges', value: totalPurges },
      { page: 'Certified', metric: 'Users', value: certifiedUsers },
    ].sort((a, b) => b.value - a.value);

    res.json({
      range: rangeParam,
      days,
      generatedAt: new Date().toISOString(),
      overview: {
        totalUsers,
        activeUsers,
        ghostUsers,
        premiumUsers,
        certifiedUsers,
        totalPosts,
        totalComments,
        totalReactions,
        totalPurges,
        totalMessages,
        totalConversations,
        totalGroups,
        totalGroupMessages,
        gameSessions,
        gameChallenges,
        matchesMade,
        queueSize,
        creditTx,
        newUsersInRange: Object.values(usersByDay).reduce((a, b) => a + b, 0),
      },
      series,
      demographics: {
        byCountry: toSortedPie(byCountry),
        byGender: toSortedPie(byGender),
        byLanguage: toSortedPie(byLanguage),
        byRelationship: toSortedPie(byRelationship),
        byRole: toSortedPie(byRole),
      },
      engagement,
      topPosters,
      games: {
        sessions: gameSessions,
        challenges: gameChallenges,
        matches: matchesMade,
        queueSize,
        byGame: toSortedPie(byGame),
        challengeStatus: toSortedPie(challengeStatus),
      },
      pageActivity,
    });
  } catch (error: any) {
    console.error('Error fetching admin analytics:', error);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

export default router;
