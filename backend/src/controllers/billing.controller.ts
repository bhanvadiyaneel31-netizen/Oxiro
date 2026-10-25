import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { billingService } from '../services/billing/billing.service';
import { logger } from '../utils/logger';

/**
 * ============================================================================
 * BILLING & SUBSCRIPTION CONTROLLER
 * ============================================================================
 * Handles provider-independent subscription ledger, plan catalog, usage stats,
 * genuine invoice records, and upgrade inquiries.
 *
 * Strictly restricted to ADMIN users. All operations strictly scoped by req.user.tenantId.
 * ============================================================================
 */

/**
 * GET /api/billing/overview
 * Returns authoritative subscription state, plan configuration, trial info, and live usage.
 */
export async function getOverview(req: Request, res: Response): Promise<void> {
  try {
    const tenantIdStr = (req as any).user?.tenantId;
    if (!tenantIdStr || !Types.ObjectId.isValid(tenantIdStr)) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized: valid tenant context required',
      });
      return;
    }

    const tenantId = new Types.ObjectId(tenantIdStr);
    const overview = await billingService.getBillingOverview(tenantId);

    res.status(200).json({
      success: true,
      data: overview,
    });
  } catch (err: any) {
    logger.error('Error fetching billing overview', {
      error: err?.message,
      stack: err?.stack,
    });
    res.status(500).json({
      success: false,
      error: err?.message || 'Failed to fetch billing overview',
    });
  }
}

/**
 * GET /api/billing/plans
 * Returns legitimate configured plan catalog with feature entitlements and intervals.
 */
export async function getPlans(_req: Request, res: Response): Promise<void> {
  try {
    const plans = billingService.getPlans();
    res.status(200).json({
      success: true,
      data: plans,
    });
  } catch (err: any) {
    logger.error('Error fetching billing plans', {
      error: err?.message,
    });
    res.status(500).json({
      success: false,
      error: err?.message || 'Failed to fetch billing plans',
    });
  }
}

/**
 * GET /api/billing/invoices
 * Returns genuine invoice records for the authenticated tenant with bounded pagination.
 */
export async function getInvoices(req: Request, res: Response): Promise<void> {
  try {
    const tenantIdStr = (req as any).user?.tenantId;
    if (!tenantIdStr || !Types.ObjectId.isValid(tenantIdStr)) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized: valid tenant context required',
      });
      return;
    }

    const tenantId = new Types.ObjectId(tenantIdStr);
    const page = parseInt(req.query.page as string, 10) || 1;
    const limit = parseInt(req.query.limit as string, 10) || 10;

    if (page < 1 || limit < 1) {
      res.status(400).json({
        success: false,
        error: 'Invalid pagination parameters: page and limit must be positive integers',
      });
      return;
    }

    const result = await billingService.listInvoices(tenantId, { page, limit });

    res.status(200).json({
      success: true,
      data: result.invoices,
      meta: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  } catch (err: any) {
    logger.error('Error fetching billing invoices', {
      error: err?.message,
    });
    res.status(500).json({
      success: false,
      error: err?.message || 'Failed to fetch billing invoices',
    });
  }
}

/**
 * POST /api/billing/upgrade-inquiry
 * Submits an inquiry for plan upgrades. Does not process payments.
 */
export async function submitUpgradeInquiry(req: Request, res: Response): Promise<void> {
  try {
    const user = (req as any).user;
    const tenantIdStr = user?.tenantId;
    const userIdStr = user?.userId || user?._id;

    if (!tenantIdStr || !Types.ObjectId.isValid(tenantIdStr)) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized: valid tenant context required',
      });
      return;
    }

    const tenantId = new Types.ObjectId(tenantIdStr);
    const userId = Types.ObjectId.isValid(userIdStr)
      ? new Types.ObjectId(userIdStr)
      : new Types.ObjectId();

    const { requestedPlanId, contactEmail, companyName, contactPhone, notes } = req.body;

    if (!requestedPlanId || typeof requestedPlanId !== 'string') {
      res.status(400).json({
        success: false,
        error: 'requestedPlanId is required and must be a string',
      });
      return;
    }

    if (!contactEmail || typeof contactEmail !== 'string') {
      res.status(400).json({
        success: false,
        error: 'contactEmail is required and must be a valid email',
      });
      return;
    }

    const result = await billingService.submitUpgradeInquiry(tenantId, userId, {
      requestedPlanId,
      contactEmail,
      companyName,
      contactPhone,
      notes,
    });

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    logger.error('Error submitting upgrade inquiry', {
      error: err?.message,
    });
    res.status(400).json({
      success: false,
      error: err?.message || 'Failed to submit upgrade inquiry',
    });
  }
}
