import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { campaignService } from '../services/campaign/campaign.service';
import { campaignDispatchService } from '../services/campaign/campaignDispatch.service';
import { campaignReconciliationService } from '../services/campaign/campaignReconciliation.service';
import { logger } from '../utils/logger';

/**
 * Extracts and strictly validates tenantId from request context (headers, query, or body).
 */
function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }

  return new Types.ObjectId(authTenantId);
}

function assertAdminRole(req: Request): void {
  const user = (req as any).user;
  if (user && user.role !== 'ADMIN') {
    const error: any = new Error('Forbidden: Action requires ADMIN role');
    error.statusCode = 403;
    throw error;
  }
}

/**
 * POST /api/campaigns
 * Creates a new campaign draft (Admin only)
 */
export const createCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaign = await campaignService.createCampaign({ ...req.body, tenantId });
    res.status(201).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] createCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/campaigns
 * Lists campaigns for a tenant
 */
export const listCampaigns = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const status = req.query.status as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

    const result = await campaignService.listCampaigns(tenantId, { status, limit, offset });
    res.status(200).json({
      success: true,
      total: result.total,
      campaigns: result.campaigns,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] listCampaigns error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/campaigns/:id
 * Retrieves a single campaign by ID (strictly tenant-scoped)
 */
export const getCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    if (!Types.ObjectId.isValid(campaignId)) {
      res.status(400).json({ success: false, error: 'Invalid campaign ID format' });
      return;
    }

    const campaign = await campaignService.getCampaign(tenantId, campaignId);
    res.status(200).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    const status = error.message.includes('not found') ? 404 : 400;
    logger.error('❌ [CampaignController] getCampaign error:', error.message);
    res.status(status).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/validate
 * Validates campaign parameters, audience size, and generates safety preflight score
 */
export const validateCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const campaign = await campaignService.validateCampaign(tenantId, campaignId);
    res.status(200).json({
      success: true,
      campaign,
      safetySummary: campaign.safetySummary,
      safetyScore: campaign.safetyScore,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] validateCampaign error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/preview
 * Generates rendered preview for a small bounded sample (3 contacts) from the audience
 */
export const previewCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const sampleSize = req.body?.sampleSize ? parseInt(req.body.sampleSize, 10) : 3;

    const preview = await campaignService.previewCampaign(tenantId, campaignId, sampleSize);
    res.status(200).json({
      success: true,
      ...preview,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] previewCampaign error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaign/**
 * POST /api/campaigns/:id/test
 * Sends a mandatory test message using the centralized outbound gateway
 */
export const sendTestMessage = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const { testRecipient, customParameters } = req.body;

    if (!testRecipient) {
      res.status(400).json({ success: false, error: 'testRecipient phone number is required' });
      return;
    }

    const result = await campaignService.sendTestMessage(
      tenantId,
      campaignId,
      testRecipient,
      customParameters
    );

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      campaign: result.campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] sendTestMessage error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/send
 * Triggers a campaign: initiates undo grace period or schedules for future dispatch
 */
export const triggerCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const { scheduledAt } = req.body;

    const campaign = await campaignService.triggerCampaign(tenantId, campaignId, { scheduledAt });
    res.status(200).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] triggerCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/reschedule
 * Updates scheduled execution date for a scheduled campaign
 */
export const rescheduleCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const { scheduledAt } = req.body;

    if (!scheduledAt) {
      res.status(400).json({ success: false, error: 'scheduledAt is required for rescheduling' });
      return;
    }

    const campaign = await campaignService.rescheduleCampaign(tenantId, campaignId, scheduledAt);
    res.status(200).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] rescheduleCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/dispatch
 * Advances or executes cursor batch dispatch for an active campaign
 */
export const dispatchCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const batchSize = req.body.batchSize ? parseInt(req.body.batchSize, 10) : undefined;

    const summary = await campaignDispatchService.dispatchCampaign(tenantId, campaignId, batchSize);
    res.status(200).json({
      success: true,
      summary,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] dispatchCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/pause
 * Pauses an active dispatching campaign
 */
export const pauseCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const campaign = await campaignService.pauseCampaign(tenantId, campaignId);
    res.status(200).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] pauseCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/resume
 * Resumes a paused campaign
 */
export const resumeCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const campaign = await campaignService.resumeCampaign(tenantId, campaignId);
    res.status(200).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] resumeCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/cancel
 * Cancels a campaign during grace period or dispatching
 */
export const cancelCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const { reason } = req.body;
    const campaign = await campaignService.cancelCampaign(tenantId, campaignId, reason);
    res.status(200).json({
      success: true,
      campaign,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] cancelCampaign error:', error.message);
    const statusCode = error.statusCode || 400;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/campaigns/:id/recipients
 * Returns paginated recipients for a campaign
 */
export const getCampaignRecipients = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;
    const status = req.query.status as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 100;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

    const result = await campaignService.getCampaignRecipients(tenantId, campaignId, {
      status,
      limit,
      offset,
    });

    res.status(200).json({
      success: true,
      total: result.total,
      recipients: result.recipients,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] getCampaignRecipients error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/campaigns/:id/reconcile
 * Authoritatively recalculates and rebuilds campaign counters from canonical CampaignRecipient records (Admin only).
 */
export const reconcileCampaign = async (req: Request, res: Response): Promise<void> => {
  try {
    assertAdminRole(req);
    const tenantId = extractTenantId(req);
    const campaignId = req.params.id;

    if (!campaignId || !Types.ObjectId.isValid(campaignId)) {
      res.status(400).json({ success: false, error: 'Valid campaign ID is required' });
      return;
    }

    const counters = await campaignReconciliationService.reconcileCampaign(tenantId, campaignId);
    res.status(200).json({
      success: true,
      message: 'Campaign reconciled successfully',
      counters,
    });
  } catch (error: any) {
    logger.error('❌ [CampaignController] reconcileCampaign error:', error.message);
    const statusCode = error.statusCode || (error.message?.includes('not found') ? 404 : 400);
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

