import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CampaignsView } from '../components/campaigns/CampaignsView';
import { api } from '../api/client';
import { AuthProvider } from '../context/AuthContext';

vi.mock('../api/client', () => {
  return {
    api: {
      auth: {
        getProfile: vi.fn().mockResolvedValue({
          success: true,
          user: { id: 'u1', displayName: 'Admin User', role: 'ADMIN', tenantId: 't1' },
          tenant: { id: 't1', name: 'Oxiro Test' },
        }),
        logout: vi.fn(),
      },
      campaigns: {
        listCampaigns: vi.fn(),
        getCampaign: vi.fn(),
        createCampaign: vi.fn(),
        validateCampaign: vi.fn(),
        previewCampaign: vi.fn(),
        sendTestMessage: vi.fn(),
        triggerCampaign: vi.fn(),
        rescheduleCampaign: vi.fn(),
        dispatchCampaign: vi.fn(),
        pauseCampaign: vi.fn(),
        resumeCampaign: vi.fn(),
        cancelCampaign: vi.fn(),
        reconcileCampaign: vi.fn(),
        getRecipients: vi.fn(),
      },
      templates: {
        listTemplates: vi.fn(),
      },
      segments: {
        listSegments: vi.fn(),
      },
    },
    getToken: vi.fn().mockReturnValue('valid_mock_jwt'),
    setToken: vi.fn(),
    removeToken: vi.fn(),
  };
});

describe('Broadcast Campaigns (Slice 5)', () => {
  const mockCampaigns = [
    {
      _id: 'camp_1',
      tenantId: 't1',
      name: 'Diwali Flash Sale',
      description: 'Exclusive 20% discount for active leads',
      status: 'DISPATCHING',
      templateId: { _id: 't_1', name: 'festive_offer_v1' },
      templateName: 'festive_offer_v1',
      counters: {
        targeted: 100,
        eligible: 95,
        excluded: 5,
        queued: 25,
        sent: 70,
        delivered: 65,
        read: 40,
        failed: 0,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.campaigns.listCampaigns).mockResolvedValue({
      success: true,
      campaigns: mockCampaigns as any,
      nextCursor: null,
    });

    vi.mocked(api.templates.listTemplates).mockResolvedValue({
      success: true,
      templates: [
        {
          _id: 't_1',
          name: 'festive_offer_v1',
          language: 'en_US',
          category: 'MARKETING',
          status: 'APPROVED',
          components: [],
          variableCount: 1,
        } as any,
      ],
    });

    vi.mocked(api.segments.listSegments).mockResolvedValue({
      success: true,
      segments: [
        {
          _id: 'seg_1',
          name: 'High Value Leads',
          type: 'DYNAMIC',
        } as any,
      ],
    });

    vi.mocked(api.campaigns.getRecipients).mockResolvedValue({
      success: true,
      recipients: [
        {
          _id: 'r_1',
          campaignId: 'camp_1',
          phone: '919876543210',
          status: 'DELIVERED',
        } as any,
      ],
      nextCursor: null,
    });
  });

  it('renders campaigns grid with status pills, counters, and new campaign button', async () => {
    render(
      <AuthProvider>
        <CampaignsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('campaigns-grid')).toBeInTheDocument();
    });

    expect(screen.getByText('Diwali Flash Sale')).toBeInTheDocument();
    expect(screen.getAllByText('Dispatching')[0]).toBeInTheDocument();
    expect(screen.getByText(/70 Sent/i)).toBeInTheDocument();
    expect(screen.getByText(/65 Delivered/i)).toBeInTheDocument();
    expect(screen.getByTestId('btn-new-campaign')).toBeInTheDocument();
  });

  it('opens create campaign modal, populates templates and segments, and creates campaign', async () => {
    vi.mocked(api.campaigns.createCampaign).mockResolvedValueOnce({
      success: true,
      campaign: {
        _id: 'camp_2',
        name: 'New Year Offer',
        status: 'DRAFT',
        counters: { targeted: 0, eligible: 0, excluded: 0, queued: 0, sent: 0, failed: 0 },
      } as any,
    });

    render(
      <AuthProvider>
        <CampaignsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('btn-new-campaign')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-new-campaign'));

    expect(screen.getByRole('heading', { level: 3, name: /create whatsapp broadcast campaign/i })).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('input-campaign-name'), {
      target: { value: 'New Year Offer' },
    });

    await waitFor(() => {
      expect(api.templates.listTemplates).toHaveBeenCalled();
    });

    fireEvent.change(screen.getByTestId('select-campaign-template'), {
      target: { value: 't_1' },
    });

    fireEvent.click(screen.getByTestId('submit-create-campaign'));

    await waitFor(() => {
      expect(api.campaigns.createCampaign).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'New Year Offer',
          templateId: 't_1',
        })
      );
    });
  });

  it('opens campaign detail drawer and executes preflight check and test send', async () => {
    vi.mocked(api.campaigns.validateCampaign).mockResolvedValueOnce({
      success: true,
      preflightPassed: true,
      safetySummary: {
        totalAudience: 100,
        eligibleContacts: 95,
        excludedContacts: 5,
        missingConsentCount: 3,
        optedOutCount: 2,
        frequencyCapCount: 0,
        invalidPhoneCount: 0,
        duplicatePhoneCount: 0,
        otherExclusionsCount: 0,
      },
    });

    vi.mocked(api.campaigns.sendTestMessage).mockResolvedValueOnce({
      success: true,
      messageId: 'wamid.test_123',
    });

    render(
      <AuthProvider>
        <CampaignsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('campaign-card-camp_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('campaign-card-camp_1'));

    await waitFor(() => {
      expect(screen.getByTestId('campaign-detail-drawer')).toBeInTheDocument();
    });

    // Run Preflight Check
    fireEvent.click(screen.getByTestId('btn-preflight'));

    await waitFor(() => {
      expect(api.campaigns.validateCampaign).toHaveBeenCalledWith('camp_1');
      expect(screen.getByText('Preflight Safety Summary')).toBeInTheDocument();
    });

    // Open Test Send
    fireEvent.click(screen.getByTestId('btn-test-send'));
    expect(screen.getByRole('heading', { level: 3, name: /send test broadcast message/i })).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('input-test-phone'), {
      target: { value: '919876543210' },
    });

    fireEvent.click(screen.getByTestId('submit-test-send'));

    await waitFor(() => {
      expect(api.campaigns.sendTestMessage).toHaveBeenCalledWith('camp_1', '919876543210');
      expect(screen.getByText(/test message dispatched/i)).toBeInTheDocument();
    });
  });
});
