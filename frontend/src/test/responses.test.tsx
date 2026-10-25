import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { ResponsesView } from '../components/responses/ResponsesView';
import { api } from '../api/client';

vi.mock('../api/client', () => {
  return {
    api: {
      followUps: {
        list: vi.fn(),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        complete: vi.fn(),
        snooze: vi.fn(),
        cancel: vi.fn(),
        delete: vi.fn(),
        getStats: vi.fn(),
      },
      responses: {
        list: vi.fn(),
        get: vi.fn(),
        update: vi.fn(),
        getStats: vi.fn(),
      },
      contacts: {
        listContacts: vi.fn(),
      },
      inbox: {
        listAgents: vi.fn(),
      },
    },
  };
});

vi.mock('../api/sse', () => {
  return {
    inboxSSE: {
      subscribe: vi.fn(() => () => {}),
      connect: vi.fn(),
      disconnect: vi.fn(),
      onStatusChange: vi.fn(() => () => {}),
    },
  };
});

describe('Responses & Follow-ups Management View', () => {
  const mockFollowUps = [
    {
      _id: 'fu_1',
      tenantId: 'tenant_1',
      contactId: {
        _id: 'contact_1',
        name: 'Rahul Mehta',
        phone: '+919876543210',
      },
      conversationId: 'conv_1',
      title: 'Call back regarding enterprise pricing',
      description: 'Discuss discount for 50+ agent seats',
      dueAt: new Date(Date.now() - 3600000).toISOString(), // 1 hour ago = overdue
      priority: 'URGENT',
      status: 'PENDING',
      type: 'CALL',
      snoozeCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      _id: 'fu_2',
      tenantId: 'tenant_1',
      contactId: {
        _id: 'contact_2',
        name: 'Anita Desai',
        phone: '+919876543211',
      },
      conversationId: 'conv_2',
      title: 'Send product catalog and brochure',
      description: 'Lead expressed high interest',
      dueAt: new Date(Date.now() + 3600000).toISOString(), // due today
      priority: 'HIGH',
      status: 'PENDING',
      type: 'WHATSAPP_MESSAGE',
      snoozeCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  const mockFollowUpStats = {
    total: 2,
    pending: 2,
    inProgress: 0,
    overdue: 1,
    dueToday: 1,
    completed: 0,
    snoozed: 0,
    cancelled: 0,
    urgentOrHighCount: 2,
  };

  const mockResponses = [
    {
      _id: 'resp_1',
      tenantId: 'tenant_1',
      contactId: {
        _id: 'contact_1',
        name: 'Rahul Mehta',
        phone: '+919876543210',
      },
      conversationId: 'conv_1',
      messageId: 'msg_1',
      campaignName: 'Diwali Mega Sale 2026',
      contactPhone: '+919876543210',
      contactName: 'Rahul Mehta',
      responseText: 'Yes, please share the enterprise pricing plan!',
      receivedAt: new Date().toISOString(),
      sentiment: 'POSITIVE',
      intent: 'INTERESTED',
      status: 'NEW',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      _id: 'resp_2',
      tenantId: 'tenant_1',
      contactId: {
        _id: 'contact_2',
        name: 'Anita Desai',
        phone: '+919876543211',
      },
      conversationId: 'conv_2',
      messageId: 'msg_2',
      campaignName: undefined,
      contactPhone: '+919876543211',
      contactName: 'Anita Desai',
      responseText: 'Can you help with invoice download?',
      receivedAt: new Date().toISOString(),
      sentiment: 'QUESTION',
      intent: 'SUPPORT',
      status: 'NEW',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  const mockResponseStats = {
    total: 2,
    byStatus: {
      NEW: 2,
      ASSIGNED: 0,
      FOLLOW_UP_SCHEDULED: 0,
      HANDLED: 0,
      ARCHIVED: 0,
    },
    byIntent: {
      INTERESTED: 1,
      NOT_INTERESTED: 0,
      QUESTION: 0,
      SUPPORT: 1,
      OPT_OUT: 0,
      GENERAL: 0,
    },
    bySentiment: {
      POSITIVE: 1,
      NEUTRAL: 0,
      NEGATIVE: 0,
      QUESTION: 1,
    },
    campaignAttributedCount: 1,
    organicCount: 1,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.followUps.list).mockResolvedValue({
      success: true,
      followUps: mockFollowUps as any,
      total: 2,
      page: 1,
      limit: 15,
      totalPages: 1,
    });

    vi.mocked(api.followUps.getStats).mockResolvedValue({
      success: true,
      stats: mockFollowUpStats,
    });

    vi.mocked(api.responses.list).mockResolvedValue({
      success: true,
      responses: mockResponses as any,
      total: 2,
      page: 1,
      limit: 15,
      totalPages: 1,
    });

    vi.mocked(api.responses.getStats).mockResolvedValue({
      success: true,
      stats: mockResponseStats,
    });

    vi.mocked(api.contacts.listContacts).mockResolvedValue({
      success: true,
      contacts: [
        { _id: 'contact_1', phone: '+919876543210', name: 'Rahul Mehta' },
        { _id: 'contact_2', phone: '+919876543211', name: 'Anita Desai' },
      ] as any,
      total: 2,
      page: 1,
      limit: 100,
      totalPages: 1,
    });

    vi.mocked(api.inbox.listAgents).mockResolvedValue({
      success: true,
      agents: [{ _id: 'agent_1', displayName: 'Agent Sarah', email: 'sarah@oxiro.io' }] as any,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('1. Renders Follow-up Tasks view with KPI cards and task list', async () => {
    render(<ResponsesView />);

    await waitFor(() => {
      expect(screen.getByText('Responses & Follow-ups')).toBeInTheDocument();
      expect(screen.getByText('Call back regarding enterprise pricing')).toBeInTheDocument();
      expect(screen.getByText('Send product catalog and brochure')).toBeInTheDocument();
      expect(screen.getByText('Overdue Tasks')).toBeInTheDocument();
      expect(screen.getByText('Due Today')).toBeInTheDocument();
    });

    expect(api.followUps.list).toHaveBeenCalled();
    expect(api.followUps.getStats).toHaveBeenCalled();
  });

  it('2. Switches to Campaign Responses tab and displays classified responses', async () => {
    render(<ResponsesView />);

    await waitFor(() => {
      expect(screen.getByTestId('tab-responses')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('tab-responses'));

    await waitFor(() => {
      expect(screen.getByTestId('response-card-resp_1')).toBeInTheDocument();
      expect(screen.getByText(/Yes, please share the enterprise pricing plan!/i)).toBeInTheDocument();
      expect(screen.getByText(/Can you help with invoice download/i)).toBeInTheDocument();
      expect(screen.getByText(/Diwali Mega Sale 2026/i)).toBeInTheDocument();
      expect(screen.getByText(/Direct Inbound/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Interested/i).length).toBeGreaterThan(0);
    });

    expect(api.responses.list).toHaveBeenCalled();
    expect(api.responses.getStats).toHaveBeenCalled();
  });

  it('3. Completes a follow-up task with resolution notes', async () => {
    vi.mocked(api.followUps.complete).mockResolvedValue({
      success: true,
      followUp: { ...mockFollowUps[0], status: 'COMPLETED' } as any,
    });

    render(<ResponsesView />);

    await waitFor(() => {
      expect(screen.getByTestId('task-card-fu_1')).toBeInTheDocument();
    });

    // Click complete button
    fireEvent.click(screen.getByTestId('btn-complete-fu_1'));

    // Modal should appear
    await waitFor(() => {
      expect(screen.getByText('Complete Follow-up Task')).toBeInTheDocument();
    });

    // Enter completion notes and confirm
    const textarea = screen.getByPlaceholderText(/Spoke with customer/i);
    fireEvent.change(textarea, { target: { value: 'Confirmed 20 seats demo for Monday' } });

    fireEvent.click(screen.getByTestId('btn-confirm-complete'));

    await waitFor(() => {
      expect(api.followUps.complete).toHaveBeenCalledWith('fu_1', 'Confirmed 20 seats demo for Monday');
    });
  });

  it('4. Snoozes a follow-up task to a future timestamp', async () => {
    vi.mocked(api.followUps.snooze).mockResolvedValue({
      success: true,
      followUp: { ...mockFollowUps[0], status: 'SNOOZED' } as any,
    });

    render(<ResponsesView />);

    await waitFor(() => {
      expect(screen.getByTestId('task-card-fu_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-snooze-fu_1'));

    await waitFor(() => {
      expect(screen.getByText('Snooze Follow-up Task')).toBeInTheDocument();
    });

    // Click preset "+3 Hours"
    fireEvent.click(screen.getByText('+3 Hours'));

    // Confirm snooze
    fireEvent.click(screen.getByTestId('btn-confirm-snooze'));

    await waitFor(() => {
      expect(api.followUps.snooze).toHaveBeenCalledWith('fu_1', expect.any(String));
    });
  });

  it('5. Creates a new follow-up task via modal form submission', async () => {
    vi.mocked(api.followUps.create).mockResolvedValue({
      success: true,
      followUp: mockFollowUps[0] as any,
    });

    render(<ResponsesView />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-create-followup')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-create-followup'));

    await waitFor(() => {
      expect(screen.getByText('Schedule Follow-up Task')).toBeInTheDocument();
    });

    // Fill form
    fireEvent.change(screen.getByLabelText(/Contact \/ Lead/i), { target: { value: 'contact_1' } });
    fireEvent.change(screen.getByPlaceholderText(/Call back about pricing demo/i), {
      target: { value: 'Discuss custom WhatsApp template' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Follow-up Task/i }));

    await waitFor(() => {
      expect(api.followUps.create).toHaveBeenCalledWith(
        expect.objectContaining({
          contactId: 'contact_1',
          title: 'Discuss custom WhatsApp template',
        })
      );
    });
  });

  it('6. Quick-schedules follow-up directly from customer response card', async () => {
    render(<ResponsesView />);

    await waitFor(() => {
      expect(screen.getByTestId('tab-responses')).toBeInTheDocument();
    });

    // Navigate to responses
    fireEvent.click(screen.getByTestId('tab-responses'));

    await waitFor(() => {
      expect(screen.getByTestId('response-card-resp_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-schedule-resp_1'));

    // Modal should be opened pre-filled with the contact and title
    await waitFor(() => {
      expect(screen.getByText('Schedule Follow-up Task')).toBeInTheDocument();
      expect(screen.getByDisplayValue(/Follow up with Rahul Mehta/i)).toBeInTheDocument();
    });
  });
});
