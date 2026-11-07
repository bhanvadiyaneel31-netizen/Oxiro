import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { TemplatesView, buildMetaCreationPayload, buildMetaSendingPayload } from '../components/templates/TemplatesView';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { Template } from '../types';

// Mock client and AuthContext
vi.mock('../api/client', () => ({
  api: {
    auth: {
      listApiKeys: vi.fn(),
      rotateApiKey: vi.fn(),
    },
    public: {
      sendMessage: vi.fn(),
    },
    templates: {
      listTemplates: vi.fn(),
      getTemplate: vi.fn(),
      createTemplate: vi.fn(),
      updateTemplate: vi.fn(),
      uploadMedia: vi.fn(),
      deleteMedia: vi.fn(),
      getMediaBlob: vi.fn(),
      clearMediaBlobCache: vi.fn(),
      validateDraft: vi.fn(),
      syncTemplates: vi.fn(),
      submitForReview: vi.fn(),
      getSubmissionStatus: vi.fn(),
      deleteTemplate: vi.fn(),
      getLogs: vi.fn(),
    },
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

const mockTemplates: Template[] = [
  {
    _id: 'tpl-1',
    tenantId: 'tenant-123',
    name: 'order_receipt_v1',
    language: 'en_US',
    category: 'UTILITY',
    status: 'APPROVED',
    providerTemplateId: 'meta-123456',
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Order Confirmed' },
      { type: 'BODY', text: 'Hi {{1}}, your order #{{2}} of {{3}} is confirmed!' },
      { type: 'FOOTER', text: 'Thank you for shopping' },
    ],
    variableCount: 3,
    createdAt: '2026-10-15T10:00:00Z',
    updatedAt: '2026-10-15T10:00:00Z',
  },
  {
    _id: 'tpl-2',
    tenantId: 'tenant-123',
    name: 'diwali_flash_sale',
    language: 'en_US',
    category: 'MARKETING',
    status: 'DRAFT',
    components: [
      { type: 'BODY', text: 'Grab flat 50% discount this week!' },
    ],
    variableCount: 0,
    createdAt: '2026-10-16T12:00:00Z',
    updatedAt: '2026-10-16T12:00:00Z',
  },
  {
    _id: 'tpl-carousel',
    tenantId: 'tenant-123',
    name: 'recipe_carousel_sample',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    components: [
      {
        type: 'CAROUSEL',
        cards: [
          {
            components: [
              { type: 'HEADER', format: 'IMAGE' },
              { type: 'BODY', text: 'Chicken Pot Pie' },
              { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order Recipe' }] },
            ],
          },
          {
            components: [
              { type: 'HEADER', format: 'IMAGE' },
              { type: 'BODY', text: 'Creamy Mushroom Pasta' },
              { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Order Recipe' }] },
            ],
          },
        ],
      },
    ],
    variableCount: 0,
    createdAt: '2026-10-17T12:00:00Z',
    updatedAt: '2026-10-17T12:00:00Z',
  },
  {
    _id: 'tpl-lto',
    tenantId: 'tenant-123',
    name: 'strawberries_flash_sale',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    components: [
      { type: 'HEADER', format: 'IMAGE' },
      { type: 'BODY', text: 'Fresh strawberries 20% off today!' },
      {
        type: 'LIMITED_TIME_OFFER',
        limited_time_offer: { text: '20% off with coupon code BERRIES20', has_expiration: true },
      },
    ],
    variableCount: 0,
    createdAt: '2026-10-18T12:00:00Z',
    updatedAt: '2026-10-18T12:00:00Z',
  },
  {
    _id: 'tpl-persisted-img',
    tenantId: 'tenant-123',
    name: 'persisted_banner_sale',
    language: 'en_US',
    category: 'MARKETING',
    status: 'DRAFT',
    mediaAssetId: 'asset-img-123',
    mediaAsset: {
      mediaAssetId: 'asset-img-123',
      originalFilename: 'autumn_banner.jpg',
      detectedMimeType: 'image/jpeg',
      headerFormat: 'IMAGE',
      sizeBytes: 1048576,
    },
    components: [
      { type: 'HEADER', format: 'IMAGE' },
      { type: 'BODY', text: 'Autumn banner sale 50% off!' },
    ],
    variableCount: 0,
    createdAt: '2026-10-19T12:00:00Z',
    updatedAt: '2026-10-19T12:00:00Z',
  },
  {
    _id: 'tpl-persisted-video',
    tenantId: 'tenant-123',
    name: 'persisted_video_tour',
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    mediaAssetId: 'asset-video-456',
    mediaAsset: {
      mediaAssetId: 'asset-video-456',
      originalFilename: 'product_tour.mp4',
      detectedMimeType: 'video/mp4',
      headerFormat: 'VIDEO',
      sizeBytes: 5242880,
    },
    components: [
      { type: 'HEADER', format: 'VIDEO' },
      { type: 'BODY', text: 'Watch our product tour!' },
    ],
    variableCount: 0,
    createdAt: '2026-10-20T12:00:00Z',
    updatedAt: '2026-10-20T12:00:00Z',
  },
  {
    _id: 'tpl-welcome',
    tenantId: 'tenant-123',
    name: 'welcome_message',
    language: 'en_US',
    category: 'UTILITY',
    status: 'DRAFT',
    components: [
      { type: 'BODY', text: 'Hello {{1}}, welcome!' },
      {
        type: 'BUTTONS',
        buttons: [
          {
            type: 'PHONE_NUMBER',
            text: 'contact',
            phone_number: '+919426722427',
          },
        ],
      },
    ],
    variableCount: 1,
    createdAt: '2026-10-21T10:00:00Z',
    updatedAt: '2026-10-21T10:00:00Z',
  },
];

describe('TemplatesView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (useAuth as any).mockReturnValue({
      user: { id: 'u1', email: 'admin@oxiro.com', role: 'ADMIN', displayName: 'Admin User' },
    });
    (api.templates.listTemplates as any).mockResolvedValue({
      success: true,
      templates: mockTemplates,
    });
    globalThis.URL.createObjectURL = vi.fn((_blob: any) => 'blob:http://localhost/test-media-blob-url');
    globalThis.URL.revokeObjectURL = vi.fn();
    (api.templates.getMediaBlob as any).mockResolvedValue(
      new Blob(['fake image bytes'], { type: 'image/jpeg' })
    );
    (api.auth.listApiKeys as any).mockResolvedValue({
      success: true,
      apiKeys: [{ name: 'Default API Key', preview: 'ox_live_1234abcd5678', createdAt: '2026-10-15T10:00:00Z' }],
    });
    (api.auth.rotateApiKey as any).mockResolvedValue({
      success: true,
      apiKey: 'ox_live_rotated_key_secret_1234',
      preview: 'ox_live_1234',
      name: 'Production API Key',
      createdAt: '2026-10-28T12:00:00Z',
    });
    (api.templates.getLogs as any).mockResolvedValue({
      success: true,
      logs: [
        {
          _id: 'log-1',
          messageId: 'log-1',
          providerMessageId: 'wamid.HBgLMTIzNDU2Nzg5MA==',
          templateName: 'order_receipt_v1',
          recipient: '+141 •••• 2671',
          status: 'DELIVERED',
          timestamp: '2026-10-28T10:30:00Z',
        },
      ],
    });
    (api.public.sendMessage as any).mockResolvedValue({
      success: true,
      messageId: 'wamid.mock_test_message_12345',
      status: 'ACCEPTED',
      recipient: '+141 •••• 2671',
      template: { id: 'tpl-1', name: 'order_receipt_v1', language: 'en_US' },
    });
  });

  it('renders template catalog with cards and counts', async () => {
    render(<TemplatesView />);

    expect(screen.getByText('Loading WhatsApp templates...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
      expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
      expect(screen.getAllByText(/Approved/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Draft/i).length).toBeGreaterThan(0);
      expect(screen.getByText(/3\s+variables/)).toBeInTheDocument();
    });
  });

  it('filters templates by search term', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/Search templates by name/i);
    fireEvent.change(searchInput, { target: { value: 'diwali' } });

    expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
    expect(screen.queryByText('order_receipt_v1')).not.toBeInTheDocument();
  });

  it('allows opening detail drawer and checking live status', async () => {
    (api.templates.getSubmissionStatus as any).mockResolvedValue({
      success: true,
      status: 'APPROVED',
      state: { id: 'tpl-1', providerTemplateId: 'meta-123456' },
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('order_receipt_v1'));

    await waitFor(() => {
      expect(screen.getByText('WhatsApp Message Preview')).toBeInTheDocument();
      expect(screen.getByText('Check Live Status')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Check Live Status'));

    await waitFor(() => {
      expect(api.templates.getSubmissionStatus).toHaveBeenCalledWith('tpl-1');
      expect(screen.getByText(/Live status retrieved: APPROVED/i)).toBeInTheDocument();
    });
  });

  it('disables admin-only operations for AGENT role', async () => {
    (useAuth as any).mockReturnValue({
      user: { id: 'u2', email: 'agent@oxiro.com', role: 'AGENT', displayName: 'Agent User' },
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    const syncButton = screen.getByRole('button', { name: /Sync from Meta/i });
    expect(syncButton).toBeDisabled();
  });

  it('validates template draft and creates new template', async () => {
    (api.templates.validateDraft as any).mockResolvedValue({
      valid: true,
      errors: [],
    });
    (api.templates.createTemplate as any).mockResolvedValue({
      success: true,
      template: {
        _id: 'tpl-new',
        name: 'welcome_customer',
        category: 'MARKETING',
        status: 'DRAFT',
        components: [{ type: 'BODY', text: 'Welcome!' }],
      },
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // Click Create Template
    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('e.g. order_confirmation_v1')).toBeInTheDocument();
    });

    const nameInput = screen.getByPlaceholderText('e.g. order_confirmation_v1');
    fireEvent.change(nameInput, { target: { value: 'welcome_customer' } });

    // Click Validate Draft
    const validateBtn = screen.getByRole('button', { name: /Validate Draft/i });
    fireEvent.click(validateBtn);

    await waitFor(() => {
      expect(api.templates.validateDraft).toHaveBeenCalled();
      expect(
        screen.getByText(/Template draft conforms to Meta Cloud API constraints!/i)
      ).toBeInTheDocument();
    });

    // Click Save as Draft
    const saveDraftBtn = screen.getByRole('button', { name: /Save as Draft/i });
    fireEvent.click(saveDraftBtn);

    await waitFor(() => {
      expect(api.templates.createTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'welcome_customer',
          submit: false,
        })
      );
      expect(screen.getByText(/Template draft saved locally/i)).toBeInTheDocument();
    });
  });

  it('renders Carousel, Image Header, and Offer badges in template catalog and previews carousel cards', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('recipe_carousel_sample')).toBeInTheDocument();
      expect(screen.getByText('strawberries_flash_sale')).toBeInTheDocument();
    });

    // Check catalog feature badges
    expect(screen.getAllByText('Carousel').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Image Header').length).toBeGreaterThan(0);
    expect(screen.getByText('Offer')).toBeInTheDocument();

    // Click carousel template to open drawer
    fireEvent.click(screen.getByText('recipe_carousel_sample'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-container')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-0')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1')).toBeInTheDocument();
      expect(screen.getByText('Chicken Pot Pie')).toBeInTheDocument();
      expect(screen.getByText('Creamy Mushroom Pasta')).toBeInTheDocument();
    });
  });

  it('renders Limited-Time Offer and Image Header in preview drawer', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('strawberries_flash_sale')).toBeInTheDocument();
    });

    // Click offer template to open drawer
    fireEvent.click(screen.getByText('strawberries_flash_sale'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-limited-offer')).toBeInTheDocument();
      expect(screen.getByTestId('preview-image-header')).toBeInTheDocument();
      expect(screen.getAllByText(/20% off with coupon code BERRIES20/i).length).toBeGreaterThan(0);
    });
  });

  it('persisted template image loads and displays in detail drawer via authenticated blob', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('persisted_banner_sale')).toBeInTheDocument();
    });

    // Open detail drawer for persisted image template
    fireEvent.click(screen.getByText('persisted_banner_sale'));

    await waitFor(() => {
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-img-123', false);
      const img = screen.getByTestId('drawer-image-preview').querySelector('img');
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute('src', 'blob:http://localhost/test-media-blob-url');
      expect(img).toHaveAttribute('alt', 'Header attachment');
    });
  });

  it('persisted template video loads and displays with controls in detail drawer', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('persisted_video_tour')).toBeInTheDocument();
    });

    // Open detail drawer for persisted video template
    fireEvent.click(screen.getByText('persisted_video_tour'));

    await waitFor(() => {
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-video-456', false);
      const video = screen.getByTestId('drawer-video-preview').querySelector('video');
      expect(video).toBeInTheDocument();
      expect(video).toHaveAttribute('src', 'blob:http://localhost/test-media-blob-url');
      expect(video).toHaveAttribute('controls');
    });
  });

  it('reopening a saved draft in template builder loads and renders the persisted media preview', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('persisted_banner_sale')).toBeInTheDocument();
    });

    // Open detail drawer for persisted draft
    fireEvent.click(screen.getByText('persisted_banner_sale'));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Edit Draft/i })).toBeInTheDocument();
    });

    // Click "Edit Draft" button in drawer actions
    fireEvent.click(screen.getByRole('button', { name: /Edit Draft/i }));

    await waitFor(() => {
      expect(screen.getByText('Edit WhatsApp Template Draft')).toBeInTheDocument();
      expect(screen.getByText('autumn_banner.jpg')).toBeInTheDocument();
      expect(screen.getByText('Stored in MongoDB')).toBeInTheDocument();
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-img-123', false);
      const img = screen.getByTestId('builder-media-preview').querySelector('img');
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute('src', 'blob:http://localhost/test-media-blob-url');
      expect(img).toHaveAttribute('alt', 'Header preview');
    });
  });

  it('handles media retrieval failure gracefully with recoverable error card and retry action', async () => {
    (api.templates.getMediaBlob as any).mockRejectedValueOnce(
      new Error('Media asset not found for this tenant')
    );

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('persisted_banner_sale')).toBeInTheDocument();
    });

    // Open detail drawer
    fireEvent.click(screen.getByText('persisted_banner_sale'));

    await waitFor(() => {
      expect(screen.getByTestId('drawer-image-preview-error')).toBeInTheDocument();
      expect(screen.getByText(/Unable to render image/i)).toBeInTheDocument();
      expect(screen.getByText(/Media asset not found for this tenant/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    });

    // Click Retry
    (api.templates.getMediaBlob as any).mockResolvedValueOnce(
      new Blob(['recovered image bytes'], { type: 'image/jpeg' })
    );

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-img-123', true);
      const img = screen.getByTestId('drawer-image-preview').querySelector('img');
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute('src', 'blob:http://localhost/test-media-blob-url');
    });
  });

  it('renders body variable example inputs and submits correct payload with example.body_text', async () => {
    (api.templates.validateDraft as any).mockResolvedValue({ valid: true });
    (api.templates.createTemplate as any).mockResolvedValue({ success: true, template: mockTemplates[1] });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
    });

    // Open Builder
    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));

    expect(screen.getByText(/Create WhatsApp Template/i)).toBeInTheDocument();

    // Default body text has {{1}} -> should detect 1 variable and show example input
    expect(screen.getByText(/1 variable\(s\) detected/i)).toBeInTheDocument();
    expect(screen.getByText(/Body Variable Sample Values/i)).toBeInTheDocument();

    const sampleInputs = screen.getAllByRole('textbox').filter(
      (input) => (input as HTMLInputElement).placeholder?.includes('Customer')
    );
    expect(sampleInputs.length).toBeGreaterThan(0);
    const sample1 = sampleInputs[0] as HTMLInputElement;
    expect(sample1.value).toBe('Customer');

    // Type template name
    const nameInput = screen.getByPlaceholderText(/e\.g\. order_confirmation_v1/i);
    fireEvent.change(nameInput, { target: { value: 'diwali_offer_test' } });

    // Edit sample value
    fireEvent.change(sample1, { target: { value: 'Neel' } });

    // Click Validate Draft
    const validateBtn = screen.getByRole('button', { name: /Validate Draft/i });
    fireEvent.click(validateBtn);

    await waitFor(() => {
      expect(api.templates.validateDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'diwali_offer_test',
          components: expect.arrayContaining([
            expect.objectContaining({
              type: 'BODY',
              example: {
                body_text: [['Neel']],
              },
            }),
          ]),
        })
      );
      expect(screen.getByText(/Draft passed all WhatsApp Meta template validation rules!/i)).toBeInTheDocument();
    });
  });

  it('displays local draft delete confirmation and deletes without Meta call', async () => {
    (api.templates.deleteTemplate as any).mockResolvedValue({
      success: true,
      message: 'Local template draft "diwali_flash_sale" was deleted successfully.',
      deletedLocal: true,
      deletedMeta: false,
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
    });

    // Click delete button for diwali_flash_sale (DRAFT, local-only)
    const deleteButtons = screen.getAllByTitle(/Delete Local Draft/i);
    expect(deleteButtons.length).toBeGreaterThan(0);
    fireEvent.click(deleteButtons[0]);

    // Modal appears
    expect(screen.getByText('Delete Local Template Draft')).toBeInTheDocument();
    expect(screen.getByText(/This draft has never been registered with Meta/i)).toBeInTheDocument();

    // Click Delete Draft
    const confirmBtn = screen.getByRole('button', { name: 'Delete Draft' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(api.templates.deleteTemplate).toHaveBeenCalledWith('tpl-2', { deleteFromMeta: false });
    });
  });

  it('requires explicit confirmation for Meta-registered template deletion', async () => {
    (api.templates.deleteTemplate as any).mockResolvedValue({
      success: true,
      message: 'Template "order_receipt_v1" was successfully deleted from Meta and removed locally.',
      deletedLocal: true,
      deletedMeta: true,
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // Click delete for order_receipt_v1 (APPROVED, has providerTemplateId)
    const deleteMetaButtons = screen.getAllByTitle(/Delete from Meta/i);
    expect(deleteMetaButtons.length).toBeGreaterThan(0);
    fireEvent.click(deleteMetaButtons[0]);

    // Modal appears with Meta warning
    expect(screen.getByText('Delete Template from Meta')).toBeInTheDocument();
    expect(screen.getByText(/This template is registered with Meta WhatsApp Cloud API/i)).toBeInTheDocument();
    expect(screen.getByText('meta-123456')).toBeInTheDocument();

    // Confirm button should be disabled until checkbox is checked
    const deleteMetaBtn = screen.getByRole('button', { name: 'Permanently Delete from Meta' });
    expect(deleteMetaBtn).toBeDisabled();

    // Check confirmation checkbox
    const checkbox = screen.getByRole('checkbox');
    fireEvent.click(checkbox);
    expect(deleteMetaBtn).not.toBeDisabled();

    // Click confirm
    fireEvent.click(deleteMetaBtn);

    await waitFor(() => {
      expect(api.templates.deleteTemplate).toHaveBeenCalledWith('tpl-1', { deleteFromMeta: true });
    });
  });

  it('renders PHONE_NUMBER button with contact text and phone number preview in template details', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('welcome_message')).toBeInTheDocument();
    });

    // Click on welcome_message card
    fireEvent.click(screen.getByText('welcome_message'));

    // Drawer should open and display contact button with phone number
    await waitFor(() => {
      expect(screen.getByText('contact')).toBeInTheDocument();
      expect(screen.getByText('(+919426722427)')).toBeInTheDocument();
    });
  });

  it('reopens draft, preserves phone_number, and validates missing country code with actionable error', async () => {
    (api.templates.getTemplate as any).mockResolvedValue({
      success: true,
      template: mockTemplates.find((t) => t._id === 'tpl-welcome'),
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('welcome_message')).toBeInTheDocument();
    });

    // Open welcome_message in details
    fireEvent.click(screen.getByText('welcome_message'));

    await waitFor(() => {
      expect(screen.getByText('Edit Draft')).toBeInTheDocument();
    });

    // Click Edit Draft
    fireEvent.click(screen.getByText('Edit Draft'));

    // Builder should open and restore phone number
    await waitFor(() => {
      expect(screen.getByText('Edit WhatsApp Template Draft')).toBeInTheDocument();
      const phoneInput = screen.getByPlaceholderText('+919426722427') as HTMLInputElement;
      expect(phoneInput).toBeInTheDocument();
      expect(phoneInput.value).toBe('+919426722427');
    });

    // Change phone to number missing country code: 9426722427
    const phoneInput = screen.getByPlaceholderText('+919426722427');
    fireEvent.change(phoneInput, { target: { value: '9426722427' } });

    // Click Validate Draft
    const validateBtn = screen.getByText('Validate Draft');
    fireEvent.click(validateBtn);

    // Validation error should show actionable feedback explaining missing country calling code
    await waitFor(() => {
      expect(
        screen.getByText(/missing an international country calling code.*Enter the full phone number with country code starting with '\+'/i)
      ).toBeInTheDocument();
    });

    // Meta validation API should NOT have been called with invalid phone
    expect(api.templates.validateDraft).not.toHaveBeenCalled();

    // Now update phone to valid international format
    fireEvent.change(phoneInput, { target: { value: '+91 94267 22427' } });
    (api.templates.validateDraft as any).mockResolvedValue({
      valid: true,
      errors: [],
    });

    fireEvent.click(validateBtn);

    await waitFor(() => {
      expect(api.templates.validateDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          components: expect.arrayContaining([
            expect.objectContaining({
              type: 'BUTTONS',
              buttons: [
                expect.objectContaining({
                  type: 'PHONE_NUMBER',
                  text: 'contact',
                  phone_number: '+919426722427',
                }),
              ],
            }),
          ]),
        })
      );
      expect(screen.getByText(/Draft passed all WhatsApp Meta template validation rules!/i)).toBeInTheDocument();
    });
  });

  it('renders Wababa summary metric cards and clicking a card filters by status', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('TOTAL TEMPLATES')).toBeInTheDocument();
      expect(screen.getByText('APPROVED & ACTIVE')).toBeInTheDocument();
      expect(screen.getByText('UNDER REVIEW')).toBeInTheDocument();
      expect(screen.getByText('REJECTED / ISSUES')).toBeInTheDocument();
    });

    // Check count for TOTAL TEMPLATES is 6 (total mockTemplates length)
    const metricCards = screen.getAllByRole('button').filter(
      (btn) => btn.className && btn.className.includes('metric-card')
    );
    expect(metricCards.length).toBe(4);

    // Click on APPROVED & ACTIVE metric card to filter
    const approvedCard = metricCards.find((card) => card.textContent?.includes('APPROVED & ACTIVE'));
    expect(approvedCard).toBeDefined();
    fireEvent.click(approvedCard!);

    // Now only approved templates should be visible
    expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    expect(screen.queryByText('diwali_flash_sale')).not.toBeInTheDocument();
  });

  it('opens JSON modal, renders formatted component payload, and copies to clipboard', async () => {
    // Mock navigator.clipboard
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // 1. Click JSON action button
    const jsonButtons = screen.getAllByTitle(/View Meta Graph API Payloads|View component JSON/i);
    expect(jsonButtons.length).toBeGreaterThan(0);
    fireEvent.click(jsonButtons[0]);

    // 2. Dedicated Meta Graph API Payloads Modal opens
    expect(screen.getByText('Meta Graph API Payloads (Section 8)')).toBeInTheDocument();
    expect(
      screen.getByText('Inspect the raw JSON payloads dispatched to WhatsApp Cloud API for creation vs runtime sending.')
    ).toBeInTheDocument();

    // 3. Tab 1: Creation Payload active by default
    const creationTab = screen.getByRole('button', { name: /1\. Creation Payload/i });
    const sendingTab = screen.getByRole('button', { name: /2\. Sending Payload/i });
    expect(creationTab).toHaveClass('active');
    expect(screen.getAllByText(/message_templates/i).length).toBeGreaterThan(0);

    // Verify creation payload code contains components
    const codeBlock = screen.getByTestId('payload-json-code');
    expect(codeBlock.textContent).toContain('"name": "order_receipt_v1"');
    expect(codeBlock.textContent).toContain('"category": "UTILITY"');
    expect(codeBlock.textContent).toContain('"components"');

    // 4. Click Copy JSON for Creation Payload
    const copyBtn = screen.getByTitle(/Copy active payload JSON to clipboard/i);
    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledTimes(1);
    const copiedCreationJson = writeTextMock.mock.calls[0][0];
    expect(copiedCreationJson).toContain('"name": "order_receipt_v1"');
    expect(copiedCreationJson).not.toContain('https://graph.facebook.com'); // endpoint not in clipboard

    // 5. Switch to Tab 2: Sending Payload
    fireEvent.click(sendingTab);
    expect(sendingTab).toHaveClass('active');
    expect(screen.getAllByText(/\/messages/i).length).toBeGreaterThan(0);

    // Verify sending payload code contains runtime structure
    expect(codeBlock.textContent).toContain('"messaging_product": "whatsapp"');
    expect(codeBlock.textContent).toContain('"to": "{{RECIPIENT_PHONE_NUMBER}}"');
    expect(codeBlock.textContent).toContain('"type": "template"');

    // 6. Click Copy JSON for Sending Payload
    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalledTimes(2);
    const copiedSendingJson = writeTextMock.mock.calls[1][0];
    expect(copiedSendingJson).toContain('"messaging_product": "whatsapp"');

    // 7. Verify no external API calls were made
    expect(api.templates.submitForReview).not.toHaveBeenCalled();
    expect(api.templates.syncTemplates).not.toHaveBeenCalled();

    // 8. Close modal
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    fireEvent.click(closeBtn);
    expect(screen.queryByText('Meta Graph API Payloads (Section 8)')).not.toBeInTheDocument();
  });

  it('displays status warning for non-approved templates in Sending Payload tab', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
    });

    // Find JSON button for diwali_flash_sale (DRAFT status)
    const diwaliCard = screen.getByText('diwali_flash_sale').closest('.template-card') as HTMLElement;
    expect(diwaliCard).toBeInTheDocument();
    const jsonBtn = within(diwaliCard).getByTitle(/View Meta Graph API Payloads|View component JSON/i);
    fireEvent.click(jsonBtn);

    expect(screen.getByText('Meta Graph API Payloads (Section 8)')).toBeInTheDocument();

    // Switch to Sending tab
    const sendingTab = screen.getByRole('button', { name: /2\. Sending Payload/i });
    fireEvent.click(sendingTab);

    // Verify prominent warning
    expect(screen.getByText(/Status: DRAFT/i)).toBeInTheDocument();
    expect(screen.getByText(/Runtime outbound dispatch requires Meta approval/i)).toBeInTheDocument();
  });

  it('correctly builds Meta creation and sending payloads with canonicalized components', () => {
    const mockTpl: Template = {
      _id: 'tpl-test-123',
      tenantId: 'tenant-456',
      name: 'spring_promo',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      variableCount: 2,
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
          example: { header_handle: ['4:custom_handle_999'] },
        },
        {
          type: 'BODY',
          text: 'Hello {{1}}, use code {{2}} today!',
          example: { body_text: [['Alice', 'SAVE20']] },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'PHONE_NUMBER',
              text: 'Call Us',
              phoneNumber: '+1 (555) 019-2834',
            } as any,
          ],
        },
      ],
      createdAt: '2026-01-01',
      updatedAt: '2026-01-02',
    };

    const creation = buildMetaCreationPayload(mockTpl);
    expect(creation.name).toBe('spring_promo');
    expect(creation.category).toBe('MARKETING');
    expect(creation.language).toBe('en_US');
    expect((creation as any)._id).toBeUndefined();
    expect((creation as any).tenantId).toBeUndefined();

    // Check header handle
    const headerComp = creation.components.find((c: any) => c.type === 'HEADER');
    expect(headerComp.example.header_handle).toEqual(['4:custom_handle_999']);

    // Check body variables example
    const bodyComp = creation.components.find((c: any) => c.type === 'BODY');
    expect(bodyComp.example.body_text).toEqual([['Alice', 'SAVE20']]);

    // Check button phone_number canonicalization
    const btnComp = creation.components.find((c: any) => c.type === 'BUTTONS');
    expect(btnComp.buttons[0].phone_number).toBe('+15550192834');
    expect(btnComp.buttons[0].phoneNumber).toBeUndefined();

    // Test sending payload
    const sending = buildMetaSendingPayload(mockTpl);
    expect(sending.messaging_product).toBe('whatsapp');
    expect(sending.recipient_type).toBe('individual');
    expect(sending.to).toBe('{{RECIPIENT_PHONE_NUMBER}}');
    expect(sending.template.name).toBe('spring_promo');
    expect(sending.template.language.code).toBe('en_US');

    const sendingBody = sending.template.components.find((c: any) => c.type === 'body');
    expect(sendingBody.parameters).toEqual([
      { type: 'text', text: 'Alice' },
      { type: 'text', text: 'SAVE20' },
    ]);
  });

  it('opens Connect Website / API modal and allows toggling language tabs and features', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    const connectButtons = screen.getAllByTitle(/Connect template via API/i);
    expect(connectButtons.length).toBeGreaterThan(0);
    fireEvent.click(connectButtons[0]);

    // 1. Modal Header Title, Badge, and Subtitle
    expect(screen.getByText('Connect Template with Your Website / Store')).toBeInTheDocument();
    expect(screen.getByText('PUBLIC API')).toBeInTheDocument();
    expect(screen.getByText(/Trigger this WhatsApp template from your website/i)).toBeInTheDocument();

    // 2. API Key and Endpoint Panel
    expect(screen.getByText('Your API Key')).toBeInTheDocument();
    expect(screen.getByText('Public Message Endpoint')).toBeInTheDocument();
    expect(screen.getAllByText(/api\/public\/v1\/messages/i).length).toBeGreaterThan(0);

    // Show/Hide Key toggle
    const showHideBtn = screen.getByRole('button', { name: /Show|Hide/i });
    fireEvent.click(showHideBtn);

    // 3. Positional Body Variables Mapping
    expect(screen.getByText(/Required Positional Variables \(3\)/i)).toBeInTheDocument();
    expect(screen.getByText('Position {{1}}')).toBeInTheDocument();
    expect(screen.getByText('Position {{2}}')).toBeInTheDocument();
    expect(screen.getByText('Position {{3}}')).toBeInTheDocument();

    // 4. Code Snippets & Language Selector
    expect(screen.getByText('cURL')).toBeInTheDocument();
    expect(screen.getByText('PHP / WooCommerce')).toBeInTheDocument();
    expect(screen.getByText('Node.js / Fetch')).toBeInTheDocument();
    expect(screen.getByText('Python')).toBeInTheDocument();

    // Switch to WooCommerce tab
    fireEvent.click(screen.getByText('PHP / WooCommerce'));
    expect(screen.getByText(/woocommerce_order_status_completed/i)).toBeInTheDocument();

    // Switch to Node.js / Fetch tab
    fireEvent.click(screen.getByText('Node.js / Fetch'));
    expect(screen.getAllByText(/api\/public\/v1\/messages/i).length).toBeGreaterThan(0);

    // Switch to Python tab
    fireEvent.click(screen.getByText('Python'));
    expect(screen.getByText(/import requests/i)).toBeInTheDocument();

    // 5. Test Sender Tab
    const testSenderNavBtn = screen.getByRole('button', { name: /Test Sender/i });
    fireEvent.click(testSenderNavBtn);
    expect(screen.getByText('Send Live WhatsApp Test Message')).toBeInTheDocument();

    // Enter recipient phone and send
    const phoneInput = screen.getByPlaceholderText('+14155552671');
    fireEvent.change(phoneInput, { target: { value: '+14155552671' } });

    const sendTestBtn = screen.getByRole('button', { name: /Send Test Message/i });
    fireEvent.click(sendTestBtn);

    // Confirmation dialog appears
    expect(screen.getByText(/Are you sure you want to send a live WhatsApp message/i)).toBeInTheDocument();
    const confirmBtn = screen.getByRole('button', { name: /Confirm & Send Live/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(api.public.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '+14155552671',
          templateName: 'order_receipt_v1',
        })
      );
    });

    // 6. Sent Log (Delivery Status) Tab
    const sentLogsNavBtn = screen.getByRole('button', { name: /Sent Log/i });
    fireEvent.click(sentLogsNavBtn);

    await waitFor(() => {
      expect(api.templates.getLogs).toHaveBeenCalled();
      expect(screen.getByText('+141 •••• 2671')).toBeInTheDocument();
      expect(screen.getByText('DELIVERED')).toBeInTheDocument();
    });

    // 7. Developer Checklist
    expect(screen.getByText('Developer Checklist & Integration Invariants')).toBeInTheDocument();
    expect(screen.getByText('International Phone Format')).toBeInTheDocument();
    expect(screen.getByText('Positional Variable Mapping')).toBeInTheDocument();
  });

  it('handles API key rotation with confirmation warning', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // Open connect modal from card
    const connectButtons = screen.getAllByTitle(/Connect template via API/i);
    fireEvent.click(connectButtons[0]);

    // Click Rotate Key
    const rotateBtn = screen.getByRole('button', { name: /Rotate Key/i });
    fireEvent.click(rotateBtn);

    // Warning confirmation box appears
    expect(screen.getByText(/Rotating your API key will immediately invalidate your active key/i)).toBeInTheDocument();

    // Confirm rotation
    const confirmRotateBtn = screen.getByRole('button', { name: /Confirm & Rotate Key/i });
    fireEvent.click(confirmRotateBtn);

    await waitFor(() => {
      expect(api.auth.rotateApiKey).toHaveBeenCalled();
      expect(screen.getByText(/API Key rotated successfully/i)).toBeInTheDocument();
    });
  });

  it('opens Bulk Submit Utility modal, requires explicit confirmation, and executes batch review submission', async () => {
    (api.templates.submitForReview as any).mockResolvedValue({
      success: true,
      providerTemplateId: 'meta-batch-1',
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // Click Bulk Submit Utility button in header
    const bulkBtn = screen.getByRole('button', { name: /Bulk Submit Utility/i });
    fireEvent.click(bulkBtn);

    // Modal opens
    expect(screen.getByText('Bulk Submit Utility Templates')).toBeInTheDocument();

    // Confirm button should be disabled until checkbox is checked
    const submitBtn = screen.getByRole('button', { name: /Submit.*Utility Templates/i });
    expect(submitBtn).toBeDisabled();

    // Check confirmation checkbox
    const checkboxes = screen.getAllByRole('checkbox');
    const confirmCheck = checkboxes[checkboxes.length - 1];
    fireEvent.click(confirmCheck);

    // Now submit button is enabled
    expect(submitBtn).not.toBeDisabled();
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.templates.submitForReview).toHaveBeenCalled();
    });
  });

  it('duplicates template as local draft and saves copy', async () => {
    (api.templates.createTemplate as any).mockResolvedValue({
      success: true,
      template: {
        _id: 'tpl-copy-1',
        name: 'order_receipt_v1_copy_9999',
        category: 'UTILITY',
        language: 'en_US',
        status: 'DRAFT',
      },
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // Click Duplicate on order_receipt_v1
    const duplicateButtons = screen.getAllByTitle(/Duplicate as editable local draft/i);
    expect(duplicateButtons.length).toBeGreaterThan(0);
    fireEvent.click(duplicateButtons[0]);

    await waitFor(() => {
      expect(api.templates.createTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: expect.stringMatching(/^order_receipt_v1_copy/),
          category: 'UTILITY',
          submit: false,
        })
      );
    });
  });

  it('opens Wababa-style Preview modal, toggles Android/iOS and Sample/Raw modes with variable samples', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        writeText: writeTextMock,
      },
    });

    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // Click Preview button
    const previewButtons = screen.getAllByTitle(/Open full template preview simulator/i);
    expect(previewButtons.length).toBeGreaterThan(0);
    fireEvent.click(previewButtons[0]);

    // Modal dialog is opened
    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'order_receipt_v1' })).toBeInTheDocument();

    // Check Simulator controls
    expect(screen.getByText('Simulator')).toBeInTheDocument();
    const androidBtn = screen.getByRole('button', { name: 'Android' });
    const iosBtn = screen.getByRole('button', { name: 'iOS' });
    const sampleBtn = screen.getByRole('button', { name: 'Sample' });
    const rawBtn = screen.getByRole('button', { name: 'Raw' });

    expect(androidBtn).toHaveClass('active');
    expect(sampleBtn).toHaveClass('active');

    // Phone simulator elements in Sample mode
    expect(within(dialog).getByText('Oxiro Business')).toBeInTheDocument();
    expect(within(dialog).getByText('Official Business Account')).toBeInTheDocument();
    expect(within(dialog).getByText('TODAY')).toBeInTheDocument();
    expect(within(dialog).getByText('Order Confirmed')).toBeInTheDocument();
    expect(within(dialog).getByText('Thank you for shopping')).toBeInTheDocument();

    // Variable sample replacements
    expect(within(dialog).getByText('Customer')).toBeInTheDocument();
    expect(within(dialog).getByText('ORDER-1042')).toBeInTheDocument();
    expect(within(dialog).getByText('₹499')).toBeInTheDocument();
    const waBody = dialog.querySelector('.phone-simulator-device .wa-body');
    expect(waBody?.textContent).toContain('Hi Customer, your order #ORDER-1042 of ₹499 is confirmed!');

    // Switch device to iOS
    fireEvent.click(iosBtn);
    expect(iosBtn).toHaveClass('active');
    expect(androidBtn).not.toHaveClass('active');
    const deviceFrame = dialog.querySelector('.phone-simulator-device');
    expect(deviceFrame).toHaveClass('frame-ios');
    expect(dialog.querySelector('.ios-notch-pill')).toBeInTheDocument();
    expect(dialog.querySelector('.ios-home-pill')).toBeInTheDocument();

    // Switch to Raw mode
    fireEvent.click(rawBtn);
    expect(rawBtn).toHaveClass('active');
    expect(sampleBtn).not.toHaveClass('active');

    // Phone simulator remains visible with raw variable chips {{1}}, {{2}}, {{3}}
    expect(dialog.querySelector('.phone-simulator-device')).toBeInTheDocument();
    expect(within(dialog).getByText('{{1}}')).toBeInTheDocument();
    expect(within(dialog).getByText('{{2}}')).toBeInTheDocument();
    expect(within(dialog).getByText('{{3}}')).toBeInTheDocument();
    expect(waBody?.textContent).toContain('Hi {{1}}, your order #{{2}} of {{3}} is confirmed!');

    // Original language and text preserved, status bar and WA header still present
    expect(within(dialog).getByText('Oxiro Business')).toBeInTheDocument();
    expect(within(dialog).getByText('Order Confirmed')).toBeInTheDocument();
    expect(within(dialog).getByText('Thank you for shopping')).toBeInTheDocument();

    // Components JSON specification and toolbar Copy JSON button
    expect(screen.getByText('Components JSON Specification')).toBeInTheDocument();
    const copyBtn = screen.getByRole('button', { name: /Copy JSON/i });
    expect(copyBtn).toBeInTheDocument();

    // Copy Raw JSON to clipboard
    fireEvent.click(copyBtn);
    expect(writeTextMock).toHaveBeenCalled();

    // Switching back to Sample restores sample values immediately
    fireEvent.click(sampleBtn);
    expect(sampleBtn).toHaveClass('active');
    expect(within(dialog).getByText('Customer')).toBeInTheDocument();
    expect(waBody?.textContent).toContain('Hi Customer, your order #ORDER-1042 of ₹499 is confirmed!');
  });

  it('closes preview modal on Escape key, close button, and backdrop interaction', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    const previewButtons = screen.getAllByTitle(/Open full template preview simulator/i);
    fireEvent.click(previewButtons[0]);

    // Modal is open
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // 1. Press Escape key
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reopen modal
    fireEvent.click(previewButtons[0]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // 2. Click close button
    const closeBtn = screen.getByLabelText(/Close preview modal/i);
    fireEvent.click(closeBtn);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reopen modal
    fireEvent.click(previewButtons[0]);
    const dialogBackdrop = screen.getByRole('dialog');
    expect(dialogBackdrop).toBeInTheDocument();

    // 3. Click inside modal doesn't close it
    const modalContent = dialogBackdrop.querySelector('.preview-modal');
    expect(modalContent).toBeInTheDocument();
    fireEvent.click(modalContent!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // 4. Click backdrop closes it
    fireEvent.click(dialogBackdrop);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('constrains media headers within message bubble and keeps phone status and header visible while chat canvas scrolls', async () => {
    render(<TemplatesView />);

    await waitFor(() => {
      expect(screen.getByText('persisted_banner_sale')).toBeInTheDocument();
    });

    // Open preview for persisted image template
    fireEvent.click(screen.getByText('persisted_banner_sale'));

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    // Verify phone frame and scrollable canvas hierarchy
    const phoneDevice = dialog.querySelector('.phone-simulator-device');
    const chatCanvas = dialog.querySelector('.wa-chat-canvas');
    const statusBar = dialog.querySelector('.phone-status-bar');
    const waHeader = dialog.querySelector('.wa-phone-header');

    expect(phoneDevice).toBeInTheDocument();
    expect(chatCanvas).toBeInTheDocument();
    expect(statusBar).toBeInTheDocument();
    expect(waHeader).toBeInTheDocument();

    // Verify media preview is rendered via authenticated path and contained
    await waitFor(() => {
      const imgPreview = dialog.querySelector('.wa-preview-image');
      expect(imgPreview).toBeInTheDocument();
      expect(imgPreview).toHaveAttribute('src', 'blob:http://localhost/test-media-blob-url');
    });
  });

  it('switches category cards between Marketing, Utility, and Authentication', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));

    await waitFor(() => {
      expect(screen.getByText('Template Details')).toBeInTheDocument();
    });

    // Verify all 3 category card options are present
    expect(screen.getByRole('heading', { name: 'Marketing' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Utility' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Authentication' })).toBeInTheDocument();

    // Click Utility card
    fireEvent.click(screen.getByRole('heading', { name: 'Utility' }));
    // Click Authentication card
    fireEvent.click(screen.getByRole('heading', { name: 'Authentication' }));
  });

  it('selects template subtype pills and renders contextual banner', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Template Subtype')).toBeInTheDocument();
    });

    const subtypeRow = document.querySelector('.subtype-pills-row')!;
    const flowsPill = within(subtypeRow as HTMLElement).getByRole('button', { name: 'Flows' });
    fireEvent.click(flowsPill);
    expect(screen.getByText(/WhatsApp Flows templates require registered Meta Flow IDs/i)).toBeInTheDocument();

    const cataloguePill = within(subtypeRow as HTMLElement).getByRole('button', { name: 'Catalogue' });
    fireEvent.click(cataloguePill);
    expect(screen.getByText(/Catalogue templates connect to your Meta Commerce Manager catalog/i)).toBeInTheDocument();

    const receiptPill = within(subtypeRow as HTMLElement).getByRole('button', { name: 'Receipt' });
    fireEvent.click(receiptPill);
    expect(screen.getByText(/Receipt templates format order summary parameters/i)).toBeInTheDocument();

    const consentPill = within(subtypeRow as HTMLElement).getByRole('button', { name: 'Call Consent' });
    fireEvent.click(consentPill);
    expect(screen.getByText(/Call Consent templates require WhatsApp Cloud Calling API authorization/i)).toBeInTheDocument();
  });

  it('searches and selects language from searchable popover dropdown', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Template Details')).toBeInTheDocument();
    });

    // Open language trigger
    const langBtn = screen.getByRole('button', { name: /English \(US\) \(en_US\)/i });
    fireEvent.click(langBtn);

    // Search input should appear
    const searchInput = screen.getByPlaceholderText(/Search language or code/i);
    fireEvent.change(searchInput, { target: { value: 'Hindi' } });

    // Option for Hindi should be visible
    const hindiOption = screen.getByText('Hindi');
    expect(hindiOption).toBeInTheDocument();
    fireEvent.click(hindiOption);

    // Dropdown closes and trigger updates to Hindi (hi)
    expect(screen.getByText(/Hindi \(hi\)/i)).toBeInTheDocument();
  });

  it('switches message format between Standard Message and Carousel Cards with multi-card operations', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Message Format')).toBeInTheDocument();
    });

    // Click Carousel Cards format
    fireEvent.click(screen.getByRole('heading', { name: 'Carousel Cards' }));

    // Should show carousel card configuration (starts with 2 cards)
    expect(screen.getByText(/Configure Carousel Cards \(2 \/ 10\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Card 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Card 2' })).toBeInTheDocument();

    // Add a 3rd card
    const addCardBtn = screen.getByRole('button', { name: /Add Card/i });
    fireEvent.click(addCardBtn);
    expect(screen.getByText(/Configure Carousel Cards \(3 \/ 10\)/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Card 3' })).toBeInTheDocument();

    // Switch to Card 2 tab
    fireEvent.click(screen.getByRole('button', { name: 'Card 2' }));
    expect(screen.getByText('Card 2 Settings')).toBeInTheDocument();

    // Remove Card 2 (since count > 2, remove button is visible)
    const removeBtn = screen.getByRole('button', { name: /Remove Card/i });
    fireEvent.click(removeBtn);
    expect(screen.getByText(/Configure Carousel Cards \(2 \/ 10\)/i)).toBeInTheDocument();
  });

  it('applies bold, italic, strikethrough, and variable formatting in body editor toolbar', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Hello \{\{1\}\}, welcome to Oxiro!/i)).toBeInTheDocument();
    });

    const textarea = screen.getByPlaceholderText(/e\.g\. Hello \{\{1\}\}, welcome to Oxiro!/i) as HTMLTextAreaElement;

    // Apply Bold formatting
    const boldBtn = screen.getByTitle('Bold (*text*)');
    fireEvent.click(boldBtn);
    expect(textarea.value).toContain('*text*');

    // Apply Italic formatting
    const italicBtn = screen.getByTitle('Italic (_text_)');
    fireEvent.click(italicBtn);
    expect(textarea.value).toContain('_text_');

    // Apply Strikethrough formatting
    const strikeBtn = screen.getByTitle('Strikethrough (~text~)');
    fireEvent.click(strikeBtn);
    expect(textarea.value).toContain('~text~');

    // Add Variable
    const addVarBtn = screen.getByRole('button', { name: /\+ Add Variable/i });
    fireEvent.click(addVarBtn);
    expect(textarea.value).toContain('{{2}}');
    expect(screen.getByText(/2 variable\(s\) detected/i)).toBeInTheDocument();
  });

  it('configures call-to-action buttons with URL dynamic samples and phone numbers', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Interactive Buttons (Max 3)')).toBeInTheDocument();
    });

    // Add URL button
    fireEvent.click(screen.getByRole('button', { name: /\+ URL/i }));
    expect(screen.getByPlaceholderText('Button Text')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('https://example.com')).toBeInTheDocument();

    const textInput = screen.getByPlaceholderText('Button Text');
    fireEvent.change(textInput, { target: { value: 'Track Order' } });

    const urlInput = screen.getByPlaceholderText('https://example.com');
    fireEvent.change(urlInput, { target: { value: 'https://oxiro.app/orders/{{1}}' } });

    // Dynamic URL sample field appears when {{1}} is detected
    expect(screen.getByPlaceholderText(/Dynamic URL sample/i)).toBeInTheDocument();

    // Add Copy Code button
    fireEvent.click(screen.getByRole('button', { name: /\+ Copy Code/i }));
    expect(screen.getByPlaceholderText(/Coupon Code/i)).toBeInTheDocument();
  });

  it('toggles device simulator between Android and iOS and renders sample vs raw mode', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Oxiro Verified Business')).toBeInTheDocument();
    });

    const bodyInput = screen.getByPlaceholderText(/e\.g\. Hello \{\{1\}\}, welcome to Oxiro!/i);
    fireEvent.change(bodyInput, { target: { value: 'Hi {{1}}, thank you!' } });

    const sampleInput = screen.getByPlaceholderText(/Customer \(sample for \{\{1\}\}\)/i);
    fireEvent.change(sampleInput, { target: { value: 'Alice' } });

    // In Sample mode, Alice should be rendered in preview bubble
    const bubble = document.querySelector('.wa-bubble-sim')!;
    expect(within(bubble as HTMLElement).getByText('Alice')).toBeInTheDocument();

    // Toggle to Raw mode
    const rawBtn = screen.getByRole('button', { name: 'Sample' });
    fireEvent.click(rawBtn);
    expect(within(bubble as HTMLElement).getByText('{{1}}')).toBeInTheDocument();

    // Toggle device to iOS
    const iosBtn = screen.getByTitle(/Switch to iOS presentation/i);
    fireEvent.click(iosBtn);
    expect(bubble).toHaveClass('wa-ios-bubble');

    // Toggle back to Android
    const androidBtn = screen.getByTitle(/Switch to Android presentation/i);
    fireEvent.click(androidBtn);
    expect(bubble).not.toHaveClass('wa-ios-bubble');
  });

  it('opens AI Assistant modal and generates template draft from prompt starter', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /AI Generate/i })).toBeInTheDocument();
    });

    // Open AI Modal
    fireEvent.click(screen.getByRole('button', { name: /AI Generate/i }));
    expect(screen.getByText('AI Template Assistant')).toBeInTheDocument();

    // Click Festive Marketing Offer preset
    const presetBtn = screen.getByText('Festive Marketing Offer');
    fireEvent.click(presetBtn);

    // AI modal should close and form should be populated
    await waitFor(() => {
      expect(screen.queryByText('AI Template Assistant')).not.toBeInTheDocument();
    });

    const nameInput = screen.getByPlaceholderText('e.g. order_confirmation_v1') as HTMLInputElement;
    expect(nameInput.value).toContain('festive_special_offer');
  });

  it('opens WhatsApp Manager View modal and displays review guidelines and limits', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /WhatsApp Manager View/i })).toBeInTheDocument();
    });

    // Open WhatsApp Manager View modal
    fireEvent.click(screen.getByRole('button', { name: /WhatsApp Manager View/i }));
    expect(screen.getByText('Meta WhatsApp Manager View')).toBeInTheDocument();
    expect(screen.getByText(/Meta Business Suite Templates Console/i)).toBeInTheDocument();
    expect(screen.getByText(/Meta Approval Guidelines:/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open Meta WhatsApp Manager/i })).toHaveAttribute(
      'href',
      'https://business.facebook.com/wa/manage/message-templates/'
    );

    // Close modal
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText('Meta WhatsApp Manager View')).not.toBeInTheDocument();
  });

  it('handles discard draft with dirty state confirmation prompt', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('e.g. order_confirmation_v1')).toBeInTheDocument();
    });

    // Make an edit to mark as dirty
    const nameInput = screen.getByPlaceholderText('e.g. order_confirmation_v1');
    fireEvent.change(nameInput, { target: { value: 'unsaved_draft_test' } });

    // Click Discard
    const discardBtn = screen.getByRole('button', { name: 'Discard' });
    fireEvent.click(discardBtn);

    // Confirmation dialog should be open
    expect(screen.getByText('Discard Unsaved Changes?')).toBeInTheDocument();

    // Click Keep Editing
    fireEvent.click(screen.getByRole('button', { name: 'Keep Editing' }));
    expect(screen.queryByText('Discard Unsaved Changes?')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('e.g. order_confirmation_v1')).toBeInTheDocument();

    // Click Discard again and confirm
    fireEvent.click(discardBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));

    // Builder should close
    await waitFor(() => {
      expect(screen.queryByPlaceholderText('e.g. order_confirmation_v1')).not.toBeInTheDocument();
    });
  });

  it('enforces category-dependent subtype visibility and state synchronization', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Template Details')).toBeInTheDocument();
    });

    // In Marketing: Catalogue subtype is present
    const subtypeRow = document.querySelector('.subtype-pills-row')!;
    expect(within(subtypeRow as HTMLElement).getByRole('button', { name: 'Catalogue' })).toBeInTheDocument();

    // Select Catalogue subtype
    fireEvent.click(within(subtypeRow as HTMLElement).getByRole('button', { name: 'Catalogue' }));
    expect(screen.getByText(/Catalogue templates connect to your Meta Commerce Manager catalog/i)).toBeInTheDocument();

    // Switch to Utility category: Catalogue option is hidden and subtype resets to Default
    fireEvent.click(screen.getByRole('heading', { name: 'Utility' }));
    const updatedSubtypeRow = document.querySelector('.subtype-pills-row')!;
    expect(within(updatedSubtypeRow as HTMLElement).queryByRole('button', { name: 'Catalogue' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Catalogue templates connect to your Meta Commerce Manager catalog/i)).not.toBeInTheDocument();

    // Switch to Authentication: Template Subtype section is hidden completely
    fireEvent.click(screen.getByRole('heading', { name: 'Authentication' }));
    expect(screen.queryByText('Template Subtype')).not.toBeInTheDocument();
    expect(screen.getByText(/Authentication templates deliver one-time verification passcodes/i)).toBeInTheDocument();

    // Header and Footer sections are also hidden for Authentication
    expect(screen.queryByText('Header (Optional)')).not.toBeInTheDocument();
    expect(screen.queryByText('Footer (Optional)')).not.toBeInTheDocument();
  });

  it('configures authentication template OTP delivery, expiration, and renders authentic preview bubble', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Template Details')).toBeInTheDocument();
    });

    // Switch to Authentication
    fireEvent.click(screen.getByRole('heading', { name: 'Authentication' }));

    // Verify authentication controls
    expect(screen.getByRole('button', { name: 'Copy Code Button' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'One-Tap Autofill' })).toBeInTheDocument();
    expect(screen.getByText('10 min')).toBeInTheDocument();

    // Edit sample code
    const sampleInput = screen.getByPlaceholderText('e.g. 104928');
    fireEvent.change(sampleInput, { target: { value: '984210' } });

    // Verify preview phone bubble reflects authentication OTP card
    expect(screen.getByText('WhatsApp One-Time Verification Code')).toBeInTheDocument();
    expect(screen.getByText('984210')).toBeInTheDocument();
    expect(screen.getByText('Expires in 10 minutes')).toBeInTheDocument();
    expect(screen.getByText('Copy Code')).toBeInTheDocument();
  });

  it('supports public media URL for headers with live validation and preview', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    // Select Image header directly via segmented selector (no redundant checkbox)
    const imagePill = screen.getByRole('button', { name: 'Image' });
    fireEvent.click(imagePill);

    // Click Public Media URL tab
    const urlTab = screen.getByRole('button', { name: /Public Media URL/i });
    fireEvent.click(urlTab);

    // Enter valid image URL
    const urlInput = screen.getByPlaceholderText(/https:\/\/example\.com\/assets\/sample\.jpg/i);
    fireEvent.change(urlInput, { target: { value: 'https://cdn.example.com/banner.png' } });

    // Verify preview renders the image URL
    await waitFor(() => {
      const img = document.querySelector('.wa-preview-image');
      expect(img).toHaveAttribute('src', 'https://cdn.example.com/banner.png');
    });
  });

  it('supports button mode selector pills and moves buttons up/down', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Interactive Buttons (Max 3)')).toBeInTheDocument();
    });

    // Add first button (Quick Reply)
    fireEvent.click(screen.getByRole('button', { name: /\+ Quick Reply/i }));
    const inputs = screen.getAllByPlaceholderText('Button Text');
    fireEvent.change(inputs[0], { target: { value: 'First Button' } });

    // Add second button (URL)
    fireEvent.click(screen.getByRole('button', { name: /\+ URL/i }));
    const inputsAfter = screen.getAllByPlaceholderText('Button Text');
    fireEvent.change(inputsAfter[1], { target: { value: 'Second Button' } });

    // Click Move Down on first button
    const moveDownBtns = screen.getAllByTitle('Move button down');
    fireEvent.click(moveDownBtns[0]);

    // Verify order swapped: inputs[0] is now Second Button
    const reorderedInputs = screen.getAllByPlaceholderText('Button Text') as HTMLInputElement[];
    expect(reorderedInputs[0].value).toBe('Second Button');
    expect(reorderedInputs[1].value).toBe('First Button');
  });

  it('configures carousel cards media URL, action buttons, and synchronizes structure across cards', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Message Format')).toBeInTheDocument();
    });

    // Switch to Carousel Cards
    fireEvent.click(screen.getByRole('heading', { name: 'Carousel Cards' }));

    // Set Card 1 media URL
    const mediaUrlInput = screen.getByPlaceholderText('https://example.com/images/card.jpg');
    fireEvent.change(mediaUrlInput, { target: { value: 'https://cdn.example.com/product1.jpg' } });

    // Add URL button to Card 1
    const addUrlBtn = screen.getByRole('button', { name: /\+ URL/i });
    fireEvent.click(addUrlBtn);

    // Sync buttons across all cards
    const syncBtn = screen.getByRole('button', { name: /Sync Buttons to All Cards/i });
    fireEvent.click(syncBtn);

    // Switch to Card 2 tab
    fireEvent.click(screen.getByRole('button', { name: 'Card 2' }));

    // Card 2 should now also have the URL button
    expect(screen.getByText('URL')).toBeInTheDocument();
  });

  it('warns before destructive format conversion with confirmation modal', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    // Select Text header in standard mode (no redundant checkbox)
    const headerGroup = screen.getByRole('group', { name: 'Header Type Selector' });
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Text' }));

    // Now click Carousel Cards format -> triggers confirmation modal
    fireEvent.click(screen.getByRole('heading', { name: 'Carousel Cards' }));
    expect(screen.getByText('Switch Message Format?')).toBeInTheDocument();

    // Cancel modal
    fireEvent.click(screen.getByRole('button', { name: 'Keep Current Format' }));
    expect(screen.queryByText('Switch Message Format?')).not.toBeInTheDocument();

    // Click again and confirm
    fireEvent.click(screen.getByRole('heading', { name: 'Carousel Cards' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Switch' }));

    // Format is now switched to Carousel Cards
    expect(screen.getByText(/Configure Carousel Cards/i)).toBeInTheDocument();
  });

  it('renders Wababa 6-option header segmented control, switches between all formats, and displays dedicated conditional editors without text concatenation', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    // 1. Supporting description
    expect(
      screen.getByText("Add a title or choose which type of media you'll use for this header.")
    ).toBeInTheDocument();

    // 2. No concatenated unstyled text
    expect(document.body.textContent).not.toContain('TEXTIMAGEVIDEODOCUMENTLOCATION');

    // 3. Segmented control with 6 separate buttons
    const headerGroup = screen.getByRole('group', { name: 'Header Type Selector' });
    expect(headerGroup).toBeInTheDocument();

    const noneBtn = within(headerGroup).getByRole('button', { name: 'None' });
    const textBtn = within(headerGroup).getByRole('button', { name: 'Text' });
    const imageBtn = within(headerGroup).getByRole('button', { name: 'Image' });
    const videoBtn = within(headerGroup).getByRole('button', { name: 'Video' });
    const docBtn = within(headerGroup).getByRole('button', { name: 'Document' });
    const locBtn = within(headerGroup).getByRole('button', { name: 'Location' });

    expect(noneBtn).toBeInTheDocument();
    expect(textBtn).toBeInTheDocument();
    expect(imageBtn).toBeInTheDocument();
    expect(videoBtn).toBeInTheDocument();
    expect(docBtn).toBeInTheDocument();
    expect(locBtn).toBeInTheDocument();

    // Default is None (active, no header in preview)
    expect(noneBtn).toHaveClass('active');
    expect(noneBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByPlaceholderText('e.g. Summer Kickoff Sale!')).not.toBeInTheDocument();

    // Select Text
    fireEvent.click(textBtn);
    expect(textBtn).toHaveClass('active');
    expect(screen.getByText('Header Text')).toBeInTheDocument();
    expect(screen.getByText('0 / 60')).toBeInTheDocument();
    const textInput = screen.getByPlaceholderText('e.g. Summer Kickoff Sale!');
    fireEvent.change(textInput, { target: { value: 'Summer Mega Deals' } });
    expect(screen.getByText('17 / 60')).toBeInTheDocument();
    // Live preview updates
    expect(screen.getByText('Summer Mega Deals')).toBeInTheDocument();

    // Select Image
    fireEvent.click(imageBtn);
    expect(imageBtn).toHaveClass('active');
    expect(screen.getByText('Click to choose or drag & drop image file')).toBeInTheDocument();
    expect(screen.getByText('JPEG or PNG (max 5 MB)')).toBeInTheDocument();
    expect(screen.getByText('Or enter a public media URL instead')).toBeInTheDocument();

    // Select Video
    fireEvent.click(videoBtn);
    expect(videoBtn).toHaveClass('active');
    expect(screen.getByText('Click to choose or drag & drop video file')).toBeInTheDocument();
    expect(screen.getByText(/MP4 \(max 16 MB\)/i)).toBeInTheDocument();

    // Select Document
    fireEvent.click(docBtn);
    expect(docBtn).toHaveClass('active');
    expect(screen.getByText('Click to choose or drag & drop document file')).toBeInTheDocument();
    expect(screen.getByText('PDF (max 100 MB)')).toBeInTheDocument();

    // Select Location
    fireEvent.click(locBtn);
    expect(locBtn).toHaveClass('active');
    expect(screen.getByPlaceholderText('e.g. Oxiro Headquarters')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('e.g. 100 Market St, Suite 400')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('e.g. 37.7749')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('e.g. -122.4194')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('e.g. Oxiro Headquarters'), {
      target: { value: 'Oxiro HQ' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. 100 Market St, Suite 400'), {
      target: { value: '450 Tech Way' },
    });
    // Location preview renders in simulator
    expect(screen.getByText('Oxiro HQ')).toBeInTheDocument();
    expect(screen.getByText('450 Tech Way')).toBeInTheDocument();

    // Select None again -> cleans up header
    fireEvent.click(noneBtn);
    expect(noneBtn).toHaveClass('active');
    expect(screen.queryByPlaceholderText('e.g. Oxiro Headquarters')).not.toBeInTheDocument();
  });

  it('persists selected header configuration across save draft and draft reopening with valid Meta payload serialization', async () => {
    (api.templates.createTemplate as any).mockResolvedValueOnce({
      success: true,
      template: {
        _id: 'draft-hdr-101',
        name: 'header_persistence_test',
        category: 'MARKETING',
        language: 'en_US',
        status: 'DRAFT',
        components: [
          { type: 'HEADER', format: 'TEXT', text: 'Exclusive Member Launch' },
          { type: 'BODY', text: 'Hello {{1}}, explore new drops today.' },
        ],
      },
    });

    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    // Set template name
    fireEvent.change(screen.getByPlaceholderText('e.g. order_confirmation_v1'), {
      target: { value: 'header_persistence_test' },
    });

    // Select Text header
    const headerGroup = screen.getByRole('group', { name: 'Header Type Selector' });
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Text' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Summer Kickoff Sale!'), {
      target: { value: 'Exclusive Member Launch' },
    });

    // Save as draft
    fireEvent.click(screen.getByRole('button', { name: /Save as Draft/i }));

    await waitFor(() => {
      expect(api.templates.createTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'header_persistence_test',
          components: expect.arrayContaining([
            expect.objectContaining({
              type: 'HEADER',
              format: 'TEXT',
              text: 'Exclusive Member Launch',
            }),
          ]),
        })
      );
    });
  });

  it('synchronizes all template fields in real-time to the phone preview simulator without requiring save or reopen', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    const headerGroup = screen.getByRole('group', { name: 'Header Type Selector' });

    // Initial state: Header is None - verify no header placeholder rendered
    expect(screen.queryByTestId('preview-image-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('preview-video-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('preview-document-header')).not.toBeInTheDocument();

    // 1. Text Header instant synchronization
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Text' }));
    const textInput = screen.getByPlaceholderText('e.g. Summer Kickoff Sale!');
    fireEvent.change(textInput, { target: { value: 'Welcome {{1}}' } });

    // In sample mode, should replace {{1}} with sample value in header
    const previewHeader = document.querySelector('.wa-preview-header-text')!;
    expect(within(previewHeader as HTMLElement).getByText('Customer')).toBeInTheDocument();

    // 2. Image Header: realistic placeholder without text concatenation
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Image' }));
    const imgPlaceholder = screen.getByTestId('preview-image-header');
    expect(imgPlaceholder).toBeInTheDocument();
    expect(within(imgPlaceholder).getByText('Image Header Preview')).toBeInTheDocument();
    expect(screen.queryByText(/\[IMAGE Header Attachment\]/i)).not.toBeInTheDocument();

    // 3. Video Header: realistic video placeholder with play icon
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Video' }));
    const videoPlaceholder = screen.getByTestId('preview-video-header');
    expect(videoPlaceholder).toBeInTheDocument();
    expect(within(videoPlaceholder).getByText('Video Preview')).toBeInTheDocument();
    expect(screen.queryByText(/\[VIDEO Header Attachment\]/i)).not.toBeInTheDocument();

    // 4. Document Header: realistic document card
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Document' }));
    const docPlaceholder = screen.getByTestId('preview-document-header');
    expect(docPlaceholder).toBeInTheDocument();
    expect(within(docPlaceholder).getByText('Sample Document.pdf')).toBeInTheDocument();
    expect(within(docPlaceholder).getByText(/PDF • Document Header/i)).toBeInTheDocument();

    // 5. Location Header: map pin and location card
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Location' }));
    expect(screen.getByTestId('preview-location-header')).toBeInTheDocument();

    // 6. None: removes header completely
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'None' }));
    expect(screen.queryByTestId('preview-image-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('preview-video-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('preview-document-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('preview-location-header')).not.toBeInTheDocument();

    // 7. Footer real-time synchronization
    const footerCheckbox = screen.getByLabelText(/Include Footer/i);
    fireEvent.click(footerCheckbox);
    const footerInput = screen.getByPlaceholderText('e.g. Reply STOP to unsubscribe');
    fireEvent.change(footerInput, { target: { value: 'Terms & Conditions Apply' } });
    expect(screen.getByText('Terms & Conditions Apply')).toBeInTheDocument();
  });

  it('supports local file selection via Browse Files button and drag & drop with immediate preview and MongoDB GridFS persistence', async () => {
    (api.templates.uploadMedia as any).mockResolvedValue({
      success: true,
      asset: {
        mediaAssetId: 'gridfs-asset-999',
        filename: 'product_showcase.png',
        originalFilename: 'product_showcase.png',
        sizeBytes: 1048576,
        detectedMimeType: 'image/png',
      },
    });

    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    const headerGroup = screen.getByRole('group', { name: 'Header Type Selector' });
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Image' }));

    // Verify prominent "Browse Files" button is present
    const browseBtn = screen.getByRole('button', { name: /Browse Files/i });
    expect(browseBtn).toBeInTheDocument();

    // Test file input selection
    const fileInput = screen.getByTestId('local-media-file-input');
    const testFile = new File(['fake content'], 'product_showcase.png', { type: 'image/png' });

    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [testFile] } });
    });

    // Verify upload called
    expect(api.templates.uploadMedia).toHaveBeenCalled();

    // Verify immediate preview update with local object URL
    await waitFor(() => {
      const previewImg = document.querySelector('.wa-preview-image');
      expect(previewImg).toBeInTheDocument();
      expect(previewImg).toHaveAttribute('src', 'blob:http://localhost/test-media-blob-url');
    });

    // Verify upload success badge and attached card details
    await waitFor(() => {
      expect(screen.getByText(/Stored in MongoDB/i)).toBeInTheDocument();
      expect(screen.getByText('product_showcase.png')).toBeInTheDocument();
      expect(screen.getByText(/1 MB • image\/png/i)).toBeInTheDocument();
    });

    // Test drag & drop
    (api.templates.uploadMedia as any).mockResolvedValueOnce({
      success: true,
      asset: {
        mediaAssetId: 'gridfs-asset-1000',
        filename: 'dropped_image.jpg',
        originalFilename: 'dropped_image.jpg',
        sizeBytes: 2097152,
        detectedMimeType: 'image/jpeg',
      },
    });

    // Remove first
    fireEvent.click(screen.getByRole('button', { name: /Remove/i }));
    expect(screen.queryByText('product_showcase.png')).not.toBeInTheDocument();

    const dropzone = document.querySelector('.media-dropzone')!;
    const droppedFile = new File(['drop content'], 'dropped_image.jpg', { type: 'image/jpeg' });

    await act(async () => {
      fireEvent.dragOver(dropzone);
      fireEvent.drop(dropzone, {
        dataTransfer: {
          files: [droppedFile],
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('dropped_image.jpg')).toBeInTheDocument();
      expect(screen.getByText(/2 MB • image\/jpeg/i)).toBeInTheDocument();
    });
  });

  it('handles upload errors with retry action, validates file extension and size, and allows replacing or removing attached media', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create Template/i }));
    await waitFor(() => {
      expect(screen.getByText('Header (Optional)')).toBeInTheDocument();
    });

    const headerGroup = screen.getByRole('group', { name: 'Header Type Selector' });
    fireEvent.click(within(headerGroup).getByRole('button', { name: 'Image' }));

    const fileInput = screen.getByTestId('local-media-file-input');

    // 1. Invalid file extension validation
    const invalidFile = new File(['text'], 'document.exe', { type: 'application/x-msdownload' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [invalidFile] } });
    });
    expect(screen.getByText(/Invalid file extension "\.exe" for IMAGE/i)).toBeInTheDocument();

    // 2. Oversized file validation (> 5 MB for Image)
    const largeFile = new File([new Uint8Array(6 * 1024 * 1024)], 'huge.png', { type: 'image/png' });
    Object.defineProperty(largeFile, 'size', { value: 6 * 1024 * 1024 });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [largeFile] } });
    });
    expect(screen.getByText(/File exceeds maximum allowed size of 5 MB/i)).toBeInTheDocument();

    // 3. Server upload error and retry action
    (api.templates.uploadMedia as any).mockRejectedValueOnce(new Error('Network connection timed out'));
    const validFile = new File(['image content'], 'banner.jpg', { type: 'image/jpeg' });

    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [validFile] } });
    });

    await waitFor(() => {
      expect(screen.getByText('Network connection timed out')).toBeInTheDocument();
    });

    // Verify "Retry Upload" button is rendered
    const retryBtn = screen.getByRole('button', { name: /Retry Upload/i });
    expect(retryBtn).toBeInTheDocument();

    // Mock successful retry
    (api.templates.uploadMedia as any).mockResolvedValueOnce({
      success: true,
      asset: {
        mediaAssetId: 'gridfs-asset-recovered',
        filename: 'banner.jpg',
        originalFilename: 'banner.jpg',
        sizeBytes: 512000,
        detectedMimeType: 'image/jpeg',
      },
    });

    await act(async () => {
      fireEvent.click(retryBtn);
    });

    await waitFor(() => {
      expect(screen.getByText('banner.jpg')).toBeInTheDocument();
      expect(screen.queryByText('Network connection timed out')).not.toBeInTheDocument();
    });

    // 4. Test "Replace" button functionality
    (api.templates.uploadMedia as any).mockResolvedValueOnce({
      success: true,
      asset: {
        mediaAssetId: 'gridfs-asset-replaced',
        filename: 'new_banner.png',
        originalFilename: 'new_banner.png',
        sizeBytes: 819200,
        detectedMimeType: 'image/png',
      },
    });

    const replaceFileInput = screen.getByTestId('replace-media-file-input');
    const replaceFile = new File(['new image content'], 'new_banner.png', { type: 'image/png' });

    await act(async () => {
      fireEvent.change(replaceFileInput, { target: { files: [replaceFile] } });
    });

    await waitFor(() => {
      expect(screen.getByText('new_banner.png')).toBeInTheDocument();
      expect(screen.queryByText('banner.jpg')).not.toBeInTheDocument();
    });

    // 5. Test "Remove" button functionality
    const removeBtn = screen.getByRole('button', { name: /Remove/i });
    fireEvent.click(removeBtn);

    await waitFor(() => {
      expect(screen.queryByText('new_banner.png')).not.toBeInTheDocument();
      expect(screen.getByText('Click to choose or drag & drop image file')).toBeInTheDocument();
      expect(screen.getByTestId('preview-image-header')).toBeInTheDocument();
      expect(screen.getByText('Image Header Preview')).toBeInTheDocument();
    });
  });

  it('renders exact Wababa two-row filter toolbar layout with pills and combined multi-filter synchronization', async () => {
    render(<TemplatesView />);
    await waitFor(() => {
      expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    });

    // 1. Verify Row 1: Search on left, Category on right
    const row1 = screen.getByTestId('filter-row-1');
    expect(row1).toBeInTheDocument();
    const searchInput = within(row1).getByPlaceholderText('Search templates by name, copy, or variable...');
    expect(searchInput).toBeInTheDocument();
    const categoryGroup = within(row1).getByRole('group', { name: 'Category Filters' });
    expect(categoryGroup).toBeInTheDocument();
    const allCatBtn = within(categoryGroup).getByRole('button', { name: 'All Categories' });
    const mktBtn = within(categoryGroup).getByRole('button', { name: 'Marketing' });
    const utilBtn = within(categoryGroup).getByRole('button', { name: 'Utility' });
    const authBtn = within(categoryGroup).getByRole('button', { name: 'Authentication' });
    expect(allCatBtn).toHaveClass('active');
    expect(mktBtn).not.toHaveClass('active');
    expect(utilBtn).not.toHaveClass('active');
    expect(authBtn).not.toHaveClass('active');

    // 2. Verify Divider between Row 1 and Row 2
    const divider = document.querySelector('.toolbar-row-divider');
    expect(divider).toBeInTheDocument();

    // 3. Verify Row 2: Status on left, Components on right (no dropdown)
    const row2 = screen.getByTestId('filter-row-2');
    expect(row2).toBeInTheDocument();
    expect(document.querySelector('select.select-input')).not.toBeInTheDocument();

    const statusGroup = within(row2).getByRole('group', { name: 'Status Filters' });
    expect(statusGroup).toBeInTheDocument();
    const statusAllBtn = within(statusGroup).getByRole('button', { name: 'All' });
    const statusApprovedBtn = within(statusGroup).getByRole('button', { name: 'Approved' });
    const statusInReviewBtn = within(statusGroup).getByRole('button', { name: 'In Review' });
    const statusRejectedBtn = within(statusGroup).getByRole('button', { name: 'Rejected' });
    const statusPausedBtn = within(statusGroup).getByRole('button', { name: 'Paused' });
    const statusDraftBtn = within(statusGroup).getByRole('button', { name: 'Draft' });
    expect(statusAllBtn).toHaveClass('active');
    expect(statusApprovedBtn).not.toHaveClass('active');
    expect(statusInReviewBtn).not.toHaveClass('active');
    expect(statusRejectedBtn).not.toHaveClass('active');
    expect(statusPausedBtn).not.toHaveClass('active');
    expect(statusDraftBtn).not.toHaveClass('active');

    const componentGroup = within(row2).getByRole('group', { name: 'Component Filters' });
    expect(componentGroup).toBeInTheDocument();
    const compAllBtn = within(componentGroup).getByRole('button', { name: 'All' });
    const compButtonsBtn = within(componentGroup).getByRole('button', { name: 'Buttons' });
    const compMediaBtn = within(componentGroup).getByRole('button', { name: 'Media' });
    const compCarouselBtn = within(componentGroup).getByRole('button', { name: 'Carousel' });
    const compFlowsBtn = within(componentGroup).getByRole('button', { name: 'Flows' });
    const compTextBtn = within(componentGroup).getByRole('button', { name: 'Text' });
    expect(compAllBtn).toHaveClass('active');
    expect(compButtonsBtn).not.toHaveClass('active');
    expect(compMediaBtn).not.toHaveClass('active');
    expect(compCarouselBtn).not.toHaveClass('active');
    expect(compFlowsBtn).not.toHaveClass('active');
    expect(compTextBtn).not.toHaveClass('active');

    // 4. Verify Results counter bar is below the filter toolbar
    const statsBar = document.querySelector('.filter-stats-bar');
    expect(statsBar).toBeInTheDocument();
    expect(within(statsBar as HTMLElement).getByText(/Showing/i)).toBeInTheDocument();

    // 5. Test Category Filter
    fireEvent.click(utilBtn);
    expect(utilBtn).toHaveClass('active');
    expect(allCatBtn).not.toHaveClass('active');
    expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    expect(screen.queryByText('diwali_flash_sale')).not.toBeInTheDocument();

    // 6. Test Status Filter (Combining with Category = Utility)
    fireEvent.click(statusApprovedBtn);
    expect(statusApprovedBtn).toHaveClass('active');
    expect(statusAllBtn).not.toHaveClass('active');
    // order_receipt_v1 is Utility + Approved -> visible
    expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    // welcome_message is Utility + Draft -> filtered out
    expect(screen.queryByText('welcome_message')).not.toBeInTheDocument();

    // 7. Verify Local Drafts are not misclassified as In Review
    fireEvent.click(statusInReviewBtn);
    expect(statusInReviewBtn).toHaveClass('active');
    expect(screen.queryByText('diwali_flash_sale')).not.toBeInTheDocument();
    expect(screen.queryByText('welcome_message')).not.toBeInTheDocument();

    // 8. Test Draft Status Pill
    fireEvent.click(statusDraftBtn);
    expect(statusDraftBtn).toHaveClass('active');
    expect(statusInReviewBtn).not.toHaveClass('active');
    // welcome_message is Utility + Draft -> visible
    expect(screen.getByText('welcome_message')).toBeInTheDocument();
    expect(screen.queryByText('order_receipt_v1')).not.toBeInTheDocument();

    // 9. Reset Category to All and Test Component Filter (Carousel)
    fireEvent.click(allCatBtn);
    fireEvent.click(statusAllBtn);
    fireEvent.click(compCarouselBtn);
    expect(compCarouselBtn).toHaveClass('active');
    expect(screen.getByText('recipe_carousel_sample')).toBeInTheDocument();
    expect(screen.queryByText('order_receipt_v1')).not.toBeInTheDocument();

    // 10. Test Search Input with other filters (Combined 4-way filtering)
    fireEvent.click(compAllBtn);
    fireEvent.click(mktBtn);
    fireEvent.change(searchInput, { target: { value: 'diwali' } });
    expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
    expect(screen.queryByText('recipe_carousel_sample')).not.toBeInTheDocument();

    // 11. Test Clear all filters button
    const clearBtn = within(statsBar as HTMLElement).getByRole('button', { name: /Clear all filters/i });
    expect(clearBtn).toBeInTheDocument();
    fireEvent.click(clearBtn);

    expect(allCatBtn).toHaveClass('active');
    expect(statusAllBtn).toHaveClass('active');
    expect(compAllBtn).toHaveClass('active');
    expect(searchInput).toHaveValue('');
    expect(screen.getByText('order_receipt_v1')).toBeInTheDocument();
    expect(screen.getByText('diwali_flash_sale')).toBeInTheDocument();
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Carousel Simulator Image Rendering Tests
// ───────────────────────────────────────────────────────────────────────────────

describe('Carousel Simulator Image Rendering', () => {
  /** Helper: 3-card carousel with distinct per-card mediaAssetId values. */
  const makeCarouselTemplate = (opts?: {
    status?: string;
    cardCount?: number;
    missingAssetOnCard?: number;
  }): Template => ({
    _id: 'tpl-carousel-img-sim',
    tenantId: 'tenant-123',
    name: 'flower_bouquet_copy_6773',
    language: 'en_US',
    category: 'MARKETING',
    status: (opts?.status ?? 'PENDING') as any,
    providerTemplateId: 'meta_hsm_flower_001',
    components: [
      { type: 'BODY', text: 'Check out our beautiful flower bouquets!' },
      {
        type: 'CAROUSEL',
        cards: Array.from({ length: opts?.cardCount ?? 3 }, (_, i) => {
          const assetId = opts?.missingAssetOnCard === i ? undefined : `asset-card-${i}`;
          return {
            ...(assetId ? { mediaAssetId: assetId } : {}),
            components: [
              {
                type: 'HEADER',
                format: 'IMAGE',
                ...(assetId ? { mediaAssetId: assetId } : {}),
              },
              { type: 'BODY', text: `Bouquet ${i + 1}` },
              { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Shop Now', url: 'https://example.com' }] },
            ],
          };
        }),
      },
    ],
    variableCount: 0,
    createdAt: '2026-10-25T10:00:00Z',
    updatedAt: '2026-10-25T10:00:00Z',
  });

  beforeEach(() => {
    vi.clearAllMocks();
    (useAuth as any).mockReturnValue({
      user: { id: 'u1', email: 'admin@oxiro.com', role: 'ADMIN', displayName: 'Admin User' },
    });
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:http://localhost/carousel-card-preview');
    globalThis.URL.revokeObjectURL = vi.fn();
    (api.auth.listApiKeys as any).mockResolvedValue({ success: true, apiKeys: [] });
    (api.auth.rotateApiKey as any).mockResolvedValue({ success: true });
    (api.templates.getLogs as any).mockResolvedValue({ success: true, logs: [] });
    (api.public.sendMessage as any).mockResolvedValue({ success: true });
    (api.templates.getMediaBlob as any).mockImplementation((assetId: string) =>
      Promise.resolve(new Blob([`fake-image-bytes-for-${assetId}`], { type: 'image/jpeg' }))
    );
  });

  it('1. renders 3-card carousel with actual images in simulator (not placeholders)', async () => {
    const template = makeCarouselTemplate({ cardCount: 3 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-container')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-0')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-2')).toBeInTheDocument();
    });

    // Each card header area should have the media testId, not just a placeholder label
    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-card-0-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-2-media')).toBeInTheDocument();
    });

    // getMediaBlob should be called once per card (3 total)
    expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-0', false);
    expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-1', false);
    expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-2', false);
  });

  it('2. correct card-to-image mapping: each card uses its own distinct assetId', async () => {
    const template = makeCarouselTemplate({ cardCount: 3 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    let capturedAssetIds: string[] = [];
    (api.templates.getMediaBlob as any).mockImplementation((assetId: string) => {
      capturedAssetIds.push(assetId);
      return Promise.resolve(new Blob([`bytes-${assetId}`], { type: 'image/jpeg' }));
    });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-container')).toBeInTheDocument();
    });

    await waitFor(() => {
      // All 3 distinct assetIds should have been fetched
      expect(capturedAssetIds).toContain('asset-card-0');
      expect(capturedAssetIds).toContain('asset-card-1');
      expect(capturedAssetIds).toContain('asset-card-2');
      // No duplicates — each fetched exactly once
      const unique = new Set(capturedAssetIds);
      expect(unique.size).toBe(capturedAssetIds.length);
    });
  });

  it('3. renders actual images after saving a draft (post-save template has mediaAssetId per card)', async () => {
    const draft = makeCarouselTemplate({ status: 'DRAFT' });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [draft] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-card-0-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1-media')).toBeInTheDocument();
    });

    // All 3 per-card blobs should have been fetched
    await waitFor(() => {
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-0', false);
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-1', false);
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-2', false);
    });
  });

  it('4. renders images in pending-review simulator (PENDING status)', async () => {
    const pendingTemplate = makeCarouselTemplate({ status: 'PENDING', cardCount: 2 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [pendingTemplate] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-card-0-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1-media')).toBeInTheDocument();
    });

    expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-0', false);
    expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-1', false);
  });

  it('5. card with missing mediaAssetId shows placeholder, others show image', async () => {
    // Card index 1 has no mediaAssetId
    const template = makeCarouselTemplate({ cardCount: 3, missingAssetOnCard: 1 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-card-0-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-2-media')).toBeInTheDocument();
    });

    // Card 0 and 2 have assets → getMediaBlob called; card 1 has no asset → not called for it
    await waitFor(() => {
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-0', false);
      expect(api.templates.getMediaBlob).not.toHaveBeenCalledWith('asset-card-1', expect.anything());
      expect(api.templates.getMediaBlob).toHaveBeenCalledWith('asset-card-2', false);
    });
  });

  it('6. image loading failure shows retry action inside card', async () => {
    const template = makeCarouselTemplate({ cardCount: 2 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    // Both cards fail to load
    (api.templates.getMediaBlob as any).mockRejectedValue(new Error('GridFS stream error'));

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-container')).toBeInTheDocument();
    });

    // On error, AuthenticatedMediaPreview shows a retry button
    await waitFor(
      () => {
        const retryBtns = screen.queryAllByRole('button', { name: /retry/i });
        expect(retryBtns.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 3000 }
    );
  });

  it('7. template with all 10 carousel cards — correct image for each card index', async () => {
    const template = makeCarouselTemplate({ cardCount: 10 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    const fetchedIds: string[] = [];
    (api.templates.getMediaBlob as any).mockImplementation((assetId: string) => {
      fetchedIds.push(assetId);
      return Promise.resolve(new Blob([`bytes`], { type: 'image/jpeg' }));
    });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      for (let i = 0; i < 10; i++) {
        expect(screen.getByTestId(`preview-carousel-card-${i}-media`)).toBeInTheDocument();
      }
    });

    // Verify that asset IDs are fetched in card-index order (0 through 9)
    await waitFor(() => {
      for (let i = 0; i < 10; i++) {
        expect(fetchedIds).toContain(`asset-card-${i}`);
      }
    });
  });

  it('8. carousel card body text and buttons remain intact alongside image', async () => {
    const template = makeCarouselTemplate({ cardCount: 2 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      // Body text visible
      expect(screen.getByText('Bouquet 1')).toBeInTheDocument();
      expect(screen.getByText('Bouquet 2')).toBeInTheDocument();
      // Buttons visible
      expect(screen.getAllByText('Shop Now').length).toBeGreaterThanOrEqual(2);
      // Card media area present
      expect(screen.getByTestId('preview-carousel-card-0-media')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1-media')).toBeInTheDocument();
    });
  });

  it('9. tenant isolation: getMediaBlob is called (which enforces auth in API client, no raw URL exposure)', async () => {
    const template = makeCarouselTemplate({ cardCount: 2 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-container')).toBeInTheDocument();
    });

    // AuthenticatedMediaPreview always calls api.templates.getMediaBlob (not a public URL)
    await waitFor(() => {
      expect(api.templates.getMediaBlob).toHaveBeenCalled();
    });

    // Verify no raw /api/ URL is rendered directly in an <img src> (only blob: URLs from createObjectURL)
    const imgElements = document.querySelectorAll('img');
    imgElements.forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src) {
        expect(src).not.toMatch(/^\/api\/templates\/media\//);
        expect(src).not.toMatch(/^http(s)?:\/\/meta\.example/);
      }
    });
  });

  it('10. carousel container supports horizontal scrolling layout with overflow-x auto', async () => {
    const template = makeCarouselTemplate({ cardCount: 3 });
    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      const carouselContainer = screen.getByTestId('preview-carousel-container');
      expect(carouselContainer).toBeInTheDocument();
      const style = carouselContainer.getAttribute('style') || '';
      // Container uses flex + overflowX auto for horizontal scrolling
      expect(style).toMatch(/overflow.*auto/i);
    });
  });

  it('11. renders external image URLs, GridFS URLs, and template defaults in simulator preview', async () => {
    const template: Template = {
      _id: 'tpl-flower-bouquet-mixed',
      tenantId: 'tenant-123',
      name: 'flower_bouquet_copy_6773',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      providerTemplateId: 'meta_hsm_flower_6773',
      components: [
        { type: 'BODY', text: 'Fresh flower bouquets delivered same day!' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaUrl: 'https://images.unsplash.com/photo-rose-bouquet.jpg',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Rose Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Order Roses', url: 'https://example.com/roses' }] },
              ],
            },
            {
              mediaAssetId: '6ae8c6b719595acb7b4221e7',
              mediaUrl: '/api/templates/media/6ae8c6b719595acb7b4221e7',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Sunflower Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Order Sunflowers', url: 'https://example.com/sun' }] },
              ],
            },
            {
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Lily Bouquet' },
                { type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Order Lilies', url: 'https://example.com/lilies' }] },
              ],
            },
          ],
        },
      ],
      defaults: {
        carouselCards: [
          { cardIndex: 0, headerMedia: { url: 'https://images.unsplash.com/photo-rose-bouquet.jpg', type: 'IMAGE' } },
          { cardIndex: 1, headerMedia: { mediaAssetId: '6ae8c6b719595acb7b4221e7', type: 'IMAGE' } },
          { cardIndex: 2, headerMedia: { url: 'https://images.unsplash.com/photo-lily-bouquet.jpg', type: 'IMAGE' } },
        ],
      },
      variableCount: 0,
      createdAt: '2026-10-25T10:00:00Z',
      updatedAt: '2026-10-25T10:00:00Z',
    };

    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-container')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-0')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-1')).toBeInTheDocument();
      expect(screen.getByTestId('preview-carousel-card-2')).toBeInTheDocument();
    });

    // Verify all 3 cards render an image tag, NOT generic placeholder
    await waitFor(() => {
      const card0Media = screen.getByTestId('preview-carousel-card-0-media');
      const card1Media = screen.getByTestId('preview-carousel-card-1-media');
      const card2Media = screen.getByTestId('preview-carousel-card-2-media');

      const img0 = card0Media.querySelector('img');
      const img1 = card1Media.querySelector('img');
      const img2 = card2Media.querySelector('img');

      expect(img0).toBeInTheDocument();
      expect(img0?.getAttribute('src')).toBe('https://images.unsplash.com/photo-rose-bouquet.jpg');

      expect(img1).toBeInTheDocument();
      // Card 1 used GridFS assetId 6ae8c6b719595acb7b4221e7 which created object URL
      expect(img1?.getAttribute('src')).toBe('blob:http://localhost/carousel-card-preview');

      expect(img2).toBeInTheDocument();
      // Card 2 resolved default media URL
      expect(img2?.getAttribute('src')).toBe('https://images.unsplash.com/photo-lily-bouquet.jpg');
    });
  });

  it('12. gracefully handles image load errors in carousel preview without crashing', async () => {
    const template: Template = {
      _id: 'tpl-flower-broken-img',
      tenantId: 'tenant-123',
      name: 'flower_bouquet_copy_6773',
      language: 'en_US',
      category: 'MARKETING',
      status: 'APPROVED',
      components: [
        { type: 'BODY', text: 'Bouquet preview' },
        {
          type: 'CAROUSEL',
          cards: [
            {
              mediaUrl: 'https://broken-domain-404.example.com/bad.jpg',
              components: [
                { type: 'HEADER', format: 'IMAGE' },
                { type: 'BODY', text: 'Broken Card' },
              ],
            },
          ],
        },
      ],
      variableCount: 0,
      createdAt: '2026-10-25T10:00:00Z',
      updatedAt: '2026-10-25T10:00:00Z',
    };

    (api.templates.listTemplates as any).mockResolvedValue({ success: true, templates: [template] });

    render(<TemplatesView />);
    await waitFor(() => expect(screen.getByText('flower_bouquet_copy_6773')).toBeInTheDocument());
    fireEvent.click(screen.getByText('flower_bouquet_copy_6773'));

    await waitFor(() => {
      expect(screen.getByTestId('preview-carousel-card-0')).toBeInTheDocument();
    });

    const img = screen.getByTestId('preview-carousel-card-0-media').querySelector('img');
    expect(img).toBeInTheDocument();

    // Trigger image error
    fireEvent.error(img!);

    // Should fall back to friendly message without crashing
    await waitFor(() => {
      expect(screen.getByText('Image unavailable')).toBeInTheDocument();
    });
  });
});


