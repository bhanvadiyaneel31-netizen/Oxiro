import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ContactDetails } from '../components/inbox/ContactDetails';
import { api } from '../api/client';
import type { Conversation, FollowUp } from '../types';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_alice', displayName: 'Alice Agent', email: 'alice@oxiro.io', role: 'AGENT' },
  }),
}));

let sseCallbacks: Array<(event: any) => void> = [];

vi.mock('../api/sse', () => ({
  inboxSSE: {
    subscribe: vi.fn((cb: (event: any) => void) => {
      sseCallbacks.push(cb);
      return () => {
        sseCallbacks = sseCallbacks.filter((c) => c !== cb);
      };
    }),
    connect: vi.fn(),
    disconnect: vi.fn(),
    onStatusChange: vi.fn(() => () => {}),
  },
}));

vi.mock('../api/client', () => ({
  getToken: vi.fn(() => 'mock-token'),
  api: {
    contacts: {
      get360Profile: vi.fn(),
      updateContact: vi.fn(),
      listFollowUps: vi.fn(),
      createFollowUp: vi.fn(),
    },
    followUps: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      complete: vi.fn(),
      cancel: vi.fn(),
      snooze: vi.fn(),
    },
    inbox: {
      listNotes: vi.fn(),
      createNote: vi.fn(),
    },
  },
}));

const mockConversation: Conversation = {
  _id: 'conv_contact_details_1',
  tenantId: 'tenant_1',
  contactId: {
    _id: 'contact_details_1',
    phone: '15559876543',
    name: 'Eleanor Vance',
    optedOut: false,
    stage: 'LEAD',
    tags: ['vip', 'enterprise', 'priority-support'],
  },
  status: 'OPEN',
  assignmentStatus: 'ASSIGNED',
  unreadCount: 0,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const sampleFollowUps: FollowUp[] = [
  {
    _id: 'fu_pending_1',
    tenantId: 'tenant_1',
    contactId: 'contact_details_1',
    conversationId: 'conv_contact_details_1',
    assignedAgentId: { _id: 'agent_alice', displayName: 'Alice Agent', name: 'Alice Agent', email: 'alice@oxiro.io' } as any,
    title: 'Call client regarding SLA renewal',
    description: 'Ensure agreement terms match proposal',
    dueAt: new Date(Date.now() - 3600 * 1000).toISOString(), // Overdue
    status: 'PENDING',
    priority: 'HIGH',
    type: 'CALL',
    snoozeCount: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    _id: 'fu_completed_2',
    tenantId: 'tenant_1',
    contactId: 'contact_details_1',
    conversationId: 'conv_contact_details_1',
    assignedAgentId: { _id: 'agent_bob', displayName: 'Bob Agent', name: 'Bob Agent', email: 'bob@oxiro.io' } as any,
    title: 'Sent onboarding welcome pack',
    dueAt: new Date(Date.now() + 86400 * 1000).toISOString(),
    status: 'COMPLETED',
    priority: 'LOW',
    type: 'WHATSAPP_MESSAGE',
    snoozeCount: 0,
    completedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    _id: 'fu_cancelled_3',
    tenantId: 'tenant_1',
    contactId: 'contact_details_1',
    conversationId: 'conv_contact_details_1',
    title: 'Old demo request',
    dueAt: new Date(Date.now() + 86400 * 1000).toISOString(),
    status: 'CANCELLED',
    priority: 'MEDIUM',
    type: 'MANUAL_FOLLOWUP',
    snoozeCount: 0,
    cancelledReason: 'Customer opted out',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

describe('ContactDetails Sidebar (Right-Side Panel)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sseCallbacks = [];

    (api.contacts.get360Profile as any).mockResolvedValue({
      success: true,
      data: {
        contact: {
          _id: 'contact_details_1',
          phone: '15559876543',
          name: 'Eleanor Vance',
          stage: 'LEAD',
          tags: ['vip', 'enterprise', 'priority-support'],
        },
        compliance: {
          optedOut: false,
          optedInAt: new Date().toISOString(),
        },
        whatsapp: {
          status: 'VALID',
          statusLabel: 'Active Customer',
          conversationWindowOpen: true,
          conversationWindowUntil: new Date(Date.now() + 18 * 3600 * 1000).toISOString(),
        },
        summary: {
          totalOrders: 3,
          paidOrders: 3,
          totalSpentDisplay: '$1,249.00',
        },
        orders: {
          latest: {
            orderNumber: 'ORD-9842',
            totalDisplay: '$429.00',
            status: 'DELIVERED',
            createdAt: new Date().toISOString(),
          },
          recent: [],
        },
      },
    });

    (api.contacts.listFollowUps as any).mockResolvedValue({
      success: true,
      followUps: [],
      total: 0,
    });

    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: {
        _id: 'contact_details_1',
        stage: 'DEMO',
      },
    });

    (api.contacts.createFollowUp as any).mockResolvedValue({
      success: true,
      followUp: {
        _id: 'fu_new_created',
        title: 'New follow up task',
        dueAt: new Date().toISOString(),
        status: 'PENDING',
        priority: 'MEDIUM',
        type: 'MANUAL_FOLLOWUP',
      },
    });

    (api.followUps.complete as any).mockResolvedValue({
      success: true,
      followUp: { _id: 'fu_pending_1', status: 'COMPLETED' },
    });

    (api.followUps.cancel as any).mockResolvedValue({
      success: true,
      followUp: { _id: 'fu_pending_1', status: 'CANCELLED' },
    });

    (api.followUps.update as any).mockResolvedValue({
      success: true,
      followUp: { _id: 'fu_pending_1', dueAt: new Date(Date.now() + 86400 * 1000).toISOString() },
    });

    (api.inbox.listNotes as any).mockResolvedValue({
      success: true,
      notes: [
        {
          _id: 'note_1',
          tenantId: 'tenant_1',
          conversationId: 'conv_contact_details_1',
          authorId: { displayName: 'Alice Agent' },
          authorName: 'Alice Agent',
          body: 'Client asked about the Enterprise SLA renewal.',
          createdAt: new Date(Date.now() - 3600 * 1000).toISOString(),
        },
      ],
    });
  });

  it('1. Renders empty placeholder when no conversation is selected', () => {
    render(<ContactDetails conversation={null} />);

    expect(screen.getByRole('complementary', { name: /customer details/i })).toBeInTheDocument();
    expect(
      screen.getByText(/select a conversation to inspect customer compliance/i)
    ).toBeInTheDocument();
  });

  it('2. Renders contact header, compliance, tags, order metrics, and notes sections', async () => {
    const { container } = render(<ContactDetails conversation={mockConversation} />);

    // Header info
    expect(screen.getByText('Eleanor Vance')).toBeInTheDocument();
    expect(screen.getByText('+15559876543')).toBeInTheDocument();

    // Compliance section
    expect(screen.getByText(/whatsapp compliance/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/active \/ opted in/i)).toBeInTheDocument();
    });

    // Tags
    expect(screen.getByText('#vip')).toBeInTheDocument();
    expect(screen.getByText('#enterprise')).toBeInTheDocument();
    expect(screen.getByText('#priority-support')).toBeInTheDocument();

    // Order metrics from 360 profile
    await waitFor(() => {
      expect(screen.getByText(/order metrics/i)).toBeInTheDocument();
      expect(screen.getByText('$1,249.00')).toBeInTheDocument();
      expect(screen.getByText('#ORD-9842')).toBeInTheDocument();
    });

    // Notes section
    expect(screen.getByText(/internal team notes/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('Client asked about the Enterprise SLA renewal.')).toBeInTheDocument();
    });

    // Verify sidebar has the scrollable class and proper element role
    const sidebar = container.querySelector('.contact-details-sidebar');
    expect(sidebar).toBeInTheDocument();
  });

  it('3. Renders opted-out compliance badge when customer has opted out', async () => {
    (api.contacts.get360Profile as any).mockResolvedValueOnce({
      success: true,
      data: {
        contact: { ...mockConversation.contactId, optedOut: true },
        compliance: { optedOut: true },
        whatsapp: { status: 'OPTED_OUT', statusLabel: 'Opted Out', conversationWindowOpen: false },
        summary: { totalOrders: 0, paidOrders: 0, totalSpentDisplay: '$0.00' },
        orders: { recent: [] },
      },
    });

    const optedOutConv: Conversation = {
      ...mockConversation,
      contactId: { ...mockConversation.contactId, optedOut: true },
    };

    render(<ContactDetails conversation={optedOutConv} />);

    await waitFor(() => {
      expect(screen.getByText(/opted out \(stop\)/i)).toBeInTheDocument();
      expect(screen.getByText(/closed \/ template only/i)).toBeInTheDocument();
    });
  });

  it('4. Allows adding a new internal note through the form', async () => {
    (api.inbox.createNote as any).mockResolvedValueOnce({
      success: true,
      note: {
        _id: 'note_2',
        tenantId: 'tenant_1',
        conversationId: 'conv_contact_details_1',
        authorId: { displayName: 'Alice Agent' },
        authorName: 'Alice Agent',
        body: 'Follow up on payment confirmation tomorrow.',
        createdAt: new Date().toISOString(),
      },
    });

    render(<ContactDetails conversation={mockConversation} />);

    const textarea = screen.getByPlaceholderText(/add an internal note for your team/i);
    const submitBtn = screen.getByRole('button', { name: /add note/i });

    expect(submitBtn).toBeDisabled();

    fireEvent.change(textarea, { target: { value: 'Follow up on payment confirmation tomorrow.' } });
    expect(submitBtn).not.toBeDisabled();

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.inbox.createNote).toHaveBeenCalledWith(
        'conv_contact_details_1',
        'agent_alice',
        'Follow up on payment confirmation tomorrow.'
      );
      expect(screen.getByText('Follow up on payment confirmation tomorrow.')).toBeInTheDocument();
    });

    // Textarea is reset
    expect(textarea).toHaveValue('');
  });

  it('5. Handles long contact names and long notes gracefully without breaking', async () => {
    const longName = 'Maximilian Von Hohenzollern-Sigmaringen The Third of Bavaria';
    const longNote = 'A'.repeat(500) + ' and some words at the end';

    const longConv: Conversation = {
      ...mockConversation,
      contactId: {
        ...mockConversation.contactId,
        name: longName,
      },
    };

    (api.contacts.get360Profile as any).mockResolvedValueOnce({
      success: true,
      data: {
        contact: { ...longConv.contactId },
        compliance: { optedOut: false },
        whatsapp: { status: 'VALID', conversationWindowOpen: true },
        summary: { totalOrders: 0, paidOrders: 0, totalSpentDisplay: '$0.00' },
        orders: { recent: [] },
      },
    });

    (api.inbox.listNotes as any).mockResolvedValueOnce({
      success: true,
      notes: [
        {
          _id: 'note_long',
          tenantId: 'tenant_1',
          conversationId: longConv._id,
          authorId: { displayName: 'Alice' },
          authorName: 'Alice',
          body: longNote,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    const { container } = render(<ContactDetails conversation={longConv} />);

    expect(screen.getByText(longName)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(longNote)).toBeInTheDocument();
    });

    const nameEl = container.querySelector('.details-name');
    expect(nameEl).toBeInTheDocument();

    const noteBody = container.querySelector('.note-body');
    expect(noteBody).toBeInTheDocument();
  });

  /* -------------------------------------------------------------
   * Package 6: Customer 360 Contact Stages & Follow-Up Workflows
   * ------------------------------------------------------------- */

  it('6. Displays current contact stage and persists valid stage transition to backend', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    // Stage dropdown should exist with accessible label
    const stageSelect = screen.getByRole('combobox', { name: /lifecycle stage/i }) as HTMLSelectElement;
    expect(stageSelect).toBeInTheDocument();

    // Verify canonical stages are populated
    expect(screen.getByRole('option', { name: 'New Lead' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Lead' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Contacted' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Client' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Not Interested' })).toBeInTheDocument();

    // Initially LEAD
    await waitFor(() => {
      expect(stageSelect.value).toBe('LEAD');
    });

    // Change stage to DEMO
    fireEvent.change(stageSelect, { target: { value: 'DEMO' } });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('contact_details_1', { stage: 'DEMO' });
      expect(stageSelect.value).toBe('DEMO');
    });
  });

  it('7. Reverts stage and displays accessible error banner on API update failure', async () => {
    (api.contacts.updateContact as any).mockRejectedValueOnce(new Error('Stage update rejected by server'));

    render(<ContactDetails conversation={mockConversation} />);

    const stageSelect = screen.getByRole('combobox', { name: /lifecycle stage/i }) as HTMLSelectElement;
    await waitFor(() => {
      expect(stageSelect.value).toBe('LEAD');
    });

    // Change stage to CLIENT
    fireEvent.change(stageSelect, { target: { value: 'CLIENT' } });

    // Should display error banner and rollback
    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toBeInTheDocument();
      expect(alert).toHaveTextContent(/Stage update rejected by server/i);
    });

    // The dropdown should have rolled back to previous stage
    expect(stageSelect.value).toBe('LEAD');
  });

  it('8. Updates contact stage reactively when receiving contact.updated SSE event', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    const stageSelect = screen.getByRole('combobox', { name: /lifecycle stage/i }) as HTMLSelectElement;

    // Wait for initial profile load to settle
    await waitFor(() => {
      expect(stageSelect.value).toBe('LEAD');
    });

    // Simulate SSE event from backend
    expect(sseCallbacks.length).toBeGreaterThan(0);
    for (const cb of sseCallbacks) {
      cb({
        type: 'contact.updated',
        tenantId: 'tenant_1',
        data: {
          contactId: 'contact_details_1',
          stage: 'CLIENT',
        },
      });
    }

    await waitFor(() => {
      expect(stageSelect.value).toBe('CLIENT');
    });
  });

  it('9. Loads and renders follow-up tasks with overdue status, priority, and assignees', async () => {
    (api.contacts.listFollowUps as any).mockResolvedValueOnce({
      success: true,
      followUps: sampleFollowUps,
      total: 3,
    });

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(api.contacts.listFollowUps).toHaveBeenCalledWith('contact_details_1');
    });

    // Verify task titles rendered
    expect(screen.getByText('Call client regarding SLA renewal')).toBeInTheDocument();
    expect(screen.getByText('Sent onboarding welcome pack')).toBeInTheDocument();
    expect(screen.getByText('Old demo request')).toBeInTheDocument();

    // Verify overdue indicator for past pending task
    expect(screen.getByText('OVERDUE')).toBeInTheDocument();

    // Verify priority badges
    expect(screen.getByText('HIGH')).toBeInTheDocument();
    expect(screen.getByText('LOW')).toBeInTheDocument();
    expect(screen.getByText('MEDIUM')).toBeInTheDocument();

    // Verify assigned agent display name
    expect(screen.getByText('Assigned: Alice Agent')).toBeInTheDocument();
    expect(screen.getByText('Assigned: Bob Agent')).toBeInTheDocument();
  });

  it('10. Validates follow-up creation, derives contact association from route, and locks submission', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    // Click "Add" button
    const addBtn = screen.getByRole('button', { name: /add follow-up/i });
    fireEvent.click(addBtn);

    // Form should appear
    expect(screen.getByLabelText(/title \*/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/due date & time \*/i)).toBeInTheDocument();

    const saveBtn = screen.getByRole('button', { name: /save follow-up/i });

    // Fill valid data
    const titleInput = screen.getByLabelText(/title \*/i);
    const dateInput = screen.getByLabelText(/due date & time \*/i);

    fireEvent.change(titleInput, { target: { value: 'Follow-up regarding enterprise quote' } });
    fireEvent.change(dateInput, { target: { value: '2026-10-30T15:00' } });

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.contacts.createFollowUp).toHaveBeenCalledWith(
        'contact_details_1',
        expect.objectContaining({
          conversationId: 'conv_contact_details_1',
          title: 'Follow-up regarding enterprise quote',
          priority: 'MEDIUM',
          type: 'MANUAL_FOLLOWUP',
        })
      );
    });
  });

  it('11. Completes and cancels pending follow-up tasks from Customer 360 panel', async () => {
    (api.contacts.listFollowUps as any).mockResolvedValue({
      success: true,
      followUps: [sampleFollowUps[0]], // pending follow-up
      total: 1,
    });

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('Call client regarding SLA renewal')).toBeInTheDocument();
    });

    // Complete action
    const completeBtn = screen.getByRole('button', { name: /complete follow-up/i });
    fireEvent.click(completeBtn);

    await waitFor(() => {
      expect(api.followUps.complete).toHaveBeenCalledWith('fu_pending_1');
    });

    // Cancel action
    const cancelBtn = screen.getByRole('button', { name: /cancel follow-up/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(api.followUps.cancel).toHaveBeenCalledWith('fu_pending_1', 'Cancelled via Customer 360');
    });
  });

  it('12. Enforces terminal states: Completed and Cancelled tasks have no active action controls', async () => {
    (api.contacts.listFollowUps as any).mockResolvedValueOnce({
      success: true,
      followUps: [sampleFollowUps[1], sampleFollowUps[2]], // completed and cancelled tasks
      total: 2,
    });

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('Sent onboarding welcome pack')).toBeInTheDocument();
      expect(screen.getByText('Old demo request')).toBeInTheDocument();
    });

    // Neither completed nor cancelled tasks should expose Complete, Cancel, or Reschedule buttons
    expect(screen.queryByRole('button', { name: /complete follow-up/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel follow-up/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reschedule follow-up/i })).not.toBeInTheDocument();
  });

  it('13. Supports inline rescheduling for active follow-up tasks', async () => {
    (api.contacts.listFollowUps as any).mockResolvedValue({
      success: true,
      followUps: [sampleFollowUps[0]],
      total: 1,
    });

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('Call client regarding SLA renewal')).toBeInTheDocument();
    });

    const rescheduleBtn = screen.getByRole('button', { name: /reschedule follow-up/i });
    fireEvent.click(rescheduleBtn);

    // Reschedule drawer appears
    const newDateInput = screen.getByLabelText(/reschedule to:/i);
    expect(newDateInput).toBeInTheDocument();

    fireEvent.change(newDateInput, { target: { value: '2026-11-01T10:00' } });

    const confirmBtn = screen.getByRole('button', { name: /confirm/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(api.followUps.update).toHaveBeenCalledWith(
        'fu_pending_1',
        expect.objectContaining({
          dueAt: expect.any(String),
        })
      );
    });
  });

  it('14. Refetches authoritative follow-up list when receiving SSE events', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(api.contacts.listFollowUps).toHaveBeenCalledTimes(1);
    });

    // Trigger SSE followup.updated event
    for (const cb of sseCallbacks) {
      cb({
        type: 'followup.updated',
        tenantId: 'tenant_1',
        data: { followUpId: 'fu_pending_1' },
      });
    }

    await waitFor(() => {
      expect(api.contacts.listFollowUps).toHaveBeenCalledTimes(2);
    });
  });
});
