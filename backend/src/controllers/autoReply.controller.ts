import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { autoReplyService } from '../services/autoreply/autoReply.service';
import { logger } from '../utils/logger';

export function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }
  return new Types.ObjectId(authTenantId);
}

/**
 * GET /api/auto-replies
 * List automation rules for the tenant with pagination and filters
 */
export const listRules = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { page, limit, search, enabled, triggerType } = req.query;

    const result = await autoReplyService.listRules(tenantId, {
      page: page ? parseInt(String(page), 10) : 1,
      limit: limit ? parseInt(String(limit), 10) : 20,
      search: search ? String(search) : undefined,
      enabled: enabled !== undefined ? enabled === 'true' : undefined,
      triggerType: triggerType ? (String(triggerType) as any) : undefined,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    logger.error('Failed to list auto-reply rules:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/auto-replies/:id
 * Get single rule details
 */
export const getRule = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid rule ID format' });
      return;
    }

    const rule = await autoReplyService.getRuleById(tenantId, id);
    if (!rule) {
      res.status(404).json({ success: false, error: 'Auto-reply rule not found' });
      return;
    }

    res.status(200).json({ success: true, rule });
  } catch (err: any) {
    logger.error('Failed to get auto-reply rule:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/auto-replies
 * Create new auto-reply rule
 */
export const createRule = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      name,
      description,
      enabled,
      priority,
      triggerType,
      keywords,
      matchType,
      intents,
      businessHoursPolicy,
      timezone,
      workingHours,
      actions,
      cooldownMinutes,
      stopProcessing,
    } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ success: false, error: 'Rule name is required' });
      return;
    }

    if (!triggerType || !['KEYWORD', 'INTENT', 'DEFAULT_FALLBACK'].includes(triggerType)) {
      res.status(400).json({ success: false, error: 'Valid triggerType is required' });
      return;
    }

    if (!actions || typeof actions !== 'object') {
      res.status(400).json({ success: false, error: 'Actions configuration is required' });
      return;
    }

    const rule = await autoReplyService.createRule(tenantId, {
      name: name.trim(),
      description,
      enabled,
      priority,
      triggerType,
      keywords,
      matchType,
      intents,
      businessHoursPolicy,
      timezone,
      workingHours,
      actions,
      cooldownMinutes,
      stopProcessing,
    });

    res.status(201).json({ success: true, rule });
  } catch (err: any) {
    logger.error('Failed to create auto-reply rule:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PUT /api/auto-replies/:id
 * Update existing auto-reply rule
 */
export const updateRule = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid rule ID format' });
      return;
    }

    const rule = await autoReplyService.updateRule(tenantId, id, req.body);
    if (!rule) {
      res.status(404).json({ success: false, error: 'Auto-reply rule not found' });
      return;
    }

    res.status(200).json({ success: true, rule });
  } catch (err: any) {
    logger.error('Failed to update auto-reply rule:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/auto-replies/:id/toggle
 * Toggle enabled state of an auto-reply rule
 */
export const toggleRule = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { enabled } = req.body;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid rule ID format' });
      return;
    }

    if (typeof enabled !== 'boolean') {
      res.status(400).json({ success: false, error: 'Boolean enabled field is required' });
      return;
    }

    const rule = await autoReplyService.toggleRule(tenantId, id, enabled);
    if (!rule) {
      res.status(404).json({ success: false, error: 'Auto-reply rule not found' });
      return;
    }

    res.status(200).json({ success: true, rule });
  } catch (err: any) {
    logger.error('Failed to toggle auto-reply rule:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * DELETE /api/auto-replies/:id
 * Delete an auto-reply rule
 */
export const deleteRule = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid rule ID format' });
      return;
    }

    const deleted = await autoReplyService.deleteRule(tenantId, id);
    if (!deleted) {
      res.status(404).json({ success: false, error: 'Auto-reply rule not found' });
      return;
    }

    res.status(200).json({ success: true, message: 'Auto-reply rule deleted successfully' });
  } catch (err: any) {
    logger.error('Failed to delete auto-reply rule:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/auto-replies/simulate
 * Dry-run simulator: Evaluates inbound text against active rules without sending real messages or mutating DB
 */
export const simulate = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { messageText, classifiedIntent, simulatedDate, contactId } = req.body;

    if (!messageText || typeof messageText !== 'string') {
      res.status(400).json({ success: false, error: 'messageText is required for simulation' });
      return;
    }

    const report = await autoReplyService.simulate({
      tenantId,
      messageText,
      classifiedIntent,
      simulatedDate,
      contactId,
    });

    res.status(200).json({ success: true, report });
  } catch (err: any) {
    logger.error('Failed to simulate auto-reply:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};
