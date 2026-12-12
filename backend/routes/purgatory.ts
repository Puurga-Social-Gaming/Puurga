import express from 'express';
import { requireSupabase, requireSupabaseAdmin } from '../config/supabase';
import { supabaseAuth as auth, AuthRequest } from '../middleware/supabaseAuth';
import { PurgatoryEngine } from '../services/survival/purgatory-engine';
import { CreditService } from '../services/creditService';

const router = express.Router();

router.get('/status', auth, async (req: AuthRequest, res) => {
  try {
    const userId = req.user.id;
    const status = (await PurgatoryEngine.getStatus(userId)) || {
      purgatory_status: false,
      purgatory_entered_at: null,
      redemption_progress: 0,
      redemption_requested: false,
      redemption_request_at: null,
      purge_count: 0,
      survival_state: 'SAFE',
      reputation_score: 100,
    };

    const progress = await PurgatoryEngine.calculateRedemptionProgress(userId);

    res.json({ ...status, progressBreakdown: progress });
  } catch (error) {
    console.error('Error fetching purgatory status:', error);
    // Soft-fail so the Purgatory page never crashes the UI
    res.json({
      purgatory_status: false,
      purgatory_entered_at: null,
      redemption_progress: 0,
      redemption_requested: false,
      redemption_request_at: null,
      purge_count: 0,
      survival_state: 'SAFE',
      reputation_score: 100,
      progressBreakdown: {
        timeSurvived: 0,
        dailyLogin: 0,
        profileCompletion: 0,
        emailVerified: 0,
        spectating: 0,
        total: 0,
      },
    });
  }
});

router.post('/request-redemption', auth, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const userId = req.user.id;
    const result = await PurgatoryEngine.requestRedemption(userId);

    if (!result.success) {
      return res.status(400).json(result);
    }

    res.json(result);
  } catch (error) {
    console.error('Error requesting redemption:', error);
    res.status(500).json({ error: 'Failed to request redemption' });
  }
});

router.get('/requests', auth, async (req: AuthRequest, res) => {
  try {
    const userId = req.user.id;
    const { Profile } = await import('../models');
    const profile = await Profile.findByPk(userId, {
      attributes: ['id', 'credits', 'purga_points'],
    });
    const credits = Number((profile as any)?.credits ?? (profile as any)?.purga_points ?? 0);

    // Soft lock: return empty list instead of 403 so the page can load cleanly.
    if (!Number.isFinite(credits) || credits < 100) {
      return res.json([]);
    }

    const requests = await PurgatoryEngine.getPendingRequests();
    res.json(Array.isArray(requests) ? requests : []);
  } catch (error) {
    console.error('Error fetching redemption requests:', error);
    res.json([]);
  }
});

router.post('/approve-request/:id', auth, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const requestId = req.params.id;
    const supporterId = req.user.id;

    const result = await PurgatoryEngine.approveRequest(requestId, supporterId);

    if (!result.success) {
      return res.status(400).json(result);
    }

    res.json(result);
  } catch (error) {
    console.error('Error approving redemption request:', error);
    res.status(500).json({ error: 'Failed to approve redemption request' });
  }
});

router.get('/history', auth, async (req: AuthRequest, res) => {
    const supabaseClient = requireSupabase();
    const supabaseAdminClient = requireSupabaseAdmin();
  try {
    const userId = req.user.id;
    const history = await PurgatoryEngine.getHistory(userId);
    res.json(history);
  } catch (error) {
    console.error('Error fetching purgatory history:', error);
    res.status(500).json({ error: 'Failed to fetch purgatory history' });
  }
});

export default router;
