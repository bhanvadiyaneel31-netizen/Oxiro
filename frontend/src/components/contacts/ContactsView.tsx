import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
  RefreshCw,
  Edit3,
  Eye,
  Type,
  Check,
  Megaphone,
  Upload,
} from 'lucide-react';
import { EditLeadModal } from './EditLeadModal';
import { AddLeadModal } from './AddLeadModal';
import { ImportLeadsModal } from './ImportLeadsModal';
import { SyncGmailModal } from './SyncGmailModal';
import { InlineCellEditor } from './InlineCellEditor';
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

export const FOLLOW_UP_OPTIONS = [
  { value: 'ALL', label: 'All follow-ups' },
  { value: 'OVERDUE', label: 'Overdue' },
  { value: 'DUE_TODAY', label: 'Due today' },
  { value: 'DUE_TOMORROW', label: 'Due tomorrow' },
  { value: 'THIS_WEEK', label: 'This week' },
  { value: 'NO_FOLLOWUP', label: 'No follow-up' },
];

export const FONT_OPTIONS = [
  { value: 'default', label: 'Default — Medium', triggerLabel: 'Font: Default' },
  { value: 'small', label: 'Small', triggerLabel: 'Font: Small' },
  { value: 'large', label: 'Large', triggerLabel: 'Font: Large' },
];

export const ROW_OPTIONS = [
  { value: 100, label: '100 rows' },
  { value: 500, label: '500 rows' },
  { value: 1000, label: '1000 rows' },
  { value: 'all', label: 'All rows' },
];

export interface ContactsViewProps {
  onNavigate?: (view: any) => void;
}

export const ContactsView: React.FC<ContactsViewProps> = ({ onNavigate }) => {
  const [activeTab, setActiveTab] = useState<'directory' | 'duplicates'>('directory');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [limit, setLimit] = useState<number | 'all'>(100);

  // Search and Primary Filters
  const [searchInput, setSearchInput] = useState<string>('');
  const [search, setSearch] = useState<string>('');
  const [selectedStage, setSelectedStage] = useState<string>('ALL');
  const [filterOptedOut, setFilterOptedOut] = useState<string>('ALL');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [assignedAgentFilter, setAssignedAgentFilter] = useState<string>('ALL');
  const [followUpFilter, setFollowUpFilter] = useState<string>('ALL');
  const [dateFieldFilter, setDateFieldFilter] = useState<'createdAt' | 'lastActivityAt'>('createdAt');
  const [startDateFilter, setStartDateFilter] = useState<string>('');
  const [endDateFilter, setEndDateFilter] = useState<string>('');
  const [tagStatusFilter, setTagStatusFilter] = useState<'ALL' | 'TAGGED' | 'UNTAGGED'>('ALL');

  // Popover open states
  const [isTagDropdownOpen, setIsTagDropdownOpen] = useState<boolean>(false);
  const [tagFilterSearch, setTagFilterSearch] = useState<string>('');
  const [isMoreFiltersOpen, setIsMoreFiltersOpen] = useState<boolean>(false);
  const [isFollowUpOpen, setIsFollowUpOpen] = useState<boolean>(false);
  const [fontSize, setFontSize] = useState<'default' | 'small' | 'large'>('default');
  const [isFontOpen, setIsFontOpen] = useState<boolean>(false);
  const [isRowsOpen, setIsRowsOpen] = useState<boolean>(false);

  // Draft filters for More Filters popover
  const [draftStage, setDraftStage] = useState<string>('ALL');
  const [draftOptedOut, setDraftOptedOut] = useState<string>('ALL');
  const [draftAssignedAgent, setDraftAssignedAgent] = useState<string>('ALL');
  const [draftDateField, setDraftDateField] = useState<'createdAt' | 'lastActivityAt'>('createdAt');
  const [draftStartDate, setDraftStartDate] = useState<string>('');
  const [draftEndDate, setDraftEndDate] = useState<string>('');
  const [draftTagStatus, setDraftTagStatus] = useState<'ALL' | 'TAGGED' | 'UNTAGGED'>('ALL');

  // Refs for outside click handling
  const toolbarRef = useRef<HTMLDivElement>(null);
  const tagDropdownRef = useRef<HTMLDivElement>(null);
  const moreFiltersRef = useRef<HTMLDivElement>(null);
  const followUpRef = useRef<HTMLDivElement>(null);
  const fontRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const lastRequestIdRef = useRef<number>(0);

  // Table Display Preferences
  const [tableDensity, setTableDensity] = useState<'compact' | 'comfortable'>('compact');
  const [isTagsCollapsed, setIsTagsCollapsed] = useState<boolean>(false);
  const [tagSearch, setTagSearch] = useState<string>('');

  // Selection & Bulk Actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isAllMatchingSelected, setIsAllMatchingSelected] = useState<boolean>(false);
  const [isBulkTagModalOpen, setIsBulkTagModalOpen] = useState<boolean>(false);
  const [bulkTagAction, setBulkTagAction] = useState<'add' | 'remove'>('add');
  const [bulkTagInput, setBulkTagInput] = useState<string>('');
  const [isBulkEditFieldModalOpen, setIsBulkEditFieldModalOpen] = useState<boolean>(false);
  const [bulkEditFieldName, setBulkEditFieldName] = useState<string>('status');
  const [bulkEditFieldValue, setBulkEditFieldValue] = useState<string>('');
  const [bulkEditCustomFieldName, setBulkEditCustomFieldName] = useState<string>('');
  const [isBulkActionPending, setIsBulkActionPending] = useState<boolean>(false);

  // Tags and Agents Data
  const [tags, setTags] = useState<ContactTagCount[]>([]);
  const [tagTotalContacts, setTagTotalContacts] = useState<number>(0);
  const [agents, setAgents] = useState<Agent[]>([]);

  // Modals & Panels
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [isQrModalOpen, setIsQrModalOpen] = useState<boolean>(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState<boolean>(false);
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState<boolean>(false);
  const [isImportLeadsModalOpen, setIsImportLeadsModalOpen] = useState<boolean>(false);
  const [isSyncGmailModalOpen, setIsSyncGmailModalOpen] = useState<boolean>(false);

  // 360 Detail Drawer State
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [profile360, setProfile360] = useState<Customer360Profile | null>(null);
  const [editStage, setEditStage] = useState<ContactStage>('NEW_LEAD');
  const [editTags, setEditTags] = useState<string>('');
  const [isUpdating, setIsUpdating] = useState<boolean>(false);

  // Wababa Edit Lead Modal State
  const [isEditLeadOpen, setIsEditLeadOpen] = useState<boolean>(false);
  const [editingLeadContact, setEditingLeadContact] = useState<Contact | null>(null);

  // Inline Cell Editing State
  const [editingCell, setEditingCell] = useState<{ contactId: string; field: string } | null>(null);
  const [isSavingCell, setIsSavingCell] = useState<boolean>(false);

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

  // Debounce search input to query
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const handleClearSearch = () => {
    setSearchInput('');
    setSearch('');
    setPage(1);
  };

  // Close dropdowns on outside click or Escape
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setIsTagDropdownOpen(false);
        setIsMoreFiltersOpen(false);
        setIsFollowUpOpen(false);
        setIsFontOpen(false);
        setIsRowsOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsTagDropdownOpen(false);
        setIsMoreFiltersOpen(false);
        setIsFollowUpOpen(false);
        setIsFontOpen(false);
        setIsRowsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  // Fetch Contacts with strict server parameters
  const fetchContacts = useCallback(async () => {
    const requestId = ++lastRequestIdRef.current;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.contacts.listContacts({
        search: search.trim() || undefined,
        stage: selectedStage !== 'ALL' && selectedStage !== 'OPTED_IN' && selectedStage !== 'OPTED_OUT' ? selectedStage : undefined,
        status: selectedStage === 'OPTED_IN' || selectedStage === 'OPTED_OUT' ? selectedStage : undefined,
        optedOut: filterOptedOut === 'ALL'
          ? (selectedStage === 'OPTED_OUT' ? true : selectedStage === 'OPTED_IN' ? false : undefined)
          : filterOptedOut === 'OPTED_OUT',
        tag: selectedTag || undefined,
        tags: selectedTags.length > 0 ? selectedTags : undefined,
        tagStatus: tagStatusFilter !== 'ALL' ? tagStatusFilter : undefined,
        startDate: startDateFilter || undefined,
        endDate: endDateFilter || undefined,
        dateField: dateFieldFilter,
        assignedAgentId: assignedAgentFilter !== 'ALL' ? assignedAgentFilter : undefined,
        followUp: followUpFilter !== 'ALL' ? followUpFilter : undefined,
        tzOffset: new Date().getTimezoneOffset(),
        page,
        limit: limit === 'all' ? 5000 : limit,
      });

      if (requestId === lastRequestIdRef.current) {
        if (res.success) {
          setContacts(res.contacts || []);
          setTotal(res.total || 0);
          setTotalPages(res.totalPages || 1);
        } else {
          setError((res as any).error || 'Failed to load contacts');
        }
      }
    } catch (err: any) {
      if (requestId === lastRequestIdRef.current) {
        setError(err?.message || 'Failed to load contacts');
      }
    } finally {
      if (requestId === lastRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [
    search,
    selectedStage,
    filterOptedOut,
    selectedTag,
    selectedTags,
    tagStatusFilter,
    startDateFilter,
    endDateFilter,
    dateFieldFilter,
    assignedAgentFilter,
    followUpFilter,
    page,
    limit,
  ]);

  // Tag filter handling in popover
  const handleToggleTag = (tagName: string) => {
    setSelectedTags((prev) => {
      const exists = prev.includes(tagName);
      if (exists) {
        return prev.filter((t) => t !== tagName);
      } else {
        return [...prev, tagName];
      }
    });
    setSelectedTag(null);
  };

  // More Filters actions
  const handleOpenMoreFilters = () => {
    setDraftStage(selectedStage);
    setDraftOptedOut(filterOptedOut);
    setDraftAssignedAgent(assignedAgentFilter);
    setDraftDateField(dateFieldFilter);
    setDraftStartDate(startDateFilter);
    setDraftEndDate(endDateFilter);
    setDraftTagStatus(tagStatusFilter);
    setIsMoreFiltersOpen((prev) => !prev);
    setIsTagDropdownOpen(false);
    setIsFollowUpOpen(false);
    setIsFontOpen(false);
    setIsRowsOpen(false);
  };

  const handleResetMoreFilters = () => {
    setDraftStage('ALL');
    setDraftOptedOut('ALL');
    setDraftAssignedAgent('ALL');
    setDraftDateField('createdAt');
    setDraftStartDate('');
    setDraftEndDate('');
    setDraftTagStatus('ALL');

    setSelectedStage('ALL');
    setFilterOptedOut('ALL');
    setAssignedAgentFilter('ALL');
    setDateFieldFilter('createdAt');
    setStartDateFilter('');
    setEndDateFilter('');
    setTagStatusFilter('ALL');
    setPage(1);
    setIsMoreFiltersOpen(false);
  };

  const handleApplyMoreFilters = () => {
    if (draftStartDate && draftEndDate && draftEndDate < draftStartDate) {
      return;
    }
    setSelectedStage(draftStage);
    setFilterOptedOut(draftOptedOut);
    setAssignedAgentFilter(draftAssignedAgent);
    setDateFieldFilter(draftDateField);
    setStartDateFilter(draftStartDate);
    setEndDateFilter(draftEndDate);
    setTagStatusFilter(draftTagStatus);
    setPage(1);
    setIsMoreFiltersOpen(false);
  };

  const isDateRangeInvalid = useMemo(() => {
    if (draftStartDate && draftEndDate) {
      return draftEndDate < draftStartDate;
    }
    return false;
  }, [draftStartDate, draftEndDate]);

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

  // Filtered tags for popover dropdown
  const popoverFilteredTags = useMemo(() => {
    if (!tagFilterSearch.trim()) return tags;
    const lower = tagFilterSearch.trim().toLowerCase();
    return tags.filter((t) => t.name.toLowerCase().includes(lower));
  }, [tags, tagFilterSearch]);

  const activeMoreFiltersCount =
    (selectedStage !== 'ALL' ? 1 : 0) +
    (filterOptedOut !== 'ALL' ? 1 : 0) +
    (assignedAgentFilter !== 'ALL' ? 1 : 0) +
    (startDateFilter || endDateFilter ? 1 : 0) +
    (tagStatusFilter !== 'ALL' ? 1 : 0);
  const hasActiveMoreFilters = activeMoreFiltersCount > 0;

  // Clear selection on filter, search or page changes
  useEffect(() => {
    setSelectedIds([]);
    setIsAllMatchingSelected(false);
  }, [
    search,
    selectedStage,
    filterOptedOut,
    selectedTag,
    selectedTags,
    tagStatusFilter,
    startDateFilter,
    endDateFilter,
    dateFieldFilter,
    assignedAgentFilter,
    followUpFilter,
    page,
    limit,
  ]);

  // Construct active filter object for server-side multi-page bulk actions
  const getActiveFilter = useCallback(() => ({
    search: search.trim() || undefined,
    stage:
      selectedStage !== 'ALL' && selectedStage !== 'OPTED_IN' && selectedStage !== 'OPTED_OUT'
        ? selectedStage
        : undefined,
    status:
      selectedStage === 'OPTED_IN' || selectedStage === 'OPTED_OUT' ? selectedStage : undefined,
    optedOut:
      filterOptedOut === 'ALL'
        ? selectedStage === 'OPTED_OUT'
          ? true
          : selectedStage === 'OPTED_IN'
          ? false
          : undefined
        : filterOptedOut === 'OPTED_OUT',
    tag: selectedTag || undefined,
    tags: selectedTags.length > 0 ? selectedTags : undefined,
    tagStatus: tagStatusFilter !== 'ALL' ? tagStatusFilter : undefined,
    startDate: startDateFilter || undefined,
    endDate: endDateFilter || undefined,
    dateField: dateFieldFilter,
    assignedAgentId: assignedAgentFilter !== 'ALL' ? assignedAgentFilter : undefined,
    followUp: followUpFilter !== 'ALL' ? followUpFilter : undefined,
    tzOffset: new Date().getTimezoneOffset(),
  }), [
    search,
    selectedStage,
    filterOptedOut,
    selectedTag,
    selectedTags,
    tagStatusFilter,
    startDateFilter,
    endDateFilter,
    dateFieldFilter,
    assignedAgentFilter,
    followUpFilter,
  ]);

  // Selection handlers
  const handleToggleSelectAll = () => {
    if (contacts.length === 0) return;
    if (selectedIds.length === contacts.length) {
      setSelectedIds([]);
      setIsAllMatchingSelected(false);
    } else {
      setSelectedIds(contacts.map((c) => c._id));
      setIsAllMatchingSelected(false);
    }
  };

  const handleToggleSelectOne = (id: string) => {
    if (isAllMatchingSelected) {
      setIsAllMatchingSelected(false);
    }
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllMatches = () => {
    setSelectedIds(contacts.map((c) => c._id));
    setIsAllMatchingSelected(true);
    showToast(`All ${total.toLocaleString()}+ matching contacts selected`);
  };

  // Inline Cell Save
  const handleSaveInlineEdit = async (contactId: string, field: string, value: any): Promise<boolean> => {
    if (isSavingCell) return false;

    const contact = contacts.find((c) => c._id === contactId);
    if (!contact) return false;

    // Check whether value actually changed
    let hasChanged = false;
    if (field === 'tags') {
      const prevTags = (contact.tags || []).slice().sort().join(',');
      const newTags = (Array.isArray(value) ? value : []).slice().sort().join(',');
      hasChanged = prevTags !== newTags;
    } else if (field === 'assignedAgentId') {
      const prevId =
        typeof contact.assignedAgentId === 'object' && contact.assignedAgentId
          ? contact.assignedAgentId._id
          : contact.assignedAgentId || '';
      hasChanged = (prevId || '') !== (value || '');
    } else if (field === 'expectedBusiness') {
      hasChanged = Number(contact.expectedBusiness || 0) !== Number(value || 0);
    } else if (field in contact) {
      hasChanged = (contact as any)[field] !== value;
    } else {
      const prevCustom = contact.customFields?.[field] || '';
      hasChanged = prevCustom !== value;
    }

    if (!hasChanged) {
      setEditingCell(null);
      return true;
    }

    try {
      setIsSavingCell(true);
      let payload: any = {};
      if (['name', 'phone', 'email', 'stage', 'status', 'tags', 'assignedAgentId', 'expectedBusiness'].includes(field)) {
        payload[field] = value;
      } else {
        payload.customFields = { ...(contact.customFields || {}), [field]: value };
      }

      const res = await api.contacts.updateContact(contactId, payload);
      if (res.success && res.contact) {
        setContacts((prev) =>
          prev.map((c) => (c._id === contactId ? { ...c, ...res.contact } : c))
        );
        showToast(`${field.charAt(0).toUpperCase() + field.slice(1)} updated successfully`);
        setEditingCell(null);
        return true;
      } else {
        showToast(res.error || 'Failed to update contact', 'error');
        return false;
      }
    } catch (err: any) {
      showToast(err.message || 'Error updating contact', 'error');
      return false;
    } finally {
      setIsSavingCell(false);
    }
  };

  // Inline Stage Update
  const handleInlineStageChange = async (contactId: string, newStage: ContactStage) => {
    return handleSaveInlineEdit(contactId, 'stage', newStage);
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
  const handleBulkBroadcast = () => {
    if (selectedIds.length === 0) return;
    const countDisplay = isAllMatchingSelected
      ? `all ${total.toLocaleString()}+ matching`
      : `${selectedIds.length}`;
    if (onNavigate) {
      showToast(`Opening campaigns broadcast for ${countDisplay} contacts`);
      onNavigate('campaigns');
    } else {
      showToast(`Broadcast triggered for ${countDisplay} contacts`);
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
        ...(isAllMatchingSelected
          ? { selectAllMatching: true, filter: getActiveFilter() }
          : { selectAllMatching: false, contactIds: selectedIds }),
        payload: { tags: rawTags },
      });
      if (res.success) {
        showToast(
          `${bulkTagAction === 'add' ? 'Added tags to' : 'Removed tags from'} ${res.modifiedCount} contacts`
        );
        setIsBulkTagModalOpen(false);
        setBulkTagInput('');
        setSelectedIds([]);
        setIsAllMatchingSelected(false);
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
    const deleteCountText = isAllMatchingSelected
      ? `all ${total.toLocaleString()}+ matching`
      : `${selectedIds.length}`;
    if (
      !window.confirm(
        `Are you sure you want to delete ${deleteCountText} contacts? This action cannot be undone.`
      )
    ) {
      return;
    }

    setIsBulkActionPending(true);
    try {
      const res = await api.contacts.bulkOperation({
        action: 'delete',
        ...(isAllMatchingSelected
          ? { selectAllMatching: true, filter: getActiveFilter() }
          : { selectAllMatching: false, contactIds: selectedIds }),
      });
      if (res.success) {
        showToast(`Deleted ${res.modifiedCount} contacts`);
        setSelectedIds([]);
        setIsAllMatchingSelected(false);
        fetchContacts();
        fetchTags();
      }
    } catch (err: any) {
      alert(`Bulk delete failed: ${err.message}`);
    } finally {
      setIsBulkActionPending(false);
    }
  };

  const handleBulkEditFieldSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0) return;
    const targetField =
      bulkEditFieldName === 'custom'
        ? bulkEditCustomFieldName.trim()
        : bulkEditFieldName;

    if (!targetField) {
      alert('Please select or specify a valid field name');
      return;
    }

    setIsBulkActionPending(true);
    try {
      const res = await api.contacts.bulkOperation({
        action: 'editField',
        ...(isAllMatchingSelected
          ? { selectAllMatching: true, filter: getActiveFilter() }
          : { selectAllMatching: false, contactIds: selectedIds }),
        payload: {
          fieldName: targetField,
          value: bulkEditFieldValue,
        },
      });
      if (res.success) {
        showToast(`Updated field "${targetField}" on ${res.modifiedCount} contacts`);
        setIsBulkEditFieldModalOpen(false);
        setBulkEditFieldValue('');
        setBulkEditCustomFieldName('');
        setSelectedIds([]);
        setIsAllMatchingSelected(false);
        fetchContacts();
      }
    } catch (err: any) {
      alert(`Bulk edit field failed: ${err.message}`);
    } finally {
      setIsBulkActionPending(false);
    }
  };

  // CSV Export - Streamed and filtered from backend
  const handleExportCsv = async (selectedOnly = false) => {
    setIsExportDropdownOpen(false);
    try {
      showToast('Preparing CSV export...');
      const blob = await api.contacts.exportContactsCsv({
        search: search.trim() || undefined,
        stage: selectedStage !== 'ALL' ? selectedStage : undefined,
        optedOut: filterOptedOut !== 'ALL' ? filterOptedOut : undefined,
        tag: selectedTag && selectedTag !== 'ALL' ? selectedTag : undefined,
        tags: selectedTags.length > 0 ? selectedTags.join(',') : undefined,
        followUp: followUpFilter !== 'ALL' ? followUpFilter : undefined,
        selectedIds: selectedOnly || (selectedIds.length > 0 && !isAllMatchingSelected) ? selectedIds : undefined,
        all: isAllMatchingSelected,
      });

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const today = new Date().toISOString().slice(0, 10);
      link.setAttribute('download', `oxiro-contacts-${today}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      showToast('Contacts exported to CSV successfully');
    } catch (err: any) {
      showToast(err.message || 'Failed to export CSV');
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
            <h1 className="contacts-title" aria-label="Leads">Leads</h1>
            <span className="contacts-total-pill" title="Total contacts in workspace">
              {total.toLocaleString()} contacts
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
          {/* Wababa Import / Sync Dropdown */}
          <div className="header-dropdown-wrap">
            <button
              type="button"
              className="btn-header-secondary"
              onClick={() => setIsExportDropdownOpen(!isExportDropdownOpen)}
              title="Import, sync or export contacts"
              data-testid="btn-import-sync-dropdown"
            >
              <Upload size={14} />
              <span>Import / Sync</span>
              <ChevronDown size={14} />
            </button>
            {isExportDropdownOpen && (
              <div className="header-dropdown-menu" data-testid="import-sync-dropdown-menu">
                <button
                  type="button"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    setIsImportLeadsModalOpen(true);
                  }}
                  data-testid="btn-menu-import-csv"
                >
                  <Upload size={14} />
                  <span>Import CSV / Excel</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsExportDropdownOpen(false);
                    setIsSyncGmailModalOpen(true);
                  }}
                  data-testid="btn-menu-sync-gmail"
                >
                  <Mail size={14} />
                  <span>Sync from Gmail</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportCsv(selectedIds.length > 0 && !selectAllMatching)}
                  data-testid="btn-menu-export-csv"
                >
                  <Download size={14} />
                  <span>Export CSV</span>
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
          {/* ROW 2: SEARCH & FILTER TOOLBAR (Single horizontal row matching Wababa) */}
          <div className="contacts-toolbar" ref={toolbarRef} data-testid="contacts-toolbar">
            {/* 1. Search Leads (largest flexible width) */}
            <div className="search-box">
              <Search size={14} className="search-icon" />
              <input
                type="text"
                placeholder="Search leads..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                data-testid="input-search-contacts"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="search-clear"
                  title="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            {/* 2. Filter by Tag Dropdown */}
            <div className="toolbar-popover-anchor toolbar-select-wrap" ref={tagDropdownRef}>
              <button
                type="button"
                className={`toolbar-btn-dropdown ${selectedTags.length > 0 || selectedTag ? 'active' : ''}`}
                onClick={() => {
                  setIsTagDropdownOpen(!isTagDropdownOpen);
                  setIsMoreFiltersOpen(false);
                  setIsFollowUpOpen(false);
                  setIsFontOpen(false);
                  setIsRowsOpen(false);
                }}
                data-testid="toolbar-filter-tag-trigger"
                title="Filter by tag"
              >
                <Tag size={13} className="toolbar-btn-icon" />
                <span>
                  {selectedTags.length > 1
                    ? `Tags (${selectedTags.length})`
                    : selectedTags.length === 1
                    ? `Tag: ${selectedTags[0]}`
                    : selectedTag
                    ? `Tag: ${selectedTag}`
                    : 'Filter by tag'}
                </span>
                <ChevronDown size={13} className={`chevron-indicator ${isTagDropdownOpen ? 'open' : ''}`} />
              </button>

              {/* Accessible hidden select for tests & automated tools */}
              <select
                value={selectedTag || (selectedTags.length > 0 ? selectedTags[0] : 'ALL')}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'ALL') {
                    setSelectedTag(null);
                    setSelectedTags([]);
                  } else {
                    setSelectedTag(val);
                    setSelectedTags([val]);
                  }
                  setPage(1);
                }}
                className="sr-only-select"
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

              {isTagDropdownOpen && (
                <div className="toolbar-popover tag-popover" role="dialog" aria-label="Filter by tag popover">
                  <div className="popover-search-wrap">
                    <Search size={13} className="popover-search-icon" />
                    <input
                      type="text"
                      placeholder="Search tags..."
                      value={tagFilterSearch}
                      onChange={(e) => setTagFilterSearch(e.target.value)}
                      className="popover-search-input"
                      autoFocus
                    />
                    {tagFilterSearch && (
                      <button
                        type="button"
                        className="popover-search-clear"
                        onClick={() => setTagFilterSearch('')}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>

                  <div className="popover-list">
                    <button
                      type="button"
                      className={`popover-item ${selectedTags.length === 0 && !selectedTag ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedTags([]);
                        setSelectedTag(null);
                        setPage(1);
                      }}
                    >
                      <span className="popover-item-name">All Tags</span>
                      {selectedTags.length === 0 && !selectedTag && <Check size={14} className="text-emerald-400" />}
                    </button>

                    {popoverFilteredTags.map((t) => {
                      const isChecked = selectedTags.includes(t.name) || selectedTag === t.name;
                      return (
                        <label key={t.name} className="popover-checkbox-item">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleTag(t.name)}
                          />
                          <span className="popover-item-name">{t.name}</span>
                          <span className="popover-item-count">{t.count}</span>
                        </label>
                      );
                    })}
                    {popoverFilteredTags.length === 0 && (
                      <div className="popover-empty">No tags found</div>
                    )}
                  </div>

                  <div className="popover-footer">
                    <button
                      type="button"
                      className="popover-btn-clear"
                      onClick={() => {
                        setSelectedTags([]);
                        setSelectedTag(null);
                        setPage(1);
                      }}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      className="popover-btn-apply"
                      onClick={() => {
                        setIsTagDropdownOpen(false);
                        setPage(1);
                      }}
                    >
                      Apply
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 3. More Filters Dropdown / Popover */}
            <div className="toolbar-popover-anchor" ref={moreFiltersRef}>
              <button
                type="button"
                className={`toolbar-btn-dropdown btn-toolbar-filter ${hasActiveMoreFilters ? 'active' : ''}`}
                onClick={handleOpenMoreFilters}
                data-testid="btn-more-filters"
                title="Advanced filters (Status, Date, Tags)"
              >
                <Filter size={13} className="toolbar-btn-icon" />
                <span>More filters</span>
                {activeMoreFiltersCount > 0 ? (
                  <span className="filter-count-badge">{activeMoreFiltersCount}</span>
                ) : hasActiveMoreFilters ? (
                  <span className="filter-active-dot" />
                ) : (
                  <ChevronDown size={13} className={`chevron-indicator ${isMoreFiltersOpen ? 'open' : ''}`} />
                )}
              </button>

              {isMoreFiltersOpen && (
                <div className="toolbar-popover more-filters-popover" role="dialog" aria-label="More filters popover">
                  <div className="popover-header">
                    <div className="flex-row items-center gap-2">
                      <Filter size={14} className="text-emerald-400" />
                      <span className="popover-title">More Filters</span>
                    </div>
                    <button
                      type="button"
                      className="popover-close-btn"
                      onClick={() => setIsMoreFiltersOpen(false)}
                      title="Close"
                    >
                      <X size={14} />
                    </button>
                  </div>

                  <div className="more-filters-body">
                    {/* Section 1: STATUS */}
                    <div className="popover-section">
                      <label className="popover-section-label">STATUS</label>
                      <select
                        value={draftStage}
                        onChange={(e) => {
                          setDraftStage(e.target.value);
                          setSelectedStage(e.target.value);
                          setPage(1);
                        }}
                        className="popover-select"
                        data-testid="filter-stage"
                        aria-label="Filter by stage"
                      >
                        <option value="ALL">All status</option>
                        <option value="NEW_LEAD">New Lead</option>
                        <option value="LEAD">Lead</option>
                        <option value="CONTACTED">Contacted</option>
                        <option value="DEMO">Demo</option>
                        <option value="CLIENT">Client</option>
                        <option value="NOT_INTERESTED">Not Interested</option>
                        <option value="OPTED_IN">Opted In (Consent)</option>
                        <option value="OPTED_OUT">Opted Out (Consent)</option>
                      </select>

                      <select
                        value={draftOptedOut}
                        onChange={(e) => {
                          setDraftOptedOut(e.target.value);
                          setFilterOptedOut(e.target.value);
                          setPage(1);
                        }}
                        className="popover-select"
                        data-testid="filter-compliance"
                        aria-label="Filter compliance"
                        style={{ marginTop: '4px' }}
                      >
                        <option value="ALL">All Compliance</option>
                        <option value="ACTIVE">Opted In (Active)</option>
                        <option value="OPTED_OUT">Opted Out</option>
                      </select>
                    </div>

                    {/* Section 2: DATE */}
                    <div className="popover-section">
                      <label className="popover-section-label">DATE</label>
                      <select
                        value={draftDateField}
                        onChange={(e) => setDraftDateField(e.target.value as 'createdAt' | 'lastActivityAt')}
                        className="popover-select"
                        style={{ marginBottom: '4px' }}
                      >
                        <option value="createdAt">Added</option>
                        <option value="lastActivityAt">Last Activity</option>
                      </select>

                      <div className="date-range-row">
                        <div className="date-input-wrap">
                          <span className="date-input-label">From:</span>
                          <input
                            type="date"
                            value={draftStartDate}
                            onChange={(e) => setDraftStartDate(e.target.value)}
                            className="popover-date-input"
                            placeholder="dd/mm/yyyy"
                          />
                        </div>
                        <div className="date-input-wrap">
                          <span className="date-input-label">To:</span>
                          <input
                            type="date"
                            value={draftEndDate}
                            onChange={(e) => setDraftEndDate(e.target.value)}
                            className="popover-date-input"
                            placeholder="dd/mm/yyyy"
                          />
                        </div>
                      </div>
                      {isDateRangeInvalid && (
                        <div className="date-validation-error">
                          End date cannot be earlier than start date
                        </div>
                      )}
                    </div>

                    {/* Section 3: TAGS */}
                    <div className="popover-section">
                      <label className="popover-section-label">TAGS</label>
                      <select
                        value={draftTagStatus}
                        onChange={(e) => setDraftTagStatus(e.target.value as 'ALL' | 'TAGGED' | 'UNTAGGED')}
                        className="popover-select"
                      >
                        <option value="ALL">Any tag status</option>
                        <option value="TAGGED">Tagged</option>
                        <option value="UNTAGGED">Untagged</option>
                      </select>
                    </div>
                  </div>

                  <div className="popover-footer">
                    <button
                      type="button"
                      className="popover-btn-clear"
                      onClick={handleResetMoreFilters}
                    >
                      Reset All
                    </button>
                    <button
                      type="button"
                      className="popover-btn-apply"
                      disabled={isDateRangeInvalid}
                      onClick={handleApplyMoreFilters}
                    >
                      Apply Filters
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 4. All Follow-ups Quick Filter */}
            <div className="toolbar-popover-anchor toolbar-select-wrap" ref={followUpRef}>
              <button
                type="button"
                className={`toolbar-btn-dropdown ${followUpFilter !== 'ALL' ? 'active' : ''}`}
                onClick={() => {
                  setIsFollowUpOpen(!isFollowUpOpen);
                  setIsTagDropdownOpen(false);
                  setIsMoreFiltersOpen(false);
                  setIsFontOpen(false);
                  setIsRowsOpen(false);
                }}
                data-testid="toolbar-filter-followup-trigger"
                title="Filter by follow-up"
              >
                <Clock size={13} className="toolbar-btn-icon" />
                <span>
                  {FOLLOW_UP_OPTIONS.find((o) => o.value === followUpFilter)?.label || 'All follow-ups'}
                </span>
                <ChevronDown size={13} className={`chevron-indicator ${isFollowUpOpen ? 'open' : ''}`} />
              </button>

              {/* Accessible hidden select for tests & automated tools */}
              <select
                value={followUpFilter}
                onChange={(e) => {
                  setFollowUpFilter(e.target.value);
                  setPage(1);
                }}
                className="sr-only-select"
                data-testid="toolbar-filter-followup"
                aria-label="Filter by follow-up"
              >
                {FOLLOW_UP_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
                <option value="NONE" style={{ display: 'none' }}>No Follow-up</option>
                <option value="SCHEDULED" style={{ display: 'none' }}>Scheduled</option>
                <option value="COMPLETED" style={{ display: 'none' }}>Completed</option>
              </select>

              {isFollowUpOpen && (
                <div className="toolbar-popover simple-menu-popover" role="menu">
                  {FOLLOW_UP_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`menu-option-item ${followUpFilter === opt.value ? 'selected' : ''}`}
                      onClick={() => {
                        setFollowUpFilter(opt.value);
                        setPage(1);
                        setIsFollowUpOpen(false);
                      }}
                    >
                      <span>{opt.label}</span>
                      {followUpFilter === opt.value && <Check size={14} className="text-emerald-400" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* BULK SELECTION CONTROLS (Inline right after filters when contacts are selected) */}
            {selectedIds.length > 0 && (
              <div
                className="toolbar-bulk-group bulk-actions-bar-container"
                data-testid="bulk-actions-bar"
              >
                {isAllMatchingSelected ? (
                  <>
                    {/* 1. All matching selected count */}
                    <span className="bulk-selected-count" data-testid="bulk-selected-count">
                      All {total.toLocaleString()}+ matching selected
                      <span className="sr-only"> ({total} contacts selected)</span>
                    </span>

                    {/* 2. Clear link */}
                    <button
                      type="button"
                      className="btn-toolbar-link"
                      onClick={() => setIsAllMatchingSelected(false)}
                      data-testid="bulk-clear-all-matching"
                    >
                      Clear
                    </button>

                    {/* 3. Delete all matching */}
                    <button
                      type="button"
                      className="btn-toolbar-bulk btn-toolbar-danger"
                      onClick={handleBulkDelete}
                      disabled={isBulkActionPending}
                      title={`Delete all ${total.toLocaleString()}+ contacts`}
                      data-testid="bulk-action-delete"
                    >
                      <Trash2 size={13} className="toolbar-btn-icon" />
                      <span>Delete all {total.toLocaleString()}+</span>
                    </button>

                    {/* 4. Close (X) to clear selection */}
                    <button
                      type="button"
                      className="btn-toolbar-close"
                      onClick={() => {
                        setSelectedIds([]);
                        setIsAllMatchingSelected(false);
                      }}
                      title="Clear selection"
                      data-testid="bulk-action-clear-selection"
                      aria-label="Clear selection"
                    >
                      <X size={14} />
                    </button>
                  </>
                ) : (
                  <>
                    {/* 1. Selected Count */}
                    <span className="bulk-selected-count" data-testid="bulk-selected-count">
                      <strong>{selectedIds.length}</strong> selected
                      <span className="sr-only"> ({selectedIds.length} contacts selected)</span>
                    </span>

                    {/* 2. Select all {total}+ link */}
                    {selectedIds.length === contacts.length && total > contacts.length && (
                      <button
                        type="button"
                        className="btn-toolbar-link"
                        onClick={handleSelectAllMatches}
                        data-testid="bulk-select-all-matching"
                      >
                        Select all {total.toLocaleString()}+
                      </button>
                    )}

                    {/* 3. Broadcast / megaphone action */}
                    <button
                      type="button"
                      className="btn-toolbar-bulk"
                      onClick={handleBulkBroadcast}
                      disabled={isBulkActionPending}
                      title="Broadcast to selected contacts"
                      data-testid="bulk-action-broadcast"
                    >
                      <Megaphone size={14} className="toolbar-btn-icon" />
                      <span>Broadcast</span>
                    </button>

                    {/* 4. Add tags */}
                    <button
                      type="button"
                      className="btn-toolbar-bulk"
                      onClick={() => {
                        setBulkTagAction('add');
                        setIsBulkTagModalOpen(true);
                      }}
                      disabled={isBulkActionPending}
                      title="Add tags to selected contacts"
                      data-testid="bulk-action-add-tags"
                    >
                      <Tag size={13} className="toolbar-btn-icon" />
                      <span>Add tags</span>
                    </button>

                    {/* 5. Remove tags */}
                    <button
                      type="button"
                      className="btn-toolbar-bulk"
                      onClick={() => {
                        setBulkTagAction('remove');
                        setIsBulkTagModalOpen(true);
                      }}
                      disabled={isBulkActionPending}
                      title="Remove tags from selected contacts"
                      data-testid="bulk-action-remove-tags"
                    >
                      <Tag size={13} className="toolbar-btn-icon" />
                      <span>Remove tags</span>
                    </button>

                    {/* 6. Delete */}
                    <button
                      type="button"
                      className="btn-toolbar-bulk btn-toolbar-danger"
                      onClick={handleBulkDelete}
                      disabled={isBulkActionPending}
                      title="Delete selected contacts"
                      data-testid="bulk-action-delete"
                    >
                      <Trash2 size={13} className="toolbar-btn-icon" />
                      <span>Delete</span>
                    </button>

                    {/* 7. Edit field */}
                    <button
                      type="button"
                      className="btn-toolbar-bulk"
                      onClick={() => {
                        setIsBulkEditFieldModalOpen(true);
                      }}
                      disabled={isBulkActionPending}
                      title="Edit field for selected contacts"
                      data-testid="bulk-action-edit-field"
                    >
                      <Edit3 size={13} className="toolbar-btn-icon" />
                      <span>Edit field</span>
                    </button>

                    {/* 8. Close (X) to clear selection */}
                    <button
                      type="button"
                      className="btn-toolbar-close"
                      onClick={() => {
                        setSelectedIds([]);
                        setIsAllMatchingSelected(false);
                      }}
                      title="Clear selection"
                      data-testid="bulk-action-clear-selection"
                      aria-label="Clear selection"
                    >
                      <X size={14} />
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Far Right Section: 5. Font Selector & 6. Rows Selector */}
            <div className="toolbar-right-cluster">
              {/* 5. Font Selector */}
              <div className="toolbar-popover-anchor" ref={fontRef}>
                <button
                  type="button"
                  className="toolbar-btn-dropdown"
                  onClick={() => {
                    setIsFontOpen(!isFontOpen);
                    setIsTagDropdownOpen(false);
                    setIsMoreFiltersOpen(false);
                    setIsFollowUpOpen(false);
                    setIsRowsOpen(false);
                  }}
                  data-testid="select-font-density-trigger"
                  title="Font and table text size"
                >
                  <Type size={13} className="toolbar-btn-icon" />
                  <span>
                    {FONT_OPTIONS.find((f) => f.value === fontSize)?.triggerLabel || 'Font: Default'}
                  </span>
                  <ChevronDown size={13} className={`chevron-indicator ${isFontOpen ? 'open' : ''}`} />
                </button>

                {/* Accessible hidden select for tests */}
                <select
                  value={fontSize === 'default' ? 'compact' : fontSize === 'large' ? 'comfortable' : 'small'}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'compact' || val === 'default') {
                      setFontSize('default');
                      setTableDensity('compact');
                    } else if (val === 'comfortable' || val === 'large') {
                      setFontSize('large');
                      setTableDensity('comfortable');
                    } else if (val === 'small') {
                      setFontSize('small');
                      setTableDensity('compact');
                    }
                  }}
                  className="sr-only-select"
                  data-testid="select-font-density"
                  aria-label="Font and density"
                >
                  <option value="default">Default — Medium</option>
                  <option value="small">Small</option>
                  <option value="large">Large</option>
                  <option value="compact">Font: Normal</option>
                  <option value="comfortable">Font: Large</option>
                </select>

                {isFontOpen && (
                  <div className="toolbar-popover simple-menu-popover" role="menu">
                    {FONT_OPTIONS.map((f) => (
                      <button
                        key={f.value}
                        type="button"
                        className={`menu-option-item ${fontSize === f.value ? 'selected' : ''}`}
                        onClick={() => {
                          setFontSize(f.value as any);
                          setIsFontOpen(false);
                        }}
                      >
                        <span>{f.label}</span>
                        {fontSize === f.value && <Check size={14} className="text-emerald-400" />}
                      </button>
                    ))}
                  </div>
                )}
                {/* Accessible density buttons for backward compatibility */}
                <div className="density-toggle" style={{ display: 'none' }}>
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

              {/* 6. Rows Selector */}
              <div className="toolbar-popover-anchor" ref={rowsRef}>
                <button
                  type="button"
                  className="toolbar-btn-dropdown"
                  onClick={() => {
                    setIsRowsOpen(!isRowsOpen);
                    setIsTagDropdownOpen(false);
                    setIsMoreFiltersOpen(false);
                    setIsFollowUpOpen(false);
                    setIsFontOpen(false);
                  }}
                  data-testid="select-rows-per-page-trigger"
                  title="Rows per page"
                >
                  <span>
                    {limit === 'all' ? 'All rows' : `${limit} rows`}
                  </span>
                  <ChevronDown size={13} className={`chevron-indicator ${isRowsOpen ? 'open' : ''}`} />
                </button>

                {/* Accessible hidden select for tests */}
                <select
                  value={limit}
                  onChange={(e) => {
                    const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                    setLimit(val as any);
                    setPage(1);
                  }}
                  className="sr-only-select"
                  data-testid="select-rows-per-page"
                  aria-label="Rows per page"
                >
                  <option value={100}>100 rows</option>
                  <option value={500}>500 rows</option>
                  <option value={1000}>1000 rows</option>
                  <option value="all">All rows</option>
                  <option value={20} style={{ display: 'none' }}>20 / page</option>
                  <option value={50} style={{ display: 'none' }}>50 / page</option>
                  <option value={100} style={{ display: 'none' }}>100 / page</option>
                </select>

                {isRowsOpen && (
                  <div className="toolbar-popover simple-menu-popover" role="menu">
                    {ROW_OPTIONS.map((r) => (
                      <button
                        key={String(r.value)}
                        type="button"
                        className={`menu-option-item ${limit === r.value ? 'selected' : ''}`}
                        onClick={() => {
                          setLimit(r.value as any);
                          setPage(1);
                          setIsRowsOpen(false);
                        }}
                      >
                        <span>{r.label}</span>
                        {limit === r.value && <Check size={14} className="text-emerald-400" />}
                      </button>
                    ))}
                  </div>
                )}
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

            {/* TABLE CONTENT */}
            <div className={`table-container ${tableDensity} font-${fontSize}`}>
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
                          <InlineCellEditor
                            contact={contact}
                            field="name"
                            colClassName="col-name"
                            isEditing={editingCell?.contactId === contact._id && editingCell?.field === 'name'}
                            isSaving={isSavingCell && editingCell?.contactId === contact._id && editingCell?.field === 'name'}
                            onStartEdit={() => setEditingCell({ contactId: contact._id, field: 'name' })}
                            onSave={(f, val) => handleSaveInlineEdit(contact._id, f, val)}
                            onCancel={() => setEditingCell(null)}
                          >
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
                          </InlineCellEditor>

                          {/* Phone Column (Wababa style: clean phone + compact compliance indicator) */}
                          <InlineCellEditor
                            contact={contact}
                            field="phone"
                            colClassName="col-phone font-mono"
                            isEditing={editingCell?.contactId === contact._id && editingCell?.field === 'phone'}
                            isSaving={isSavingCell && editingCell?.contactId === contact._id && editingCell?.field === 'phone'}
                            onStartEdit={() => setEditingCell({ contactId: contact._id, field: 'phone' })}
                            onSave={(f, val) => handleSaveInlineEdit(contact._id, f, val)}
                            onCancel={() => setEditingCell(null)}
                          >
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
                          </InlineCellEditor>

                          {/* Tags Column */}
                          <InlineCellEditor
                            contact={contact}
                            field="tags"
                            colClassName="col-tags"
                            existingTags={tags}
                            isEditing={editingCell?.contactId === contact._id && editingCell?.field === 'tags'}
                            isSaving={isSavingCell && editingCell?.contactId === contact._id && editingCell?.field === 'tags'}
                            onStartEdit={() => setEditingCell({ contactId: contact._id, field: 'tags' })}
                            onSave={(f, val) => handleSaveInlineEdit(contact._id, f, val)}
                            onCancel={() => setEditingCell(null)}
                          >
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
                          </InlineCellEditor>

                          {/* Stage Column (Editable Dropdown) */}
                          <InlineCellEditor
                            contact={contact}
                            field="stage"
                            colClassName="col-stage"
                            isEditing={editingCell?.contactId === contact._id && editingCell?.field === 'stage'}
                            isSaving={isSavingCell && editingCell?.contactId === contact._id && editingCell?.field === 'stage'}
                            onStartEdit={() => setEditingCell({ contactId: contact._id, field: 'stage' })}
                            onSave={(f, val) => handleSaveInlineEdit(contact._id, f, val)}
                            onCancel={() => setEditingCell(null)}
                          >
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
                          </InlineCellEditor>

                          {/* Assigned To Column */}
                          <InlineCellEditor
                            contact={contact}
                            field="assignedAgentId"
                            colClassName="col-assigned"
                            agents={agents}
                            isEditing={editingCell?.contactId === contact._id && editingCell?.field === 'assignedAgentId'}
                            isSaving={isSavingCell && editingCell?.contactId === contact._id && editingCell?.field === 'assignedAgentId'}
                            onStartEdit={() => setEditingCell({ contactId: contact._id, field: 'assignedAgentId' })}
                            onSave={(f, val) => handleSaveInlineEdit(contact._id, f, val)}
                            onCancel={() => setEditingCell(null)}
                          >
                            <span className={`assigned-text ${!assignedName ? 'unassigned' : ''}`}>
                              {assignedName || 'Unassigned'}
                            </span>
                          </InlineCellEditor>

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
                  <strong>{total === 0 ? 0 : (page - 1) * (limit === 'all' ? total : limit) + 1}</strong> to{' '}
                  <strong>{limit === 'all' ? total : Math.min(page * limit, total)}</strong> of{' '}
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

      {/* BULK TAG MODAL */}
      {isBulkTagModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="bulk-tag-modal">
          <div className="modal-card">
            <div className="modal-header">
              <h3>
                Bulk Manage Tags ({isAllMatchingSelected ? `all ${total.toLocaleString()}+ matching contacts` : `${selectedIds.length} contacts`})
              </h3>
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

      {/* BULK EDIT FIELD MODAL */}
      {isBulkEditFieldModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="bulk-edit-field-modal">
          <div className="modal-card">
            <div className="modal-header">
              <div>
                <h3>Edit Field in Bulk</h3>
                <p className="form-help" style={{ margin: '0.2rem 0 0' }}>
                  Update a field across{' '}
                  {isAllMatchingSelected
                    ? `all ${total.toLocaleString()}+ matching contacts`
                    : `${selectedIds.length} selected contact${selectedIds.length === 1 ? '' : 's'}`}.
                </p>
              </div>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setIsBulkEditFieldModalOpen(false)}
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleBulkEditFieldSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label>Select Field to Update</label>
                  <select
                    value={bulkEditFieldName}
                    onChange={(e) => {
                      setBulkEditFieldName(e.target.value);
                      setBulkEditFieldValue('');
                    }}
                    className="filter-modal-select"
                    data-testid="bulk-edit-field-select"
                  >
                    <option value="status">Status</option>
                    <option value="stage">Stage</option>
                    <option value="assignedAgentId">Assigned Agent</option>
                    <option value="expectedBusiness">Expected Business (₹)</option>
                    <option value="custom">Custom Column / Field...</option>
                  </select>
                </div>

                {bulkEditFieldName === 'custom' && (
                  <div className="form-group">
                    <label>Custom Field Name *</label>
                    <input
                      type="text"
                      placeholder="e.g. Industry, City, Deal Size"
                      value={bulkEditCustomFieldName}
                      onChange={(e) => setBulkEditCustomFieldName(e.target.value)}
                      className="filter-modal-select"
                      required
                      data-testid="bulk-edit-custom-field-name"
                    />
                  </div>
                )}

                <div className="form-group">
                  <label>New Value</label>
                  {bulkEditFieldName === 'status' ? (
                    <select
                      value={bulkEditFieldValue}
                      onChange={(e) => setBulkEditFieldValue(e.target.value)}
                      className="filter-modal-select"
                      data-testid="bulk-edit-value-status"
                    >
                      <option value="">Select status...</option>
                      <option value="ACTIVE">Active</option>
                      <option value="INACTIVE">Inactive</option>
                      <option value="ARCHIVED">Archived</option>
                      <option value="OPTED_IN">Opted In</option>
                      <option value="OPTED_OUT">Opted Out</option>
                    </select>
                  ) : bulkEditFieldName === 'stage' ? (
                    <select
                      value={bulkEditFieldValue}
                      onChange={(e) => setBulkEditFieldValue(e.target.value)}
                      className="filter-modal-select"
                      data-testid="bulk-edit-value-stage"
                    >
                      <option value="">Select stage...</option>
                      <option value="NEW_LEAD">New Lead</option>
                      <option value="LEAD">Lead</option>
                      <option value="CONTACTED">Contacted</option>
                      <option value="DEMO">Demo</option>
                      <option value="CLIENT">Client</option>
                      <option value="NOT_INTERESTED">Not Interested</option>
                    </select>
                  ) : bulkEditFieldName === 'assignedAgentId' ? (
                    <select
                      value={bulkEditFieldValue}
                      onChange={(e) => setBulkEditFieldValue(e.target.value)}
                      className="filter-modal-select"
                      data-testid="bulk-edit-value-agent"
                    >
                      <option value="">Select agent...</option>
                      <option value="UNASSIGNED">Unassigned</option>
                      {agents.map((a) => (
                        <option key={a._id} value={a._id}>
                          {a.displayName}
                        </option>
                      ))}
                    </select>
                  ) : bulkEditFieldName === 'expectedBusiness' ? (
                    <input
                      type="number"
                      min="0"
                      step="1"
                      placeholder="e.g. 50000"
                      value={bulkEditFieldValue}
                      onChange={(e) => setBulkEditFieldValue(e.target.value)}
                      className="filter-modal-select"
                      data-testid="bulk-edit-value-number"
                    />
                  ) : (
                    <input
                      type="text"
                      placeholder="Enter field value"
                      value={bulkEditFieldValue}
                      onChange={(e) => setBulkEditFieldValue(e.target.value)}
                      className="filter-modal-select"
                      data-testid="bulk-edit-value-text"
                    />
                  )}
                </div>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIsBulkEditFieldModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-header-primary"
                  disabled={isBulkActionPending}
                  data-testid="bulk-edit-field-submit"
                >
                  {isBulkActionPending ? 'Updating...' : 'Update Field'}
                </button>
              </div>
            </form>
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

      {/* WABABA ADD LEAD MODAL */}
      <AddLeadModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        onSuccess={(newContact) => {
          showToast(`Lead "${newContact.name || newContact.phone}" created successfully`);
          setPage(1);
          fetchContacts();
          fetchTags();
        }}
        existingTags={tags}
      />

      {/* WABABA IMPORT LEADS MODAL */}
      <ImportLeadsModal
        isOpen={isImportLeadsModalOpen}
        onClose={() => setIsImportLeadsModalOpen(false)}
        onSuccess={() => {
          setPage(1);
          fetchContacts();
          fetchTags();
        }}
      />

      {/* WABABA SYNC GMAIL MODAL */}
      <SyncGmailModal
        isOpen={isSyncGmailModalOpen}
        onClose={() => setIsSyncGmailModalOpen(false)}
        onSuccess={() => {
          setPage(1);
          fetchContacts();
          fetchTags();
        }}
      />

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
