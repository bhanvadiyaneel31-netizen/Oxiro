import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import type {
  CustomerResponse,
  FollowUp,
  ResponseStats,
  FollowUpStats,
  FollowUpPriority,
  FollowUpStatus,
  FollowUpType,
  ResponseStatus,
  ResponseIntent,
  ResponseSentiment,
  Contact,
  Agent,
  InboxEventPayload,
} from '../../types';
import {
  CalendarCheck,
  MessageSquareReply,
  CheckCircle2,
  Clock,
  AlertCircle,
  Plus,
  Search,
  Check,
  Moon,
  Trash2,
  Calendar,
  User,
  TrendingUp,
  Smile,
  Meh,
  Frown,
  HelpCircle,
  Tag,
  Send,
  X,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import './ResponsesView.css';

export const ResponsesView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'followups' | 'responses'>('followups');

  // Follow-ups state
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [followUpStats, setFollowUpStats] = useState<FollowUpStats | null>(null);
  const [followUpFilter, setFollowUpFilter] = useState<'all' | 'today' | 'overdue' | 'upcoming' | 'completed' | 'snoozed'>('today');
  const [followUpPriority, setFollowUpPriority] = useState<string>('ALL');
  const [followUpSearch, setFollowUpSearch] = useState<string>('');
  const [followUpPage, setFollowUpPage] = useState<number>(1);
  const [followUpTotal, setFollowUpTotal] = useState<number>(0);
  const [followUpTotalPages, setFollowUpTotalPages] = useState<number>(1);

  // Responses state
  const [responses, setResponses] = useState<CustomerResponse[]>([]);
  const [responseStats, setResponseStats] = useState<ResponseStats | null>(null);
  const [responseStatus, setResponseStatus] = useState<string>('ALL');
  const [responseIntent, setResponseIntent] = useState<string>('ALL');
  const [responseSentiment, setResponseSentiment] = useState<string>('ALL');
  const [responseSearch, setResponseSearch] = useState<string>('');
  const [responsePage, setResponsePage] = useState<number>(1);
  const [responseTotal, setResponseTotal] = useState<number>(0);
  const [responseTotalPages, setResponseTotalPages] = useState<number>(1);

  // Loading & Error
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Contacts and Agents for modals
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);

  // Modals
  const [isCreateFollowUpOpen, setIsCreateFollowUpOpen] = useState<boolean>(false);
  const [isCompleteOpen, setIsCompleteOpen] = useState<boolean>(false);
  const [isSnoozeOpen, setIsSnoozeOpen] = useState<boolean>(false);
  const [selectedFollowUp, setSelectedFollowUp] = useState<FollowUp | null>(null);
  const [completionNotes, setCompletionNotes] = useState<string>('');
  const [snoozeUntil, setSnoozeUntil] = useState<string>('');

  // Follow-up form state
  const [createForm, setCreateForm] = useState({
    contactId: '',
    title: '',
    description: '',
    dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
    priority: 'MEDIUM' as FollowUpPriority,
    type: 'MANUAL_FOLLOWUP' as FollowUpType,
    assignedAgentId: '',
    responseId: '' as string | undefined,
  });

  // Fetch follow-ups
  const fetchFollowUps = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const [listRes, statsRes] = await Promise.all([
        api.followUps.list({
          page: followUpPage,
          limit: 15,
          filter: followUpFilter,
          priority: followUpPriority !== 'ALL' ? (followUpPriority as FollowUpPriority) : undefined,
          search: followUpSearch.trim() || undefined,
        }),
        api.followUps.getStats(),
      ]);

      if (listRes.success) {
        setFollowUps(listRes.followUps);
        setFollowUpTotal(listRes.total);
        setFollowUpTotalPages(listRes.totalPages);
      }
      if (statsRes.success) {
        setFollowUpStats(statsRes.stats);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load follow-up tasks');
    } finally {
      setIsLoading(false);
    }
  }, [followUpPage, followUpFilter, followUpPriority, followUpSearch]);

  // Fetch responses
  const fetchResponses = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      const [listRes, statsRes] = await Promise.all([
        api.responses.list({
          page: responsePage,
          limit: 15,
          status: responseStatus !== 'ALL' ? (responseStatus as ResponseStatus) : undefined,
          intent: responseIntent !== 'ALL' ? (responseIntent as ResponseIntent) : undefined,
          sentiment: responseSentiment !== 'ALL' ? (responseSentiment as ResponseSentiment) : undefined,
          search: responseSearch.trim() || undefined,
        }),
        api.responses.getStats(),
      ]);

      if (listRes.success) {
        setResponses(listRes.responses);
        setResponseTotal(listRes.total);
        setResponseTotalPages(listRes.totalPages);
      }
      if (statsRes.success) {
        setResponseStats(statsRes.stats);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load responses');
    } finally {
      setIsLoading(false);
    }
  }, [responsePage, responseStatus, responseIntent, responseSentiment, responseSearch]);

  // Load Contacts and Agents for task creation dropdowns
  useEffect(() => {
    const loadDropdownData = async () => {
      try {
        const [contactRes, agentRes] = await Promise.all([
          api.contacts.listContacts({ limit: 100 }),
          api.inbox.listAgents().catch(() => ({ success: false, agents: [] })),
        ]);
        if (contactRes.success && contactRes.contacts) {
          setContacts(contactRes.contacts);
        }
        if (agentRes.success && agentRes.agents) {
          setAgents(agentRes.agents);
        }
      } catch (e) {
        // Non-blocking
      }
    };
    loadDropdownData();
  }, []);

  // Initial and reactive fetch
  useEffect(() => {
    if (activeTab === 'followups') {
      fetchFollowUps();
    } else {
      fetchResponses();
    }
  }, [activeTab, fetchFollowUps, fetchResponses]);

  // Real-time SSE listener
  useEffect(() => {
    const unsubscribe = inboxSSE.subscribe((event: InboxEventPayload) => {
      if (
        event.type === 'response.received' ||
        event.type === 'response.updated' ||
        event.type === 'followup.created' ||
        event.type === 'followup.updated' ||
        event.type === 'followup.deleted'
      ) {
        if (activeTab === 'followups') {
          fetchFollowUps();
        } else {
          fetchResponses();
        }
      }
    });

    return unsubscribe;
  }, [activeTab, fetchFollowUps, fetchResponses]);

  // Handle task completion
  const handleCompleteTask = async (task: FollowUp) => {
    setSelectedFollowUp(task);
    setCompletionNotes('');
    setIsCompleteOpen(true);
  };

  const confirmCompleteTask = async () => {
    if (!selectedFollowUp) return;
    try {
      await api.followUps.complete(selectedFollowUp._id, completionNotes);
      setIsCompleteOpen(false);
      setSelectedFollowUp(null);
      fetchFollowUps();
    } catch (err: any) {
      alert(err?.message || 'Failed to complete task');
    }
  };

  // Handle task snooze
  const handleSnoozeTask = (task: FollowUp) => {
    setSelectedFollowUp(task);
    // Default snooze: tomorrow 9 AM
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    setSnoozeUntil(tomorrow.toISOString().slice(0, 16));
    setIsSnoozeOpen(true);
  };

  const confirmSnoozeTask = async () => {
    if (!selectedFollowUp || !snoozeUntil) return;
    try {
      await api.followUps.snooze(selectedFollowUp._id, new Date(snoozeUntil).toISOString());
      setIsSnoozeOpen(false);
      setSelectedFollowUp(null);
      fetchFollowUps();
    } catch (err: any) {
      alert(err?.message || 'Failed to snooze task');
    }
  };

  // Handle task delete
  const handleDeleteTask = async (taskId: string) => {
    if (!window.confirm('Are you sure you want to delete this follow-up task?')) return;
    try {
      await api.followUps.delete(taskId);
      fetchFollowUps();
    } catch (err: any) {
      alert(err?.message || 'Failed to delete task');
    }
  };

  // Handle create follow-up task submit
  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.contactId || !createForm.title || !createForm.dueAt) {
      alert('Please fill in contact, title, and due date.');
      return;
    }

    try {
      await api.followUps.create({
        contactId: createForm.contactId,
        title: createForm.title,
        description: createForm.description || undefined,
        dueAt: new Date(createForm.dueAt).toISOString(),
        priority: createForm.priority,
        type: createForm.type,
        assignedAgentId: createForm.assignedAgentId || null,
        responseId: createForm.responseId || null,
      });

      setIsCreateFollowUpOpen(false);
      setCreateForm({
        contactId: '',
        title: '',
        description: '',
        dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
        priority: 'MEDIUM',
        type: 'MANUAL_FOLLOWUP',
        assignedAgentId: '',
        responseId: undefined,
      });

      if (activeTab === 'followups') {
        fetchFollowUps();
      } else {
        fetchResponses();
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to create follow-up task');
    }
  };

  // Quick schedule from response card
  const handleScheduleFromResponse = (response: CustomerResponse) => {
    const contactIdStr = typeof response.contactId === 'object' ? response.contactId._id : response.contactId;
    setCreateForm({
      contactId: contactIdStr,
      title: `Follow up with ${response.contactName || response.contactPhone} (${response.intent})`,
      description: `In response to: "${response.responseText}"`,
      dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
      priority: response.intent === 'INTERESTED' ? 'HIGH' : 'MEDIUM',
      type: 'CAMPAIGN_RESPONSE',
      assignedAgentId: typeof response.assignedAgentId === 'object' && response.assignedAgentId ? response.assignedAgentId._id : '',
      responseId: response._id,
    });
    setIsCreateFollowUpOpen(true);
  };

  // Update response status directly
  const handleUpdateResponseStatus = async (responseId: string, newStatus: ResponseStatus) => {
    try {
      await api.responses.update(responseId, { status: newStatus });
      fetchResponses();
    } catch (err: any) {
      alert(err?.message || 'Failed to update response status');
    }
  };

  const getPriorityBadge = (priority: FollowUpPriority) => {
    switch (priority) {
      case 'URGENT':
        return <span className="badge badge-urgent">Urgent</span>;
      case 'HIGH':
        return <span className="badge badge-high">High</span>;
      case 'MEDIUM':
        return <span className="badge badge-medium">Medium</span>;
      case 'LOW':
      default:
        return <span className="badge badge-low">Low</span>;
    }
  };

  const getIntentBadge = (intent: ResponseIntent) => {
    switch (intent) {
      case 'INTERESTED':
        return <span className="intent-badge intent-interested">Interested</span>;
      case 'OPT_OUT':
        return <span className="intent-badge intent-optout">Opt-Out</span>;
      case 'SUPPORT':
        return <span className="intent-badge intent-support">Support</span>;
      case 'QUESTION':
        return <span className="intent-badge intent-question">Question</span>;
      case 'NOT_INTERESTED':
        return <span className="intent-badge intent-notinterested">Not Interested</span>;
      case 'GENERAL':
      default:
        return <span className="intent-badge intent-general">General</span>;
    }
  };

  const getSentimentIcon = (sentiment: ResponseSentiment) => {
    switch (sentiment) {
      case 'POSITIVE':
        return <span title="Positive sentiment" style={{ color: '#10b981', display: 'inline-flex', alignItems: 'center' }}><Smile size={16} /></span>;
      case 'NEGATIVE':
        return <span title="Negative sentiment" style={{ color: '#ef4444', display: 'inline-flex', alignItems: 'center' }}><Frown size={16} /></span>;
      case 'QUESTION':
        return <span title="Inquiry / Question" style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center' }}><HelpCircle size={16} /></span>;
      case 'NEUTRAL':
      default:
        return <span title="Neutral sentiment" style={{ color: '#94a3b8', display: 'inline-flex', alignItems: 'center' }}><Meh size={16} /></span>;
    }
  };

  const isOverdue = (dueAt: string, status: FollowUpStatus) => {
    if (status === 'COMPLETED' || status === 'CANCELLED') return false;
    return new Date(dueAt).getTime() < Date.now();
  };

  const isDueToday = (dueAt: string, status: FollowUpStatus) => {
    if (status === 'COMPLETED' || status === 'CANCELLED') return false;
    const due = new Date(dueAt);
    const today = new Date();
    return (
      due.getDate() === today.getDate() &&
      due.getMonth() === today.getMonth() &&
      due.getFullYear() === today.getFullYear()
    );
  };

  return (
    <div className="responses-container" data-testid="responses-view">
      {/* Top Bar */}
      <div className="responses-top-bar">
        <div className="responses-header-left">
          <h1 className="responses-title">
            <CalendarCheck size={24} style={{ color: '#10b981' }} />
            Responses & Follow-ups
          </h1>
          <p className="responses-subtitle">
            Manage customer campaign replies, scheduled follow-up tasks, and sales reminders with zero lost leads.
          </p>
        </div>

        <div className="responses-header-actions">
          {/* Main Navigation Tabs */}
          <div className="responses-main-tabs">
            <button
              className={`responses-tab-btn ${activeTab === 'followups' ? 'active' : ''}`}
              onClick={() => setActiveTab('followups')}
              data-testid="tab-followups"
            >
              <CheckCircle2 size={16} />
              Follow-up Tasks
              {followUpStats?.overdue ? (
                <span className="tab-badge tab-badge-red">{followUpStats.overdue} Overdue</span>
              ) : followUpStats?.dueToday ? (
                <span className="tab-badge tab-badge-amber">{followUpStats.dueToday} Today</span>
              ) : null}
            </button>

            <button
              className={`responses-tab-btn ${activeTab === 'responses' ? 'active' : ''}`}
              onClick={() => setActiveTab('responses')}
              data-testid="tab-responses"
            >
              <MessageSquareReply size={16} />
              Campaign Responses
              {responseStats?.total ? (
                <span className="tab-badge">{responseStats.total}</span>
              ) : null}
            </button>
          </div>

          <button
            className="btn-primary"
            onClick={() => {
              setCreateForm({
                contactId: '',
                title: '',
                description: '',
                dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
                priority: 'MEDIUM',
                type: 'MANUAL_FOLLOWUP',
                assignedAgentId: '',
                responseId: undefined,
              });
              setIsCreateFollowUpOpen(true);
            }}
            data-testid="btn-create-followup"
          >
            <Plus size={16} />
            New Follow-up Task
          </button>
        </div>
      </div>

      {/* KPI Stats Cards */}
      {activeTab === 'followups' ? (
        <div className="responses-stats-grid">
          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444' }}>
              <AlertCircle size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Overdue Tasks</span>
              <span className="stat-value" style={{ color: followUpStats?.overdue ? '#ef4444' : 'inherit' }}>
                {followUpStats?.overdue || 0}
              </span>
              <span className="stat-meta">Requires urgent action</span>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b' }}>
              <Clock size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Due Today</span>
              <span className="stat-value" style={{ color: followUpStats?.dueToday ? '#f59e0b' : 'inherit' }}>
                {followUpStats?.dueToday || 0}
              </span>
              <span className="stat-meta">Scheduled for today</span>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa' }}>
              <CalendarCheck size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Active / Pending</span>
              <span className="stat-value">{(followUpStats?.pending || 0) + (followUpStats?.inProgress || 0)}</span>
              <span className="stat-meta">{followUpStats?.urgentOrHighCount || 0} high priority</span>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
              <CheckCircle2 size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Completed</span>
              <span className="stat-value">{followUpStats?.completed || 0}</span>
              <span className="stat-meta">{followUpStats?.snoozed || 0} currently snoozed</span>
            </div>
          </div>
        </div>
      ) : (
        <div className="responses-stats-grid">
          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
              <MessageSquareReply size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Total Responses</span>
              <span className="stat-value">{responseStats?.total || 0}</span>
              <span className="stat-meta">Customer inbound replies</span>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24' }}>
              <Send size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Campaign Attributed</span>
              <span className="stat-value">{responseStats?.campaignAttributedCount || 0}</span>
              <span className="stat-meta">Linked within 7-day window</span>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399' }}>
              <TrendingUp size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Interested Leads</span>
              <span className="stat-value" style={{ color: '#34d399' }}>
                {responseStats?.byIntent?.INTERESTED || 0}
              </span>
              <span className="stat-meta">High purchase intent</span>
            </div>
          </div>

          <div className="stat-card">
            <div className="stat-icon-wrapper" style={{ background: 'rgba(168, 85, 247, 0.15)', color: '#c084fc' }}>
              <HelpCircle size={22} />
            </div>
            <div className="stat-info">
              <span className="stat-label">Questions & Support</span>
              <span className="stat-value">
                {(responseStats?.byIntent?.QUESTION || 0) + (responseStats?.byIntent?.SUPPORT || 0)}
              </span>
              <span className="stat-meta">Inquiries needing assistance</span>
            </div>
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      {activeTab === 'followups' ? (
        <div className="responses-filter-bar">
          <div className="filter-group-left">
            <div className="search-input-wrapper">
              <Search size={16} className="search-icon" />
              <input
                type="text"
                className="search-input"
                placeholder="Search tasks by title or note..."
                value={followUpSearch}
                onChange={(e) => {
                  setFollowUpSearch(e.target.value);
                  setFollowUpPage(1);
                }}
              />
            </div>

            <div className="preset-filters">
              <button
                className={`preset-pill ${followUpFilter === 'today' ? 'active' : ''}`}
                onClick={() => { setFollowUpFilter('today'); setFollowUpPage(1); }}
              >
                Today
              </button>
              <button
                className={`preset-pill ${followUpFilter === 'overdue' ? 'active' : ''}`}
                onClick={() => { setFollowUpFilter('overdue'); setFollowUpPage(1); }}
              >
                Overdue
              </button>
              <button
                className={`preset-pill ${followUpFilter === 'upcoming' ? 'active' : ''}`}
                onClick={() => { setFollowUpFilter('upcoming'); setFollowUpPage(1); }}
              >
                Upcoming
              </button>
              <button
                className={`preset-pill ${followUpFilter === 'all' ? 'active' : ''}`}
                onClick={() => { setFollowUpFilter('all'); setFollowUpPage(1); }}
              >
                All
              </button>
              <button
                className={`preset-pill ${followUpFilter === 'snoozed' ? 'active' : ''}`}
                onClick={() => { setFollowUpFilter('snoozed'); setFollowUpPage(1); }}
              >
                Snoozed
              </button>
              <button
                className={`preset-pill ${followUpFilter === 'completed' ? 'active' : ''}`}
                onClick={() => { setFollowUpFilter('completed'); setFollowUpPage(1); }}
              >
                Completed
              </button>
            </div>

            <select
              className="filter-select"
              value={followUpPriority}
              onChange={(e) => { setFollowUpPriority(e.target.value); setFollowUpPage(1); }}
            >
              <option value="ALL">All Priorities</option>
              <option value="URGENT">Urgent</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </div>
        </div>
      ) : (
        <div className="responses-filter-bar">
          <div className="filter-group-left">
            <div className="search-input-wrapper">
              <Search size={16} className="search-icon" />
              <input
                type="text"
                className="search-input"
                placeholder="Search response text, contact or campaign..."
                value={responseSearch}
                onChange={(e) => {
                  setResponseSearch(e.target.value);
                  setResponsePage(1);
                }}
              />
            </div>

            <select
              className="filter-select"
              value={responseStatus}
              onChange={(e) => { setResponseStatus(e.target.value); setResponsePage(1); }}
            >
              <option value="ALL">All Statuses</option>
              <option value="NEW">New</option>
              <option value="ASSIGNED">Assigned</option>
              <option value="FOLLOW_UP_SCHEDULED">Follow-up Scheduled</option>
              <option value="HANDLED">Handled</option>
              <option value="ARCHIVED">Archived</option>
            </select>

            <select
              className="filter-select"
              value={responseIntent}
              onChange={(e) => { setResponseIntent(e.target.value); setResponsePage(1); }}
            >
              <option value="ALL">All Intents</option>
              <option value="INTERESTED">Interested</option>
              <option value="QUESTION">Question</option>
              <option value="SUPPORT">Support</option>
              <option value="NOT_INTERESTED">Not Interested</option>
              <option value="OPT_OUT">Opt Out</option>
              <option value="GENERAL">General</option>
            </select>

            <select
              className="filter-select"
              value={responseSentiment}
              onChange={(e) => { setResponseSentiment(e.target.value); setResponsePage(1); }}
            >
              <option value="ALL">All Sentiments</option>
              <option value="POSITIVE">Positive</option>
              <option value="NEUTRAL">Neutral</option>
              <option value="NEGATIVE">Negative</option>
              <option value="QUESTION">Question</option>
            </select>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      {isLoading ? (
        <div className="empty-state">
          <Loader2 size={32} className="animate-spin" style={{ color: '#10b981' }} />
          <p style={{ color: 'var(--text-secondary)' }}>Loading records...</p>
        </div>
      ) : error ? (
        <div className="empty-state">
          <AlertTriangle size={36} style={{ color: '#ef4444' }} />
          <h3 className="empty-title">Error loading data</h3>
          <p className="empty-desc">{error}</p>
          <button className="btn-secondary" onClick={() => (activeTab === 'followups' ? fetchFollowUps() : fetchResponses())}>
            Retry
          </button>
        </div>
      ) : activeTab === 'followups' ? (
        followUps.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon-wrapper">
              <CalendarCheck size={28} />
            </div>
            <h3 className="empty-title">No follow-up tasks found</h3>
            <p className="empty-desc">
              {followUpFilter === 'today'
                ? "You have no follow-up tasks due today. Great job staying on top of outreach!"
                : "No tasks matched the selected filter or search criteria."}
            </p>
            <button
              className="btn-primary"
              onClick={() => {
                setCreateForm({
                  contactId: '',
                  title: '',
                  description: '',
                  dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
                  priority: 'MEDIUM',
                  type: 'MANUAL_FOLLOWUP',
                  assignedAgentId: '',
                  responseId: undefined,
                });
                setIsCreateFollowUpOpen(true);
              }}
            >
              <Plus size={16} />
              Schedule a Task
            </button>
          </div>
        ) : (
          <div className="tasks-grid">
            {followUps.map((task) => {
              const overdue = isOverdue(task.dueAt, task.status);
              const dueToday = isDueToday(task.dueAt, task.status);
              const contactObj = typeof task.contactId === 'object' ? task.contactId : null;
              const contactName = contactObj?.name || 'Customer';
              const contactPhone = contactObj?.phone || '';

              return (
                <div
                  key={task._id}
                  className={`task-card ${
                    task.status === 'COMPLETED'
                      ? 'completed'
                      : task.status === 'SNOOZED'
                      ? 'snoozed'
                      : overdue
                      ? 'overdue'
                      : dueToday
                      ? 'today'
                      : ''
                  }`}
                  data-testid={`task-card-${task._id}`}
                >
                  <div className="task-card-left">
                    <button
                      className={`task-check-btn ${task.status === 'COMPLETED' ? 'checked' : ''}`}
                      onClick={() => task.status !== 'COMPLETED' && handleCompleteTask(task)}
                      title={task.status === 'COMPLETED' ? 'Task completed' : 'Mark task as completed'}
                      disabled={task.status === 'COMPLETED'}
                    >
                      <Check size={14} />
                    </button>

                    <div className="task-content">
                      <div className="task-title-row">
                        <span className={`task-title ${task.status === 'COMPLETED' ? 'done' : ''}`}>
                          {task.title}
                        </span>
                        {getPriorityBadge(task.priority)}
                        {task.status === 'SNOOZED' && (
                          <span className="badge" style={{ background: 'rgba(139, 92, 246, 0.15)', color: '#a78bfa' }}>
                            Snoozed ({task.snoozeCount})
                          </span>
                        )}
                        {task.status === 'COMPLETED' && (
                          <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399' }}>
                            Completed
                          </span>
                        )}
                      </div>

                      {task.description && <div className="task-desc">{task.description}</div>}

                      <div className="task-meta-row">
                        <span className={`task-meta-item ${overdue ? 'overdue' : dueToday ? 'today' : ''}`}>
                          <Clock size={13} />
                          {overdue ? 'Overdue: ' : dueToday ? 'Due Today: ' : 'Due: '}
                          {new Date(task.dueAt).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>

                        <span className="task-meta-item">
                          <User size={13} />
                          {contactName} {contactPhone && `(${contactPhone})`}
                        </span>

                        {task.type && (
                          <span className="task-meta-item">
                            <Tag size={13} />
                            {task.type.replace('_', ' ')}
                          </span>
                        )}

                        {task.campaignId && typeof task.campaignId === 'object' && (
                          <span className="campaign-attribution-tag">
                            <Send size={11} />
                            Campaign: {task.campaignId.name}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="task-card-actions">
                    {task.status !== 'COMPLETED' && (
                      <>
                        <button
                          className="btn-secondary"
                          onClick={() => handleSnoozeTask(task)}
                          title="Snooze task"
                          data-testid={`btn-snooze-${task._id}`}
                        >
                          <Moon size={14} />
                          Snooze
                        </button>
                        <button
                          className="btn-primary"
                          onClick={() => handleCompleteTask(task)}
                          title="Complete task"
                          data-testid={`btn-complete-${task._id}`}
                        >
                          <Check size={14} />
                          Complete
                        </button>
                      </>
                    )}
                    <button
                      className="btn-secondary"
                      style={{ padding: '0.45rem' }}
                      onClick={() => handleDeleteTask(task._id)}
                      title="Delete task"
                      data-testid={`btn-delete-${task._id}`}
                    >
                      <Trash2 size={14} style={{ color: '#ef4444' }} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        /* Responses List */
        responses.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon-wrapper">
              <MessageSquareReply size={28} />
            </div>
            <h3 className="empty-title">No customer replies found</h3>
            <p className="empty-desc">
              When leads reply to WhatsApp campaigns or send incoming messages, they will automatically appear here with intent classification and campaign attribution.
            </p>
          </div>
        ) : (
          <div className="responses-grid">
            {responses.map((resp) => {
              const contactName = resp.contactName || 'Lead';
              const contactPhone = resp.contactPhone || '';

              return (
                <div key={resp._id} className="response-card" data-testid={`response-card-${resp._id}`}>
                  <div className="response-header">
                    <div className="response-contact-info">
                      <div className="contact-avatar">
                        {contactName.charAt(0).toUpperCase()}
                      </div>
                      <div className="contact-details">
                        <span className="contact-name">{contactName}</span>
                        <span className="contact-phone">{contactPhone}</span>
                      </div>
                    </div>

                    <div className="response-tags">
                      {getIntentBadge(resp.intent)}
                      {getSentimentIcon(resp.sentiment)}
                      {resp.campaignName ? (
                        <span className="campaign-attribution-tag">
                          <Send size={12} />
                          {resp.campaignName}
                        </span>
                      ) : (
                        <span className="tab-badge">Direct Inbound</span>
                      )}
                      <span
                        className="badge"
                        style={{
                          background:
                            resp.status === 'NEW'
                              ? 'rgba(59, 130, 246, 0.15)'
                              : resp.status === 'FOLLOW_UP_SCHEDULED'
                              ? 'rgba(245, 158, 11, 0.15)'
                              : resp.status === 'HANDLED'
                              ? 'rgba(16, 185, 129, 0.15)'
                              : 'rgba(107, 114, 128, 0.15)',
                          color:
                            resp.status === 'NEW'
                              ? '#60a5fa'
                              : resp.status === 'FOLLOW_UP_SCHEDULED'
                              ? '#f59e0b'
                              : resp.status === 'HANDLED'
                              ? '#34d399'
                              : '#9ca3af',
                        }}
                      >
                        {resp.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </div>

                  <div className="response-bubble">
                    &ldquo;{resp.responseText}&rdquo;
                  </div>

                  <div className="response-footer">
                    <span>
                      Received {new Date(resp.receivedAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>

                    <div className="response-footer-actions">
                      {resp.status !== 'FOLLOW_UP_SCHEDULED' && resp.status !== 'HANDLED' && (
                        <button
                          className="btn-primary"
                          onClick={() => handleScheduleFromResponse(resp)}
                          data-testid={`btn-schedule-${resp._id}`}
                        >
                          <Calendar size={14} />
                          Schedule Follow-up
                        </button>
                      )}

                      {resp.status !== 'HANDLED' && (
                        <button
                          className="btn-secondary"
                          onClick={() => handleUpdateResponseStatus(resp._id, 'HANDLED')}
                        >
                          <Check size={14} />
                          Mark Handled
                        </button>
                      )}

                      {resp.status === 'HANDLED' && (
                        <button
                          className="btn-secondary"
                          onClick={() => handleUpdateResponseStatus(resp._id, 'ARCHIVED')}
                        >
                          Archive
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* Pagination Bar */}
      {activeTab === 'followups' && followUpTotalPages > 1 && (
        <div className="pagination-bar">
          <span className="pagination-info">
            Showing page {followUpPage} of {followUpTotalPages} ({followUpTotal} tasks)
          </span>
          <div className="pagination-controls">
            <button
              className="btn-secondary"
              disabled={followUpPage <= 1}
              onClick={() => setFollowUpPage((p) => p - 1)}
            >
              Previous
            </button>
            <button
              className="btn-secondary"
              disabled={followUpPage >= followUpTotalPages}
              onClick={() => setFollowUpPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {activeTab === 'responses' && responseTotalPages > 1 && (
        <div className="pagination-bar">
          <span className="pagination-info">
            Showing page {responsePage} of {responseTotalPages} ({responseTotal} responses)
          </span>
          <div className="pagination-controls">
            <button
              className="btn-secondary"
              disabled={responsePage <= 1}
              onClick={() => setResponsePage((p) => p - 1)}
            >
              Previous
            </button>
            <button
              className="btn-secondary"
              disabled={responsePage >= responseTotalPages}
              onClick={() => setResponsePage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Modal: Create Follow-up Task */}
      {isCreateFollowUpOpen && (
        <div className="modal-overlay" onClick={() => setIsCreateFollowUpOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                <CalendarCheck size={18} style={{ color: '#10b981' }} />
                Schedule Follow-up Task
              </h3>
              <button className="modal-close-btn" onClick={() => setIsCreateFollowUpOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit}>
              <div className="modal-body">
                <div className="form-group">
                  <label className="form-label" htmlFor="create-contact-select">Contact / Lead *</label>
                  <select
                    id="create-contact-select"
                    className="form-select"
                    value={createForm.contactId}
                    onChange={(e) => setCreateForm({ ...createForm, contactId: e.target.value })}
                    required
                  >
                    <option value="">Select a contact...</option>
                    {contacts.map((c) => (
                      <option key={c._id} value={c._id}>
                        {c.name ? `${c.name} (${c.phone})` : c.phone}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="create-task-title">Task Title *</label>
                  <input
                    id="create-task-title"
                    type="text"
                    className="form-input"
                    placeholder="e.g., Call back about pricing demo"
                    value={createForm.title}
                    onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
                    required
                  />
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label" htmlFor="create-task-due">Due Date & Time *</label>
                    <input
                      id="create-task-due"
                      type="datetime-local"
                      className="form-input"
                      value={createForm.dueAt}
                      onChange={(e) => setCreateForm({ ...createForm, dueAt: e.target.value })}
                      required
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label">Priority</label>
                    <select
                      className="form-select"
                      value={createForm.priority}
                      onChange={(e) => setCreateForm({ ...createForm, priority: e.target.value as FollowUpPriority })}
                    >
                      <option value="LOW">Low</option>
                      <option value="MEDIUM">Medium</option>
                      <option value="HIGH">High</option>
                      <option value="URGENT">Urgent</option>
                    </select>
                  </div>
                </div>

                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">Follow-up Type</label>
                    <select
                      className="form-select"
                      value={createForm.type}
                      onChange={(e) => setCreateForm({ ...createForm, type: e.target.value as FollowUpType })}
                    >
                      <option value="MANUAL_FOLLOWUP">General Outreach</option>
                      <option value="CALL">Phone Call</option>
                      <option value="WHATSAPP_MESSAGE">WhatsApp Message</option>
                      <option value="CAMPAIGN_RESPONSE">Campaign Response</option>
                      <option value="ORDER_ISSUE">Order / Commerce</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Assigned Agent</label>
                    <select
                      className="form-select"
                      value={createForm.assignedAgentId}
                      onChange={(e) => setCreateForm({ ...createForm, assignedAgentId: e.target.value })}
                    >
                      <option value="">Unassigned</option>
                      {agents.map((a) => (
                        <option key={a._id} value={a._id}>
                          {a.displayName || a.name || a.email}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Description / Instructions</label>
                  <textarea
                    className="form-textarea"
                    rows={3}
                    placeholder="Specific notes or talking points for this follow-up..."
                    value={createForm.description}
                    onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIsCreateFollowUpOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn-primary">
                  Create Follow-up Task
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Complete Task with Notes */}
      {isCompleteOpen && selectedFollowUp && (
        <div className="modal-overlay" onClick={() => setIsCompleteOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                <CheckCircle2 size={18} style={{ color: '#10b981' }} />
                Complete Follow-up Task
              </h3>
              <button className="modal-close-btn" onClick={() => setIsCompleteOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <p style={{ fontSize: '0.9rem', color: 'var(--text-main)' }}>
                Marking <strong>"{selectedFollowUp.title}"</strong> as completed.
              </p>

              <div className="form-group">
                <label className="form-label">Resolution / Outcome Notes (Optional)</label>
                <textarea
                  className="form-textarea"
                  rows={3}
                  placeholder="e.g., Spoke with customer, agreed to demo next Tuesday..."
                  value={completionNotes}
                  onChange={(e) => setCompletionNotes(e.target.value)}
                />
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setIsCompleteOpen(false)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={confirmCompleteTask} data-testid="btn-confirm-complete">
                Confirm Completed
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Snooze Task */}
      {isSnoozeOpen && selectedFollowUp && (
        <div className="modal-overlay" onClick={() => setIsSnoozeOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">
                <Moon size={18} style={{ color: '#8b5cf6' }} />
                Snooze Follow-up Task
              </h3>
              <button className="modal-close-btn" onClick={() => setIsSnoozeOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <p style={{ fontSize: '0.9rem', color: 'var(--text-main)' }}>
                Snooze <strong>"{selectedFollowUp.title}"</strong> to a later time:
              </p>

              <div className="form-group">
                <label className="form-label">Remind Me At *</label>
                <input
                  type="datetime-local"
                  className="form-input"
                  value={snoozeUntil}
                  onChange={(e) => setSnoozeUntil(e.target.value)}
                  required
                />
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="preset-pill"
                  onClick={() => {
                    const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
                    setSnoozeUntil(d.toISOString().slice(0, 16));
                  }}
                >
                  +3 Hours
                </button>
                <button
                  type="button"
                  className="preset-pill"
                  onClick={() => {
                    const d = new Date();
                    d.setDate(d.getDate() + 1);
                    d.setHours(9, 0, 0, 0);
                    setSnoozeUntil(d.toISOString().slice(0, 16));
                  }}
                >
                  Tomorrow 9 AM
                </button>
                <button
                  type="button"
                  className="preset-pill"
                  onClick={() => {
                    const d = new Date();
                    d.setDate(d.getDate() + 2);
                    d.setHours(9, 0, 0, 0);
                    setSnoozeUntil(d.toISOString().slice(0, 16));
                  }}
                >
                  In 2 Days
                </button>
                <button
                  type="button"
                  className="preset-pill"
                  onClick={() => {
                    const d = new Date();
                    d.setDate(d.getDate() + 7);
                    d.setHours(9, 0, 0, 0);
                    setSnoozeUntil(d.toISOString().slice(0, 16));
                  }}
                >
                  Next Week
                </button>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setIsSnoozeOpen(false)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={confirmSnoozeTask} data-testid="btn-confirm-snooze">
                Snooze Task
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
export default ResponsesView;
