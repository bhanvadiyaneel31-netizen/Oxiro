import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MessageBubble } from '../components/inbox/MessageBubble';
import { MessageComposer } from '../components/inbox/MessageComposer';
import { ChatPanel } from '../components/inbox/ChatPanel';
import type { Conversation, Message } from '../types';

let sseCallbacks: Array<(event: any) => void> = [];

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_current', displayName: 'Agent Sarah', email: 'sarah@oxiro.io', role: 'AGENT' },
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
    onStatusChange: vi.fn(() => () => {}),
  },
}));

vi.mock('../api/client', () => ({
  getToken: vi.fn(() => 'mock-token'),
  api: {
    inbox: {
      getEligibleTemplates: vi.fn().mockResolvedValue({
        success: true,
        isWindowOpen: true,
        canSendFreeForm: true,
        windowUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        templates: [],
      }),
      listCannedResponses: vi.fn().mockResolvedValue({ success: true, responses: [] }),
    },
    contacts: {
      get360Profile: vi.fn(),
      updateContact: vi.fn(),
      listFollowUps: vi.fn(),
    },
    followUps: {
      list: vi.fn(),
    },
  },
}));

const mockConversation: Conversation = {
  _id: 'conv_pkg9_1',
  tenantId: 'tenant_1',
  contactId: {
    _id: 'contact_1',
    name: 'Emily Watson',
    phone: '+15551234567',
    optedOut: false,
  },
  whatsappNumberId: {
    _id: 'num_1',
    displayPhoneNumber: '+15559876543',
    verifiedName: 'Oxiro Support',
  },
  status: 'OPEN',
  assignmentStatus: 'UNASSIGNED',
  unreadCount: 0,
  conversationWindowUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
  lastMessageAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockInboundMessage: Message = {
  _id: 'msg_inbound_1',
  tenantId: 'tenant_1',
  conversationId: 'conv_pkg9_1',
  whatsappMessageId: 'wamid.inbound.1',
  direction: 'INBOUND',
  type: 'TEXT',
  body: 'Do you offer a discount for annual billing?',
  status: 'DELIVERED',
  createdAt: new Date(Date.now() - 60000).toISOString(),
  updatedAt: new Date(Date.now() - 60000).toISOString(),
};

const mockOutboundReplyMessage: Message = {
  _id: 'msg_outbound_reply_1',
  tenantId: 'tenant_1',
  conversationId: 'conv_pkg9_1',
  whatsappMessageId: 'wamid.outbound.reply.1',
  direction: 'OUTBOUND',
  type: 'TEXT',
  body: 'Yes! We offer a 20% discount on annual subscriptions.',
  status: 'SENT',
  replyToMessageId: 'msg_inbound_1',
  context: {
    messageId: 'wamid.inbound.1',
  },
  quotedMessage: {
    _id: 'msg_inbound_1',
    whatsappMessageId: 'wamid.inbound.1',
    senderName: 'Customer',
    body: 'Do you offer a discount for annual billing?',
    type: 'TEXT',
    direction: 'INBOUND',
    unavailable: false,
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockUnavailableFallbackMessage: Message = {
  _id: 'msg_inbound_fallback_1',
  tenantId: 'tenant_1',
  conversationId: 'conv_pkg9_1',
  whatsappMessageId: 'wamid.inbound.fallback.1',
  direction: 'INBOUND',
  type: 'TEXT',
  body: 'Sounds good, let me check with my manager.',
  status: 'DELIVERED',
  context: {
    messageId: 'wamid.purged.old.1',
  },
  quotedMessage: {
    whatsappMessageId: 'wamid.purged.old.1',
    body: 'Original message unavailable',
    unavailable: true,
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe('Chats Package 9 — Contextual Quoted Replies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sseCallbacks = [];
  });

  // =========================================================================
  // 1. MessageBubble Quoted Previews & Reply Trigger
  // =========================================================================
  describe('1. MessageBubble Quoted Previews & Reply Trigger', () => {
    it('renders a compact quoted message preview inside the reply bubble', () => {
      render(
        <MessageBubble
          message={mockOutboundReplyMessage}
          onReply={vi.fn()}
        />
      );

      const preview = screen.getByTestId('bubble-quoted-preview');
      expect(preview).toBeInTheDocument();
      expect(screen.getByText('Customer')).toBeInTheDocument();
      expect(screen.getByText('Do you offer a discount for annual billing?')).toBeInTheDocument();
      expect(screen.getByText('Yes! We offer a 20% discount on annual subscriptions.')).toBeInTheDocument();
    });

    it('renders safe fallback when the referenced quoted message is unavailable', () => {
      render(
        <MessageBubble
          message={mockUnavailableFallbackMessage}
          onReply={vi.fn()}
        />
      );

      const preview = screen.getByTestId('bubble-quoted-preview');
      expect(preview).toBeInTheDocument();
      expect(preview).toHaveClass('unavailable');
      expect(screen.getByText('Original message')).toBeInTheDocument();
      expect(screen.getByText('Original message unavailable')).toBeInTheDocument();
    });

    it('clicking quoted message preview calls onScrollToMessage with target ID', () => {
      const handleScrollToMessage = vi.fn();
      render(
        <MessageBubble
          message={mockOutboundReplyMessage}
          onScrollToMessage={handleScrollToMessage}
        />
      );

      const preview = screen.getByTestId('bubble-quoted-preview');
      fireEvent.click(preview);

      expect(handleScrollToMessage).toHaveBeenCalledWith('msg_inbound_1');
    });

    it('renders Reply action button and clicking it calls onReply with the message', () => {
      const handleReply = vi.fn();
      render(
        <MessageBubble
          message={mockInboundMessage}
          onReply={handleReply}
        />
      );

      const replyBtn = screen.getByTestId('message-reply-btn');
      expect(replyBtn).toBeInTheDocument();
      expect(replyBtn).toHaveAttribute('title', 'Reply');

      fireEvent.click(replyBtn);
      expect(handleReply).toHaveBeenCalledTimes(1);
      expect(handleReply).toHaveBeenCalledWith(mockInboundMessage);
    });
  });

  // =========================================================================
  // 2. MessageComposer Quoted Reply Mode & Actions
  // =========================================================================
  describe('2. MessageComposer Quoted Reply Mode & Actions', () => {
    it('does not display reply preview bar when not in reply mode', () => {
      render(
        <MessageComposer
          conversation={mockConversation}
          onSendMessage={vi.fn()}
        />
      );

      expect(screen.queryByTestId('composer-reply-preview')).not.toBeInTheDocument();
    });

    it('displays composer reply preview bar with sender and snippet when replyingToMessage is set', () => {
      render(
        <MessageComposer
          conversation={mockConversation}
          replyingToMessage={mockInboundMessage}
          onCancelReply={vi.fn()}
          onSendMessage={vi.fn()}
        />
      );

      const preview = screen.getByTestId('composer-reply-preview');
      expect(preview).toBeInTheDocument();
      expect(screen.getByText('Replying to Emily Watson')).toBeInTheDocument();
      expect(screen.getByText('Do you offer a discount for annual billing?')).toBeInTheDocument();
    });

    it('clicking cancel button in composer dismisses reply mode via onCancelReply', () => {
      const handleCancelReply = vi.fn();
      render(
        <MessageComposer
          conversation={mockConversation}
          replyingToMessage={mockInboundMessage}
          onCancelReply={handleCancelReply}
          onSendMessage={vi.fn()}
        />
      );

      const cancelBtn = screen.getByTestId('composer-cancel-reply-btn');
      expect(cancelBtn).toBeInTheDocument();
      fireEvent.click(cancelBtn);

      expect(handleCancelReply).toHaveBeenCalledTimes(1);
    });

    it('sending text in reply mode forwards replyToMessageId and clears reply mode on success', async () => {
      const handleSendMessage = vi.fn().mockResolvedValue(undefined);
      const handleCancelReply = vi.fn();

      render(
        <MessageComposer
          conversation={mockConversation}
          replyingToMessage={mockInboundMessage}
          onCancelReply={handleCancelReply}
          onSendMessage={handleSendMessage}
        />
      );

      const textarea = screen.getByTestId('composer-textarea');
      fireEvent.change(textarea, { target: { value: 'Here is our annual pricing plan.' } });

      const sendBtn = screen.getByTestId('composer-send-btn');
      fireEvent.click(sendBtn);

      await waitFor(() => {
        expect(handleSendMessage).toHaveBeenCalledWith({
          type: 'TEXT',
          message: 'Here is our annual pricing plan.',
          replyToMessageId: 'msg_inbound_1',
        });
        expect(handleCancelReply).toHaveBeenCalledTimes(1);
        expect((textarea as HTMLTextAreaElement).value).toBe('');
      });
    });

    it('preserves draft text and reply mode on send failure so agent can retry', async () => {
      const handleSendMessage = vi.fn().mockRejectedValue(new Error('Network connection timeout'));
      const handleCancelReply = vi.fn();

      render(
        <MessageComposer
          conversation={mockConversation}
          replyingToMessage={mockInboundMessage}
          onCancelReply={handleCancelReply}
          onSendMessage={handleSendMessage}
        />
      );

      const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: 'Attempting send that fails.' } });

      const sendBtn = screen.getByTestId('composer-send-btn');
      fireEvent.click(sendBtn);

      await waitFor(() => {
        expect(screen.getByTestId('composer-error-banner')).toBeInTheDocument();
        expect(screen.getByText('Network connection timeout')).toBeInTheDocument();
      });

      // Draft text and reply mode MUST be preserved
      expect(textarea.value).toBe('Attempting send that fails.');
      expect(handleCancelReply).not.toHaveBeenCalled();
      expect(screen.getByTestId('composer-reply-preview')).toBeInTheDocument();
    });
  });

  // =========================================================================
  // 3. ChatPanel Integration & Real-time Flow
  // =========================================================================
  describe('3. ChatPanel Integration & Real-time Flow', () => {
    it('clicking reply button on a bubble activates composer reply preview', async () => {
      render(
        <ChatPanel
          conversation={mockConversation}
          messages={[mockInboundMessage]}
          isLoadingMessages={false}
          onSendMessage={vi.fn()}
        />
      );

      expect(screen.queryByTestId('composer-reply-preview')).not.toBeInTheDocument();

      const replyBtn = screen.getByTestId('message-reply-btn');
      fireEvent.click(replyBtn);

      await waitFor(() => {
        expect(screen.getByTestId('composer-reply-preview')).toBeInTheDocument();
        expect(screen.getByText('Replying to Emily Watson')).toBeInTheDocument();
      });
    });

    it('switching active conversation clears any active reply mode', async () => {
      const { rerender } = render(
        <ChatPanel
          conversation={mockConversation}
          messages={[mockInboundMessage]}
          isLoadingMessages={false}
          onSendMessage={vi.fn()}
        />
      );

      // Enter reply mode
      const replyBtn = screen.getByTestId('message-reply-btn');
      fireEvent.click(replyBtn);

      await waitFor(() => {
        expect(screen.getByTestId('composer-reply-preview')).toBeInTheDocument();
      });

      // Switch conversation
      const anotherConversation: Conversation = {
        ...mockConversation,
        _id: 'conv_pkg9_2',
        contactId: {
          _id: 'contact_2',
          name: 'David Miller',
          phone: '+15557778899',
          optedOut: false,
        },
      };

      rerender(
        <ChatPanel
          conversation={anotherConversation}
          messages={[]}
          isLoadingMessages={false}
          onSendMessage={vi.fn()}
        />
      );

      // Reply mode must be cleared
      expect(screen.queryByTestId('composer-reply-preview')).not.toBeInTheDocument();
    });
  });
});
