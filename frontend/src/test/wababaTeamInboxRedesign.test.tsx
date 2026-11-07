import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { TeamInbox } from '../components/inbox/TeamInbox';
import { api } from '../api/client';
import type { Conversation, Message, InboxFilterOptions } from '../types';

// Mock AuthContext
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'agent_1',
      displayName: 'Alex Agent',
      role: 'AGENT',
      tenantId: 'tenant_wababa',
    },
  }),
}));

// Mock SSE
let sseListeners: Array<(event: any) => void> = [];
vi.mock('../api/sse', () => ({
  inboxSSE: {
    subscribe: (cb: (event: any) => void) => {
      sseListeners.push(cb);
      return () => {
        sseListeners = sseListeners.filter((l) => l !== cb);
      };
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
    onStatusChange: vi.fn(() => () => {}),
  },
}));

// Mock API client
vi.mock('../api/client', () => ({
  api: {
    inbox: {
      getFilterOptions: vi.fn(),
      listConversations: vi.fn(),
      listMessages: vi.fn(),
      sendMessage: vi.fn(),
      sendMedia: vi.fn(),
      markConversationRead: vi.fn().mockResolvedValue({ success: true }),
      markConversationUnread: vi.fn(),
      assignConversation: vi.fn(),
      unassignConversation: vi.fn(),
      resolveConversation: vi.fn(),
      reopenConversation: vi.fn(),
      getEligibleTemplates: vi.fn().mockResolvedValue({ success: true, templates: [] }),
      listCannedResponses: vi.fn().mockResolvedValue({ success: true, responses: [] }),
      listNotes: vi.fn().mockResolvedValue({ success: true, notes: [] }),
      createNote: vi.fn(),
    },
    contacts: {
      get360Profile: vi.fn(),
      updateContact: vi.fn(),
      listFollowUps: vi.fn().mockResolvedValue({ success: true, followUps: [] }),
      createFollowUp: vi.fn(),
    },
  },
}));

describe('Wababa Team Inbox Redesign — Layout, Proportions, CRM Panels & Interaction Patterns', () => {
  const mockFilterOptions: InboxFilterOptions = {
    stages: ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'],
    tags: ['vip', 'enterprise', 'wholesale'],
    agents: [{ _id: 'agent_1', displayName: 'Alex Agent', email: 'alex@oxiro.io', isOnline: true }],
    campaigns: [{ _id: 'camp_1', name: 'Spring Launch', status: 'ACTIVE', createdAt: '2026-03-01' }],
    operationalStatuses: [
      { id: 'ALL', label: 'All Status' },
      { id: 'NEEDS_REPLY', label: 'Needs Reply' },
      { id: 'OVERDUE', label: 'Overdue' },
    ],
  };

  const sampleConversations: Conversation[] = [
    {
      _id: 'conv_wababa_1',
      tenantId: 'tenant_wababa',
      contactId: {
        _id: 'contact_wababa_1',
        name: 'Carlos Santana',
        phone: '15554321098',
        optedOut: false,
        stage: 'NEW_LEAD',
      },
      status: 'OPEN',
      assignmentStatus: 'ASSIGNED',
      unreadCount: 2,
      lastMessagePreview: 'Can you share pricing details?',
      lastMessageAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      conversationWindowUntil: new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString(),
      serviceWindowExpiresAt: new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      _id: 'conv_wababa_2',
      tenantId: 'tenant_wababa',
      contactId: {
        _id: 'contact_wababa_2',
        name: 'Maria Rossi',
        phone: '15557654321',
        optedOut: false,
        stage: 'CLIENT',
      },
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      lastMessagePreview: 'Thank you for your assistance!',
      lastMessageAt: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
      conversationWindowUntil: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), // expired
      serviceWindowExpiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  const sampleMessages: Message[] = [
    {
      _id: 'msg_1',
      tenantId: 'tenant_wababa',
      conversationId: 'conv_wababa_1',
      direction: 'INBOUND',
      type: 'TEXT',
      body: 'Hello! I am interested in your Enterprise WhatsApp CRM plan.',
      status: 'DELIVERED',
      createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    },
    {
      _id: 'msg_2',
      tenantId: 'tenant_wababa',
      conversationId: 'conv_wababa_1',
      direction: 'OUTBOUND',
      type: 'TEXT',
      body: 'Hi Carlos! Glad to help. Our Enterprise plan includes multi-agent inbox and 360 CRM.',
      status: 'READ',
      createdAt: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 8 * 60 * 1000).toISOString(),
    },
    {
      _id: 'msg_3',
      tenantId: 'tenant_wababa',
      conversationId: 'conv_wababa_1',
      direction: 'INBOUND',
      type: 'TEXT',
      body: 'Can you share pricing details?',
      status: 'DELIVERED',
      createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      updatedAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    (api.inbox.getFilterOptions as any).mockResolvedValue({
      success: true,
      ...mockFilterOptions,
    });
    (api.inbox.listConversations as any).mockResolvedValue({
      success: true,
      conversations: sampleConversations,
      hasMore: false,
    });
    (api.inbox.listMessages as any).mockResolvedValue({
      success: true,
      messages: sampleMessages,
      hasMore: false,
    });
    (api.contacts.get360Profile as any).mockResolvedValue({
      success: true,
      data: {
        contact: sampleConversations[0].contactId,
        compliance: { optedOut: false },
        whatsapp: {
          status: 'VALID',
          conversationWindowOpen: true,
          windowExpiresAt: sampleConversations[0].serviceWindowExpiresAt,
        },
        summary: { totalOrders: 1, totalSpentDisplay: '$1,200.00' },
        orders: { recent: [] },
      },
    });
  });

  it('1. Renders the Wababa four-panel workspace with Chats list, Central conversation, and Contact CRM panel', async () => {
    render(<TeamInbox />);

    // Verify workspace container exists
    await waitFor(() => {
      expect(screen.getByLabelText(/whatsapp crm workspace/i)).toBeInTheDocument();
    });

    // Panel 2: Chats list panel
    expect(screen.getByRole('heading', { name: /chats/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/search by name or number/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /all/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /overdue/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /unread/i })).toBeInTheDocument();

    // Verify chat items rendered with badges
    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
      expect(screen.getByText('Maria Rossi')).toBeInTheDocument();
    });

    // Select Carlos Santana conversation
    fireEvent.click(screen.getByText('Carlos Santana'));

    // Panel 3: Central conversation panel header
    await waitFor(() => {
      expect(screen.getByRole('region', { name: /conversation thread/i })).toBeInTheDocument();
      // Contact name and stage badge in header
      expect(screen.getAllByText('Carlos Santana').length).toBeGreaterThan(0);
      expect(screen.getAllByText(/new lead/i).length).toBeGreaterThan(0);
      // WhatsApp 24-hour service window countdown pill
      expect(screen.getByText(/24h window:/i)).toBeInTheDocument();
      // Voice call and translate action buttons
      expect(screen.getByRole('button', { name: /voice call/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /translate conversation/i })).toBeInTheDocument();
      // Toggle contact details button
      expect(screen.getByRole('button', { name: /toggle contact details/i })).toBeInTheDocument();
    });

    // Panel 4: Right Contact Details CRM panel
    await waitFor(() => {
      const crmPanel = screen.getByRole('complementary', { name: /customer details/i });
      expect(crmPanel).toBeInTheDocument();
      expect(within(crmPanel).getByText(/expected business/i)).toBeInTheDocument();
      expect(within(crmPanel).getByText(/sales stage/i)).toBeInTheDocument();
      expect(within(crmPanel).getByText(/follow-up steps/i)).toBeInTheDocument();
      expect(within(crmPanel).getByText('HISTORY')).toBeInTheDocument();
      expect(within(crmPanel).queryByText(/additional oxiro details/i)).not.toBeInTheDocument();
      expect(within(crmPanel).queryByText(/whatsapp compliance/i)).not.toBeInTheDocument();
    });
  });

  it('2. Central conversation panel displays messages with WhatsApp read indicators, bubbles, and composer toolbar', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Carlos Santana'));

    // Check message bubbles
    await waitFor(() => {
      expect(screen.getByText(/Hello! I am interested in your Enterprise WhatsApp CRM plan/i)).toBeInTheDocument();
      expect(screen.getByText(/Hi Carlos! Glad to help/i)).toBeInTheDocument();
      expect(screen.getAllByText(/Can you share pricing details/i).length).toBeGreaterThan(0);
    });

    // Rich-text formatting toolbar in message composer
    expect(screen.getByTitle(/bold/i)).toBeInTheDocument();
    expect(screen.getByTitle(/italic/i)).toBeInTheDocument();
    expect(screen.getByTitle(/strikethrough/i)).toBeInTheDocument();
    expect(screen.getByTitle(/code/i)).toBeInTheDocument();
    expect(screen.getByTitle(/bullet list/i)).toBeInTheDocument();
    expect(screen.getByTitle(/insert emoji/i)).toBeInTheDocument();

    // Quick action buttons in composer
    expect(screen.getByRole('button', { name: /^translate$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /schedule/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /canned/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /use template/i })).toBeInTheDocument();
  });

  it('3. Contact details CRM panel renders Expected Business with edit controls and 2-column Sales Stage grid', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Carlos Santana'));

    // Expected Business display
    await waitFor(() => {
      expect(screen.getByText(/expected business/i)).toBeInTheDocument();
      expect(screen.getByText('1,200.00')).toBeInTheDocument();
    });

    // Edit Expected Business amount
    const editBusinessBtn = screen.getByTitle(/edit expected business/i);
    fireEvent.click(editBusinessBtn);

    const businessInput = screen.getByPlaceholderText('1200');
    fireEvent.change(businessInput, { target: { value: '2500' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(screen.getByText('2,500.00')).toBeInTheDocument();

    // Sales Stage 2-column grid buttons
    const stageGroup = screen.getByRole('group', { name: /sales stage selection/i });
    expect(stageGroup).toBeInTheDocument();
    expect(within(stageGroup).getByRole('button', { name: /contacted/i })).toBeInTheDocument();
    expect(within(stageGroup).getByRole('button', { name: /demo/i })).toBeInTheDocument();
    expect(within(stageGroup).getByRole('button', { name: /client/i })).toBeInTheDocument();
    expect(within(stageGroup).getByRole('button', { name: /not interested/i })).toBeInTheDocument();
    expect(within(stageGroup).getByRole('button', { name: /pa/i })).toBeInTheDocument();

    // Clicking Contacted stage updates contact
    (api.contacts.updateContact as any).mockResolvedValueOnce({
      success: true,
      contact: { ...sampleConversations[0].contactId, stage: 'CONTACTED' },
    });
    fireEvent.click(within(stageGroup).getByRole('button', { name: /contacted/i }));

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('contact_wababa_1', { stage: 'CONTACTED' });
    });
  });

  it('4. Allows toggling the right Contact Details CRM panel smoothly via the conversation header button', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText('Carlos Santana'));

    const toggleBtn = await screen.findByRole('button', { name: /toggle contact details/i });
    expect(toggleBtn).toBeInTheDocument();

    const contactPanel = container.querySelector('.team-inbox-contact-panel');
    expect(contactPanel).not.toHaveClass('collapsed');

    // Click toggle to collapse
    fireEvent.click(toggleBtn);
    expect(contactPanel).toHaveClass('collapsed');

    // Click toggle again to expand
    fireEvent.click(toggleBtn);
    expect(contactPanel).not.toHaveClass('collapsed');
  });

  it('5. Enforces WhatsApp compliance: when 24h window expires, shows expired warning and disables free-form input', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Maria Rossi')).toBeInTheDocument();
    });
    // Click conversation with expired window
    fireEvent.click(screen.getByText('Maria Rossi'));

    await waitFor(() => {
      // Header window badge indicates closed
      expect(screen.getByText(/24h window closed/i)).toBeInTheDocument();
      // Composer textarea is disabled and displays compliance notice
      const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
      expect(textarea).toBeDisabled();
      expect(textarea.placeholder).toMatch(/24h Service Window Expired/i);
      // Prominent Use Template button is displayed
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
  });
});

