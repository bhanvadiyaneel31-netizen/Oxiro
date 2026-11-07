import React, { useState, useEffect, useCallback } from 'react';
import type { FollowUp, FollowUpPriority, FollowUpType } from '../../types';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import {
  Calendar,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Plus,
  Clock,
  User,
} from 'lucide-react';

interface FollowUpPanelProps {
  contactId: string;
  conversationId?: string;
  onFollowUpsLoaded?: (followUps: FollowUp[]) => void;
}

export const FollowUpPanel: React.FC<FollowUpPanelProps> = ({
  contactId,
  conversationId,
  onFollowUpsLoaded,
}) => {
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [priority, setPriority] = useState<FollowUpPriority>('MEDIUM');
  const [type, setType] = useState<FollowUpType>('MANUAL_FOLLOWUP');
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Reschedule state
  const [reschedulingId, setReschedulingId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [isActionLoading, setIsActionLoading] = useState<string | null>(null);

  const fetchFollowUps = useCallback(async () => {
    if (!contactId) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.contacts.listFollowUps(contactId);
      if (res.success && Array.isArray(res.followUps)) {
        setFollowUps(res.followUps);
        if (onFollowUpsLoaded) {
          onFollowUpsLoaded(res.followUps);
        }
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load follow-up tasks');
    } finally {
      setIsLoading(false);
    }
  }, [contactId, onFollowUpsLoaded]);

  useEffect(() => {
    fetchFollowUps();

    // Subscribe to SSE for realtime updates
    const unsubscribe = inboxSSE.subscribe((event) => {
      if (
        event.type === 'followup.created' ||
        event.type === 'followup.updated' ||
        event.type === 'followup.deleted'
      ) {
        // Authoritative refetch on server event
        fetchFollowUps();
      }
    });

    return () => {
      unsubscribe();
    };
  }, [fetchFollowUps]);

  const handleCreateFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !dueAt) {
      setFormError('Title and due date are required');
      return;
    }
    const parsedDate = new Date(dueAt);
    if (isNaN(parsedDate.getTime())) {
      setFormError('Please select a valid due date and time');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);

    try {
      const res = await api.contacts.createFollowUp(contactId, {
        conversationId,
        title: title.trim(),
        dueAt: parsedDate.toISOString(),
        priority,
        type,
        description: description.trim() || undefined,
      });

      if (res.success && res.followUp) {
        setTitle('');
        setDueAt('');
        setDescription('');
        setPriority('MEDIUM');
        setType('MANUAL_FOLLOWUP');
        setIsFormOpen(false);
        fetchFollowUps();
      } else {
        throw new Error('Failed to create follow-up');
      }
    } catch (err: any) {
      setFormError(err.message || 'Failed to create follow-up task');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleComplete = async (followUpId: string) => {
    setIsActionLoading(followUpId);
    try {
      const res = await api.followUps.complete(followUpId);
      if (res.success) {
        fetchFollowUps();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to complete follow-up');
    } finally {
      setIsActionLoading(null);
    }
  };

  const handleCancel = async (followUpId: string) => {
    setIsActionLoading(followUpId);
    try {
      const res = await api.followUps.cancel(followUpId, 'Cancelled via Customer 360');
      if (res.success) {
        fetchFollowUps();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to cancel follow-up');
    } finally {
      setIsActionLoading(null);
    }
  };

  const handleReschedule = async (followUpId: string) => {
    if (!rescheduleDate) return;
    const parsed = new Date(rescheduleDate);
    if (isNaN(parsed.getTime())) {
      setError('Please provide a valid reschedule date');
      return;
    }

    setIsActionLoading(followUpId);
    try {
      const res = await api.followUps.update(followUpId, {
        dueAt: parsed.toISOString(),
      });
      if (res.success) {
        setReschedulingId(null);
        setRescheduleDate('');
        fetchFollowUps();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to reschedule follow-up');
    } finally {
      setIsActionLoading(null);
    }
  };

  const isOverdue = (fu: FollowUp): boolean => {
    if (fu.status === 'COMPLETED' || fu.status === 'CANCELLED') return false;
    return new Date(fu.dueAt).getTime() < Date.now();
  };

  return (
    <div className="details-section followup-section">
      <div className="section-title" style={{ justifyContent: 'space-between', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <Calendar size={14} />
          <span>Follow-Up Tasks</span>
          {followUps.length > 0 && (
            <span className="badge badge-neutral" style={{ fontSize: '0.7rem' }}>
              {followUps.length}
            </span>
          )}
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-xs"
          onClick={() => setIsFormOpen(!isFormOpen)}
          aria-label={isFormOpen ? 'Close Follow-Up Form' : 'Add Follow-Up'}
        >
          {isFormOpen ? <XCircle size={12} /> : <Plus size={12} />}
          <span>{isFormOpen ? 'Cancel' : 'Add'}</span>
        </button>
      </div>

      {error && (
        <div className="followup-alert alert-error" role="alert">
          <AlertCircle size={13} />
          <span>{error}</span>
        </div>
      )}

      {/* New Follow-Up Form */}
      {isFormOpen && (
        <form onSubmit={handleCreateFollowUp} className="followup-create-form" aria-label="Create Follow-Up Form">
          {formError && (
            <div className="followup-alert alert-error" role="alert" style={{ margin: 0 }}>
              <AlertCircle size={12} />
              <span>{formError}</span>
            </div>
          )}

          <div className="form-group">
            <label htmlFor="fu-title" className="form-label">Title *</label>
            <input
              id="fu-title"
              type="text"
              className="form-control"
              placeholder="e.g. Call regarding quotation"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={isSubmitting}
              required
            />
          </div>

          <div className="form-group">
            <label htmlFor="fu-dueAt" className="form-label">Due Date & Time *</label>
            <input
              id="fu-dueAt"
              type="datetime-local"
              className="form-control"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              disabled={isSubmitting}
              required
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
            <div className="form-group">
              <label htmlFor="fu-priority" className="form-label">Priority</label>
              <select
                id="fu-priority"
                className="form-control"
                value={priority}
                onChange={(e) => setPriority(e.target.value as FollowUpPriority)}
                disabled={isSubmitting}
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="fu-type" className="form-label">Type</label>
              <select
                id="fu-type"
                className="form-control"
                value={type}
                onChange={(e) => setType(e.target.value as FollowUpType)}
                disabled={isSubmitting}
              >
                <option value="MANUAL_FOLLOWUP">General</option>
                <option value="CALL">Call</option>
                <option value="WHATSAPP_MESSAGE">WhatsApp</option>
                <option value="ORDER_ISSUE">Order Issue</option>
              </select>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="fu-description" className="form-label">Notes (Optional)</label>
            <textarea
              id="fu-description"
              className="form-control"
              rows={2}
              placeholder="Context or callback details..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.25rem' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setIsFormOpen(false)}
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={isSubmitting || !title.trim() || !dueAt}
            >
              {isSubmitting ? 'Saving...' : 'Save Follow-Up'}
            </button>
          </div>
        </form>
      )}

      {/* Follow-Ups List */}
      {isLoading && followUps.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '1rem', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
          Loading follow-ups...
        </div>
      ) : followUps.length === 0 ? (
        <div className="followup-empty-state">
          <Clock size={20} style={{ opacity: 0.5, margin: '0 auto 0.25rem' }} />
          <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            No follow-ups scheduled for this contact.
          </p>
        </div>
      ) : (
        <div className="followup-list">
          {followUps.map((fu) => {
            const overdue = isOverdue(fu);
            const isTerminal = fu.status === 'COMPLETED' || fu.status === 'CANCELLED';
            const agentName =
              typeof fu.assignedAgentId === 'object' && fu.assignedAgentId !== null
                ? fu.assignedAgentId.displayName || fu.assignedAgentId.name
                : null;

            return (
              <div
                key={fu._id}
                className={`followup-card ${overdue ? 'followup-card-overdue' : ''} ${isTerminal ? 'followup-card-terminal' : ''}`}
                data-testid={`followup-card-${fu._id}`}
              >
                <div className="followup-card-header">
                  <div className="followup-badges">
                    <span
                      className={`badge ${
                        fu.status === 'COMPLETED'
                          ? 'badge-success'
                          : fu.status === 'CANCELLED'
                          ? 'badge-neutral'
                          : 'badge-primary'
                      }`}
                      style={{ fontSize: '0.68rem' }}
                    >
                      {fu.status}
                    </span>
                    <span
                      className={`badge ${
                        fu.priority === 'URGENT'
                          ? 'badge-danger'
                          : fu.priority === 'HIGH'
                          ? 'badge-warning'
                          : 'badge-neutral'
                      }`}
                      style={{ fontSize: '0.68rem' }}
                    >
                      {fu.priority}
                    </span>
                    {overdue && (
                      <span className="badge badge-danger" style={{ fontSize: '0.68rem' }}>
                        OVERDUE
                      </span>
                    )}
                  </div>

                  <span className="followup-due-time">
                    <Clock size={11} />
                    {new Date(fu.dueAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}{' '}
                    {new Date(fu.dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>

                <div className="followup-title">{fu.title}</div>
                {fu.description && <div className="followup-desc">{fu.description}</div>}

                {agentName && (
                  <div className="followup-agent">
                    <User size={11} />
                    <span>Assigned: {agentName}</span>
                  </div>
                )}

                {/* Inline Reschedule Drawer */}
                {reschedulingId === fu._id && (
                  <div className="followup-reschedule-box">
                    <label htmlFor={`reschedule-date-${fu._id}`} className="form-label" style={{ fontSize: '0.72rem' }}>
                      Reschedule to:
                    </label>
                    <input
                      id={`reschedule-date-${fu._id}`}
                      type="datetime-local"
                      className="form-control"
                      style={{ fontSize: '0.75rem', padding: '0.25rem 0.4rem' }}
                      value={rescheduleDate}
                      onChange={(e) => setRescheduleDate(e.target.value)}
                      disabled={isActionLoading === fu._id}
                    />
                    <div style={{ display: 'flex', gap: '0.35rem', marginTop: '0.35rem' }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-xs"
                        onClick={() => handleReschedule(fu._id)}
                        disabled={isActionLoading === fu._id || !rescheduleDate}
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          setReschedulingId(null);
                          setRescheduleDate('');
                        }}
                        disabled={isActionLoading === fu._id}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Card Actions (Only on non-terminal follow-ups) */}
                {!isTerminal && (
                  <div className="followup-card-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => handleComplete(fu._id)}
                      disabled={isActionLoading === fu._id}
                      aria-label="Complete Follow-Up"
                    >
                      <CheckCircle2 size={12} style={{ color: '#10b981' }} />
                      <span>Complete</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => {
                        if (reschedulingId === fu._id) {
                          setReschedulingId(null);
                        } else {
                          setReschedulingId(fu._id);
                          setRescheduleDate('');
                        }
                      }}
                      disabled={isActionLoading === fu._id}
                      aria-label="Reschedule Follow-Up"
                    >
                      <Clock size={12} />
                      <span>Reschedule</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => handleCancel(fu._id)}
                      disabled={isActionLoading === fu._id}
                      aria-label="Cancel Follow-Up"
                    >
                      <XCircle size={12} style={{ color: '#ef4444' }} />
                      <span>Cancel</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
