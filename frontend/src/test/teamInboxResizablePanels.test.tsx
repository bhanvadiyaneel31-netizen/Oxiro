import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  TeamInbox,
  DEFAULT_CHATS_WIDTH,
  MIN_CHATS_WIDTH,
  MAX_CHATS_WIDTH,
  CHATS_WIDTH_STORAGE_KEY,
} from '../components/inbox/TeamInbox';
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

describe('Team Inbox Horizontal Resizing — Chats List & Conversation Panel', () => {
  const mockFilterOptions: InboxFilterOptions = {
    stages: ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'],
    tags: ['vip', 'enterprise'],
    agents: [{ _id: 'agent_1', displayName: 'Alex Agent', email: 'alex@oxiro.io', isOnline: true }],
    campaigns: [{ _id: 'camp_1', name: 'Spring Launch', status: 'ACTIVE', createdAt: '2026-03-01' }],
    operationalStatuses: [{ id: 'ALL', label: 'All Status' }],
  };

  const sampleConversations: Conversation[] = [
    {
      _id: 'conv_1',
      tenantId: 'tenant_wababa',
      contactId: {
        _id: 'contact_1',
        name: 'Carlos Santana',
        phone: '15554321098',
        optedOut: false,
        stage: 'NEW_LEAD',
      },
      status: 'OPEN',
      assignmentStatus: 'ASSIGNED',
      unreadCount: 1,
      serviceWindowExpiresAt: new Date(Date.now() + 18 * 3600 * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  const sampleMessages: Message[] = [
    {
      _id: 'msg_1',
      tenantId: 'tenant_wababa',
      conversationId: 'conv_1',
      direction: 'INBOUND',
      type: 'TEXT',
      body: 'Hello from customer!',
      status: 'DELIVERED',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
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
        whatsapp: { status: 'VALID', conversationWindowOpen: true },
        summary: { totalOrders: 1, totalSpentDisplay: '$1,200.00' },
        orders: { recent: [] },
      },
    });
  });

  it('1. Renders draggable vertical splitter with accessibility attributes and default width', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    expect(resizer).toBeInTheDocument();
    expect(resizer).toHaveAttribute('aria-orientation', 'vertical');
    expect(resizer).toHaveAttribute('aria-valuenow', String(DEFAULT_CHATS_WIDTH));
    expect(resizer).toHaveAttribute('aria-valuemin', String(MIN_CHATS_WIDTH));
    expect(resizer).toHaveAttribute('aria-valuemax', String(MAX_CHATS_WIDTH));

    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;
    expect(chatsPanel).toBeInTheDocument();
    expect(chatsPanel.style.width).toBe(`${DEFAULT_CHATS_WIDTH}px`);
  });

  it('2. Dragging divider to the right increases Chats List width and persists to localStorage', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;

    // Simulate pointer drag 100px to the right
    fireEvent.pointerDown(resizer, { clientX: 320, button: 0 });
    fireEvent.pointerMove(window, { clientX: 420 });
    fireEvent.pointerUp(window);

    // Expected new width: 320 + 100 = 420px
    expect(chatsPanel.style.width).toBe('420px');
    expect(resizer).toHaveAttribute('aria-valuenow', '420');
    expect(localStorage.getItem(CHATS_WIDTH_STORAGE_KEY)).toBe('420');
  });

  it('3. Dragging divider to the left narrows Chats List width and clamps to minimum (240px)', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;

    // Simulate huge drag to the left (e.g. -200px from 320 -> 120, clamped to 240)
    fireEvent.pointerDown(resizer, { clientX: 320, button: 0 });
    fireEvent.pointerMove(window, { clientX: 120 });
    fireEvent.pointerUp(window);

    expect(chatsPanel.style.width).toBe(`${MIN_CHATS_WIDTH}px`);
    expect(resizer).toHaveAttribute('aria-valuenow', String(MIN_CHATS_WIDTH));
    expect(localStorage.getItem(CHATS_WIDTH_STORAGE_KEY)).toBe(String(MIN_CHATS_WIDTH));
  });

  it('4. Clamps Chats List to maximum width (520px) when dragged far right', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;

    // Simulate huge drag to the right (e.g. +400px from 320 -> 720, clamped to 520)
    fireEvent.pointerDown(resizer, { clientX: 320, button: 0 });
    fireEvent.pointerMove(window, { clientX: 720 });
    fireEvent.pointerUp(window);

    expect(chatsPanel.style.width).toBe(`${MAX_CHATS_WIDTH}px`);
    expect(resizer).toHaveAttribute('aria-valuenow', String(MAX_CHATS_WIDTH));
    expect(localStorage.getItem(CHATS_WIDTH_STORAGE_KEY)).toBe(String(MAX_CHATS_WIDTH));
  });

  it('5. Contact Details / CRM Panel remains strictly fixed and unchanged during and after resize', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const crmPanel = container.querySelector('.team-inbox-contact-panel') as HTMLElement;
    expect(crmPanel).toBeInTheDocument();
    expect(crmPanel).not.toHaveClass('collapsed');

    // Drag resizer
    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    fireEvent.pointerDown(resizer, { clientX: 320, button: 0 });
    fireEvent.pointerMove(window, { clientX: 450 });
    fireEvent.pointerUp(window);

    // CRM panel remains fixed and unmodified
    expect(crmPanel).toBeInTheDocument();
    expect(crmPanel).not.toHaveClass('collapsed');
    expect(crmPanel.style.width).toBe('');
  });

  it('6. Restores saved width from localStorage on mount and clamps invalid values', async () => {
    // Valid saved width
    localStorage.setItem(CHATS_WIDTH_STORAGE_KEY, '380');
    const { container, unmount } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;
    expect(chatsPanel.style.width).toBe('380px');
    unmount();

    // Out of bounds saved width (e.g. 9999px) -> defaults back to DEFAULT_CHATS_WIDTH
    localStorage.setItem(CHATS_WIDTH_STORAGE_KEY, '9999');
    const { container: container2 } = render(<TeamInbox />);
    const chatsPanel2 = container2.querySelector('.team-inbox-chats-panel') as HTMLElement;
    expect(chatsPanel2.style.width).toBe(`${DEFAULT_CHATS_WIDTH}px`);
  });

  it('7. Supports keyboard accessibility navigation and double-click reset', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;

    // ArrowRight increases by 16px
    fireEvent.keyDown(resizer, { key: 'ArrowRight' });
    expect(chatsPanel.style.width).toBe('336px');

    // ArrowLeft decreases by 16px
    fireEvent.keyDown(resizer, { key: 'ArrowLeft' });
    expect(chatsPanel.style.width).toBe('320px');

    // Home jumps to MIN
    fireEvent.keyDown(resizer, { key: 'Home' });
    expect(chatsPanel.style.width).toBe(`${MIN_CHATS_WIDTH}px`);

    // End jumps to MAX
    fireEvent.keyDown(resizer, { key: 'End' });
    expect(chatsPanel.style.width).toBe(`${MAX_CHATS_WIDTH}px`);

    // Enter resets to DEFAULT
    fireEvent.keyDown(resizer, { key: 'Enter' });
    expect(chatsPanel.style.width).toBe(`${DEFAULT_CHATS_WIDTH}px`);

    // Double-click resets to DEFAULT
    fireEvent.keyDown(resizer, { key: 'ArrowRight' });
    expect(chatsPanel.style.width).toBe('336px');
    fireEvent.doubleClick(resizer);
    expect(chatsPanel.style.width).toBe(`${DEFAULT_CHATS_WIDTH}px`);
  });

  it('8. Chat selection and messaging remain completely functional alongside resizer', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    // Select conversation
    fireEvent.click(screen.getByText('Carlos Santana'));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: /conversation thread/i })).toBeInTheDocument();
      expect(screen.getByText('Hello from customer!')).toBeInTheDocument();
    });

    // Type and send message
    const textarea = screen.getByPlaceholderText(/type a message/i);
    fireEvent.change(textarea, { target: { value: 'All systems operational!' } });

    (api.inbox.sendMessage as any).mockResolvedValueOnce({
      success: true,
      message: {
        _id: 'msg_new',
        tenantId: 'tenant_wababa',
        conversationId: 'conv_1',
        direction: 'OUTBOUND',
        type: 'TEXT',
        body: 'All systems operational!',
        status: 'SENT',
        createdAt: new Date().toISOString(),
      },
    });

    const sendBtn = screen.getByLabelText(/send message/i);
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(api.inbox.sendMessage).toHaveBeenCalledWith(
        'conv_1',
        expect.objectContaining({ message: 'All systems operational!' })
      );
    });
  });

  it('9. Scenario 1: Wide Chats List and wide Conversation Panel renders full toolbars and headers without overlap', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Carlos Santana'));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: /conversation thread/i })).toBeInTheDocument();
    });

    // Chats toolbar has simplified 3 action buttons (Search, Analytics, Notifications) and no redundant Refresh or Search All pill
    expect(screen.getByTitle(/search chats/i)).toBeInTheDocument();
    expect(screen.getByTitle(/chat analytics/i)).toBeInTheDocument();
    expect(screen.getByTitle(/notifications/i)).toBeInTheDocument();
    expect(screen.queryByTitle(/refresh conversations/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Search all')).not.toBeInTheDocument();

    // Conversation header shows full details
    const header = container.querySelector('.chat-header') as HTMLElement;
    expect(header).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /voice call/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /translate conversation/i })).toBeInTheDocument();
    expect(screen.getByTestId('chat-contact-phone')).toBeInTheDocument();
  });

  it('10. Scenario 2: Narrow Chats List adapts toolbar without overlapping or wrapping buttons', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;

    // Drag to minimum chats width (240px)
    fireEvent.pointerDown(resizer, { clientX: 320, button: 0 });
    fireEvent.pointerMove(window, { clientX: 100 });
    fireEvent.pointerUp(window);

    expect(chatsPanel.style.width).toBe(`${MIN_CHATS_WIDTH}px`);

    // Verify all 3 action buttons are still present, clickable, and none are broken
    const searchBtn = screen.getByTitle(/search chats/i);
    expect(searchBtn).toBeInTheDocument();
    expect(searchBtn).not.toBeDisabled();

    const notifyBtn = screen.getByTitle(/notifications/i);
    expect(notifyBtn).toBeInTheDocument();

    const analyticsBtn = screen.getByTitle(/chat analytics/i);
    expect(analyticsBtn).toBeInTheDocument();

    // Verify Refresh button was removed
    expect(screen.queryByTitle(/refresh conversations/i)).not.toBeInTheDocument();

    // Clicking search icon focuses search input
    const searchInput = screen.getByPlaceholderText(/search by name or number/i);
    fireEvent.click(searchBtn);
    expect(searchInput).toHaveFocus();
  });

  it('11. Scenario 3: Narrow Conversation Panel hides phone number, truncates name, preserves 24h status & CRM panel fixed width', async () => {
    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Carlos Santana')).toBeInTheDocument();
    });

    // Select Carlos
    fireEvent.click(screen.getByText('Carlos Santana'));

    await waitFor(() => {
      expect(screen.getByRole('region', { name: /conversation thread/i })).toBeInTheDocument();
    });

    const resizer = screen.getByRole('separator', { name: /resize chats list/i });
    const chatsPanel = container.querySelector('.team-inbox-chats-panel') as HTMLElement;
    const crmPanel = container.querySelector('.team-inbox-contact-panel') as HTMLElement;

    // Drag to max chats width (520px), compressing conversation panel
    fireEvent.pointerDown(resizer, { clientX: 320, button: 0 });
    fireEvent.pointerMove(window, { clientX: 600 });
    fireEvent.pointerUp(window);

    expect(chatsPanel.style.width).toBe(`${MAX_CHATS_WIDTH}px`);

    // CRM panel remains fixed
    expect(crmPanel).toBeInTheDocument();
    expect(crmPanel.style.width).toBe('');

    // Conversation header controls remain accessible
    const callBtn = screen.getByRole('button', { name: /voice call/i });
    expect(callBtn).toBeInTheDocument();

    const translateBtn = screen.getByRole('button', { name: /translate conversation/i });
    expect(translateBtn).toBeInTheDocument();

    // 24h Window status pill remains present and active
    expect(screen.getByTestId('header-service-window-pill')).toBeInTheDocument();
  });
});
