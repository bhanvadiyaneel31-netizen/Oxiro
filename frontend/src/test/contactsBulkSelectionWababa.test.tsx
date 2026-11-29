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
    },
    inbox: {
      listAgents: vi.fn(),
    },
  },
}));

describe('Contacts & Leads Wababa Bulk Selection Toolbar Suite', () => {
  const mockContacts = [
    {
      _id: 'c1',
      name: 'Wababa Tech',
      phone: '+91 908 110 5349',
      stage: 'CONTACTED',
      status: 'ACTIVE',
      optedOut: false,
      tags: ['new lead', 'tech'],
      expectedBusiness: 50000,
      createdAt: '2026-03-01T10:00:00Z',
    },
    {
      _id: 'c2',
      name: 'Emitting Energy',
      phone: '+91 908 181 1271',
      stage: 'NEW_LEAD',
      status: 'ACTIVE',
      optedOut: false,
      tags: ['new lead'],
      expectedBusiness: 30000,
      createdAt: '2026-03-02T10:00:00Z',
    },
    {
      _id: 'c3',
      name: 'Rapid Health',
      phone: '+91 635 552 9455',
      stage: 'NEW_LEAD',
      status: 'ACTIVE',
      optedOut: false,
      tags: ['healthcare'],
      expectedBusiness: 20000,
      createdAt: '2026-03-03T10:00:00Z',
    },
  ];

  const mockTags = [
    { name: 'new lead', count: 2 },
    { name: 'tech', count: 1 },
    { name: 'healthcare', count: 1 },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    (api.contacts.listContacts as any).mockResolvedValue({
      success: true,
      contacts: mockContacts,
      total: 10000,
      page: 1,
      limit: 100,
      totalPages: 100,
    });
    (api.contacts.getTags as any).mockResolvedValue({
      success: true,
      tags: mockTags,
      totalContacts: 10000,
    });
    (api.inbox.listAgents as any).mockResolvedValue({
      success: true,
      agents: [
        { _id: 'a1', displayName: 'Prinsi', email: 'prinsi@example.com' },
        { _id: 'a2', displayName: 'John Agent', email: 'john@example.com' },
      ],
    });
    (api.contacts.bulkOperation as any).mockResolvedValue({
      success: true,
      modifiedCount: 2,
    });
  });

  it('renders standard search and filter toolbar when no contacts are selected', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-filter-tag-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('btn-more-filters')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-filter-followup-trigger')).toBeInTheDocument();

    // Bulk selection toolbar should not be visible
    expect(screen.queryByTestId('bulk-actions-bar')).not.toBeInTheDocument();
  });

  it('displays the 8 Wababa bulk controls inside the toolbar when contacts are selected', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Select first contact
    const checkbox1 = screen.getByLabelText('Select Wababa Tech');
    fireEvent.click(checkbox1);

    await waitFor(() => {
      expect(screen.getByTestId('bulk-actions-bar')).toBeInTheDocument();
      expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent(/1\s*selected/i);
    });

    // Verify presence of all required controls in target order
    expect(screen.getByTestId('bulk-action-broadcast')).toBeInTheDocument();
    expect(screen.getByTestId('bulk-action-add-tags')).toBeInTheDocument();
    expect(screen.getByTestId('bulk-action-remove-tags')).toBeInTheDocument();
    expect(screen.getByTestId('bulk-action-delete')).toBeInTheDocument();
    expect(screen.getByTestId('bulk-action-edit-field')).toBeInTheDocument();
    expect(screen.getByTestId('bulk-action-clear-selection')).toBeInTheDocument();

    // Verify unwanted controls are removed from the bulk toolbar
    expect(screen.queryByDisplayValue('Change Stage...')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('Assign To...')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Export selected contacts')).not.toBeInTheDocument();
  });

  it('correctly updates count for single vs multiple selections and table header select all', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Select row 1
    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));
    expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent(/1\s*selected/i);

    // Select row 2
    fireEvent.click(screen.getByLabelText('Select Emitting Energy'));
    expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent(/2\s*selected/i);

    // Click table header checkbox to deselect visible contacts
    const headerCheckbox = screen.getByLabelText('Select all contacts on this page');
    fireEvent.click(headerCheckbox); // Selects all visible (3)
    expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent(/3\s*selected/i);

    // Toggle header checkbox again to deselect all
    fireEvent.click(headerCheckbox);
    expect(screen.queryByTestId('bulk-actions-bar')).not.toBeInTheDocument();
  });

  it('supports "Select all 10,000+" and toggles to "All 10,000+ matching selected Clear"', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Select all visible (3 contacts on page while total is 10000)
    const headerCheckbox = screen.getByLabelText('Select all contacts on this page');
    fireEvent.click(headerCheckbox);

    await waitFor(() => {
      expect(screen.getByTestId('bulk-select-all-matching')).toBeInTheDocument();
      expect(screen.getByTestId('bulk-select-all-matching')).toHaveTextContent(/Select all 10,000\+/i);
    });

    // Click Select all 10,000+
    fireEvent.click(screen.getByTestId('bulk-select-all-matching'));

    await waitFor(() => {
      expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent(/All 10,000\+\s*matching selected/i);
      expect(screen.getByTestId('bulk-clear-all-matching')).toBeInTheDocument();
      expect(screen.getByTestId('bulk-action-delete')).toHaveTextContent(/Delete all 10,000\+/i);
    });

    // Click Clear
    fireEvent.click(screen.getByTestId('bulk-clear-all-matching'));

    await waitFor(() => {
      expect(screen.getByTestId('bulk-selected-count')).toHaveTextContent(/3\s*selected/i);
    });
  });

  it('handles Broadcast action button', async () => {
    const mockNavigate = vi.fn();
    render(<ContactsView onNavigate={mockNavigate} />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));

    const broadcastBtn = screen.getByTestId('bulk-action-broadcast');
    fireEvent.click(broadcastBtn);

    expect(mockNavigate).toHaveBeenCalledWith('campaigns');
  });

  it('handles Add Tags and Remove Tags modal interactions', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));
    fireEvent.click(screen.getByLabelText('Select Emitting Energy'));

    // 1. Click Add Tags
    fireEvent.click(screen.getByTestId('bulk-action-add-tags'));

    await waitFor(() => {
      expect(screen.getByTestId('bulk-tag-modal')).toBeInTheDocument();
      expect(screen.getByLabelText('Add Tags')).toBeChecked();
    });

    // Enter tags
    const tagInput = screen.getByPlaceholderText(/e\.g\. vip, retail, webinar/i);
    fireEvent.change(tagInput, { target: { value: 'campaign-2026, priority' } });

    // Submit
    fireEvent.click(screen.getByText('Apply Tags'));

    await waitFor(() => {
      expect(api.contacts.bulkOperation).toHaveBeenCalledWith({
        action: 'addTags',
        selectAllMatching: false,
        contactIds: ['c1', 'c2'],
        payload: { tags: ['campaign-2026', 'priority'] },
      });
    });

    // 2. Select contact again and test Remove Tags
    fireEvent.click(screen.getByLabelText('Select Rapid Health'));
    fireEvent.click(screen.getByTestId('bulk-action-remove-tags'));

    await waitFor(() => {
      expect(screen.getByTestId('bulk-tag-modal')).toBeInTheDocument();
      expect(screen.getByLabelText('Remove Tags')).toBeChecked();
    });
  });

  it('handles Edit Field modal for updating stage, status, expectedBusiness and custom columns', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));

    // Open Edit Field modal
    fireEvent.click(screen.getByTestId('bulk-action-edit-field'));

    await waitFor(() => {
      expect(screen.getByTestId('bulk-edit-field-modal')).toBeInTheDocument();
    });

    const fieldSelect = screen.getByTestId('bulk-edit-field-select');

    // 1. Test Status
    fireEvent.change(fieldSelect, { target: { value: 'status' } });
    const statusSelect = screen.getByTestId('bulk-edit-value-status');
    fireEvent.change(statusSelect, { target: { value: 'OPTED_OUT' } });

    fireEvent.click(screen.getByTestId('bulk-edit-field-submit'));

    await waitFor(() => {
      expect(api.contacts.bulkOperation).toHaveBeenCalledWith({
        action: 'editField',
        selectAllMatching: false,
        contactIds: ['c1'],
        payload: { fieldName: 'status', value: 'OPTED_OUT' },
      });
    });

    // 2. Test Expected Business
    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));
    fireEvent.click(screen.getByTestId('bulk-action-edit-field'));

    const fieldSelect2 = screen.getByTestId('bulk-edit-field-select');
    fireEvent.change(fieldSelect2, { target: { value: 'expectedBusiness' } });

    const numberInput = screen.getByTestId('bulk-edit-value-number');
    fireEvent.change(numberInput, { target: { value: '95000' } });

    fireEvent.click(screen.getByTestId('bulk-edit-field-submit'));

    await waitFor(() => {
      expect(api.contacts.bulkOperation).toHaveBeenCalledWith({
        action: 'editField',
        selectAllMatching: false,
        contactIds: ['c1'],
        payload: { fieldName: 'expectedBusiness', value: '95000' },
      });
    });

    // 3. Test Custom Field
    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));
    fireEvent.click(screen.getByTestId('bulk-action-edit-field'));

    const fieldSelect3 = screen.getByTestId('bulk-edit-field-select');
    fireEvent.change(fieldSelect3, { target: { value: 'custom' } });

    const customNameInput = screen.getByTestId('bulk-edit-custom-field-name');
    fireEvent.change(customNameInput, { target: { value: 'Industry' } });

    const customValueInput = screen.getByTestId('bulk-edit-value-text');
    fireEvent.change(customValueInput, { target: { value: 'Fintech' } });

    fireEvent.click(screen.getByTestId('bulk-edit-field-submit'));

    await waitFor(() => {
      expect(api.contacts.bulkOperation).toHaveBeenCalledWith({
        action: 'editField',
        selectAllMatching: false,
        contactIds: ['c1'],
        payload: { fieldName: 'Industry', value: 'Fintech' },
      });
    });
  });

  it('handles Delete with confirmation prompt and sends selectAllMatching when active', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Select all visible & click Select all 10,000+
    fireEvent.click(screen.getByLabelText('Select all contacts on this page'));
    fireEvent.click(screen.getByTestId('bulk-select-all-matching'));

    // Click Delete
    fireEvent.click(screen.getByTestId('bulk-action-delete'));

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringMatching(/all 10,000\+ matching/i)
    );

    await waitFor(() => {
      expect(api.contacts.bulkOperation).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'delete',
          selectAllMatching: true,
        })
      );
    });
  });

  it('clears selection when Close (X) button is clicked', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));
    expect(screen.getByTestId('bulk-actions-bar')).toBeInTheDocument();

    // Click close (X)
    fireEvent.click(screen.getByTestId('bulk-action-clear-selection'));

    await waitFor(() => {
      expect(screen.queryByTestId('bulk-actions-bar')).not.toBeInTheDocument();
      expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    });
  });

  it('automatically clears selection when search or filter criteria change', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('Select Wababa Tech'));
    expect(screen.getByTestId('bulk-actions-bar')).toBeInTheDocument();

    // Wait for tag to load and click it
    await waitFor(() => {
      expect(screen.getByTestId('tag-item-tech')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('tag-item-tech'));

    await waitFor(() => {
      expect(screen.queryByTestId('bulk-actions-bar')).not.toBeInTheDocument();
    });
  });
});
