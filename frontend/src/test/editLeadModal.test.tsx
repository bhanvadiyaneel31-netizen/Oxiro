import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ContactsView } from '../components/contacts/ContactsView';
import { EditLeadModal, parsePhoneNumber } from '../components/contacts/EditLeadModal';
import { api } from '../api/client';
import type { Contact } from '../types';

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

describe('Edit Lead Modal & Customer 360 Integration', () => {
  const mockContact1: Contact = {
    _id: 'c1',
    tenantId: 't1',
    phone: '919876543210',
    name: 'Aarav Sharma',
    email: 'aarav@example.com',
    stage: 'CLIENT',
    status: 'ACTIVE',
    expectedBusiness: 15000,
    customFields: {
      City: 'Mumbai',
      Company: 'Sharma Enterprises',
    },
    tags: ['vip', 'enterprise'],
    assignedAgentId: { _id: 'a1', displayName: 'Alex Morgan' },
    optedOut: false,
    marketingConsent: true,
    lastInboundAt: new Date().toISOString(),
    isServiceWindowOpen: true,
    lastActivityAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  const mockContact2: Contact = {
    _id: 'c2',
    tenantId: 't1',
    phone: '919876543211',
    name: 'Priya Patel',
    email: 'priya@example.com',
    stage: 'NEW_LEAD',
    status: 'OPTED_OUT',
    expectedBusiness: 0,
    customFields: {},
    tags: ['inbound'],
    assignedAgentId: null,
    optedOut: true,
    marketingConsent: false,
    lastActivityAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  const mockTags = [
    { name: 'vip', count: 12 },
    { name: 'enterprise', count: 5 },
    { name: 'inbound', count: 28 },
  ];

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.contacts.listContacts).mockResolvedValue({
      success: true,
      contacts: [mockContact1, mockContact2],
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
      agents: [{ _id: 'a1', displayName: 'Alex Morgan', email: 'alex@example.com' }] as any,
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
          status: 'ACTIVE',
          expectedBusiness: 15000,
          customFields: { City: 'Mumbai', Company: 'Sharma Enterprises' },
          tags: ['vip', 'enterprise'],
          createdAt: new Date().toISOString(),
        },
        whatsapp: {
          status: 'SAFE_TO_CONTACT',
          statusLabel: 'Safe to contact',
          conversationWindowOpen: true,
          windowStatusLabel: 'Window open',
          canSendFreeForm: true,
        },
        compliance: {
          optedOut: false,
          status: 'ACTIVE',
          statusLabel: 'Opted in',
          marketingConsent: true,
        },
        summary: {
          totalOrders: 3,
          paidOrders: 3,
          totalSpent: 45000,
          totalSpentDisplay: '₹450.00',
          averageOrderValue: 15000,
          averageOrderValueDisplay: '₹150.00',
          totalConversations: 1,
          openConversations: 1,
          unreadMessages: 0,
        },
      } as any,
    });

    vi.mocked(api.contacts.updateContact).mockResolvedValue({
      success: true,
      contact: {
        ...mockContact1,
        name: 'Aarav Sharma Updated',
        stage: 'DEMO',
        expectedBusiness: 25000,
      },
    });

    vi.mocked(api.contacts.getDuplicates).mockResolvedValue({
      success: true,
      totalDuplicateGroups: 0,
      totalDuplicateContacts: 0,
      groups: [],
    });
  });

  // 1. Open Edit Lead from Customer 360
  it('1. opens Edit Lead modal when Edit Details is clicked in Customer 360 drawer', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Click row to open Customer 360 drawer
    const row = screen.getByTestId('contact-row-c1');
    fireEvent.click(row);

    await waitFor(() => {
      expect(screen.getByTestId('contact-360-drawer')).toBeInTheDocument();
    });

    // Click "Edit Details" in drawer
    const editDetailsBtn = screen.getByTestId('btn-360-edit-lead');
    expect(editDetailsBtn).toBeInTheDocument();
    fireEvent.click(editDetailsBtn);

    // Verify modal is open with title & subtitle
    expect(screen.getByTestId('edit-lead-modal')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Edit Lead' })).toBeInTheDocument();
    expect(
      screen.getByText('Fill in each field — add your own columns at the bottom.')
    ).toBeInTheDocument();
  });

  // 2. Correct contact information is prefilled
  it('2. prepopulates all contact database fields accurately in Edit Lead modal', () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
        existingTags={mockTags}
      />
    );

    // Name
    const nameInput = screen.getByTestId('input-edit-lead-name') as HTMLInputElement;
    expect(nameInput.value).toBe('Aarav Sharma');

    // Phone & Country Code
    const countryCodeSelect = screen.getByTestId('select-country-code') as HTMLSelectElement;
    expect(countryCodeSelect.value).toBe('+91');
    const phoneInput = screen.getByTestId('input-edit-lead-phone') as HTMLInputElement;
    expect(phoneInput.value).toBe('9876543210');

    // Email
    const emailInput = screen.getByTestId('input-edit-lead-email') as HTMLInputElement;
    expect(emailInput.value).toBe('aarav@example.com');

    // Status & Stage
    const statusSelect = screen.getByTestId('select-edit-lead-status') as HTMLSelectElement;
    expect(statusSelect.value).toBe('ACTIVE');
    const stageSelect = screen.getByTestId('select-edit-lead-stage') as HTMLSelectElement;
    expect(stageSelect.value).toBe('CLIENT');

    // Expected Business
    const businessInput = screen.getByTestId('input-edit-lead-expected-business') as HTMLInputElement;
    expect(businessInput.value).toBe('15000');

    // Tags
    expect(screen.getByTestId('tag-chip-vip')).toBeInTheDocument();
    expect(screen.getByTestId('tag-chip-enterprise')).toBeInTheDocument();

    // Custom Fields
    expect(screen.getByDisplayValue('City')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Mumbai')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Company')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Sharma Enterprises')).toBeInTheDocument();
  });

  // 3. Name, phone and email validation
  it('3. validates Name, Phone, and Email format and prevents submission with invalid values', async () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    // Clear name
    const nameInput = screen.getByTestId('input-edit-lead-name');
    fireEvent.change(nameInput, { target: { value: '' } });

    // Invalid phone (too short)
    const phoneInput = screen.getByTestId('input-edit-lead-phone');
    fireEvent.change(phoneInput, { target: { value: '123' } });

    // Invalid email
    const emailInput = screen.getByTestId('input-edit-lead-email');
    fireEvent.change(emailInput, { target: { value: 'not-an-email' } });

    // Submit
    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    expect(screen.getByText('Contact name is required.')).toBeInTheDocument();
    expect(screen.getByText(/Phone number must contain between 7 and 15 digits/i)).toBeInTheDocument();
    expect(screen.getByText('Please enter a valid email address.')).toBeInTheDocument();
    expect(api.contacts.updateContact).not.toHaveBeenCalled();
  });

  // 4. Tag addition and removal with duplicate prevention
  it('4. allows adding new tags, removing tags, and prevents duplicate tags', () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    // Initial tags: vip, enterprise
    expect(screen.getByTestId('tag-chip-vip')).toBeInTheDocument();

    // Try adding duplicate tag 'vip'
    const tagInput = screen.getByTestId('input-add-tag');
    fireEvent.change(tagInput, { target: { value: 'vip' } });
    const addTagBtn = screen.getByTestId('btn-add-tag');
    fireEvent.click(addTagBtn);

    // Still only 1 'vip' tag
    expect(screen.getAllByTestId('tag-chip-vip').length).toBe(1);

    // Add new unique tag 'priority'
    fireEvent.change(tagInput, { target: { value: 'priority' } });
    fireEvent.click(addTagBtn);
    expect(screen.getByTestId('tag-chip-priority')).toBeInTheDocument();

    // Remove 'enterprise' tag
    const removeEnterpriseBtn = screen.getByTestId('btn-remove-tag-enterprise');
    fireEvent.click(removeEnterpriseBtn);
    expect(screen.queryByTestId('tag-chip-enterprise')).not.toBeInTheDocument();
  });

  // 5. Status and stage updates
  it('5. updates Status and Stage dropdown values', async () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    const statusSelect = screen.getByTestId('select-edit-lead-status');
    fireEvent.change(statusSelect, { target: { value: 'OPTED_OUT' } });

    const stageSelect = screen.getByTestId('select-edit-lead-stage');
    fireEvent.change(stageSelect, { target: { value: 'DEMO' } });

    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({
          status: 'OPTED_OUT',
          stage: 'DEMO',
          optedOut: true,
        })
      );
    });
  });

  // 6. Expected Business update & validation
  it('6. validates and updates Expected Business numeric value', async () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    const businessInput = screen.getByTestId('input-edit-lead-expected-business');

    // Test negative value
    fireEvent.change(businessInput, { target: { value: '-500' } });
    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    expect(screen.getByText('Expected business must be a non-negative number.')).toBeInTheDocument();
    expect(api.contacts.updateContact).not.toHaveBeenCalled();

    // Test valid positive value
    fireEvent.change(businessInput, { target: { value: '50000' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({
          expectedBusiness: 50000,
        })
      );
    });
  });

  // 7. Custom column addition, editing, and duplicate prevention
  it('7. supports adding custom columns, editing values, and prevents duplicate column names', async () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact2} // starts with empty customFields
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    // Add first column
    const addColBtn = screen.getByTestId('btn-add-custom-column');
    fireEvent.click(addColBtn);

    const nameInputs = screen.getAllByPlaceholderText(/Column Name/i);
    expect(nameInputs.length).toBe(1);
    fireEvent.change(nameInputs[0], { target: { value: 'Designation' } });

    const valInputs = screen.getAllByPlaceholderText('Value');
    fireEvent.change(valInputs[0], { target: { value: 'VP Engineering' } });

    // Add second column with duplicate name 'Designation'
    fireEvent.click(addColBtn);
    const updatedNameInputs = screen.getAllByPlaceholderText(/Column Name/i);
    expect(updatedNameInputs.length).toBe(2);
    fireEvent.change(updatedNameInputs[1], { target: { value: 'Designation' } });

    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    expect(screen.getByText(/Duplicate column name: "Designation"/i)).toBeInTheDocument();
    expect(api.contacts.updateContact).not.toHaveBeenCalled();

    // Fix duplicate column name to 'Department'
    fireEvent.change(updatedNameInputs[1], { target: { value: 'Department' } });
    const updatedValInputs = screen.getAllByPlaceholderText('Value');
    fireEvent.change(updatedValInputs[1], { target: { value: 'Technology' } });

    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith(
        'c2',
        expect.objectContaining({
          customFields: {
            Designation: 'VP Engineering',
            Department: 'Technology',
          },
        })
      );
    });
  });

  // 8. Cancel without saving
  it('8. closes modal without saving when Cancel is clicked', () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    const nameInput = screen.getByTestId('input-edit-lead-name');
    fireEvent.change(nameInput, { target: { value: 'Unsaved Name Change' } });

    const cancelBtn = screen.getByTestId('btn-cancel-edit-lead');
    fireEvent.click(cancelBtn);

    expect(handleClose).toHaveBeenCalledTimes(1);
    expect(api.contacts.updateContact).not.toHaveBeenCalled();
    expect(handleSuccess).not.toHaveBeenCalled();
  });

  // 9. Successful save and Customer 360 refresh
  it('9. persists updates and triggers Customer 360 refresh in ContactsView', async () => {
    render(<ContactsView />);

    await waitFor(() => {
      expect(screen.getByTestId('contacts-table')).toBeInTheDocument();
    });

    // Open Customer 360 drawer for contact c1
    fireEvent.click(screen.getByTestId('contact-row-c1'));

    await waitFor(() => {
      expect(screen.getByTestId('contact-360-drawer')).toBeInTheDocument();
    });

    // Click "Edit Details"
    fireEvent.click(screen.getByTestId('btn-360-edit-lead'));

    await waitFor(() => {
      expect(screen.getByTestId('edit-lead-modal')).toBeInTheDocument();
    });

    // Modify name
    const nameInput = screen.getByTestId('input-edit-lead-name');
    fireEvent.change(nameInput, { target: { value: 'Aarav Sharma Updated' } });

    // Save Changes
    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({
          name: 'Aarav Sharma Updated',
        })
      );
    });

    // Drawer refreshed with updated contact data
    await waitFor(() => {
      expect(screen.queryByTestId('edit-lead-modal')).not.toBeInTheDocument();
      expect(api.contacts.get360Profile).toHaveBeenCalledWith('c1');
    });
  });

  // 10. Backend failure handling
  it('10. handles backend API failure gracefully by displaying error banner inside modal', async () => {
    vi.mocked(api.contacts.updateContact).mockRejectedValueOnce(
      new Error('A contact with phone number +919876543210 already exists.')
    );

    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact1}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(screen.getByTestId('edit-lead-error-banner')).toBeInTheDocument();
      expect(
        screen.getByText('A contact with phone number +919876543210 already exists.')
      ).toBeInTheDocument();
    });

    // Modal remains open so user does not lose input
    expect(screen.getByTestId('edit-lead-modal')).toBeInTheDocument();
    expect(handleSuccess).not.toHaveBeenCalled();
    expect(handleClose).not.toHaveBeenCalled();
  });

  // 11. Workspace authorization & correct contact target
  it('11. targets only the selected contact id for updates', async () => {
    const handleClose = vi.fn();
    const handleSuccess = vi.fn();

    render(
      <EditLeadModal
        contact={mockContact2}
        isOpen={true}
        onClose={handleClose}
        onSaveSuccess={handleSuccess}
      />
    );

    const saveBtn = screen.getByTestId('btn-save-edit-lead');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(api.contacts.updateContact).toHaveBeenCalledWith(
        'c2',
        expect.objectContaining({
          name: 'Priya Patel',
          phone: '919876543211',
        })
      );
    });
  });

  // 12. Phone parsing utility helper test
  it('12. correctly parses international dial codes from raw phone numbers', () => {
    expect(parsePhoneNumber('919876543210')).toEqual({
      dialCode: '+91',
      nationalNumber: '9876543210',
    });
    expect(parsePhoneNumber('+14155552671')).toEqual({
      dialCode: '+1',
      nationalNumber: '4155552671',
    });
    expect(parsePhoneNumber('971501234567')).toEqual({
      dialCode: '+971',
      nationalNumber: '501234567',
    });
    expect(parsePhoneNumber('447911123456')).toEqual({
      dialCode: '+44',
      nationalNumber: '7911123456',
    });
  });
});

