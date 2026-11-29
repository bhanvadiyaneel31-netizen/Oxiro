import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Mail,
  FileText,
  Upload,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Loader2,
  RefreshCw,
  LogOut,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api } from '../../api/client';
import './SyncGmailModal.css';

interface GoogleSyncStatus {
  connected: boolean;
  googleEmail?: string;
  lastSyncedAt?: string;
  syncedContactsCount: number;
  status: string;
  lastError?: string;
  isGoogleConfigured: boolean;
}

interface ImportSummary {
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  invalidCount: number;
  skippedCount: number;
  errors: Array<{ row: number; phone?: string; name?: string; error: string }>;
}

interface SyncGmailModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const SyncGmailModal: React.FC<SyncGmailModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const [syncStatus, setSyncStatus] = useState<GoogleSyncStatus | null>(null);
  const [isLoadingStatus, setIsLoadingStatus] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isUploadingCsv, setIsUploadingCsv] = useState(false);
  const [csvSummary, setCsvSummary] = useState<ImportSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [showErrorList, setShowErrorList] = useState(false);

  const csvInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      loadSyncStatus();
      setCsvSummary(null);
      setErrorMessage(null);
      setInfoMessage(null);
    }
  }, [isOpen]);

  const loadSyncStatus = async () => {
    try {
      setIsLoadingStatus(true);
      const res = await api.contacts.getGoogleSyncStatus();
      if (res.success) {
        setSyncStatus(res);
      }
    } catch {
      // Graceful fallback if backend offline or during tests
    } finally {
      setIsLoadingStatus(false);
    }
  };

  if (!isOpen) return null;

  const handleConnectGoogle = async () => {
    try {
      setIsConnecting(true);
      setErrorMessage(null);
      const res = await api.contacts.getGoogleAuthUrl();
      if (res.configured && res.authUrl) {
        window.location.href = res.authUrl;
      } else {
        setInfoMessage(
          res.message ||
            'Google OAuth client ID is not configured in environment variables. You can import contacts instantly using the "Choose Google Contacts CSV" button below.'
        );
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to initiate Google authorization.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      setIsConnecting(true);
      const res = await api.contacts.disconnectGoogleSync();
      if (res.success) {
        await loadSyncStatus();
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to disconnect account.');
    } finally {
      setIsConnecting(false);
    }
  };

  const handleGoogleCsvChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const file = e.target.files[0];

    if (!file.name.toLowerCase().endsWith('.csv')) {
      setErrorMessage('Please select a valid CSV file exported from Google Contacts.');
      return;
    }

    try {
      setIsUploadingCsv(true);
      setErrorMessage(null);
      setInfoMessage(null);
      setCsvSummary(null);

      const res = await api.contacts.importGoogleContactsCsv(file);
      if (res.success && res.summary) {
        setCsvSummary(res.summary);
        if (res.summary.importedCount > 0) {
          onSuccess();
        }
        await loadSyncStatus();
      } else {
        setErrorMessage(res.error || 'Failed to import Google Contacts CSV.');
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Error importing Google Contacts CSV.');
    } finally {
      setIsUploadingCsv(false);
      if (csvInputRef.current) {
        csvInputRef.current.value = '';
      }
    }
  };

  return (
    <div className="sync-modal-overlay" onClick={onClose} data-testid="sync-gmail-overlay">
      <div
        className="sync-modal-container"
        onClick={(e) => e.stopPropagation()}
        data-testid="sync-gmail-modal"
      >
        {/* Header */}
        <div className="sync-modal-header">
          <h2 className="sync-modal-title">Sync Contacts from Gmail</h2>
          <button
            type="button"
            className="sync-modal-close"
            onClick={onClose}
            aria-label="Close modal"
            data-testid="btn-close-sync-modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="sync-modal-body">
          {/* Messages */}
          {errorMessage && (
            <div className="sync-alert-error" role="alert">
              <AlertCircle size={16} />
              <span>{errorMessage}</span>
            </div>
          )}

          {infoMessage && (
            <div className="sync-alert-info">
              <AlertTriangle size={16} />
              <span>{infoMessage}</span>
            </div>
          )}

          {/* Card 1: Sync from Gmail / Google Contacts */}
          <div className="sync-card">
            <div className="sync-card-top">
              <div className="sync-card-icon-box mail-box">
                <Mail size={20} className="icon-mail" />
              </div>
              <div className="sync-card-header-content">
                <h3 className="sync-card-heading">Sync from Gmail / Google Contacts</h3>
                <p className="sync-card-description">
                  Connect your Google account once. After that, just press{' '}
                  <strong style={{ color: '#f8fafc' }}>Sync</strong> to pull only the contacts
                  you've added or changed on your phone — no re-login each time.
                </p>
              </div>
            </div>

            {/* Connection Actions */}
            {syncStatus?.connected ? (
              <div className="sync-connected-box">
                <div className="connected-status-row">
                  <div className="connected-indicator">
                    <span className="dot-green" />
                    <span className="connected-email">
                      {syncStatus.googleEmail || 'Google Account Connected'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-disconnect"
                    onClick={handleDisconnect}
                    disabled={isConnecting || isSyncing}
                    title="Disconnect Google Account"
                  >
                    <LogOut size={14} />
                    <span>Disconnect</span>
                  </button>
                </div>

                <div className="connected-meta-row">
                  <span>
                    Synced: {syncStatus.syncedContactsCount} contact
                    {syncStatus.syncedContactsCount === 1 ? '' : 's'}
                  </span>
                  {syncStatus.lastSyncedAt && (
                    <span>Last synced: {new Date(syncStatus.lastSyncedAt).toLocaleString()}</span>
                  )}
                </div>

                <button
                  type="button"
                  className="btn-sync-now"
                  onClick={async () => {
                    setIsSyncing(true);
                    await loadSyncStatus();
                    setIsSyncing(false);
                  }}
                  disabled={isSyncing}
                >
                  <RefreshCw size={15} className={isSyncing ? 'spinner-icon' : ''} />
                  <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn-connect-gmail"
                onClick={handleConnectGoogle}
                disabled={isConnecting}
                data-testid="btn-connect-gmail"
              >
                {isConnecting ? (
                  <Loader2 size={16} className="spinner-icon" />
                ) : (
                  <Mail size={16} />
                )}
                <span>Connect Gmail</span>
              </button>
            )}
          </div>

          {/* Divider with OR */}
          <div className="sync-divider-row">
            <div className="sync-divider-line" />
            <span className="sync-divider-text">OR</span>
            <div className="sync-divider-line" />
          </div>

          {/* Card 2: Import Google Contacts CSV File */}
          <div className="sync-card">
            <div className="sync-card-top">
              <div className="sync-card-icon-box file-box">
                <FileText size={20} className="icon-file" />
              </div>
              <div className="sync-card-header-content">
                <h3 className="sync-card-heading">Import Google Contacts CSV File</h3>
                <p className="sync-card-description">
                  Exported contacts from{' '}
                  <span style={{ color: '#10b981', textDecoration: 'underline' }}>
                    Google Contacts
                  </span>{' '}
                  as CSV? Select file below.
                </p>
              </div>
            </div>

            {/* CSV Import Results */}
            {csvSummary && (
              <div className="sync-csv-summary-box" data-testid="google-csv-summary">
                <div className="summary-pill-row">
                  <div className="summary-pill summary-imported">
                    <CheckCircle2 size={15} />
                    <span>{csvSummary.importedCount} Imported</span>
                  </div>
                  <div className="summary-pill summary-duplicates">
                    <AlertTriangle size={15} />
                    <span>{csvSummary.duplicateCount} Duplicates</span>
                  </div>
                  <div className="summary-pill summary-invalid">
                    <AlertCircle size={15} />
                    <span>{csvSummary.invalidCount} Invalid</span>
                  </div>
                </div>

                {csvSummary.errors && csvSummary.errors.length > 0 && (
                  <div className="sync-errors-accordion">
                    <button
                      type="button"
                      className="btn-toggle-errors"
                      onClick={() => setShowErrorList(!showErrorList)}
                    >
                      <span>{csvSummary.errors.length} skipped details</span>
                      {showErrorList ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                    {showErrorList && (
                      <div className="errors-list-scroll">
                        {csvSummary.errors.map((err, idx) => (
                          <div key={idx} className="error-item">
                            <span className="error-row">Row {err.row}:</span>
                            <span className="error-desc">{err.error}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <input
              ref={csvInputRef}
              type="file"
              accept=".csv"
              style={{ display: 'none' }}
              onChange={handleGoogleCsvChange}
              data-testid="google-csv-file-input"
            />

            <button
              type="button"
              className="btn-choose-google-csv"
              onClick={() => csvInputRef.current?.click()}
              disabled={isUploadingCsv}
              data-testid="btn-choose-google-csv"
            >
              {isUploadingCsv ? (
                <>
                  <Loader2 size={16} className="spinner-icon" />
                  <span>Importing Google CSV...</span>
                </>
              ) : (
                <>
                  <Upload size={16} />
                  <span>Choose Google Contacts CSV</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SyncGmailModal;

