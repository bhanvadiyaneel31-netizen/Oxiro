import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users,
  Plus,
  Search,
  Filter,
  RefreshCw,
  Eye,
  Trash2,
  Edit2,
  CheckCircle2,
  AlertCircle,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { Segment, SegmentCondition } from '../../types';
import './SegmentsView.css';

export const SegmentsView: React.FC = () => {
  // State
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'DYNAMIC' | 'STATIC'>('ALL');

  // Preview Drawer
  const [previewingSegment, setPreviewingSegment] = useState<Segment | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<{
    count: number;
    sample: any[];
  } | null>(null);

  // Create / Edit Modal
  const [showBuilder, setShowBuilder] = useState(false);
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [segmentName, setSegmentName] = useState('');
  const [segmentDescription, setSegmentDescription] = useState('');
  const [segmentType, setSegmentType] = useState<'DYNAMIC' | 'STATIC'>('DYNAMIC');
  const [matchType, setMatchType] = useState<'ALL' | 'ANY'>('ALL');
  const [conditions, setConditions] = useState<SegmentCondition[]>([
    { field: 'stage', operator: 'equals', value: 'LEAD' },
  ]);
  const [saving, setSaving] = useState(false);

  // Delete Confirmation
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Load Segments
  const loadSegments = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.segments.listSegments();
      if (res.success) {
        setSegments(res.segments || []);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch segments');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSegments();
  }, [loadSegments]);

  // Open Preview Drawer
  const handleOpenPreview = async (seg: Segment) => {
    try {
      setPreviewingSegment(seg);
      setPreviewLoading(true);
      setPreviewData(null);
      const res = await api.segments.previewSegment(seg._id, 20);
      if (res.success) {
        setPreviewData({
          count: res.count ?? res.matchCount ?? 0,
          sample: res.sample ?? res.sampleContacts ?? [],
        });
      }
    } catch (err: any) {
      setError(err.message || 'Failed to preview segment contacts');
    } finally {
      setPreviewLoading(false);
    }
  };

  // Open Builder for Create
  const handleOpenCreate = () => {
    setEditingSegmentId(null);
    setSegmentName('');
    setSegmentDescription('');
    setSegmentType('DYNAMIC');
    setMatchType('ALL');
    setConditions([{ field: 'stage', operator: 'equals', value: 'LEAD' }]);
    setShowBuilder(true);
  };

  // Open Builder for Edit
  const handleOpenEdit = (seg: Segment) => {
    setEditingSegmentId(seg._id);
    setSegmentName(seg.name);
    setSegmentDescription(seg.description || '');
    setSegmentType(seg.type || 'DYNAMIC');
    setMatchType(seg.matchType || 'ALL');
    setConditions(
      seg.conditions && seg.conditions.length > 0
        ? [...seg.conditions]
        : [{ field: 'stage', operator: 'equals', value: 'LEAD' }]
    );
    setShowBuilder(true);
  };

  // Add / Remove / Change condition
  const handleAddCondition = () => {
    setConditions([...conditions, { field: 'marketingConsent', operator: 'equals', value: 'true' }]);
  };

  const handleRemoveCondition = (index: number) => {
    setConditions(conditions.filter((_, i) => i !== index));
  };

  const handleConditionChange = (index: number, fieldName: keyof SegmentCondition, val: any) => {
    const updated = [...conditions];
    updated[index] = { ...updated[index], [fieldName]: val };
    setConditions(updated);
  };

  // Save Segment
  const handleSaveSegment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!segmentName.trim()) return;

    try {
      setSaving(true);
      setError(null);

      // Clean condition values
      const parsedConditions = conditions.map((c) => {
        let val: any = c.value;
        if (val === 'true') val = true;
        if (val === 'false') val = false;
        return {
          field: c.field,
          operator: c.operator,
          value: val,
        };
      });

      if (editingSegmentId) {
        const res = await api.segments.updateSegment(editingSegmentId, {
          name: segmentName.trim(),
          description: segmentDescription.trim(),
          type: segmentType,
          matchType,
          conditions: parsedConditions,
        });
        if (res.success) {
          setActionSuccess(`Segment "${segmentName}" updated successfully.`);
        }
      } else {
        const res = await api.segments.createSegment({
          name: segmentName.trim(),
          description: segmentDescription.trim(),
          type: segmentType,
          matchType,
          conditions: parsedConditions,
        });
        if (res.success) {
          setActionSuccess(`Segment "${segmentName}" created successfully.`);
        }
      }

      setShowBuilder(false);
      await loadSegments();
    } catch (err: any) {
      setError(err.message || 'Failed to save segment');
    } finally {
      setSaving(false);
    }
  };

  // Delete Segment
  const handleDeleteSegment = async (id: string, name: string) => {
    if (!window.confirm(`Are you sure you want to delete the segment "${name}"?`)) return;

    try {
      setDeletingId(id);
      const res = await api.segments.deleteSegment(id);
      if (res.success) {
        setActionSuccess(`Segment "${name}" deleted.`);
        await loadSegments();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to delete segment');
    } finally {
      setDeletingId(null);
    }
  };

  // Filtered Segments
  const filteredSegments = useMemo(() => {
    return segments.filter((seg) => {
      const q = searchQuery.toLowerCase().trim();
      const matchQuery =
        !q ||
        seg.name.toLowerCase().includes(q) ||
        (seg.description && seg.description.toLowerCase().includes(q));
      const matchTypeFilter = typeFilter === 'ALL' || seg.type === typeFilter;
      return matchQuery && matchTypeFilter;
    });
  }, [segments, searchQuery, typeFilter]);

  return (
    <div className="segments-container">
      {/* Alert Banners */}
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
      <div className="segments-header">
        <div>
          <h1 className="segments-title">Audience Segments</h1>
          <p className="segments-subtitle">
            Create rule-based audience cohorts for targeted WhatsApp campaigns and CRM management.
          </p>
        </div>
        <div className="segments-actions">
          <button className="btn btn-secondary" onClick={loadSegments} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button className="btn btn-primary" onClick={handleOpenCreate}>
            <Plus size={16} />
            <span>New Segment</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="segments-filters">
        <div className="search-box">
          <Search size={16} className="search-icon" />
          <input
            type="text"
            placeholder="Search segments by name or description..."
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
          <label>Type:</label>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as any)}
            className="select-input"
          >
            <option value="ALL">All Types</option>
            <option value="DYNAMIC">Dynamic (Rule-based)</option>
            <option value="STATIC">Static (Fixed List)</option>
          </select>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="segments-loading">
          <RefreshCw size={24} className="animate-spin" />
          <p>Loading audience segments...</p>
        </div>
      ) : filteredSegments.length === 0 ? (
        <div className="segments-empty">
          <Filter size={48} className="empty-icon" />
          <h3>No Audience Segments Found</h3>
          <p>
            {segments.length === 0
              ? 'No audience segments created yet. Create a segment to target specific leads or customer cohorts.'
              : 'No segments match your search criteria.'}
          </p>
          {segments.length === 0 && (
            <button className="btn btn-primary" onClick={handleOpenCreate}>
              <Plus size={16} /> Create First Segment
            </button>
          )}
        </div>
      ) : (
        <div className="segments-grid">
          {filteredSegments.map((seg) => (
            <div key={seg._id} className="segment-card">
              <div className="segment-card-header">
                <div>
                  <h3 className="segment-name">{seg.name}</h3>
                  {seg.description && <p className="segment-desc">{seg.description}</p>}
                </div>
                <div className="segment-pills">
                  <span className={`pill ${seg.type === 'DYNAMIC' ? 'pill-dynamic' : 'pill-static'}`}>
                    {seg.type}
                  </span>
                  <span className="pill pill-match">
                    Match {seg.matchType || 'ALL'}
                  </span>
                </div>
              </div>

              {/* Conditions summary */}
              <div className="segment-conditions-summary">
                <span className="conditions-label">Criteria:</span>
                <div className="conditions-tags">
                  {seg.conditions && seg.conditions.length > 0 ? (
                    seg.conditions.map((cond, i) => (
                      <span key={i} className="condition-chip">
                        <strong>{cond.field}</strong> {cond.operator} <em>{String(cond.value)}</em>
                      </span>
                    ))
                  ) : (
                    <span className="no-conditions">No filters specified (matches all contacts)</span>
                  )}
                </div>
              </div>

              {/* Card Footer */}
              <div className="segment-card-footer">
                <div className="contact-count-badge">
                  <Users size={14} />
                  <span>{seg.contactCount ?? seg.estimatedCount ?? 0} estimated</span>
                </div>

                <div className="segment-card-actions">
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={() => handleOpenPreview(seg)}
                    title="Preview matching contacts"
                  >
                    <Eye size={13} />
                    <span>Preview</span>
                  </button>
                  <button
                    className="btn btn-secondary btn-xs"
                    onClick={() => handleOpenEdit(seg)}
                    title="Edit segment"
                  >
                    <Edit2 size={13} />
                  </button>
                  <button
                    className="btn btn-danger-xs"
                    onClick={() => handleDeleteSegment(seg._id, seg.name)}
                    disabled={deletingId === seg._id}
                    title="Delete segment"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Segment Builder Modal */}
      {showBuilder && (
        <div className="modal-overlay">
          <div className="builder-modal">
            <div className="modal-header">
              <div className="modal-title-wrap">
                <h2>{editingSegmentId ? 'Edit Audience Segment' : 'Create Audience Segment'}</h2>
                <span className="modal-subtitle">
                  Configure dynamic criteria to filter contacts in real time.
                </span>
              </div>
              <button className="modal-close-btn" onClick={() => setShowBuilder(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveSegment} className="builder-form-body">
              <div className="form-group">
                <label>Segment Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. High Value Opted-In Leads"
                  value={segmentName}
                  onChange={(e) => setSegmentName(e.target.value)}
                  className="text-input"
                />
              </div>

              <div className="form-group">
                <label>Description (Optional)</label>
                <input
                  type="text"
                  placeholder="e.g. Contacts with marketing consent in qualified stage"
                  value={segmentDescription}
                  onChange={(e) => setSegmentDescription(e.target.value)}
                  className="text-input"
                />
              </div>

              <div className="form-row">
                <div className="form-group flex-1">
                  <label>Segment Type</label>
                  <select
                    value={segmentType}
                    onChange={(e) => setSegmentType(e.target.value as any)}
                    className="select-input"
                  >
                    <option value="DYNAMIC">Dynamic (Auto-updates with CRM)</option>
                    <option value="STATIC">Static (Fixed snapshot)</option>
                  </select>
                </div>
                <div className="form-group flex-1">
                  <label>Rule Condition Logic</label>
                  <select
                    value={matchType}
                    onChange={(e) => setMatchType(e.target.value as any)}
                    className="select-input"
                  >
                    <option value="ALL">Match ALL conditions (AND)</option>
                    <option value="ANY">Match ANY condition (OR)</option>
                  </select>
                </div>
              </div>

              {/* Conditions Section */}
              <div className="conditions-builder-section">
                <div className="conditions-builder-header">
                  <label>Segment Rules & Conditions</label>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={handleAddCondition}
                  >
                    <Plus size={13} /> Add Condition
                  </button>
                </div>

                {conditions.length === 0 ? (
                  <p className="no-conditions-hint">
                    No rules defined. This segment will match all contacts in your workspace.
                  </p>
                ) : (
                  <div className="conditions-builder-list">
                    {conditions.map((cond, idx) => (
                      <div key={idx} className="condition-row">
                        <select
                          value={cond.field}
                          onChange={(e) => handleConditionChange(idx, 'field', e.target.value)}
                          className="select-input cond-field-select"
                        >
                          <option value="stage">Stage (CRM Stage)</option>
                          <option value="marketingConsent">Marketing Consent (Opt-in)</option>
                          <option value="utilityConsent">Utility Consent</option>
                          <option value="optedOut">Opted Out</option>
                          <option value="tags">Tags</option>
                          <option value="name">Name</option>
                          <option value="phone">Phone Number</option>
                          <option value="email">Email</option>
                        </select>

                        <select
                          value={cond.operator}
                          onChange={(e) => handleConditionChange(idx, 'operator', e.target.value)}
                          className="select-input cond-op-select"
                        >
                          <option value="equals">equals</option>
                          <option value="not_equals">not equals</option>
                          <option value="contains">contains</option>
                          <option value="not_contains">does not contain</option>
                          <option value="is_true">is true</option>
                          <option value="is_false">is false</option>
                          <option value="exists">exists</option>
                        </select>

                        {/* Value Input */}
                        {cond.field === 'stage' ? (
                          <select
                            value={String(cond.value)}
                            onChange={(e) => handleConditionChange(idx, 'value', e.target.value)}
                            className="select-input cond-val-input"
                          >
                            <option value="LEAD">LEAD</option>
                            <option value="QUALIFIED">QUALIFIED</option>
                            <option value="PROSPECT">PROSPECT</option>
                            <option value="CUSTOMER">CUSTOMER</option>
                            <option value="CHURNED">CHURNED</option>
                          </select>
                        ) : cond.field === 'marketingConsent' ||
                          cond.field === 'utilityConsent' ||
                          cond.field === 'optedOut' ||
                          cond.operator === 'is_true' ||
                          cond.operator === 'is_false' ? (
                          <select
                            value={String(cond.value)}
                            onChange={(e) => handleConditionChange(idx, 'value', e.target.value)}
                            className="select-input cond-val-input"
                          >
                            <option value="true">True (Opted-in / Yes)</option>
                            <option value="false">False (No)</option>
                          </select>
                        ) : (
                          <input
                            type="text"
                            placeholder="Value..."
                            value={String(cond.value || '')}
                            onChange={(e) => handleConditionChange(idx, 'value', e.target.value)}
                            className="text-input cond-val-input"
                          />
                        )}

                        <button
                          type="button"
                          className="btn-icon-danger"
                          onClick={() => handleRemoveCondition(idx)}
                          title="Remove condition"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowBuilder(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={saving || !segmentName.trim()}
                >
                  {saving ? 'Saving...' : editingSegmentId ? 'Update Segment' : 'Create Segment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Preview Sample Contacts Drawer */}
      {previewingSegment && (
        <div className="drawer-overlay" onClick={() => setPreviewingSegment(null)}>
          <div className="preview-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <h2>{previewingSegment.name}</h2>
                <span className="drawer-subtitle">
                  Live segment match preview and sample contact evaluation
                </span>
              </div>
              <button className="drawer-close-btn" onClick={() => setPreviewingSegment(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="drawer-body">
              {previewLoading ? (
                <div className="drawer-loading">
                  <RefreshCw size={24} className="animate-spin" />
                  <p>Evaluating criteria across database...</p>
                </div>
              ) : previewData ? (
                <div className="preview-results">
                  <div className="preview-kpi-card">
                    <div className="preview-kpi-count">{previewData.count}</div>
                    <div className="preview-kpi-label">Total Matching Contacts</div>
                  </div>

                  <h4>Sample Contacts ({previewData.sample.length})</h4>
                  {previewData.sample.length === 0 ? (
                    <div className="empty-sample">
                      <Users size={32} />
                      <p>No contacts currently match this segment's criteria.</p>
                    </div>
                  ) : (
                    <div className="sample-contacts-list">
                      {previewData.sample.map((contact, i) => (
                        <div key={contact._id || i} className="sample-contact-row">
                          <div className="sample-contact-info">
                            <strong>{contact.name || 'Unnamed Contact'}</strong>
                            <span className="sample-contact-phone">{contact.phone}</span>
                          </div>
                          <div className="sample-contact-meta">
                            <span className="pill pill-stage">{contact.stage || 'LEAD'}</span>
                            {contact.optedOut ? (
                              <span className="badge badge-danger">Opted Out</span>
                            ) : contact.marketingConsent ? (
                              <span className="badge badge-success">Opted In</span>
                            ) : (
                              <span className="badge badge-neutral">No Consent</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="drawer-empty">
                  <AlertCircle size={24} />
                  <p>Could not retrieve preview data.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
