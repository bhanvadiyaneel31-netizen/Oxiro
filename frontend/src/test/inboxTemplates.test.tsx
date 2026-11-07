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
    templates: {
      getTemplateDefaults: vi.fn((id: string) => {
        if (id === 'tpl_welcome_message') {
          return Promise.resolve({
            success: true,
            defaults: {
              variables: { '1': 'Customer' },
              headerMedia: {
                type: 'IMAGE',
                mediaAssetId: 'asset_welcome_1',
                originalFilename: 'welcome_hero.jpg',
                url: '/api/templates/media/asset_welcome_1',
                sizeBytes: 2048,
              },
            },
          });
        }
        return Promise.resolve({ success: true, defaults: {} });
      }),
      uploadMedia: vi.fn().mockResolvedValue({
        success: true,
        asset: {
          mediaAssetId: 'asset_123',
          originalFilename: 'sample.png',
          url: 'https://cdn.example.com/sample.png',
          sizeBytes: 10240,
          detectedMimeType: 'image/png',
        },
      }),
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

  it('2. Expired window mode: displays compact policy notification, disables textarea, and clicking Use Template opens modal', async () => {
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

    // Compact notification button and toggle button should exist
    expect(screen.getByTestId('use-template-modal-btn')).toBeInTheDocument();
    expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();

    // Free-form textarea is disabled with policy placeholder
    const textarea = screen.getByTestId('composer-textarea');
    expect(textarea).toBeDisabled();
    expect(textarea).toHaveAttribute(
      'placeholder',
      expect.stringContaining('24h Service Window Expired')
    );

    // Attachment button is disabled
    expect(screen.getByTestId('composer-attach-btn')).toBeDisabled();

    // Clicking "Use Template" opens the modal with template composer flow
    fireEvent.click(screen.getByTestId('use-template-modal-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('send-template-modal')).toBeInTheDocument();
      expect(screen.getByTestId('template-composer-flow')).toBeInTheDocument();
    });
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

    // Open template modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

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

    // Free-form textarea must be disabled
    expect(screen.getByTestId('composer-textarea')).toBeDisabled();

    // Open modal
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('empty-templates-state')).toBeInTheDocument();
    });
    expect(screen.getByText(/No Approved WhatsApp Templates Available/i)).toBeInTheDocument();

    // Send button in modal should be disabled
    expect(screen.getByTestId('send-template-btn')).toBeDisabled();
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('send-template-btn')).toBeInTheDocument();
    });

    const sendBtn = screen.getByTestId('send-template-btn');

    // Click without filling parameters triggers validation error
    fireEvent.click(sendBtn);
    expect(onSendMessage).not.toHaveBeenCalled();

    // Fill in parameters
    fireEvent.change(screen.getByTestId('template-param-input-1'), { target: { value: 'Emily' } });
    fireEvent.change(screen.getByTestId('template-param-input-2'), { target: { value: 'ORD-5432' } });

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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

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
    // Modal stays open so agent can review/correct
    expect(screen.getByTestId('send-template-modal')).toBeInTheDocument();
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
    // Freeform textarea and action buttons must be disabled
    expect(screen.getByTestId('composer-textarea')).toBeDisabled();
    const actionBtn =
      screen.queryByTestId('composer-send-btn') || screen.getByTestId('toggle-template-mode-btn');
    expect(actionBtn).toBeDisabled();
  });

  it('9. Allows opening template modal when service window is open and closing it', async () => {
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

    // Modal template flow should appear
    await waitFor(() => {
      expect(screen.getByTestId('send-template-modal')).toBeInTheDocument();
      expect(screen.getByTestId('template-composer-flow')).toBeInTheDocument();
    });

    // Click "Cancel" button to close modal
    const cancelBtn = screen.getByTestId('modal-cancel-btn');
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('send-template-modal')).not.toBeInTheDocument();
    });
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

  it('11. MessageBubble renders coupon code and carousel badges for rich template messages', () => {
    const richTemplateMessage: Message = {
      _id: 'msg_rich_1',
      tenantId: 'tenant_1',
      conversationId: 'conv_1',
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      body: 'Get 20% off fresh strawberries this weekend!',
      status: 'DELIVERED',
      content: {
        template: {
          name: 'strawberries_limited_offer',
          language: 'en_US',
          couponCode: 'BERRIES20',
          carouselCards: [
            { cardIndex: 0, headerImage: { link: 'https://cdn.example.com/c1.jpg' } },
            { cardIndex: 1, headerImage: { link: 'https://cdn.example.com/c2.jpg' } },
          ],
        },
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    render(<MessageBubble message={richTemplateMessage} />);
    expect(screen.getByText(/Offer Code: BERRIES20/i)).toBeInTheDocument();
    expect(screen.getByText(/Carousel \(2 Cards\)/i)).toBeInTheDocument();
    expect(screen.getByText('Get 20% off fresh strawberries this weekend!')).toBeInTheDocument();
  });

  it('12. MessageComposer includes headerImage, couponCode, and carouselCards in dispatch payload', async () => {
    const richTemplates: Template[] = [
      {
        _id: 'tpl_rich',
        tenantId: 'tenant_1',
        name: 'promo_experience',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'BODY', text: 'Special discount!' },
          {
            type: 'LIMITED_TIME_OFFER',
            limited_time_offer: { text: 'Limited time discount', has_expiration: true },
          },
          {
            type: 'CAROUSEL',
            cards: [
              { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'C1' }] },
              { components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'C2' }] },
            ],
          },
          {
            type: 'BUTTONS',
            buttons: [{ type: 'COPY_CODE', text: 'Copy Code' }],
          },
        ],
        variableCount: 0,
        createdAt: '2026-10-20T00:00:00Z',
        updatedAt: '2026-10-20T00:00:00Z',
      },
    ];

    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      templates: richTemplates,
      isWindowOpen: false,
      windowUntil: convExpired.conversationWindowUntil,
      canSendFreeForm: false,
      optedOut: false,
    });

    const mockOnSend = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={mockOnSend}
      />
    );

    // Open template modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('composer-header-image-input')).toBeInTheDocument();
      expect(screen.getByTestId('composer-coupon-code-input')).toBeInTheDocument();
      expect(screen.getByTestId('composer-carousel-card-input-0')).toBeInTheDocument();
    });

    // Populate inputs
    fireEvent.change(screen.getByTestId('composer-header-image-input'), {
      target: { value: 'https://example.com/header.jpg' },
    });
    fireEvent.change(screen.getByTestId('composer-coupon-code-input'), {
      target: { value: 'SAVE50' },
    });
    fireEvent.change(screen.getByTestId('composer-carousel-card-input-0'), {
      target: { value: 'https://example.com/card1.jpg' },
    });
    fireEvent.change(screen.getByTestId('composer-carousel-card-input-1'), {
      target: { value: 'https://example.com/card2.jpg' },
    });

    // Send template
    fireEvent.click(screen.getByTestId('send-template-btn'));

    await waitFor(() => {
      expect(mockOnSend).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TEMPLATE',
          templateId: 'tpl_rich',
          headerImage: { mediaUrl: 'https://example.com/header.jpg' },
          couponCode: 'SAVE50',
          carouselCards: [
            { cardIndex: 0, headerImage: { mediaUrl: 'https://example.com/card1.jpg' } },
            { cardIndex: 1, headerImage: { mediaUrl: 'https://example.com/card2.jpg' } },
          ],
        })
      );
    });
  });

  it('13. Inbound reply dynamically unlocks expired window and displays active service window banner', async () => {
    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValueOnce({
      success: true,
      isWindowOpen: false,
      windowUntil: convExpired.conversationWindowUntil,
      canSendFreeForm: false,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    const mockOnSend = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={mockOnSend}
      />
    );

    // Initially expired: shows expired banner and template mode action button
    await waitFor(() => {
      expect(screen.getByTestId('service-window-banner')).toHaveClass('expired');
      expect(screen.getByText(/24h Service Window Expired/i)).toBeInTheDocument();
      expect(screen.getByTestId('use-template-modal-btn')).toBeInTheDocument();
      expect(screen.getByTestId('composer-textarea')).toBeDisabled();
    });

    // Inbound customer reply arrives! Backend updates window for 24h
    const refreshedUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const updatedConv: Conversation = {
      ...convExpired,
      conversationWindowUntil: refreshedUntil,
      serviceWindowExpiresAt: refreshedUntil,
    };

    (api.inbox.getEligibleTemplates as any).mockResolvedValueOnce({
      success: true,
      isWindowOpen: true,
      windowUntil: refreshedUntil,
      canSendFreeForm: true,
      optedOut: false,
      templates: mockApprovedTemplates,
    });

    rerender(
      <MessageComposer
        conversation={updatedConv}
        onSendMessage={mockOnSend}
      />
    );

    // Dynamic transition: window becomes active, shows open banner and text composer
    await waitFor(() => {
      expect(screen.getByTestId('service-window-banner')).toHaveClass('open');
      expect(screen.getByText(/24h Service Window Active/i)).toBeInTheDocument();
      expect(screen.getByTestId('composer-textarea')).not.toBeDisabled();
      expect(screen.getByTestId('composer-send-btn')).toBeInTheDocument();
    });
  });

  it('14. Pressing Escape key closes Send Template modal without dispatching message', async () => {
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('send-template-modal')).toBeInTheDocument();
    });

    // Press Escape
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByTestId('send-template-modal')).not.toBeInTheDocument();
    });
    expect(onSendMessage).not.toHaveBeenCalled();
  });

  it('15. Clicking modal close (X) button closes modal without dispatching message', async () => {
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('send-template-modal')).toBeInTheDocument();
    });

    const closeBtn = screen.getByRole('button', { name: /close modal/i });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('send-template-modal')).not.toBeInTheDocument();
    });
  });

  it('16. Search filter filters template list by name, language, or component text', async () => {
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('template-search-input')).toBeInTheDocument();
    });

    // Both templates initially in list or selectable
    const searchInput = screen.getByTestId('template-search-input');
    fireEvent.change(searchInput, { target: { value: 'order' } });

    // Expect order_status_update item to be visible
    expect(screen.getByTestId('template-item-order_status_update')).toBeInTheDocument();
    expect(screen.queryByTestId('template-item-welcome_greeting')).not.toBeInTheDocument();
  });

  it('17. Category segmented tabs filter templates correctly', async () => {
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('template-tab-marketing')).toBeInTheDocument();
    });

    // Default category is UTILITY -> order_status_update is visible, welcome_greeting is not
    expect(screen.getByTestId('template-item-order_status_update')).toBeInTheDocument();
    expect(screen.queryByTestId('template-item-welcome_greeting')).not.toBeInTheDocument();

    // Click MARKETING tab -> welcome_greeting is visible
    fireEvent.click(screen.getByTestId('template-tab-marketing'));
    expect(screen.getByTestId('template-item-welcome_greeting')).toBeInTheDocument();
    expect(screen.queryByTestId('template-item-order_status_update')).not.toBeInTheDocument();

    // Click ALL tab -> both are visible
    fireEvent.click(screen.getByTestId('template-tab-all'));
    expect(screen.getByTestId('template-item-order_status_update')).toBeInTheDocument();
    expect(screen.getByTestId('template-item-welcome_greeting')).toBeInTheDocument();
  });

  it('18. Parameter quick-fill buttons populate active variable field from contact data', async () => {
    const convExpired = createExpiredConversation();
    // contact has name: "Jane Smith", phone: "15557654321"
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('quick-fill-fullname')).toBeInTheDocument();
    });

    const param1Input = screen.getByTestId('template-param-input-1') as HTMLInputElement;

    // Click Full name quick-fill
    fireEvent.click(screen.getByTestId('quick-fill-fullname'));
    expect(param1Input.value).toBe('Jane Smith');

    // Click First name quick-fill
    fireEvent.click(screen.getByTestId('quick-fill-firstname'));
    expect(param1Input.value).toBe('Jane');

    // Focus param 2 and click Phone quick fill
    const param2Input = screen.getByTestId('template-param-input-2') as HTMLInputElement;
    fireEvent.focus(param2Input);
    fireEvent.click(screen.getByTestId('quick-fill-phone'));
    expect(param2Input.value).toBe('15557654321');
  });

  it('19. Backdrop overlay click closes Send Template modal', async () => {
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

    // Open modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('send-template-modal-backdrop')).toBeInTheDocument();
    });

    // Click on backdrop
    fireEvent.click(screen.getByTestId('send-template-modal-backdrop'));

    await waitFor(() => {
      expect(screen.queryByTestId('send-template-modal')).not.toBeInTheDocument();
    });
  });

  it('20. Persistent Template Defaults: Selecting welcome_message auto-hydrates variable {{1}} = Customer and GridFS header image', async () => {
    const welcomeTemplate: Template = {
      _id: 'tpl_welcome_message',
      tenantId: 'tenant_1',
      name: 'welcome_message',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Welcome {{1}} to Oxiro!' },
      ],
      defaults: {
        variables: { '1': 'Customer' },
        headerMedia: {
          type: 'IMAGE',
          mediaAssetId: 'asset_welcome_1',
          originalFilename: 'welcome_hero.jpg',
          url: '/api/templates/media/asset_welcome_1',
          sizeBytes: 2048,
        },
      },
      createdAt: '2026-10-20T00:00:00Z',
      updatedAt: '2026-10-20T00:00:00Z',
    };

    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      templates: [welcomeTemplate],
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
    });

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={vi.fn()}
      />
    );

    // Open template modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    // Check variable input is automatically populated with 'Customer'
    await waitFor(() => {
      const input = screen.getByTestId('template-param-input-1') as HTMLInputElement;
      expect(input.value).toBe('Customer');
    });

    // Check that saved media indicator and preview are rendered without manual upload
    await waitFor(() => {
      expect(screen.getByTestId('saved-media-indicator')).toBeInTheDocument();
      expect(screen.getByText(/Using saved template image/i)).toBeInTheDocument();
      expect(screen.getByTestId('uploaded-media-preview-image')).toHaveAttribute(
        'src',
        '/api/templates/media/asset_welcome_1'
      );
    });
  });

  it('21. Persistent Template Defaults: Dispatches with saved variable and media without manual upload or parameter input', async () => {
    const welcomeTemplate: Template = {
      _id: 'tpl_welcome_message',
      tenantId: 'tenant_1',
      name: 'welcome_message',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Welcome {{1}} to Oxiro!' },
      ],
      defaults: {
        variables: { '1': 'Customer' },
        headerMedia: {
          type: 'IMAGE',
          mediaAssetId: 'asset_welcome_1',
          originalFilename: 'welcome_hero.jpg',
          url: '/api/templates/media/asset_welcome_1',
          sizeBytes: 2048,
        },
      },
      createdAt: '2026-10-20T00:00:00Z',
      updatedAt: '2026-10-20T00:00:00Z',
    };

    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      templates: [welcomeTemplate],
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
    });

    const mockOnSend = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={mockOnSend}
      />
    );

    // Open template modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    // Wait for auto-hydration
    await waitFor(() => {
      const input = screen.getByTestId('template-param-input-1') as HTMLInputElement;
      expect(input.value).toBe('Customer');
      expect(screen.getByTestId('saved-media-indicator')).toBeInTheDocument();
    });

    // Send immediately without editing anything!
    fireEvent.click(screen.getByTestId('send-template-btn'));

    await waitFor(() => {
      expect(mockOnSend).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TEMPLATE',
          templateId: 'tpl_welcome_message',
          templateName: 'welcome_message',
          language: 'en_US',
          parameters: ['Customer'],
          headerImage: expect.objectContaining({
            mediaId: 'asset_welcome_1',
          }),
        })
      );
    });
  });

  it('22. Per-Message Overrides: Variable and image overrides are dispatched for single message without mutating template defaults', async () => {
    const welcomeTemplate: Template = {
      _id: 'tpl_welcome_message',
      tenantId: 'tenant_1',
      name: 'welcome_message',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 1,
      components: [
        { type: 'HEADER', format: 'IMAGE' },
        { type: 'BODY', text: 'Welcome {{1}} to Oxiro!' },
      ],
      defaults: {
        variables: { '1': 'Customer' },
        headerMedia: {
          type: 'IMAGE',
          mediaAssetId: 'asset_welcome_1',
          originalFilename: 'welcome_hero.jpg',
          url: '/api/templates/media/asset_welcome_1',
          sizeBytes: 2048,
        },
      },
      createdAt: '2026-10-20T00:00:00Z',
      updatedAt: '2026-10-20T00:00:00Z',
    };

    const convExpired = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValue({
      success: true,
      templates: [welcomeTemplate],
      isWindowOpen: false,
      windowUntil: null,
      canSendFreeForm: false,
      optedOut: false,
    });

    const mockOnSend = vi.fn().mockResolvedValue(undefined);

    render(
      <MessageComposer
        conversation={convExpired}
        onSendMessage={mockOnSend}
      />
    );

    // Open template modal
    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    // Wait for auto-hydration
    await waitFor(() => {
      const input = screen.getByTestId('template-param-input-1') as HTMLInputElement;
      expect(input.value).toBe('Customer');
    });

    // Override variable to 'Alex'
    const paramInput = screen.getByTestId('template-param-input-1');
    fireEvent.change(paramInput, { target: { value: 'Alex' } });
    expect((paramInput as HTMLInputElement).value).toBe('Alex');

    // Override image URL input
    const headerInput = screen.getByTestId('composer-header-image-input');
    fireEvent.change(headerInput, { target: { value: 'https://cdn.example.com/special_override.jpg' } });

    // Send template with overrides
    fireEvent.click(screen.getByTestId('send-template-btn'));

    await waitFor(() => {
      expect(mockOnSend).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TEMPLATE',
          templateId: 'tpl_welcome_message',
          templateName: 'welcome_message',
          parameters: ['Alex'],
          headerImage: expect.objectContaining({
            mediaUrl: 'https://cdn.example.com/special_override.jpg',
          }),
        })
      );
    });

    // Confirm template defaults object was NOT mutated
    expect(welcomeTemplate.defaults?.variables?.['1']).toBe('Customer');
    expect(welcomeTemplate.defaults?.headerMedia?.mediaAssetId).toBe('asset_welcome_1');
  });

  it('23. MessageBubble renders full horizontal carousel slider with images, card text, buttons, and error fallback', () => {
    const carouselMessage: Message = {
      _id: 'msg_carousel_full_1',
      tenantId: 'tenant_1',
      conversationId: 'conv_1',
      direction: 'OUTBOUND',
      type: 'TEMPLATE',
      body: 'Explore our flower bouquet collection:',
      status: 'DELIVERED',
      content: {
        template: {
          name: 'flower_bouquet_copy_6773',
          language: 'en_US',
          carouselCards: [
            {
              cardIndex: 0,
              headerImage: { link: 'https://images.unsplash.com/photo-rose.jpg' },
              bodyText: 'Classic Rose Bouquet',
              buttons: [{ type: 'URL', text: 'Buy Roses', url: 'https://example.com/roses' }],
            },
            {
              cardIndex: 1,
              headerImage: { mediaUrl: '/api/templates/media/6ae8c6b719595acb7b4221e7' },
              bodyText: 'Bright Sunflower Bouquet',
              buttons: [{ type: 'QUICK_REPLY', text: 'Select Sunflowers' }],
            },
            {
              cardIndex: 2,
              headerImage: { link: 'https://images.unsplash.com/photo-lily.jpg' },
              bodyText: 'Delicate Lily Bouquet',
              buttons: [{ type: 'PHONE_NUMBER', text: 'Call Florist', phone_number: '+15551234567' }],
            },
          ],
        },
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    render(<MessageBubble message={carouselMessage} />);

    // Top badges and body
    expect(screen.getByText(/Carousel \(3 Cards\)/i)).toBeInTheDocument();
    expect(screen.getByText('Explore our flower bouquet collection:')).toBeInTheDocument();

    // Slider container
    const slider = screen.getByTestId('message-carousel-slider');
    expect(slider).toBeInTheDocument();

    // Cards rendered in index order
    const card0 = screen.getByTestId('message-carousel-card-0');
    const card1 = screen.getByTestId('message-carousel-card-1');
    const card2 = screen.getByTestId('message-carousel-card-2');
    expect(card0).toBeInTheDocument();
    expect(card1).toBeInTheDocument();
    expect(card2).toBeInTheDocument();

    // Images
    const img0 = card0.querySelector('img');
    const img1 = card1.querySelector('img');
    const img2 = card2.querySelector('img');
    expect(img0?.getAttribute('src')).toBe('https://images.unsplash.com/photo-rose.jpg');
    expect(img1?.getAttribute('src')).toBe('/api/templates/media/6ae8c6b719595acb7b4221e7');
    expect(img2?.getAttribute('src')).toBe('https://images.unsplash.com/photo-lily.jpg');

    // Body texts
    expect(screen.getByText('Classic Rose Bouquet')).toBeInTheDocument();
    expect(screen.getByText('Bright Sunflower Bouquet')).toBeInTheDocument();
    expect(screen.getByText('Delicate Lily Bouquet')).toBeInTheDocument();

    // Buttons
    expect(screen.getByText('Buy Roses')).toBeInTheDocument();
    expect(screen.getByText('Select Sunflowers')).toBeInTheDocument();
    expect(screen.getByText('Call Florist')).toBeInTheDocument();

    // Test image error handling fallback
    fireEvent.error(img0!);
    expect(img0?.style.display).toBe('none');
    expect(card0.querySelector('.message-carousel-card-media')?.classList.contains('media-fallback')).toBe(true);
  });

  it('24. SendTemplateModal renders carousel cards in WhatsApp Live Preview', async () => {
    const carouselTemplate: Template = {
      _id: 'tpl_flower_preview',
      tenantId: 'tenant_1',
      name: 'flower_bouquet_copy_6773',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [
        { type: 'BODY', text: 'Fresh seasonal flowers' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaUrl: 'https://images.unsplash.com/roses.jpg',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Red Roses' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Buy Now', url: 'https://example.com' }] },
              ],
            },
            {
              mediaUrl: 'https://images.unsplash.com/sunflowers.jpg',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Sunflowers' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Buy Now', url: 'https://example.com' }] },
              ],
            },
          ],
        },
      ],
      variableCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const conv = createExpiredConversation();
    (api.inbox.getEligibleTemplates as any).mockResolvedValueOnce({
      success: true,
      templates: [carouselTemplate],
    });

    render(
      <MessageComposer
        conversation={conv}
        onSendMessage={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('toggle-template-mode-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('toggle-template-mode-btn'));

    // Live preview carousel slider rendered
    await waitFor(() => {
      expect(screen.getByTestId('modal-carousel-preview-slider')).toBeInTheDocument();
      expect(screen.getByTestId('modal-carousel-card-0')).toBeInTheDocument();
      expect(screen.getByTestId('modal-carousel-card-1')).toBeInTheDocument();
    });

    expect(screen.getByText('Red Roses')).toBeInTheDocument();
    expect(screen.getByText('Sunflowers')).toBeInTheDocument();
  });
});
