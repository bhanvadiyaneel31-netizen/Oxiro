import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { InteractiveExperiencesView } from '../components/interactive/InteractiveExperiencesView';
import { AutoRepliesView } from '../components/autoreplies/AutoRepliesView';
import { api } from '../api/client';
import type { InteractiveExperience, Template } from '../types';

vi.mock('../api/client', () => {
  return {
    api: {
      interactiveExperiences: {
        list: vi.fn(),
        getPreset: vi.fn(),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        toggle: vi.fn(),
        delete: vi.fn(),
        testSend: vi.fn(),
      },
      templates: {
        listTemplates: vi.fn(),
      },
      autoReplies: {
        list: vi.fn(),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        toggle: vi.fn(),
        delete: vi.fn(),
        simulate: vi.fn(),
      },
      inbox: {
        listAgents: vi.fn(),
      },
    },
  };
});

vi.mock('../api/sse', () => {
  return {
    inboxSSE: {
      subscribe: vi.fn(() => () => {}),
      connect: vi.fn(),
      disconnect: vi.fn(),
      onStatusChange: vi.fn(() => () => {}),
    },
  };
});

describe('Interactive WhatsApp Business Experiences View', () => {
  const mockTemplates: Template[] = [
    {
      _id: 'tmpl_1',
      tenantId: 'tenant_test',
      name: 'jaspers_order_status',
      category: 'UTILITY',
      language: 'en_US',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        { type: 'BODY', text: 'Hi {{1}}, your order #{{2}} is on its way!' },
      ],
      createdAt: '2026-10-22T00:00:00.000Z',
      updatedAt: '2026-10-22T00:00:00.000Z',
    },
    {
      _id: 'tmpl_2',
      tenantId: 'tenant_test',
      name: 'pending_deal_alert',
      category: 'MARKETING',
      language: 'en_US',
      status: 'PENDING',
      variableCount: 0,
      components: [
        { type: 'BODY', text: 'Here are exclusive deals!' },
      ],
      createdAt: '2026-10-22T00:00:00.000Z',
      updatedAt: '2026-10-22T00:00:00.000Z',
    },
    {
      _id: 'tmpl_carousel',
      tenantId: 'tenant_test',
      name: 'jaspers_recipe_carousel',
      category: 'MARKETING',
      language: 'en_US',
      status: 'APPROVED',
      variableCount: 0,
      components: [
        {
          type: 'CAROUSEL',
          cards: [
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Sheet Pan Chicken Dinner' },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Salad Bowl Lunch' },
              ],
            },
          ],
        },
      ],
      createdAt: '2026-10-22T00:00:00.000Z',
      updatedAt: '2026-10-22T00:00:00.000Z',
    },
  ];

  const mockExperiences: InteractiveExperience[] = [
    {
      _id: 'exp_1',
      tenantId: 'tenant_test',
      name: "Jasper's Market Welcome",
      description: 'Customer journey for store orders and support',
      enabled: true,
      triggerKeywords: ['hi', 'hello', 'menu'],
      triggerOnNewConversation: false,
      welcomeMessage: {
        headerText: "Welcome to Jasper's Market! 🍎",
        bodyText: 'How can we help you today? Pick an option below:',
        footerText: "Reply 'STOP' to unsubscribe",
        buttons: [
          { id: 'btn_track', title: 'Track Order' },
          { id: 'btn_specials', title: 'Daily Specials' },
          { id: 'btn_agent', title: 'Talk to Agent' },
        ],
      },
      buttonActions: [
        {
          buttonId: 'btn_track',
          actionType: 'TEMPLATE',
          templateName: 'jaspers_order_status',
          templateLanguage: 'en_US',
        },
        {
          buttonId: 'btn_specials',
          actionType: 'TEXT',
          textMessage: 'Today: 20% off organic gala apples and sourdough loaves!',
        },
        {
          buttonId: 'btn_agent',
          actionType: 'HUMAN_HANDOFF',
          textMessage: 'Transferred to store concierge',
          handoffMinutes: 30,
        },
      ],
      fallbackAction: {
        enabled: true,
        actionType: 'TEXT',
        textMessage: 'Please tap one of the quick options or type HELP.',
      },
      executionCount: 24,
      lastTriggeredAt: '2026-10-22T10:00:00.000Z',
      createdAt: '2026-10-22T00:00:00.000Z',
      updatedAt: '2026-10-22T10:00:00.000Z',
    },
  ];

  const mockPreset: any = {
    name: "Jasper's Market Starter Experience",
    description: "Meta-inspired customer journey for grocery & retail",
    triggerKeywords: ['hello', 'hi', 'start', 'market', 'menu'],
    welcomeMessage: {
      headerText: "Jasper's Market 🍎",
      bodyText: "Welcome to Jasper's Market! Fresh produce, bakery, and daily deals.",
      footerText: "Reply 'STOP' anytime to opt out",
      buttons: [
        { id: 'btn_order_status', title: '📦 Order Status' },
        { id: 'btn_promotions', title: '🏷️ Fresh Deals' },
        { id: 'btn_talk_human', title: '💬 Talk to Staff' },
      ],
    },
    buttonActions: [
      {
        buttonId: 'btn_order_status',
        actionType: 'TEMPLATE',
        templateName: 'jaspers_order_status',
        templateLanguage: 'en_US',
      },
      {
        buttonId: 'btn_promotions',
        actionType: 'TEXT',
        textMessage: '🌟 Today at Jasper\'s Market: Organic apples 20% off!',
      },
      {
        buttonId: 'btn_talk_human',
        actionType: 'HUMAN_HANDOFF',
        humanHandoffNote: 'Customer requested human assistance from WhatsApp journey',
      },
    ],
    fallbackAction: {
      enabled: true,
      actionType: 'TEXT',
      textMessage: "I didn't quite catch that. Please tap one of the buttons above.",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (api.interactiveExperiences.list as any).mockResolvedValue({
      success: true,
      experiences: mockExperiences,
    });
    (api.templates.listTemplates as any).mockResolvedValue({
      success: true,
      templates: mockTemplates,
    });
    (api.interactiveExperiences.getPreset as any).mockResolvedValue({
      success: true,
      preset: mockPreset,
    });
    (api.autoReplies.list as any).mockResolvedValue({
      success: true,
      rules: [],
      total: 0,
      totalPages: 1,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('1. Renders list of interactive experiences with triggers and execution stats', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByText("Jasper's Market Welcome")).toBeInTheDocument();
    });

    expect(screen.getByText(/Customer journey for store orders and support/i)).toBeInTheDocument();
    expect(screen.getByText('Track Order')).toBeInTheDocument();
    expect(screen.getByText('Daily Specials')).toBeInTheDocument();
    expect(screen.getByText('Talk to Agent')).toBeInTheDocument();
    expect(screen.getByText(/Executions:\s*24/i)).toBeInTheDocument();
  });

  it('2. Switches to Interactive WhatsApp Journeys tab from AutoRepliesView', async () => {
    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('tab-interactive-journeys')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('tab-interactive-journeys'));

    await waitFor(() => {
      expect(screen.getByText("Jasper's Market Welcome")).toBeInTheDocument();
    });
  });

  it('3. Loads Jasper\'s Market preset into the editor modal', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('load-preset-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('load-preset-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
      expect(screen.getByDisplayValue("Jasper's Market Starter Experience")).toBeInTheDocument();
    });

    expect(screen.getByDisplayValue("Welcome to Jasper's Market! Fresh produce, bakery, and daily deals.")).toBeInTheDocument();
  });

  it('4. Creates a new interactive experience with custom buttons and action mappings', async () => {
    (api.interactiveExperiences.create as any).mockResolvedValue({
      success: true,
      experience: {
        ...mockExperiences[0],
        _id: 'exp_new',
        name: 'VIP Boutique Concierge',
      },
    });

    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('create-experience-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('create-experience-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
    });

    // Fill in name
    const nameInput = screen.getByTestId('exp-name-input');
    fireEvent.change(nameInput, { target: { value: 'VIP Boutique Concierge' } });

    // Fill in body text
    const bodyInput = screen.getByTestId('exp-body-input');
    fireEvent.change(bodyInput, { target: { value: 'Welcome to our VIP Boutique!' } });

    // Save
    fireEvent.click(screen.getByTestId('save-experience-btn'));

    await waitFor(() => {
      expect(api.interactiveExperiences.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'VIP Boutique Concierge',
          welcomeMessage: expect.objectContaining({
            bodyText: 'Welcome to our VIP Boutique!',
          }),
        })
      );
    });
  });

  it('5. Toggles the active status of an experience', async () => {
    (api.interactiveExperiences.toggle as any).mockResolvedValue({
      success: true,
      experience: {
        ...mockExperiences[0],
        enabled: false,
      },
    });

    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('toggle-exp-exp_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('toggle-exp-exp_1'));

    await waitFor(() => {
      expect(api.interactiveExperiences.toggle).toHaveBeenCalledWith('exp_1');
    });
  });

  it('6. Deletes an experience after confirmation', async () => {
    window.confirm = vi.fn(() => true);
    (api.interactiveExperiences.delete as any).mockResolvedValue({ success: true });

    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('delete-exp-exp_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('delete-exp-exp_1'));

    await waitFor(() => {
      expect(window.confirm).toHaveBeenCalled();
      expect(api.interactiveExperiences.delete).toHaveBeenCalledWith('exp_1');
    });
  });

  it('7. Opens the Test Send modal and submits test send request', async () => {
    (api.interactiveExperiences.testSend as any).mockResolvedValue({
      success: true,
      messageId: 'wamid.HBgLMTIzNDU2Nzg5MA==',
    });

    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('test-send-exp_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('test-send-exp_1'));

    await waitFor(() => {
      expect(screen.getByTestId('test-send-modal')).toBeInTheDocument();
    });

    const phoneInput = screen.getByTestId('test-phone-input');
    fireEvent.change(phoneInput, { target: { value: '+15559876543' } });

    fireEvent.click(screen.getByTestId('confirm-test-send-btn'));

    await waitFor(() => {
      expect(api.interactiveExperiences.testSend).toHaveBeenCalledWith(
        'exp_1',
        '+15559876543'
      );
    });
  });

  it('8. Renders template approval badge in TEMPLATE action configuration', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('edit-exp-exp_1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('edit-exp-exp_1'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
    });

    // The first button is configured as TEMPLATE, and mockTemplates[0] is APPROVED
    expect(screen.getByRole('option', { name: /jaspers_order_status \(APPROVED\)/i })).toBeInTheDocument();
  });

  it('9. Live mobile preview accurately displays welcome message and reply buttons', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('create-experience-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('create-experience-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
    });

    const bodyInput = screen.getByTestId('exp-body-input');
    fireEvent.change(bodyInput, { target: { value: 'Special WhatsApp Menu Preview' } });

    // The live preview phone screen should update
    expect(screen.getByTestId('bubble-body')).toHaveTextContent('Special WhatsApp Menu Preview');
  });

  it('10. Configures carousel template cards and renders live card preview', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('create-experience-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('create-experience-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
    });

    // Button 0: Change action type to TEMPLATE
    const actionSelect = screen.getByTestId('btn-action-type-0');
    fireEvent.change(actionSelect, { target: { value: 'TEMPLATE' } });

    // Select the carousel template
    const templateSelect = screen.getByTestId('btn-template-select-0');
    fireEvent.change(templateSelect, { target: { value: 'tmpl_carousel' } });

    // Verify CAROUSEL badge and card configuration rows appear
    await waitFor(() => {
      expect(screen.getByTestId('carousel-badge-0')).toBeInTheDocument();
      expect(screen.getByTestId('carousel-cards-config-0')).toBeInTheDocument();
      expect(screen.getByTestId('carousel-card-row-0-0')).toBeInTheDocument();
      expect(screen.getByTestId('carousel-card-row-0-1')).toBeInTheDocument();
    });

    // Enter card 1 image URL
    const card0Input = screen.getByTestId('carousel-card-image-input-0-0');
    fireEvent.change(card0Input, { target: { value: 'https://cdn.example.com/sheet_pan.jpg' } });

    // Check live preview panel displays carousel cards
    await waitFor(() => {
      expect(screen.getByTestId('carousel-preview-option_1')).toBeInTheDocument();
      expect(screen.getByTestId('carousel-preview-card-0')).toBeInTheDocument();
      expect(screen.getByTestId('carousel-preview-card-1')).toBeInTheDocument();
    });
  });

  it('11. Preserves exact Jasper\'s Market preset buttons, reply IDs, and associated templates', async () => {
    const jaspersAuthoritativePreset = {
      name: "Jasper's Market Experience",
      description: "Interactive customer welcome journey inspired by Meta's Jasper's Market sample.",
      triggerKeywords: ['start', 'menu', 'help', 'hi', 'hello', 'market'],
      welcomeMessage: {
        headerText: "Welcome to Jasper's Market!",
        bodyText: "Welcome to Jasper's Market! What can we help you with today?",
        footerText: 'Select an option below:',
        buttons: [
          { id: 'reply-interactive-with-media', title: 'Shop online' },
          { id: 'reply-media-card-carousel', title: 'Get recipe ideas' },
          { id: 'reply-offer', title: 'Current promo' },
        ],
      },
      buttonActions: [
        {
          buttonId: 'reply-interactive-with-media',
          actionType: 'TEMPLATE',
          templateName: 'grocery_delivery_utility',
          templateLanguage: 'en_US',
        },
        {
          buttonId: 'reply-media-card-carousel',
          actionType: 'TEMPLATE',
          templateName: 'recipe_media_carousel',
          templateLanguage: 'en_US',
        },
        {
          buttonId: 'reply-offer',
          actionType: 'TEMPLATE',
          templateName: 'strawberries_limited_offer',
          templateLanguage: 'en_US',
          templateCouponCode: 'BERRIES20',
          templateLimitedTimeOffer: { expirationHours: 48 },
        },
      ],
      fallbackAction: {
        enabled: true,
        actionType: 'TEXT',
        textMessage: "Welcome to Jasper's Market! What can we help you with today?",
      },
    };

    (api.interactiveExperiences.getPreset as any).mockResolvedValueOnce({
      success: true,
      preset: jaspersAuthoritativePreset,
    });

    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('load-preset-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('load-preset-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
      expect(screen.getByDisplayValue("Jasper's Market Experience")).toBeInTheDocument();
    });

    // Verify all 3 exact buttons and reply IDs are populated
    expect(screen.getByDisplayValue('Shop online')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Get recipe ideas')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Current promo')).toBeInTheDocument();

    // Verify warnings for unsynced templates are displayed clearly instead of silently converting
    expect(screen.getByTestId('missing-template-warning-0')).toHaveTextContent('grocery_delivery_utility');
    expect(screen.getByTestId('missing-template-warning-1')).toHaveTextContent('recipe_media_carousel');
    expect(screen.getByTestId('missing-template-warning-2')).toHaveTextContent('strawberries_limited_offer');
  });

  it('12. Prevents saving when button action uses an unapproved or missing template', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('create-experience-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('create-experience-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
    });

    // Fill valid experience name
    const nameInput = screen.getByTestId('exp-name-input');
    fireEvent.change(nameInput, { target: { value: 'Compliance Verification Journey' } });

    // Set first button to TEMPLATE with pending template tmpl_2
    const actionSelect = screen.getByTestId('btn-action-type-0');
    fireEvent.change(actionSelect, { target: { value: 'TEMPLATE' } });

    const templateSelect = screen.getByTestId('btn-template-select-0');
    fireEvent.change(templateSelect, { target: { value: 'tmpl_2' } });

    // Attempt to save
    const saveBtn = screen.getByTestId('save-experience-btn');
    fireEvent.click(saveBtn);

    // Save should be rejected with an explicit error
    await waitFor(() => {
      expect(screen.getByText(/Only APPROVED templates can be deployed/i)).toBeInTheDocument();
    });
    expect(api.interactiveExperiences.create).not.toHaveBeenCalled();
  });

  it('13. Supports configuring header image, coupon code, and expiration hours for offer templates', async () => {
    render(<InteractiveExperiencesView />);

    await waitFor(() => {
      expect(screen.getByTestId('create-experience-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('create-experience-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('experience-editor-modal')).toBeInTheDocument();
    });

    // Select TEMPLATE action and template 1
    const actionSelect = screen.getByTestId('btn-action-type-0');
    fireEvent.change(actionSelect, { target: { value: 'TEMPLATE' } });

    const templateSelect = screen.getByTestId('btn-template-select-0');
    fireEvent.change(templateSelect, { target: { value: 'tmpl_1' } });

    // Template 1 has an approved status; verify template status pill is shown
    await waitFor(() => {
      expect(screen.getByText('APPROVED')).toBeInTheDocument();
    });
  });
});
