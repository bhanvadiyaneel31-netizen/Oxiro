import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import { formatPhone, formatDate, formatMoney } from '../../utils/format';
import type { Contact, ContactStage, Customer360Profile } from '../../types';
import {
  Users,
  Search,
  Plus,
  Filter,
  CheckCircle2,
  XCircle,
  Clock,
  Phone,
  Mail,
  ShieldCheck,
  AlertTriangle,
  ShoppingBag,
  ChevronLeft,
  ChevronRight,
  X,
  Copy,
  ExternalLink,
  Edit2,
  Save,
} from 'lucide-react';
import './ContactsView.css';

const STAGE_CONFIG: Record<
  ContactStage,
  { label: string; color: string; bg: string; border: string }
> = {
  NEW_LEAD: { label: 'New Lead', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.12)', border: 'rgba(56, 189, 248, 0.25)' },
  LEAD: { label: 'Lead', color: '#818cf8', bg: 'rgba(129, 140, 248, 0.12)', border: 'rgba(129, 140, 248, 0.25)' },
  CONTACTED: { label: 'Contacted', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', border: 'rgba(245, 158, 11, 0.25)' },
  DEMO: { label: 'Demo', color: '#a855f7', bg: 'rgba(168, 85, 247, 0.12)', border: 'rgba(168, 85, 247, 0.25)' },
  CLIENT: { label: 'Client', color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', border: 'rgba(16, 185, 129, 0.25)' },
  NOT_INTERESTED: { label: 'Not Interested', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.12)', border: 'rgba(148, 163, 184, 0.25)' },
};

export const ContactsView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'directory' | 'duplicates'>('directory');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [limit] = useState<number>(15);

  const [search, setSearch] = useState<string>('');
  const [selectedStage, setSelectedStage] = useState<string>('ALL');
  const [filterOptedOut, setFilterOptedOut] = useState<string>('ALL');

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Create Modal
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    phone: '',
    email: '',
    stage: 'NEW_LEAD' as ContactStage,
    tags: '',
    marketingConsent: true,
    utilityConsent: true,
    consentSource: 'CRM_MANUAL',
    consentProof: 'Manual agent entry with explicit customer permission',
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Detail / 360 Drawer
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [profile360, setProfile360] = useState<Customer360Profile | null>(null);
  const [editStage, setEditStage] = useState<ContactStage>('NEW_LEAD');
  const [editTags, setEditTags] = useState<string>('');
  const [isUpdating, setIsUpdating] = useState<boolean>(false);

  // Duplicates report
  const [duplicatesReport, setDuplicatesReport] = useState<{
    totalDuplicateGroups: number;
    totalDuplicateContacts: number;
    groups: any[];
  } | null>(null);
  const [isDuplicatesLoading, setIsDuplicatesLoading] = useState<boolean>(false);

  const fetchContacts = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.contacts.listContacts({
        search: search.trim() || undefined,
        stage: selectedStage !== 'ALL' ? selectedStage : undefined,
        optedOut: filterOptedOut === 'ALL' ? undefined : filterOptedOut === 'OPTED_OUT',
        page,
        limit,
      });

      if (res.success) {
        setContacts(res.contacts || []);
        setTotal(res.total || 0);
        setTotalPages(res.totalPages || 1);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load contacts');
    } finally {
      setIsLoading(false);
    }
  }, [search, selectedStage, filterOptedOut, page, limit]);

  useEffect(() => {
    if (activeTab === 'directory') {
      fetchContacts();
    }
  }, [fetchContacts, activeTab]);

  const fetchDuplicates = useCallback(async () => {
    setIsDuplicatesLoading(true);
    try {
      const res = await api.contacts.getDuplicates({ limit: 50 });
      if (res.success) {
        setDuplicatesReport({
          totalDuplicateGroups: res.totalDuplicateGroups,
          totalDuplicateContacts: res.totalDuplicateContacts,
          groups: res.groups,
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to fetch duplicates report');
    } finally {
      setIsDuplicatesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'duplicates') {
      fetchDuplicates();
    }
  }, [activeTab, fetchDuplicates]);

  const handleOpen360 = async (contact: Contact) => {
    setSelectedContact(contact);
    setEditStage((contact.stage as ContactStage) || 'NEW_LEAD');
    setEditTags(contact.tags?.join(', ') || '');
    try {
      const res = await api.contacts.get360Profile(contact._id);
      if (res.success) {
        setProfile360(res.data);
      }
    } catch {
      // Graceful fallback: contact details still available
    }
  };

  const handleClose360 = () => {
    setSelectedContact(null);
    setProfile360(null);
  };

  const handleCreateContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setIsSubmitting(true);

    try {
      const tagArray = createForm.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await api.contacts.createContact({
        name: createForm.name.trim() || undefined,
        phone: createForm.phone.trim(),
        email: createForm.email.trim() || undefined,
        stage: createForm.stage,
        tags: tagArray,
        marketingConsent: createForm.marketingConsent,
        utilityConsent: createForm.utilityConsent,
        consentSource: createForm.consentSource,
        consentProof: createForm.consentProof,
      });

      if (res.success) {
        setIsCreateOpen(false);
        setCreateForm({
          name: '',
          phone: '',
          email: '',
          stage: 'NEW_LEAD',
          tags: '',
          marketingConsent: true,
          utilityConsent: true,
          consentSource: 'CRM_MANUAL',
          consentProof: 'Manual agent entry with explicit customer permission',
        });
        fetchContacts();
      }
    } catch (err: any) {
      setCreateError(err?.message || 'Failed to create contact');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateContact = async () => {
    if (!selectedContact) return;
    setIsUpdating(true);
    try {
      const tagArray = editTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await api.contacts.updateContact(selectedContact._id, {
        stage: editStage,
        tags: tagArray,
      });

      if (res.success) {
        setSelectedContact(res.contact);
        fetchContacts();
      }
    } catch (err: any) {
      alert(`Update failed: ${err.message}`);
    } finally {
      setIsUpdating(false);
    }
  };

  const handleToggleOptOut = async (newOptedOut: boolean) => {
    if (!selectedContact) return;
    const confirmMsg = newOptedOut
      ? 'Are you sure you want to opt out this contact? Outbound WhatsApp marketing broadcasts will be strictly blocked.'
      : 'Are you sure you want to re-opt-in this contact? This requires verified customer consent proof.';

    if (!window.confirm(confirmMsg)) return;

    try {
      const res = await api.contacts.updateContact(selectedContact._id, {
        optedOut: newOptedOut,
        optOutReason: newOptedOut ? 'Agent manual opt-out via CRM' : undefined,
        reOptInProof: !newOptedOut ? 'Customer requested re-subscription' : undefined,
      });

      if (res.success) {
        setSelectedContact(res.contact);
        fetchContacts();
        if (selectedContact._id) {
          handleOpen360(res.contact);
        }
      }
    } catch (err: any) {
      alert(`Status update failed: ${err.message}`);
    }
  };

  return (
    <div className="contacts-container" data-testid="contacts-view">
      {/* Top Action Header */}
      <div className="contacts-top-bar">
        <div className="contacts-tabs">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'directory' ? 'active' : ''}`}
            onClick={() => setActiveTab('directory')}
            data-testid="tab-directory"
          >
            <Users size={16} />
            <span>Contact Directory</span>
            <span className="tab-count">{total}</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'duplicates' ? 'active' : ''}`}
            onClick={() => setActiveTab('duplicates')}
            data-testid="tab-duplicates"
          >
            <Copy size={16} />
            <span>Duplicate Groups</span>
            {duplicatesReport && duplicatesReport.totalDuplicateGroups > 0 && (
              <span className="tab-badge-amber">{duplicatesReport.totalDuplicateGroups}</span>
            )}
          </button>
        </div>

        {activeTab === 'directory' && (
          <button
            type="button"
            className="btn-primary"
            onClick={() => setIsCreateOpen(true)}
            data-testid="btn-add-contact"
          >
            <Plus size={16} />
            <span>New Contact</span>
          </button>
        )}
      </div>

      {activeTab === 'directory' ? (
        <>
          {/* Filter and Search Bar */}
          <div className="contacts-filter-bar">
            <div className="search-box">
              <Search size={16} className="search-icon" />
              <input
                type="text"
                placeholder="Search by name, phone, or email..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                data-testid="input-search-contacts"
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
                value={selectedStage}
                onChange={(e) => {
                  setSelectedStage(e.target.value);
                  setPage(1);
                }}
                className="filter-select"
                data-testid="filter-stage"
              >
                <option value="ALL">All Stages</option>
                <option value="NEW_LEAD">New Lead</option>
                <option value="LEAD">Lead</option>
                <option value="CONTACTED">Contacted</option>
                <option value="DEMO">Demo</option>
                <option value="CLIENT">Client</option>
                <option value="NOT_INTERESTED">Not Interested</option>
              </select>

              <select
                value={filterOptedOut}
                onChange={(e) => {
                  setFilterOptedOut(e.target.value);
                  setPage(1);
                }}
                className="filter-select"
                data-testid="filter-compliance"
              >
                <option value="ALL">All Compliance</option>
                <option value="ACTIVE">Opted In (Active)</option>
                <option value="OPTED_OUT">Opted Out</option>
              </select>
            </div>
          </div>

          {/* Contacts Table */}
          <div className="contacts-table-wrapper">
            {error ? (
              <div className="contacts-error-banner" role="alert">
                <AlertTriangle size={18} />
                <span>{error}</span>
                <button type="button" onClick={fetchContacts} className="btn-retry">
                  Retry
                </button>
              </div>
            ) : isLoading ? (
              <div className="contacts-loading">
                <div className="loading-spinner" />
                <p>Loading contacts...</p>
              </div>
            ) : contacts.length === 0 ? (
              <div className="contacts-empty" data-testid="contacts-empty-state">
                <Users size={40} className="text-muted" />
                <h3>No contacts found</h3>
                <p>
                  {search || selectedStage !== 'ALL'
                    ? 'No contacts match your active search or filters.'
                    : 'Get started by creating your first CRM contact.'}
                </p>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setIsCreateOpen(true)}
                  style={{ marginTop: '0.5rem' }}
                >
                  <Plus size={16} /> Add Contact
                </button>
              </div>
            ) : (
              <table className="contacts-table" data-testid="contacts-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Phone (WhatsApp)</th>
                    <th>Stage</th>
                    <th>Compliance</th>
                    <th>Tags</th>
                    <th>Last Active</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {contacts.map((contact) => {
                    const stageMeta =
                      STAGE_CONFIG[(contact.stage as ContactStage) || 'NEW_LEAD'] ||
                      STAGE_CONFIG.NEW_LEAD;
                    return (
                      <tr
                        key={contact._id}
                        className="contact-row"
                        onClick={() => handleOpen360(contact)}
                        data-testid={`contact-row-${contact._id}`}
                      >
                        <td>
                          <div className="contact-name-cell">
                            <div className="contact-avatar">
                              {contact.name?.[0] || 'C'}
                            </div>
                            <div className="contact-info">
                              <span className="contact-name">
                                {contact.name || 'Unnamed Contact'}
                              </span>
                              {contact.email && (
                                <span className="contact-email">{contact.email}</span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="phone-cell">
                            <Phone size={13} className="text-muted" />
                            <span className="phone-text font-mono">
                              {formatPhone(contact.phone)}
                            </span>
                          </div>
                        </td>
                        <td>
                          <span
                            className="stage-pill"
                            style={{
                              color: stageMeta.color,
                              backgroundColor: stageMeta.bg,
                              borderColor: stageMeta.border,
                            }}
                          >
                            {stageMeta.label}
                          </span>
                        </td>
                        <td>
                          {contact.optedOut ? (
                            <span className="badge badge-danger" title="Opted out: Outbound sends blocked">
                              <XCircle size={12} /> Opted Out
                            </span>
                          ) : contact.marketingConsent ? (
                            <span className="badge badge-success" title="Valid marketing consent">
                              <CheckCircle2 size={12} /> Opted In
                            </span>
                          ) : (
                            <span className="badge badge-neutral" title="Utility messaging only">
                              Utility Only
                            </span>
                          )}
                        </td>
                        <td>
                          <div className="tags-cell">
                            {contact.tags && contact.tags.length > 0 ? (
                              contact.tags.slice(0, 2).map((t, i) => (
                                <span key={i} className="tag-chip">
                                  {t}
                                </span>
                              ))
                            ) : (
                              <span className="text-muted text-xs">—</span>
                            )}
                            {contact.tags && contact.tags.length > 2 && (
                              <span className="tag-more">+{contact.tags.length - 2}</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <span className="text-muted text-xs">
                            {formatDate(contact.lastActivityAt || contact.createdAt)}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpen360(contact);
                            }}
                            title="View Customer 360"
                          >
                            <span>360 View</span>
                            <ExternalLink size={13} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="pagination-bar">
              <span className="pagination-info">
                Showing page {page} of {totalPages} ({total} contacts)
              </span>
              <div className="pagination-buttons">
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={14} /> Previous
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        /* Duplicate Groups Tab */
        <div className="duplicates-panel" data-testid="duplicates-panel">
          <div className="duplicates-header">
            <div>
              <h3>Normalized Phone Duplicate Groups</h3>
              <p className="text-muted text-sm">
                Groups of multiple contacts sharing the same canonical phone number.
              </p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={fetchDuplicates}
              disabled={isDuplicatesLoading}
            >
              Refresh Audit
            </button>
          </div>

          {isDuplicatesLoading ? (
            <div className="contacts-loading">
              <div className="loading-spinner" />
              <p>Analyzing duplicate groups...</p>
            </div>
          ) : !duplicatesReport || duplicatesReport.totalDuplicateGroups === 0 ? (
            <div className="contacts-empty">
              <CheckCircle2 size={40} className="text-emerald" />
              <h3>No Duplicate Contacts Detected</h3>
              <p>All contact phone numbers in this workspace are strictly unique.</p>
            </div>
          ) : (
            <div className="duplicates-list">
              {duplicatesReport.groups.map((group: any, idx: number) => (
                <div key={idx} className="duplicate-card">
                  <div className="dup-card-header">
                    <span className="dup-phone font-mono">
                      Phone: +{group.canonicalPhone}
                    </span>
                    <span className="badge badge-warning">
                      {group.contacts?.length || group.count} Profiles
                    </span>
                  </div>
                  <div className="dup-contacts-list">
                    {group.contacts?.map((c: any) => (
                      <div key={c._id} className="dup-contact-item">
                        <div className="dup-info">
                          <strong>{c.name || 'Unnamed'}</strong> ({c.email || 'No email'})
                          <span className="text-muted text-xs">Stage: {c.stage}</span>
                        </div>
                        <span className="text-muted text-xs font-mono">{c._id}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Contact Modal */}
      {isCreateOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <h3>Create New Contact</h3>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setIsCreateOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateContact}>
              <div className="modal-body">
                {createError && (
                  <div className="modal-error-banner" role="alert">
                    <AlertTriangle size={16} />
                    <span>{createError}</span>
                  </div>
                )}

                <div className="form-group">
                  <label htmlFor="create-phone">
                    Phone Number (WhatsApp)*
                  </label>
                  <input
                    id="create-phone"
                    type="tel"
                    placeholder="e.g. 919876543210"
                    required
                    value={createForm.phone}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, phone: e.target.value })
                    }
                    data-testid="create-phone-input"
                  />
                  <span className="form-help">
                    Include country code without special characters (7 to 15 digits).
                  </span>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="create-name">Full Name</label>
                    <input
                      id="create-name"
                      type="text"
                      placeholder="Customer Name"
                      value={createForm.name}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, name: e.target.value })
                      }
                      data-testid="create-name-input"
                    />
                  </div>

                  <div className="form-group">
                    <label htmlFor="create-email">Email Address</label>
                    <input
                      id="create-email"
                      type="email"
                      placeholder="customer@example.com"
                      value={createForm.email}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, email: e.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="create-stage">Pipeline Stage</label>
                    <select
                      id="create-stage"
                      value={createForm.stage}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          stage: e.target.value as ContactStage,
                        })
                      }
                    >
                      <option value="NEW_LEAD">New Lead</option>
                      <option value="LEAD">Lead</option>
                      <option value="CONTACTED">Contacted</option>
                      <option value="DEMO">Demo</option>
                      <option value="CLIENT">Client</option>
                      <option value="NOT_INTERESTED">Not Interested</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label htmlFor="create-tags">Tags (comma separated)</label>
                    <input
                      id="create-tags"
                      type="text"
                      placeholder="vip, retail, organic"
                      value={createForm.tags}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, tags: e.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="compliance-section">
                  <h4 className="compliance-heading">
                    <ShieldCheck size={16} className="text-emerald" /> WhatsApp Consent & Compliance
                  </h4>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={createForm.marketingConsent}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          marketingConsent: e.target.checked,
                        })
                      }
                      data-testid="create-consent-checkbox"
                    />
                    <span>Customer has granted marketing broadcast consent</span>
                  </label>

                  <div className="form-group" style={{ marginTop: '0.5rem' }}>
                    <label htmlFor="create-proof">Consent Proof / Source</label>
                    <input
                      id="create-proof"
                      type="text"
                      value={createForm.consentProof}
                      onChange={(e) =>
                        setCreateForm({
                          ...createForm,
                          consentProof: e.target.value,
                        })
                      }
                    />
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIsCreateOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={isSubmitting}
                  data-testid="submit-create-contact"
                >
                  {isSubmitting ? 'Creating...' : 'Create Contact'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Customer 360 Slide-over Drawer */}
      {selectedContact && (
        <div className="drawer-backdrop" onClick={handleClose360}>
          <div
            className="drawer-panel"
            onClick={(e) => e.stopPropagation()}
            data-testid="contact-360-drawer"
          >
            <div className="drawer-header">
              <div className="drawer-title-group">
                <h3>Customer 360 View</h3>
                <span className="font-mono text-muted text-xs">
                  {selectedContact._id}
                </span>
              </div>
              <button type="button" className="btn-ghost" onClick={handleClose360}>
                <X size={20} />
              </button>
            </div>

            <div className="drawer-body">
              {/* Profile Card */}
              <div className="drawer-profile-card">
                <div className="drawer-avatar">
                  {selectedContact.name?.[0] || 'C'}
                </div>
                <div className="drawer-profile-info">
                  <h4>{selectedContact.name || 'Unnamed Contact'}</h4>
                  <div className="phone-line font-mono">
                    <Phone size={13} className="text-muted" />
                    <span>{formatPhone(selectedContact.phone)}</span>
                  </div>
                  {selectedContact.email && (
                    <div className="phone-line">
                      <Mail size={13} className="text-muted" />
                      <span>{selectedContact.email}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* WhatsApp 24h Window Indicator */}
              <div className="drawer-status-box">
                <div className="box-row">
                  <span className="box-label">WhatsApp Window:</span>
                  {profile360?.whatsapp?.conversationWindowOpen ? (
                    <span className="badge badge-success">
                      <CheckCircle2 size={12} /> 24h Window Open
                    </span>
                  ) : (
                    <span className="badge badge-neutral">
                      <Clock size={12} /> Template Only Required
                    </span>
                  )}
                </div>
                <div className="box-row" style={{ marginTop: '0.4rem' }}>
                  <span className="box-label">Outbound Opt-Out Status:</span>
                  {selectedContact.optedOut ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span className="badge badge-danger">OPTED OUT</span>
                      <button
                        type="button"
                        className="btn-ghost btn-xs text-emerald"
                        onClick={() => handleToggleOptOut(false)}
                      >
                        Re-Opt In
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span className="badge badge-success">Active / Eligible</span>
                      <button
                        type="button"
                        className="btn-ghost btn-xs text-danger"
                        onClick={() => handleToggleOptOut(true)}
                      >
                        Opt Out
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Editable Stage & Tags */}
              <div className="drawer-section">
                <h5 className="drawer-section-title">
                  <Edit2 size={14} /> CRM Attributes
                </h5>
                <div className="form-group">
                  <label>Pipeline Stage</label>
                  <select
                    value={editStage}
                    onChange={(e) => setEditStage(e.target.value as ContactStage)}
                  >
                    <option value="NEW_LEAD">New Lead</option>
                    <option value="LEAD">Lead</option>
                    <option value="CONTACTED">Contacted</option>
                    <option value="DEMO">Demo</option>
                    <option value="CLIENT">Client</option>
                    <option value="NOT_INTERESTED">Not Interested</option>
                  </select>
                </div>

                <div className="form-group">
                  <label>Tags</label>
                  <input
                    type="text"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                    placeholder="tag1, tag2"
                  />
                </div>

                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={handleUpdateContact}
                  disabled={isUpdating}
                  style={{ alignSelf: 'flex-start' }}
                >
                  <Save size={13} /> {isUpdating ? 'Saving...' : 'Save Attributes'}
                </button>
              </div>

              {/* Commerce & Orders Summary */}
              {profile360?.summary && (
                <div className="drawer-section">
                  <h5 className="drawer-section-title">
                    <ShoppingBag size={14} /> Purchase History
                  </h5>
                  <div className="summary-grid">
                    <div className="summary-card">
                      <span className="summary-val font-mono">
                        {profile360.summary.totalSpentDisplay ||
                          formatMoney(profile360.summary.totalSpent || 0)}
                      </span>
                      <span className="summary-lbl">Total Spent</span>
                    </div>
                    <div className="summary-card">
                      <span className="summary-val">{profile360.summary.totalOrders || 0}</span>
                      <span className="summary-lbl">Total Orders</span>
                    </div>
                    <div className="summary-card">
                      <span className="summary-val font-mono">
                        {profile360.summary.averageOrderValueDisplay ||
                          formatMoney(profile360.summary.averageOrderValue || 0)}
                      </span>
                      <span className="summary-lbl">Avg Order</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
