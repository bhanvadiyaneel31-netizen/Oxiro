import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReportsView } from '../components/reports/ReportsView';
import { api } from '../api/client';
import { AuthProvider } from '../context/AuthContext';

vi.mock('../api/client', () => {
  return {
    api: {
      auth: {
        getProfile: vi.fn().mockResolvedValue({
          success: true,
          user: { id: 'u1', displayName: 'Admin User', role: 'ADMIN', tenantId: 't1' },
          tenant: { id: 't1', name: 'Oxiro Analytics Test' },
        }),
        logout: vi.fn(),
      },
      analytics: {
        getOverview: vi.fn(),
        getCampaigns: vi.fn(),
        getAudience: vi.fn(),
        getResponses: vi.fn(),
      },
    },
    getToken: vi.fn().mockReturnValue('valid_mock_jwt'),
    setToken: vi.fn(),
    removeToken: vi.fn(),
  };
});

describe('Reports & Analytics View', () => {
  const mockCampaignData = {
    success: true,
    data: {
      dateRange: { preset: 'last30days' as const, from: '2026-09-20T00:00:00.000Z', to: '2026-10-20T23:59:59.999Z' },
      summary: {
        totalCampaigns: 2,
        targeted: 200,
        sent: 180,
        delivered: 150,
        read: 75,
        replied: 25,
        failed: 10,
        deliveryRate: 83.33,
        readRate: 50.0,
        replyRate: 16.67,
        failureRate: 5.26,
      },
      campaigns: [
        {
          id: 'camp_1',
          name: 'Festival Blast 2026',
          status: 'COMPLETED',
          createdAt: '2026-10-15T10:00:00.000Z',
          templateName: 'festive_offer_v1',
          templateId: 'tpl_1',
          targeted: 150,
          sent: 140,
          delivered: 120,
          read: 60,
          replied: 20,
          failed: 5,
          deliveryRate: 85.71,
          readRate: 50.0,
          replyRate: 16.67,
          failureRate: 3.45,
        },
        {
          id: 'camp_2',
          name: 'Flash Sale Alert',
          status: 'DISPATCHING',
          createdAt: '2026-10-18T14:30:00.000Z',
          templateName: 'flash_sale',
          templateId: 'tpl_2',
          targeted: 50,
          sent: 40,
          delivered: 30,
          read: 15,
          replied: 5,
          failed: 5,
          deliveryRate: 75.0,
          readRate: 50.0,
          replyRate: 16.67,
          failureRate: 11.11,
        },
      ],
      pagination: {
        total: 2,
        page: 1,
        limit: 10,
        totalPages: 1,
      },
    },
  };

  const mockAudienceData = {
    success: true,
    data: {
      dateRange: { preset: 'last30days' as const, from: '2026-09-20T00:00:00.000Z', to: '2026-10-20T23:59:59.999Z' },
      totalContacts: 1500,
      newContactsInPeriod: 120,
      stageDistribution: {
        NEW_LEAD: 300,
        LEAD: 450,
        CONTACTED: 250,
        DEMO: 100,
        CLIENT: 350,
        NOT_INTERESTED: 50,
      },
      compliance: {
        optedOut: 50,
        nonOptedOut: 1450,
        marketingConsentGiven: 1100,
        marketingConsentNotRecorded: 350,
      },
      segments: [
        {
          id: 'seg_1',
          name: 'VIP Clients',
          type: 'DYNAMIC',
          contactCount: 350,
          lastCalculatedAt: '2026-10-19T00:00:00.000Z',
        },
      ],
    },
  };

  const mockResponseData = {
    success: true,
    data: {
      dateRange: { preset: 'last30days' as const, from: '2026-09-20T00:00:00.000Z', to: '2026-10-20T23:59:59.999Z' },
      responses: {
        total: 60,
        attributedToCampaigns: 45,
        organic: 15,
        byIntent: {
          INTERESTED: 30,
          QUESTION: 15,
          SUPPORT: 10,
          NOT_INTERESTED: 5,
          OPT_OUT: 0,
          GENERAL: 0,
        },
        bySentiment: {
          POSITIVE: 35,
          NEUTRAL: 20,
          NEGATIVE: 5,
          QUESTION: 0,
        },
      },
      followUps: {
        totalCreatedInPeriod: 40,
        byStatus: {
          COMPLETED: 25,
          PENDING: 10,
          IN_PROGRESS: 3,
          CANCELLED: 2,
          SNOOZED: 0,
        },
        overdueTasks: 2,
        completionRate: 65.79,
      },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.analytics.getCampaigns).mockResolvedValue(mockCampaignData);
    vi.mocked(api.analytics.getAudience).mockResolvedValue(mockAudienceData);
    vi.mocked(api.analytics.getResponses).mockResolvedValue(mockResponseData);
  });

  it('1. Renders initial loading state then displays campaign KPI cards and table', async () => {
    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    // Assert loading state
    expect(screen.getByTestId('reports-loading')).toBeInTheDocument();

    // Await API resolution
    await waitFor(() => {
      expect(screen.queryByTestId('reports-loading')).not.toBeInTheDocument();
    });

    // Verify KPI cards
    expect(screen.getByTestId('kpi-total-campaigns')).toHaveTextContent('2');
    expect(screen.getByTestId('kpi-sent')).toHaveTextContent('180');
    expect(screen.getByTestId('kpi-delivered')).toHaveTextContent('150');
    expect(screen.getByTestId('kpi-read')).toHaveTextContent('75');
    expect(screen.getByTestId('kpi-replied')).toHaveTextContent('25');
    expect(screen.getByTestId('kpi-failed')).toHaveTextContent('10');

    // Verify campaign comparison table
    const table = screen.getByTestId('campaign-comparison-table');
    expect(table).toBeInTheDocument();
    expect(screen.getByTestId('campaign-row-camp_1')).toHaveTextContent('Festival Blast 2026');
    expect(screen.getByTestId('campaign-row-camp_2')).toHaveTextContent('Flash Sale Alert');
  });

  it('2. Switches date presets and re-queries API with updated preset', async () => {
    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.queryByTestId('reports-loading')).not.toBeInTheDocument();
    });

    // Click 7 Days preset
    const btn7Days = screen.getByTestId('preset-last7days');
    fireEvent.click(btn7Days);

    await waitFor(() => {
      expect(api.analytics.getCampaigns).toHaveBeenCalledWith(
        expect.objectContaining({ preset: 'last7days' })
      );
    });

    // Click Today preset
    const btnToday = screen.getByTestId('preset-today');
    fireEvent.click(btnToday);

    await waitFor(() => {
      expect(api.analytics.getCampaigns).toHaveBeenCalledWith(
        expect.objectContaining({ preset: 'today' })
      );
    });
  });

  it('3. Handles custom date range input and validates from <= to', async () => {
    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.queryByTestId('reports-loading')).not.toBeInTheDocument();
    });

    // Switch to Custom preset
    fireEvent.click(screen.getByTestId('preset-custom'));

    const fromInput = screen.getByText('From:').parentElement?.querySelector('input');
    const toInput = screen.getByText('To:').parentElement?.querySelector('input');
    const applyBtn = screen.getByText('Apply');

    expect(fromInput).toBeInTheDocument();
    expect(toInput).toBeInTheDocument();

    // Test invalid range: from > to
    fireEvent.change(fromInput!, { target: { value: '2026-10-25' } });
    fireEvent.change(toInput!, { target: { value: '2026-10-10' } });
    fireEvent.click(applyBtn);

    expect(screen.getByTestId('reports-error')).toHaveTextContent(
      "'From' date must be before or equal to 'To' date."
    );

    // Test valid range
    fireEvent.change(fromInput!, { target: { value: '2026-10-01' } });
    fireEvent.change(toInput!, { target: { value: '2026-10-20' } });
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(api.analytics.getCampaigns).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: 'custom',
          from: '2026-10-01',
          to: '2026-10-20',
        })
      );
    });
  });

  it('4. Displays empty state when zero campaigns match the date range', async () => {
    vi.mocked(api.analytics.getCampaigns).mockResolvedValueOnce({
      success: true,
      data: {
        dateRange: { preset: 'today' as const, from: '2026-10-20T00:00:00.000Z', to: '2026-10-20T23:59:59.999Z' },
        summary: {
          totalCampaigns: 0,
          targeted: 0,
          sent: 0,
          delivered: 0,
          read: 0,
          replied: 0,
          failed: 0,
          deliveryRate: 0,
          readRate: 0,
          replyRate: 0,
          failureRate: 0,
        },
        campaigns: [],
        pagination: { total: 0, page: 1, limit: 10, totalPages: 1 },
      },
    });

    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('reports-empty')).toBeInTheDocument();
      expect(screen.getByText('No campaigns found')).toBeInTheDocument();
    });
  });

  it('5. Displays error banner on API failure and provides functional retry button', async () => {
    vi.mocked(api.analytics.getCampaigns).mockRejectedValueOnce(
      new Error('Database network timeout')
    );

    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('reports-error')).toBeInTheDocument();
      expect(screen.getByText('Database network timeout')).toBeInTheDocument();
    });

    // Mock successful retry
    vi.mocked(api.analytics.getCampaigns).mockResolvedValueOnce(mockCampaignData);

    fireEvent.click(screen.getByText('Retry'));

    await waitFor(() => {
      expect(screen.queryByTestId('reports-error')).not.toBeInTheDocument();
      expect(screen.getByTestId('kpi-total-campaigns')).toHaveTextContent('2');
    });
  });

  it('6. Switches to Audience tab and renders contact growth, stages, and segments', async () => {
    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.queryByTestId('reports-loading')).not.toBeInTheDocument();
    });

    // Switch to Audience & Contacts tab
    fireEvent.click(screen.getByTestId('tab-audience'));

    await waitFor(() => {
      expect(api.analytics.getAudience).toHaveBeenCalled();
    });

    expect(screen.getByText('Contact Growth & Compliance')).toBeInTheDocument();
    expect(screen.getByText('+120')).toBeInTheDocument(); // New contacts in period
    expect(screen.getByText('1,450')).toBeInTheDocument(); // Non-opted out
    expect(screen.getByText('VIP Clients')).toBeInTheDocument(); // Segment name
  });

  it('7. Switches to Responses tab and renders attribution and task resolution metrics', async () => {
    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.queryByTestId('reports-loading')).not.toBeInTheDocument();
    });

    // Switch to Responses & Tasks tab
    fireEvent.click(screen.getByTestId('tab-responses'));

    await waitFor(() => {
      expect(api.analytics.getResponses).toHaveBeenCalled();
    });

    expect(screen.getByText('Inbound Response Attribution')).toBeInTheDocument();
    expect(screen.getByText('Follow-Up Task Resolution')).toBeInTheDocument();
    expect(screen.getByText('Completion Rate: 65.79%')).toBeInTheDocument();
  });

  it('8. Handles column sorting in campaign comparison table', async () => {
    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('campaign-comparison-table')).toBeInTheDocument();
    });

    // Click 'Targeted' column header
    const targetedHeader = screen.getByText('Targeted');
    fireEvent.click(targetedHeader);

    await waitFor(() => {
      expect(api.analytics.getCampaigns).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: 'targeted', sortOrder: 'desc' })
      );
    });

    // Click again to toggle sort order to asc
    fireEvent.click(screen.getByText('Targeted'));

    await waitFor(() => {
      expect(api.analytics.getCampaigns).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: 'targeted', sortOrder: 'asc' })
      );
    });
  });

  it('9. Stale response protection: rapid filter changes do not allow outdated responses to overwrite latest state', async () => {
    let resolveFirst: any;
    const slowFirstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });

    vi.mocked(api.analytics.getCampaigns)
      .mockImplementationOnce(() => slowFirstPromise as any)
      .mockResolvedValueOnce({
        success: true,
        data: {
          ...mockCampaignData.data,
          summary: {
            ...mockCampaignData.data.summary,
            totalCampaigns: 99, // Newest response
          },
        },
      });

    render(
      <AuthProvider>
        <ReportsView />
      </AuthProvider>
    );

    // Quickly switch preset to 'today' before first request completes
    fireEvent.click(screen.getByTestId('preset-today'));

    // Wait for second request (for 'today') to finish and render 99
    await waitFor(() => {
      expect(screen.getByTestId('kpi-total-campaigns')).toHaveTextContent('99');
    });

    // Now resolve the older slow request with 2 campaigns
    resolveFirst(mockCampaignData);

    // Ensure state remained 99 (newer request) rather than being overwritten by 2 (older request)
    await waitFor(() => {
      expect(screen.getByTestId('kpi-total-campaigns')).toHaveTextContent('99');
    });
  });
});
