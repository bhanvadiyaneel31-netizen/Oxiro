import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MessageBubble } from '../components/inbox/MessageBubble';
import { TeamInbox } from '../components/inbox/TeamInbox';
import type { Conversation, Message } from '../types';

let sseCallbacks: Array<(event: any) => void> = [];
let statusChangeCallbacks: Array<(status: string) => void> = [];

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_recovery', displayName: 'Recovery Agent', email: 'recovery@oxiro.io', role: 'AGENT' },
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

vi.mock('../api/client', () => ({
  getToken: vi.fn(() => 'mock-token'),
  api: {
    inbox: {
      listConversations: (...args: any[]) => mockListConversations(...args),
      listMessages: (...args: any[]) => mockListMessages(...args),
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
      markConversationRead: vi.fn().mockResolvedValue({ success: true }),
    },
    contacts: {
      get360Profile: vi.fn().mockResolvedValue({ success: true, contact: {} }),
      updateContact: vi.fn(),
      listFollowUps: vi.fn().mockResolvedValue({ success: true, followUps: [] }),
    },
    followUps: {
      list: vi.fn().mockResolvedValue({ success: true, followUps: [] }),
    },
  },
}));

const mockConversation: Conversation = {
  _id: 'conv_recovery_10',
  tenantId: 'tenant_recovery',
  contactId: {
    _id: 'contact_rec_1',
    name: 'Reliability Lead',
    phone: '+15559990000',
  },
  whatsappNumberId: {
    _id: 'wa_num_1',
    displayPhoneNumber: '+1 555 123 4567',
  },
  status: 'OPEN',
  unreadCount: 0,
  assignmentStatus: 'UNASSIGNED',
  lastMessagePreview: 'Latest test preview',
  lastMessageAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe('Chats Package 10: Frontend Conversation Reliability & Recovery Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sseCallbacks = [];
    statusChangeCallbacks = [];
  });

  describe('Area D: Message Status Indicators (ACCEPTED and UNCERTAIN)', () => {
    it('renders ACCEPTED status with check icon and accepted title', () => {
      const msg: Message = {
        _id: 'msg_accepted_1',
        tenantId: 'tenant_recovery',
        conversationId: 'conv_recovery_10',
        direction: 'OUTBOUND',
        type: 'TEXT',
        body: 'Message awaiting delivery confirmation',
        status: 'ACCEPTED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { container } = render(<MessageBubble message={msg} />);
      expect(screen.getByText('Message awaiting delivery confirmation')).toBeInTheDocument();

      const statusIcon = container.querySelector('[title="Accepted by WhatsApp"]');
      expect(statusIcon).toBeInTheDocument();
    });

    it('renders UNCERTAIN status with warning indicator and explanation title', () => {
      const msg: Message = {
        _id: 'msg_uncertain_1',
        tenantId: 'tenant_recovery',
        conversationId: 'conv_recovery_10',
        direction: 'OUTBOUND',
        type: 'TEXT',
        body: 'Message with ambiguous outcome',
        status: 'UNCERTAIN',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { container } = render(<MessageBubble message={msg} />);
      expect(screen.getByText('Message with ambiguous outcome')).toBeInTheDocument();

      const statusIcon = container.querySelector('[title="Delivery outcome uncertain"]');
      expect(statusIcon).toBeInTheDocument();
    });
  });

  describe('Area C & D: Monotonic SSE Status Progression in TeamInbox', () => {
    it('strictly prevents status regression when receiving out-of-order SSE status events', async () => {
      const initialMessage: Message = {
        _id: 'msg_progression_1',
        tenantId: 'tenant_recovery',
        conversationId: 'conv_recovery_10',
        whatsappMessageId: 'wamid_progression_1',
        direction: 'OUTBOUND',
        type: 'TEXT',
        body: 'Message in read state',
        status: 'READ',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation],
        total: 1,
      });

      mockListMessages.mockResolvedValue({
        success: true,
        messages: [initialMessage],
        hasMore: false,
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByText('Reliability Lead')).toBeInTheDocument();
      });

      screen.getByText('Reliability Lead').click();

      await waitFor(() => {
        expect(screen.getByText('Message in read state')).toBeInTheDocument();
      });

      // Confirm READ status (title="Read by customer")
      expect(document.querySelector('[title="Read by customer"]')).toBeInTheDocument();

      // 1. Emit out-of-order 'DELIVERED' status SSE event
      expect(sseCallbacks.length).toBeGreaterThan(0);
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.status.updated',
          data: {
            conversationId: 'conv_recovery_10',
            messageId: 'msg_progression_1',
            status: 'DELIVERED',
          },
        })
      );

      // Verify status did NOT regress to DELIVERED; still READ
      await waitFor(() => {
        expect(document.querySelector('[title="Read by customer"]')).toBeInTheDocument();
        expect(document.querySelector('[title="Delivered to customer phone"]')).toBeNull();
      });

      // 2. Emit out-of-order 'SENT' status SSE event
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.status.updated',
          data: {
            conversationId: 'conv_recovery_10',
            messageId: 'msg_progression_1',
            status: 'SENT',
          },
        })
      );

      // Verify status did NOT regress to SENT; still READ
      await waitFor(() => {
        expect(document.querySelector('[title="Read by customer"]')).toBeInTheDocument();
        expect(document.querySelector('[title="Sent to WhatsApp Cloud API"]')).toBeNull();
      });
    });

    it('advances status forward when valid sequential SSE events arrive', async () => {
      const initialMessage: Message = {
        _id: 'msg_advancing_1',
        tenantId: 'tenant_recovery',
        conversationId: 'conv_recovery_10',
        whatsappMessageId: 'wamid_advancing_1',
        direction: 'OUTBOUND',
        type: 'TEXT',
        body: 'Advancing message test',
        status: 'ACCEPTED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation],
        total: 1,
      });

      mockListMessages.mockResolvedValue({
        success: true,
        messages: [initialMessage],
        hasMore: false,
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByText('Reliability Lead')).toBeInTheDocument();
      });

      screen.getByText('Reliability Lead').click();

      await waitFor(() => {
        expect(screen.getByText('Advancing message test')).toBeInTheDocument();
      });

      // Verify initial ACCEPTED status
      expect(document.querySelector('[title="Accepted by WhatsApp"]')).toBeInTheDocument();

      // 1. Emit 'SENT' SSE event
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.status.updated',
          data: {
            conversationId: 'conv_recovery_10',
            messageId: 'msg_advancing_1',
            status: 'SENT',
          },
        })
      );

      await waitFor(() => {
        expect(document.querySelector('[title="Sent to WhatsApp Cloud API"]')).toBeInTheDocument();
      });

      // 2. Emit 'DELIVERED' SSE event
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.status.updated',
          data: {
            conversationId: 'conv_recovery_10',
            messageId: 'msg_advancing_1',
            status: 'DELIVERED',
          },
        })
      );

      await waitFor(() => {
        expect(document.querySelector('[title="Delivered to customer phone"]')).toBeInTheDocument();
      });

      // 3. Emit 'READ' SSE event
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.status.updated',
          data: {
            conversationId: 'conv_recovery_10',
            messageId: 'msg_advancing_1',
            status: 'READ',
          },
        })
      );

      await waitFor(() => {
        expect(document.querySelector('[title="Read by customer"]')).toBeInTheDocument();
      });
    });
  });

  describe('Area D: SSE Reconnection and Authoritative Recovery', () => {
    it('refreshes conversations and active message thread from authoritative API upon SSE reconnection', async () => {
      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation],
        total: 1,
      });

      mockListMessages.mockResolvedValue({
        success: true,
        messages: [],
        hasMore: false,
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByText('Reliability Lead')).toBeInTheDocument();
      });

      screen.getByText('Reliability Lead').click();

      await waitFor(() => {
        expect(mockListMessages).toHaveBeenCalledWith('conv_recovery_10');
      });

      const initialConvCalls = mockListConversations.mock.calls.length;
      const initialMsgCalls = mockListMessages.mock.calls.length;

      // Simulate SSE connection dropped
      statusChangeCallbacks.forEach((cb) => cb('DISCONNECTED'));

      // Simulate SSE reconnected
      statusChangeCallbacks.forEach((cb) => cb('CONNECTED'));

      // Verify that conversations and messages were refetched from authoritative REST API
      await waitFor(() => {
        expect(mockListConversations.mock.calls.length).toBeGreaterThan(initialConvCalls);
        expect(mockListMessages.mock.calls.length).toBeGreaterThan(initialMsgCalls);
      });
    });
  });

  describe('Area D: Deduplication of Duplicate SSE Message Events', () => {
    it('does not duplicate messages when receiving repeated message.received events', async () => {
      mockListConversations.mockResolvedValue({
        success: true,
        conversations: [mockConversation],
        total: 1,
      });

      mockListMessages.mockResolvedValue({
        success: true,
        messages: [],
        hasMore: false,
      });

      render(<TeamInbox />);

      await waitFor(() => {
        expect(screen.getByText('Reliability Lead')).toBeInTheDocument();
      });

      screen.getByText('Reliability Lead').click();

      const duplicateMsg: Message = {
        _id: 'msg_inbound_dup_1',
        tenantId: 'tenant_recovery',
        conversationId: 'conv_recovery_10',
        whatsappMessageId: 'wamid_inbound_dup_1',
        direction: 'INBOUND',
        type: 'TEXT',
        body: 'Inbound repeated text',
        status: 'DELIVERED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // Emit first SSE event
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.received',
          data: {
            conversationId: 'conv_recovery_10',
            message: duplicateMsg,
          },
        })
      );

      await waitFor(() => {
        expect(screen.getAllByText('Inbound repeated text')).toHaveLength(1);
      });

      // Emit exact same SSE event again (replay)
      sseCallbacks.forEach((cb) =>
        cb({
          type: 'message.received',
          data: {
            conversationId: 'conv_recovery_10',
            message: duplicateMsg,
          },
        })
      );

      // Verify it is STILL rendered exactly once
      expect(screen.getAllByText('Inbound repeated text')).toHaveLength(1);
    });
  });
});
