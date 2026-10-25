import React, { useState, useEffect, useRef } from 'react';
import type { Conversation, Customer360Profile } from '../../types';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import { NotesPanel } from './NotesPanel';
import { FollowUpPanel } from './FollowUpPanel';
import {
  ShieldAlert,
  ShieldCheck,
  Tag,
  Clock,
  ShoppingBag,
  Info,
  X,
} from 'lucide-react';
import './ContactDetails.css';

interface ContactDetailsProps {
  conversation: Conversation | null;
}

export const ContactDetails: React.FC<ContactDetailsProps> = ({ conversation }) => {
  const [profile360, setProfile360] = useState<Customer360Profile | null>(null);
  const [isLoadingProfile, setIsLoadingProfile] = useState(false);
  const [currentStage, setCurrentStage] = useState<string>('LEAD');
  const [isUpdatingStage, setIsUpdatingStage] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);

  // Tag management state
  const [tags, setTags] = useState<string[]>([]);
  const [newTagInput, setNewTagInput] = useState<string>('');
  const [isUpdatingTags, setIsUpdatingTags] = useState<boolean>(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const currentTagsRef = useRef<string[]>([]);
  const tagsQueueRef = useRef<Promise<any>>(Promise.resolve());

  const contact = conversation?.contactId;
  const contactId = contact?._id;

  useEffect(() => {
    if (profile360?.contact?.stage) {
      setCurrentStage(profile360.contact.stage);
    } else if (contact?.stage) {
      setCurrentStage(contact.stage);
    }
  }, [profile360?.contact?.stage, contact?.stage]);

  useEffect(() => {
    let initialTags: string[] = [];
    if (profile360?.contact?.tags) {
      initialTags = profile360.contact.tags;
    } else if (contact?.tags) {
      initialTags = contact.tags;
    }
    setTags(initialTags);
    currentTagsRef.current = initialTags;
  }, [profile360?.contact?.tags, contact?.tags]);

  useEffect(() => {
    if (!contactId) {
      setProfile360(null);
      return;
    }

    setIsLoadingProfile(true);
    api.contacts
      .get360Profile(contactId)
      .then((res) => {
        if (res.success && res.data) {
          setProfile360(res.data);
          if (res.data.contact?.stage) {
            setCurrentStage(res.data.contact.stage);
          }
          if (Array.isArray(res.data.contact?.tags)) {
            setTags(res.data.contact.tags);
            currentTagsRef.current = res.data.contact.tags;
          }
        }
      })
      .catch(() => {
        // Fall back gracefully to conversation.contactId values
        setProfile360(null);
      })
      .finally(() => {
        setIsLoadingProfile(false);
      });
  }, [contactId]);

  // Subscribe to SSE for realtime contact stage and tag updates
  useEffect(() => {
    if (!contactId) return;

    const unsubscribe = inboxSSE.subscribe((event) => {
      if (event.type === 'contact.updated' && event.data?.contactId === contactId) {
        if (event.data.stage) {
          setCurrentStage(event.data.stage);
        }
        const updatedTags = event.data.tags || event.data.contact?.tags;
        if (Array.isArray(updatedTags)) {
          setTags(updatedTags);
          currentTagsRef.current = updatedTags;
        }
        setProfile360((prev) => (prev ? {
          ...prev,
          contact: {
            ...prev.contact,
            stage: event.data.stage || prev.contact.stage,
            tags: Array.isArray(updatedTags) ? updatedTags : prev.contact.tags,
          },
        } : null));
      }
    });

    return () => {
      unsubscribe();
    };
  }, [contactId]);

  const handleStageChange = async (newStage: string) => {
    if (!contactId || newStage === currentStage || isUpdatingStage) return;
    const previousStage = currentStage;
    setCurrentStage(newStage);
    setIsUpdatingStage(true);
    setStageError(null);

    try {
      const res = await api.contacts.updateContact(contactId, { stage: newStage });
      if (res.success && res.contact) {
        setCurrentStage(res.contact.stage || newStage);
        if (profile360) {
          setProfile360({
            ...profile360,
            contact: {
              ...profile360.contact,
              stage: res.contact.stage || newStage,
            },
          });
        }
      } else {
        throw new Error('Failed to update stage');
      }
    } catch (err: any) {
      setCurrentStage(previousStage);
      setStageError(err.message || 'Failed to update stage. Reverted to previous.');
    } finally {
      setIsUpdatingStage(false);
    }
  };

  const mutateTags = async (updater: (prev: string[]) => string[]) => {
    if (!contactId) return;
    const previousTags = currentTagsRef.current;
    const nextTags = updater(previousTags);
    if (JSON.stringify(nextTags) === JSON.stringify(previousTags)) {
      return;
    }

    setTags(nextTags);
    currentTagsRef.current = nextTags;
    setIsUpdatingTags(true);
    setTagError(null);

    tagsQueueRef.current = tagsQueueRef.current.then(async () => {
      try {
        const res = await api.contacts.updateContact(contactId, { tags: nextTags });
        if (res.success && res.contact) {
          const authoritativeTags = res.contact.tags || nextTags;
          setTags(authoritativeTags);
          currentTagsRef.current = authoritativeTags;
          if (profile360) {
            setProfile360((prev) =>
              prev
                ? {
                    ...prev,
                    contact: {
                      ...prev.contact,
                      tags: authoritativeTags,
                    },
                  }
                : null
            );
          }
        } else {
          throw new Error('Failed to update contact tags');
        }
      } catch (err: any) {
        setTags(previousTags);
        currentTagsRef.current = previousTags;
        setTagError(err.message || 'Failed to update tags. Reverted.');
      } finally {
        setIsUpdatingTags(false);
      }
    });
  };

  const handleAddTag = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = newTagInput.trim();
    if (!trimmed) {
      return;
    }
    if (trimmed.length > 50) {
      setTagError('Tag cannot exceed 50 characters');
      return;
    }
    const exists = currentTagsRef.current.some((t) => t.toLowerCase() === trimmed.toLowerCase());
    if (exists) {
      setTagError(`Tag "${trimmed}" already exists`);
      setNewTagInput('');
      return;
    }
    if (currentTagsRef.current.length >= 30) {
      setTagError('Maximum 30 tags per contact');
      return;
    }

    setNewTagInput('');
    await mutateTags((prev) => [...prev, trimmed]);
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    await mutateTags((prev) => prev.filter((t) => t.toLowerCase() !== tagToRemove.toLowerCase()));
  };

  if (!conversation || !contact || !contact._id) {
    return (
      <aside className="contact-details-sidebar" aria-label="Customer Details">
        <div style={{ padding: '2rem 1.5rem', textAlign: 'center', color: 'var(--text-muted)' }}>
          <Info size={28} style={{ margin: '0 auto 0.75rem', opacity: 0.5 }} />
          <p style={{ fontSize: '0.85rem' }}>Select a conversation to inspect customer compliance, 360 data, and team notes.</p>
        </div>
      </aside>
    );
  }

  const displayName = profile360?.contact?.name || contact.name || 'Customer';
  const displayPhone = profile360?.contact?.phone || contact.phone;
  const isOptedOut = profile360 ? profile360.compliance.optedOut : !!contact.optedOut;

  return (
    <aside className="contact-details-sidebar" aria-label="Customer Details">
      <div className="details-header">
        <div className="details-avatar">
          {displayName.charAt(0).toUpperCase()}
        </div>
        <div className="details-name">{displayName}</div>
        <div className="details-phone">+{displayPhone}</div>
        {isLoadingProfile && <span className="badge badge-neutral" style={{ fontSize: '0.7rem' }}>Syncing 360...</span>}
      </div>

      {/* Compliance & WhatsApp Policy Card */}
      <div className="details-section">
        <div className="section-title">
          <ShieldCheck size={14} />
          <span>WhatsApp Compliance</span>
        </div>

        <div className="info-grid">
          <div className="info-row">
            <span className="info-label">Opt-In Status</span>
            {isOptedOut ? (
              <span className="badge badge-danger">
                <ShieldAlert size={12} /> Opted Out (STOP)
              </span>
            ) : (
              <span className="badge badge-success">
                <ShieldCheck size={12} /> Active / Opted In
              </span>
            )}
          </div>

          {profile360 && (
            <>
              <div className="info-row">
                <span className="info-label">Policy Status</span>
                <span className="info-value" style={{ fontSize: '0.8rem' }}>
                  {profile360.whatsapp.statusLabel || profile360.whatsapp.status}
                </span>
              </div>

              <div className="info-row">
                <span className="info-label">24h Service Window</span>
                {profile360.whatsapp.conversationWindowOpen ? (
                  <span className="badge badge-success">
                    <Clock size={12} /> Open
                  </span>
                ) : (
                  <span className="badge badge-warning">
                    <Clock size={12} /> Closed / Template Only
                  </span>
                )}
              </div>
            </>
          )}

          <div className="info-row stage-selector-row">
            <span className="info-label">Lifecycle Stage</span>
            <div className="stage-control-wrapper">
              <select
                className="stage-select-input"
                aria-label="Lifecycle Stage"
                value={currentStage}
                disabled={isUpdatingStage}
                onChange={(e) => handleStageChange(e.target.value)}
              >
                <option value="NEW_LEAD">New Lead</option>
                <option value="LEAD">Lead</option>
                <option value="CONTACTED">Contacted</option>
                <option value="DEMO">Demo</option>
                <option value="CLIENT">Client</option>
                <option value="NOT_INTERESTED">Not Interested</option>
              </select>
            </div>
          </div>
          {stageError && (
            <div className="stage-error-banner" role="alert">
              {stageError}
            </div>
          )}
        </div>
      </div>

      {/* Customer Tags */}
      {/* Contact Tags Management (Package 8) */}
      <div className="details-section" data-testid="contact-tags-editor">
        <div className="section-title" style={{ justifyContent: 'space-between', width: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Tag size={14} />
            <span>Tags</span>
            {tags.length > 0 && (
              <span className="badge badge-neutral" style={{ fontSize: '0.7rem' }}>
                {tags.length}
              </span>
            )}
          </div>
        </div>

        {tagError && (
          <div className="stage-error-banner" data-testid="contact-tag-error-banner" role="alert" style={{ marginBottom: '0.5rem' }}>
            {tagError}
          </div>
        )}

        <form
          onSubmit={handleAddTag}
          style={{ display: 'flex', gap: '0.35rem', marginBottom: '0.6rem' }}
          aria-label="Add Tag Form"
          data-testid="add-tag-form"
        >
          <input
            type="text"
            data-testid="contact-tag-input"
            className="form-control"
            style={{ fontSize: '0.78rem', padding: '0.25rem 0.5rem' }}
            placeholder="Add tag (e.g. VIP, Wholesale)..."
            value={newTagInput}
            onChange={(e) => {
              setNewTagInput(e.target.value);
              setTagError(null);
            }}
            maxLength={50}
            disabled={isUpdatingTags}
          />
          <button
            type="submit"
            data-testid="contact-tag-add-btn"
            className="btn-primary"
            style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem', flexShrink: 0 }}
            disabled={!newTagInput.trim() || isUpdatingTags}
          >
            Add
          </button>
        </form>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
          {tags.length === 0 ? (
            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
              No tags applied yet.
            </span>
          ) : (
            tags.map((tag, idx) => (
              <span
                key={idx}
                data-testid={`contact-tag-${tag}`}
                className="badge badge-neutral"
                style={{
                  fontSize: '0.74rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.25rem',
                  paddingRight: '0.35rem',
                }}
              >
                <span>#{tag}</span>
                <button
                  type="button"
                  data-testid={`remove-tag-${tag}-btn`}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'inherit',
                    display: 'flex',
                    alignItems: 'center',
                    opacity: 0.7,
                  }}
                  onClick={() => handleRemoveTag(tag)}
                  disabled={isUpdatingTags}
                  aria-label={`Remove tag ${tag}`}
                  title={`Remove #${tag}`}
                >
                  <X size={11} />
                </button>
              </span>
            ))
          )}
        </div>
      </div>

      {/* Order & Lifetime Value Summary if available */}
      {profile360 && profile360.summary && profile360.summary.totalOrders > 0 && (
        <div className="details-section">
          <div className="section-title">
            <ShoppingBag size={14} />
            <span>Order Metrics</span>
          </div>
          <div className="info-grid">
            <div className="info-row">
              <span className="info-label">Total Spend</span>
              <span className="info-value">{profile360.summary.totalSpentDisplay}</span>
            </div>
            <div className="info-row">
              <span className="info-label">Orders Completed</span>
              <span className="info-value">{profile360.summary.paidOrders} / {profile360.summary.totalOrders}</span>
            </div>
            {profile360.orders?.latest && (
              <div className="info-row">
                <span className="info-label">Latest Order</span>
                <span className="info-value">#{profile360.orders.latest.orderNumber}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Customer 360 Follow-Up Tasks */}
      <FollowUpPanel contactId={contact._id} conversationId={conversation._id} />

      {/* Internal Team Notes */}
      <NotesPanel conversationId={conversation._id} />
    </aside>
  );
};
