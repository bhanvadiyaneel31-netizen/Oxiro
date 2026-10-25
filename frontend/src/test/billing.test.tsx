import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BillingSettingsTab } from '../components/settings/BillingSettingsTab';
import { SettingsView } from '../components/settings/SettingsView';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { BillingOverview, PlanConfig } from '../types';

vi.mock('../api/client', () => ({
  api: {
    billing: {
      getOverview: vi.fn(),
      getPlans: vi.fn(),
      getInvoices: vi.fn(),
      submitUpgradeInquiry: vi.fn(),
    },
    onboarding: {
      getStatus: vi.fn().mockResolvedValue({ connected: true }),
      checkHealth: vi.fn(),
      registerPhoneNumber: vi.fn(),
      getConfig: vi.fn(),
    },
    inbox: {
      listAgents: vi.fn().mockResolvedValue([]),
      listCannedResponses: vi.fn().mockResolvedValue([]),
    },
    auth: {
      provisionUser: vi.fn(),
      createApiKey: vi.fn(),
    },
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

const mockOverview: BillingOverview = {
  subscription: {
    _id: 'sub-1',
    tenantId: 'tenant-1',
    planId: 'free_trial',
    status: 'TRIALING',
    currentPeriodStart: '2026-10-01T00:00:00.000Z',
    currentPeriodEnd: '2026-10-15T00:00:00.000Z',
    trialEndsAt: '2026-10-15T00:00:00.000Z',
    cancelAtPeriodEnd: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  },
  plan: {
    id: 'free_trial',
    name: '14-Day Free Trial',
    description: 'Full-featured evaluation of Oxiro WhatsApp engagement platform.',
    tier: 0,
    isTrial: true,
    trialDurationDays: 14,
    pricing: [{ interval: 'MONTHLY', priceMinorUnits: 0, currency: 'USD', isConfiguredPrice: true }],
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
  usage: {
    contacts: {
      current: 120,
      limit: 500,
      isConfigured: true,
      isUnlimited: false,
      remainingCapacity: 380,
      percentUsed: 24,
      warning: false,
    },
    activeSeats: {
      current: 2,
      limit: 2,
      isConfigured: true,
      isUnlimited: false,
      remainingCapacity: 0,
      percentUsed: 100,
      warning: true,
    },
    monthlyCampaignMessages: {
      current: 450,
      limit: 1000,
      isConfigured: true,
      isUnlimited: false,
      remainingCapacity: 550,
      percentUsed: 45,
      warning: false,
    },
    period: {
      start: '2026-10-01T00:00:00.000Z',
      end: '2026-11-01T00:00:00.000Z',
    },
  },
  trial: {
    isTrial: true,
    daysRemaining: 9,
    trialEndsAt: '2026-10-15T00:00:00.000Z',
  },
};

const mockPlans: PlanConfig[] = [
  mockOverview.plan,
  {
    id: 'starter',
    name: 'Starter Plan',
    description: 'Essential WhatsApp CRM and messaging.',
    tier: 1,
    pricing: [{ interval: 'MONTHLY', isConfiguredPrice: false }],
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
  {
    id: 'enterprise',
    name: 'Enterprise Plan',
    description: 'Custom infrastructure and tailored limits.',
    tier: 3,
    pricing: [{ interval: 'ANNUAL', isConfiguredPrice: false }],
    limits: {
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
];

describe('BillingSettingsTab & SettingsView Billing Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (useAuth as any).mockReturnValue({
      user: { id: 'u1', email: 'admin@oxiro.com', role: 'ADMIN', displayName: 'Admin User' },
      tenant: { id: 't1', name: 'Oxiro Test Tenant' },
    });

    (api.billing.getOverview as any).mockResolvedValue({
      success: true,
      data: mockOverview,
    });
    (api.billing.getPlans as any).mockResolvedValue({
      success: true,
      data: mockPlans,
    });
    (api.billing.getInvoices as any).mockResolvedValue({
      success: true,
      data: [],
      meta: { total: 0, page: 1, limit: 10, totalPages: 1 },
    });
  });

  // 1. Billing summary loading and rendering
  it('renders billing summary with current plan and status pill', async () => {
    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getAllByText('14-Day Free Trial').length).toBeGreaterThan(0);
      expect(screen.getByText('TRIALING')).toBeInTheDocument();
    });
  });

  // 2. Trial status and expiration countdown display
  it('displays trial countdown and expiration details accurately', async () => {
    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getByText(/9 days/i)).toBeInTheDocument();
      expect(screen.getByText(/remaining in trial/i)).toBeInTheDocument();
    });
  });

  // 3. Usage cards with configured and unconfigured limits
  it('displays usage cards with limits, progress, and warning indicator', async () => {
    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getByText('Contacts in Audience')).toBeInTheDocument();
      expect(screen.getByText('120')).toBeInTheDocument();
      expect(screen.getByText('Active Team Seats')).toBeInTheDocument();
      expect(screen.getAllByText('2').length).toBeGreaterThan(0);
      expect(screen.getByText('Campaign Messages (UTC Month)')).toBeInTheDocument();
      expect(screen.getByText('450')).toBeInTheDocument();
      // High usage warning pill on activeSeats (100%)
      expect(screen.getByText('High Usage')).toBeInTheDocument();
    });
  });

  // 4. Plan options with unconfigured pricing and feature list
  it('renders plan options with custom pricing labels and feature lists', async () => {
    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getByText('Starter Plan')).toBeInTheDocument();
      expect(screen.getByText('Enterprise Plan')).toBeInTheDocument();
      expect(screen.getAllByText('Custom Pricing').length).toBeGreaterThan(0);
      expect(screen.getByText('Active on Workspace')).toBeInTheDocument();
      expect(screen.getAllByText('Inquire About Plan').length).toBe(2);
    });
  });

  // 5. Empty invoice history
  it('displays empty invoice state when no genuine invoice records exist', async () => {
    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getByText('No Invoices Recorded')).toBeInTheDocument();
      expect(
        screen.getByText(/Genuine invoices and tax receipts will appear here/i)
      ).toBeInTheDocument();
    });
  });

  // 6. Genuine invoice history rendering
  it('renders genuine invoice records in the table when available', async () => {
    (api.billing.getInvoices as any).mockResolvedValue({
      success: true,
      data: [
        {
          _id: 'inv-1',
          tenantId: 'tenant-1',
          invoiceNumber: 'INV-2026-001',
          amountMinorUnits: 4900,
          currency: 'USD',
          status: 'PAID',
          issuedAt: '2026-10-05T12:00:00.000Z',
          downloadUrl: 'https://example.com/invoice.pdf',
        },
      ],
      meta: { total: 1, page: 1, limit: 10, totalPages: 1 },
    });

    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getByText('INV-2026-001')).toBeInTheDocument();
      expect(screen.getByText('PAID')).toBeInTheDocument();
      expect(screen.getByText('USD $49.00')).toBeInTheDocument();
      expect(screen.getByText('Download')).toBeInTheDocument();
    });
  });

  // 7. API failures and retry behavior
  it('handles overview load failures with an error banner and retry button', async () => {
    (api.billing.getOverview as any).mockRejectedValueOnce(
      new Error('Network connectivity drop')
    );

    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getByText(/Network connectivity drop/i)).toBeInTheDocument();
      expect(screen.getByText('Retry')).toBeInTheDocument();
    });

    // Mock successful retry
    (api.billing.getOverview as any).mockResolvedValue({
      success: true,
      data: mockOverview,
    });

    fireEvent.click(screen.getByText('Retry'));

    await waitFor(() => {
      expect(screen.getAllByText('14-Day Free Trial').length).toBeGreaterThan(0);
    });
  });

  // 8. ADMIN vs AGENT navigation visibility
  it('renders "Billing & Plan" tab for ADMIN users but hides it for AGENT users', async () => {
    // 1. ADMIN user
    const { unmount } = render(<SettingsView />);
    expect(screen.getByText('Billing & Plan')).toBeInTheDocument();
    unmount();

    // 2. AGENT user
    (useAuth as any).mockReturnValue({
      user: { id: 'u2', email: 'agent@oxiro.com', role: 'AGENT', displayName: 'Agent User' },
      tenant: { id: 't1', name: 'Oxiro Test Tenant' },
    });

    render(<SettingsView />);
    expect(screen.queryByText('Billing & Plan')).not.toBeInTheDocument();
  });

  // 9. Upgrade inquiry behavior without false claims of payment
  it('submits upgrade inquiry modal without claiming payment occurred', async () => {
    (api.billing.submitUpgradeInquiry as any).mockResolvedValue({
      success: true,
      data: {
        success: true,
        inquiryId: 'inq-123',
        message: 'Your inquiry for the Starter Plan has been received.',
      },
    });

    render(<BillingSettingsTab />);

    await waitFor(() => {
      expect(screen.getAllByText('Inquire About Plan').length).toBe(2);
    });

    // Click "Inquire About Plan" for Starter
    fireEvent.click(screen.getAllByText('Inquire About Plan')[0]);

    // Modal opens
    await waitFor(() => {
      expect(screen.getByText(/Upgrade Inquiry: Starter Plan/i)).toBeInTheDocument();
      expect(screen.getByText(/No Immediate Charge/i)).toBeInTheDocument();
    });

    // Submit inquiry
    fireEvent.click(screen.getByRole('button', { name: /Submit Upgrade Inquiry/i }));

    await waitFor(() => {
      expect(api.billing.submitUpgradeInquiry).toHaveBeenCalledWith(
        expect.objectContaining({
          requestedPlanId: 'starter',
          contactEmail: 'admin@oxiro.com',
        })
      );
      expect(
        screen.getByText('Your inquiry for the Starter Plan has been received.')
      ).toBeInTheDocument();
    });
  });
});
