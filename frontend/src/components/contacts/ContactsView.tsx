import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { api } from '../../api/client';
import { formatPhone, formatMoney } from '../../utils/format';
import type { Contact, ContactStage, Customer360Profile, ContactTagCount, Agent } from '../../types';
import {
  Users,
  Search,
  Plus,
  Filter,
  CheckCircle2,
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
  Edit2,
  Save,
  Tag,
  QrCode,
  Settings,
  Download,
  Trash2,
  MessageSquare,
  AlignJustify,
  List,
  ChevronDown,
  CheckSquare,
  RefreshCw,
  Edit3,
  Eye,
  Type,
} from 'lucide-react';
import { EditLeadModal } from './EditLeadModal';
import './ContactsView.css';

export const STAGE_CONFIG: Record<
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

export interface ContactsViewProps {
  onNavigate?: (view: any) => void;
}

export const ContactsView: React.FC<ContactsViewProps> = ({ onNavigate }) => {
  const [activeTab, setActiveTab] = useState<'directory' | 'duplicates'>('directory');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [limit, setLimit] = useState<number>(20);

  // Search and Primary Filters
  const [search, setSearch] = useState<string>('');
  const [selectedStage, setSelectedStage] = useState<string>('ALL');
  const [filterOptedOut, setFilterOptedOut] = useState<string>('ALL');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [assignedAgentFilter, setAssignedAgentFilter] = useState<string>('ALL');
  const [followUpFilter, setFollowUpFilter] = useState<string>('ALL');

  // Table Display Preferences
  const [tableDensity, setTableDensity] = useState<'compact' | 'comfortable'>('compact');
  const [isTagsCollapsed, setIsTagsCollapsed] = useState<boolean>(false);
  const [tagSearch, setTagSearch] = useState<string>('');

  // Selection & Bulk Actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isBulkTagModalOpen, setIsBulkTagModalOpen] = useState<boolean>(false);
  const [bulkTagAction, setBulkTagAction] = useState<'add' | 'remove'>('add');
  const [bulkTagInput, setBulkTagInput] = useState<string>('');
  const [isBulkActionPending, setIsBulkActionPending] = useState<boolean>(false);

  // Tags and Agents Data
  const [tags, setTags] = useState<ContactTagCount[]>([]);
  const [tagTotalContacts, setTagTotalContacts] = useState<number>(0);
  const [agents, setAgents] = useState<Agent[]>([]);

  // Modals & Panels
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [isMoreFiltersOpen, setIsMoreFiltersOpen] = useState<boolean>(false);
  const [isQrModalOpen, setIsQrModalOpen] = useState<boolean>(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState<boolean>(false);
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState<boolean>(false);

  // Create Form State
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

  // 360 Detail Drawer State
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [profile360, setProfile360] = useState<Customer360Profile | null>(null);
  const [editStage, setEditStage] = useState<ContactStage>('NEW_LEAD');
  const [editTags, setEditTags] = useState<string>('');
  const [isUpdating, setIsUpdating] = useState<boolean>(false);

  // Wababa Edit Lead Modal State
  const [isEditLeadOpen, setIsEditLeadOpen] = useState<boolean>(false);
  const [editingLeadContact, setEditingLeadContact] = useState<Contact | null>(null);

  const handleOpenEditLead = (contact: Contact) => {
    setEditingLeadContact(contact);
    setIsEditLeadOpen(true);
  };

  const handleCloseEditLead = () => {
    setIsEditLeadOpen(false);
    setEditingLeadContact(null);
  };

  // Duplicates report
  const [duplicatesReport, setDuplicatesReport] = useState<{
    totalDuplicateGroups: number;
    totalDuplicateContacts: number;
    groups: any[];
  } | null>(null);
  const [isDuplicatesLoading, setIsDuplicatesLoading] = useState<boolean>(false);

  // Loading & Error States
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  }, []);

  // Fetch Tags from Backend
  const fetchTags = useCallback(async () => {
    try {
      const res = await api.contacts.getTags();
      if (res.success) {
        setTags(res.tags || []);
        if (res.totalContacts !== undefined) {
          setTagTotalContacts(res.totalContacts);
        }
      }
    } catch {
      // Graceful fallback if tags endpoint not available yet
    }
  }, []);

  // Fetch Agents for Assignment
  const fetchAgents = useCallback(async () => {
    try {
      const res = await api.inbox.listAgents();
      if (res.success) {
        setAgents(res.agents || []);
      }
    } catch {
      // Graceful fallback
    }
  }, []);

  // Fetch Contacts with strict server parameters
  const fetchContacts = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.contacts.listContacts({
        search: search.trim() || undefined,
        stage: selectedStage !== 'ALL' ? selectedStage : undefined,
        optedOut: filterOptedOut === 'ALL' ? undefined : filterOptedOut === 'OPTED_OUT',
        tag: selectedTag || undefined,
        assignedAgentId: assignedAgentFilter !== 'ALL' ? assignedAgentFilter : undefined,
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
  }, [search, selectedStage, filterOptedOut, selectedTag, assignedAgentFilter, page, limit]);

  useEffect(() => {
    fetchTags();
    fetchAgents();
  }, [fetchTags, fetchAgents]);

  useEffect(() => {
    if (activeTab === 'directory') {
      fetchContacts();
    }
  }, [fetchContacts, activeTab]);

  // Fetch Duplicates report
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

  // Filtered tags for sidebar
  const filteredTags = useMemo(() => {
    if (!tagSearch.trim()) return tags;
    const lower = tagSearch.trim().toLowerCase();
    return tags.filter((t) => t.name.toLowerCase().includes(lower));
  }, [tags, tagSearch]);

  const activeMoreFiltersCount =
    (selectedStage !== 'ALL' ? 1 : 0) +
    (filterOptedOut !== 'ALL' ? 1 : 0) +
    (assignedAgentFilter !== 'ALL' ? 1 : 0);
  const hasActiveMoreFilters = activeMoreFiltersCount > 0;

  // Selection handlers
  const handleToggleSelectAll = () => {
    if (contacts.length === 0) return;
    if (selectedIds.length === contacts.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(contacts.map((c) => c._id));
    }
  };

  const handleToggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllMatches = () => {
    // Select all visible and keep indicator for entire result set
    setSelectedIds(contacts.map((c) => c._id));
    showToast(`All ${contacts.length} visible contacts selected`);
  };

  // Inline Stage Update
  const handleInlineStageChange = async (contactId: string, newStage: ContactStage) => {
    // Optimistic update
    setContacts((prev) =>
      prev.map((c) => (c._id === contactId ? { ...c, stage: newStage } : c))
    );

    try {
      const res = await api.contacts.updateContact(contactId, { stage: newStage });
      if (res.success) {
        showToast(`Stage updated to ${STAGE_CONFIG[newStage]?.label || newStage}`);
      } else {
        fetchContacts();
      }
    } catch (err: any) {
      fetchContacts();
      alert(`Failed to update stage: ${err.message}`);
    }
  };

  // Row Delete with confirmation
  const handleDeleteOne = async (contactId: string, name: string) => {
    if (!window.confirm(`Are you sure you want to delete contact "${name}"? This action cannot be undone.`)) {
      return;
    }

    try {
      const res = await api.contacts.deleteContact(contactId);
      if (res.success) {
        showToast('Contact deleted successfully');
        setSelectedIds((prev) => prev.filter((id) => id !== contactId));
        fetchContacts();
        fetchTags();
      }
    } catch (err: any) {
      alert(`Delete failed: ${err.message}`);
    }
  };

  // Open Chat / Conversation
  const handleOpenChat = (contact: Contact) => {
    if (onNavigate) {
      onNavigate('inbox');
    } else {
      window.open(`https://wa.me/${contact.phone.replace(/[^\d]/g, '')}`, '_blank');
    }
  };

  // Open 360 Drawer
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
      // Graceful fallback
    }
  };

  const handleClose360 = () => {
    setSelectedContact(null);
    setProfile360(null);
  };

  const handleEditLeadSuccess = (updatedContact: Contact) => {
    showToast('Lead details updated successfully');
    setContacts((prev) =>
      prev.map((c) => (c._id === updatedContact._id ? { ...c, ...updatedContact } : c))
    );
    if (selectedContact?._id === updatedContact._id) {
      setSelectedContact(updatedContact);
      handleOpen360(updatedContact);
    }
    fetchTags();
    fetchContacts();
  };

  // Bulk Operations
  const handleBulkStage = async (stage: ContactStage) => {
    if (selectedIds.length === 0) return;
    setIsBulkActionPending(true);
    try {
      const res = await api.contacts.bulkOperation({
        action: 'updateStage',
        contactIds: selectedIds,
        payload: { stage },
      });
      if (res.success) {
        showToast(`Updated ${res.modifiedCount} contacts to ${STAGE_CONFIG[stage]?.label || stage}`);
        setSelectedIds([]);
        fetchContacts();
      }
    } catch (err: any) {
      alert(`Bulk update failed: ${err.message}`);
    } finally {
      setIsBulkActionPending(false);
    }
  };

  const handleBulkAssign = async (agentId: string) => {
    if (selectedIds.length === 0) return;
    setIsBulkActionPending(true);
    try {
      const res = await api.contacts.bulkOperation({
        action: 'assignAgent',
        contactIds: selectedIds,
        payload: { assignedAgentId: agentId === 'UNASSIGNED' ? null : agentId },
      });
      if (res.success) {
        showToast(`Assigned ${res.modifiedCount} contacts`);
        setSelectedIds([]);
        fetchContacts();
      }
    } catch (err: any) {
      alert(`Bulk assign failed: ${err.message}`);
    } finally {
      setIsBulkActionPending(false);
    }
  };

  const handleBulkTagSubmit = async () => {
    if (selectedIds.length === 0) return;
    const rawTags = bulkTagInput.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (rawTags.length === 0) {
      alert('Please enter at least one tag');
      return;
    }

    setIsBulkActionPending(true);
    try {
      const res = await api.contacts.bulkOperation({
        action: bulkTagAction === 'add' ? 'addTags' : 'removeTags',
        contactIds: selectedIds,
        payload: { tags: rawTags },
      });
      if (res.success) {
        showToast(`${bulkTagAction === 'add' ? 'Added tags to' : 'Removed tags from'} ${res.modifiedCount} contacts`);
        setIsBulkTagModalOpen(false);
        setBulkTagInput('');
        setSelectedIds([]);
        fetchContacts();
        fetchTags();
      }
    } catch (err: any) {
      alert(`Bulk tag operation failed: ${err.message}`);
    } finally {
      setIsBulkActionPending(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (!window.confirm(`Are you sure you want to delete ${selectedIds.length} contacts? This action cannot be undone.`)) {
      return;
    }

    setIsBulkActionPending(true);
    try {
      const res = await api.contacts.bulkOperation({
        action: 'delete',
        contactIds: selectedIds,
      });
      if (res.success) {
        showToast(`Deleted ${res.modifiedCount} contacts`);
        setSelectedIds([]);
        fetchContacts();
        fetchTags();
      }
    } catch (err: any) {
      alert(`Bulk delete failed: ${err.message}`);
    } finally {
      setIsBulkActionPending(false);
    }
  };

  // CSV Export
  const handleExportCsv = (selectedOnly = false) => {
    const listToExport = selectedOnly
      ? contacts.filter((c) => selectedIds.includes(c._id))
      : contacts;

    if (listToExport.length === 0) {
      alert('No contacts available to export');
      return;
    }

    const headers = ['ID', 'Name', 'Phone', 'Email', 'Stage', 'Tags', 'OptedOut', 'CreatedAt'];
    const rows = listToExport.map((c) => [
      `"${c._id}"`,
      `"${(c.name || '').replace(/"/g, '""')}"`,
      `"${c.phone}"`,
      `"${(c.email || '').replace(/"/g, '""')}"`,
      `"${c.stage || 'NEW_LEAD'}"`,
      `"${(c.tags || []).join(', ')}"`,
      `"${c.optedOut ? 'YES' : 'NO'}"`,
      `"${c.createdAt || ''}"`,
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `oxiro_contacts_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setIsExportDropdownOpen(false);
    showToast(`Exported ${listToExport.length} contacts to CSV`);
  };

  // Create Contact Handler
  const handleCreateContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setIsSubmitting(true);

    try {
      const tagArray = createForm.tags
        .split(',')
        .map((t) => t.trim().toLowerCase())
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
        showToast('Contact created successfully');
        fetchContacts();
        fetchTags();
      }
    } catch (err: any) {
      setCreateError(err?.message || 'Failed to create contact');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Update in 360 Drawer
  const handleUpdateContact = async () => {
    if (!selectedContact) return;
    setIsUpdating(true);
    try {
      const tagArray = editTags
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);

      const res = await api.contacts.updateContact(selectedContact._id, {
        stage: editStage,
        tags: tagArray,
      });

      if (res.success) {
        setSelectedContact(res.contact);
        showToast('Contact attributes saved');
        fetchContacts();
        fetchTags();
      }
    } catch (err: any) {
      alert(`Update failed: ${err.message}`);
    } finally {
      setIsUpdating(false);
    }
  };

  // Opt out toggle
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
        showToast(`Compliance updated: ${newOptedOut ? 'Opted Out' : 'Opted In'}`);
      }
    } catch (err: any) {
      alert(`Status update failed: ${err.message}`);
    }
  };

  return (
    <div className="oxiro-contacts-root" data-testid="contacts-view">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="contacts-toast" role="status">
          <CheckCircle2 size={16} className="text-emerald-400" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* HEADER BAR (Wababa style) */}
      <header className="contacts-header">
        <div className="contacts-header-left">
          <div className="contacts-title-group">
            <h1 className="contacts-title" aria-label="Contacts & Leads">Contacts / Leads</h1>
            <span className="contacts-total-pill" title="Total contacts in workspace">
              {total}
            </span>
          </div>

          {/* Compact View Switcher: All Contacts vs Duplicate Groups */}
          <div className="contacts-view-switch" role="tablist">
            <button
              type="button"
              className={`view-switch-btn ${activeTab === 'directory' ? 'active' : ''}`}
              onClick={() => setActiveTab('directory')}
              data-testid="tab-directory"
            >
              <Users size={13} />
              <span>All Contacts</span>
            </button>
            <button
              type="button"
              className={`view-switch-btn ${activeTab === 'duplicates' ? 'active' : ''}`}
              onClick={() => setActiveTab('duplicates')}
              data-testid="tab-duplicates"
            >
              <Copy size={13} />
              <span>Duplicate Groups</span>
              {duplicatesReport && duplicatesReport.totalDuplicateGroups > 0 && (
                <span className="header-badge-amber">{duplicatesReport.totalDuplicateGroups}</span>
              )}
            </button>
          </div>
        </div>

        <div className="contacts-header-actions">
          {/* Export / Import Dropdown */}
          <div className="header-dropdown-wrap">
            <button
              type="button"
              className="btn-header-secondary"
              onClick={() => setIsExportDropdownOpen(!isExportDropdownOpen)}
              title="Import or export contacts"
            >
              <Download size={14} />
              <span>Import / Sync</span>
              <ChevronDown size={14} />
            </button>
            {isExportDropdownOpen && (
              <div className="header-dropdown-menu">
                <button type="button" onClick={() => handleExportCsv(false)}>
                  <Download size={14} />
                  <span>Export All to CSV</span>
                </button>
                {selectedIds.length > 0 && (
                  <button type="button" onClick={() => handleExportCsv(true)}>
                    <Download size={14} />
                    <span>Export Selected ({selectedIds.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    setIsCreateOpen(true);
                  }}
                >
                  <Plus size={14} />
                  <span>Import via CSV</span>
                </button>
              </div>
            )}
          </div>

          {/* Add Contact Button (Wababa position #2) */}
          <button
            type="button"
            className="btn-header-primary"
            onClick={() => setIsCreateOpen(true)}
            data-testid="btn-add-contact"
          >
            <Plus size={16} />
            <span>Add Contact</span>
          </button>

          {/* QR Code Action (Wababa position #3 with text label) */}
          <button
            type="button"
            className="btn-header-secondary btn-header-qr"
            onClick={() => {
              setIsQrModalOpen(true);
            }}
            title="Generate WhatsApp QR Code"
          >
            <QrCode size={15} />
            <span>QR Code</span>
          </button>

          {/* Table Settings / View Preferences (Wababa position #4 on far right) */}
          <button
            type="button"
            className="btn-header-icon"
            onClick={() => setIsSettingsModalOpen(true)}
            title="Table settings and density"
          >
            <Settings size={16} />
          </button>
        </div>
      </header>

      {activeTab === 'directory' ? (
        <>
          {/* ROW 2: SEARCH & FILTER TOOLBAR (Full width across page) */}
          <div className="contacts-toolbar">
            {/* 1. Search Contacts (largest flexible width) */}
            <div className="search-box">
              <Search size={14} className="search-icon" />
              <input
                type="text"
                placeholder="Search contacts..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                data-testid="input-search-contacts"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setPage(1);
                  }}
                  className="search-clear"
                  title="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* 2. Filter by Tag Dropdown */}
            <div className="toolbar-select-wrap">
              <Tag size={13} className="toolbar-select-icon" />
              <select
                value={selectedTag || 'ALL'}
                onChange={(e) => {
                  setSelectedTag(e.target.value === 'ALL' ? null : e.target.value);
                  setPage(1);
                }}
                className="toolbar-select"
                data-testid="toolbar-filter-tag"
                aria-label="Filter by tag"
              >
                <option value="ALL">All Tags</option>
                {tags.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name} ({t.count})
                  </option>
                ))}
              </select>
            </div>

            {/* 3. More Filters Button */}
            <button
              type="button"
              className={`btn-toolbar-filter ${hasActiveMoreFilters ? 'active' : ''}`}
              onClick={() => setIsMoreFiltersOpen(true)}
              data-testid="btn-more-filters"
              title="Advanced filters (Stage, Compliance, Assigned)"
            >
              <Filter size={13} />
              <span>More filters</span>
              {activeMoreFiltersCount > 0 ? (
                <span className="filter-count-badge">{activeMoreFiltersCount}</span>
              ) : hasActiveMoreFilters ? (
                <span className="filter-active-dot" />
              ) : null}
            </button>

            {/* 4. All Follow-ups Quick Filter */}
            <div className="toolbar-select-wrap">
              <Clock size={13} className="toolbar-select-icon" />
              <select
                value={followUpFilter}
                onChange={(e) => {
                  setFollowUpFilter(e.target.value);
                  setPage(1);
                }}
                className="toolbar-select"
                data-testid="toolbar-filter-followup"
                aria-label="Filter by follow-up"
              >
                <option value="ALL">All Follow-ups</option>
                <option value="SCHEDULED">Scheduled</option>
                <option value="OVERDUE">Overdue</option>
                <option value="COMPLETED">Completed</option>
                <option value="NONE">No Follow-up</option>
              </select>
            </div>

            {/* Far Right Section: 5. Font Selector & 6. Rows Selector */}
            <div className="toolbar-right-cluster">
              {/* 5. Font Selector */}
              <div className="toolbar-font-control">
                <div className="toolbar-select-wrap">
                  <Type size={13} className="toolbar-select-icon" />
                  <select
                    value={tableDensity}
                    onChange={(e) => setTableDensity(e.target.value as 'compact' | 'comfortable')}
                    className="toolbar-select font-select"
                    data-testid="select-font-density"
                    aria-label="Font and density"
                  >
                    <option value="compact">Font: Normal</option>
                    <option value="comfortable">Font: Large</option>
                  </select>
                </div>
                <div className="density-toggle" title="Table Density">
                  <button
                    type="button"
                    className={`density-btn ${tableDensity === 'compact' ? 'active' : ''}`}
                    onClick={() => setTableDensity('compact')}
                    title="Compact Row Spacing"
                    aria-label="Compact row density"
                  >
                    <AlignJustify size={13} />
                  </button>
                  <button
                    type="button"
                    className={`density-btn ${tableDensity === 'comfortable' ? 'active' : ''}`}
                    onClick={() => setTableDensity('comfortable')}
                    title="Comfortable Row Spacing"
                    aria-label="Comfortable row density"
                  >
                    <List size={13} />
                  </button>
                </div>
              </div>

              {/* 6. Rows Selector (20 / page format on far right) */}
              <div className="toolbar-rows-wrap">
                <select
                  value={limit}
                  onChange={(e) => {
                    setLimit(Number(e.target.value));
                    setPage(1);
                  }}
                  className="toolbar-select toolbar-rows-select"
                  data-testid="select-rows-per-page"
                  aria-label="Rows per page"
                >
                  <option value={10}>10 / page</option>
                  <option value={15}>15 / page</option>
                  <option value={20}>20 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page</option>
                </select>
              </div>
            </div>
          </div>

          {/* BELOW: Tags sidebar on the left and contacts table on the right */}
          <div className="contacts-body">
            {/* CONTACT TAGS SIDEBAR (Left panel) */}
            <aside
              className={`contacts-tags-sidebar ${isTagsCollapsed ? 'collapsed' : ''}`}
              data-testid="contacts-tags-sidebar"
            >
              <div className="tags-sidebar-header">
                <div className="tags-header-label">
                  <Tag size={14} className="text-emerald-400" />
                  <span>Tags</span>
                </div>
                <button
                  type="button"
                  className="tags-collapse-btn"
                  onClick={() => setIsTagsCollapsed(!isTagsCollapsed)}
                  title={isTagsCollapsed ? 'Expand tags sidebar' : 'Collapse tags sidebar'}
                  aria-label={isTagsCollapsed ? 'Expand tags sidebar' : 'Collapse tags sidebar'}
                >
                  {isTagsCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
                </button>
              </div>

              {!isTagsCollapsed && (
                <>
                  <div className="tags-search-wrap">
                    <Search size={13} className="tags-search-icon" />
                    <input
                      type="text"
                      placeholder="Search tags..."
                      value={tagSearch}
                      onChange={(e) => setTagSearch(e.target.value)}
                      className="tags-search-input"
                      aria-label="Search tags"
                    />
                    {tagSearch && (
                      <button
                        type="button"
                        onClick={() => setTagSearch('')}
                        className="tags-search-clear"
                        title="Clear tag search"
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>

                  <div className="tags-list">
                    {/* All Contacts Option */}
                    <button
                      type="button"
                      className={`tag-item ${selectedTag === null ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedTag(null);
                        setPage(1);
                      }}
                      data-testid="tag-all-contacts"
                    >
                      <span className="tag-name">All contacts</span>
                      <span className="tag-item-count">{tagTotalContacts || total}</span>
                    </button>

                    {/* Individual Tag Rows */}
                    {filteredTags.map((tag) => (
                      <button
                        type="button"
                        key={tag.name}
                        className={`tag-item ${selectedTag === tag.name ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedTag(selectedTag === tag.name ? null : tag.name);
                          setPage(1);
                        }}
                        data-testid={`tag-item-${tag.name}`}
                      >
                        <span className="tag-name" title={tag.name}>{tag.name}</span>
                        <span className="tag-item-count">{tag.count}</span>
                      </button>
                    ))}

                    {filteredTags.length === 0 && (
                      <div className="tags-empty-state">
                        {tagSearch ? 'No matching tags' : 'No tags created yet'}
                      </div>
                    )}
                  </div>
                </>
              )}
            </aside>

            {/* MAIN CONTACTS TABLE AREA */}
            <section className="contacts-main-content">

            {/* BULK ACTION BAR */}
            {selectedIds.length > 0 && (
              <div className="bulk-actions-bar" data-testid="bulk-actions-bar">
                <div className="bulk-actions-info">
                  <CheckSquare size={16} className="text-emerald-400" />
                  <span>
                    <strong>{selectedIds.length}</strong> contacts selected
                  </span>
                  {selectedIds.length < total && (
                    <button
                      type="button"
                      className="btn-link-emerald"
                      onClick={handleSelectAllMatches}
                    >
                      Select all {total} matching contacts
                    </button>
                  )}
                </div>

                <div className="bulk-actions-btns">
                  {/* Bulk Stage Update */}
                  <div className="bulk-select-wrap">
                    <select
                      onChange={(e) => {
                        if (e.target.value) {
                          handleBulkStage(e.target.value as ContactStage);
                          e.target.value = '';
                        }
                      }}
                      defaultValue=""
                      className="bulk-select"
                      disabled={isBulkActionPending}
                    >
                      <option value="" disabled>
                        Change Stage...
                      </option>
                      <option value="NEW_LEAD">New Lead</option>
                      <option value="LEAD">Lead</option>
                      <option value="CONTACTED">Contacted</option>
                      <option value="DEMO">Demo</option>
                      <option value="CLIENT">Client</option>
                      <option value="NOT_INTERESTED">Not Interested</option>
                    </select>
                  </div>

                  {/* Bulk Tag Assignment */}
                  <button
                    type="button"
                    className="btn-bulk-action"
                    onClick={() => {
                      setBulkTagAction('add');
                      setIsBulkTagModalOpen(true);
                    }}
                    disabled={isBulkActionPending}
                  >
                    <Tag size={13} />
                    <span>Tags</span>
                  </button>

                  {/* Bulk Agent Assignment */}
                  <div className="bulk-select-wrap">
                    <select
                      onChange={(e) => {
                        if (e.target.value) {
                          handleBulkAssign(e.target.value);
                          e.target.value = '';
                        }
                      }}
                      defaultValue=""
                      className="bulk-select"
                      disabled={isBulkActionPending}
                    >
                      <option value="" disabled>
                        Assign To...
                      </option>
                      <option value="UNASSIGNED">Unassigned</option>
                      {agents.map((a) => (
                        <option key={a._id} value={a._id}>
                          {a.displayName}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Bulk Export */}
                  <button
                    type="button"
                    className="btn-bulk-action"
                    onClick={() => handleExportCsv(true)}
                    title="Export selected contacts"
                  >
                    <Download size={13} />
                    <span>Export</span>
                  </button>

                  {/* Bulk Delete */}
                  <button
                    type="button"
                    className="btn-bulk-danger"
                    onClick={handleBulkDelete}
                    disabled={isBulkActionPending}
                    title="Delete selected contacts"
                  >
                    <Trash2 size={13} />
                    <span>Delete</span>
                  </button>

                  {/* Clear Selection */}
                  <button
                    type="button"
                    className="btn-bulk-close"
                    onClick={() => setSelectedIds([])}
                    title="Clear selection"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            )}

            {/* TABLE CONTENT */}
            <div className={`table-container ${tableDensity}`}>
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
                    {search || selectedStage !== 'ALL' || selectedTag
                      ? 'No contacts match your active search or filters.'
                      : 'Get started by creating your first CRM contact.'}
                  </p>
                  <button
                    type="button"
                    className="btn-header-primary"
                    onClick={() => setIsCreateOpen(true)}
                    style={{ marginTop: '0.75rem' }}
                  >
                    <Plus size={16} /> Add Contact
                  </button>
                </div>
              ) : (
                <table className="contacts-table" data-testid="contacts-table">
                  <thead>
                    <tr>
                      <th className="col-checkbox">
                        <input
                          type="checkbox"
                          checked={contacts.length > 0 && selectedIds.length === contacts.length}
                          onChange={handleToggleSelectAll}
                          aria-label="Select all contacts on this page"
                        />
                      </th>
                      <th className="col-name">Name</th>
                      <th className="col-phone">Phone</th>
                      <th className="col-tags">Tags</th>
                      <th className="col-stage">Stage</th>
                      <th className="col-assigned">Assigned To</th>
                      <th className="col-actions">
                        <div className="th-actions-wrap">
                          <span className="th-actions-text">Actions</span>
                          <Settings size={14} className="th-actions-icon" />
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {contacts.map((contact) => {
                      const isSelected = selectedIds.includes(contact._id);
                      const currentStage = (contact.stage as ContactStage) || 'NEW_LEAD';
                      const hasInbound = Boolean(contact.lastInboundAt || contact.isServiceWindowOpen);
                      const assignedName =
                        typeof contact.assignedAgentId === 'object' && contact.assignedAgentId?.displayName
                          ? contact.assignedAgentId.displayName
                          : contact.assignedAgent?.displayName || null;

                      return (
                        <tr
                          key={contact._id}
                          className={`contact-row ${isSelected ? 'row-selected' : ''}`}
                          onClick={() => handleOpen360(contact)}
                          data-testid={`contact-row-${contact._id}`}
                        >
                          {/* Checkbox Column */}
                          <td className="col-checkbox" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleSelectOne(contact._id)}
                              aria-label={`Select ${contact.name || contact.phone}`}
                            />
                          </td>

                          {/* Name Column (Wababa style: clean name + Inbound badge) */}
                          <td className="col-name">
                            <div className="contact-name-wrapper">
                              <span
                                className="contact-name-text"
                                title={contact.name || 'Unnamed Contact'}
                              >
                                {contact.name || 'Unnamed Contact'}
                              </span>
                              {hasInbound && (
                                <span
                                  className="badge-inbound"
                                  title="Active customer / recent inbound message"
                                >
                                  Inbound
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Phone Column (Wababa style: clean phone + compact compliance indicator) */}
                          <td className="col-phone font-mono">
                            <div className="phone-text">
                              <span>{formatPhone(contact.phone)}</span>
                            </div>
                            {contact.optedOut ? (
                              <span className="badge badge-danger text-xs" style={{ marginTop: '2px', display: 'inline-flex' }}>
                                Opted Out
                              </span>
                            ) : contact.marketingConsent ? (
                              <span className="badge badge-success text-xs" style={{ marginTop: '2px', display: 'inline-flex' }}>
                                Opted In
                              </span>
                            ) : null}
                          </td>

                          {/* Tags Column */}
                          <td className="col-tags">
                            <div className="tags-chip-wrapper">
                              {contact.tags && contact.tags.length > 0 ? (
                                contact.tags.slice(0, 2).map((t, idx) => (
                                  <span
                                    key={idx}
                                    className="tag-chip"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelectedTag(t);
                                      setPage(1);
                                    }}
                                    title={`Filter by tag "${t}"`}
                                  >
                                    {t}
                                  </span>
                                ))
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                              {contact.tags && contact.tags.length > 2 && (
                                <span
                                  className="tag-more"
                                  title={contact.tags.slice(2).join(', ')}
                                >
                                  +{contact.tags.length - 2}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Stage Column (Editable Dropdown) */}
                          <td className="col-stage" onClick={(e) => e.stopPropagation()}>
                            <div className="stage-select-wrapper">
                              <select
                                value={currentStage}
                                onChange={(e) =>
                                  handleInlineStageChange(contact._id, e.target.value as ContactStage)
                                }
                                className={`stage-select-pill stage-${currentStage.toLowerCase()}`}
                                aria-label="Change contact stage"
                              >
                                <option value="NEW_LEAD">New Lead</option>
                                <option value="LEAD">Lead</option>
                                <option value="CONTACTED">Contacted</option>
                                <option value="DEMO">Demo</option>
                                <option value="CLIENT">Client</option>
                                <option value="NOT_INTERESTED">Not Interested</option>
                              </select>
                            </div>
                          </td>

                          {/* Assigned To Column */}
                          <td className="col-assigned" onClick={() => handleOpen360(contact)}>
                            <span className={`assigned-text ${!assignedName ? 'unassigned' : ''}`}>
                              {assignedName || 'Unassigned'}
                            </span>
                          </td>

                          {/* Actions Column */}
                          <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                            <div className="row-actions-group">
                              {/* Open Conversation */}
                              <button
                                type="button"
                                className="row-action-btn"
                                onClick={() => handleOpenChat(contact)}
                                title="Open WhatsApp Conversation"
                                aria-label="Open chat"
                                data-testid={`btn-chat-${contact._id}`}
                              >
                                <MessageSquare size={14} />
                              </button>

                              {/* Customer 360 View */}
                              <button
                                type="button"
                                className="row-action-btn"
                                onClick={() => handleOpen360(contact)}
                                title="View Customer 360 Details"
                                aria-label="View Customer 360"
                                data-testid={`btn-360-${contact._id}`}
                              >
                                <Eye size={14} />
                              </button>

                              {/* Edit Lead */}
                              <button
                                type="button"
                                className="row-action-btn"
                                onClick={() => handleOpenEditLead(contact)}
                                title="Edit Lead Details"
                                aria-label="Edit contact"
                                data-testid={`btn-edit-lead-${contact._id}`}
                              >
                                <Edit3 size={14} />
                              </button>

                              {/* Delete Contact */}
                              <button
                                type="button"
                                className="row-action-btn btn-danger-hover"
                                onClick={() => handleDeleteOne(contact._id, contact.name || contact.phone)}
                                title="Delete Contact"
                                aria-label="Delete contact"
                                data-testid={`btn-delete-${contact._id}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* PAGINATION FOOTER (Wababa style) */}
            <footer className="contacts-pagination">
              <div className="pagination-left">
                <span>
                  Showing{' '}
                  <strong>{total === 0 ? 0 : (page - 1) * limit + 1}</strong> to{' '}
                  <strong>{Math.min(page * limit, total)}</strong> of{' '}
                  <strong>{total}</strong> contacts
                </span>
              </div>
              <div className="pagination-controls">
                {/* Density quick toggle button matching Wababa footer */}
                <button
                  type="button"
                  className="btn-pagination-density"
                  onClick={() => setTableDensity(tableDensity === 'compact' ? 'comfortable' : 'compact')}
                  title="Toggle table row density"
                  aria-label="Toggle row density"
                  data-testid="footer-density-toggle"
                >
                  <span>{tableDensity === 'comfortable' ? 'Comfortable' : 'Compact'}</span>
                </button>

                <button
                  type="button"
                  className="pagination-btn pagination-nav-btn"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                  title="Previous page"
                >
                  <ChevronLeft size={15} />
                  <span>Previous</span>
                </button>
                <span className="pagination-current-page">
                  Page {page} of {totalPages || 1}
                </span>
                <button
                  type="button"
                  className="pagination-btn pagination-nav-btn"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="Next page"
                  title="Next page"
                >
                  <span>Next</span>
                  <ChevronRight size={15} />
                </button>
              </div>
            </footer>
          </section>
        </div>
      </>
    ) : (
        /* DUPLICATE GROUPS TAB */
        <div className="duplicates-panel" data-testid="duplicates-panel">
          <div className="duplicates-header">
            <div>
              <h3>Normalized Phone Duplicate Groups</h3>
              <p className="text-muted text-sm">
                Groups of multiple contacts sharing the same canonical WhatsApp phone number.
              </p>
            </div>
            <button
              type="button"
              className="btn-header-secondary"
              onClick={fetchDuplicates}
              disabled={isDuplicatesLoading}
            >
              <RefreshCw size={14} className={isDuplicatesLoading ? 'spin' : ''} />
              <span>Refresh Audit</span>
            </button>
          </div>

          {isDuplicatesLoading ? (
            <div className="contacts-loading">
              <div className="loading-spinner" />
              <p>Analyzing duplicate groups...</p>
            </div>
          ) : !duplicatesReport || duplicatesReport.totalDuplicateGroups === 0 ? (
            <div className="contacts-empty">
              <CheckCircle2 size={40} className="text-emerald-400" />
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

      {/* MORE FILTERS MODAL */}
      {isMoreFiltersOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
        <div className="modal-card">
          <div className="modal-header">
            <div className="flex-row items-center gap-2">
              <Filter size={18} className="text-emerald-400" />
              <h3>Advanced Filter Options</h3>
            </div>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setIsMoreFiltersOpen(false)}
            >
              <X size={18} />
            </button>
          </div>
          <div className="modal-body">
            <div className="form-group">
              <label>Pipeline Stage</label>
              <select
                value={selectedStage}
                onChange={(e) => {
                  setSelectedStage(e.target.value);
                  setPage(1);
                }}
                className="filter-modal-select"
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
            </div>

            <div className="form-group">
              <label>WhatsApp Compliance & Consent</label>
              <select
                value={filterOptedOut}
                onChange={(e) => {
                  setFilterOptedOut(e.target.value);
                  setPage(1);
                }}
                className="filter-modal-select"
                data-testid="filter-compliance"
              >
                <option value="ALL">All Compliance</option>
                <option value="ACTIVE">Opted In (Active)</option>
                <option value="OPTED_OUT">Opted Out</option>
              </select>
            </div>

            <div className="form-group">
              <label>Assigned Team Member</label>
              <select
                value={assignedAgentFilter}
                onChange={(e) => {
                  setAssignedAgentFilter(e.target.value);
                  setPage(1);
                }}
                className="filter-modal-select"
              >
                <option value="ALL">All Team Members</option>
                <option value="UNASSIGNED">Unassigned Only</option>
                {agents.map((a) => (
                  <option key={a._id} value={a._id}>
                    {a.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label>Follow-Up Status</label>
              <select
                value={followUpFilter}
                onChange={(e) => {
                  setFollowUpFilter(e.target.value);
                  setPage(1);
                }}
                className="filter-modal-select"
              >
                <option value="ALL">All Follow-ups</option>
                <option value="SCHEDULED">Scheduled</option>
                <option value="OVERDUE">Overdue</option>
                <option value="COMPLETED">Completed</option>
                <option value="NONE">No Follow-up</option>
              </select>
            </div>
          </div>
          <div className="modal-footer">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setSelectedStage('ALL');
                setFilterOptedOut('ALL');
                setAssignedAgentFilter('ALL');
                setFollowUpFilter('ALL');
                setSelectedTag(null);
                setPage(1);
                setIsMoreFiltersOpen(false);
              }}
            >
              Reset All
            </button>
            <button
              type="button"
              className="btn-header-primary"
              onClick={() => {
                setPage(1);
                setIsMoreFiltersOpen(false);
              }}
            >
              Apply Filters
            </button>
          </div>
        </div>
      </div>
    )}

      {/* BULK TAG MODAL */}
      {isBulkTagModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <h3>Bulk Manage Tags ({selectedIds.length} contacts)</h3>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setIsBulkTagModalOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Action</label>
                <div className="radio-group-row">
                  <label className="radio-label">
                    <input
                      type="radio"
                      name="bulkTagAction"
                      checked={bulkTagAction === 'add'}
                      onChange={() => setBulkTagAction('add')}
                    />
                    <span>Add Tags</span>
                  </label>
                  <label className="radio-label">
                    <input
                      type="radio"
                      name="bulkTagAction"
                      checked={bulkTagAction === 'remove'}
                      onChange={() => setBulkTagAction('remove')}
                    />
                    <span>Remove Tags</span>
                  </label>
                </div>
              </div>

              <div className="form-group">
                <label>Tags (comma separated)</label>
                <input
                  type="text"
                  placeholder="e.g. vip, retail, webinar"
                  value={bulkTagInput}
                  onChange={(e) => setBulkTagInput(e.target.value)}
                  className="filter-modal-select"
                />
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setIsBulkTagModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-header-primary"
                onClick={handleBulkTagSubmit}
                disabled={isBulkActionPending}
              >
                {isBulkActionPending ? 'Processing...' : 'Apply Tags'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QR CODE ACTION MODAL */}
      {isQrModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <div className="flex-row items-center gap-2">
                <QrCode size={18} className="text-emerald-400" />
                <h3>WhatsApp Click-to-Chat QR Code</h3>
              </div>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setIsQrModalOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body text-center">
              <p className="text-muted text-sm" style={{ marginBottom: '1rem' }}>
                Scan to start a direct WhatsApp conversation or share the link with customers.
              </p>
              <div className="qr-preview-box">
                {/* SVG QR Code Simulation */}
                <svg
                  width="180"
                  height="180"
                  viewBox="0 0 100 100"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  className="qr-svg"
                >
                  <rect width="100" height="100" fill="#ffffff" rx="8" />
                  <rect x="10" y="10" width="24" height="24" fill="#000000" />
                  <rect x="14" y="14" width="16" height="16" fill="#ffffff" />
                  <rect x="18" y="18" width="8" height="8" fill="#000000" />
                  <rect x="66" y="10" width="24" height="24" fill="#000000" />
                  <rect x="70" y="14" width="16" height="16" fill="#ffffff" />
                  <rect x="74" y="18" width="8" height="8" fill="#000000" />
                  <rect x="10" y="66" width="24" height="24" fill="#000000" />
                  <rect x="14" y="70" width="16" height="16" fill="#ffffff" />
                  <rect x="18" y="74" width="8" height="8" fill="#000000" />
                  <rect x="42" y="14" width="8" height="8" fill="#000000" />
                  <rect x="42" y="30" width="8" height="8" fill="#000000" />
                  <rect x="42" y="46" width="16" height="16" fill="#000000" />
                  <rect x="66" y="46" width="8" height="8" fill="#000000" />
                  <rect x="42" y="70" width="8" height="16" fill="#000000" />
                  <rect x="58" y="74" width="16" height="8" fill="#000000" />
                  <rect x="78" y="66" width="8" height="8" fill="#000000" />
                  <rect x="82" y="78" width="8" height="12" fill="#000000" />
                </svg>
              </div>
              <div className="qr-link-box">
                <span className="font-mono text-xs text-muted truncate">
                  https://wa.me/message/OXIRIO_CONNECT
                </span>
                <button
                  type="button"
                  className="btn-header-secondary btn-sm"
                  onClick={() => {
                    navigator.clipboard.writeText('https://wa.me/message/OXIRIO_CONNECT');
                    showToast('Link copied to clipboard');
                  }}
                >
                  <Copy size={13} />
                  <span>Copy</span>
                </button>
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setIsQrModalOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SETTINGS / TABLE PREFERENCES MODAL */}
      {isSettingsModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div className="modal-header">
              <div className="flex-row items-center gap-2">
                <Settings size={18} className="text-emerald-400" />
                <h3>Table & Layout Preferences</h3>
              </div>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setIsSettingsModalOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Row Density</label>
                <div className="radio-group-row">
                  <label className="radio-label">
                    <input
                      type="radio"
                      name="tableDensityPref"
                      checked={tableDensity === 'compact'}
                      onChange={() => setTableDensity('compact')}
                    />
                    <span>Compact (High Density)</span>
                  </label>
                  <label className="radio-label">
                    <input
                      type="radio"
                      name="tableDensityPref"
                      checked={tableDensity === 'comfortable'}
                      onChange={() => setTableDensity('comfortable')}
                    />
                    <span>Comfortable</span>
                  </label>
                </div>
              </div>

              <div className="form-group">
                <label>Default Page Size</label>
                <select
                  value={limit}
                  onChange={(e) => {
                    setLimit(Number(e.target.value));
                    setPage(1);
                  }}
                  className="filter-modal-select"
                >
                  <option value={10}>10 rows per page</option>
                  <option value={20}>20 rows per page</option>
                  <option value={50}>50 rows per page</option>
                  <option value={100}>100 rows per page</option>
                </select>
              </div>

              <div className="form-group">
                <label>Tags Sidebar Visibility</label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={!isTagsCollapsed}
                    onChange={(e) => setIsTagsCollapsed(!e.target.checked)}
                  />
                  <span>Show Tags panel on left</span>
                </label>
              </div>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn-header-primary"
                onClick={() => setIsSettingsModalOpen(false)}
              >
                Save Preferences
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CREATE CONTACT MODAL */}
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
                    <ShieldCheck size={16} className="text-emerald-400" /> WhatsApp Consent & Compliance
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
                  className="btn-header-primary"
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

      {/* CUSTOMER 360 DRAWER */}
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
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => handleOpenEditLead(selectedContact)}
                  data-testid="btn-360-edit-lead"
                  title="Edit Lead details"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                >
                  <Edit3 size={13} />
                  <span>Edit Details</span>
                </button>
                <button type="button" className="btn-ghost" onClick={handleClose360} aria-label="Close 360 drawer">
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className="drawer-body">
              {/* Profile Card */}
              <div className="drawer-profile-card">
                <div className="drawer-avatar">
                  {selectedContact.name?.[0] || 'C'}
                </div>
                <div className="drawer-profile-info" style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                    <h4>{selectedContact.name || 'Unnamed Contact'}</h4>
                    <button
                      type="button"
                      className="btn-ghost btn-xs text-emerald-400"
                      onClick={() => handleOpenEditLead(selectedContact)}
                      data-testid="btn-drawer-profile-edit-lead"
                      title="Edit Lead"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                    >
                      <Edit3 size={12} /> Edit Details
                    </button>
                  </div>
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
                        className="btn-ghost btn-xs text-emerald-400"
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
      {/* EDIT LEAD MODAL */}
      <EditLeadModal
        contact={editingLeadContact}
        isOpen={isEditLeadOpen}
        onClose={handleCloseEditLead}
        onSaveSuccess={handleEditLeadSuccess}
        existingTags={tags}
      />
    </div>
  );
};
export default ContactsView;
