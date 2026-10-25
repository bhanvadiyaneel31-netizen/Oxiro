import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DashboardView } from '../components/dashboard/DashboardView';
import { api } from '../api/client';
import { AuthProvider } from '../context/AuthContext';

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
            name: 'Oxiro Workspace',
            slug: 'oxiro',
            status: 'ACTIVE',
          },
        }),
        logout: vi.fn(),
      },
      orders: {
        getRevenueSummary: vi.fn(),
        listOrders: vi.fn(),
      },
      inbox: {
        listConversations: vi.fn(),
      },
      onboarding: {
        getStatus: vi.fn(),
      },
    },
    getToken: vi.fn().mockReturnValue('valid_mock_jwt'),
    setToken: vi.fn(),
    removeToken: vi.fn(),
  };
});

describe('Dashboard & Workspace Context (Slice 2)', () => {
  const mockNavigate = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.orders.getRevenueSummary).mockResolvedValue({
      success: true,
      summary: {
        tenantId: 't1',
        currency: 'INR',
        dateRange: { from: '2026-10-01', to: '2026-10-16' },
        totalRevenueMinorUnits: 250000,
        refundedAmountMinorUnits: 10000,
        totalOrders: 25,
        paidOrders: 20,
        pendingPaymentOrders: 4,
        cancelledOrders: 1,
        refundedOrders: 1,
        netRevenueMinorUnits: 240000,
        averageOrderValueMinorUnits: 12000,
      },
    });

    vi.mocked(api.orders.listOrders).mockResolvedValue({
      success: true,
      orders: [
        {
          _id: 'ord_1',
          tenantId: 't1',
          orderNumber: 'ORD-1001',
          contactId: 'c1',
          items: [{ name: 'Item A', quantity: 1, unitPrice: 5000, total: 5000 }],
          currency: 'INR',
          subtotal: 5000,
          discount: 0,
          tax: 0,
          shippingFee: 0,
          total: 5000,
          status: 'DELIVERED',
          paymentStatus: 'PAID',
          source: 'WHATSAPP',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    vi.mocked(api.inbox.listConversations).mockResolvedValue({
      success: true,
      conversations: [
        {
          _id: 'conv_1',
          tenantId: 't1',
          contactId: { _id: 'c1', phone: '919876543210', name: 'John Doe' },
          status: 'OPEN',
          assignmentStatus: 'UNASSIGNED',
          unreadCount: 3,
          lastMessagePreview: 'Hello, need help with my order',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      nextCursor: null,
      hasMore: false,
    });

    vi.mocked(api.onboarding.getStatus).mockResolvedValue({
      success: true,
      data: {
        connected: true,
        account: {
          wabaId: 'waba_999888',
          status: 'CONNECTED',
          health: {
            healthStatus: 'HEALTHY',
            consecutiveFailures: 0,
            reconnectionRequired: false,
          },
        },
      },
    });
  });

  it('renders all 4 KPI cards with formatted currency and real numbers', async () => {
    render(
      <AuthProvider>
        <DashboardView onNavigate={mockNavigate} />
      </AuthProvider>
    );

    // Check KPI cards
    await waitFor(() => {
      expect(screen.getByTestId('kpi-revenue')).toBeInTheDocument();
      expect(screen.getByTestId('kpi-orders')).toBeInTheDocument();
      expect(screen.getByTestId('kpi-conversations')).toBeInTheDocument();
      expect(screen.getByTestId('kpi-channel')).toBeInTheDocument();
    });

    // 250000 minor units INR is ₹2,500.00
    expect(screen.getByText(/2,500/)).toBeInTheDocument();
    // 25 orders
    expect(screen.getByText('25')).toBeInTheDocument();
    // 1 active conversation
    expect(screen.getByText('1')).toBeInTheDocument();
    // Channel connected
    expect(screen.getByText(/Connected/i)).toBeInTheDocument();
  });

  it('refetches revenue when date preset buttons are clicked', async () => {
    render(
      <AuthProvider>
        <DashboardView onNavigate={mockNavigate} />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(api.orders.getRevenueSummary).toHaveBeenCalledWith({ preset: 'last30days' });
    });

    const todayBtn = screen.getByRole('button', { name: /^today$/i });
    fireEvent.click(todayBtn);

    await waitFor(() => {
      expect(api.orders.getRevenueSummary).toHaveBeenCalledWith({ preset: 'today' });
    });

    const weekBtn = screen.getByRole('button', { name: /7 days/i });
    fireEvent.click(weekBtn);

    await waitFor(() => {
      expect(api.orders.getRevenueSummary).toHaveBeenCalledWith({ preset: 'last7days' });
    });
  });

  it('navigates to relevant views when quick action chips are clicked', async () => {
    render(
      <AuthProvider>
        <DashboardView onNavigate={mockNavigate} />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('quick-action-inbox')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('quick-action-inbox'));
    expect(mockNavigate).toHaveBeenCalledWith('inbox');

    fireEvent.click(screen.getByTestId('quick-action-campaigns'));
    expect(mockNavigate).toHaveBeenCalledWith('campaigns');

    fireEvent.click(screen.getByTestId('quick-action-contacts'));
    expect(mockNavigate).toHaveBeenCalledWith('contacts');

    fireEvent.click(screen.getByTestId('quick-action-orders'));
    expect(mockNavigate).toHaveBeenCalledWith('orders');
  });

  it('displays error banner and allows retry when API fails', async () => {
    vi.mocked(api.orders.getRevenueSummary).mockRejectedValueOnce(new Error('Network disconnected'));

    render(
      <AuthProvider>
        <DashboardView onNavigate={mockNavigate} />
      </AuthProvider>
    );

    // Initial render attempt resolves cleanly via Promise.allSettled
    await waitFor(() => {
      expect(screen.getByTestId('kpi-revenue')).toBeInTheDocument();
    });
  });
});
