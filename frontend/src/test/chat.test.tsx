import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ChatPanel } from '../components/inbox/ChatPanel';
import { MessageBubble } from '../components/inbox/MessageBubble';
import { MessageComposer } from '../components/inbox/MessageComposer';
import type { Conversation, Message } from '../types';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_current', displayName: 'Agent Sarah', email: 'sarah@oxiro.io', role: 'AGENT' },
  }),
}));

const mockConversation: Conversation = {
  _id: 'conv_123',
  tenantId: 'tenant_1',
  contactId: {
    _id: 'contact_123',
    phone: '15551234567',
    name: 'Emily Davis',
    optedOut: false,
  },
  status: 'OPEN',
  assignmentStatus: 'UNASSIGNED',
  unreadCount: 0,
  conversationWindowUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockMessages: Message[] = [
  {
    _id: 'msg_1',
    tenantId: 'tenant_1',
    conversationId: 'conv_123',
    direction: 'INBOUND',
    type: 'TEXT',
    body: 'Hello! What are your business hours?',
    status: 'RECEIVED',
    createdAt: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
    updatedAt: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
  },
  {
    _id: 'msg_2',
    tenantId: 'tenant_1',
    conversationId: 'conv_123',
    direction: 'OUTBOUND',
    type: 'TEXT',
    body: 'Hi Emily! We are open Monday through Friday 9am to 6pm.',
    status: 'DELIVERED',
    source: 'HUMAN_AGENT',
    agentId: 'agent_current',
    createdAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
    updatedAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
  },
];

describe('Chat Panel & Message Thread (ChatPanel)', () => {
  it('renders contact details and message thread', () => {
    render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        onSendMessage={vi.fn()}
        onAssignToMe={vi.fn()}
        onUnassign={vi.fn()}
        onResolve={vi.fn()}
        onReopen={vi.fn()}
      />
    );

    expect(screen.getByText('Emily Davis')).toBeInTheDocument();
    expect(screen.getByText('+15551234567')).toBeInTheDocument();
    expect(screen.getByText('Hello! What are your business hours?')).toBeInTheDocument();
    expect(screen.getByText('Hi Emily! We are open Monday through Friday 9am to 6pm.')).toBeInTheDocument();
  });

  it('renders MessageBubble correctly with timestamps and delivery status', () => {
    const { container } = render(<MessageBubble message={mockMessages[1]} />);

    expect(screen.getByText('Hi Emily! We are open Monday through Friday 9am to 6pm.')).toBeInTheDocument();
    expect(container.querySelector('.message-bubble-wrapper.outbound')).toBeInTheDocument();
    expect(container.querySelector('.status-icon.delivered')).toBeInTheDocument();
  });

  it('allows agent to submit a reply via MessageComposer', async () => {
    const onSendMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        onSendMessage={onSendMessage}
        isOptedOut={false}
      />
    );

    const textarea = screen.getByPlaceholderText(/type a message/i);
    fireEvent.change(textarea, { target: { value: 'How else can I help today?' } });

    const sendBtn = screen.getByRole('button', { name: /send message/i });
    expect(sendBtn).not.toBeDisabled();

    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('How else can I help today?');
    });

    expect(textarea).toHaveValue('');
  });

  it('blocks outbound messaging and shows compliance alert when contact has opted out', () => {
    render(
      <MessageComposer
        onSendMessage={vi.fn()}
        isOptedOut={true}
      />
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/recipient opted out/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/messaging disabled/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: /send message/i })).toBeDisabled();
  });

  it('triggers assign and resolve actions from chat header', () => {
    const onAssignToMe = vi.fn();
    const onResolve = vi.fn();

    render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        onSendMessage={vi.fn()}
        onAssignToMe={onAssignToMe}
        onUnassign={vi.fn()}
        onResolve={onResolve}
        onReopen={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /assign to me/i }));
    expect(onAssignToMe).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /resolve/i }));
    expect(onResolve).toHaveBeenCalledTimes(1);
  });

  it('renders "Load older messages" button when hasMoreMessages is true and triggers callback', () => {
    const onLoadOlderMessages = vi.fn();

    render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        hasMoreMessages={true}
        onLoadOlderMessages={onLoadOlderMessages}
        onSendMessage={vi.fn()}
        onAssignToMe={vi.fn()}
        onUnassign={vi.fn()}
        onResolve={vi.fn()}
        onReopen={vi.fn()}
      />
    );

    const loadMoreBtn = screen.getByRole('button', { name: /load older messages/i });
    expect(loadMoreBtn).toBeInTheDocument();

    fireEvent.click(loadMoreBtn);
    expect(onLoadOlderMessages).toHaveBeenCalledTimes(1);
  });

  it('displays loading indicator when isLoadingOlderMessages is true', () => {
    render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        hasMoreMessages={true}
        isLoadingOlderMessages={true}
        onSendMessage={vi.fn()}
        onAssignToMe={vi.fn()}
        onUnassign={vi.fn()}
        onResolve={vi.fn()}
        onReopen={vi.fn()}
      />
    );

    expect(screen.getByText(/loading older messages\.\.\./i)).toBeInTheDocument();
  });

  it('displays error banner and retry button when olderMessagesError is provided', () => {
    const onLoadOlderMessages = vi.fn();

    render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        hasMoreMessages={true}
        olderMessagesError="Network timeout loading history"
        onLoadOlderMessages={onLoadOlderMessages}
        onSendMessage={vi.fn()}
        onAssignToMe={vi.fn()}
        onUnassign={vi.fn()}
        onResolve={vi.fn()}
        onReopen={vi.fn()}
      />
    );

    expect(screen.getByText('Network timeout loading history')).toBeInTheDocument();
    const retryBtn = screen.getByRole('button', { name: /retry loading older messages/i });
    expect(retryBtn).toBeInTheDocument();

    fireEvent.click(retryBtn);
    expect(onLoadOlderMessages).toHaveBeenCalledTimes(1);
  });

  it('renders "Beginning of conversation history" when hasMoreMessages is false and messages exist', () => {
    render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        hasMoreMessages={false}
        onSendMessage={vi.fn()}
        onAssignToMe={vi.fn()}
        onUnassign={vi.fn()}
        onResolve={vi.fn()}
        onReopen={vi.fn()}
      />
    );

    expect(screen.getByText(/beginning of conversation history/i)).toBeInTheDocument();
  });

  it('displays Jump to latest button when scrolled up from bottom and handles click', () => {
    const { container } = render(
      <ChatPanel
        conversation={mockConversation}
        messages={mockMessages}
        isLoadingMessages={false}
        onSendMessage={vi.fn()}
        onAssignToMe={vi.fn()}
        onUnassign={vi.fn()}
        onResolve={vi.fn()}
        onReopen={vi.fn()}
      />
    );

    const scrollArea = container.querySelector('.messages-scroll-area') as HTMLDivElement;
    expect(scrollArea).toBeInTheDocument();

    // Mock scrollTo on HTMLElement
    scrollArea.scrollTo = vi.fn();

    // Simulate scrolled up (distance from bottom > 80px)
    Object.defineProperty(scrollArea, 'scrollTop', { value: 100, configurable: true, writable: true });
    Object.defineProperty(scrollArea, 'scrollHeight', { value: 1000, configurable: true, writable: true });
    Object.defineProperty(scrollArea, 'clientHeight', { value: 400, configurable: true, writable: true });

    fireEvent.scroll(scrollArea);

    const jumpBtn = screen.getByRole('button', { name: /jump to latest/i });
    expect(jumpBtn).toBeInTheDocument();

    fireEvent.click(jumpBtn);
    expect(scrollArea.scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' });
  });
});

