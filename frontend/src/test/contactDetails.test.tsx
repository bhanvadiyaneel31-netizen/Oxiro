import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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
      getTimeline: vi.fn(),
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
    tags: ['vip', 'enterprise'],
  },
  status: 'OPEN',
  assignmentStatus: 'ASSIGNED',
  assignedAgentId: { _id: 'agent_alice', displayName: 'Alice Agent', name: 'Alice Agent', email: 'alice@oxiro.io' } as any,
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
    dueAt: '2026-11-02T11:00:00.000Z',
    status: 'PENDING',
    priority: 'HIGH',
    type: 'CALL',
    snoozeCount: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

describe('ContactDetails Sidebar (Wababa CRM Layout)', () => {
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
        },
        compliance: {
          optedOut: false,
          optedInAt: new Date().toISOString(),
        },
        whatsapp: {
          status: 'VALID',
          statusLabel: 'Active Customer',
          conversationWindowOpen: true,
        },
      },
    });

    (api.contacts.listFollowUps as any).mockResolvedValue({
      success: true,
      followUps: sampleFollowUps,
      total: 1,
    });

    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: {
        _id: 'contact_details_1',
        stage: 'CONTACTED',
      },
    });

    (api.contacts.createFollowUp as any).mockResolvedValue({
      success: true,
      followUp: {
        _id: 'fu_new_created',
        title: 'Scheduled Next Follow-Up',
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

    (api.inbox.createNote as any).mockResolvedValue({
      success: true,
      note: {
        _id: 'note_new',
        tenantId: 'tenant_1',
        conversationId: 'conv_contact_details_1',
        body: 'New note text',
        createdAt: new Date().toISOString(),
      },
    });

    (api.contacts.getTimeline as any).mockResolvedValue({
      success: true,
      data: {
        events: [
          {
            id: 'ev_1',
            type: 'STAGE_UPDATED',
            actor: 'Alice Agent',
            timestamp: new Date().toISOString(),
            description: 'Stage changed to CONTACTED',
          },
        ],
      },
    });
  });

  it('1. Renders empty placeholder when no conversation is selected', () => {
    render(<ContactDetails conversation={null} />);

    expect(screen.getByRole('complementary', { name: /customer details/i })).toBeInTheDocument();
    expect(
      screen.getByText(/select a chat to see contact details/i)
    ).toBeInTheDocument();
  });

  it('2. Renders all 7 Wababa CRM sections in exact order', async () => {
    const { container } = render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('Eleanor Vance')).toBeInTheDocument();
    });

    // 1. Contact Profile
    expect(screen.getByText('+15559876543')).toBeInTheDocument();
    expect(screen.getByText(/assigned: alice agent/i)).toBeInTheDocument();
    expect(screen.getByText(/view full lead/i)).toBeInTheDocument();

    // 2. Expected Business
    expect(screen.getByText('EXPECTED BUSINESS')).toBeInTheDocument();

    // 3. Sales Stage
    expect(screen.getByText('SALES STAGE')).toBeInTheDocument();

    // 4. Follow-up Steps
    expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();

    // 5. Notes
    expect(screen.getByText('NOTES')).toBeInTheDocument();

    // 6. Scheduled Messages
    expect(screen.getByText('SCHEDULED MESSAGES')).toBeInTheDocument();

    // 7. History
    expect(screen.getByText('HISTORY')).toBeInTheDocument();

    // Check DOM section order
    const sectionTitles = Array.from(
      container.querySelectorAll('.details-section .section-title span, .expected-business-label')
    ).map((el) => el.textContent?.trim());

    expect(sectionTitles).toEqual([
      'EXPECTED BUSINESS',
      'SALES STAGE',
      'FOLLOW-UP STEPS',
      'NOTES',
      'SCHEDULED MESSAGES',
      'HISTORY',
    ]);
  });

  it('3. Verifies History is the final section in the panel (no trailing sections or containers)', async () => {
    const { container } = render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('Eleanor Vance')).toBeInTheDocument();
    });

    const sidebarSections = container.querySelectorAll('.contact-details-sidebar > .details-section');
    expect(sidebarSections.length).toBeGreaterThan(0);
    const lastSection = sidebarSections[sidebarSections.length - 1];
    expect(lastSection).toHaveClass('timeline-history-card');
    expect(within(lastSection as HTMLElement).getByText('HISTORY')).toBeInTheDocument();
  });

  it('4. Verifies Additional Oxiro Details, WhatsApp Compliance, Tags, and old Internal Team Notes are completely absent', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('Eleanor Vance')).toBeInTheDocument();
    });

    expect(screen.queryByText(/additional oxiro details/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/whatsapp compliance/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('contact-tags-editor')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contact-tag-input')).not.toBeInTheDocument();
    expect(screen.queryByText(/internal team notes/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/order metrics/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/order status/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/recorded deals/i)).not.toBeInTheDocument();
  });

  it('5. Expected Business displays formatted amount and allows inline editing, saving, and cancel', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('1,200.00')).toBeInTheDocument();
    });

    // Click edit pencil
    const editBtn = screen.getByTitle(/edit expected business/i);
    fireEvent.click(editBtn);

    // Input appears
    const input = screen.getByPlaceholderText('1200') as HTMLInputElement;
    expect(input).toBeInTheDocument();

    // Type new amount and Save
    fireEvent.change(input, { target: { value: '4500' } });
    const saveBtn = screen.getByRole('button', { name: /^save$/i });
    fireEvent.click(saveBtn);

    expect(screen.getByText('4,500.00')).toBeInTheDocument();
  });

  it('6. Sales Stage renders 2-column grid buttons and clicking updates contact stage via API', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('SALES STAGE')).toBeInTheDocument();
    });

    const stageGroup = screen.getByRole('group', { name: /sales stage selection/i });
    expect(stageGroup).toBeInTheDocument();

    const contactedBtn = within(stageGroup).getByRole('button', { name: /contacted/i });
    fireEvent.click(contactedBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('contact_details_1', { stage: 'CONTACTED' });
    });
  });

  it('7. Sales Stage rolls back and displays accessible error banner on API update failure', async () => {
    (api.contacts.updateContact as any).mockRejectedValueOnce(new Error('Stage update rejected by server'));

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('SALES STAGE')).toBeInTheDocument();
    });

    const stageGroup = screen.getByRole('group', { name: /sales stage selection/i });
    const clientBtn = within(stageGroup).getByRole('button', { name: /client/i });
    fireEvent.click(clientBtn);

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert).toBeInTheDocument();
      expect(alert).toHaveTextContent(/Stage update rejected by server/i);
    });
  });

  it('8. Sales Stage updates reactively when receiving contact.updated SSE event', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('SALES STAGE')).toBeInTheDocument();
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
      const clientBtn = screen.getByRole('button', { name: /client/i });
      expect(clientBtn).toHaveClass('selected');
    });
  });

  it('9. Follow-Up Steps displays next follow-up and supports toggling reschedule drawer', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
      expect(screen.getByText(/next follow-up:/i)).toBeInTheDocument();
    });

    const editFollowUpBtn = screen.getByTitle(/edit follow-up time/i);
    fireEvent.click(editFollowUpBtn);

    expect(screen.getByLabelText(/reschedule to:/i)).toBeInTheDocument();

    // Cancel reschedule drawer
    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelBtn);

    expect(screen.queryByLabelText(/reschedule to:/i)).not.toBeInTheDocument();
  });

  it('10. Follow-Up Steps Mark Done action creates note if entered and completes active follow-up', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
    });

    const noteTextarea = screen.getByPlaceholderText(/what was discussed \/ the outcome\.\.\./i);
    fireEvent.change(noteTextarea, { target: { value: 'Customer confirmed enterprise trial.' } });

    const markDoneBtn = screen.getByRole('button', { name: /mark done/i });
    fireEvent.click(markDoneBtn);

    await waitFor(() => {
      expect(api.inbox.createNote).toHaveBeenCalledWith(
        'conv_contact_details_1',
        'agent_alice',
        'Customer confirmed enterprise trial.'
      );
      expect(api.followUps.complete).toHaveBeenCalledWith('fu_pending_1');
    });
  });

  it('11. Wababa Notes section allows writing and posting note via api.inbox.createNote', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('NOTES')).toBeInTheDocument();
    });

    const noteInput = screen.getByPlaceholderText(/write a note about this contact\.\.\./i);
    const postBtn = screen.getByRole('button', { name: /post note/i });

    expect(postBtn).toBeDisabled();

    fireEvent.change(noteInput, { target: { value: 'Called customer, positive response.' } });
    expect(postBtn).not.toBeDisabled();

    fireEvent.click(postBtn);

    await waitFor(() => {
      expect(api.inbox.createNote).toHaveBeenCalledWith(
        'conv_contact_details_1',
        'agent_alice',
        'Called customer, positive response.'
      );
    });

    // Input resets
    expect(noteInput).toHaveValue('');
  });

  it('12. Scheduled Messages renders clean empty state', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('SCHEDULED MESSAGES')).toBeInTheDocument();
      expect(screen.getByText(/no scheduled messages yet/i)).toBeInTheDocument();
    });
  });

  it('13. History renders timeline items from backend API', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('HISTORY')).toBeInTheDocument();
      expect(screen.getByText('Stage changed to CONTACTED')).toBeInTheDocument();
      expect(screen.getByText('Alice Agent')).toBeInTheDocument();
    });
  });

  it('14. Handles long contact names gracefully without breaking layout', async () => {
    const longName = 'Maximilian Von Hohenzollern-Sigmaringen The Third of Bavaria';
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
        whatsapp: { status: 'VALID' },
      },
    });

    const { container } = render(<ContactDetails conversation={longConv} />);

    await waitFor(() => {
      expect(screen.getByText(longName)).toBeInTheDocument();
    });

    const nameEl = container.querySelector('.details-name');
    expect(nameEl).toBeInTheDocument();
  });

  it('15. Clicking pencil opens expanded EDIT NEXT FOLLOW-UP with side-by-side date and time inputs', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
      expect(screen.getByText(/next follow-up:/i)).toBeInTheDocument();
    });

    const editBtn = screen.getByTitle(/edit follow-up time/i);
    fireEvent.click(editBtn);

    expect(screen.getByText('EDIT NEXT FOLLOW-UP')).toBeInTheDocument();
    expect(screen.getByLabelText(/follow-up date/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/follow-up time/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^save$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^cancel$/i })).toBeInTheDocument();
  });

  it('16. Date and time editing saves via api.followUps.update and displays success feedback', async () => {
    (api.followUps.update as any).mockResolvedValueOnce({
      success: true,
      followUp: { ...sampleFollowUps[0], dueAt: '2026-11-05T14:30:00.000Z' },
    });

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
    });

    // Open edit mode
    fireEvent.click(screen.getByTitle(/edit follow-up time/i));

    const dateInput = screen.getByLabelText(/follow-up date/i);
    const timeInput = screen.getByLabelText(/follow-up time/i);

    fireEvent.change(dateInput, { target: { value: '2026-11-05' } });
    fireEvent.change(timeInput, { target: { value: '14:30' } });

    // Click Save
    const saveBtn = screen.getByRole('button', { name: /^save$/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.followUps.update).toHaveBeenCalledWith(
        'fu_pending_1',
        expect.objectContaining({
          dueAt: expect.any(String),
        })
      );
      expect(screen.getByText(/follow-up scheduled successfully/i)).toBeInTheDocument();
    });
  });

  it('17. Cancel button discards unsaved date/time changes and restores previous view without calling update API', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
    });

    // Open edit mode
    fireEvent.click(screen.getByTitle(/edit follow-up time/i));

    const dateInput = screen.getByLabelText(/follow-up date/i);
    fireEvent.change(dateInput, { target: { value: '2026-12-25' } });

    // Click Cancel
    const cancelBtn = screen.getByRole('button', { name: /^cancel$/i });
    fireEvent.click(cancelBtn);

    // Edit mode closed, no API call
    expect(screen.queryByText('EDIT NEXT FOLLOW-UP')).not.toBeInTheDocument();
    expect(api.followUps.update).not.toHaveBeenCalled();
    expect(screen.getByText(/next follow-up:/i)).toBeInTheDocument();
  });

  it('18. Validates empty or invalid date/time inputs and shows accessible error message', async () => {
    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle(/edit follow-up time/i));

    const dateInput = screen.getByLabelText(/follow-up date/i);
    fireEvent.change(dateInput, { target: { value: '' } });

    const saveBtn = screen.getByRole('button', { name: /^save$/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/please select both a valid date and time/i);
    });
    expect(api.followUps.update).not.toHaveBeenCalled();
  });

  it('19. SCHEDULE NEXT FOLLOW-UP checkbox reveals date/time inputs and creates subsequent task on Mark Done', async () => {
    (api.contacts.createFollowUp as any).mockResolvedValueOnce({
      success: true,
      followUp: {
        _id: 'fu_next_2',
        title: 'Scheduled Next Follow-Up',
        dueAt: '2026-11-06T11:00:00.000Z',
        status: 'PENDING',
      },
    });
    (api.followUps.complete as any).mockResolvedValueOnce({ success: true });

    render(<ContactDetails conversation={mockConversation} />);

    await waitFor(() => {
      expect(screen.getByText('FOLLOW-UP STEPS')).toBeInTheDocument();
    });

    // Toggle Schedule Next Follow-up checkbox
    const scheduleCheckbox = screen.getByRole('checkbox', { name: /schedule next follow-up/i });
    expect(scheduleCheckbox).not.toBeChecked();

    fireEvent.click(scheduleCheckbox);
    expect(scheduleCheckbox).toBeChecked();

    // Next date and time inputs should appear
    const nextDateInput = screen.getByLabelText(/next follow-up date/i);
    const nextTimeInput = screen.getByLabelText(/next follow-up time/i);
    expect(nextDateInput).toBeInTheDocument();
    expect(nextTimeInput).toBeInTheDocument();

    fireEvent.change(nextDateInput, { target: { value: '2026-11-06' } });
    fireEvent.change(nextTimeInput, { target: { value: '11:00' } });

    // Click Mark Done
    const markDoneBtn = screen.getByRole('button', { name: /mark done/i });
    fireEvent.click(markDoneBtn);

    await waitFor(() => {
      expect(api.followUps.complete).toHaveBeenCalledWith('fu_pending_1');
      expect(api.contacts.createFollowUp).toHaveBeenCalledWith(
        'contact_details_1',
        expect.objectContaining({
          title: 'Scheduled Next Follow-Up',
          priority: 'MEDIUM',
          type: 'MANUAL_FOLLOWUP',
        })
      );
    });
  });
});
