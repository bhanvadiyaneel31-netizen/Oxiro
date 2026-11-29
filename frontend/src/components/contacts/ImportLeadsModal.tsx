import React, { useState, useRef } from 'react';
import {
  X,
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Loader2,
  Trash2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { api } from '../../api/client';
import './ImportLeadsModal.css';

interface ImportSummary {
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  invalidCount: number;
  skippedCount: number;
  errors: Array<{ row: number; phone?: string; name?: string; error: string }>;
}

interface ImportLeadsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const ImportLeadsModal: React.FC<ImportLeadsModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showErrorList, setShowErrorList] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      validateAndSetFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      validateAndSetFile(e.target.files[0]);
    }
  };

  const validateAndSetFile = (selectedFile: File) => {
    setErrorMessage(null);
    setSummary(null);

    const validExtensions = ['.csv', '.xlsx', '.xls'];
    const name = selectedFile.name.toLowerCase();
    const isValid = validExtensions.some((ext) => name.endsWith(ext));

    if (!isValid) {
      setErrorMessage('Please select a valid CSV (.csv) or Excel (.xlsx, .xls) file.');
      return;
    }

    if (selectedFile.size > 15 * 1024 * 1024) {
      setErrorMessage('File size exceeds 15MB limit.');
      return;
    }

    setFile(selectedFile);
  };

  const handleDownloadTemplate = async (format: 'xlsx' | 'csv' = 'xlsx') => {
    try {
      setIsDownloadingTemplate(true);
      const blob = await api.contacts.downloadTemplate(format);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `oxiro_contacts_template.${format}`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to download template.');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const handleUpload = async () => {
    if (!file) return;

    try {
      setIsUploading(true);
      setUploadProgress(25);
      setErrorMessage(null);

      // Simulated step progress
      const progressTimer = setInterval(() => {
        setUploadProgress((prev) => Math.min(prev + 20, 85));
      }, 150);

      const res = await api.contacts.importContacts(file);
      clearInterval(progressTimer);
      setUploadProgress(100);

      if (res.success && res.summary) {
        setSummary(res.summary);
        if (res.summary.importedCount > 0) {
          onSuccess();
        }
      } else {
        setErrorMessage(res.error || 'Import failed.');
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Error occurred while importing leads.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleReset = () => {
    setFile(null);
    setSummary(null);
    setErrorMessage(null);
    setUploadProgress(0);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  return (
    <div className="import-modal-overlay" onClick={onClose} data-testid="import-leads-overlay">
      <div
        className="import-modal-container"
        onClick={(e) => e.stopPropagation()}
        data-testid="import-leads-modal"
      >
        {/* Header */}
        <div className="import-modal-header">
          <h2 className="import-modal-title">Import Leads</h2>
          <button
            type="button"
            className="import-modal-close"
            onClick={onClose}
            aria-label="Close modal"
            data-testid="btn-close-import-modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="import-modal-body">
          {/* Card 1: Select Leads File */}
          <div className="import-card">
            <div className="import-card-header">
              <h3 className="import-card-title">Select Leads File</h3>
              <p className="import-card-subtitle">
                Upload a CSV or Excel file containing your contacts.
              </p>
            </div>

            {/* Error Banner */}
            {errorMessage && (
              <div className="import-alert-error" role="alert">
                <AlertCircle size={16} />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Summary Banner after import */}
            {summary && (
              <div className="import-summary-wrap" data-testid="import-summary">
                <div className="import-summary-grid">
                  <div className="summary-pill summary-imported">
                    <CheckCircle2 size={16} />
                    <div>
                      <span className="summary-count">{summary.importedCount}</span>
                      <span className="summary-label">Imported</span>
                    </div>
                  </div>
                  <div className="summary-pill summary-duplicates">
                    <AlertTriangle size={16} />
                    <div>
                      <span className="summary-count">{summary.duplicateCount}</span>
                      <span className="summary-label">Duplicates</span>
                    </div>
                  </div>
                  <div className="summary-pill summary-invalid">
                    <AlertCircle size={16} />
                    <div>
                      <span className="summary-count">{summary.invalidCount}</span>
                      <span className="summary-label">Invalid</span>
                    </div>
                  </div>
                </div>

                {summary.errors && summary.errors.length > 0 && (
                  <div className="import-errors-accordion">
                    <button
                      type="button"
                      className="btn-toggle-errors"
                      onClick={() => setShowErrorList(!showErrorList)}
                    >
                      <span>
                        {summary.errors.length} row{summary.errors.length > 1 ? 's' : ''} skipped or invalid
                      </span>
                      {showErrorList ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                    {showErrorList && (
                      <div className="errors-list-scroll">
                        {summary.errors.map((err, idx) => (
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

            {/* Dropzone or Selected File */}
            {!summary ? (
              <>
                {!file ? (
                  <div
                    className={`import-dropzone ${isDragging ? 'is-dragging' : ''}`}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onClick={() => fileInputRef.current?.click()}
                    data-testid="import-dropzone"
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".csv, .xlsx, .xls"
                      className="import-file-input"
                      onChange={handleFileInputChange}
                      style={{ display: 'none' }}
                      data-testid="import-file-input"
                    />

                    <div className="dropzone-icon-circle">
                      <Upload size={22} className="dropzone-upload-icon" />
                    </div>

                    <div className="dropzone-text-main">Click to upload file</div>
                    <div className="dropzone-text-sub">Supports CSV, Excel (.xlsx, .xls)</div>

                    <div className="dropzone-country-pill">
                      <span>Include country code (e.g., +91 for India, +1 for US)</span>
                    </div>
                  </div>
                ) : (
                  <div className="import-file-selected-card">
                    <div className="selected-file-info">
                      <FileSpreadsheet size={24} className="selected-file-icon" />
                      <div className="selected-file-details">
                        <div className="selected-file-name" title={file.name}>
                          {file.name}
                        </div>
                        <div className="selected-file-size">
                          {(file.size / 1024).toFixed(1)} KB
                        </div>
                      </div>
                      {!isUploading && (
                        <button
                          type="button"
                          className="btn-remove-file"
                          onClick={handleReset}
                          title="Remove file"
                        >
                          <Trash2 size={16} />
                        </button>
                      )}
                    </div>

                    {isUploading && (
                      <div className="upload-progress-container">
                        <div className="upload-progress-bar">
                          <div
                            className="upload-progress-fill"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                        <span className="upload-progress-text">Processing... {uploadProgress}%</span>
                      </div>
                    )}

                    <div className="import-actions-row">
                      <button
                        type="button"
                        className="btn-import-cancel"
                        onClick={handleReset}
                        disabled={isUploading}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn-import-submit"
                        onClick={handleUpload}
                        disabled={isUploading}
                        data-testid="btn-submit-import"
                      >
                        {isUploading ? (
                          <>
                            <Loader2 size={15} className="spinner-icon" />
                            <span>Importing...</span>
                          </>
                        ) : (
                          <>
                            <Upload size={15} />
                            <span>Import Leads</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="import-completed-actions">
                <button
                  type="button"
                  className="btn-import-another"
                  onClick={handleReset}
                >
                  Import Another File
                </button>
                <button
                  type="button"
                  className="btn-import-done"
                  onClick={onClose}
                >
                  Done
                </button>
              </div>
            )}
          </div>

          {/* Card 2: Need a template? */}
          <div className="import-template-card">
            <div className="template-card-text">
              <h4 className="template-card-title">Need a template?</h4>
              <p className="template-card-subtitle">
                Download our prefilled Excel template with easy columns: Name, Phone, Email, Tags,
                City, Company, and Notes.
              </p>
            </div>
            <button
              type="button"
              className="btn-download-template"
              onClick={() => handleDownloadTemplate('xlsx')}
              disabled={isDownloadingTemplate}
              data-testid="btn-download-template"
            >
              {isDownloadingTemplate ? (
                <Loader2 size={15} className="spinner-icon" />
              ) : (
                <Download size={15} />
              )}
              <span>Download Template</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ImportLeadsModal;

