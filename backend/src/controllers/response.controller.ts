import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { responseService } from '../services/response/response.service';
import { logger } from '../utils/logger';

export function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }
  return new Types.ObjectId(authTenantId);
}

/**
 * GET /api/responses
 */
export const listResponses = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      page,
      limit,
      status,
      intent,
      sentiment,
      campaignId,
      assignedAgentId,
      search,
      startDate,
      endDate,
      sortBy,
      sortOrder,
    } = req.query;

    const result = await responseService.listResponses(tenantId, {
      page: page ? parseInt(page as string, 10) : undefined,
      limit: limit ? parseInt(limit as string, 10) : undefined,
      status: status as any,
      intent: intent as any,
      sentiment: sentiment as any,
      campaignId: campaignId as string,
      assignedAgentId: assignedAgentId as string,
      search: search as string,
      startDate: startDate as string,
      endDate: endDate as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as any,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    logger.error('Failed to list responses:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/responses/stats
 */
export const getResponseStats = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const stats = await responseService.getResponseStats(tenantId);
    res.status(200).json({ success: true, stats });
  } catch (err: any) {
    logger.error('Failed to get response stats:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/responses/:id
 */
export const getResponseById = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const response = await responseService.getResponseById(tenantId, id);
    if (!response) {
      res.status(404).json({ success: false, error: 'Response record not found' });
      return;
    }

    res.status(200).json({ success: true, response });
  } catch (err: any) {
    logger.error(`Failed to get response ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/responses/:id
 */
export const updateResponse = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { status, assignedAgentId, followUpId, intent, sentiment, metadata } = req.body;

    const updated = await responseService.updateResponse(tenantId, id, {
      status,
      assignedAgentId,
      followUpId,
      intent,
      sentiment,
      metadata,
    });

    if (!updated) {
      res.status(404).json({ success: false, error: 'Response record not found' });
      return;
    }

    res.status(200).json({ success: true, response: updated });
  } catch (err: any) {
    logger.error(`Failed to update response ${req.params.id}:`, err);
    res.status(400).json({ success: false, error: err.message });
  }
};
