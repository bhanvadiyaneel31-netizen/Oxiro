import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { followUpService } from '../services/response/followUp.service';
import { logger } from '../utils/logger';

export function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }
  return new Types.ObjectId(authTenantId);
}

/**
 * POST /api/follow-ups
 */
export const createFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      contactId,
      conversationId,
      campaignId,
      responseId,
      assignedAgentId,
      title,
      description,
      dueAt,
      priority,
      type,
      idempotencyKey,
      metadata,
    } = req.body;

    const headerKey = req.headers['idempotency-key'] as string | undefined;
    const effectiveIdempotencyKey = idempotencyKey || headerKey;

    if (!contactId || !title || !dueAt) {
      res.status(400).json({
        success: false,
        error: 'contactId, title, and dueAt are required fields',
      });
      return;
    }

    const followUp = await followUpService.createFollowUp({
      tenantId,
      contactId,
      conversationId,
      campaignId,
      responseId,
      assignedAgentId,
      title,
      description,
      dueAt,
      priority,
      type,
      idempotencyKey: effectiveIdempotencyKey,
      metadata,
    });

    res.status(201).json({ success: true, followUp });
  } catch (err: any) {
    logger.error('Failed to create follow-up:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/follow-ups
 */
export const listFollowUps = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      page,
      limit,
      filter,
      status,
      priority,
      type,
      assignedAgentId,
      contactId,
      responseId,
      search,
      sortBy,
      sortOrder,
    } = req.query;

    const result = await followUpService.listFollowUps(tenantId, {
      page: page ? parseInt(page as string, 10) : undefined,
      limit: limit ? parseInt(limit as string, 10) : undefined,
      filter: filter as any,
      status: status as any,
      priority: priority as any,
      type: type as any,
      assignedAgentId: assignedAgentId as string,
      contactId: contactId as string,
      responseId: responseId as string,
      search: search as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as any,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    logger.error('Failed to list follow-ups:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/follow-ups/stats
 */
export const getFollowUpStats = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const stats = await followUpService.getFollowUpStats(tenantId);
    res.status(200).json({ success: true, stats });
  } catch (err: any) {
    logger.error('Failed to get follow-up stats:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/follow-ups/:id
 */
export const getFollowUpById = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const followUp = await followUpService.getFollowUpById(tenantId, id);
    if (!followUp) {
      res.status(404).json({ success: false, error: 'Follow-up task not found' });
      return;
    }

    res.status(200).json({ success: true, followUp });
  } catch (err: any) {
    logger.error(`Failed to get follow-up ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/follow-ups/:id
 */
export const updateFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { title, description, dueAt, priority, type, assignedAgentId, status } = req.body;

    const updated = await followUpService.updateFollowUp(tenantId, id, {
      title,
      description,
      dueAt,
      priority,
      type,
      assignedAgentId,
      status,
    });

    if (!updated) {
      res.status(404).json({ success: false, error: 'Follow-up task not found' });
      return;
    }

    res.status(200).json({ success: true, followUp: updated });
  } catch (err: any) {
    logger.error(`Failed to update follow-up ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/follow-ups/:id/complete
 */
export const completeFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { notes } = req.body;
    const userId = req.user?.id;

    const completed = await followUpService.completeFollowUp(tenantId, id, userId, notes);
    if (!completed) {
      res.status(404).json({ success: false, error: 'Follow-up task not found' });
      return;
    }

    res.status(200).json({ success: true, followUp: completed });
  } catch (err: any) {
    logger.error(`Failed to complete follow-up ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/follow-ups/:id/snooze
 */
export const snoozeFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { snoozedUntil } = req.body;

    if (!snoozedUntil) {
      res.status(400).json({ success: false, error: 'snoozedUntil is required' });
      return;
    }

    const snoozed = await followUpService.snoozeFollowUp(tenantId, id, snoozedUntil);
    if (!snoozed) {
      res.status(404).json({ success: false, error: 'Follow-up task not found' });
      return;
    }

    res.status(200).json({ success: true, followUp: snoozed });
  } catch (err: any) {
    logger.error(`Failed to snooze follow-up ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/follow-ups/:id/cancel
 */
export const cancelFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { reason } = req.body;

    const cancelled = await followUpService.cancelFollowUp(tenantId, id, reason);
    if (!cancelled) {
      res.status(404).json({ success: false, error: 'Follow-up task not found' });
      return;
    }

    res.status(200).json({ success: true, followUp: cancelled });
  } catch (err: any) {
    logger.error(`Failed to cancel follow-up ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * DELETE /api/follow-ups/:id
 */
export const deleteFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const success = await followUpService.deleteFollowUp(tenantId, id);
    if (!success) {
      res.status(404).json({ success: false, error: 'Follow-up task not found' });
      return;
    }

    res.status(200).json({ success: true, message: 'Follow-up task deleted successfully' });
  } catch (err: any) {
    logger.error(`Failed to delete follow-up ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};
