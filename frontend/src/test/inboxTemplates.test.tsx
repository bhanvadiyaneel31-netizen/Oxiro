import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MessageComposer } from '../components/inbox/MessageComposer';
import { MessageBubble } from '../components/inbox/MessageBubble';
import type { Conversation, Template, Message } from '../types';
import { api } from '../api/client';

// Mock AuthContext
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_alice', displayName: 'Alice Agent', email: 'alice@oxiro.io', role: 'AGENT' },
  }),
}));

// Mock API client
vi.mock('../api/client', () => ({
  api: {
    inbox: {
      getEligibleTemplates: vi.fn(),
      sendMessage: vi.fn(),
      listCannedResponses: vi.fn().mockResolvedValue({ success: true, responses: [] }),
    },
  },
}));

const mockApprovedTemplates: Template[] = [
  {
    _id: 'tpl_order_status',
    tenantId: 'tenant_1',
    name: 'order_status_update',
    language: 'en_US',
    category: 'UTILITY',
    status: 'APPROVED',
    variableCount: 2,
    components: [
      {
        type: 'HEADER',
        format: 'TEXT',
        text: 'Order Status Notification',
      },
      {
        type: 'BODY',
        text: 'Hello {{1}}, your order #{{2}} is confirmed.',
      },
      {
        type: 'FOOTER',
        text: 'Thank you for shopping with us.',
      },
      {
        type: 'BUTTONS',
        buttons: [{ type: 'QUICK_REPLY', text: 'Track Order' }],
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    _id: 'tpl_welcome',
    tenantId: 'tenant_1',
    name: 'welcome_greeting',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    variableCount: 1,
    components: [
      {
        type: 'BODY',
        text: 'Welcome {{1}} to our VIP community!',
      },
    ],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

const createOpenConversation = (): Conversation => ({
  _id: 'conv_open_1',
  tenantId: 'tenant_1',
  contactId: {
    _id: 'contact_1',
    phone: '15551234567',
    name: 'John Doe',
    optedOut: false,
  },
  status: 'OPEN',
  assignmentStatus: 'UNASSIGNED',
  unreadCount: 0,
  // 12 hours remaining in service window
  conversationWindowUntil: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

const createExpiredConversation = (): Conversation => ({
  _id: 'conv_expired_1',
  tenantId: 'tenant_1',
  contactId: {
    _id: 'contact_2',
    phone: '15557654321',
    name: 'Jane Smith',
    optedOut: false,
  },
  status: 'OPEN',
  assignmentStatus: 'UNASSIGNED',
  unreadCount: 0,
  // Expired 2 hours ago
  conversationWindowUntil: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

describe('Chats Package 4: Team Inbox Approved Template Selection & 24h Window', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('1. Open window mode: renders free-form text composer and active service window banner', async () => {
    const convOpen = createOpenConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: true,
      windowUntil: convOpen.conversationWindowUntil,
      canSendFreeForm: true,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    const onSendMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        conversation={convOpen}
        onSendMessage={onSendMessage}
        isOptedOut={false}
      />
    );

    // Active window banner should be visible
    expect(screen.getByTestId('service-window-banner')).toHaveClass('open');
    expect(screen.getByText(/24h Service Window Active/i)).toBeInTheDocument();

    // Free-form composer should be visible
    const textarea = screen.getByTestId('composer-textarea');
    expect(textarea).toBeInTheDocument();
    expect(textarea).not.toBeDisabled();

    // Send a message
    fireEvent.change(textarea, { target: { value: 'Hi John, how can I assist you?' } });
    const sendBtn = screen.getByTestId('composer-send-btn');
    expect(sendBtn).not.toBeDisabled();
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith('Hi John, how can I assist you?');
    });
  });

  it('2. Expired window mode: automatically forces template mode and hides free-form text input', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: convExpired.conversationWindowUntil,
      canSendFreeForm: false,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    const onSendMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={onSendMessage}
        isOptedOut={false}
      />
    );

    // Expired window banner should be visible
    expect(screen.getByTestId('service-window-banner')).toHaveClass('expired');
    expect(screen.getByText(/24h Service Window Expired/i)).toBeInTheDocument();

    // Template flow must be visible
    await waitFor(() => {
      expect(screen.getByTestId('template-composer-flow')).toBeInTheDocument();
    });

    // Free-form textarea should NOT exist
    expect(screen.queryByTestId('composer-textarea')).not.toBeInTheDocument();
  });

  it('3. Loads eligible approved templates and generates parameter inputs dynamically', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('template-select')).toBeInTheDocument();
    });

    // Should generate inputs for the 2 variables of order_status_update
    expect(screen.getByTestId('template-param-input-1')).toBeInTheDocument();
    expect(screen.getByTestId('template-param-input-2')).toBeInTheDocument();

    // Switch to welcome_greeting template (1 variable)
    const select = screen.getByTestId('template-select');
    fireEvent.change(select, { target: { value: 'tpl_welcome' } });

    await waitFor(() => {
      expect(screen.getByTestId('template-param-input-1')).toBeInTheDocument();
      expect(screen.queryByTestId('template-param-input-2')).not.toBeInTheDocument();
    });
  });

  it('4. Empty template list: shows clear empty state and does NOT fall back to prohibited free-form text', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
      templates: [],
    });

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('empty-templates-state')).toBeInTheDocument();
    });
    expect(screen.getByText(/No Approved WhatsApp Templates Available/i)).toBeInTheDocument();

    // Prohibited free-form textarea must still be absent
    expect(screen.queryByTestId('composer-textarea')).not.toBeInTheDocument();
    expect(screen.queryByTestId('send-template-btn')).not.toBeInTheDocument();
  });

  it('5. Live rendered template preview updates as parameters are typed', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('template-preview-card')).toBeInTheDocument();
    });

    const param1 = screen.getByTestId('template-param-input-1');
    const param2 = screen.getByTestId('template-param-input-2');

    fireEvent.change(param1, { target: { value: 'John' } });
    fireEvent.change(param2, { target: { value: 'ORD-9876' } });

    // Preview should show rendered body and header
    expect(screen.getByText('Order Status Notification')).toBeInTheDocument();
    expect(screen.getByText('Hello John, your order #ORD-9876 is confirmed.')).toBeInTheDocument();
    expect(screen.getByText('Thank you for shopping with us.')).toBeInTheDocument();
    expect(screen.getByText('Track Order')).toBeInTheDocument();
  });

  it('6. Validation & Sending: validates required parameters and calls onSendMessage with compliant template payload', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    const onSendMessage = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={onSendMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('send-template-btn')).toBeInTheDocument();
    });

    const sendBtn = screen.getByTestId('send-template-btn');
    // Button is disabled when parameters are empty
    expect(sendBtn).toBeDisabled();

    // Fill in parameters
    fireEvent.change(screen.getByTestId('template-param-input-1'), { target: { value: 'Emily' } });
    fireEvent.change(screen.getByTestId('template-param-input-2'), { target: { value: 'ORD-5432' } });

    expect(sendBtn).not.toBeDisabled();
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(onSendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TEMPLATE',
          templateId: 'tpl_order_status',
          templateName: 'order_status_update',
          language: 'en_US',
          parameters: ['Emily', 'ORD-5432'],
        })
      );
    });
  });

  it('7. Displays actionable error banner on provider or backend failure', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    const onSendMessage = vi.fn().mockRejectedValue(new Error('Meta Graph API: (#100) Parameter validation failed'));

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={onSendMessage}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('send-template-btn')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByTestId('template-param-input-1'), { target: { value: 'Emily' } });
    fireEvent.change(screen.getByTestId('template-param-input-2'), { target: { value: 'ORD-5432' } });

    fireEvent.click(screen.getByTestId('send-template-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('composer-error-banner')).toBeInTheDocument();
      expect(screen.getByText(/Meta Graph API: \(#100\) Parameter validation failed/i)).toBeInTheDocument();
    });
  });

  it('8. Contact opt-out compliance: completely blocks messaging when contact has opted out', async () => {
    const convOptedOut = createExpiredConversation();
    convOptedOut.contactId.optedOut = true;

    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: true,
      templates: mockApprovedTemplates,
    });

    render(
      <MessageComposer
        conversation={convOptedOut}
        onSendMessage={vi.fn()}
        isOptedOut={true}
      />
    );

    expect(screen.getByTestId('compliance-optout-banner')).toBeInTheDocument();
    expect(screen.getByText(/Customer sent a STOP keyword/i)).toBeInTheDocument();
    // Freeform textarea and send button must be disabled
    expect(screen.getByTestId('composer-textarea')).toBeDisabled();
    expect(screen.getByTestId('composer-send-btn')).toBeDisabled();
  });

  it('9. Allows toggling between free-form and template mode when service window is open', async () => {
    const convOpen = createOpenConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      isWindowOpen: true,
      windowUntil: convOpen.conversationWindowUntil,
      canSendFreeForm: true,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    render(
      <MessageComposer
        conversation={convOpen}
        onSendMessage={vi.fn()}
      />
    );

    // Initial state: free-form
    expect(screen.getByTestId('freeform-composer-row')).toBeInTheDocument();

    // Click "Use Template" button in toolbar
    const templateToggleBtn = screen.getByTestId('toggle-template-mode-btn');
    fireEvent.click(templateToggleBtn);

    // Template flow should appear
    await waitFor(() => {
      expect(screen.getByTestId('template-composer-flow')).toBeInTheDocument();
    });

    // Click "Free-form" button to switch back
    const freeformToggleBtn = screen.getByRole('button', { name: /free-form/i });
    fireEvent.click(freeformToggleBtn);

    expect(screen.getByTestId('freeform-composer-row')).toBeInTheDocument();
  });

  it('10. Renders MessageBubble cleanly for TEMPLATE messages with rendered text or fallback', () => {
    const templateMessageWithBody: Message = {
      _id: 'msg_tpl_1',
      tenantId: 'tenant_1',
      conversationId: 'conv_1',
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      body: 'Hello John, your order #ORD-9876 is confirmed.',
      status: 'SENT',
      source: 'HUMAN_AGENT',
      agentId: 'agent_alice',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const { unmount } = render(<MessageBubble message={templateMessageWithBody} />);
    expect(screen.getByText('Hello John, your order #ORD-9876 is confirmed.')).toBeInTheDocument();
    unmount();

    // Fallback when body is empty
    const templateMessageEmptyBody: Message = {
      ...templateMessageWithBody,
      _id: 'msg_tpl_2',
      body: '',
    };
    render(<MessageBubble message={templateMessageEmptyBody} />);
    expect(screen.getByText('[Template message]')).toBeInTheDocument();
  });
});
