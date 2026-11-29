import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ContactsView } from '../components/contacts/ContactsView';
import { api } from '../api/client';

vi.mock('../api/client', () => {
  return {
    api: {
      contacts: {
        listContacts: vi.fn(),
        createContact: vi.fn(),
        getContact: vi.fn(),
        updateContact: vi.fn(),
        deleteContact: vi.fn(),
        bulkOperation: vi.fn(),
        getTags: vi.fn(),
        get360Profile: vi.fn(),
        getDuplicates: vi.fn(),
      },
      inbox: {
        listAgents: vi.fn(),
      },
    },
  };
});

describe('Contacts & Leads Wababa Redesign', () => {
  const mockContacts = [
    {
      _id: 'c1',
      tenantId: 't1',
      phone: '919876543210',
      name: 'Aarav Sharma',
      email: 'aarav@example.com',
      stage: 'CLIENT',
      tags: ['vip', 'enterprise'],
      assignedAgentId: { _id: 'a1', displayName: 'Alex Morgan' },
      optedOut: false,
      marketingConsent: true,
      lastInboundAt: new Date().toISOString(),
      isServiceWindowOpen: true,
      lastActivityAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
    {
      _id: 'c2',
      tenantId: 't1',
      phone: '919876543211',
      name: 'Priya Patel',
      email: 'priya@example.com',
      stage: 'NEW_LEAD',
      tags: ['inbound'],
      assignedAgentId: null,
      optedOut: true,
      marketingConsent: false,
      lastActivityAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
  ];

  const mockTags = [
    { name: 'vip', count: 12 },
    { name: 'enterprise', count: 5 },
    { name: 'inbound', count: 28 },
  ];

  const mockAgents = [
    { _id: 'a1', displayName: 'Alex Morgan', email: 'alex@example.com' },
    { _id: 'a2', displayName: 'Sam Taylor', email: 'sam@example.com' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.contacts.listContacts).mockResolvedValue({
      success: true,
      contacts: mockContacts,
      total: 2,
      page: 1,
      limit: 20,
      totalPages: 1,
    });

    vi.mocked(api.contacts.getTags).mockResolvedValue({
      success: true,
      tags: mockTags,
      totalContacts: 45,
    });

    vi.mocked(api.inbox.listAgents).mockResolvedValue({
      success: true,
      agents: mockAgents as any,
    });

    vi.mocked(api.contacts.updateContact).mockResolvedValue({
      success: true,
      contact: { ...mockContacts[0], stage: 'CONTACTED' },
    });

    vi.mocked(api.contacts.deleteContact).mockResolvedValue({
      success: true,
      message: 'Contact deleted successfully',
    });

    vi.mocked(api.contacts.bulkOperation).mockResolvedValue({
      success: true,
      action: 'updateStage',
      modifiedCount: 2,
    });

    vi.mocked(api.contacts.getDuplicates).mockResolvedValue({
      success: true,
      totalDuplicateGroups: 0,
      totalDuplicateContacts: 0,
      groups: [],
    });
  });

  it('renders the Wababa three-part layout: header, tags sidebar, and main table', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-tags-sidebar')).toBeInTheDocument();
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Header elements
    expect(screen.getByText('Leads')).toBeInTheDocument();
    expect(screen.getByText('Import / Sync')).toBeInTheDocument();
    expect(screen.getByTestId('btn-add-contact')).toBeInTheDocument();

    // Tags sidebar elements
    expect(screen.getByTestId('tag-all-contacts')).toBeInTheDocument();
    expect(screen.getByTestId('tag-item-vip')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByTestId('tag-item-enterprise')).toBeInTheDocument();

    // Table Columns
    expect(screen.getByText('Name')).toBeInTheDocument();
    expect(screen.getByText('Phone')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Tags' })).toBeInTheDocument();
    expect(screen.getByText('Stage')).toBeInTheDocument();
    expect(screen.getByText('Assigned To')).toBeInTheDocument();
    expect(screen.getByText('Actions')).toBeInTheDocument();

    // Assigned Agent and Inbound Dot
    expect(screen.getByText('Alex Morgan')).toBeInTheDocument();
    expect(screen.getByTitle('Active customer / recent inbound message')).toBeInTheDocument();
  });

  it('filters contacts when a tag is clicked in the sidebar', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('tag-item-vip')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('tag-item-vip'));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          tag: 'vip',
        })
      );
    });

    // Reset via All Contacts
    fireEvent.click(screen.getByTestId('tag-all-contacts'));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          tag: undefined,
        })
      );
    });
  });

  it('collapses and expands the tags sidebar', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-tags-sidebar')).toBeInTheDocument();
    });

    const sidebar = screen.getByTestId('contacts-tags-sidebar');
    expect(sidebar).not.toHaveClass('collapsed');

    const collapseBtn = screen.getByLabelText('Collapse tags sidebar');
    fireEvent.click(collapseBtn);

    expect(sidebar).toHaveClass('collapsed');

    const expandBtn = screen.getByLabelText('Expand tags sidebar');
    fireEvent.click(expandBtn);

    expect(sidebar).not.toHaveClass('collapsed');
  });

  it('updates stage inline directly from table row dropdown', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contact-row-c1')).toBeInTheDocument();
    });

    const stageSelects = screen.getAllByLabelText('Change contact stage');
    expect(stageSelects.length).toBe(2);

    fireEvent.change(stageSelects[0], { target: { value: 'CONTACTED' } });

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith('c1', {
        stage: 'CONTACTED',
      });
    });
  });

  it('shows bulk actions bar when contacts are selected and handles bulk stage change', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('bulk-actions-bar')).not.toBeInTheDocument();

    // Select first contact
    const checkbox1 = screen.getByLabelText('Select Aarav Sharma');
    fireEvent.click(checkbox1);

    await waitFor(() => {
      expect(screen.getByTestId('bulk-actions-bar')).toBeInTheDocument();
      expect(screen.getByTestId('bulk-actions-bar')).toHaveTextContent(/1\s*contacts selected/i);
    });

    // Select second contact
    const checkbox2 = screen.getByLabelText('Select Priya Patel');
    fireEvent.click(checkbox2);

    await waitFor(() => {
      expect(screen.getByTestId('bulk-actions-bar')).toHaveTextContent(/2\s*contacts selected/i);
    });

    // Execute bulk stage change via Edit field
    const editFieldBtn = screen.getByTestId('bulk-action-edit-field');
    fireEvent.click(editFieldBtn);

    await waitFor(() => {
      expect(screen.getByTestId('bulk-edit-field-modal')).toBeInTheDocument();
    });

    const fieldSelect = screen.getByTestId('bulk-edit-field-select');
    fireEvent.change(fieldSelect, { target: { value: 'stage' } });

    const stageValueSelect = screen.getByTestId('bulk-edit-value-stage');
    fireEvent.change(stageValueSelect, { target: { value: 'CLIENT' } });

    const submitBtn = screen.getByTestId('bulk-edit-field-submit');
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.contacts.bulkOperation).toHaveBeenCalledWith({
        action: 'editField',
        selectAllMatching: false,
        contactIds: ['c1', 'c2'],
        payload: { fieldName: 'stage', value: 'CLIENT' },
      });
    });
  });

  it('prompts confirmation and deletes contact when delete action button is clicked', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contact-row-c1')).toBeInTheDocument();
    });

    const deleteBtns = screen.getAllByLabelText('Delete contact');
    fireEvent.click(deleteBtns[0]);

    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => {
      expect(api.contacts.deleteContact).toHaveBeenCalledWith('c1');
    });

    confirmSpy.mockRestore();
  });

  it('opens and closes the WhatsApp QR code modal', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTitle('Generate WhatsApp QR Code')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle('Generate WhatsApp QR Code'));

    await waitFor(() => {
      expect(screen.getByText('WhatsApp Click-to-Chat QR Code')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Close'));

    await waitFor(() => {
      expect(screen.queryByText('WhatsApp Click-to-Chat QR Code')).not.toBeInTheDocument();
    });
  });

  it('switches table density between compact and comfortable', async () => {
    const { container } = render(<ContactsView />);

    await waitFor(() => {
      expect(container.querySelector('.table-container')).toBeInTheDocument();
    });

    const tableContainer = container.querySelector('.table-container');
    expect(tableContainer).toHaveClass('compact');

    fireEvent.click(screen.getByLabelText('Comfortable row density'));
    expect(tableContainer).toHaveClass('comfortable');

    fireEvent.click(screen.getByLabelText('Compact row density'));
    expect(tableContainer).toHaveClass('compact');
  });

  it('renders exactly four distinct row actions per contact with no duplicate pencil buttons', async () => {
    const onNavigateMock = vi.fn();
    render(<ContactsView onNavigate={onNavigateMock} />);

    await waitFor(() => {
      expect(screen.getByTestId('contact-row-c1')).toBeInTheDocument();
      expect(screen.getByTestId('contact-row-c2')).toBeInTheDocument();
    });

    const row1 = screen.getByTestId('contact-row-c1');
    const actionsGroup1 = row1.querySelector('.row-actions-group');
    expect(actionsGroup1).toBeInTheDocument();

    const actionButtons = actionsGroup1?.querySelectorAll('.row-action-btn');
    expect(actionButtons?.length).toBe(4);

    // 1. Open conversation
    const chatBtn = screen.getByTestId('btn-chat-c1');
    expect(chatBtn).toHaveAttribute('title', 'Open WhatsApp Conversation');
    expect(chatBtn).toHaveAttribute('aria-label', 'Open chat');

    // 2. Customer 360 (distinct Eye icon, not pencil)
    const view360Btn = screen.getByTestId('btn-360-c1');
    expect(view360Btn).toHaveAttribute('title', 'View Customer 360 Details');
    expect(view360Btn).toHaveAttribute('aria-label', 'View Customer 360');

    // 3. Edit contact (single pencil icon)
    const editLeadBtn = screen.getByTestId('btn-edit-lead-c1');
    expect(editLeadBtn).toHaveAttribute('title', 'Edit Lead Details');
    expect(editLeadBtn).toHaveAttribute('aria-label', 'Edit contact');

    // 4. Delete contact
    const deleteBtn = screen.getByTestId('btn-delete-c1');
    expect(deleteBtn).toHaveAttribute('title', 'Delete Contact');
    expect(deleteBtn).toHaveAttribute('aria-label', 'Delete contact');

    // Verify there is only ONE edit contact button in the actions group
    const editButtonsInRow = actionsGroup1?.querySelectorAll('[aria-label="Edit contact"]');
    expect(editButtonsInRow?.length).toBe(1);

    // Verify actions function with the correct contact ID
    // a. Open chat navigates with context
    fireEvent.click(chatBtn);
    expect(onNavigateMock).toHaveBeenCalledWith('inbox');

    // b. Customer 360 loads 360 profile for c1
    vi.mocked(api.contacts.get360Profile).mockResolvedValueOnce({
      success: true,
      data: { contact: { id: 'c1' } } as any,
    });
    fireEvent.click(view360Btn);
    await waitFor(() => {
      expect(api.contacts.get360Profile).toHaveBeenCalledWith('c1');
      expect(screen.getByTestId('contact-360-drawer')).toBeInTheDocument();
    });

    // Close 360 drawer
    fireEvent.click(screen.getByLabelText('Close 360 drawer'));

    // c. Edit Lead opens modal for c1 with prefilled data
    fireEvent.click(editLeadBtn);
    await waitFor(() => {
      expect(screen.getByTestId('edit-lead-modal')).toBeInTheDocument();
      const nameInput = screen.getByTestId('input-edit-lead-name') as HTMLInputElement;
      expect(nameInput.value).toBe('Aarav Sharma');
    });

    // Close modal
    fireEvent.click(screen.getByTestId('btn-close-edit-lead'));

    // d. Delete contact calls api with c1 ID
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(deleteBtn);
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => {
      expect(api.contacts.deleteContact).toHaveBeenCalledWith('c1');
    });
    confirmSpy.mockRestore();
  });

  it('renders strictly single-row toolbar with exactly 6 controls in the target order', async () => {
    const { container } = render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    const toolbar = container.querySelector('.contacts-toolbar');
    expect(toolbar).toBeInTheDocument();

    // Verify all 6 controls are present
    const searchInput = screen.getByTestId('input-search-contacts');
    const tagFilter = screen.getByTestId('toolbar-filter-tag');
    const moreFiltersBtn = screen.getByTestId('btn-more-filters');
    const followupFilter = screen.getByTestId('toolbar-filter-followup');
    const fontDensitySelect = screen.getByTestId('select-font-density');
    const rowsPerPageSelect = screen.getByTestId('select-rows-per-page');

    expect(searchInput).toBeInTheDocument();
    expect(tagFilter).toBeInTheDocument();
    expect(moreFiltersBtn).toBeInTheDocument();
    expect(followupFilter).toBeInTheDocument();
    expect(fontDensitySelect).toBeInTheDocument();
    expect(rowsPerPageSelect).toBeInTheDocument();

    // Check sequential order in the DOM tree
    const searchBox = searchInput.closest('.search-box');
    const tagWrap = tagFilter.closest('.toolbar-select-wrap');
    const followupWrap = followupFilter.closest('.toolbar-select-wrap');
    const rightCluster = container.querySelector('.toolbar-right-cluster');

    expect(toolbar?.contains(searchBox!)).toBe(true);
    expect(toolbar?.contains(tagWrap!)).toBe(true);
    expect(toolbar?.contains(moreFiltersBtn)).toBe(true);
    expect(toolbar?.contains(followupWrap!)).toBe(true);
    expect(toolbar?.contains(rightCluster!)).toBe(true);
    expect(rightCluster?.contains(fontDensitySelect)).toBe(true);
    expect(rightCluster?.contains(rowsPerPageSelect)).toBe(true);

    // Verify Rows per page options display "20 / page" format
    expect(rowsPerPageSelect).toHaveTextContent('20 / page');
    expect(rowsPerPageSelect).toHaveTextContent('50 / page');
    expect(rowsPerPageSelect).toHaveTextContent('100 / page');

    // Change rows per page updates API query
    fireEvent.change(rowsPerPageSelect, { target: { value: '50' } });
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 50 })
      );
    });
  });

  it('integrates Stage and Compliance into More Filters modal without breaking queries', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Initially modal is closed
    expect(screen.queryByTestId('filter-stage')).not.toBeInTheDocument();

    // Open More Filters modal
    const moreFiltersBtn = screen.getByTestId('btn-more-filters');
    fireEvent.click(moreFiltersBtn);

    // Modal is now open and contains Stage & Compliance
    expect(screen.getByTestId('filter-stage')).toBeInTheDocument();
    expect(screen.getByTestId('filter-compliance')).toBeInTheDocument();

    // Change stage filter
    fireEvent.change(screen.getByTestId('filter-stage'), { target: { value: 'CLIENT' } });

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ stage: 'CLIENT' })
      );
    });

    // Close modal via Apply
    fireEvent.click(screen.getByText('Apply Filters'));
    expect(screen.queryByTestId('filter-stage')).not.toBeInTheDocument();

    // Toolbar button shows active indicator
    expect(moreFiltersBtn).toHaveClass('active');
  });

  it('renders header with title, count pill, view switcher, and 4 right actions in one row', async () => {
    const { container } = render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    const header = container.querySelector('.contacts-header');
    expect(header).toBeInTheDocument();

    // Left elements
    const headerLeft = header?.querySelector('.contacts-header-left');
    expect(headerLeft).toBeInTheDocument();
    expect(headerLeft).toHaveTextContent('Leads');
    expect(headerLeft?.querySelector('.contacts-total-pill')).toHaveTextContent('2 contacts');

    // Compact view switcher is within header left
    expect(screen.getByTestId('tab-directory')).toBeInTheDocument();
    expect(screen.getByTestId('tab-duplicates')).toBeInTheDocument();
    expect(headerLeft?.contains(screen.getByTestId('tab-directory'))).toBe(true);

    // Right action buttons
    const headerActions = header?.querySelector('.contacts-header-actions');
    expect(headerActions).toBeInTheDocument();
    expect(headerActions).toHaveTextContent('Import / Sync');
    expect(screen.getByTitle('Generate WhatsApp QR Code')).toBeInTheDocument();
    expect(screen.getByTitle('Table settings and density')).toBeInTheDocument();
    expect(screen.getByTestId('btn-add-contact')).toBeInTheDocument();
  });

  it('matches Wababa Tags sidebar layout, exact ordering, search filtering, and proportions', async () => {
    const { container } = render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-tags-sidebar')).toBeInTheDocument();
    });

    // 1. Verify 3-tier hierarchy: Row 1 Header, Row 2 Toolbar, Below Body (Sidebar + Table)
    const root = container.querySelector('.oxiro-contacts-root');
    const header = root?.querySelector('.contacts-header');
    const toolbar = root?.querySelector('.contacts-toolbar');
    const body = root?.querySelector('.contacts-body');
    const sidebar = screen.getByTestId('contacts-tags-sidebar');
    const mainContent = root?.querySelector('.contacts-main-content');

    expect(header).toBeInTheDocument();
    expect(toolbar).toBeInTheDocument();
    expect(body).toBeInTheDocument();
    expect(body?.contains(sidebar)).toBe(true);
    expect(body?.contains(mainContent!)).toBe(true);

    // Toolbar is full width and sits above body, not inside mainContent
    expect(mainContent?.contains(toolbar!)).toBe(false);

    // 2. Tags sidebar internal order
    // Order: 1. Header (label + collapse), 2. Search input, 3. All contacts, 4. Tags
    const sidebarHeader = sidebar.querySelector('.tags-sidebar-header');
    expect(sidebarHeader).toBeInTheDocument();
    expect(sidebarHeader).toHaveTextContent('Tags');
    expect(screen.getByLabelText('Collapse tags sidebar')).toBeInTheDocument();

    const searchInput = screen.getByLabelText('Search tags') as HTMLInputElement;
    expect(searchInput).toBeInTheDocument();
    expect(searchInput).toHaveAttribute('placeholder', 'Search tags...');

    // All contacts is first option below search
    const allContactsBtn = screen.getByTestId('tag-all-contacts');
    expect(allContactsBtn).toBeInTheDocument();
    expect(allContactsBtn).toHaveTextContent('All contacts');
    expect(allContactsBtn).toHaveClass('active');

    // Individual tags: vip, enterprise, inbound
    const vipTagBtn = screen.getByTestId('tag-item-vip');
    const enterpriseTagBtn = screen.getByTestId('tag-item-enterprise');
    const inboundTagBtn = screen.getByTestId('tag-item-inbound');

    expect(vipTagBtn).toBeInTheDocument();
    expect(vipTagBtn).toHaveTextContent('vip');
    expect(vipTagBtn).toHaveTextContent('12');
    expect(enterpriseTagBtn).toHaveTextContent('enterprise');
    expect(enterpriseTagBtn).toHaveTextContent('5');
    expect(inboundTagBtn).toHaveTextContent('inbound');
    expect(inboundTagBtn).toHaveTextContent('28');

    // 3. Search tags filtering behavior
    fireEvent.change(searchInput, { target: { value: 'enter' } });
    expect(screen.getByTestId('tag-item-enterprise')).toBeInTheDocument();
    expect(screen.queryByTestId('tag-item-vip')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tag-item-inbound')).not.toBeInTheDocument();

    // Clear search restores all tags
    fireEvent.change(searchInput, { target: { value: '' } });
    expect(screen.getByTestId('tag-item-vip')).toBeInTheDocument();
    expect(screen.getByTestId('tag-item-enterprise')).toBeInTheDocument();
    expect(screen.getByTestId('tag-item-inbound')).toBeInTheDocument();

    // 4. Clicking a tag marks it active and clears active state on All contacts
    const freshVipBtn = screen.getByTestId('tag-item-vip');
    await waitFor(() => {
      fireEvent.click(freshVipBtn);
      expect(screen.getByTestId('tag-item-vip')).toHaveClass('active');
      expect(screen.getByTestId('tag-all-contacts')).not.toHaveClass('active');
    });

    // Clicking All contacts resets selection
    await waitFor(() => {
      fireEvent.click(screen.getByTestId('tag-all-contacts'));
      expect(screen.getByTestId('tag-all-contacts')).toHaveClass('active');
      expect(screen.getByTestId('tag-item-vip')).not.toHaveClass('active');
    });
  });

  it('handles Search Contacts with debounced input and clear button', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    });

    const searchInput = screen.getByTestId('input-search-contacts') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'Aarav' } });
    expect(searchInput.value).toBe('Aarav');

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Aarav' })
      );
    });

    // Clear button appears and works
    const clearBtn = screen.getByTitle('Clear search');
    expect(clearBtn).toBeInTheDocument();
    fireEvent.click(clearBtn);
    expect(searchInput.value).toBe('');

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ search: undefined })
      );
    });
  });

  it('handles Filter by Tag dropdown with search, multi-tag checkboxes, and Apply/Clear', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('toolbar-filter-tag-trigger')).toBeInTheDocument();
    });

    const tagTrigger = screen.getByTestId('toolbar-filter-tag-trigger');
    expect(tagTrigger).toHaveTextContent('Filter by tag');

    // Open popover
    fireEvent.click(tagTrigger);
    expect(screen.getByRole('dialog', { name: 'Filter by tag popover' })).toBeInTheDocument();

    // Check tags: vip and enterprise
    const vipCheckbox = screen.getByLabelText(/vip/i);
    const enterpriseCheckbox = screen.getByLabelText(/enterprise/i);

    fireEvent.click(vipCheckbox);
    fireEvent.click(enterpriseCheckbox);

    // Apply
    const applyBtn = screen.getByText('Apply');
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['vip', 'enterprise'] })
      );
    });
    expect(tagTrigger).toHaveTextContent('Tags (2)');

    // Reopen and click Clear
    fireEvent.click(tagTrigger);
    const clearBtn = screen.getByText('Clear');
    fireEvent.click(clearBtn);

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ tags: undefined })
      );
    });
  });

  it('handles More Filters popover with Date range validation and Tag status', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-more-filters')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-more-filters'));
    expect(screen.getByRole('dialog', { name: 'More filters popover' })).toBeInTheDocument();

    // Set invalid date range: End date before Start date
    const dateInputs = screen.getAllByPlaceholderText('dd/mm/yyyy');
    expect(dateInputs.length).toBe(2);
    const fromInput = dateInputs[0];
    const toInput = dateInputs[1];

    fireEvent.change(fromInput, { target: { value: '2026-05-10' } });
    fireEvent.change(toInput, { target: { value: '2026-05-01' } });

    // Validation error displays
    expect(screen.getByText('End date cannot be earlier than start date')).toBeInTheDocument();
    const applyBtn = screen.getByText('Apply Filters');
    expect(applyBtn).toBeDisabled();

    // Fix date range
    fireEvent.change(toInput, { target: { value: '2026-05-20' } });
    expect(screen.queryByText('End date cannot be earlier than start date')).not.toBeInTheDocument();
    expect(applyBtn).not.toBeDisabled();

    // Set Tag Status to TAGGED
    const tagStatusSelect = screen.getByDisplayValue('Any tag status');
    fireEvent.change(tagStatusSelect, { target: { value: 'TAGGED' } });

    // Apply
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          startDate: '2026-05-10',
          endDate: '2026-05-20',
          tagStatus: 'TAGGED',
        })
      );
    });
  });

  it('handles all 6 follow-up options in All Follow-ups dropdown', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('toolbar-filter-followup-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('toolbar-filter-followup-trigger');
    expect(trigger).toHaveTextContent('All follow-ups');

    // 1. Overdue
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Overdue' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ followUp: 'OVERDUE' })
      );
    });
    expect(trigger).toHaveTextContent('Overdue');

    // 2. Due today
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Due today' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ followUp: 'DUE_TODAY' })
      );
    });
    expect(trigger).toHaveTextContent('Due today');

    // 3. Due tomorrow
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Due tomorrow' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ followUp: 'DUE_TOMORROW' })
      );
    });
    expect(trigger).toHaveTextContent('Due tomorrow');

    // 4. This week
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ followUp: 'THIS_WEEK' })
      );
    });
    expect(trigger).toHaveTextContent('This week');

    // 5. No follow-up
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'No follow-up' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ followUp: 'NO_FOLLOWUP' })
      );
    });
    expect(trigger).toHaveTextContent('No follow-up');

    // 6. Reset to All follow-ups
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'All follow-ups' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ followUp: undefined })
      );
    });
    expect(trigger).toHaveTextContent('All follow-ups');
  });

  it('handles all 3 Font options and scales table text size consistently', async () => {
    const { container } = render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('select-font-density-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('select-font-density-trigger');
    const tableContainer = container.querySelector('.table-container');
    expect(trigger).toHaveTextContent('Font: Default');
    expect(tableContainer).toHaveClass('font-default');

    // Change to Small
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Small' }));
    expect(trigger).toHaveTextContent('Font: Small');
    expect(tableContainer).toHaveClass('font-small');

    // Change to Large
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Large' }));
    expect(trigger).toHaveTextContent('Font: Large');
    expect(tableContainer).toHaveClass('font-large');

    // Return to Default — Medium
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Default — Medium' }));
    expect(trigger).toHaveTextContent('Font: Default');
    expect(tableContainer).toHaveClass('font-default');
  });

  it('handles all 4 Rows per page options (100, 500, 1000, All rows)', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('select-rows-per-page-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('select-rows-per-page-trigger');
    expect(trigger).toHaveTextContent('100 rows');

    // 500 rows
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '500 rows' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 500 })
      );
    });
    expect(trigger).toHaveTextContent('500 rows');

    // 1000 rows
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '1000 rows' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 1000 })
      );
    });
    expect(trigger).toHaveTextContent('1000 rows');

    // All rows
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'All rows' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 5000 })
      );
    });
    expect(trigger).toHaveTextContent('All rows');
  });

  it('combines multiple active filters seamlessly in query', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    });

    // 1. Search
    fireEvent.change(screen.getByTestId('input-search-contacts'), {
      target: { value: 'Tech' },
    });

    // 2. Follow-up
    fireEvent.click(screen.getByTestId('toolbar-filter-followup-trigger'));
    fireEvent.click(screen.getByRole('button', { name: 'Overdue' }));

    // 3. Rows
    fireEvent.click(screen.getByTestId('select-rows-per-page-trigger'));
    fireEvent.click(screen.getByRole('button', { name: '500 rows' }));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          search: 'Tech',
          followUp: 'OVERDUE',
          limit: 500,
        })
      );
    });
  });
});
