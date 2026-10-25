/**
 * ============================================================================
 * PLAN & SUBSCRIPTION CONFIGURATION CATALOG
 * ============================================================================
 * Authoritative, provider-independent plan catalog for Oxiro.
 * Supports configurable trial duration, contact and seat allowances,
 * monthly campaign message limits, and feature entitlements.
 *
 * NOTE: Unconfigured prices and limits are represented explicitly as null/undefined,
 * NEVER fabricated or assumed to be unlimited unless explicitly declared.
 * ============================================================================
 */

export type SubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'UNPAID'
  | 'CANCELLED'
  | 'EXPIRED';

export type BillingInterval = 'MONTHLY' | 'ANNUAL';

export interface IPlanPricing {
  interval: BillingInterval;
  priceMinorUnits?: number; // e.g. 4900 for $49.00
  currency?: string; // e.g. 'USD'
  isConfiguredPrice: boolean;
}

export interface IPlanLimits {
  /** Maximum allowable contacts. Undefined if not yet configured. */
  maxContacts?: number;
  /** Maximum allowable active team agent seats. Undefined if not yet configured. */
  maxActiveAgents?: number;
  /** Maximum monthly campaign messages sent (calendar month in UTC). Undefined if not yet configured. */
  maxCampaignMessagesPerMonth?: number;
}

export interface IPlanFeatures {
  customTemplates: boolean;
  autoReplies: boolean;
  advancedAnalytics: boolean;
  prioritySupport: boolean;
  webhooks: boolean;
}

export interface IPlanConfig {
  id: string;
  name: string;
  description: string;
  tier: number;
  isTrial?: boolean;
  trialDurationDays?: number;
  pricing: IPlanPricing[];
  limits: IPlanLimits;
  features: IPlanFeatures;
  isAvailableForSelection: boolean;
  badge?: string;
}

/**
 * Global default trial duration in days.
 * Configurable via environment variable or defaults to 14 days.
 */
export function getTrialDurationDays(): number {
  const envVal = process.env.TRIAL_DURATION_DAYS;
  if (envVal) {
    const parsed = parseInt(envVal, 10);
    if (!isNaN(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 14;
}

/**
 * Authoritative Plan Catalog
 */
export const PLANS_CATALOG: Record<string, IPlanConfig> = {
  free_trial: {
    id: 'free_trial',
    name: '14-Day Free Trial',
    description: 'Full-featured trial to evaluate Oxiro WhatsApp engagement platform.',
    tier: 0,
    isTrial: true,
    trialDurationDays: 14,
    pricing: [
      {
        interval: 'MONTHLY',
        priceMinorUnits: 0,
        currency: 'USD',
        isConfiguredPrice: true,
      },
    ],
    limits: {
      maxContacts: 500,
      maxActiveAgents: 2,
      maxCampaignMessagesPerMonth: 1000,
    },
    features: {
      customTemplates: true,
      autoReplies: true,
      advancedAnalytics: false,
      prioritySupport: false,
      webhooks: false,
    },
    isAvailableForSelection: false,
    badge: 'Trial',
  },
  starter: {
    id: 'starter',
    name: 'Starter Plan',
    description: 'Essential WhatsApp CRM and messaging for growing teams.',
    tier: 1,
    pricing: [
      {
        interval: 'MONTHLY',
        isConfiguredPrice: false, // Pricing to be configured upon live billing launch
      },
      {
        interval: 'ANNUAL',
        isConfiguredPrice: false,
      },
    ],
    limits: {
      maxContacts: 2500,
      maxActiveAgents: 5,
      maxCampaignMessagesPerMonth: 10000,
    },
    features: {
      customTemplates: true,
      autoReplies: true,
      advancedAnalytics: true,
      prioritySupport: false,
      webhooks: true,
    },
    isAvailableForSelection: true,
    badge: 'Popular',
  },
  growth: {
    id: 'growth',
    name: 'Growth Plan',
    description: 'High-volume WhatsApp broadcasting and automated customer engagement.',
    tier: 2,
    pricing: [
      {
        interval: 'MONTHLY',
        isConfiguredPrice: false,
      },
      {
        interval: 'ANNUAL',
        isConfiguredPrice: false,
      },
    ],
    limits: {
      maxContacts: 10000,
      maxActiveAgents: 15,
      maxCampaignMessagesPerMonth: 50000,
    },
    features: {
      customTemplates: true,
      autoReplies: true,
      advancedAnalytics: true,
      prioritySupport: true,
      webhooks: true,
    },
    isAvailableForSelection: true,
    badge: 'Scale',
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise Plan',
    description: 'Custom throughput, dedicated infrastructure, and tailored SLA.',
    tier: 3,
    pricing: [
      {
        interval: 'ANNUAL',
        isConfiguredPrice: false,
      },
    ],
    limits: {
      // Enterprise quotas are tailored per contract; unconfigured by default
      maxContacts: undefined,
      maxActiveAgents: undefined,
      maxCampaignMessagesPerMonth: undefined,
    },
    features: {
      customTemplates: true,
      autoReplies: true,
      advancedAnalytics: true,
      prioritySupport: true,
      webhooks: true,
    },
    isAvailableForSelection: true,
    badge: 'Enterprise',
  },
};

export function getPlanConfig(planId: string): IPlanConfig | undefined {
  return PLANS_CATALOG[planId];
}

export function getAllPlans(): IPlanConfig[] {
  return Object.values(PLANS_CATALOG);
}

export function getDefaultTrialPlan(): IPlanConfig {
  const trialDays = getTrialDurationDays();
  return {
    ...PLANS_CATALOG.free_trial,
    trialDurationDays: trialDays,
  };
}
