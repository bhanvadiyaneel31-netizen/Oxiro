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
        get360Profile: vi.fn(),
        getDuplicates: vi.fn(),
      },
    },
  };
});

describe('Contacts CRM (Slice 4)', () => {
  const mockContacts = [
    {
      _id: 'c1',
      tenantId: 't1',
      phone: '919876543210',
      name: 'Aarav Sharma',
      email: 'aarav@example.com',
      stage: 'CLIENT',
      tags: ['vip', 'enterprise'],
      optedOut: false,
      marketingConsent: true,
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
      optedOut: true,
      marketingConsent: false,
      lastActivityAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.contacts.listContacts).mockResolvedValue({
      success: true,
      contacts: mockContacts,
      total: 2,
      page: 1,
      limit: 15,
      totalPages: 1,
    });

    vi.mocked(api.contacts.getDuplicates).mockResolvedValue({
      success: true,
      totalDuplicateGroups: 1,
      totalDuplicateContacts: 2,
      groups: [
        {
          canonicalPhone: '919876543210',
          count: 2,
          contacts: [
            { _id: 'c1', name: 'Aarav Sharma', email: 'aarav@example.com', stage: 'CLIENT' },
            { _id: 'c3', name: 'Aarav Duplicate', email: 'aarav2@example.com', stage: 'NEW_LEAD' },
          ],
        },
      ],
    });

    vi.mocked(api.contacts.get360Profile).mockResolvedValue({
      success: true,
      data: {
        contact: {
          id: 'c1',
          name: 'Aarav Sharma',
          phone: '919876543210',
          email: 'aarav@example.com',
          stage: 'CLIENT',
          tags: ['vip', 'enterprise'],
          createdAt: new Date().toISOString(),
        },
        whatsapp: {
          status: 'ACTIVE',
          statusLabel: 'Active Customer',
          conversationWindowOpen: true,
          windowStatusLabel: '24h Window Open',
          canSendFreeForm: true,
        },
        compliance: {
          optedOut: false,
          status: 'OPTED_IN',
          statusLabel: 'Marketing Consent Granted',
        },
        summary: {
          totalOrders: 3,
          paidOrders: 3,
          totalSpent: 45000,
          totalSpentDisplay: '₹450.00',
          averageOrderValue: 15000,
          averageOrderValueDisplay: '₹150.00',
          totalConversations: 2,
          openConversations: 1,
          unreadMessages: 0,
        },
        orders: {
          total: 3,
          paidCount: 3,
          recent: [],
        },
      },
    });
  });

  it('renders contacts table and search filter controls', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    expect(screen.getByTestId('input-search-contacts')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-filter-tag')).toBeInTheDocument();
    expect(screen.getByTestId('btn-more-filters')).toBeInTheDocument();
    expect(screen.getByTestId('toolbar-filter-followup')).toBeInTheDocument();
    expect(screen.getByTestId('select-font-density')).toBeInTheDocument();
    expect(screen.getByTestId('select-rows-per-page')).toBeInTheDocument();
    expect(screen.getByTestId('btn-add-contact')).toBeInTheDocument();

    // Verify Stage and Compliance filters are accessible via More Filters modal
    fireEvent.click(screen.getByTestId('btn-more-filters'));
    expect(screen.getByTestId('filter-stage')).toBeInTheDocument();
    expect(screen.getByTestId('filter-compliance')).toBeInTheDocument();

    expect(screen.getByText('Aarav Sharma')).toBeInTheDocument();
    expect(screen.getByText('Priya Patel')).toBeInTheDocument();
    expect(screen.getAllByText('Opted Out')[0]).toBeInTheDocument();
    expect(screen.getByText('Opted In')).toBeInTheDocument();
  });

  it('filters contacts when search input changes', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalled();
    });

    const searchInput = screen.getByTestId('input-search-contacts');
    fireEvent.change(searchInput, { target: { value: 'Aarav' } });

    await waitFor(() => {
      expect(api.contacts.listContacts).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Aarav' })
      );
    });
  });

  it('opens create modal, submits new contact, and refreshes list', async () => {
    vi.mocked(api.contacts.createContact).mockResolvedValueOnce({
      success: true,
      contact: {
        _id: 'c_new',
        tenantId: 't1',
        phone: '919988776655',
        name: 'New Customer',
        stage: 'NEW_LEAD',
        tags: ['web'],
        optedOut: false,
        marketingConsent: true,
      },
    });

    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-add-contact')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('btn-add-contact'));

    expect(screen.getByRole('heading', { level: 3, name: /create new contact/i })).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('create-phone-input'), {
      target: { value: '919988776655' },
    });
    fireEvent.change(screen.getByTestId('create-name-input'), {
      target: { value: 'New Customer' },
    });

    fireEvent.click(screen.getByTestId('submit-create-contact'));

    await waitFor(() => {
      expect(api.contacts.createContact).toHaveBeenCalledWith(
        expect.objectContaining({
          phone: '919988776655',
          name: 'New Customer',
          marketingConsent: true,
        })
      );
    });
  });

  it('opens Customer 360 drawer when contact row is clicked and loads profile data', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contact-row-c1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('contact-row-c1'));

    await waitFor(() => {
      expect(screen.getByTestId('contact-360-drawer')).toBeInTheDocument();
      expect(api.contacts.get360Profile).toHaveBeenCalledWith('c1');
    });

    expect(screen.getByText('24h Window Open')).toBeInTheDocument();
    expect(screen.getByText('Purchase History')).toBeInTheDocument();
    expect(screen.getByText('₹450.00')).toBeInTheDocument();
  });

  it('switches to Duplicate Groups tab and displays duplicate phone clusters', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('tab-duplicates')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('tab-duplicates'));

    await waitFor(() => {
      expect(screen.getByTestId('duplicates-panel')).toBeInTheDocument();
      expect(api.contacts.getDuplicates).toHaveBeenCalled();
    });

    expect(screen.getByText('Phone: +919876543210')).toBeInTheDocument();
    expect(screen.getByText('Aarav Duplicate')).toBeInTheDocument();
  });
});
