import express from 'express';
import { QueryTypes } from 'sequelize';
import sequelize from '../config/database';
import { TranslationService } from '../services/translationService';
import { supabaseAuth as auth, AuthRequest } from '../middleware/supabaseAuth';
import { assertSafeSqlIdentifier, SAFE_CONTENT_TABLES } from '../utils/sqlSafe';

const router = express.Router();

const TABLE_BY_TYPE: Record<string, string> = {
  post: 'posts',
  comment: 'comments',
  message: 'messages',
  group_message: 'group_messages',
  notification: 'notifications',
  story: 'statuses',
};

async function loadContent(
  sourceType: string,
  sourceId: string
): Promise<{ content: string; claimedLanguage: string } | null> {
  const table = TABLE_BY_TYPE[sourceType];
  if (!table) return null;

  try {
    if (sourceType === 'notification') {
      const rows = await sequelize.query<{
        message?: string;
        title?: string;
        language?: string;
      }>(
        `SELECT message, title, language FROM notifications WHERE id = :id LIMIT 1`,
        { replacements: { id: sourceId }, type: QueryTypes.SELECT }
      );
      const data = rows[0];
      if (!data) return null;
      return {
        content: data.message || data.title || '',
        claimedLanguage: TranslationService.normalizeLang(data.language),
      };
    }

    const safeTable = assertSafeSqlIdentifier(table, SAFE_CONTENT_TABLES, 'table');

    // posts / comments / messages / stories — language column may be missing
    try {
      const rows = await sequelize.query<{ content?: string; language?: string }>(
        `SELECT content, language FROM ${safeTable} WHERE id = :id LIMIT 1`,
        { replacements: { id: sourceId }, type: QueryTypes.SELECT }
      );
      const data = rows[0];
      if (!data) return null;
      return {
        content: data.content || '',
        claimedLanguage: TranslationService.normalizeLang(data.language),
      };
    } catch {
      const rows = await sequelize.query<{ content?: string }>(
        `SELECT content FROM ${safeTable} WHERE id = :id LIMIT 1`,
        { replacements: { id: sourceId }, type: QueryTypes.SELECT }
      );
      const data = rows[0];
      if (!data) return null;
      return { content: data.content || '', claimedLanguage: 'en' };
    }
  } catch (err) {
    console.warn('translate loadContent failed:', err);
    return null;
  }
}

/**
 * POST /api/translate
 * Translate stored content by id.
 * Body: { sourceType, sourceId, targetLanguage }
 */
router.post('/', auth, async (req: AuthRequest, res) => {
  try {
    const { sourceType, sourceId, targetLanguage } = req.body || {};

    if (!sourceType || !sourceId || !targetLanguage) {
      return res.status(400).json({
        error: 'Missing required fields: sourceType, sourceId, targetLanguage',
      });
    }

    if (!TABLE_BY_TYPE[sourceType]) {
      return res.status(400).json({ error: 'Invalid source type' });
    }

    const loaded = await loadContent(sourceType, sourceId);
    if (!loaded) return res.status(404).json({ error: 'Content not found' });

    const { content, claimedLanguage } = loaded;

    if (!content.trim()) {
      return res.json({
        translatedText: content,
        originalLanguage: claimedLanguage,
        skipped: true,
      });
    }

    const target = TranslationService.normalizeLang(targetLanguage);
    const originalLanguage = await TranslationService.resolveSourceLanguage(
      content,
      claimedLanguage
    );

    if (originalLanguage === target) {
      return res.json({
        translatedText: content,
        originalLanguage,
        targetLanguage: target,
        skipped: true,
      });
    }

    const translatedText = await TranslationService.translateContent(
      sourceType,
      sourceId,
      content,
      target,
      originalLanguage
    );

    const unchanged = !translatedText || translatedText.trim() === content.trim();

    res.json({
      translatedText: unchanged ? content : translatedText,
      originalLanguage,
      targetLanguage: target,
      skipped: unchanged,
    });
  } catch (error) {
    console.error('Translation endpoint error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * POST /api/translate/text
 * Translate arbitrary text (ephemeral — still useful for preview).
 * Body: { text, targetLanguage, sourceLanguage? }
 */
router.post('/text', auth, async (req: AuthRequest, res) => {
  try {
    const { text, targetLanguage, sourceLanguage } = req.body || {};
    if (!text || !targetLanguage) {
      return res.status(400).json({ error: 'text and targetLanguage are required' });
    }

    const target = TranslationService.normalizeLang(targetLanguage);
    const originalLanguage = await TranslationService.resolveSourceLanguage(
      String(text),
      sourceLanguage
    );

    if (originalLanguage === target) {
      return res.json({
        translatedText: text,
        originalLanguage,
        targetLanguage: target,
        skipped: true,
      });
    }

    const hashId = Buffer.from(`${originalLanguage}:${target}:${text}`)
      .toString('base64')
      .slice(0, 64);
    const translatedText = await TranslationService.translateContent(
      'text',
      hashId,
      String(text),
      target,
      originalLanguage
    );

    const unchanged =
      !translatedText || translatedText.trim() === String(text).trim();

    res.json({
      translatedText: unchanged ? text : translatedText,
      targetLanguage: target,
      originalLanguage,
      skipped: unchanged,
    });
  } catch (error) {
    console.error('Translate text error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
