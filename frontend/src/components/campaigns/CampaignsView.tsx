import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { formatDate, formatPhone } from '../../utils/format';
import type {
  Campaign,
  CampaignRecipient,
  Template,
  Segment,
  CampaignSafetySummary,
} from '../../types';
import {
  Send,
  Plus,
  Play,
  Pause,
  RotateCcw,
  Ban,
  CheckCircle2,
  Clock,
  AlertCircle,
  ShieldCheck,
  Search,
  Filter,
  Eye,
  PhoneCall,
  CheckCheck,
  X,
  Radio,
  Sparkles,
} from 'lucide-react';
import './CampaignsView.css';

const STATUS_CONFIG: Record<
  string,
  { label: string; color: string; bg: string; border: string }
> = {
  DRAFT: { label: 'Draft', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.12)', border: 'rgba(148, 163, 184, 0.25)' },
  PENDING_TEST: { label: 'Pending Test', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', border: 'rgba(245, 158, 11, 0.25)' },
  SCHEDULED: { label: 'Scheduled', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.12)', border: 'rgba(56, 189, 248, 0.25)' },
  DISPATCHING: { label: 'Dispatching', color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', border: 'rgba(16, 185, 129, 0.25)' },
  PAUSED: { label: 'Paused', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', border: 'rgba(245, 158, 11, 0.25)' },
  COMPLETED: { label: 'Completed', color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', border: 'rgba(16, 185, 129, 0.25)' },
  CANCELLED: { label: 'Cancelled', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)', border: 'rgba(239, 68, 68, 0.25)' },
  FAILED: { label: 'Failed', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)', border: 'rgba(239, 68, 68, 0.25)' },
};

export const CampaignsView: React.FC = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Create Campaign Wizard
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [createForm, setCreateForm] = useState({
    name: '',
    description: '',
    templateId: '',
    segmentId: '',
    templateParameters: [] as string[],
    templateHeaderImage: '',
    isScheduled: false,
    scheduledAt: '',
  });
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const selectedCampaignTemplate = useMemo(() => {
    return templates.find((t) => t._id === createForm.templateId) || null;
  }, [templates, createForm.templateId]);

  const isCampaignImageHeader = useMemo(() => {
    const hComp = selectedCampaignTemplate?.components?.find((c) => c.type === 'HEADER');
    return hComp?.format === 'IMAGE';
  }, [selectedCampaignTemplate]);

  // Detail / Control Drawer
  const [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(null);
  const [recipients, setRecipients] = useState<CampaignRecipient[]>([]);
  const [isRecipientsLoading, setIsRecipientsLoading] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [preflightData, setPreflightData] = useState<CampaignSafetySummary | null>(null);
  const [previews, setPreviews] = useState<Array<{ recipientPhone: string; renderedBody: string }>>([]);

  // Test send modal
  const [isTestSendOpen, setIsTestSendOpen] = useState<boolean>(false);
  const [testPhone, setTestPhone] = useState<string>('');
  const [testResult, setTestResult] = useState<string | null>(null);

  const fetchCampaigns = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.campaigns.listCampaigns({
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
      });
      if (res.success) {
        setCampaigns(res.campaigns || []);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load campaigns');
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);

  // Load templates & segments when opening create wizard
  useEffect(() => {
    if (isCreateOpen) {
      api.templates.listTemplates().then((res) => {
        if (res.success) setTemplates(res.templates || []);
      }).catch(() => {});

      api.segments.listSegments().then((res) => {
        if (res.success) setSegments(res.segments || []);
      }).catch(() => {});
    }
  }, [isCreateOpen]);

  const handleOpenDetail = async (campaign: Campaign) => {
    setSelectedCampaign(campaign);
    setPreflightData(campaign.safetySummary || null);
    setPreviews([]);
    setIsRecipientsLoading(true);
    try {
      const res = await api.campaigns.getRecipients(campaign._id, { limit: 20 });
      if (res.success) {
        setRecipients(res.recipients || []);
      }
    } catch {
      // Ignore
    } finally {
      setIsRecipientsLoading(false);
    }
  };

  const handleCloseDetail = () => {
    setSelectedCampaign(null);
    setRecipients([]);
    setPreflightData(null);
    setPreviews([]);
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.name || !createForm.templateId) {
      setCreateError('Campaign name and WhatsApp template are required.');
      return;
    }

    setIsSubmitting(true);
    setCreateError(null);
    try {
      const res = await api.campaigns.createCampaign({
        name: createForm.name.trim(),
        description: createForm.description.trim() || undefined,
        templateId: createForm.templateId,
        segmentId: createForm.segmentId || undefined,
        templateParameters: createForm.templateParameters.length > 0 ? createForm.templateParameters : undefined,
        templateHeaderImage: createForm.templateHeaderImage.trim() || undefined,
        schedule: createForm.isScheduled && createForm.scheduledAt ? {
          isScheduled: true,
          scheduledAt: createForm.scheduledAt,
        } : undefined,
      });

      if (res.success) {
        setIsCreateOpen(false);
        setCreateForm({
          name: '',
          description: '',
          templateId: '',
          segmentId: '',
          templateParameters: [],
          templateHeaderImage: '',
          isScheduled: false,
          scheduledAt: '',
        });
        fetchCampaigns();
      }
    } catch (err: any) {
      setCreateError(err?.message || 'Failed to create campaign');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Actions
  const runPreflight = async () => {
    if (!selectedCampaign) return;
    setActionLoading('validate');
    try {
      const res = await api.campaigns.validateCampaign(selectedCampaign._id);
      if (res.success) {
        setPreflightData(res.safetySummary);
        fetchCampaigns();
      }
    } catch (err: any) {
      alert(`Validation error: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const runPreview = async () => {
    if (!selectedCampaign) return;
    setActionLoading('preview');
    try {
      const res = await api.campaigns.previewCampaign(selectedCampaign._id, 3);
      if (res.success) {
        setPreviews(res.previews || []);
      }
    } catch (err: any) {
      alert(`Preview error: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCampaign || !testPhone) return;
    setActionLoading('test');
    setTestResult(null);
    try {
      const res = await api.campaigns.sendTestMessage(selectedCampaign._id, testPhone.trim());
      if (res.success) {
        setTestResult(`Test message dispatched! Message ID: ${res.messageId}`);
      }
    } catch (err: any) {
      setTestResult(`Error: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const triggerCampaignSend = async () => {
    if (!selectedCampaign) return;
    if (!window.confirm(`Are you sure you want to trigger campaign "${selectedCampaign.name}"?`)) return;
    setActionLoading('send');
    try {
      const res = await api.campaigns.triggerCampaign(selectedCampaign._id);
      if (res.success) {
        setSelectedCampaign(res.campaign);
        fetchCampaigns();
      }
    } catch (err: any) {
      alert(`Trigger failed: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const triggerDispatch = async () => {
    if (!selectedCampaign) return;
    setActionLoading('dispatch');
    try {
      const res = await api.campaigns.dispatchCampaign(selectedCampaign._id, 50);
      if (res.success) {
        alert(`Dispatched ${res.dispatchedCount} recipient jobs to Outbound Queue`);
        fetchCampaigns();
      }
    } catch (err: any) {
      alert(`Dispatch error: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handlePauseResume = async (action: 'pause' | 'resume') => {
    if (!selectedCampaign) return;
    setActionLoading(action);
    try {
      const res = action === 'pause'
        ? await api.campaigns.pauseCampaign(selectedCampaign._id)
        : await api.campaigns.resumeCampaign(selectedCampaign._id);

      if (res.success) {
        setSelectedCampaign(res.campaign);
        fetchCampaigns();
      }
    } catch (err: any) {
      alert(`Action failed: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleCancel = async () => {
    if (!selectedCampaign) return;
    if (!window.confirm('Are you sure you want to cancel this campaign? Pending recipients will not be sent.')) return;
    setActionLoading('cancel');
    try {
      const res = await api.campaigns.cancelCampaign(selectedCampaign._id);
      if (res.success) {
        setSelectedCampaign(res.campaign);
        fetchCampaigns();
      }
    } catch (err: any) {
      alert(`Cancel failed: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const handleReconcile = async () => {
    if (!selectedCampaign) return;
    setActionLoading('reconcile');
    try {
      const res = await api.campaigns.reconcileCampaign(selectedCampaign._id);
      if (res.success) {
        setSelectedCampaign(res.campaign);
        fetchCampaigns();
        alert('Campaign counters authoritatively reconciled against recipient ledger.');
      }
    } catch (err: any) {
      alert(`Reconcile failed: ${err.message}`);
    } finally {
      setActionLoading(null);
    }
  };

  const filteredCampaigns = campaigns.filter((c) =>
    search ? c.name.toLowerCase().includes(search.toLowerCase()) : true
  );

  return (
    <div className="campaigns-container" data-testid="campaigns-view">
      {/* Top Header Row */}
      <div className="campaigns-top-bar">
        <div className="campaigns-title-group">
          <h2>Broadcast Campaigns</h2>
          <span className="badge badge-neutral">{campaigns.length} Total</span>
        </div>

        {isAdmin && (
          <button
            type="button"
            className="btn-primary"
            onClick={() => setIsCreateOpen(true)}
            data-testid="btn-new-campaign"
          >
            <Plus size={16} />
            <span>Create Campaign</span>
          </button>
        )}
      </div>

      {/* Filter and Search Bar */}
      <div className="campaigns-filter-bar">
        <div className="search-box">
          <Search size={16} className="search-icon" />
          <input
            type="text"
            placeholder="Search campaigns by name..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="input-search-campaigns"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} className="search-clear">
              <X size={14} />
            </button>
          )}
        </div>

        <div className="filter-group">
          <Filter size={15} className="text-muted" />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="filter-select"
            data-testid="filter-campaign-status"
          >
            <option value="ALL">All Statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="SCHEDULED">Scheduled</option>
            <option value="DISPATCHING">Dispatching</option>
            <option value="COMPLETED">Completed</option>
            <option value="PAUSED">Paused</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>
      </div>

      {/* Campaign Cards / Table */}
      <div className="campaigns-list-wrapper">
        {error ? (
          <div className="campaigns-error-banner" role="alert">
            <AlertCircle size={18} />
            <span>{error}</span>
            <button type="button" onClick={fetchCampaigns} className="btn-retry">
              Retry
            </button>
          </div>
        ) : isLoading ? (
          <div className="campaigns-loading">
            <div className="loading-spinner" />
            <p>Loading campaigns...</p>
          </div>
        ) : filteredCampaigns.length === 0 ? (
          <div className="campaigns-empty" data-testid="campaigns-empty-state">
            <Send size={40} className="text-muted" />
            <h3>No campaigns found</h3>
            <p>
              {search || statusFilter !== 'ALL'
                ? 'No campaigns match your active search or filters.'
                : 'Create your first targeted WhatsApp broadcast campaign.'}
            </p>
            {isAdmin && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => setIsCreateOpen(true)}
                style={{ marginTop: '0.5rem' }}
              >
                <Plus size={16} /> New Campaign
              </button>
            )}
          </div>
        ) : (
          <div className="campaigns-grid" data-testid="campaigns-grid">
            {filteredCampaigns.map((camp) => {
              const statusCfg = STATUS_CONFIG[camp.status] || STATUS_CONFIG.DRAFT;
              const sent = camp.counters?.sent || 0;
              const delivered = camp.counters?.delivered || 0;
              const read = camp.counters?.read || 0;
              const failed = camp.counters?.failed || 0;
              const targeted = camp.counters?.targeted || 0;

              const deliveryRate = sent > 0 ? Math.round((delivered / sent) * 100) : 0;
              const readRate = sent > 0 ? Math.round((read / sent) * 100) : 0;

              return (
                <div
                  key={camp._id}
                  className="campaign-card"
                  onClick={() => handleOpenDetail(camp)}
                  data-testid={`campaign-card-${camp._id}`}
                >
                  <div className="campaign-card-header">
                    <div className="camp-title-block">
                      <h4 className="camp-name">{camp.name}</h4>
                      <span className="camp-date">{formatDate(camp.createdAt)}</span>
                    </div>
                    <span
                      className="status-pill"
                      style={{
                        color: statusCfg.color,
                        backgroundColor: statusCfg.bg,
                        borderColor: statusCfg.border,
                      }}
                    >
                      {statusCfg.label}
                    </span>
                  </div>

                  {camp.description && (
                    <p className="camp-desc">{camp.description}</p>
                  )}

                  {/* Progress Bars */}
                  <div className="camp-metrics-box">
                    <div className="metric-row">
                      <span className="metric-lbl">Audience:</span>
                      <span className="metric-val font-mono">{targeted} contacts</span>
                    </div>

                    <div className="progress-bar-track">
                      <div
                        className="progress-bar-fill emerald"
                        style={{ width: `${Math.min(100, (sent / (targeted || 1)) * 100)}%` }}
                        title={`Sent: ${sent}`}
                      />
                    </div>

                    <div className="metric-breakdown">
                      <span className="breakdown-item text-emerald">
                        <CheckCircle2 size={12} /> {sent} Sent
                      </span>
                      <span className="breakdown-item text-sky">
                        <CheckCheck size={12} /> {delivered} Delivered ({deliveryRate}%)
                      </span>
                      <span className="breakdown-item text-indigo">
                        <Eye size={12} /> {read} Read ({readRate}%)
                      </span>
                      {failed > 0 && (
                        <span className="breakdown-item text-danger">
                          <AlertCircle size={12} /> {failed} Failed
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="camp-card-footer">
                    <span className="template-badge">
                      Template: {camp.templateName || (typeof camp.templateId === 'object' ? (camp.templateId as any).name : 'Standard')}
                    </span>
                    <button
                      type="button"
                      className="btn-ghost btn-xs text-emerald"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenDetail(camp);
                      }}
                    >
                      Manage Execution →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Campaign Modal */}
      {isCreateOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <h3>Create WhatsApp Broadcast Campaign</h3>
              <button type="button" className="btn-ghost" onClick={() => setIsCreateOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateCampaign}>
              <div className="modal-body">
                {createError && (
                  <div className="modal-error-banner" role="alert">
                    <AlertCircle size={16} />
                    <span>{createError}</span>
                  </div>
                )}

                <div className="form-group">
                  <label htmlFor="camp-name">Campaign Name*</label>
                  <input
                    id="camp-name"
                    type="text"
                    required
                    placeholder="e.g. Diwali Festive Flash Sale 2026"
                    value={createForm.name}
                    onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                    data-testid="input-campaign-name"
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="camp-desc">Description</label>
                  <textarea
                    id="camp-desc"
                    rows={2}
                    placeholder="Internal marketing brief or target objective..."
                    value={createForm.description}
                    onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="camp-template">Approved WhatsApp Template*</label>
                  <select
                    id="camp-template"
                    required
                    value={createForm.templateId}
                    onChange={(e) => {
                      const tplId = e.target.value;
                      const selected = templates.find((t) => t._id === tplId);
                      const vCount = selected?.variableCount || 0;
                      const bodyComp = selected?.components?.find((c) => c.type === 'BODY');
                      const fallbackExamples = bodyComp?.example?.body_text?.[0] || [];
                      const initialParams: string[] = [];
                      for (let i = 0; i < vCount; i++) {
                        const def = selected?.defaults?.variables?.[String(i + 1)] || fallbackExamples[i] || '';
                        initialParams.push(def);
                      }
                      const defMedia = selected?.defaults?.headerMedia;
                      const defImg =
                        defMedia?.url ||
                        (defMedia?.mediaAssetId ? `/api/templates/media/${defMedia.mediaAssetId}` : '') ||
                        (selected?.mediaAssetId ? `/api/templates/media/${selected.mediaAssetId}` : '') ||
                        (selected?.mediaAsset?.url || '');
                      setCreateForm({
                        ...createForm,
                        templateId: tplId,
                        templateParameters: initialParams,
                        templateHeaderImage: defImg,
                      });
                    }}
                    data-testid="select-campaign-template"
                  >
                    <option value="">Select an approved template...</option>
                    {templates.map((tpl) => (
                      <option key={tpl._id} value={tpl._id}>
                        {tpl.name} ({tpl.language}) — {tpl.category} [{tpl.status}]
                      </option>
                    ))}
                  </select>
                </div>

                {/* Selected Template Defaults / Personalization Section */}
                {selectedCampaignTemplate && (
                  <div style={{ marginTop: '0.5rem', marginBottom: '1rem', padding: '0.75rem', background: 'var(--bg-subtle, rgba(255,255,255,0.03))', borderRadius: '8px', border: '1px solid var(--border-color, rgba(255,255,255,0.08))' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>
                      Template Defaults &amp; Personalization
                    </div>

                    {/* Header Media Preview / Override */}
                    {isCampaignImageHeader && (
                      <div style={{ marginBottom: '0.75rem' }}>
                        <label style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'block', marginBottom: '0.25rem' }}>
                          Header Image {createForm.templateHeaderImage ? '(Template Default / Configured)' : '(Optional override)'}
                        </label>
                        {createForm.templateHeaderImage && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
                            <img src={createForm.templateHeaderImage} alt="Header Preview" style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--border-color)' }} />
                            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Using template default media</span>
                          </div>
                        )}
                        <input
                          type="text"
                          className="form-input"
                          style={{ fontSize: '0.8rem', padding: '0.35rem 0.5rem', width: '100%' }}
                          placeholder="Image URL override (leave blank to use default)"
                          value={createForm.templateHeaderImage}
                          onChange={(e) => setCreateForm({ ...createForm, templateHeaderImage: e.target.value })}
                        />
                      </div>
                    )}

                    {/* Parameters & Personalization Tokens */}
                    {(selectedCampaignTemplate.variableCount || 0) > 0 && (
                      <div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.35rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Parameters ({selectedCampaignTemplate.variableCount}):</span>
                          <span style={{ fontSize: '0.7rem' }}>Click token to insert</span>
                        </div>
                        {Array.from({ length: selectedCampaignTemplate.variableCount || 0 }).map((_, idx) => (
                          <div key={idx} style={{ marginBottom: '0.5rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.2rem' }}>
                              <span style={{ fontSize: '0.75rem', fontWeight: 600, minWidth: 40 }}>&#123;&#123;{idx + 1}&#125;&#125;:</span>
                              <input
                                type="text"
                                style={{ flex: 1, fontSize: '0.8rem', padding: '0.3rem 0.5rem' }}
                                className="form-input"
                                placeholder={`Value for {{${idx + 1}}}`}
                                value={createForm.templateParameters[idx] || ''}
                                onChange={(e) => {
                                  const updated = [...createForm.templateParameters];
                                  updated[idx] = e.target.value;
                                  setCreateForm({ ...createForm, templateParameters: updated });
                                }}
                              />
                            </div>
                            <div style={{ display: 'flex', gap: '0.3rem', marginLeft: 48 }}>
                              {['{{first_name}}', '{{name}}', '{{phone}}', '{{email}}'].map((token) => (
                                <button
                                  key={token}
                                  type="button"
                                  onClick={() => {
                                    const updated = [...createForm.templateParameters];
                                    updated[idx] = token;
                                    setCreateForm({ ...createForm, templateParameters: updated });
                                  }}
                                  style={{
                                    fontSize: '0.65rem',
                                    padding: '0.1rem 0.35rem',
                                    borderRadius: 3,
                                    border: '1px solid var(--border-color, rgba(255,255,255,0.15))',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: 'var(--text-secondary)',
                                  }}
                                >
                                  +{token}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="form-group">
                  <label htmlFor="camp-segment">Target Audience Segment</label>
                  <select
                    id="camp-segment"
                    value={createForm.segmentId}
                    onChange={(e) => setCreateForm({ ...createForm, segmentId: e.target.value })}
                    data-testid="select-campaign-segment"
                  >
                    <option value="">All Opted-In Marketing Contacts</option>
                    {segments.map((seg) => (
                      <option key={seg._id} value={seg._id}>
                        {seg.name} ({seg.type})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="schedule-toggle-section">
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={createForm.isScheduled}
                      onChange={(e) => setCreateForm({ ...createForm, isScheduled: e.target.checked })}
                    />
                    <span>Schedule for future execution</span>
                  </label>

                  {createForm.isScheduled && (
                    <div className="form-group" style={{ marginTop: '0.5rem' }}>
                      <label htmlFor="camp-schedule-time">Scheduled Date & Time (UTC)</label>
                      <input
                        id="camp-schedule-time"
                        type="datetime-local"
                        value={createForm.scheduledAt}
                        onChange={(e) => setCreateForm({ ...createForm, scheduledAt: e.target.value })}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setIsCreateOpen(false)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={isSubmitting}
                  data-testid="submit-create-campaign"
                >
                  {isSubmitting ? 'Creating...' : 'Create Draft'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Campaign Detail & Controls Drawer */}
      {selectedCampaign && (
        <div className="drawer-backdrop" onClick={handleCloseDetail}>
          <div
            className="drawer-panel"
            onClick={(e) => e.stopPropagation()}
            data-testid="campaign-detail-drawer"
            style={{ maxWidth: 520 }}
          >
            <div className="drawer-header">
              <div>
                <h3>{selectedCampaign.name}</h3>
                <span className="font-mono text-muted text-xs">{selectedCampaign._id}</span>
              </div>
              <button type="button" className="btn-ghost" onClick={handleCloseDetail}>
                <X size={20} />
              </button>
            </div>

            <div className="drawer-body">
              {/* Status Header */}
              <div className="detail-status-card">
                <div className="status-row">
                  <span className="text-muted text-xs">Status:</span>
                  <span className="badge badge-success">{selectedCampaign.status}</span>
                </div>
                <div className="status-row" style={{ marginTop: '0.4rem' }}>
                  <span className="text-muted text-xs">Created:</span>
                  <span className="text-xs">{formatDate(selectedCampaign.createdAt)}</span>
                </div>
              </div>

              {/* Counters Grid */}
              <div className="drawer-section">
                <h5 className="drawer-section-title">
                  <Radio size={14} /> Authoritative Counters
                </h5>
                <div className="counters-grid">
                  <div className="counter-item">
                    <span className="cnt-num">{selectedCampaign.counters?.targeted || 0}</span>
                    <span className="cnt-lbl">Targeted</span>
                  </div>
                  <div className="counter-item">
                    <span className="cnt-num text-emerald">{selectedCampaign.counters?.sent || 0}</span>
                    <span className="cnt-lbl">Sent</span>
                  </div>
                  <div className="counter-item">
                    <span className="cnt-num text-sky">{selectedCampaign.counters?.delivered || 0}</span>
                    <span className="cnt-lbl">Delivered</span>
                  </div>
                  <div className="counter-item">
                    <span className="cnt-num text-indigo">{selectedCampaign.counters?.read || 0}</span>
                    <span className="cnt-lbl">Read</span>
                  </div>
                  <div className="counter-item">
                    <span className="cnt-num text-danger">{selectedCampaign.counters?.failed || 0}</span>
                    <span className="cnt-lbl">Failed</span>
                  </div>
                  <div className="counter-item">
                    <span className="cnt-num text-muted">{selectedCampaign.counters?.excluded || 0}</span>
                    <span className="cnt-lbl">Excluded</span>
                  </div>
                </div>
              </div>

              {/* Action Controls for Admin */}
              {isAdmin && (
                <div className="drawer-section">
                  <h5 className="drawer-section-title">
                    <Sparkles size={14} /> Execution Controls
                  </h5>
                  <div className="actions-button-grid">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={runPreflight}
                      disabled={actionLoading !== null}
                      data-testid="btn-preflight"
                    >
                      <ShieldCheck size={14} className="text-emerald" /> Preflight Score
                    </button>

                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={runPreview}
                      disabled={actionLoading !== null}
                      data-testid="btn-preview"
                    >
                      <Eye size={14} /> Sample Preview
                    </button>

                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => setIsTestSendOpen(true)}
                      disabled={actionLoading !== null}
                      data-testid="btn-test-send"
                    >
                      <PhoneCall size={14} /> Send Test Message
                    </button>

                    {selectedCampaign.status === 'DRAFT' || selectedCampaign.status === 'READY_TO_DEPLOY' ? (
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        onClick={triggerCampaignSend}
                        disabled={actionLoading !== null}
                        data-testid="btn-trigger-send"
                      >
                        <Play size={14} /> Start Broadcast
                      </button>
                    ) : null}

                    {selectedCampaign.status === 'DISPATCHING' && (
                      <>
                        <button
                          type="button"
                          className="btn-primary btn-sm"
                          onClick={triggerDispatch}
                          disabled={actionLoading !== null}
                        >
                          <Send size={14} /> Dispatch Batch
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => handlePauseResume('pause')}
                          disabled={actionLoading !== null}
                        >
                          <Pause size={14} /> Pause Campaign
                        </button>
                      </>
                    )}

                    {selectedCampaign.status === 'PAUSED' && (
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        onClick={() => handlePauseResume('resume')}
                        disabled={actionLoading !== null}
                      >
                        <Play size={14} /> Resume Campaign
                      </button>
                    )}

                    {selectedCampaign.status !== 'CANCELLED' && selectedCampaign.status !== 'COMPLETED' && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm text-danger"
                        onClick={handleCancel}
                        disabled={actionLoading !== null}
                      >
                        <Ban size={14} /> Cancel Campaign
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={handleReconcile}
                      disabled={actionLoading !== null}
                      title="Re-aggregate counters atomically"
                    >
                      <RotateCcw size={14} /> Reconcile Ledger
                    </button>
                  </div>
                </div>
              )}

              {/* Preflight Summary Output */}
              {preflightData && (
                <div className="drawer-section preflight-box">
                  <h5 className="drawer-section-title text-emerald">
                    <ShieldCheck size={14} /> Preflight Safety Summary
                  </h5>
                  <div className="preflight-grid">
                    <div>Audience: <strong>{preflightData.totalAudience}</strong></div>
                    <div>Eligible: <strong className="text-emerald">{preflightData.eligibleContacts}</strong></div>
                    <div>Missing Consent: <strong className="text-amber">{preflightData.missingConsentCount}</strong></div>
                    <div>Opted Out: <strong className="text-danger">{preflightData.optedOutCount}</strong></div>
                  </div>
                </div>
              )}

              {/* Sample Previews */}
              {previews.length > 0 && (
                <div className="drawer-section">
                  <h5 className="drawer-section-title">
                    <Eye size={14} /> Rendered Message Previews
                  </h5>
                  {previews.map((p, i) => (
                    <div key={i} className="preview-bubble">
                      <span className="preview-phone font-mono text-xs">{formatPhone(p.recipientPhone)}</span>
                      <p className="preview-text">{p.renderedBody}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* Recipient Audit Log */}
              <div className="drawer-section">
                <h5 className="drawer-section-title">
                  <Clock size={14} /> Recipient Delivery Log
                </h5>
                {isRecipientsLoading ? (
                  <div className="contacts-loading">
                    <div className="loading-spinner" />
                  </div>
                ) : recipients.length === 0 ? (
                  <p className="text-muted text-xs">No recipient records queued yet.</p>
                ) : (
                  <div className="recipients-mini-table">
                    {recipients.map((r) => (
                      <div key={r._id} className="recipient-row">
                        <span className="font-mono text-xs">{formatPhone(r.phone)}</span>
                        <span className={`badge ${r.status === 'DELIVERED' ? 'badge-success' : r.status === 'SENT' ? 'badge-info' : 'badge-neutral'}`}>
                          {r.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Test Message Send Modal */}
      {isTestSendOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <h3>Send Test Broadcast Message</h3>
              <button type="button" className="btn-ghost" onClick={() => setIsTestSendOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleSendTest}>
              <div className="modal-body">
                {testResult && (
                  <div className={`modal-error-banner ${testResult.startsWith('Error') ? '' : 'text-emerald'}`}>
                    <span>{testResult}</span>
                  </div>
                )}
                <div className="form-group">
                  <label htmlFor="test-phone">Test Recipient Phone*</label>
                  <input
                    id="test-phone"
                    type="tel"
                    required
                    placeholder="e.g. 919876543210"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    data-testid="input-test-phone"
                  />
                  <span className="form-help">
                    Must be an active WhatsApp number capable of receiving test templates.
                  </span>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn-secondary" onClick={() => setIsTestSendOpen(false)}>
                  Close
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={actionLoading === 'test'}
                  data-testid="submit-test-send"
                >
                  {actionLoading === 'test' ? 'Sending...' : 'Send Test'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
