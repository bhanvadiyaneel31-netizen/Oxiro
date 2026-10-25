import { Request, Response } from 'express';
import { analyticsService, AnalyticsPreset } from '../services/analytics/analytics.service';
import { getAuthenticatedTenantId } from '../middleware/auth.middleware';
import { logger } from '../utils/logger';

/**
 * Extracts and normalizes date range parameters from express query.
 */
function extractDateOptions(req: Request) {
  const preset = (req.query.preset as AnalyticsPreset) || 'last30days';
  const customFrom = req.query.from as string | undefined;
  const customTo = req.query.to as string | undefined;
  return { preset, customFrom, customTo };
}

/**
 * GET /api/analytics/overview
 * Returns executive dashboard summary metrics.
 */
export const getOverviewAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = getAuthenticatedTenantId(req);
    const dateOpts = extractDateOptions(req);
    const data = await analyticsService.getOverviewAnalytics(tenantId, dateOpts);
    res.status(200).json({ success: true, data });
  } catch (error: any) {
    logger.error('❌ [AnalyticsController] getOverviewAnalytics error:', error.message);
    const statusCode = error.message.includes('Invalid date') || error.message.includes('required') ? 400 : 500;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/analytics/campaigns
 * Returns campaign performance totals, conversion rates, and comparison cohort table.
 */
export const getCampaignAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = getAuthenticatedTenantId(req);
    const dateOpts = extractDateOptions(req);

    const page = req.query.page ? parseInt(req.query.page as string, 10) : 1;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 10;
    const sortBy = req.query.sortBy as string | undefined;
    const sortOrder = (req.query.sortOrder as 'asc' | 'desc') || 'desc';

    const data = await analyticsService.getCampaignAnalytics(tenantId, {
      ...dateOpts,
      page,
      limit,
      sortBy,
      sortOrder,
    });

    res.status(200).json({ success: true, data });
  } catch (error: any) {
    logger.error('❌ [AnalyticsController] getCampaignAnalytics error:', error.message);
    const statusCode = error.message.includes('Invalid date') || error.message.includes('required') ? 400 : 500;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/analytics/audience
 * Returns contact growth, stage distributions, and segment metrics.
 */
export const getAudienceAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = getAuthenticatedTenantId(req);
    const dateOpts = extractDateOptions(req);
    const data = await analyticsService.getAudienceAnalytics(tenantId, dateOpts);
    res.status(200).json({ success: true, data });
  } catch (error: any) {
    logger.error('❌ [AnalyticsController] getAudienceAnalytics error:', error.message);
    const statusCode = error.message.includes('Invalid date') || error.message.includes('required') ? 400 : 500;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/analytics/responses
 * Returns response attribution, sentiment/intent breakdown, and follow-up outcome rates.
 */
export const getResponseAnalytics = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = getAuthenticatedTenantId(req);
    const dateOpts = extractDateOptions(req);
    const data = await analyticsService.getResponseAnalytics(tenantId, dateOpts);
    res.status(200).json({ success: true, data });
  } catch (error: any) {
    logger.error('❌ [AnalyticsController] getResponseAnalytics error:', error.message);
    const statusCode = error.message.includes('Invalid date') || error.message.includes('required') ? 400 : 500;
    res.status(statusCode).json({ success: false, error: error.message });
  }
};
