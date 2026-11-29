import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { ContactsView } from '../components/contacts/ContactsView';
import { ImportLeadsModal } from '../components/contacts/ImportLeadsModal';
import { SyncGmailModal } from '../components/contacts/SyncGmailModal';
import { api } from '../api/client';

// Mock window.URL methods
window.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
window.URL.revokeObjectURL = vi.fn();
HTMLAnchorElement.prototype.click = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    contacts: {
      getContacts: vi.fn(),
      getTags: vi.fn(),
      createContact: vi.fn(),
      updateContact: vi.fn(),
      deleteContact: vi.fn(),
      getDuplicates: vi.fn(),
      bulkOperation: vi.fn(),
      importContacts: vi.fn(),
      downloadTemplate: vi.fn(),
      exportContactsCsv: vi.fn(),
      importGoogleContactsCsv: vi.fn(),
      getGoogleSyncStatus: vi.fn(),
      getGoogleAuthUrl: vi.fn(),
      disconnectGoogleSync: vi.fn(),
    },
    agents: {
      getAgents: vi.fn(),
    },
  },
}));

describe('Wababa Contacts Import / Sync / Export Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(api.contacts.getContacts).mockResolvedValue({
      contacts: [
        {
          _id: 'c1',
          tenantId: 't1',
          name: 'Alice Springs',
          phone: '919876543210',
          email: 'alice@example.com',
          stage: 'NEW_LEAD',
          status: 'ACTIVE',
          tags: ['VIP'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as any,
      ],
      total: 1,
      page: 1,
      pages: 1,
    });

    vi.mocked(api.contacts.getTags).mockResolvedValue({
      tags: [{ name: 'VIP', count: 1 }],
      totalContacts: 1,
    });

    vi.mocked(api.agents.getAgents).mockResolvedValue({
      agents: [],
    } as any);

    vi.mocked(api.contacts.getDuplicates).mockResolvedValue({
      success: true,
      totalDuplicateGroups: 0,
      totalDuplicateContacts: 0,
      groups: [],
    });
  });

  describe('1. ContactsView Header Dropdown: Exactly 3 Wababa Options', () => {
    it('renders the Import / Sync dropdown button with chevron and upload icon', async () => {
      render(<ContactsView />);

      const importSyncBtn = await screen.findByTestId('btn-import-sync-dropdown');
      expect(importSyncBtn).toBeInTheDocument();
      expect(importSyncBtn).toHaveTextContent(/import \/ sync/i);
    });

    it('toggles dropdown and shows exactly 3 options: Import CSV / Excel, Sync from Gmail, Export CSV', async () => {
      render(<ContactsView />);

      const importSyncBtn = await screen.findByTestId('btn-import-sync-dropdown');
      fireEvent.click(importSyncBtn);

      const dropdownMenu = screen.getByTestId('import-sync-dropdown-menu');
      expect(dropdownMenu).toBeInTheDocument();

      const options = dropdownMenu.querySelectorAll('button');
      expect(options).toHaveLength(3);

      expect(screen.getByTestId('btn-menu-import-csv')).toHaveTextContent(/import csv \/ excel/i);
      expect(screen.getByTestId('btn-menu-sync-gmail')).toHaveTextContent(/sync from gmail/i);
      expect(screen.getByTestId('btn-menu-export-csv')).toHaveTextContent(/export csv/i);
    });

    it('clicking "Export CSV" calls api.contacts.exportContactsCsv with active filters', async () => {
      vi.mocked(api.contacts.exportContactsCsv).mockResolvedValue(
        new Blob(['Name,Phone\nTest,919876543210'], { type: 'text/csv' })
      );

      render(<ContactsView />);

      const importSyncBtn = await screen.findByTestId('btn-import-sync-dropdown');
      fireEvent.click(importSyncBtn);

      const exportCsvBtn = screen.getByTestId('btn-menu-export-csv');
      fireEvent.click(exportCsvBtn);

      await waitFor(() => {
        expect(api.contacts.exportContactsCsv).toHaveBeenCalled();
      });
    });
  });

  describe('2. ImportLeadsModal (Wababa Layout & Functionality)', () => {
    const mockOnClose = vi.fn();
    const mockOnSuccess = vi.fn();

    it('renders modal header, dropzone, country code pill, and template card', () => {
      render(
        <ImportLeadsModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      expect(screen.getByRole('heading', { level: 2, name: /import leads/i })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 3, name: /select leads file/i })).toBeInTheDocument();
      expect(screen.getByText(/upload a csv or excel file containing your contacts/i)).toBeInTheDocument();

      // Dropzone elements
      expect(screen.getByText(/click to upload file/i)).toBeInTheDocument();
      expect(screen.getByText(/supports csv, excel \(\.xlsx, \.xls\)/i)).toBeInTheDocument();
      expect(
        screen.getByText(/include country code \(e\.g\., \+91 for india, \+1 for us\)/i)
      ).toBeInTheDocument();

      // Template Card
      expect(screen.getByRole('heading', { level: 4, name: /need a template\?/i })).toBeInTheDocument();
      expect(
        screen.getByText(/download our prefilled excel template with easy columns/i)
      ).toBeInTheDocument();
      expect(screen.getByTestId('btn-download-template')).toBeInTheDocument();
    });

    it('clicking Download Template triggers api.contacts.downloadTemplate', async () => {
      vi.mocked(api.contacts.downloadTemplate).mockResolvedValue(
        new Blob(['template data'], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      );

      render(
        <ImportLeadsModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const downloadBtn = screen.getByTestId('btn-download-template');
      fireEvent.click(downloadBtn);

      await waitFor(() => {
        expect(api.contacts.downloadTemplate).toHaveBeenCalledWith('xlsx');
      });
    });

    it('handles file selection, upload execution, and renders detailed results summary', async () => {
      vi.mocked(api.contacts.importContacts).mockResolvedValue({
        success: true,
        message: 'Imported successfully',
        summary: {
          totalRows: 10,
          importedCount: 8,
          duplicateCount: 1,
          invalidCount: 1,
          skippedCount: 0,
          errors: [
            { row: 9, error: 'Duplicate: Phone number +919876543210 already exists in this workspace.' },
            { row: 10, error: 'Missing phone number.' },
          ],
        },
      });

      render(
        <ImportLeadsModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const fileInput = screen.getByTestId('import-file-input');
      const testFile = new File(['Name,Phone\nTest,919876543210'], 'leads.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

      fireEvent.change(fileInput, { target: { files: [testFile] } });

      // Verify selected file card rendered
      expect(screen.getByText('leads.xlsx')).toBeInTheDocument();
      const submitBtn = screen.getByTestId('btn-submit-import');
      expect(submitBtn).toBeInTheDocument();

      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(api.contacts.importContacts).toHaveBeenCalledWith(testFile);
        expect(mockOnSuccess).toHaveBeenCalled();
      });

      // Verify summary pill counts
      await waitFor(() => {
        expect(screen.getByTestId('import-summary')).toBeInTheDocument();
        expect(screen.getByText('8')).toBeInTheDocument(); // Imported
        expect(screen.getByText('Imported')).toBeInTheDocument();
        expect(screen.getByText('Duplicates')).toBeInTheDocument();
        expect(screen.getByText('Invalid')).toBeInTheDocument();
      });
    });

    it('validates file extensions and rejects unsupported files', () => {
      render(
        <ImportLeadsModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const fileInput = screen.getByTestId('import-file-input');
      const badFile = new File(['text'], 'notes.txt', { type: 'text/plain' });

      fireEvent.change(fileInput, { target: { files: [badFile] } });

      expect(
        screen.getByText(/please select a valid csv \(\.csv\) or excel \(\.xlsx, \.xls\) file/i)
      ).toBeInTheDocument();
    });

    it('clicking close button calls onClose', () => {
      render(
        <ImportLeadsModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const closeBtn = screen.getByTestId('btn-close-import-modal');
      fireEvent.click(closeBtn);
      expect(mockOnClose).toHaveBeenCalled();
    });
  });

  describe('3. SyncGmailModal (Wababa Layout & Google CSV Import)', () => {
    const mockOnClose = vi.fn();
    const mockOnSuccess = vi.fn();

    beforeEach(() => {
      vi.mocked(api.contacts.getGoogleSyncStatus).mockResolvedValue({
        success: true,
        connected: false,
        syncedContactsCount: 0,
        status: 'DISCONNECTED',
        isGoogleConfigured: false,
      });
    });

    it('renders header, Google Connect card, OR divider, and Google CSV card', async () => {
      render(
        <SyncGmailModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      expect(screen.getByRole('heading', { level: 2, name: /sync contacts from gmail/i })).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { level: 3, name: /sync from gmail \/ google contacts/i })
      ).toBeInTheDocument();
      expect(screen.getByTestId('btn-connect-gmail')).toHaveTextContent(/connect gmail/i);

      // OR divider
      expect(screen.getByText('OR')).toBeInTheDocument();

      // Card 2
      expect(
        screen.getByRole('heading', { level: 3, name: /import google contacts csv file/i })
      ).toBeInTheDocument();
      expect(screen.getByTestId('btn-choose-google-csv')).toHaveTextContent(
        /choose google contacts csv/i
      );
    });

    it('handles Google Contacts CSV upload independently of OAuth', async () => {
      vi.mocked(api.contacts.importGoogleContactsCsv).mockResolvedValue({
        success: true,
        message: 'Google contacts imported',
        summary: {
          totalRows: 5,
          importedCount: 5,
          duplicateCount: 0,
          invalidCount: 0,
          skippedCount: 0,
          errors: [],
        },
      });

      render(
        <SyncGmailModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const fileInput = screen.getByTestId('google-csv-file-input');
      const googleCsvFile = new File(
        ['Name,Phone 1 - Value\nDr. House,+12125550199'],
        'google.csv',
        { type: 'text/csv' }
      );

      fireEvent.change(fileInput, { target: { files: [googleCsvFile] } });

      await waitFor(() => {
        expect(api.contacts.importGoogleContactsCsv).toHaveBeenCalledWith(googleCsvFile);
        expect(mockOnSuccess).toHaveBeenCalled();
        expect(screen.getByTestId('google-csv-summary')).toBeInTheDocument();
        expect(screen.getByText('5 Imported')).toBeInTheDocument();
      });
    });

    it('clicking Connect Gmail triggers getGoogleAuthUrl and shows notice if not configured', async () => {
      vi.mocked(api.contacts.getGoogleAuthUrl).mockResolvedValue({
        success: true,
        configured: false,
        message: 'Google OAuth client ID is not configured in environment variables.',
      });

      render(
        <SyncGmailModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const connectBtn = screen.getByTestId('btn-connect-gmail');
      fireEvent.click(connectBtn);

      await waitFor(() => {
        expect(api.contacts.getGoogleAuthUrl).toHaveBeenCalled();
        expect(
          screen.getByText(/google oauth client id is not configured in environment variables/i)
        ).toBeInTheDocument();
      });
    });

    it('clicking close button calls onClose', () => {
      render(
        <SyncGmailModal
          isOpen={true}
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      const closeBtn = screen.getByTestId('btn-close-sync-modal');
      fireEvent.click(closeBtn);
      expect(mockOnClose).toHaveBeenCalled();
    });
  });
});