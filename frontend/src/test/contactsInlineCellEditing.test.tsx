import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ContactsView } from '../components/contacts/ContactsView';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: {
    contacts: {
      listContacts: vi.fn(),
      getTags: vi.fn(),
      getDuplicates: vi.fn(),
      bulkOperation: vi.fn(),
      deleteContact: vi.fn(),
      updateContact: vi.fn(),
      createContact: vi.fn(),
      importContactsCsv: vi.fn(),
      getGoogleSyncStatus: vi.fn(),
      syncGoogleContacts: vi.fn(),
      exportContactsCsv: vi.fn(),
    },
    inbox: {
      listAgents: vi.fn(),
    },
  },
}));

describe('Contacts & Leads Spreadsheet-Style Inline Cell Editing Suite', () => {
  const mockContacts = [
    {
      _id: 'c1',
      name: 'Wababa Tech',
      phone: '+919081105349',
      stage: 'CONTACTED',
      status: 'ACTIVE',
      optedOut: false,
      tags: ['new lead', 'tech'],
      expectedBusiness: 50000,
      assignedAgentId: { _id: 'a1', displayName: 'Prinsi Patel', email: 'prinsi@example.com' },
      createdAt: '2026-03-01T10:00:00Z',
    },
    {
      _id: 'c2',
      name: 'Rapid Health',
      phone: '+919274792764',
      stage: 'NEW_LEAD',
      status: 'ACTIVE',
      optedOut: false,
      tags: ['new lead'],
      expectedBusiness: 20000,
      assignedAgentId: null,
      createdAt: '2026-03-02T10:00:00Z',
    },
  ];

  const mockTags = [
    { name: 'new lead', count: 80 },
    { name: 'tech', count: 15 },
    { name: 'vip', count: 10 },
  ];

  const mockAgents = [
    { _id: 'a1', displayName: 'Prinsi Patel', email: 'prinsi@example.com' },
    { _id: 'a2', displayName: 'Aarav Shah', email: 'aarav@example.com' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    (api.contacts.listContacts as any).mockResolvedValue({
      success: true,
      contacts: mockContacts,
      total: 2,
      page: 1,
      limit: 100,
      totalPages: 1,
    });
    (api.contacts.getTags as any).mockResolvedValue({ success: true, tags: mockTags });
    (api.inbox.listAgents as any).mockResolvedValue({ success: true, agents: mockAgents });
    (api.contacts.getDuplicates as any).mockResolvedValue({ success: true, duplicateGroups: [] });
  });

  it('renders contacts table cells normally without editing state', async () => {
    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    expect(nameCell).toBeInTheDocument();
    expect(nameCell.classList.contains('is-editing')).toBe(false);
  });

  it('single click on cell does NOT enter edit mode', async () => {
    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    fireEvent.click(nameCell);

    // Should still not be editing
    expect(screen.queryByTestId('inline-input-name-c1')).not.toBeInTheDocument();
  });

  it('double click on Name cell enters edit mode and renders input with current name', async () => {
    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    fireEvent.doubleClick(nameCell);

    const input = await screen.findByTestId('inline-input-name-c1');
    expect(input).toBeInTheDocument();
    expect((input as HTMLInputElement).value).toBe('Wababa Tech');
  });

  it('pressing Escape cancels edit mode and restores original value without API call', async () => {
    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    fireEvent.doubleClick(nameCell);

    const input = await screen.findByTestId('inline-input-name-c1');
    fireEvent.change(input, { target: { value: 'Something Else' } });
    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByTestId('inline-input-name-c1')).not.toBeInTheDocument();
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    expect(api.contacts.updateContact).not.toHaveBeenCalled();
  });

  it('pressing Enter saves valid name edit through API and updates cell upon server confirmation', async () => {
    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[0], name: 'Wababa Technologies Global' },
    });

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    fireEvent.doubleClick(nameCell);

    const input = await screen.findByTestId('inline-input-name-c1');
    fireEvent.change(input, { target: { value: 'Wababa Technologies Global' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c1', {
        name: 'Wababa Technologies Global',
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Wababa Technologies Global')).toBeInTheDocument();
      expect(screen.queryByTestId('inline-input-name-c1')).not.toBeInTheDocument();
    });
  });

  it('blur commits changes when clicking outside the input', async () => {
    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[0], name: 'Wababa Auto Blurring' },
    });

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    fireEvent.doubleClick(nameCell);

    const input = await screen.findByTestId('inline-input-name-c1');
    fireEvent.change(input, { target: { value: 'Wababa Auto Blurring' } });
    fireEvent.blur(input);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c1', {
        name: 'Wababa Auto Blurring',
      });
    });
  });

  it('handles server failure gracefully: retains original value and does not optimistically save', async () => {
    (api.contacts.updateContact as any).mockRejectedValue(new Error('Network error 500'));

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    const nameCell = screen.getByTestId('cell-name-c1');
    fireEvent.doubleClick(nameCell);

    const input = await screen.findByTestId('inline-input-name-c1');
    fireEvent.change(input, { target: { value: 'Failed Name Change' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalled();
    });

    // Error toast should appear
    await waitFor(() => {
      expect(screen.getByText('Network error 500')).toBeInTheDocument();
    });

    // The contact in the background table state was not permanently changed
    // When cancelling the failed edit, original value is restored
    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' });
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });
  });

  it('supports double click phone editing with country code and phone normalization', async () => {
    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[0], phone: '+919998887776' },
    });

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByTestId('cell-phone-c1')).toBeInTheDocument();
    });

    const phoneCell = screen.getByTestId('cell-phone-c1');
    fireEvent.doubleClick(phoneCell);

    const phoneInput = await screen.findByTestId('inline-input-phone-c1');
    expect(phoneInput).toBeInTheDocument();

    fireEvent.change(phoneInput, { target: { value: '9998887776' } });
    fireEvent.keyDown(phoneInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c1', {
        phone: '919998887776',
      });
    });
  });

  it('rejects phone with invalid length (< 7 digits) and shows error tooltip without saving', async () => {
    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByTestId('cell-phone-c1')).toBeInTheDocument();
    });

    const phoneCell = screen.getByTestId('cell-phone-c1');
    fireEvent.doubleClick(phoneCell);

    const phoneInput = await screen.findByTestId('inline-input-phone-c1');
    fireEvent.change(phoneInput, { target: { value: '123' } });
    fireEvent.keyDown(phoneInput, { key: 'Enter', code: 'Enter' });

    // Should show error and NOT call API
    await waitFor(() => {
      expect(screen.getByText('Phone must be 7-15 digits')).toBeInTheDocument();
    });
    expect(api.contacts.updateContact).not.toHaveBeenCalled();
  });

  it('supports double click tag editing with tag chips and quick add', async () => {
    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[0], tags: ['new lead', 'tech', 'vip'] },
    });

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByTestId('cell-tags-c1')).toBeInTheDocument();
    });

    const tagsCell = screen.getByTestId('cell-tags-c1');
    fireEvent.doubleClick(tagsCell);

    const tagInput = await screen.findByTestId('inline-input-tags-c1');
    expect(tagInput).toBeInTheDocument();

    // Type new tag 'vip' and press Enter to add chip
    fireEvent.change(tagInput, { target: { value: 'vip' } });
    fireEvent.keyDown(tagInput, { key: 'Enter', code: 'Enter' });

    // Wait for the new tag chip 'vip' to appear in the DOM
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Remove tag vip/i })).toBeInTheDocument();
    });

    // Save tags via the inline check button
    const saveTagsBtn = screen.getByTestId('btn-save-tags-c1');
    fireEvent.click(saveTagsBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c1', {
        tags: ['new lead', 'tech', 'vip'],
      });
    });
  });

  it('supports inline Stage change and updates server state', async () => {
    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[0], stage: 'CLIENT' },
    });

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByTestId('cell-stage-c1')).toBeInTheDocument();
    });

    const stageSelect = screen.getByTestId('cell-stage-c1').querySelector('select') as HTMLSelectElement;
    expect(stageSelect).toBeInTheDocument();

    fireEvent.change(stageSelect, { target: { value: 'CLIENT' } });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c1', {
        stage: 'CLIENT',
      });
    });
  });

  it('supports inline Assigned To change and updates server state', async () => {
    (api.contacts.updateContact as any).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[1], assignedAgentId: { _id: 'a2', displayName: 'Aarav Shah', email: 'aarav@example.com' } },
    });

    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByTestId('cell-assignedAgentId-c2')).toBeInTheDocument();
    });

    const assignedCell = screen.getByTestId('cell-assignedAgentId-c2');
    fireEvent.doubleClick(assignedCell);

    const agentSelect = await screen.findByTestId('inline-select-assigned-c2');
    expect(agentSelect).toBeInTheDocument();

    fireEvent.change(agentSelect, { target: { value: 'a2' } });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c2', {
        assignedAgentId: 'a2',
      });
    });
  });

  it('only one cell can be in edit mode at a time across the entire table', async () => {
    render(<ContactsView />);
    await waitFor(() => {
      expect(screen.getByText('Wababa Tech')).toBeInTheDocument();
    });

    // Double-click Name on c1
    const nameCellC1 = screen.getByTestId('cell-name-c1');
    fireEvent.doubleClick(nameCellC1);

    expect(await screen.findByTestId('inline-input-name-c1')).toBeInTheDocument();

    // Double-click Phone on c2
    const phoneCellC2 = screen.getByTestId('cell-phone-c2');
    fireEvent.doubleClick(phoneCellC2);

    expect(await screen.findByTestId('inline-input-phone-c2')).toBeInTheDocument();
    // Name on c1 should no longer be in edit mode
    expect(screen.queryByTestId('inline-input-name-c1')).not.toBeInTheDocument();
  });
});
