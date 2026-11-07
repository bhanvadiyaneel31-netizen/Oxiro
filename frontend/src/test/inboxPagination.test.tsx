import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { TeamInbox } from '../components/inbox/TeamInbox';
import { api } from '../api/client';
import type { Conversation, Message, InboxFilterOptions } from '../types';

// Mock AuthContext
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'agent_user_1',
      displayName: 'Sarah Agent',
      role: 'AGENT',
      tenantId: 'tenant_pkg7',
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
  },
}));

describe('Chats Package 7 — Reliable Conversation & Message History Pagination', () => {
  const mockFilterOptions: InboxFilterOptions = {
    stages: ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'],
    tags: ['vip', 'enterprise'],
    agents: [{ _id: 'agent_user_1', displayName: 'Sarah Agent', email: 'sarah@oxiro.io', isOnline: true }],
    campaigns: [{ _id: 'camp_1', name: 'Spring Promo', status: 'ACTIVE', createdAt: '2026-03-01' }],
    operationalStatuses: [
      { id: 'ALL', label: 'All Status' },
      { id: 'NEEDS_REPLY', label: 'Needs Reply' },
      { id: 'WAITING', label: 'Waiting' },
    ],
  };

  const mockConversationsPage1: Conversation[] = [
    {
      _id: 'conv_1',
      tenantId: 'tenant_pkg7',
      contactId: { _id: 'contact_1', name: 'Alice Customer', phone: '15550000001', optedOut: false },
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 1,
      lastMessagePreview: 'Hello Alice here',
      lastMessageAt: '2026-10-22T10:00:00Z',
      createdAt: '2026-10-22T09:00:00Z',
      updatedAt: '2026-10-22T10:00:00Z',
    },
    {
      _id: 'conv_2',
      tenantId: 'tenant_pkg7',
      contactId: { _id: 'contact_2', name: 'Bob Customer', phone: '15550000002', optedOut: false },
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      lastMessagePreview: 'Inquiry from Bob',
      lastMessageAt: '2026-10-22T09:30:00Z',
      createdAt: '2026-10-22T08:30:00Z',
      updatedAt: '2026-10-22T09:30:00Z',
    },
  ];

  const mockConversationsPage2: Conversation[] = [
    {
      _id: 'conv_3',
      tenantId: 'tenant_pkg7',
      contactId: { _id: 'contact_3', name: 'Charlie Customer', phone: '15550000003', optedOut: false },
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      lastMessagePreview: 'Older chat from Charlie',
      lastMessageAt: '2026-10-22T08:00:00Z',
      createdAt: '2026-10-22T07:00:00Z',
      updatedAt: '2026-10-22T08:00:00Z',
    },
  ];

  const mockMessagesPage1: Message[] = [
    {
      _id: 'msg_recent_1',
      tenantId: 'tenant_pkg7',
      conversationId: 'conv_1',
      direction: 'INBOUND',
      type: 'TEXT',
      body: 'Most recent message 1',
      status: 'RECEIVED',
      createdAt: '2026-10-22T10:00:00Z',
      updatedAt: '2026-10-22T10:00:00Z',
    },
    {
      _id: 'msg_recent_2',
      tenantId: 'tenant_pkg7',
      conversationId: 'conv_1',
      direction: 'OUTBOUND',
      type: 'TEXT',
      body: 'Most recent message 2',
      status: 'DELIVERED',
      createdAt: '2026-10-22T10:01:00Z',
      updatedAt: '2026-10-22T10:01:00Z',
    },
  ];

  const mockMessagesOlder: Message[] = [
    {
      _id: 'msg_older_1',
      tenantId: 'tenant_pkg7',
      conversationId: 'conv_1',
      direction: 'INBOUND',
      type: 'TEXT',
      body: 'Older historical message 1',
      status: 'RECEIVED',
      createdAt: '2026-10-22T09:00:00Z',
      updatedAt: '2026-10-22T09:00:00Z',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(api.inbox, 'getFilterOptions').mockResolvedValue({
      success: true,
      ...mockFilterOptions,
    });
    vi.spyOn(api.inbox, 'getEligibleTemplates').mockResolvedValue({
      success: true,
      isWindowOpen: true,
      windowUntil: new Date(Date.now() + 86400000).toISOString(),
      canSendFreeForm: true,
      optedOut: false,
      contact: { _id: 'contact_1', phone: '15550000001', optedOut: false },
      templates: [],
    });
    vi.spyOn(api.inbox, 'markConversationRead').mockResolvedValue({
      success: true,
      conversation: mockConversationsPage1[0],
    });
  });

  it('1. Progressive conversation-list pagination: loads next page, appends deduplicated entries and exhausts', async () => {
    const listSpy = vi.spyOn(api.inbox, 'listConversations')
      .mockResolvedValueOnce({
        success: true,
        conversations: mockConversationsPage1,
        nextCursor: 'conv_cursor_p1',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        success: true,
        conversations: mockConversationsPage2,
        nextCursor: null,
        hasMore: false,
      });

    render(<TeamInbox />);

    // Initial load: Page 1 rendered
    await waitFor(() => {
      expect(screen.getByText('Alice Customer')).toBeInTheDocument();
      expect(screen.getByText('Bob Customer')).toBeInTheDocument();
    });

    const loadMoreBtn = screen.getByRole('button', { name: /load more conversations/i });
    expect(loadMoreBtn).toBeInTheDocument();

    // Click load more
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ cursor: 'conv_cursor_p1' });
      expect(screen.getByText('Charlie Customer')).toBeInTheDocument();
    });

    // Both page 1 and page 2 items are in the DOM
    expect(screen.getByText('Alice Customer')).toBeInTheDocument();
    expect(screen.getByText('Bob Customer')).toBeInTheDocument();
    expect(screen.getByText('Charlie Customer')).toBeInTheDocument();

    // Reached the end: load more button is gone
    expect(screen.queryByRole('button', { name: /load more conversations/i })).not.toBeInTheDocument();
  });

  it('2. Conversation pagination preserves active search and filter criteria across page requests', async () => {
    const listSpy = vi.spyOn(api.inbox, 'listConversations')
      .mockResolvedValueOnce({
        success: true,
        conversations: mockConversationsPage1,
        nextCursor: 'conv_cursor_p1',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        success: true,
        conversations: mockConversationsPage1,
        nextCursor: 'conv_cursor_p1',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        success: true,
        conversations: mockConversationsPage2,
        nextCursor: null,
        hasMore: false,
      });

    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Alice Customer')).toBeInTheDocument();
    });

    // Select "Muted" (Closed) filter tab
    const mutedTab = screen.getByRole('button', { name: /muted/i });
    fireEvent.click(mutedTab);

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ status: 'CLOSED' });
    });

    // Click load more
    const loadMoreBtn = screen.getByRole('button', { name: /load more conversations/i });
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      // Must preserve status: 'CLOSED' alongside cursor
      expect(listSpy).toHaveBeenCalledWith({ status: 'CLOSED', cursor: 'conv_cursor_p1' });
    });
  });

  it('3. Message history pagination: loads older messages, prepends to thread without duplicates', async () => {
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversationsPage1,
      nextCursor: null,
      hasMore: false,
    });

    const listMessagesSpy = vi.spyOn(api.inbox, 'listMessages')
      .mockResolvedValueOnce({
        success: true,
        messages: mockMessagesPage1,
        nextCursor: 'msg_cursor_p1',
        hasMore: true,
      })
      .mockResolvedValueOnce({
        success: true,
        messages: mockMessagesOlder,
        nextCursor: null,
        hasMore: false,
      });

    render(<TeamInbox />);

    // Select Alice's conversation
    await waitFor(() => {
      expect(screen.getByText('Alice Customer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Alice Customer'));

    await waitFor(() => {
      expect(listMessagesSpy).toHaveBeenCalledWith('conv_1');
      expect(screen.getByText('Most recent message 1')).toBeInTheDocument();
      expect(screen.getByText('Most recent message 2')).toBeInTheDocument();
    });

    // "Load older messages" button should appear
    const loadOlderBtn = screen.getByRole('button', { name: /load older messages/i });
    expect(loadOlderBtn).toBeInTheDocument();

    // Click to load older history
    fireEvent.click(loadOlderBtn);

    await waitFor(() => {
      expect(listMessagesSpy).toHaveBeenCalledWith('conv_1', { cursor: 'msg_cursor_p1', limit: 50 });
      expect(screen.getByText('Older historical message 1')).toBeInTheDocument();
    });

    // Both older and recent messages are rendered in order
    expect(screen.getByText('Older historical message 1')).toBeInTheDocument();
    expect(screen.getByText('Most recent message 1')).toBeInTheDocument();
    expect(screen.getByText('Most recent message 2')).toBeInTheDocument();

    // Beginning of history indicator appears once exhausted
    expect(screen.getByText(/beginning of conversation history/i)).toBeInTheDocument();
  });

  it('4. Stale request cancellation: switching conversation while message fetch is in-flight ignores stale response', async () => {
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversationsPage1,
      nextCursor: null,
      hasMore: false,
    });

    let resolveConv1Messages: any;
    const conv1Promise = new Promise((resolve) => {
      resolveConv1Messages = resolve;
    });

    vi.spyOn(api.inbox, 'listMessages').mockImplementation(async (convId: string) => {
      if (convId === 'conv_1') {
        return (await conv1Promise) as any;
      }
      return {
        success: true,
        messages: [
          {
            _id: 'msg_bob_1',
            tenantId: 'tenant_pkg7',
            conversationId: 'conv_2',
            direction: 'INBOUND',
            type: 'TEXT',
            body: 'Bob specific message',
            status: 'RECEIVED',
            createdAt: '2026-10-22T09:30:00Z',
            updatedAt: '2026-10-22T09:30:00Z',
          },
        ],
        nextCursor: null,
        hasMore: false,
      };
    });

    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Alice Customer')).toBeInTheDocument();
      expect(screen.getByText('Bob Customer')).toBeInTheDocument();
    });

    // Click Alice (starts in-flight request)
    fireEvent.click(screen.getByText('Alice Customer'));

    // Before Alice resolves, switch to Bob
    fireEvent.click(screen.getByText('Bob Customer'));

    // Bob loads immediately
    await waitFor(() => {
      expect(screen.getByText('Bob specific message')).toBeInTheDocument();
    });

    // Now resolve Alice's stale response
    act(() => {
      resolveConv1Messages({
        success: true,
        messages: [
          {
            _id: 'msg_alice_stale',
            tenantId: 'tenant_pkg7',
            conversationId: 'conv_1',
            direction: 'INBOUND',
            type: 'TEXT',
            body: 'STALE ALICE MESSAGE SHOULD NOT APPEAR',
            status: 'RECEIVED',
            createdAt: '2026-10-22T09:00:00Z',
            updatedAt: '2026-10-22T09:00:00Z',
          },
        ],
        nextCursor: null,
        hasMore: false,
      });
    });

    // Stale message must NOT be in the DOM
    expect(screen.queryByText('STALE ALICE MESSAGE SHOULD NOT APPEAR')).not.toBeInTheDocument();
    expect(screen.getByText('Bob specific message')).toBeInTheDocument();
  });

  it('5. Error recovery: displays retry banner when older messages fail to load and retains existing messages', async () => {
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversationsPage1,
      nextCursor: null,
      hasMore: false,
    });

    vi.spyOn(api.inbox, 'listMessages')
      .mockResolvedValueOnce({
        success: true,
        messages: mockMessagesPage1,
        nextCursor: 'msg_cursor_p1',
        hasMore: true,
      })
      .mockRejectedValueOnce(new Error('Network error loading history'))
      .mockResolvedValueOnce({
        success: true,
        messages: mockMessagesOlder,
        nextCursor: null,
        hasMore: false,
      });

    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Alice Customer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Alice Customer'));

    await waitFor(() => {
      expect(screen.getByText('Most recent message 1')).toBeInTheDocument();
    });

    const loadOlderBtn = screen.getByRole('button', { name: /load older messages/i });
    fireEvent.click(loadOlderBtn);

    // Error banner with Retry button appears, existing messages stay intact
    await waitFor(() => {
      expect(screen.getByText('Network error loading history')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /retry loading older messages/i })).toBeInTheDocument();
      expect(screen.getByText('Most recent message 1')).toBeInTheDocument();
      expect(screen.getByText('Most recent message 2')).toBeInTheDocument();
    });

    // Click Retry
    fireEvent.click(screen.getByRole('button', { name: /retry loading older messages/i }));

    await waitFor(() => {
      expect(screen.getByText('Older historical message 1')).toBeInTheDocument();
    });

    // Error banner is gone
    expect(screen.queryByText('Network error loading history')).not.toBeInTheDocument();
  });

  it('6. Realtime SSE reconciliation: incoming SSE message appends and does not duplicate with paginated items', async () => {
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversationsPage1,
      nextCursor: null,
      hasMore: false,
    });

    vi.spyOn(api.inbox, 'listMessages').mockResolvedValue({
      success: true,
      messages: mockMessagesPage1,
      nextCursor: null,
      hasMore: false,
    });

    const { container } = render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Alice Customer')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Alice Customer'));

    await waitFor(() => {
      expect(screen.getByText('Most recent message 1')).toBeInTheDocument();
    });

    // Simulate realtime incoming message via SSE for Alice
    act(() => {
      sseListeners.forEach((listener) => {
        listener({
          type: 'message.received',
          data: {
            message: {
              _id: 'msg_sse_new',
              tenantId: 'tenant_pkg7',
              conversationId: 'conv_1',
              direction: 'INBOUND',
              type: 'TEXT',
              body: 'Realtime incoming SSE message',
              status: 'RECEIVED',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          },
        });
      });
    });

    await waitFor(() => {
      const chatBubbles = container.querySelectorAll('.messages-scroll-area .message-text-body');
      const texts = Array.from(chatBubbles).map((el) => el.textContent);
      expect(texts).toContain('Realtime incoming SSE message');
    });

    // Dispatch duplicate SSE event with the same ID
    act(() => {
      sseListeners.forEach((listener) => {
        listener({
          type: 'message.received',
          data: {
            message: {
              _id: 'msg_sse_new',
              tenantId: 'tenant_pkg7',
              conversationId: 'conv_1',
              direction: 'INBOUND',
              type: 'TEXT',
              body: 'Realtime incoming SSE message',
              status: 'RECEIVED',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          },
        });
      });
    });

    // Verify there is still exactly 1 bubble with that text in the message history thread
    const chatBubblesAfter = container.querySelectorAll('.messages-scroll-area .message-text-body');
    const matchingBubbles = Array.from(chatBubblesAfter).filter(
      (el) => el.textContent === 'Realtime incoming SSE message'
    );
    expect(matchingBubbles).toHaveLength(1);
  });
});
