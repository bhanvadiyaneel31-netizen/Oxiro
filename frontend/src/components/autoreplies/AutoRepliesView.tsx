import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import type {
  AutoReplyRule,
  AutoReplyTriggerType,
  AutoReplyMatchType,
  BusinessHoursPolicy,
  WorkingHourSchedule,
  SimulationReport,
  ResponseIntent,
  Agent,
} from '../../types';
import {
  Zap,
  Plus,
  Search,
  Clock,
  Play,
  Trash2,
  Edit3,
  X,
  AlertCircle,
  CheckCircle2,
  Tag,
  User,
  MessageSquare,
  PauseCircle,
  CalendarCheck,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Sparkles,
} from 'lucide-react';
import { InteractiveExperiencesView } from '../interactive/InteractiveExperiencesView';
import './AutoRepliesView.css';

const DEFAULT_SCHEDULE: WorkingHourSchedule[] = [
  { dayOfWeek: 0, isOpen: false, openTime: '09:00', closeTime: '18:00' }, // Sun
  { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Mon
  { dayOfWeek: 2, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Tue
  { dayOfWeek: 3, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Wed
  { dayOfWeek: 4, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Thu
  { dayOfWeek: 5, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Fri
  { dayOfWeek: 6, isOpen: false, openTime: '09:00', closeTime: '18:00' }, // Sat
];

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const AutoRepliesView: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'rules' | 'interactive'>('rules');
  const [rules, setRules] = useState<AutoReplyRule[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Filters & Pagination
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [triggerFilter, setTriggerFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalRules, setTotalRules] = useState<number>(0);

  // Available agents for assignment
  const [agents, setAgents] = useState<Agent[]>([]);

  // Modal States
  const [isEditorOpen, setIsEditorOpen] = useState<boolean>(false);
  const [editingRule, setEditingRule] = useState<AutoReplyRule | null>(null);
  const [editorTab, setEditorTab] = useState<'trigger' | 'schedule' | 'actions'>('trigger');
  const [saving, setSaving] = useState<boolean>(false);

  // Simulator Modal State
  const [isSimulatorOpen, setIsSimulatorOpen] = useState<boolean>(false);
  const [simText, setSimText] = useState<string>('Hello! Can you give me pricing details?');
  const [simRunning, setSimRunning] = useState<boolean>(false);
  const [simReport, setSimReport] = useState<SimulationReport | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  // Editor Form Fields
  const [formName, setFormName] = useState<string>('');
  const [formDescription, setFormDescription] = useState<string>('');
  const [formPriority, setFormPriority] = useState<number>(10);
  const [formTriggerType, setFormTriggerType] = useState<AutoReplyTriggerType>('KEYWORD');
  const [formMatchType, setFormMatchType] = useState<AutoReplyMatchType>('CONTAINS');
  const [formKeywords, setFormKeywords] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState<string>('');
  const [formIntents, setFormIntents] = useState<ResponseIntent[]>([]);
  const [formPolicy, setFormPolicy] = useState<BusinessHoursPolicy>('ALWAYS');
  const [formTimezone, setFormTimezone] = useState<string>('UTC');
  const [formSchedule, setFormSchedule] = useState<WorkingHourSchedule[]>(DEFAULT_SCHEDULE);
  const [formCooldown, setFormCooldown] = useState<number>(5);
  const [formStopProcessing, setFormStopProcessing] = useState<boolean>(true);

  // Form Actions
  const [actionReplyEnabled, setActionReplyEnabled] = useState<boolean>(true);
  const [actionReplyMessage, setActionReplyMessage] = useState<string>('');
  const [actionAssignEnabled, setActionAssignEnabled] = useState<boolean>(false);
  const [actionAssignAgentId, setActionAssignAgentId] = useState<string>('');
  const [actionPauseBotEnabled, setActionPauseBotEnabled] = useState<boolean>(false);
  const [actionPauseBotMinutes, setActionPauseBotMinutes] = useState<number>(30);
  const [actionFollowUpEnabled, setActionFollowUpEnabled] = useState<boolean>(false);
  const [actionFollowUpTitle, setActionFollowUpTitle] = useState<string>('');
  const [actionFollowUpDueHours, setActionFollowUpDueHours] = useState<number>(24);
  const [actionFollowUpPriority, setActionFollowUpPriority] = useState<any>('MEDIUM');
  const [actionTagsEnabled, setActionTagsEnabled] = useState<boolean>(false);
  const [actionTagsList, setActionTagsList] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState<string>('');

  const fetchRules = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.autoReplies.list({
        page: currentPage,
        limit: 15,
        search: searchTerm || undefined,
        triggerType: triggerFilter !== 'ALL' ? (triggerFilter as AutoReplyTriggerType) : undefined,
        enabled: statusFilter === 'ENABLED' ? true : statusFilter === 'DISABLED' ? false : undefined,
      });

      if (res.success) {
        setRules(res.rules || []);
        setTotalRules(res.total || 0);
        setTotalPages(res.totalPages || 1);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch automation rules.');
    } finally {
      setLoading(false);
    }
  }, [currentPage, searchTerm, triggerFilter, statusFilter]);

  const fetchAgents = async () => {
    try {
      const res = await (api as any).inbox?.listAgents?.();
      if (res?.success && res.agents) {
        setAgents(res.agents);
      }
    } catch (_err) {
      // Non-fatal
    }
  };

  useEffect(() => {
    fetchRules();
    fetchAgents();
  }, [fetchRules]);

  // Realtime SSE updates
  useEffect(() => {
    const unsubscribe = inboxSSE.subscribe((event) => {
      if (event.type.startsWith('autoreply.')) {
        fetchRules();
      }
    });
    return unsubscribe;
  }, [fetchRules]);

  // Open Editor for New Rule
  const handleOpenCreate = () => {
    setEditingRule(null);
    setFormName('');
    setFormDescription('');
    setFormPriority(10);
    setFormTriggerType('KEYWORD');
    setFormMatchType('CONTAINS');
    setFormKeywords([]);
    setKeywordInput('');
    setFormIntents([]);
    setFormPolicy('ALWAYS');
    setFormTimezone('UTC');
    setFormSchedule(DEFAULT_SCHEDULE);
    setFormCooldown(5);
    setFormStopProcessing(true);

    setActionReplyEnabled(true);
    setActionReplyMessage('');
    setActionAssignEnabled(false);
    setActionAssignAgentId('');
    setActionPauseBotEnabled(false);
    setActionPauseBotMinutes(30);
    setActionFollowUpEnabled(false);
    setActionFollowUpTitle('');
    setActionFollowUpDueHours(24);
    setActionFollowUpPriority('MEDIUM');
    setActionTagsEnabled(false);
    setActionTagsList([]);

    setEditorTab('trigger');
    setIsEditorOpen(true);
  };

  // Open Editor for Existing Rule
  const handleOpenEdit = (rule: AutoReplyRule) => {
    setEditingRule(rule);
    setFormName(rule.name);
    setFormDescription(rule.description || '');
    setFormPriority(rule.priority);
    setFormTriggerType(rule.triggerType);
    setFormMatchType(rule.matchType);
    setFormKeywords(rule.keywords || []);
    setKeywordInput('');
    setFormIntents(rule.intents || []);
    setFormPolicy(rule.businessHoursPolicy || 'ALWAYS');
    setFormTimezone(rule.timezone || 'UTC');
    setFormSchedule(rule.workingHours?.length ? rule.workingHours : DEFAULT_SCHEDULE);
    setFormCooldown(rule.cooldownMinutes ?? 5);
    setFormStopProcessing(rule.stopProcessing ?? true);

    setActionReplyEnabled(rule.actions?.sendReply?.enabled ?? false);
    setActionReplyMessage(rule.actions?.sendReply?.message || '');
    setActionAssignEnabled(rule.actions?.assignAgent?.enabled ?? false);
    setActionAssignAgentId(rule.actions?.assignAgent?.agentId || '');
    setActionPauseBotEnabled(rule.actions?.pauseBot?.enabled ?? false);
    setActionPauseBotMinutes(rule.actions?.pauseBot?.handoffMinutes || 30);
    setActionFollowUpEnabled(rule.actions?.createFollowUp?.enabled ?? false);
    setActionFollowUpTitle(rule.actions?.createFollowUp?.title || '');
    setActionFollowUpDueHours(rule.actions?.createFollowUp?.dueInHours || 24);
    setActionFollowUpPriority(rule.actions?.createFollowUp?.priority || 'MEDIUM');
    setActionTagsEnabled(rule.actions?.addTags?.enabled ?? false);
    setActionTagsList(rule.actions?.addTags?.tags || []);

    setEditorTab('trigger');
    setIsEditorOpen(true);
  };

  // Save Rule
  const handleSaveRule = async () => {
    if (!formName.trim()) {
      alert('Rule name is required.');
      return;
    }

    if (formTriggerType === 'KEYWORD' && formKeywords.length === 0) {
      alert('Please add at least one keyword for KEYWORD trigger.');
      return;
    }

    setSaving(true);
    try {
      const payload: Partial<AutoReplyRule> = {
        name: formName.trim(),
        description: formDescription.trim(),
        priority: Number(formPriority),
        triggerType: formTriggerType,
        matchType: formMatchType,
        keywords: formKeywords,
        intents: formIntents,
        businessHoursPolicy: formPolicy,
        timezone: formTimezone,
        workingHours: formSchedule,
        cooldownMinutes: Number(formCooldown),
        stopProcessing: formStopProcessing,
        actions: {
          sendReply: {
            enabled: actionReplyEnabled,
            message: actionReplyMessage.trim(),
          },
          assignAgent: {
            enabled: actionAssignEnabled,
            agentId: actionAssignAgentId || null,
          },
          pauseBot: {
            enabled: actionPauseBotEnabled,
            handoffMinutes: Number(actionPauseBotMinutes),
          },
          createFollowUp: {
            enabled: actionFollowUpEnabled,
            title: actionFollowUpTitle.trim(),
            dueInHours: Number(actionFollowUpDueHours),
            priority: actionFollowUpPriority,
            type: 'WHATSAPP_MESSAGE',
          },
          addTags: {
            enabled: actionTagsEnabled,
            tags: actionTagsList,
          },
        },
      };

      if (editingRule) {
        await api.autoReplies.update(editingRule._id, payload);
      } else {
        await api.autoReplies.create(payload);
      }

      setIsEditorOpen(false);
      fetchRules();
    } catch (err: any) {
      alert(`Failed to save rule: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  // Toggle Rule Status
  const handleToggle = async (rule: AutoReplyRule) => {
    const nextState = !rule.enabled;
    // Optimistic update
    setRules((prev) => prev.map((r) => (r._id === rule._id ? { ...r, enabled: nextState } : r)));

    try {
      await api.autoReplies.toggle(rule._id, nextState);
    } catch (err: any) {
      // Revert on failure
      setRules((prev) => prev.map((r) => (r._id === rule._id ? { ...r, enabled: !nextState } : r)));
      alert(`Could not toggle rule: ${err.message}`);
    }
  };

  // Delete Rule
  const handleDelete = async (rule: AutoReplyRule) => {
    if (!window.confirm(`Are you sure you want to delete the automation rule "${rule.name}"?`)) {
      return;
    }

    try {
      await api.autoReplies.delete(rule._id);
      fetchRules();
    } catch (err: any) {
      alert(`Failed to delete rule: ${err.message}`);
    }
  };

  // Add Keyword tag
  const handleAddKeyword = () => {
    const val = keywordInput.trim().toLowerCase();
    if (val && !formKeywords.includes(val)) {
      setFormKeywords([...formKeywords, val]);
      setKeywordInput('');
    }
  };

  // Remove Keyword tag
  const handleRemoveKeyword = (kw: string) => {
    setFormKeywords(formKeywords.filter((k) => k !== kw));
  };

  // Add Tag
  const handleAddTag = () => {
    const val = tagInput.trim();
    if (val && !actionTagsList.includes(val)) {
      setActionTagsList([...actionTagsList, val]);
      setTagInput('');
    }
  };

  // Remove Tag
  const handleRemoveTag = (t: string) => {
    setActionTagsList(actionTagsList.filter((x) => x !== t));
  };

  // Run Dry-Run Simulator
  const handleRunSimulator = async () => {
    if (!simText.trim()) return;
    setSimRunning(true);
    setSimError(null);
    try {
      const res = await api.autoReplies.simulate({
        messageText: simText.trim(),
      });
      if (res.success && res.report) {
        setSimReport(res.report);
      }
    } catch (err: any) {
      setSimError(err.message || 'Simulation execution failed');
    } finally {
      setSimRunning(false);
    }
  };

  return (
    <div className="autoreplies-container" data-testid="autoreplies-view">
      {/* Sub-tab Navigation */}
      <div
        className="autoreplies-subtabs"
        style={{
          display: 'flex',
          gap: '0.5rem',
          borderBottom: '1px solid var(--border-color, #334155)',
          paddingBottom: '0.75rem',
          marginBottom: '1rem',
        }}
      >
        <button
          type="button"
          onClick={() => setActiveTab('rules')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.5rem 1rem',
            borderRadius: '0.5rem',
            border: 'none',
            background: activeTab === 'rules' ? 'var(--bg-tertiary, #334155)' : 'transparent',
            color: activeTab === 'rules' ? 'var(--text-main, #f8fafc)' : 'var(--text-secondary, #94a3b8)',
            fontWeight: 600,
            fontSize: '0.875rem',
            cursor: 'pointer',
          }}
          data-testid="tab-autoreply-rules"
        >
          <Zap size={16} /> Auto-Reply Rules
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('interactive')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.5rem 1rem',
            borderRadius: '0.5rem',
            border: 'none',
            background: activeTab === 'interactive' ? 'rgba(16, 185, 129, 0.2)' : 'transparent',
            color: activeTab === 'interactive' ? '#10b981' : 'var(--text-secondary, #94a3b8)',
            fontWeight: 600,
            fontSize: '0.875rem',
            cursor: 'pointer',
          }}
          data-testid="tab-interactive-journeys"
        >
          <Sparkles size={16} /> Interactive WhatsApp Journeys (Jasper's Market)
        </button>
      </div>

      {activeTab === 'interactive' ? (
        <InteractiveExperiencesView />
      ) : (
        <>
          {/* Header */}
          <div className="autoreplies-header">
            <div className="autoreplies-header-titles">
              <h1>Auto Replies & Keyword Triggers</h1>
              <p>
                Configure deterministic automated replies, keyword-based conversational routing, and business-hours policies.
              </p>
            </div>
        <div className="autoreplies-header-actions">
          <button
            className="btn-secondary"
            onClick={() => {
              setSimReport(null);
              setIsSimulatorOpen(true);
            }}
            data-testid="open-simulator-btn"
          >
            <Play size={16} /> Test Simulator
          </button>
          <button className="btn-primary" onClick={handleOpenCreate} data-testid="create-rule-btn">
            <Plus size={16} /> New Rule
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="autoreplies-controls-bar">
        <div className="autoreplies-search-box">
          <Search size={16} className="autoreplies-search-icon" />
          <input
            type="text"
            className="autoreplies-search-input"
            placeholder="Search rules by name, description, or keyword..."
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setCurrentPage(1);
            }}
            data-testid="search-rules-input"
          />
        </div>

        <div className="autoreplies-filter-group">
          <select
            className="filter-select"
            value={triggerFilter}
            onChange={(e) => {
              setTriggerFilter(e.target.value);
              setCurrentPage(1);
            }}
            data-testid="trigger-filter-select"
          >
            <option value="ALL">All Trigger Types</option>
            <option value="KEYWORD">Keyword Trigger</option>
            <option value="INTENT">Intent Trigger</option>
            <option value="DEFAULT_FALLBACK">Default Fallback</option>
          </select>

          <select
            className="filter-select"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
            data-testid="status-filter-select"
          >
            <option value="ALL">All Status</option>
            <option value="ENABLED">Enabled</option>
            <option value="DISABLED">Disabled</option>
          </select>
        </div>
      </div>

      {/* Rules Table */}
      {error && (
        <div style={{ padding: '1rem', background: '#ef444420', border: '1px solid #ef4444', borderRadius: '0.5rem', marginBottom: '1rem', color: '#f87171' }}>
          {error}
        </div>
      )}

      <div className="autoreplies-table-card">
        {loading ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: '#94a3b8' }}>
            <Loader2 className="animate-spin" size={32} style={{ margin: '0 auto 1rem auto' }} />
            <p>Loading automation rules...</p>
          </div>
        ) : rules.length === 0 ? (
          <div className="empty-state" data-testid="empty-rules-state">
            <Zap size={48} className="empty-state-icon" />
            <h3>No automation rules configured</h3>
            <p>Create your first automated response rule to engage customers instantly 24/7.</p>
            <button className="btn-primary" style={{ marginTop: '1rem' }} onClick={handleOpenCreate}>
              <Plus size={16} /> Create Automation Rule
            </button>
          </div>
        ) : (
          <table className="autoreplies-table" data-testid="rules-table">
            <thead>
              <tr>
                <th style={{ width: '80px' }}>Priority</th>
                <th>Rule Name</th>
                <th>Trigger & Matching</th>
                <th>Schedule & Hours</th>
                <th>Actions</th>
                <th style={{ width: '100px' }}>Triggers</th>
                <th style={{ width: '80px' }}>Active</th>
                <th style={{ width: '120px' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => {
                const isHigh = rule.priority >= 50;
                const isVip = rule.priority >= 100;
                return (
                  <tr key={rule._id} data-testid={`rule-row-${rule._id}`}>
                    <td>
                      <span className={`priority-badge ${isVip ? 'vip' : isHigh ? 'high' : ''}`}>
                        P{rule.priority}
                      </span>
                    </td>
                    <td className="rule-name-cell">
                      <strong>{rule.name}</strong>
                      {rule.description && <span className="rule-desc">{rule.description}</span>}
                    </td>
                    <td>
                      <div>
                        <span
                          className={`trigger-badge ${
                            rule.triggerType === 'KEYWORD'
                              ? 'keyword'
                              : rule.triggerType === 'INTENT'
                              ? 'intent'
                              : 'fallback'
                          }`}
                        >
                          {rule.triggerType === 'KEYWORD' && `Keyword (${rule.matchType})`}
                          {rule.triggerType === 'INTENT' && `Intent (${(rule.intents || []).join(', ')})`}
                          {rule.triggerType === 'DEFAULT_FALLBACK' && 'Default Fallback'}
                        </span>

                        {rule.triggerType === 'KEYWORD' && rule.keywords?.length > 0 && (
                          <div className="keyword-chips-summary">
                            {rule.keywords.slice(0, 4).map((kw, i) => (
                              <span key={i} className="keyword-chip-small">
                                {kw}
                              </span>
                            ))}
                            {rule.keywords.length > 4 && (
                              <span className="keyword-chip-small">+{rule.keywords.length - 4} more</span>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    <td>
                      <div className="hours-badge">
                        <Clock size={14} />
                        <span>
                          {rule.businessHoursPolicy === 'ALWAYS' && '24/7 Always'}
                          {rule.businessHoursPolicy === 'WITHIN_HOURS' && 'Office Hours'}
                          {rule.businessHoursPolicy === 'OUTSIDE_HOURS' && 'Outside Hours (OOO)'}
                        </span>
                        <span style={{ fontSize: '0.7rem', color: '#64748b' }}>({rule.timezone})</span>
                      </div>
                    </td>
                    <td>
                      <div className="action-pills-list">
                        {rule.actions?.sendReply?.enabled && (
                          <span className="action-pill" title={rule.actions.sendReply.message}>
                            <MessageSquare size={12} color="#38bdf8" /> Send Reply
                          </span>
                        )}
                        {rule.actions?.assignAgent?.enabled && (
                          <span className="action-pill">
                            <User size={12} color="#fbbf24" /> Assign Agent
                          </span>
                        )}
                        {rule.actions?.pauseBot?.enabled && (
                          <span className="action-pill">
                            <PauseCircle size={12} color="#f87171" /> Bot Handoff ({rule.actions.pauseBot.handoffMinutes}m)
                          </span>
                        )}
                        {rule.actions?.createFollowUp?.enabled && (
                          <span className="action-pill">
                            <CalendarCheck size={12} color="#a78bfa" /> Task Follow-up
                          </span>
                        )}
                        {rule.actions?.addTags?.enabled && rule.actions.addTags.tags?.length > 0 && (
                          <span className="action-pill">
                            <Tag size={12} color="#34d399" /> +{rule.actions.addTags.tags.length} Tags
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span style={{ fontWeight: 600, color: '#f1f5f9' }}>{rule.executionCount || 0}</span>
                    </td>
                    <td>
                      <label className="toggle-switch">
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={() => handleToggle(rule)}
                          data-testid={`rule-toggle-${rule._id}`}
                        />
                        <span className="toggle-slider"></span>
                      </label>
                    </td>
                    <td>
                      <div className="row-actions-btn-group">
                        <button
                          className="btn-icon"
                          title="Edit Rule"
                          onClick={() => handleOpenEdit(rule)}
                          data-testid={`rule-edit-btn-${rule._id}`}
                        >
                          <Edit3 size={15} />
                        </button>
                        <button
                          className="btn-icon delete"
                          title="Delete Rule"
                          onClick={() => handleDelete(rule)}
                          data-testid={`rule-delete-btn-${rule._id}`}
                        >
                          <Trash2 size={15} />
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

      {/* Pagination Bar */}
      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '1rem', color: '#94a3b8', fontSize: '0.875rem' }}>
          <div>
            Showing {rules.length} of {totalRules} rules
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <button
              className="btn-secondary"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              style={{ padding: '0.3rem 0.6rem' }}
            >
              <ChevronLeft size={16} /> Previous
            </button>
            <span>
              Page {currentPage} of {totalPages}
            </span>
            <button
              className="btn-secondary"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              style={{ padding: '0.3rem 0.6rem' }}
            >
              Next <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Rule Editor Modal */}
      {isEditorOpen && (
        <div className="modal-overlay" data-testid="rule-editor-modal">
          <div className="modal-dialog">
            <div className="modal-header">
              <h2>{editingRule ? 'Edit Automation Rule' : 'New Automation Rule'}</h2>
              <button className="btn-icon" onClick={() => setIsEditorOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <div className="modal-tabs">
                <button
                  className={`modal-tab-btn ${editorTab === 'trigger' ? 'active' : ''}`}
                  onClick={() => setEditorTab('trigger')}
                >
                  1. Trigger & Condition
                </button>
                <button
                  className={`modal-tab-btn ${editorTab === 'schedule' ? 'active' : ''}`}
                  onClick={() => setEditorTab('schedule')}
                >
                  2. Business Hours
                </button>
                <button
                  className={`modal-tab-btn ${editorTab === 'actions' ? 'active' : ''}`}
                  onClick={() => setEditorTab('actions')}
                >
                  3. Automated Actions
                </button>
              </div>

              {/* TAB 1: Trigger & Condition */}
              {editorTab === 'trigger' && (
                <>
                  <div className="form-group">
                    <label className="form-label">Rule Name *</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. Sales Inquiry Auto-Response"
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                      data-testid="rule-name-input"
                    />
                  </div>

                  <div className="form-group">
                    <label className="form-label">Description (Optional)</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="Brief note on what this automation handles"
                      value={formDescription}
                      onChange={(e) => setFormDescription(e.target.value)}
                    />
                  </div>

                  <div className="form-row">
                    <div className="form-group">
                      <label className="form-label">Priority (1 - 1000)</label>
                      <input
                        type="number"
                        className="form-input"
                        min="1"
                        max="1000"
                        value={formPriority}
                        onChange={(e) => setFormPriority(Number(e.target.value))}
                        data-testid="rule-priority-input"
                      />
                      <span style={{ fontSize: '0.7rem', color: '#64748b' }}>
                        Higher numbers execute first when multiple rules match.
                      </span>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Contact Cooldown (Minutes)</label>
                      <input
                        type="number"
                        className="form-input"
                        min="0"
                        max="1440"
                        value={formCooldown}
                        onChange={(e) => setFormCooldown(Number(e.target.value))}
                      />
                      <span style={{ fontSize: '0.7rem', color: '#64748b' }}>
                        Prevents repetitive reply loops to the same customer.
                      </span>
                    </div>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Trigger Type</label>
                    <select
                      className="form-select"
                      value={formTriggerType}
                      onChange={(e) => setFormTriggerType(e.target.value as AutoReplyTriggerType)}
                      data-testid="rule-trigger-type-select"
                    >
                      <option value="KEYWORD">Keyword Match (Text)</option>
                      <option value="INTENT">AI Classified Intent</option>
                      <option value="DEFAULT_FALLBACK">Default Fallback (When no other rule matches)</option>
                    </select>
                  </div>

                  {formTriggerType === 'KEYWORD' && (
                    <>
                      <div className="form-group">
                        <label className="form-label">Matching Mode</label>
                        <select
                          className="form-select"
                          value={formMatchType}
                          onChange={(e) => setFormMatchType(e.target.value as AutoReplyMatchType)}
                          data-testid="rule-match-type-select"
                        >
                          <option value="CONTAINS">Contains (Phrase or word in message)</option>
                          <option value="EXACT">Exact Match (Strict match)</option>
                          <option value="STARTS_WITH">Starts With (Prefix match)</option>
                          <option value="REGEX">Regular Expression (Advanced)</option>
                        </select>
                      </div>

                      <div className="form-group">
                        <label className="form-label">Keywords / Trigger Phrases *</label>
                        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                          <input
                            type="text"
                            className="form-input"
                            placeholder="Type keyword and press Add or Enter..."
                            value={keywordInput}
                            onChange={(e) => setKeywordInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddKeyword();
                              }
                            }}
                            data-testid="keyword-input"
                          />
                          <button type="button" className="btn-secondary" onClick={handleAddKeyword} data-testid="add-keyword-btn">
                            Add
                          </button>
                        </div>

                        <div className="keyword-tags-container" data-testid="keyword-chips-container">
                          {formKeywords.length === 0 ? (
                            <span style={{ fontSize: '0.75rem', color: '#64748b', padding: '0.3rem' }}>
                              No keywords added yet. Add at least one keyword.
                            </span>
                          ) : (
                            formKeywords.map((kw, i) => (
                              <span key={i} className="keyword-tag-pill">
                                {kw}
                                <button
                                  type="button"
                                  className="tag-remove-btn"
                                  onClick={() => handleRemoveKeyword(kw)}
                                >
                                  <X size={12} />
                                </button>
                              </span>
                            ))
                          )}
                        </div>
                      </div>
                    </>
                  )}

                  {formTriggerType === 'INTENT' && (
                    <div className="form-group">
                      <label className="form-label">Select Trigger Intents</label>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', padding: '0.5rem', background: '#0f172a', borderRadius: '0.5rem' }}>
                        {(['INTERESTED', 'SUPPORT', 'QUESTION', 'GENERAL', 'NOT_INTERESTED'] as ResponseIntent[]).map((intent) => {
                          const checked = formIntents.includes(intent);
                          return (
                            <label key={intent} className="checkbox-label">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setFormIntents([...formIntents, intent]);
                                  } else {
                                    setFormIntents(formIntents.filter((x) => x !== intent));
                                  }
                                }}
                              />
                              <span>{intent}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="form-group">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={formStopProcessing}
                        onChange={(e) => setFormStopProcessing(e.target.checked)}
                      />
                      <span>Stop processing subsequent rules after matching this rule (Precedence barrier)</span>
                    </label>
                  </div>
                </>
              )}

              {/* TAB 2: Schedule & Hours */}
              {editorTab === 'schedule' && (
                <>
                  <div className="form-group">
                    <label className="form-label">Business Hours Execution Policy</label>
                    <select
                      className="form-select"
                      value={formPolicy}
                      onChange={(e) => setFormPolicy(e.target.value as BusinessHoursPolicy)}
                      data-testid="policy-select"
                    >
                      <option value="ALWAYS">Always Execute (24/7 Unconditional)</option>
                      <option value="WITHIN_HOURS">Only During Business Hours</option>
                      <option value="OUTSIDE_HOURS">Only Outside Business Hours (Out-of-Office)</option>
                    </select>
                  </div>

                  <div className="form-group">
                    <label className="form-label">Timezone (IANA)</label>
                    <select
                      className="form-select"
                      value={formTimezone}
                      onChange={(e) => setFormTimezone(e.target.value)}
                    >
                      <option value="UTC">UTC (Universal Time Coordinated)</option>
                      <option value="Asia/Kolkata">Asia/Kolkata (IST +5:30)</option>
                      <option value="America/New_York">America/New_York (EST/EDT)</option>
                      <option value="America/Los_Angeles">America/Los_Angeles (PST/PDT)</option>
                      <option value="Europe/London">Europe/London (GMT/BST)</option>
                      <option value="Asia/Dubai">Asia/Dubai (GST +4:00)</option>
                      <option value="Asia/Singapore">Asia/Singapore (SGT +8:00)</option>
                    </select>
                  </div>

                  {formPolicy !== 'ALWAYS' && (
                    <div className="form-group">
                      <label className="form-label">Weekly Schedule</label>
                      <table className="schedule-table">
                        <thead>
                          <tr>
                            <th>Day</th>
                            <th>Open</th>
                            <th>Opens At</th>
                            <th>Closes At</th>
                          </tr>
                        </thead>
                        <tbody>
                          {formSchedule.map((sched, idx) => (
                            <tr key={idx}>
                              <td>{DAY_NAMES[sched.dayOfWeek]}</td>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={sched.isOpen}
                                  onChange={(e) => {
                                    const next = [...formSchedule];
                                    next[idx].isOpen = e.target.checked;
                                    setFormSchedule(next);
                                  }}
                                />
                              </td>
                              <td>
                                <input
                                  type="time"
                                  className="form-input"
                                  disabled={!sched.isOpen}
                                  value={sched.openTime}
                                  onChange={(e) => {
                                    const next = [...formSchedule];
                                    next[idx].openTime = e.target.value;
                                    setFormSchedule(next);
                                  }}
                                  style={{ padding: '0.2rem 0.4rem' }}
                                />
                              </td>
                              <td>
                                <input
                                  type="time"
                                  className="form-input"
                                  disabled={!sched.isOpen}
                                  value={sched.closeTime}
                                  onChange={(e) => {
                                    const next = [...formSchedule];
                                    next[idx].closeTime = e.target.value;
                                    setFormSchedule(next);
                                  }}
                                  style={{ padding: '0.2rem 0.4rem' }}
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {/* TAB 3: Automated Actions */}
              {editorTab === 'actions' && (
                <>
                  {/* Action 1: Send Text Reply */}
                  <div style={{ padding: '0.75rem', background: '#0f172a', borderRadius: '0.5rem', border: '1px solid #334155' }}>
                    <label className="checkbox-label" style={{ fontWeight: 600, color: '#38bdf8' }}>
                      <input
                        type="checkbox"
                        checked={actionReplyEnabled}
                        onChange={(e) => setActionReplyEnabled(e.target.checked)}
                        data-testid="action-reply-checkbox"
                      />
                      <span>Send Automated Text Reply</span>
                    </label>

                    {actionReplyEnabled && (
                      <div className="form-group" style={{ marginTop: '0.5rem' }}>
                        <textarea
                          className="form-textarea"
                          rows={3}
                          placeholder="Type message to send automatically via WhatsApp..."
                          value={actionReplyMessage}
                          onChange={(e) => setActionReplyMessage(e.target.value)}
                          data-testid="action-reply-textarea"
                        />
                        <span style={{ fontSize: '0.7rem', color: '#64748b' }}>
                          {actionReplyMessage.length} / 4096 characters
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Action 2: Human Handoff (Pause Bot) */}
                  <div style={{ padding: '0.75rem', background: '#0f172a', borderRadius: '0.5rem', border: '1px solid #334155' }}>
                    <label className="checkbox-label" style={{ fontWeight: 600, color: '#f87171' }}>
                      <input
                        type="checkbox"
                        checked={actionPauseBotEnabled}
                        onChange={(e) => setActionPauseBotEnabled(e.target.checked)}
                      />
                      <span>Pause Bot & Handoff to Human Agent</span>
                    </label>

                    {actionPauseBotEnabled && (
                      <div className="form-row" style={{ marginTop: '0.5rem' }}>
                        <div className="form-group">
                          <label className="form-label">Handoff Window (5 - 120 Minutes)</label>
                          <input
                            type="number"
                            className="form-input"
                            min="5"
                            max="120"
                            value={actionPauseBotMinutes}
                            onChange={(e) => setActionPauseBotMinutes(Number(e.target.value))}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Action 3: Assign Agent */}
                  <div style={{ padding: '0.75rem', background: '#0f172a', borderRadius: '0.5rem', border: '1px solid #334155' }}>
                    <label className="checkbox-label" style={{ fontWeight: 600, color: '#fbbf24' }}>
                      <input
                        type="checkbox"
                        checked={actionAssignEnabled}
                        onChange={(e) => setActionAssignEnabled(e.target.checked)}
                      />
                      <span>Assign Conversation to Agent</span>
                    </label>

                    {actionAssignEnabled && (
                      <div className="form-group" style={{ marginTop: '0.5rem' }}>
                        <select
                          className="form-select"
                          value={actionAssignAgentId}
                          onChange={(e) => setActionAssignAgentId(e.target.value)}
                        >
                          <option value="">Unassigned / Round Robin</option>
                          {agents.map((ag) => (
                            <option key={ag._id} value={ag._id}>
                              {ag.displayName || ag.email}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Action 4: Create Follow-up Task */}
                  <div style={{ padding: '0.75rem', background: '#0f172a', borderRadius: '0.5rem', border: '1px solid #334155' }}>
                    <label className="checkbox-label" style={{ fontWeight: 600, color: '#a78bfa' }}>
                      <input
                        type="checkbox"
                        checked={actionFollowUpEnabled}
                        onChange={(e) => setActionFollowUpEnabled(e.target.checked)}
                      />
                      <span>Create Scheduled Follow-up Task</span>
                    </label>

                    {actionFollowUpEnabled && (
                      <div style={{ marginTop: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <div className="form-group">
                          <label className="form-label">Task Title</label>
                          <input
                            type="text"
                            className="form-input"
                            placeholder="e.g. Call customer regarding VIP quote"
                            value={actionFollowUpTitle}
                            onChange={(e) => setActionFollowUpTitle(e.target.value)}
                          />
                        </div>
                        <div className="form-row">
                          <div className="form-group">
                            <label className="form-label">Due In (Hours)</label>
                            <input
                              type="number"
                              className="form-input"
                              min="1"
                              max="720"
                              value={actionFollowUpDueHours}
                              onChange={(e) => setActionFollowUpDueHours(Number(e.target.value))}
                            />
                          </div>
                          <div className="form-group">
                            <label className="form-label">Task Priority</label>
                            <select
                              className="form-select"
                              value={actionFollowUpPriority}
                              onChange={(e) => setActionFollowUpPriority(e.target.value as any)}
                            >
                              <option value="LOW">Low</option>
                              <option value="MEDIUM">Medium</option>
                              <option value="HIGH">High</option>
                              <option value="URGENT">Urgent</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Action 5: Add Contact Tags */}
                  <div style={{ padding: '0.75rem', background: '#0f172a', borderRadius: '0.5rem', border: '1px solid #334155' }}>
                    <label className="checkbox-label" style={{ fontWeight: 600, color: '#34d399' }}>
                      <input
                        type="checkbox"
                        checked={actionTagsEnabled}
                        onChange={(e) => setActionTagsEnabled(e.target.checked)}
                      />
                      <span>Add Contact Tags</span>
                    </label>

                    {actionTagsEnabled && (
                      <div className="form-group" style={{ marginTop: '0.5rem' }}>
                        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                          <input
                            type="text"
                            className="form-input"
                            placeholder="e.g. lead, interested, hot_deal"
                            value={tagInput}
                            onChange={(e) => setTagInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddTag();
                              }
                            }}
                          />
                          <button type="button" className="btn-secondary" onClick={handleAddTag}>
                            Add Tag
                          </button>
                        </div>
                        <div className="keyword-tags-container">
                          {actionTagsList.map((tag, idx) => (
                            <span key={idx} className="keyword-tag-pill" style={{ background: '#064e3b', borderColor: '#059669', color: '#6ee7b7' }}>
                              #{tag}
                              <button type="button" className="tag-remove-btn" onClick={() => handleRemoveTag(tag)}>
                                <X size={12} />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setIsEditorOpen(false)}>
                Cancel
              </button>
              <button
                className="btn-primary"
                disabled={saving}
                onClick={handleSaveRule}
                data-testid="save-rule-btn"
              >
                {saving ? (
                  <>
                    <Loader2 className="animate-spin" size={16} /> Saving...
                  </>
                ) : (
                  'Save Rule'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Dry-Run Simulator Modal */}
      {isSimulatorOpen && (
        <div className="modal-overlay" data-testid="simulator-modal">
          <div className="modal-dialog" style={{ maxWidth: '720px' }}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Play size={18} color="#38bdf8" />
                <h2>Rule Evaluation Simulator (Dry-Run)</h2>
              </div>
              <button className="btn-icon" onClick={() => setIsSimulatorOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div className="modal-body">
              <p style={{ fontSize: '0.85rem', color: '#94a3b8', margin: 0 }}>
                Test your automation rules against sample inbound WhatsApp messages. The dry-run engine checks keyword matching,
                priority precedence, office hours, and cooldowns <strong>without sending real WhatsApp messages or mutating any data</strong>.
              </p>

              <div className="form-group">
                <label className="form-label">Inbound Customer Message</label>
                <textarea
                  className="form-textarea"
                  rows={2}
                  value={simText}
                  onChange={(e) => setSimText(e.target.value)}
                  placeholder="Enter sample message..."
                  data-testid="simulator-text-input"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  className="btn-primary"
                  disabled={simRunning || !simText.trim()}
                  onClick={handleRunSimulator}
                  data-testid="run-simulator-btn"
                >
                  {simRunning ? (
                    <>
                      <Loader2 className="animate-spin" size={16} /> Evaluating...
                    </>
                  ) : (
                    <>
                      <Play size={16} /> Run Dry-Run Simulation
                    </>
                  )}
                </button>
              </div>

              {simError && (
                <div style={{ padding: '0.75rem', background: '#ef444420', border: '1px solid #ef4444', borderRadius: '0.5rem', color: '#f87171' }}>
                  {simError}
                </div>
              )}

              {simReport && (
                <div data-testid="simulator-results-panel">
                  {simReport.matchedRule ? (
                    <div className="simulator-winner-card">
                      <div className="simulator-winner-title">
                        <CheckCircle2 size={18} />
                        Winning Rule: {simReport.matchedRule.ruleName} (Priority {simReport.matchedRule.priority})
                      </div>
                      <div style={{ fontSize: '0.8rem', color: '#cbd5e1' }}>
                        <div>
                          <strong>Trigger:</strong> {simReport.matchedRule.triggerType}
                          {simReport.matchedRule.matchResult.matchedKeyword && (
                            <span> (Keyword: "{simReport.matchedRule.matchResult.matchedKeyword}")</span>
                          )}
                        </div>
                        <div>
                          <strong>Classified Intent:</strong> {simReport.input.classifiedIntent}
                        </div>
                        {Boolean(simReport.matchedRule.actionsPreview.sendReply) && (
                          <div style={{ marginTop: '0.5rem', padding: '0.5rem', background: '#0f172a', borderRadius: '0.375rem', border: '1px solid #334155' }}>
                            <span style={{ color: '#38bdf8', fontWeight: 600 }}>Outbound Reply Preview:</span>
                            <p style={{ margin: '0.25rem 0 0 0', color: '#f8fafc' }}>
                              "{String(simReport.matchedRule.actionsPreview.sendReply)}"
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div style={{ padding: '1rem', background: '#33415530', border: '1px solid #475569', borderRadius: '0.5rem', marginTop: '1rem', color: '#94a3b8' }}>
                      <AlertCircle size={18} style={{ verticalAlign: 'middle', marginRight: '0.5rem', color: '#fbbf24' }} />
                      No enabled automation rule matched this message or passed business hours policies.
                    </div>
                  )}

                  <h4 style={{ margin: '1.25rem 0 0.5rem 0', fontSize: '0.875rem', color: '#94a3b8' }}>
                    Rule-by-Rule Breakdown ({simReport.totalRulesEvaluated} rules evaluated):
                  </h4>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '200px', overflowY: 'auto' }}>
                    {simReport.ruleEvaluations.map((evalItem, idx) => (
                      <div key={idx} className="simulator-evaluation-item">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                          <strong>{evalItem.ruleName} (P{evalItem.priority})</strong>
                          <span
                            style={{
                              padding: '0.15rem 0.4rem',
                              borderRadius: '0.25rem',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              background: evalItem.wouldExecute ? '#05966930' : '#47556930',
                              color: evalItem.wouldExecute ? '#34d399' : '#94a3b8',
                            }}
                          >
                            {evalItem.wouldExecute ? 'MATCH & EXECUTE' : 'NOT EXECUTED'}
                          </span>
                        </div>
                        <div style={{ color: '#94a3b8' }}>
                          Reason: {evalItem.matchResult.reason || 'Conditions passed successfully.'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="modal-footer">
              <button className="btn-secondary" onClick={() => setIsSimulatorOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
};

export default AutoRepliesView;
