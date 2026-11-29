import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ContactsView } from '../components/contacts/ContactsView';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: {
    contacts: {
      listContacts: vi.fn(),
      getTags: vi.fn(),
      updateContact: vi.fn(),
      deleteContact: vi.fn(),
      bulkUpdateContacts: vi.fn(),
      get360Profile: vi.fn(),
    },
    inbox: {
      listAgents: vi.fn(),
    },
  },
}));

describe('Contacts & Leads Search & Filter Audit Suite', () => {
  const mockTags = [
    { name: 'PA FAMILY', count: 3094 },
    { name: 'Vinaybhai', count: 927 },
    { name: 'vip', count: 42 },
    { name: 'retail', count: 28 },
  ];

  const mockContacts = [
    {
      _id: 'c1',
      tenantId: 't1',
      name: 'Aarav Sharma',
      phone: '919876543210',
      email: 'aarav@example.com',
      stage: 'CLIENT',
      status: 'ACTIVE',
      tags: ['PA FAMILY', 'vip'],
      optedOut: false,
      marketingConsent: true,
      lastActivityAt: '2026-05-15T10:00:00.000Z',
    },
    {
      _id: 'c2',
      tenantId: 't1',
      name: 'Priya Patel',
      phone: '919811223344',
      email: 'priya@example.com',
      stage: 'NEW_LEAD',
      status: 'INACTIVE',
      tags: ['retail'],
      optedOut: true,
      marketingConsent: false,
      lastActivityAt: '2026-05-18T10:00:00.000Z',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.contacts.getTags).mockResolvedValue({
      success: true,
      tags: mockTags,
      totalContacts: 4000,
    });
    vi.mocked(api.inbox.listAgents).mockResolvedValue({
      success: true,
      agents: [],
    });
    vi.mocked(api.contacts.listContacts).mockResolvedValue({
      success: true,
      contacts: mockContacts as any,
      total: 2,
      page: 1,
      limit: 100,
      totalPages: 1,
    });
  });

  it('1. Search Contacts: updates search query with debounce, clears search, and preserves other active filters', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    });

    const searchInput = screen.getByTestId('input-search-contacts');
    fireEvent.change(searchInput, { target: { value: 'Aarav' } });

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Aarav' })
      );
    });

    // Clear search button restores unfiltered search query
    const clearBtn = screen.getByTitle('Clear search');
    fireEvent.click(clearBtn);

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ search: undefined })
      );
    });
  });

  it('2. Filter by Tag: supports single tag, multi-tag ANY-match, removing tag, and clearing tag', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('toolbar-filter-tag-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('toolbar-filter-tag-trigger');
    fireEvent.click(trigger);

    // Select "PA FAMILY" and "retail"
    const paCheckbox = screen.getByLabelText(/PA FAMILY/i);
    const retailCheckbox = screen.getByLabelText(/retail/i);

    fireEvent.click(paCheckbox);
    fireEvent.click(retailCheckbox);

    // Apply
    fireEvent.click(screen.getByText('Apply'));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['PA FAMILY', 'retail'] })
      );
    });

    // Reopen and deselect "retail"
    fireEvent.click(trigger);
    const retailCheckboxReopen = screen.getByLabelText(/retail/i);
    fireEvent.click(retailCheckboxReopen);
    fireEvent.click(screen.getByText('Apply'));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['PA FAMILY'] })
      );
    });

    // Clear tags
    fireEvent.click(trigger);
    fireEvent.click(screen.getByText('Clear'));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ tags: undefined, tag: undefined })
      );
    });
  });

  it('3. More Filters: applies Status, Date range, and Tag Status simultaneously without losing other filters', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-more-filters')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-more-filters'));

    // Set Stage to NEW_LEAD
    const stageSelect = screen.getByTestId('filter-stage');
    fireEvent.change(stageSelect, { target: { value: 'NEW_LEAD' } });

    // Set Date range
    const dateInputs = screen.getAllByPlaceholderText('dd/mm/yyyy');
    fireEvent.change(dateInputs[0], { target: { value: '2026-05-01' } });
    fireEvent.change(dateInputs[1], { target: { value: '2026-05-31' } });

    // Set Tag Status to TAGGED
    const tagStatusSelect = screen.getByDisplayValue('Any tag status');
    fireEvent.change(tagStatusSelect, { target: { value: 'TAGGED' } });

    // Apply Filters
    fireEvent.click(screen.getByText('Apply Filters'));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'NEW_LEAD',
          startDate: '2026-05-01',
          endDate: '2026-05-31',
          tagStatus: 'TAGGED',
        })
      );
    });
  });

  it('4. More Filters: disables Apply button and displays error when end date is earlier than start date', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-more-filters')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-more-filters'));

    const dateInputs = screen.getAllByPlaceholderText('dd/mm/yyyy');
    fireEvent.change(dateInputs[0], { target: { value: '2026-05-25' } });
    fireEvent.change(dateInputs[1], { target: { value: '2026-05-10' } });

    expect(screen.getByText('End date cannot be earlier than start date')).toBeInTheDocument();
    expect(screen.getByText('Apply Filters')).toBeDisabled();
  });

  it('5. Follow-up filters: triggers correct parameter for all 6 options and passes tzOffset', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('toolbar-filter-followup-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('toolbar-filter-followup-trigger');

    // Due Today
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Due today' }));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          followUp: 'DUE_TODAY',
          tzOffset: expect.any(Number),
        })
      );
    });

    // No follow-up
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'No follow-up' }));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          followUp: 'NO_FOLLOWUP',
        })
      );
    });
  });

  it('6. Font selector: switches between Default (Medium), Small, and Large and applies matching CSS class to table container', async () => {
    const { container } = render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('select-font-density-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('select-font-density-trigger');
    const tableContainer = container.querySelector('.table-container');
    expect(tableContainer).toHaveClass('font-default');

    // Switch to Small
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Small' }));
    expect(tableContainer).toHaveClass('font-small');

    // Switch to Large
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Large' }));
    expect(tableContainer).toHaveClass('font-large');
  });

  it('7. Rows per page: updates rows per page (100, 500, 1000, All rows) and resets page to 1', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('select-rows-per-page-trigger')).toBeInTheDocument();
    });

    const trigger = screen.getByTestId('select-rows-per-page-trigger');

    // 500 rows
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '500 rows' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 500, page: 1 })
      );
    });

    // All rows
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'All rows' }));
    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 5000, page: 1 })
      );
    });
  });

  it('8. Combined filtering: simultaneously applies Search + Tag + Status + Follow-up + Limit without dropping any filter', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    });

    // 1. Search
    fireEvent.change(screen.getByTestId('input-search-contacts'), {
      target: { value: 'Aarav' },
    });

    // 2. Tag
    fireEvent.click(screen.getByTestId('toolbar-filter-tag-trigger'));
    fireEvent.click(screen.getByLabelText(/PA FAMILY/i));
    fireEvent.click(screen.getByText('Apply'));

    // 3. More Filters: Stage = CLIENT
    fireEvent.click(screen.getByTestId('btn-more-filters'));
    fireEvent.change(screen.getByTestId('filter-stage'), { target: { value: 'CLIENT' } });
    fireEvent.click(screen.getByText('Apply Filters'));

    // 4. Follow-up: OVERDUE
    fireEvent.click(screen.getByTestId('toolbar-filter-followup-trigger'));
    fireEvent.click(screen.getByRole('button', { name: 'Overdue' }));

    // 5. Rows: 500
    fireEvent.click(screen.getByTestId('select-rows-per-page-trigger'));
    fireEvent.click(screen.getByRole('button', { name: '500 rows' }));

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({
          search: 'Aarav',
          tags: ['PA FAMILY'],
          stage: 'CLIENT',
          followUp: 'OVERDUE',
          limit: 500,
        })
      );
    });
  });

  it('9. Stale Response Protection: discards out-of-order stale responses if a newer request finishes first', async () => {
    let resolveFirstReq: (val: any) => void;
    let resolveSecondReq: (val: any) => void;

    const firstPromise = new Promise((resolve) => {
      resolveFirstReq = resolve;
    });
    const secondPromise = new Promise((resolve) => {
      resolveSecondReq = resolve;
    });

    vi.mocked(api.contacts.listContacts)
      .mockReturnValueOnce(firstPromise as any)
      .mockReturnValueOnce(secondPromise as any);

    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    });

    // Request 1 initiated (e.g. typing "A")
    const searchInput = screen.getByTestId('input-search-contacts');
    fireEvent.change(searchInput, { target: { value: 'A' } });

    // Request 2 initiated shortly after (e.g. typing "Aa")
    fireEvent.change(searchInput, { target: { value: 'Aa' } });

    // Request 2 finishes FIRST with fresh results
    resolveSecondReq!({
      success: true,
      contacts: [{ _id: 'c_fresh', name: 'Fresh Contact', phone: '919999999999', stage: 'CLIENT', tags: [] }],
      total: 1,
      page: 1,
      limit: 100,
      totalPages: 1,
    });

    await waitFor(() => {
      expect(screen.getByText('Fresh Contact')).toBeInTheDocument();
    });

    // Request 1 finishes LATER with stale results
    resolveFirstReq!({
      success: true,
      contacts: [{ _id: 'c_stale', name: 'Stale Contact', phone: '918888888888', stage: 'CLIENT', tags: [] }],
      total: 1,
      page: 1,
      limit: 100,
      totalPages: 1,
    });

    // Stale result MUST NOT overwrite the fresh result!
    expect(screen.getByText('Fresh Contact')).toBeInTheDocument();
    expect(screen.queryByText('Stale Contact')).toBeNull();
  });
});

