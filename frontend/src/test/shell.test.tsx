import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
            name: 'Oxiro Staging',
            slug: 'oxiro-staging',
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

describe('Application Shell & Navigation (Slice 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders application shell with sidebar and lands on Dashboard by default without redundant header', async () => {
    render(<App />);

    // Wait for auth to resolve and main layout to render
    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
      expect(screen.queryByTestId('app-header')).not.toBeInTheDocument();
    });

    // Check header info
    expect(screen.getByRole('heading', { level: 1, name: /workspace overview/i })).toBeInTheDocument();
    expect(screen.getAllByText('Oxiro Staging')[0]).toBeInTheDocument();
    expect(screen.getAllByText('Dev Agent')[0]).toBeInTheDocument();

    // Check dashboard view loaded
    expect(await screen.findByTestId('dashboard-view')).toBeInTheDocument();
  });

  it('renders all 7 navigation modules in the sidebar', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    expect(screen.getByTestId('nav-item-dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-inbox')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-contacts')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-segments')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-campaigns')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-templates')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-orders')).toBeInTheDocument();
    expect(screen.getByTestId('nav-item-settings')).toBeInTheDocument();
  });

  it('switches views when clicking sidebar navigation items', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    // Navigate to Campaigns
    fireEvent.click(screen.getByTestId('nav-item-campaigns'));
    expect(screen.getAllByRole('heading', { name: /campaigns/i }).length).toBeGreaterThan(0);

    // Navigate to Segments
    fireEvent.click(screen.getByTestId('nav-item-segments'));
    expect(screen.getAllByRole('heading', { name: /audience segments/i }).length).toBeGreaterThan(0);

    // Navigate to Orders
    fireEvent.click(screen.getByTestId('nav-item-orders'));
    expect(screen.getAllByRole('heading', { name: /orders & commerce/i }).length).toBeGreaterThan(0);

    // Navigate to Templates
    fireEvent.click(screen.getByTestId('nav-item-templates'));
    expect(screen.getAllByRole('heading', { name: /templates/i }).length).toBeGreaterThan(0);

    // Navigate to Contacts
    fireEvent.click(screen.getByTestId('nav-item-contacts'));
    expect(screen.getAllByRole('heading', { name: /contacts & leads/i }).length).toBeGreaterThan(0);

    // Navigate to Settings
    fireEvent.click(screen.getByTestId('nav-item-settings'));
    expect(screen.getAllByRole('heading', { name: /settings/i }).length).toBeGreaterThan(0);

    // Navigate back to Dashboard
    fireEvent.click(screen.getByTestId('nav-item-dashboard'));
    expect(screen.getByRole('heading', { level: 1, name: /workspace overview/i })).toBeInTheDocument();
  });

  it('toggles sidebar collapse state when collapse button is clicked', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    const sidebar = screen.getByTestId('app-sidebar');
    expect(sidebar).not.toHaveClass('collapsed');

    const collapseBtn = screen.getByRole('button', { name: /collapse sidebar/i });
    fireEvent.click(collapseBtn);

    expect(sidebar).toHaveClass('collapsed');

    const expandBtn = screen.getByRole('button', { name: /expand sidebar/i });
    fireEvent.click(expandBtn);

    expect(sidebar).not.toHaveClass('collapsed');
  });

  it('triggers logout when logout button is clicked', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('app-sidebar')).toBeInTheDocument();
    });

    const logoutBtn = screen.getByTestId('logout-button');
    fireEvent.click(logoutBtn);

    expect(api.auth.logout).toHaveBeenCalled();
  });
});
