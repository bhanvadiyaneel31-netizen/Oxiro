import { Types } from 'mongoose';
import { Subscription, ISubscription, Invoice, IInvoice, UpgradeInquiry, Tenant } from '../../models';
import {
  getPlanConfig,
  getAllPlans,
  getDefaultTrialPlan,
  getTrialDurationDays,
  IPlanConfig,
} from '../../config/plans.config';
import { quotaService, ITenantUsageSummary } from './quota.service';
import { logger } from '../../utils/logger';

export interface IBillingOverview {
  subscription: ISubscription;
  plan: IPlanConfig;
  usage: ITenantUsageSummary;
  trial: {
    isTrial: boolean;
    daysRemaining: number | null;
    trialEndsAt: Date | null;
  };
}

export interface IInvoicesResult {
  invoices: IInvoice[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface IUpgradeInquiryInput {
  requestedPlanId: string;
  contactEmail: string;
  companyName?: string;
  contactPhone?: string;
  notes?: string;
}

export class BillingService {
  /**
   * Provision a trial subscription idempotently for a tenant.
   * Accurately accounts for legacy tenant age without extending expired trials.
   */
  public async provisionTrialSubscription(
    tenantId: Types.ObjectId,
    tenantCreatedAt?: Date
  ): Promise<ISubscription> {
    // 1. Check for existing subscription record
    const existing = await Subscription.findOne({ tenantId });
    if (existing) {
      return existing;
    }

    const trialDays = getTrialDurationDays();
    const trialDurationMs = trialDays * 24 * 60 * 60 * 1000;
    const now = new Date();

    const effectiveStart = tenantCreatedAt ? new Date(tenantCreatedAt) : now;
    const trialEndsAt = new Date(effectiveStart.getTime() + trialDurationMs);

    // If tenant was created in the past and trial period has already elapsed:
    // Mark as EXPIRED rather than granting an illegitimate fresh 14-day trial.
    const isAlreadyExpired = trialEndsAt.getTime() <= now.getTime();
    const status = isAlreadyExpired ? 'EXPIRED' : 'TRIALING';

    try {
      const subscription = await Subscription.create({
        tenantId,
        planId: 'free_trial',
        status,
        billingInterval: 'MONTHLY',
        currentPeriodStart: effectiveStart,
        currentPeriodEnd: trialEndsAt,
        trialEndsAt,
        cancelAtPeriodEnd: false,
      });

      return subscription;
    } catch (err: any) {
      // Handle concurrent race conditions (duplicate key on tenantId)
      if (err.code === 11000) {
        const found = await Subscription.findOne({ tenantId });
        if (found) {
          return found;
        }
      }
      logger.error('Failed to provision trial subscription', {
        tenantId: tenantId.toString(),
        error: err?.message,
      });
      throw err;
    }
  }

  /**
   * Get or safely auto-provision authoritative subscription ledger entry.
   * Auto-evaluates trial expiry dynamically.
   */
  public async getOrCreateSubscription(tenantId: Types.ObjectId): Promise<ISubscription> {
    let subscription = await Subscription.findOne({ tenantId });

    if (!subscription) {
      // Lookup tenant metadata for accurate legacy timestamping
      const tenant = await Tenant.findById(tenantId);
      if (!tenant) {
        throw new Error('Tenant not found');
      }

      subscription = await this.provisionTrialSubscription(tenantId, tenant.createdAt);
    }

    // Check if active TRIALING period has elapsed
    if (
      subscription.status === 'TRIALING' &&
      subscription.trialEndsAt &&
      new Date().getTime() > subscription.trialEndsAt.getTime()
    ) {
      subscription.status = 'EXPIRED';
      subscription.endedAt = subscription.trialEndsAt;
      await subscription.save();
    }

    return subscription;
  }

  /**
   * Retrieve full billing overview including plan details, trial state, and live usage
   */
  public async getBillingOverview(tenantId: Types.ObjectId): Promise<IBillingOverview> {
    const subscription = await this.getOrCreateSubscription(tenantId);
    const plan = getPlanConfig(subscription.planId) || getDefaultTrialPlan();
    const usage = await quotaService.getTenantUsage(tenantId, plan);

    let daysRemaining: number | null = null;
    const isTrial = subscription.status === 'TRIALING';

    if (isTrial && subscription.trialEndsAt) {
      const diffMs = subscription.trialEndsAt.getTime() - Date.now();
      daysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    }

    return {
      subscription,
      plan,
      usage,
      trial: {
        isTrial,
        daysRemaining,
        trialEndsAt: subscription.trialEndsAt || null,
      },
    };
  }

  /**
   * Return configured plan catalog
   */
  public getPlans(): IPlanConfig[] {
    return getAllPlans();
  }

  /**
   * Retrieve tenant-isolated invoice history with bounded pagination.
   * Never generates fake invoices.
   */
  public async listInvoices(
    tenantId: Types.ObjectId,
    pagination: { page?: number; limit?: number }
  ): Promise<IInvoicesResult> {
    const page = Math.max(1, Number(pagination.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(pagination.limit) || 10));
    const skip = (page - 1) * limit;

    const [invoices, total] = await Promise.all([
      Invoice.find({ tenantId }).sort({ issuedAt: -1 }).skip(skip).limit(limit),
      Invoice.countDocuments({ tenantId }),
    ]);

    return {
      invoices,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Process an upgrade inquiry from an administrator.
   * Debounces duplicate requests within 24 hours. Does NOT charge or pretend payments occurred.
   */
  public async submitUpgradeInquiry(
    tenantId: Types.ObjectId,
    userId: Types.ObjectId,
    input: IUpgradeInquiryInput
  ): Promise<{ success: boolean; inquiryId: string; message: string; isDuplicate?: boolean }> {
    const { requestedPlanId, contactEmail, companyName, contactPhone, notes } = input;

    if (!requestedPlanId || !contactEmail) {
      throw new Error('requestedPlanId and contactEmail are required');
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(contactEmail.trim())) {
      throw new Error('Invalid contactEmail format');
    }

    const targetPlan = getPlanConfig(requestedPlanId);
    if (!targetPlan || !targetPlan.isAvailableForSelection) {
      throw new Error('Requested plan is not available for selection');
    }

    // Debounce duplicate pending inquiries in the last 24 hours
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const existingInquiry = await UpgradeInquiry.findOne({
      tenantId,
      requestedPlanId,
      status: 'PENDING',
      createdAt: { $gte: oneDayAgo },
    });

    if (existingInquiry) {
      return {
        success: true,
        inquiryId: existingInquiry._id.toString(),
        message: `An upgrade inquiry for the ${targetPlan.name} is already registered. Our sales team will reach out shortly.`,
        isDuplicate: true,
      };
    }

    const newInquiry = await UpgradeInquiry.create({
      tenantId,
      userId,
      requestedPlanId,
      contactEmail: contactEmail.toLowerCase().trim(),
      companyName: companyName?.trim(),
      contactPhone: contactPhone?.trim(),
      notes: notes?.trim(),
      status: 'PENDING',
    });

    return {
      success: true,
      inquiryId: newInquiry._id.toString(),
      message: `Your inquiry for the ${targetPlan.name} has been received. Our solutions team will contact you at ${contactEmail}.`,
    };
  }
}

export const billingService = new BillingService();
export default billingService;
