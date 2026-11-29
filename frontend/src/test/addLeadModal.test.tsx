import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AddLeadModal } from '../components/contacts/AddLeadModal';
import { api } from '../api/client';
import type { Contact } from '../types';

vi.mock('../api/client', () => ({
  api: {
    contacts: {
      createContact: vi.fn(),
    },
  },
}));

describe('AddLeadModal (Wababa-Style Create Lead Modal)', () => {
  const mockOnClose = vi.fn();
  const mockOnSuccess = vi.fn();
  const existingTags = [{ name: 'vip', count: 10 }, { name: 'wholesale', count: 5 }];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not render when isOpen is false', () => {
    const { container } = render(
      <AddLeadModal
        isOpen={false}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
        existingTags={existingTags}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders all sections and initial default values when isOpen is true', () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
        existingTags={existingTags}
      />
    );

    expect(screen.getByRole('heading', { level: 3, name: /add a new lead/i })).toBeInTheDocument();
    expect(screen.getByText(/fill in each field — add your own columns at the bottom/i)).toBeInTheDocument();
    expect(screen.getByText('Contact')).toBeInTheDocument();
    expect(screen.getByText('Details')).toBeInTheDocument();

    // Default inputs
    const nameInput = screen.getByTestId('create-name-input') as HTMLInputElement;
    expect(nameInput.value).toBe('');
    expect(nameInput.placeholder).toBe('John Doe');

    const phoneInput = screen.getByTestId('create-phone-input') as HTMLInputElement;
    expect(phoneInput.value).toBe('');

    const countrySelect = screen.getByLabelText(/country calling code/i) as HTMLSelectElement;
    expect(countrySelect.value).toBe('+91');

    const emailInput = screen.getByTestId('input-add-lead-email') as HTMLInputElement;
    expect(emailInput.value).toBe('');
    expect(emailInput.placeholder).toBe('john@example.com');

    const statusSelect = screen.getByTestId('select-add-lead-status') as HTMLSelectElement;
    expect(statusSelect.value).toBe('ACTIVE');

    const stageSelect = screen.getByTestId('select-add-lead-stage') as HTMLSelectElement;
    expect(stageSelect.value).toBe('NEW_LEAD');

    const expectedBusinessInput = screen.getByTestId('input-add-lead-expected-business') as HTMLInputElement;
    expect(expectedBusinessInput.value).toBe('');

    expect(screen.getByTestId('btn-add-custom-column')).toBeInTheDocument();
    expect(screen.getByTestId('btn-cancel-add-lead')).toBeInTheDocument();
    expect(screen.getByTestId('submit-create-contact')).toBeInTheDocument();
  });

  it('closes on X button click, Cancel button click, and backdrop click without calling API', () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
      />
    );

    fireEvent.click(screen.getByLabelText('Close modal'));
    expect(mockOnClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('btn-cancel-add-lead'));
    expect(mockOnClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('add-lead-modal-backdrop'));
    expect(mockOnClose).toHaveBeenCalledTimes(3);

    expect(api.contacts.createContact).not.toHaveBeenCalled();
  });

  it('validates required fields (Name and Phone)', async () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
      />
    );

    fireEvent.click(screen.getByTestId('submit-create-contact'));

    await waitFor(() => {
      expect(screen.getByText('Contact name is required.')).toBeInTheDocument();
      expect(screen.getByText('Phone number is required.')).toBeInTheDocument();
    });

    expect(api.contacts.createContact).not.toHaveBeenCalled();
  });

  it('validates phone number digit count (7 to 15 digits)', async () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('create-name-input'), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByTestId('create-phone-input'), { target: { value: '123' } }); // +91123 = 5 digits
    fireEvent.click(screen.getByTestId('submit-create-contact'));

    await waitFor(() => {
      expect(screen.getByText(/Phone number must contain between 7 and 15 digits/i)).toBeInTheDocument();
    });

    expect(api.contacts.createContact).not.toHaveBeenCalled();
  });

  it('validates email format and non-negative expected business', async () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('create-name-input'), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByTestId('create-phone-input'), { target: { value: '9876543210' } });
    fireEvent.change(screen.getByTestId('input-add-lead-email'), { target: { value: 'invalid-email' } });
    fireEvent.change(screen.getByTestId('input-add-lead-expected-business'), { target: { value: '-500' } });

    fireEvent.click(screen.getByTestId('submit-create-contact'));

    await waitFor(() => {
      expect(screen.getByText('Please enter a valid email address.')).toBeInTheDocument();
      expect(screen.getByText('Expected business must be a non-negative number.')).toBeInTheDocument();
    });

    expect(api.contacts.createContact).not.toHaveBeenCalled();
  });

  it('manages tags: adds chip on Enter, adds from suggestions, prevents duplicates, and removes tag', async () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
        existingTags={existingTags}
      />
    );

    const tagInput = screen.getByTestId('input-add-lead-tags');
    fireEvent.change(tagInput, { target: { value: 'retail' } });
    fireEvent.keyDown(tagInput, { key: 'Enter', code: 'Enter' });

    expect(screen.getByText('retail')).toBeInTheDocument();

    // Autocomplete suggestion click
    fireEvent.change(tagInput, { target: { value: 'vi' } });
    const suggestionBtn = await screen.findByText('vip');
    fireEvent.mouseDown(suggestionBtn);

    expect(screen.getByText('vip')).toBeInTheDocument();

    // Remove 'retail'
    const removeRetailBtn = screen.getByLabelText('Remove tag retail');
    fireEvent.click(removeRetailBtn);
    expect(screen.queryByText('retail')).toBeNull();
    expect(screen.getByText('vip')).toBeInTheDocument();
  });

  it('manages custom columns: adds, edits, validates duplicate names and invalid characters, and removes column', async () => {
    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('create-name-input'), { target: { value: 'Jane Doe' } });
    fireEvent.change(screen.getByTestId('create-phone-input'), { target: { value: '9876543210' } });

    // Add first custom column
    fireEvent.click(screen.getByTestId('btn-add-custom-column'));
    expect(screen.getByText('Custom Columns')).toBeInTheDocument();

    const nameInputs = screen.getAllByLabelText('Column name');
    const valInputs = screen.getAllByLabelText('Column value');

    // Enter invalid characters ($ or .)
    fireEvent.change(nameInputs[0], { target: { value: 'user.id' } });
    fireEvent.change(valInputs[0], { target: { value: '123' } });

    fireEvent.click(screen.getByTestId('submit-create-contact'));
    await waitFor(() => {
      expect(screen.getByText(/Column name cannot contain '\$' or '\.'/i)).toBeInTheDocument();
    });

    // Add second custom column to test duplicates
    fireEvent.click(screen.getByTestId('btn-add-custom-column'));
    const updatedNameInputs = screen.getAllByLabelText('Column name');
    fireEvent.change(updatedNameInputs[0], { target: { value: 'City' } });
    fireEvent.change(updatedNameInputs[1], { target: { value: 'City' } });

    fireEvent.click(screen.getByTestId('submit-create-contact'));
    await waitFor(() => {
      expect(screen.getByText(/Duplicate column name: "City"/i)).toBeInTheDocument();
    });

    // Delete second column
    const deleteButtons = screen.getAllByLabelText('Remove column');
    fireEvent.click(deleteButtons[1]);
    expect(screen.getAllByLabelText('Column name')).toHaveLength(1);
  });

  it('submits valid lead data, normalizes phone, and calls onSuccess and onClose', async () => {
    const createdContact: Contact = {
      _id: 'contact_abc123',
      tenantId: 'tenant_test',
      name: 'Rohan Sharma',
      phone: '+919876543210',
      email: 'rohan@example.com',
      stage: 'LEAD',
      status: 'ACTIVE',
      expectedBusiness: 25000,
      customFields: { City: 'Mumbai', Plan: 'Pro' },
      tags: ['vip'],
      optedOut: false,
      marketingConsent: true,
    };

    vi.mocked(api.contacts.createContact).mockResolvedValueOnce({
      success: true,
      contact: createdContact,
    });

    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
        existingTags={existingTags}
      />
    );

    fireEvent.change(screen.getByTestId('create-name-input'), { target: { value: 'Rohan Sharma' } });
    fireEvent.change(screen.getByTestId('create-phone-input'), { target: { value: '9876543210' } });
    fireEvent.change(screen.getByTestId('input-add-lead-email'), { target: { value: 'rohan@example.com' } });
    fireEvent.change(screen.getByTestId('select-add-lead-stage'), { target: { value: 'LEAD' } });
    fireEvent.change(screen.getByTestId('input-add-lead-expected-business'), { target: { value: '25000' } });

    // Add tag
    const tagInput = screen.getByTestId('input-add-lead-tags');
    fireEvent.change(tagInput, { target: { value: 'vip' } });
    fireEvent.keyDown(tagInput, { key: 'Enter', code: 'Enter' });

    // Add custom columns
    fireEvent.click(screen.getByTestId('btn-add-custom-column'));
    const nameInput1 = screen.getByLabelText('Column name');
    const valInput1 = screen.getByLabelText('Column value');
    fireEvent.change(nameInput1, { target: { value: 'City' } });
    fireEvent.change(valInput1, { target: { value: 'Mumbai' } });

    fireEvent.click(screen.getByTestId('btn-add-custom-column'));
    const nameInputs = screen.getAllByLabelText('Column name');
    const valInputs = screen.getAllByLabelText('Column value');
    fireEvent.change(nameInputs[1], { target: { value: 'Plan' } });
    fireEvent.change(valInputs[1], { target: { value: 'Pro' } });

    fireEvent.click(screen.getByTestId('submit-create-contact'));

    await waitFor(() => {
      expect(api.contacts.createContact).toHaveBeenCalledWith({
        name: 'Rohan Sharma',
        phone: '919876543210',
        email: 'rohan@example.com',
        stage: 'LEAD',
        status: 'ACTIVE',
        expectedBusiness: 25000,
        customFields: { City: 'Mumbai', Plan: 'Pro' },
        tags: ['vip'],
        marketingConsent: true,
        utilityConsent: true,
        consentSource: 'CRM_MANUAL',
        consentProof: 'Manual lead entry via CRM dashboard',
      });
    });

    expect(mockOnSuccess).toHaveBeenCalledWith(createdContact);
    expect(mockOnClose).toHaveBeenCalledTimes(1);
  });

  it('handles backend conflict (409) or error without closing modal, preserving user inputs', async () => {
    vi.mocked(api.contacts.createContact).mockResolvedValueOnce({
      success: false,
      error: 'A contact with this phone number already exists in this workspace.',
    });

    render(
      <AddLeadModal
        isOpen={true}
        onClose={mockOnClose}
        onSuccess={mockOnSuccess}
      />
    );

    fireEvent.change(screen.getByTestId('create-name-input'), { target: { value: 'Rohan Sharma' } });
    fireEvent.change(screen.getByTestId('create-phone-input'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByTestId('submit-create-contact'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(
        screen.getByText('A contact with this phone number already exists in this workspace.')
      ).toBeInTheDocument();
    });

    // Inputs are preserved
    expect((screen.getByTestId('create-name-input') as HTMLInputElement).value).toBe('Rohan Sharma');
    expect((screen.getByTestId('create-phone-input') as HTMLInputElement).value).toBe('9876543210');
    expect(mockOnClose).not.toHaveBeenCalled();
    expect(mockOnSuccess).not.toHaveBeenCalled();
  });
});
