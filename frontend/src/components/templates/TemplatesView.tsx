import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileText,
  Plus,
  RefreshCw,
  Search,
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  Smartphone,
  ExternalLink,
  ShieldAlert,
  Send,
  Layers,
  Sparkles,
  ChevronRight,
  Info,
  Check,
  X,
  Trash2,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type {
  Template,
  TemplateCategory,
  TemplateStatus,
  TemplateComponent,
} from '../../types';
import './TemplatesView.css';

export const TemplatesView: React.FC = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  // State
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // Selected for detail view
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusDetails, setStatusDetails] = useState<any | null>(null);

  // Sync state
  const [syncing, setSyncing] = useState(false);

  // Builder Modal
  const [showBuilder, setShowBuilder] = useState(false);
  const [builderName, setBuilderName] = useState('');
  const [builderCategory, setBuilderCategory] = useState<TemplateCategory>('MARKETING');
  const [builderLanguage, setBuilderLanguage] = useState('en_US');

  // Builder Components
  const [hasHeader, setHasHeader] = useState(false);
  const [headerFormat, setHeaderFormat] = useState<'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'>('TEXT');
  const [headerText, setHeaderText] = useState('');

  const [bodyText, setBodyText] = useState('Hello {{1}}, welcome to Oxiro! Your account is ready.');
  const [hasFooter, setHasFooter] = useState(false);
  const [footerText, setFooterText] = useState('Reply STOP to unsubscribe');

  const [buttons, setButtons] = useState<
    Array<{ type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phoneNumber?: string }>
  >([]);

  const [validating, setValidating] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[] | null>(null);
  const [validationPassed, setValidationPassed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Load Templates
  const loadTemplates = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const params: { category?: string; status?: string } = {};
      if (categoryFilter !== 'ALL') params.category = categoryFilter;
      if (statusFilter !== 'ALL') params.status = statusFilter;

      const res = await api.templates.listTemplates(params);
      if (res.success) {
        setTemplates(res.templates || []);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch templates');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, statusFilter]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  // Sync templates from Meta
  const handleSyncMeta = async () => {
    if (!isAdmin) return;
    try {
      setSyncing(true);
      setError(null);
      const res = await api.templates.syncTemplates();
      setActionSuccess(`Successfully synchronized ${res.synced ?? 0} templates with Meta Cloud API.`);
      await loadTemplates();
    } catch (err: any) {
      setError(err.message || 'Meta template synchronization failed');
    } finally {
      setSyncing(false);
    }
  };

  // Inspect submission state
  const handleCheckStatus = async (templateId: string) => {
    try {
      setCheckingStatus(true);
      const res = await api.templates.getSubmissionStatus(templateId);
      if (res.success) {
        setStatusDetails(res.state || res);
        setActionSuccess(`Live status retrieved: ${res.status || 'Synced'}`);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to check template status');
    } finally {
      setCheckingStatus(false);
    }
  };

  // Submit draft for review
  const handleSubmitDraft = async (templateId: string) => {
    if (!isAdmin) return;
    try {
      setSubmitting(true);
      setError(null);
      const res = await api.templates.submitForReview(templateId);
      if (res.success) {
        setActionSuccess('Template submitted to Meta for review!');
        setSelectedTemplate(res.template);
        await loadTemplates();
      }
    } catch (err: any) {
      setError(err.message || 'Template submission to Meta failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Parse variables in body
  const detectedVariables = useMemo(() => {
    const matches = bodyText.match(/\{\{(\d+)\}\}/g);
    if (!matches) return [];
    return Array.from(new Set(matches));
  }, [bodyText]);

  // Construct payload from builder
  const buildPayload = () => {
    const components: TemplateComponent[] = [];

    if (hasHeader) {
      if (headerFormat === 'TEXT') {
        components.push({
          type: 'HEADER',
          format: 'TEXT',
          text: headerText.trim(),
        });
      } else {
        components.push({
          type: 'HEADER',
          format: headerFormat,
        });
      }
    }

    components.push({
      type: 'BODY',
      text: bodyText.trim(),
    });

    if (hasFooter && footerText.trim()) {
      components.push({
        type: 'FOOTER',
        text: footerText.trim(),
      });
    }

    if (buttons.length > 0) {
      components.push({
        type: 'BUTTONS',
        buttons: buttons.map((b) => ({
          type: b.type,
          text: b.text.trim(),
          ...(b.type === 'URL' ? { url: b.url } : {}),
          ...(b.type === 'PHONE_NUMBER' ? { phoneNumber: b.phoneNumber } : {}),
        })),
      });
    }

    return {
      name: builderName.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_'),
      category: builderCategory,
      language: builderLanguage,
      components,
    };
  };

  // Validate draft
  const handleValidateDraft = async () => {
    try {
      setValidating(true);
      setValidationErrors(null);
      setValidationPassed(false);
      const payload = buildPayload();
      const res = await api.templates.validateDraft(payload);
      if (res.valid) {
        setValidationPassed(true);
        setActionSuccess('Draft passed all WhatsApp Meta template validation rules!');
      } else {
        setValidationErrors(res.errors || ['Validation failed']);
      }
    } catch (err: any) {
      setValidationErrors([err.message || 'Validation request failed']);
    } finally {
      setValidating(false);
    }
  };

  // Save or Save & Submit
  const handleSaveTemplate = async (submitNow: boolean) => {
    if (submitNow && !isAdmin) return;
    try {
      setSubmitting(true);
      setError(null);
      const payload = buildPayload();

      const res = await api.templates.createTemplate({
        ...payload,
        submit: submitNow,
      });

      if (res.success) {
        setActionSuccess(
          submitNow
            ? 'Template created and submitted to Meta!'
            : 'Template draft saved locally.'
        );
        setShowBuilder(false);
        resetBuilder();
        await loadTemplates();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to save template');
    } finally {
      setSubmitting(false);
    }
  };

  const resetBuilder = () => {
    setBuilderName('');
    setBuilderCategory('MARKETING');
    setBuilderLanguage('en_US');
    setHasHeader(false);
    setHeaderFormat('TEXT');
    setHeaderText('');
    setBodyText('Hello {{1}}, welcome to Oxiro! Your account is ready.');
    setHasFooter(false);
    setFooterText('Reply STOP to unsubscribe');
    setButtons([]);
    setValidationErrors(null);
    setValidationPassed(false);
  };

  // Filtered Templates
  const filteredTemplates = useMemo(() => {
    return templates.filter((t) => {
      const q = searchQuery.toLowerCase().trim();
      const nameMatch = t.name.toLowerCase().includes(q);
      const bodyComponent = t.components?.find((c) => c.type === 'BODY');
      const bodyMatch = bodyComponent?.text ? bodyComponent.text.toLowerCase().includes(q) : false;
      return !q || nameMatch || bodyMatch;
    });
  }, [templates, searchQuery]);

  // Helper for status badge
  const renderStatusBadge = (status: TemplateStatus) => {
    switch (status) {
      case 'APPROVED':
        return (
          <span className="badge badge-success">
            <CheckCircle2 size={13} /> Approved
          </span>
        );
      case 'PENDING':
      case 'SUBMITTED':
      case 'SUBMISSION_PENDING':
        return (
          <span className="badge badge-warning">
            <Clock size={13} /> Pending Meta Review
          </span>
        );
      case 'REJECTED':
        return (
          <span className="badge badge-danger">
            <XCircle size={13} /> Rejected
          </span>
        );
      case 'DRAFT':
      default:
        return (
          <span className="badge badge-neutral">
            <FileText size={13} /> Draft
          </span>
        );
    }
  };

  return (
    <div className="templates-container">
      {/* Notifications */}
      {actionSuccess && (
        <div className="alert-banner alert-success">
          <CheckCircle2 size={16} />
          <span>{actionSuccess}</span>
          <button className="alert-close" onClick={() => setActionSuccess(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="alert-banner alert-error">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button className="alert-close" onClick={() => setError(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header Bar */}
      <div className="templates-header">
        <div>
          <h1 className="templates-title">WhatsApp Templates</h1>
          <p className="templates-subtitle">
            Manage, build, and synchronize Meta Cloud API-approved message templates.
          </p>
        </div>
        <div className="templates-actions">
          <button
            className="btn btn-secondary"
            onClick={handleSyncMeta}
            disabled={syncing || !isAdmin}
            title={!isAdmin ? 'Admin role required to sync templates' : 'Sync with Meta WhatsApp Cloud'}
          >
            <RefreshCw size={15} className={syncing ? 'animate-spin' : ''} />
            <span>{syncing ? 'Syncing...' : 'Sync from Meta'}</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              resetBuilder();
              setShowBuilder(true);
            }}
          >
            <Plus size={16} />
            <span>Create Template</span>
          </button>
        </div>
      </div>

      {/* Filter Row */}
      <div className="templates-filters">
        <div className="search-box">
          <Search size={16} className="search-icon" />
          <input
            type="text"
            placeholder="Search templates by name or content..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button className="search-clear" onClick={() => setSearchQuery('')}>
              <X size={14} />
            </button>
          )}
        </div>

        <div className="filter-group">
          <label>Category:</label>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="select-input"
          >
            <option value="ALL">All Categories</option>
            <option value="MARKETING">Marketing</option>
            <option value="UTILITY">Utility</option>
            <option value="AUTHENTICATION">Authentication</option>
          </select>
        </div>

        <div className="filter-group">
          <label>Status:</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="select-input"
          >
            <option value="ALL">All Statuses</option>
            <option value="APPROVED">Approved</option>
            <option value="PENDING">Pending Review</option>
            <option value="REJECTED">Rejected</option>
            <option value="DRAFT">Draft</option>
          </select>
        </div>
      </div>

      {/* Templates Content */}
      {loading ? (
        <div className="templates-loading">
          <RefreshCw size={24} className="animate-spin" />
          <p>Loading WhatsApp templates...</p>
        </div>
      ) : filteredTemplates.length === 0 ? (
        <div className="templates-empty">
          <FileText size={48} className="empty-icon" />
          <h3>No Templates Found</h3>
          <p>
            {templates.length === 0
              ? 'No WhatsApp templates have been created or synchronized yet.'
              : 'No templates match your current filters.'}
          </p>
          {templates.length === 0 && (
            <div className="empty-actions">
              <button className="btn btn-primary" onClick={() => setShowBuilder(true)}>
                <Plus size={16} /> Create First Template
              </button>
              {isAdmin && (
                <button className="btn btn-secondary" onClick={handleSyncMeta} disabled={syncing}>
                  <RefreshCw size={15} /> Sync Existing Meta Templates
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="templates-grid">
          {filteredTemplates.map((template) => {
            const bodyComp = template.components?.find((c) => c.type === 'BODY');
            const headerComp = template.components?.find((c) => c.type === 'HEADER');
            return (
              <div
                key={template._id}
                className={`template-card ${selectedTemplate?._id === template._id ? 'selected' : ''}`}
                onClick={() => setSelectedTemplate(template)}
              >
                <div className="template-card-header">
                  <div className="template-title-wrap">
                    <h3 className="template-name">{template.name}</h3>
                    <div className="template-meta-pills">
                      <span className="pill pill-category">{template.category}</span>
                      <span className="pill pill-lang">{template.language}</span>
                    </div>
                  </div>
                  <div>{renderStatusBadge(template.status)}</div>
                </div>

                {template.rejectionReason && (
                  <div className="template-rejection-warning">
                    <ShieldAlert size={14} />
                    <span>Meta Reason: {template.rejectionReason}</span>
                  </div>
                )}

                <div className="template-card-body">
                  {headerComp && headerComp.text && (
                    <div className="template-preview-header">{headerComp.text}</div>
                  )}
                  <div className="template-preview-text">
                    {bodyComp?.text || 'No body content'}
                  </div>
                </div>

                <div className="template-card-footer">
                  <span className="var-count">
                    <Sparkles size={13} /> {template.variableCount || 0} variables
                  </span>
                  <span className="view-detail-btn">
                    View & Preview <ChevronRight size={14} />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Template Detail Drawer */}
      {selectedTemplate && (
        <div className="drawer-overlay" onClick={() => setSelectedTemplate(null)}>
          <div className="template-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <h2>{selectedTemplate.name}</h2>
                <div className="drawer-meta-tags">
                  <span className="pill pill-category">{selectedTemplate.category}</span>
                  <span className="pill pill-lang">{selectedTemplate.language}</span>
                  {renderStatusBadge(selectedTemplate.status)}
                </div>
              </div>
              <button className="drawer-close-btn" onClick={() => setSelectedTemplate(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="drawer-body">
              {/* WhatsApp Live Bubble Mockup */}
              <div className="preview-container">
                <div className="preview-label">
                  <Smartphone size={15} />
                  <span>WhatsApp Message Preview</span>
                </div>
                <div className="wa-phone-mockup">
                  <div className="wa-bubble">
                    {selectedTemplate.components?.map((comp, idx) => {
                      if (comp.type === 'HEADER') {
                        return (
                          <div key={idx} className="wa-header">
                            {comp.format === 'TEXT' ? (
                              <strong>{comp.text}</strong>
                            ) : (
                              <div className="wa-media-header">
                                <Layers size={18} />
                                <span>[{comp.format} Attachment]</span>
                              </div>
                            )}
                          </div>
                        );
                      }
                      if (comp.type === 'BODY') {
                        return (
                          <div key={idx} className="wa-body">
                            {comp.text}
                          </div>
                        );
                      }
                      if (comp.type === 'FOOTER') {
                        return (
                          <div key={idx} className="wa-footer">
                            {comp.text}
                          </div>
                        );
                      }
                      if (comp.type === 'BUTTONS' && comp.buttons) {
                        return (
                          <div key={idx} className="wa-buttons-container">
                            {comp.buttons.map((btn, bIdx) => (
                              <div key={bIdx} className="wa-button-pill">
                                {btn.type === 'URL' && <ExternalLink size={12} />}
                                <span>{btn.text}</span>
                              </div>
                            ))}
                          </div>
                        );
                      }
                      return null;
                    })}
                    <div className="wa-time-meta">
                      <span>12:00 PM</span>
                      <CheckCircle2 size={12} className="wa-read-icon" />
                    </div>
                  </div>
                </div>
              </div>

              {/* Status and Diagnostics */}
              <div className="template-diagnostics-card">
                <h4>Meta Cloud API Details</h4>
                <div className="diag-grid">
                  <div className="diag-item">
                    <span className="diag-label">Provider Template ID:</span>
                    <span className="diag-value">
                      {selectedTemplate.providerTemplateId || 'Not registered with Meta'}
                    </span>
                  </div>
                  <div className="diag-item">
                    <span className="diag-label">Variables:</span>
                    <span className="diag-value">{selectedTemplate.variableCount || 0}</span>
                  </div>
                  <div className="diag-item">
                    <span className="diag-label">Created At:</span>
                    <span className="diag-value">
                      {new Date(selectedTemplate.createdAt).toLocaleString()}
                    </span>
                  </div>
                  {selectedTemplate.lastSyncedAt && (
                    <div className="diag-item">
                      <span className="diag-label">Last Synced:</span>
                      <span className="diag-value">
                        {new Date(selectedTemplate.lastSyncedAt).toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>

                {statusDetails && (
                  <div className="live-status-box">
                    <div className="status-box-header">
                      <Info size={14} /> Live Status from Meta:
                    </div>
                    <pre>{JSON.stringify(statusDetails, null, 2)}</pre>
                  </div>
                )}

                <div className="diag-actions">
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleCheckStatus(selectedTemplate._id)}
                    disabled={checkingStatus}
                  >
                    <RefreshCw size={14} className={checkingStatus ? 'animate-spin' : ''} />
                    <span>Check Live Status</span>
                  </button>

                  {selectedTemplate.status === 'DRAFT' && (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => handleSubmitDraft(selectedTemplate._id)}
                      disabled={submitting || !isAdmin}
                      title={!isAdmin ? 'Admin role required to submit templates to Meta' : 'Submit template for Meta review'}
                    >
                      <Send size={14} />
                      <span>{submitting ? 'Submitting...' : 'Submit to Meta for Review'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Template Builder Modal */}
      {showBuilder && (
        <div className="modal-overlay">
          <div className="builder-modal">
            <div className="modal-header">
              <div className="modal-title-wrap">
                <h2>Create WhatsApp Template</h2>
                <span className="modal-subtitle">
                  Build and validate template payloads following Meta Cloud API specifications.
                </span>
              </div>
              <button className="modal-close-btn" onClick={() => setShowBuilder(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="builder-content">
              {/* Left Column: Form Fields */}
              <div className="builder-form">
                <div className="form-group">
                  <label>Template Name *</label>
                  <input
                    type="text"
                    placeholder="e.g. order_confirmation_v1"
                    value={builderName}
                    onChange={(e) =>
                      setBuilderName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))
                    }
                    className="text-input"
                  />
                  <small className="form-hint">
                    Lowercase alphanumeric characters and underscores only.
                  </small>
                </div>

                <div className="form-row">
                  <div className="form-group flex-1">
                    <label>Category *</label>
                    <select
                      value={builderCategory}
                      onChange={(e) => setBuilderCategory(e.target.value as TemplateCategory)}
                      className="select-input"
                    >
                      <option value="MARKETING">Marketing</option>
                      <option value="UTILITY">Utility</option>
                      <option value="AUTHENTICATION">Authentication</option>
                    </select>
                  </div>
                  <div className="form-group flex-1">
                    <label>Language *</label>
                    <select
                      value={builderLanguage}
                      onChange={(e) => setBuilderLanguage(e.target.value)}
                      className="select-input"
                    >
                      <option value="en_US">English (US)</option>
                      <option value="en_GB">English (UK)</option>
                      <option value="es_ES">Spanish (Spain)</option>
                      <option value="hi_IN">Hindi (India)</option>
                      <option value="pt_BR">Portuguese (Brazil)</option>
                    </select>
                  </div>
                </div>

                {/* Header Section */}
                <div className="builder-section">
                  <div className="section-header">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={hasHeader}
                        onChange={(e) => setHasHeader(e.target.checked)}
                      />
                      <span>Include Header (Optional)</span>
                    </label>
                  </div>
                  {hasHeader && (
                    <div className="section-body">
                      <div className="form-group">
                        <label>Header Type</label>
                        <div className="format-toggle">
                          {(['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'] as const).map((fmt) => (
                            <button
                              key={fmt}
                              type="button"
                              className={`toggle-pill ${headerFormat === fmt ? 'active' : ''}`}
                              onClick={() => setHeaderFormat(fmt)}
                            >
                              {fmt}
                            </button>
                          ))}
                        </div>
                      </div>
                      {headerFormat === 'TEXT' && (
                        <div className="form-group">
                          <label>Header Text (max 60 chars)</label>
                          <input
                            type="text"
                            maxLength={60}
                            placeholder="e.g. Order Update"
                            value={headerText}
                            onChange={(e) => setHeaderText(e.target.value)}
                            className="text-input"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Body Section */}
                <div className="builder-section">
                  <div className="section-header">
                    <label>Body Text *</label>
                    <span className="var-badge">
                      <Sparkles size={12} /> {detectedVariables.length} variable(s) detected
                    </span>
                  </div>
                  <div className="section-body">
                    <textarea
                      rows={5}
                      value={bodyText}
                      onChange={(e) => setBodyText(e.target.value)}
                      placeholder="Enter body text. Use {{1}}, {{2}} for variables."
                      className="textarea-input"
                    />
                    <small className="form-hint">
                      Variables must use curly braces: {`{{1}}`}, {`{{2}}`}. Avoid trailing variables.
                    </small>
                  </div>
                </div>

                {/* Footer Section */}
                <div className="builder-section">
                  <div className="section-header">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={hasFooter}
                        onChange={(e) => setHasFooter(e.target.checked)}
                      />
                      <span>Include Footer (Optional)</span>
                    </label>
                  </div>
                  {hasFooter && (
                    <div className="section-body">
                      <input
                        type="text"
                        maxLength={60}
                        placeholder="e.g. Reply STOP to opt out"
                        value={footerText}
                        onChange={(e) => setFooterText(e.target.value)}
                        className="text-input"
                      />
                    </div>
                  )}
                </div>

                {/* Buttons Section */}
                <div className="builder-section">
                  <div className="section-header">
                    <label>Interactive Buttons (Max 3)</label>
                    {buttons.length < 3 && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() =>
                          setButtons([
                            ...buttons,
                            { type: 'QUICK_REPLY', text: `Button ${buttons.length + 1}` },
                          ])
                        }
                      >
                        <Plus size={12} /> Add Button
                      </button>
                    )}
                  </div>
                  {buttons.length > 0 && (
                    <div className="buttons-list">
                      {buttons.map((btn, idx) => (
                        <div key={idx} className="builder-btn-row">
                          <select
                            value={btn.type}
                            onChange={(e) => {
                              const newType = e.target.value as any;
                              const updated = [...buttons];
                              updated[idx] = { ...updated[idx], type: newType };
                              setButtons(updated);
                            }}
                            className="select-input btn-type-select"
                          >
                            <option value="QUICK_REPLY">Quick Reply</option>
                            <option value="URL">URL Link</option>
                            <option value="PHONE_NUMBER">Call Phone</option>
                          </select>
                          <input
                            type="text"
                            placeholder="Button label"
                            value={btn.text}
                            onChange={(e) => {
                              const updated = [...buttons];
                              updated[idx].text = e.target.value;
                              setButtons(updated);
                            }}
                            className="text-input btn-label-input"
                          />
                          {btn.type === 'URL' && (
                            <input
                              type="url"
                              placeholder="https://example.com/order"
                              value={btn.url || ''}
                              onChange={(e) => {
                                const updated = [...buttons];
                                updated[idx].url = e.target.value;
                                setButtons(updated);
                              }}
                              className="text-input btn-url-input"
                            />
                          )}
                          {btn.type === 'PHONE_NUMBER' && (
                            <input
                              type="tel"
                              placeholder="+1234567890"
                              value={btn.phoneNumber || ''}
                              onChange={(e) => {
                                const updated = [...buttons];
                                updated[idx].phoneNumber = e.target.value;
                                setButtons(updated);
                              }}
                              className="text-input btn-phone-input"
                            />
                          )}
                          <button
                            type="button"
                            className="btn-icon-danger"
                            onClick={() => setButtons(buttons.filter((_, i) => i !== idx))}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Validation Feedback */}
                {validationErrors && validationErrors.length > 0 && (
                  <div className="validation-box validation-error">
                    <div className="val-title">
                      <AlertCircle size={15} /> Validation Failed:
                    </div>
                    <ul>
                      {validationErrors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {validationPassed && (
                  <div className="validation-box validation-success">
                    <Check size={15} /> Template draft conforms to Meta Cloud API constraints!
                  </div>
                )}
              </div>

              {/* Right Column: Live Phone Mockup Preview */}
              <div className="builder-preview">
                <div className="phone-frame">
                  <div className="phone-screen">
                    <div className="screen-header">
                      <div className="screen-avatar">O</div>
                      <div className="screen-user">
                        <strong>Oxiro Verified</strong>
                        <small>Business Account</small>
                      </div>
                    </div>
                    <div className="screen-chat">
                      <div className="wa-bubble">
                        {hasHeader && (
                          <div className="wa-header">
                            {headerFormat === 'TEXT' ? (
                              <strong>{headerText || 'Header Text'}</strong>
                            ) : (
                              <div className="wa-media-header">
                                <Layers size={16} /> [{headerFormat} Attachment]
                              </div>
                            )}
                          </div>
                        )}
                        <div className="wa-body">
                          {bodyText || 'Enter body text in the builder...'}
                        </div>
                        {hasFooter && footerText && (
                          <div className="wa-footer">{footerText}</div>
                        )}
                        {buttons.length > 0 && (
                          <div className="wa-buttons-container">
                            {buttons.map((btn, i) => (
                              <div key={i} className="wa-button-pill">
                                {btn.type === 'URL' && <ExternalLink size={12} />}
                                <span>{btn.text || `Button ${i + 1}`}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="wa-time-meta">
                          <span>12:00 PM</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Modal Footer Controls */}
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleValidateDraft}
                disabled={validating || !builderName.trim() || !bodyText.trim()}
              >
                <Sparkles size={14} className={validating ? 'animate-spin' : ''} />
                <span>{validating ? 'Validating...' : 'Validate Draft'}</span>
              </button>

              <div className="footer-right-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowBuilder(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => handleSaveTemplate(false)}
                  disabled={submitting || !builderName.trim() || !bodyText.trim()}
                >
                  Save as Draft
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => handleSaveTemplate(true)}
                  disabled={submitting || !isAdmin || !builderName.trim() || !bodyText.trim()}
                  title={!isAdmin ? 'Admin role required to submit to Meta' : 'Submit directly to Meta'}
                >
                  <Send size={14} />
                  <span>{submitting ? 'Submitting...' : 'Save & Submit to Meta'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
