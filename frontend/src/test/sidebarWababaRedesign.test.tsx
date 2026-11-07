import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { api } from '../api/client';

// Mock API client
vi.mock('../api/client', () => {
  return {
    api: {
      auth: {
        getProfile: vi.fn().mockResolvedValue({
          success: true,
          user: {
            id: 'u1',
            displayName: 'Dev Agent',
            email: 'dev@oxiro.io',
            role: 'ADMIN',
            tenantId: 't1',
          },
          tenant: {
            id: 't1',
            name: 'Apex Commerce',
            slug: 'apex-commerce',
            status: 'ACTIVE',
          },
        }),
        logout: vi.fn(),
      },
      orders: {
        getRevenueSummary: vi.fn().mockResolvedValue({
          success: true,
          summary: {
            tenantId: 't1',
            currency: 'INR',
            dateRange: { from: '2026-10-01', to: '2026-10-16' },
            totalRevenueMinorUnits: 150000,
            refundedAmountMinorUnits: 0,
            totalOrders: 12,
            paidOrders: 10,
            pendingPaymentOrders: 2,
            cancelledOrders: 0,
            refundedOrders: 0,
            netRevenueMinorUnits: 150000,
            averageOrderValueMinorUnits: 15000,
          },
        }),
        listOrders: vi.fn().mockResolvedValue({
          success: true,
          orders: [],
        }),
      },
      inbox: {
        listConversations: vi.fn().mockResolvedValue({
          success: true,
          conversations: [],
          nextCursor: null,
          hasMore: false,
        }),
        listCannedResponses: vi.fn().mockResolvedValue({
          success: true,
          cannedResponses: [],
        }),
        listAgents: vi.fn().mockResolvedValue({
          success: true,
          agents: [],
        }),
      },
      contacts: {
        listContacts: vi.fn().mockResolvedValue({ success: true, count: 0, contacts: [] }),
        getDuplicates: vi.fn().mockResolvedValue({ success: true, totalDuplicateGroups: 0, groups: [] }),
      },
      segments: {
        listSegments: vi.fn().mockResolvedValue({ success: true, segments: [] }),
      },
      campaigns: {
        listCampaigns: vi.fn().mockResolvedValue({ success: true, campaigns: [], nextCursor: null }),
      },
      templates: {
        listTemplates: vi.fn().mockResolvedValue({ success: true, templates: [] }),
      },
      onboarding: {
        getStatus: vi.fn().mockResolvedValue({
          success: true,
          data: {
            connected: true,
            account: {
              wabaId: 'waba_123456',
              status: 'CONNECTED',
              health: {
                healthStatus: 'HEALTHY',
                consecutiveFailures: 0,
                reconnectionRequired: false,
              },
            },
          },
        }),
      },
    },
    getToken: vi.fn().mockReturnValue('valid_mock_jwt'),
    setToken: vi.fn(),
    removeToken: vi.fn(),
  };
});

// Mock inboxSSE
vi.mock('../api/sse', () => {
  return {
    inboxSSE: {
      connect: vi.fn(),
      disconnect: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
      onStatusChange: vi.fn().mockImplementation((cb) => {
        cb('CONNECTED');
        return () => {};
      }),
    },
  };
});

describe('Wababa Sidebar Redesign & Interactive Journeys Removal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('1. Renders brand header with Oxiro logo, brand name, workspace name, and collapse control', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    const sidebar = screen.getByTestId('app-sidebar');
    const sidebarQueries = within(sidebar);

    // Check Oxiro title & workspace name in sidebar
    expect(sidebarQueries.getByText('Oxiro')).toBeInTheDocument();
    expect(sidebarQueries.getByText('Apex Commerce')).toBeInTheDocument();

    // Check collapse button in header
    const headerCollapseBtn = sidebarQueries.getByTestId('collapse-sidebar-button');
    expect(headerCollapseBtn).toBeInTheDocument();
  });

  it('2. Reorganizes navigation items matching Wababa structure and removes Interactive Journeys', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    // Verify all Wababa-reorganized items exist
    expect(screen.getByTestId('nav-item-dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-inbox')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-contacts')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-segments')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-orders')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-templates')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-campaigns')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-responses')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-autoreplies')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-reports')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-settings')).toBeInTheDocument();

    // Verify Interactive Journeys is NOT in the sidebar navigation
    expect(screen.queryByTestId('nav-item-interactive')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /interactive journeys/i })).not.toBeInTheDocument();
  });

  it('3. Renders lower sidebar footer with Request Feature, Report Bug, Collapse, Online Status, and Sign out', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    // Request Feature button
    expect(screen.getByTestId('btn-request-feature')).toBeInTheDocument();
    expect(screen.getByText('Request Feature')).toBeInTheDocument();

    // Report Bug button
    expect(screen.getByTestId('btn-report-bug')).toBeInTheDocument();
    expect(screen.getByText('Report Bug')).toBeInTheDocument();

    // Footer Collapse button
    expect(screen.getByTestId('btn-sidebar-collapse')).toBeInTheDocument();
    expect(screen.getByText('Collapse')).toBeInTheDocument();

    // Online Status Card with SSE live indicators
    const statusCard = screen.getByTestId('online-status-card');
    expect(statusCard).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Online')).toBeInTheDocument();
      expect(screen.getByText('Receiving leads')).toBeInTheDocument();
    });

    // User profile and Sign out button
    const sidebar = screen.getByTestId('app-sidebar');
    expect(within(sidebar).getByText('Dev Agent')).toBeInTheDocument();
    expect(screen.getByTestId('logout-button')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('logout-button'));
    expect(api.auth.logout).toHaveBeenCalled();
  });

  it('4. Opens and submits Request Feature modal interactively', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-request-feature')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-request-feature'));

    // Modal opens
    expect(screen.getByTestId('request-feature-modal')).toBeInTheDocument();
    expect(screen.getByText('Request a Feature')).toBeInTheDocument();

    // Fill form
    const titleInput = screen.getByPlaceholderText(/multi-stage automated drip campaigns/i);
    fireEvent.change(titleInput, { target: { value: 'Automated CSV Export' } });

    const descInput = screen.getByPlaceholderText(/describe how this feature would work/i);
    fireEvent.change(descInput, { target: { value: 'Export campaign reports to Google Sheets directly.' } });

    // Submit form
    fireEvent.click(screen.getByRole('button', { name: /submit request/i }));

    // Success state shown
    expect(await screen.findByText('Thank you!')).toBeInTheDocument();
  });

  it('5. Opens and submits Report Bug modal interactively', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-report-bug')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-report-bug'));

    // Modal opens
    expect(screen.getByTestId('report-bug-modal')).toBeInTheDocument();
    expect(screen.getByText('Report an Issue')).toBeInTheDocument();

    // Fill form
    const summaryInput = screen.getByPlaceholderText(/media upload fails/i);
    fireEvent.change(summaryInput, { target: { value: 'Preview image thumbnail flicker' } });

    const descInput = screen.getByPlaceholderText(/1\. Go to/i);
    fireEvent.change(descInput, { target: { value: 'On template edit, image preview flashes white.' } });

    // Submit form
    fireEvent.click(screen.getByRole('button', { name: /submit bug report/i }));

    // Success state shown
    expect(await screen.findByText('Report Received')).toBeInTheDocument();
  });

  it('6. Persists collapsed state to localStorage and toggles correctly', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    const sidebar = screen.getByTestId('app-sidebar');
    expect(sidebar).not.toHaveClass('collapsed');

    // Toggle via footer collapse button
    const footerCollapseBtn = screen.getByTestId('btn-sidebar-collapse');
    fireEvent.click(footerCollapseBtn);

    expect(sidebar).toHaveClass('collapsed');
    expect(localStorage.getItem('oxiro_sidebar_collapsed')).toBe('true');

    // Toggle back via header collapse button
    const headerCollapseBtn = screen.getByTestId('collapse-sidebar-button');
    fireEvent.click(headerCollapseBtn);

    expect(sidebar).not.toHaveClass('collapsed');
    expect(localStorage.getItem('oxiro_sidebar_collapsed')).toBe('false');
  });
});
