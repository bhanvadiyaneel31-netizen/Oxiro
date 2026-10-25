import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ChatPanel } from '../components/inbox/ChatPanel';
import { ConversationList } from '../components/inbox/ConversationList';
import { TeamInbox } from '../components/inbox/TeamInbox';
import type { Conversation, Message } from '../types';

let sseCallbacks: Array<(event: any) => void> = [];
let statusChangeCallbacks: Array<(status: string) => void> = [];

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_pkg11', displayName: 'Inbox Agent', email: 'agent@oxiro.io', role: 'AGENT' },
  }),
}));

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
    onStatusChange: vi.fn((cb: (status: string) => void) => {
      statusChangeCallbacks.push(cb);
      return () => {
        statusChangeCallbacks = statusChangeCallbacks.filter((c) => c !== cb);
      };
    }),
  },
}));

const mockListConversations = vi.fn();
const mockListMessages = vi.fn();
const mockMarkConversationRead = vi.fn();
const mockMarkConversationUnread = vi.fn();

vi.mock('../api/client', () => ({
  getToken: vi.fn(() => 'mock-token'),
  api: {
    inbox: {
      listConversations: (...args: any[]) => mockListConversations(...args),
      listMessages: (...args: any[]) => mockListMessages(...args),
      getFilterOptions: vi.fn().mockResolvedValue({
        success: true,
        stages: [],
        tags: [],
        agents: [],
        campaigns: [],
        operationalStatuses: [],
      }),
      getEligibleTemplates: vi.fn().mockResolvedValue({
        success: true,
        isWindowOpen: true,
        canSendFreeForm: true,
        windowUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        templates: [],
      }),
      listCannedResponses: vi.fn().mockResolvedValue({ success: true, responses: [] }),
      sendHumanMessage: vi.fn(),
      sendMediaMessage: vi.fn(),
      markConversationRead: (...args: any[]) => mockMarkConversationRead(...args),
      markConversationUnread: (...args: any[]) => mockMarkConversationUnread(...args),
    },
    contacts: {
      get360Profile: vi.fn().mockResolvedValue({ success: true, contact: {} }),
      updateContact: vi.fn(),
      listFollowUps: vi.fn().mockResolvedValue({ success: true, followUps: [] }),
    },
  },
}));

describe('Chats Package 11: Frontend Manual Mark-as-Unread & Read-State Reliability', () => {
  const mockConversation: Conversation = {
    _id: 'conv_pkg11_001',
    tenantId: 'tenant_pkg11',
    contactId: {
      _id: 'contact_pkg11_001',
      phone: '15551234567',
      name: 'Alice Johnson',
    },
    whatsappNumberId: 'num_pkg11_001',
    status: 'OPEN',
    assignmentStatus: 'UNASSIGNED',
    unreadCount: 0,
    isMarkedUnread: false,
    lastMessagePreview: 'Hello there!',
    lastMessageAt: '2026-10-22T10:00:00.000Z',
    createdAt: '2026-10-22T09:00:00.000Z',
    updatedAt: '2026-10-22T10:00:00.000Z',
  };

  const mockMessage: Message = {
    _id: 'msg_pkg11_001',
    tenantId: 'tenant_pkg11',
    conversationId: 'conv_pkg11_001',
    direction: 'INBOUND',
    type: 'TEXT',
    body: 'Hello there!',
    status: 'DELIVERED',
    createdAt: '2026-10-22T10:00:00.000Z',
    updatedAt: '2026-10-22T10:00:00.000Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    sseCallbacks = [];
    statusChangeCallbacks = [];
  });

  // Area A: UI Presence and State Transitions in ChatPanel
  describe('Area A: Mark as Unread UI in ChatPanel', () => {
    it('1. Mark as Unread button is available when an active conversation is open', () => {
      render(
        <ChatPanel
          conversation={mockConversation}
          messages={[mockMessage]}
          onSendMessage={vi.fn()}
          onMarkUnread={vi.fn()}
        />
      );

      const unreadBtn = screen.getByTestId('mark-unread-btn');
      expect(unreadBtn).toBeInTheDocument();
      expect(unreadBtn).toHaveTextContent(/mark as unread/i);
      expect(unreadBtn).not.toBeDisabled();
    });

    it('2. Renders loading state and disables button while request is in-flight, then shows success feedback', async () => {
      let resolveUnread: () => void;
      const unreadPromise = new Promise<void>((resolve) => {
        resolveUnread = resolve;
      });
      const onMarkUnread = vi.fn(() => unreadPromise);

      render(
        <ChatPanel
          conversation={mockConversation}
          messages={[mockMessage]}
          onSendMessage={vi.fn()}
          onMarkUnread={onMarkUnread}
        />
      );

      const unreadBtn = screen.getByTestId('mark-unread-btn');
      fireEvent.click(unreadBtn);

      // In flight: button should be disabled
      expect(unreadBtn).toBeDisabled();
      expect(onMarkUnread).toHaveBeenCalledTimes(1);

      // Resolve API promise
      resolveUnread!();

      await waitFor(() => {
        expect(unreadBtn).not.toBeDisabled();
        expect(screen.getByTestId('unread-feedback-banner')).toHaveTextContent(/conversation marked as unread/i);
      });
    });

    it('3. Renders error feedback banner when mark unread request fails', async () => {
      const onMarkUnread = vi.fn().mockRejectedValue(new Error('Network connectivity lost'));

      render(
        <ChatPanel
          conversation={mockConversation}
          messages={[mockMessage]}
          onSendMessage={vi.fn()}
          onMarkUnread={onMarkUnread}
        />
      );

      const unreadBtn = screen.getByTestId('mark-unread-btn');
      fireEvent.click(unreadBtn);

      await waitFor(() => {
        expect(unreadBtn).not.toBeDisabled();
        expect(screen.getByTestId('unread-feedback-banner')).toHaveTextContent(/network connectivity lost/i);
      });
    });
  });

  // Area B: ConversationList Unread Badge and Local/Server Filter
  describe('Area B: ConversationList badge and unread filter', () => {
    it('shows unread badge when isMarkedUnread is true even with unreadCount 0', () => {
      const markedUnreadConv: Conversation = {
        ...mockConversation,
        unreadCount: 0,
        isMarkedUnread: true,
      };

      render(
        <ConversationList
          conversations={[markedUnreadConv]}
          selectedId={null}
          onSelect={vi.fn()}
          isLoading={false}
          hasMore={false}
          onLoadMore={vi.fn()}
          onRefresh={vi.fn()}
          activeFilter="ALL"
          onFilterChange={vi.fn()}
        />
      );

      const badge = screen.getByTestId('unread-badge');
      expect(badge).toBeInTheDocument();
      expect(badge).toHaveTextContent('1');
    });

    it('displays manually unread conversations under UNREAD filter tab', () => {
      const readConv: Conversation = { ...mockConversation, _id: 'conv_read', isMarkedUnread: false, unreadCount: 0 };
      const unreadConv: Conversation = { ...mockConversation, _id: 'conv_unread', isMarkedUnread: true, unreadCount: 0 };

      render(
        <ConversationList
          conversations={[readConv, unreadConv]}
          selectedId={null}
          onSelect={vi.fn()}
          isLoading={false}
          hasMore={false}
          onLoadMore={vi.fn()}
          onRefresh={vi.fn()}
          activeFilter="UNREAD"
          onFilterChange={vi.fn()}
        />
      );

      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });
  });

  // Area C: TeamInbox Integration, Race Conditions, and Transitions
  describe('Area C: TeamInbox Read-State Transitions and Reconnection', () => {
    it('4. Selecting the same active conversation does not immediately undo the manual mark as unread', async () => {
      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation],
        hasMore: false,
      });
      mockListMessages.mockResolvedValue({
        success: true,
        messages: [mockMessage],
        hasMore: false,
      });
      mockMarkConversationUnread.mockResolvedValue({
        success: true,
        conversation: { ...mockConversation, isMarkedUnread: true, updatedAt: '2026-10-22T10:05:00.000Z' },
      });
      mockMarkConversationRead.mockResolvedValue({
        success: true,
        conversation: { ...mockConversation, isMarkedUnread: false, unreadCount: 0 },
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      // 1. Select the conversation
      fireEvent.click(screen.getAllByText('Alice Johnson')[0]);

      await waitFor(() => {
        expect(screen.getByTestId('mark-unread-btn')).toBeInTheDocument();
      });

      // Clear any call from initial load
      mockMarkConversationRead.mockClear();

      // 2. Click Mark as Unread
      fireEvent.click(screen.getByTestId('mark-unread-btn'));

      await waitFor(() => {
        expect(mockMarkConversationUnread).toHaveBeenCalledWith('conv_pkg11_001');
      });

      // 3. Click the SAME conversation in the list again
      fireEvent.click(screen.getAllByText('Alice Johnson')[0]);

      // Must NOT immediately call markConversationRead because it is already active
      expect(mockMarkConversationRead).not.toHaveBeenCalled();
    });

    it('5. Deliberately reviewing another conversation and returning clears unread state', async () => {
      const conv2: Conversation = {
        ...mockConversation,
        _id: 'conv_pkg11_002',
        contactId: { _id: 'contact_pkg11_002', phone: '15559876543', name: 'Bob Smith' },
        isMarkedUnread: false,
        unreadCount: 0,
      };

      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation, conv2],
        hasMore: false,
      });
      mockListMessages.mockResolvedValue({
        success: true,
        messages: [],
        hasMore: false,
      });
      mockMarkConversationUnread.mockResolvedValue({
        success: true,
        conversation: { ...mockConversation, isMarkedUnread: true },
      });
      mockMarkConversationRead.mockResolvedValue({
        success: true,
        conversation: { ...mockConversation, isMarkedUnread: false, unreadCount: 0 },
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getAllByText('Alice Johnson')[0]).toBeInTheDocument();
        expect(screen.getByText('Bob Smith')).toBeInTheDocument();
      });

      // Select Alice
      fireEvent.click(screen.getAllByText('Alice Johnson')[0]);

      await waitFor(() => {
        expect(screen.getByTestId('mark-unread-btn')).toBeInTheDocument();
      });

      // Mark Alice unread
      fireEvent.click(screen.getByTestId('mark-unread-btn'));

      await waitFor(() => {
        expect(mockMarkConversationUnread).toHaveBeenCalled();
      });

      mockMarkConversationRead.mockClear();

      // Switch to Bob
      fireEvent.click(screen.getAllByText('Bob Smith')[0]);

      // Switch back to Alice (deliberate review)
      fireEvent.click(screen.getAllByText('Alice Johnson')[0]);

      await waitFor(() => {
        expect(mockMarkConversationRead).toHaveBeenCalledWith('conv_pkg11_001');
      });
    });

    it('6. Duplicate or out-of-order SSE updates do not regress newer state', async () => {
      const newerConv: Conversation = {
        ...mockConversation,
        isMarkedUnread: true,
        updatedAt: '2026-10-22T10:10:00.000Z',
      };

      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [newerConv],
        hasMore: false,
      });
      mockListMessages.mockResolvedValue({
        success: true,
        messages: [],
        hasMore: false,
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByTestId('unread-badge')).toBeInTheDocument();
      });

      // Emit out-of-order older SSE event (updatedAt 10:05:00 < current 10:10:00)
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'conversation.updated',
          data: {
            conversationId: 'conv_pkg11_001',
            isMarkedUnread: false,
            unreadCount: 0,
            updatedAt: '2026-10-22T10:05:00.000Z',
          },
        })
      );

      // Verify state did NOT regress: unread badge remains present
      expect(screen.getByTestId('unread-badge')).toBeInTheDocument();
    });

    it('7. SSE reconnection and authoritative REST refetch restore correct unread state', async () => {
      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation],
        hasMore: false,
      });
      mockListMessages.mockResolvedValue({
        success: true,
        messages: [],
        hasMore: false,
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      expect(mockListConversations).toHaveBeenCalledTimes(1);

      // Simulate network disconnect then reconnect
      statusChangeCallbacks.forEach((cb) => cb('DISCONNECTED'));
      statusChangeCallbacks.forEach((cb) => cb('CONNECTED'));

      await waitFor(() => {
        // Must have refetched authoritative conversation list upon reconnect
        expect(mockListConversations).toHaveBeenCalledTimes(2);
      });
    });
  });
});
