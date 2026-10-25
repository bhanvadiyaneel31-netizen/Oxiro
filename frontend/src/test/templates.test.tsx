import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TemplatesView } from '../components/templates/TemplatesView';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { Template } from '../types';

// Mock client and AuthContext
vi.mock('../api/client', () => ({
  api: {
    templates: {
      listTemplates: vi.fn(),
      getTemplate: vi.fn(),
      createTemplate: vi.fn(),
      validateDraft: vi.fn(),
      syncTemplates: vi.fn(),
      submitForReview: vi.fn(),
      getSubmissionStatus: vi.fn(),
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

    const searchInput = screen.getByPlaceholderText(/Search templates by name or content/i);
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
});
