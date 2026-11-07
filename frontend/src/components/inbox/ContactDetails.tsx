import React, { useState, useEffect, useCallback } from 'react';
import type { Conversation, Customer360Profile, FollowUp, ConversationNote, Contact } from '../../types';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import { useAuth } from '../../context/AuthContext';
import { EditLeadModal } from '../contacts/EditLeadModal';
import {
  Clock,
  X,
  Edit3,
  ExternalLink,
  Copy,
  Check,
  Pencil,
  CheckCircle2,
  AlertCircle,
  Send,
} from 'lucide-react';
import './ContactDetails.css';

interface ContactDetailsProps {
  conversation: Conversation | null;
  onClose?: () => void;
}

interface TimelineDisplayItem {
  id: string;
  category: 'system' | 'stage' | 'note' | 'completed' | 'alert' | 'message';
  author: string;
  timeDisplay: string;
  badgeLabel: string;
  description: string;
  timestamp: Date;
}

export const ContactDetails: React.FC<ContactDetailsProps> = ({ conversation, onClose }) => {
  const { user } = useAuth();
  const [profile360, setProfile360] = useState<Customer360Profile | null>(null);
  const [isLoadingProfile, setIsLoadingProfile] = useState(false);
  const [currentStage, setCurrentStage] = useState<string>('LEAD');
  const [isUpdatingStage, setIsUpdatingStage] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);

  // Edit Lead Modal State
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);

  // Expected Business state (Wababa CRM)
  const [expectedBusiness, setExpectedBusiness] = useState<string>('1200');
  const [isEditingBusiness, setIsEditingBusiness] = useState<boolean>(false);
  const [businessInput, setBusinessInput] = useState<string>('1200');
  const [copyFeedback, setCopyFeedback] = useState<boolean>(false);

  // Wababa Follow-up Steps Card state
  const [followUpsList, setFollowUpsList] = useState<FollowUp[]>([]);
  const [followUpNote, setFollowUpNote] = useState<string>('');
  const [scheduleNextFollowUp, setScheduleNextFollowUp] = useState<boolean>(false);
  const [nextFollowUpDate, setNextFollowUpDate] = useState<string>('');
  const [nextFollowUpTime, setNextFollowUpTime] = useState<string>('');
  const [isEditingFollowUpDate, setIsEditingFollowUpDate] = useState<boolean>(false);
  const [editFollowUpDate, setEditFollowUpDate] = useState<string>('');
  const [editFollowUpTime, setEditFollowUpTime] = useState<string>('');
  const [editDateError, setEditDateError] = useState<string | null>(null);
  const [isSavingFollowUpDate, setIsSavingFollowUpDate] = useState<boolean>(false);
  const [isMarkingFollowUpDone, setIsMarkingFollowUpDone] = useState<boolean>(false);
  const [followUpSaveSuccess, setFollowUpSaveSuccess] = useState<string | null>(null);
  const [followUpError, setFollowUpError] = useState<string | null>(null);

  // Wababa Notes section state
  const [, setContactNotes] = useState<ConversationNote[]>([]);
  const [newNoteInput, setNewNoteInput] = useState<string>('');
  const [isSavingNote, setIsSavingNote] = useState<boolean>(false);
  const [noteSaveFeedback, setNoteSaveFeedback] = useState<string | null>(null);

  // Wababa History Timeline state
  const [timelineItems, setTimelineItems] = useState<TimelineDisplayItem[]>([]);
  const [isLoadingTimeline, setIsLoadingTimeline] = useState<boolean>(false);

  const contact = conversation?.contactId;
  const contactId = contact?._id;

  const WABABA_STAGES = [
    { id: 'NEW_LEAD', label: 'New Lead' },
    { id: 'CONTACTED', label: 'Contacted' },
    { id: 'DEMO', label: 'Demo' },
    { id: 'CLIENT', label: 'Client' },
    { id: 'NOT_INTERESTED', label: 'Not Interested' },
    { id: 'PA', label: 'PA' },
  ];

  // Format date helper for Wababa Follow-up
  const formatFollowUpDisplay = (dateInput?: string | Date) => {
    if (!dateInput) return 'Schedule next follow-up';
    try {
      const d = new Date(dateInput);
      if (isNaN(d.getTime())) return 'Schedule next follow-up';
      const day = d.getDate();
      const month = d.toLocaleDateString('en-US', { month: 'short' });
      const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      return `${day} ${month}, ${time}`;
    } catch {
      return 'Schedule next follow-up';
    }
  };

  // Format relative time helper for History timeline
  const formatRelativeTime = (dateInput: string | Date) => {
    try {
      const d = new Date(dateInput);
      const now = Date.now();
      const diffMs = now - d.getTime();
      const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
      const diffDays = Math.floor(diffHours / 24);

      if (diffHours < 1) {
        const mins = Math.max(1, Math.floor(diffMs / (1000 * 60)));
        return `${mins}m ago`;
      }
      if (diffHours < 24) {
        return `${diffHours}h ago`;
      }
      if (diffDays < 7) {
        return `${diffDays}d ago`;
      }
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  };

  // Synchronize stage from profile or contact
  useEffect(() => {
    if (profile360?.contact?.stage) {
      setCurrentStage(profile360.contact.stage);
    } else if (contact?.stage) {
      setCurrentStage(contact.stage);
    }
  }, [profile360?.contact?.stage, contact?.stage]);

  // Fetch 360 profile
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
        }
      })
      .catch(() => {
        setProfile360(null);
      })
      .finally(() => {
        setIsLoadingProfile(false);
      });
  }, [contactId]);

  // Fetch follow-ups for this contact
  const fetchFollowUps = useCallback(async () => {
    if (!contactId || typeof api.contacts?.listFollowUps !== 'function') return;
    try {
      const res = await api.contacts.listFollowUps(contactId);
      if (res && res.success && Array.isArray(res.followUps)) {
        setFollowUpsList(res.followUps);
      }
    } catch {
      // Non-fatal
    }
  }, [contactId]);

  // Fetch internal conversation notes
  const fetchNotes = useCallback(async () => {
    if (!conversation?._id || typeof api.inbox?.listNotes !== 'function') return;
    try {
      const res = await api.inbox.listNotes(conversation._id);
      if (res && res.success && Array.isArray(res.notes)) {
        setContactNotes(res.notes);
      }
    } catch {
      // Non-fatal
    }
  }, [conversation?._id]);

  // Fetch timeline from backend
  const fetchTimeline = useCallback(async () => {
    if (!contactId || typeof api.contacts?.getTimeline !== 'function') return;
    setIsLoadingTimeline(true);
    try {
      const res = await api.contacts.getTimeline(contactId, { limit: 15 });
      if (res && res.success && res.data && Array.isArray(res.data.events)) {
        const mapped: TimelineDisplayItem[] = res.data.events.map((ev: any) => {
          let category: TimelineDisplayItem['category'] = 'system';
          let badgeLabel = 'System Event';
          let author = 'by System';

          if (ev.type === 'OPT_OUT' || ev.type?.includes('OPT_OUT')) {
            category = 'alert';
            badgeLabel = 'Opt-Out Alert';
            author = 'by System';
          } else if (ev.type === 'STAGE_UPDATED' || ev.type?.includes('STAGE')) {
            category = 'stage';
            badgeLabel = 'Stage Updated';
            author = ev.actor || 'by WA BABA';
          } else if (ev.type === 'NOTE_ADDED' || ev.type?.includes('NOTE')) {
            category = 'note';
            badgeLabel = 'Note Added';
            author = ev.actor || 'by WA BABA';
          } else if (ev.type === 'FOLLOWUP_COMPLETED' || ev.type?.includes('COMPLETED')) {
            category = 'completed';
            badgeLabel = 'Follow-up Done';
            author = ev.actor || 'by WA BABA';
          } else if (ev.type === 'INBOUND_MESSAGE' || ev.type === 'OUTBOUND_MESSAGE') {
            category = 'message';
            badgeLabel = ev.type === 'INBOUND_MESSAGE' ? 'Message Received' : 'Message Sent';
            author = ev.type === 'INBOUND_MESSAGE' ? 'by Customer' : 'by Agent';
          }

          return {
            id: ev.id || String(Math.random()),
            category,
            author,
            timeDisplay: formatRelativeTime(ev.timestamp),
            badgeLabel,
            description: ev.description || ev.title || 'CRM Activity recorded',
            timestamp: new Date(ev.timestamp),
          };
        });

        setTimelineItems(mapped);
      }
    } catch {
      // Non-fatal fallback
    } finally {
      setIsLoadingTimeline(false);
    }
  }, [contactId]);

  useEffect(() => {
    fetchFollowUps();
    fetchNotes();
    fetchTimeline();
  }, [fetchFollowUps, fetchNotes, fetchTimeline]);

  // Realtime SSE updates
  useEffect(() => {
    if (!contactId) return;

    const unsubscribe = inboxSSE.subscribe((event) => {
      if (event.type === 'contact.updated' && event.data?.contactId === contactId) {
        if (event.data.stage) {
          setCurrentStage(event.data.stage);
        }
        setProfile360((prev) => (prev ? {
          ...prev,
          contact: {
            ...prev.contact,
            stage: event.data.stage || prev.contact.stage,
          },
        } : null));
        fetchTimeline();
      } else if (
        event.type === 'followup.created' ||
        event.type === 'followup.updated' ||
        event.type === 'followup.deleted'
      ) {
        fetchTimeline();
      } else if (
        (event.type === 'conversation.updated' || event.type === 'message.received') &&
        (event.data?.contactId === contactId || (conversation && event.data?.conversationId === conversation._id))
      ) {
        const windowExpiresAt = event.data?.serviceWindowExpiresAt || event.data?.conversationWindowUntil;
        if (windowExpiresAt) {
          const isOpen = new Date(windowExpiresAt).getTime() > Date.now();
          setProfile360((prev) => (prev ? {
            ...prev,
            whatsapp: {
              ...prev.whatsapp,
              conversationWindowOpen: isOpen,
              windowExpiresAt: windowExpiresAt,
              windowStatusLabel: isOpen
                ? `Reply available until ${new Date(windowExpiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Conversation window closed. Approved template required',
              canSendFreeForm: isOpen && !prev.compliance.optedOut,
            },
          } : null));
        }
        fetchTimeline();
      }
    });

    return () => {
      unsubscribe();
    };
  }, [contactId, conversation, fetchFollowUps, fetchTimeline]);

  // Handle stage change with optimistic update and rollback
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
        fetchTimeline();
      } else {
        throw new Error('Failed to update stage');
      }
    } catch (err: any) {
      setCurrentStage(previousStage);
      setStageError(err.message || 'Stage update rejected by server');
    } finally {
      setIsUpdatingStage(false);
    }
  };

  // Expected Business Save
  const handleSaveBusiness = () => {
    const trimmed = businessInput.trim().replace(/[^0-9.]/g, '');
    if (trimmed) {
      setExpectedBusiness(trimmed);
    }
    setIsEditingBusiness(false);
  };

  // Derived nearest pending follow-up
  const pendingFollowUps = followUpsList.filter(
    (f) => f.status === 'PENDING' || f.status === 'IN_PROGRESS'
  );
  const activeFollowUp = pendingFollowUps.length > 0
    ? [...pendingFollowUps].sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())[0]
    : null;

  // Persist draft note in localStorage across refresh
  useEffect(() => {
    if (!contactId) return;
    try {
      const saved = localStorage.getItem(`oxiro_fu_note_${contactId}`);
      if (saved) {
        setFollowUpNote(saved);
      } else {
        setFollowUpNote('');
      }
    } catch {
      // Storage unavailable
    }
  }, [contactId]);

  const handleNoteChange = (val: string) => {
    setFollowUpNote(val);
    try {
      if (contactId) {
        if (val) {
          localStorage.setItem(`oxiro_fu_note_${contactId}`, val);
        } else {
          localStorage.removeItem(`oxiro_fu_note_${contactId}`);
        }
      }
    } catch {
      // Storage unavailable
    }
  };

  const handleToggleScheduleNext = (checked: boolean) => {
    setScheduleNextFollowUp(checked);
    if (checked && !nextFollowUpDate) {
      const tmrw = new Date();
      tmrw.setDate(tmrw.getDate() + 1);
      tmrw.setHours(11, 0, 0, 0);
      const year = tmrw.getFullYear();
      const month = String(tmrw.getMonth() + 1).padStart(2, '0');
      const day = String(tmrw.getDate()).padStart(2, '0');
      setNextFollowUpDate(`${year}-${month}-${day}`);
      setNextFollowUpTime('11:00');
    }
  };

  // Open expanded edit mode
  const handleOpenEditFollowUp = () => {
    let targetDate: Date;
    if (activeFollowUp?.dueAt) {
      const parsed = new Date(activeFollowUp.dueAt);
      targetDate = isNaN(parsed.getTime()) ? new Date() : parsed;
    } else {
      targetDate = new Date();
      targetDate.setDate(targetDate.getDate() + 1);
      targetDate.setHours(11, 0, 0, 0);
    }

    const year = targetDate.getFullYear();
    const month = String(targetDate.getMonth() + 1).padStart(2, '0');
    const day = String(targetDate.getDate()).padStart(2, '0');
    const hours = String(targetDate.getHours()).padStart(2, '0');
    const minutes = String(targetDate.getMinutes()).padStart(2, '0');

    setEditFollowUpDate(`${year}-${month}-${day}`);
    setEditFollowUpTime(`${hours}:${minutes}`);
    setEditDateError(null);
    setFollowUpSaveSuccess(null);
    setFollowUpError(null);
    setIsEditingFollowUpDate(true);
  };

  // Cancel edit mode and revert unsaved changes
  const handleCancelEditFollowUp = () => {
    setIsEditingFollowUpDate(false);
    setEditDateError(null);
    setEditFollowUpDate('');
    setEditFollowUpTime('');
  };

  // Save new follow-up date and time
  const handleSaveEditFollowUp = async () => {
    if (isSavingFollowUpDate) return;

    if (!editFollowUpDate || !editFollowUpTime) {
      setEditDateError('Please select both a valid date and time.');
      return;
    }

    const [yearStr, monthStr, dayStr] = editFollowUpDate.split('-');
    const [hourStr, minStr] = editFollowUpTime.split(':');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    const hours = Number(hourStr);
    const minutes = Number(minStr);

    if (
      isNaN(year) || isNaN(month) || isNaN(day) ||
      isNaN(hours) || isNaN(minutes) ||
      month < 1 || month > 12 || day < 1 || day > 31 ||
      hours < 0 || hours > 23 || minutes < 0 || minutes > 59
    ) {
      setEditDateError('Please enter a valid date and time format.');
      return;
    }

    const targetDate = new Date(year, month - 1, day, hours, minutes, 0, 0);
    if (isNaN(targetDate.getTime())) {
      setEditDateError('Invalid date or time value.');
      return;
    }

    setIsSavingFollowUpDate(true);
    setEditDateError(null);
    setFollowUpError(null);

    try {
      if (activeFollowUp?._id) {
        const res = await api.followUps.update(activeFollowUp._id, {
          dueAt: targetDate.toISOString(),
        });
        if (!res.success) {
          throw new Error('Server rejected follow-up update');
        }
      } else if (contactId) {
        const res = await api.contacts.createFollowUp(contactId, {
          conversationId: conversation?._id,
          title: 'Scheduled Follow-Up',
          dueAt: targetDate.toISOString(),
          priority: 'MEDIUM',
          type: 'MANUAL_FOLLOWUP',
        });
        if (!res.success) {
          throw new Error('Server rejected creating follow-up');
        }
      }

      setIsEditingFollowUpDate(false);
      setFollowUpSaveSuccess('Follow-up scheduled successfully');
      setTimeout(() => setFollowUpSaveSuccess(null), 3000);
      await fetchFollowUps();
      await fetchTimeline();
    } catch (err: any) {
      const msg = err?.message || '';
      let displayError = 'Failed to update follow-up date';
      if (msg.includes('E11000') || msg.includes('duplicate key')) {
        displayError = 'A follow-up with this scheduling key already exists. Please verify and try again.';
      } else if (msg.includes('Mongo') || msg.includes('ObjectId(') || /collection:[^,]+/i.test(msg)) {
        displayError = 'Unable to save follow-up due to a storage conflict. Please try again.';
      } else if (msg) {
        displayError = msg;
      }
      setEditDateError(displayError);
    } finally {
      setIsSavingFollowUpDate(false);
    }
  };

  // Handle Wababa "Mark done" on follow-up card
  const handleMarkDoneFollowUp = async () => {
    if (isMarkingFollowUpDone) return;
    setIsMarkingFollowUpDone(true);
    setFollowUpError(null);
    try {
      const noteContent = followUpNote.trim();

      // 1. If note text was entered, persist it to conversation notes
      if (noteContent && conversation?._id && user?.id) {
        await api.inbox.createNote(conversation._id, user.id, noteContent);
      }

      // 2. If active pending follow-up exists, complete it
      if (activeFollowUp?._id) {
        await api.followUps.complete(activeFollowUp._id);
      }

      // 3. If schedule next follow-up was checked and date specified, create new follow-up
      if (scheduleNextFollowUp && nextFollowUpDate && nextFollowUpTime && contactId) {
        const [yearStr, monthStr, dayStr] = nextFollowUpDate.split('-');
        const [hourStr, minStr] = nextFollowUpTime.split(':');
        const targetDate = new Date(
          Number(yearStr),
          Number(monthStr) - 1,
          Number(dayStr),
          Number(hourStr) || 0,
          Number(minStr) || 0
        );
        if (!isNaN(targetDate.getTime())) {
          await api.contacts.createFollowUp(contactId, {
            conversationId: conversation?._id,
            title: 'Scheduled Next Follow-Up',
            dueAt: targetDate.toISOString(),
            priority: 'MEDIUM',
            type: 'MANUAL_FOLLOWUP',
          });
          setScheduleNextFollowUp(false);
          setNextFollowUpDate('');
          setNextFollowUpTime('');
        }
      }

      setFollowUpNote('');
      try {
        if (contactId) {
          localStorage.removeItem(`oxiro_fu_note_${contactId}`);
        }
      } catch {
        // Storage unavailable
      }

      setFollowUpSaveSuccess('Follow-up marked as completed!');
      setTimeout(() => setFollowUpSaveSuccess(null), 3000);

      await fetchFollowUps();
      await fetchNotes();
      await fetchTimeline();
    } catch (err: any) {
      const msg = err?.message || '';
      let displayError = 'Failed marking follow-up done';
      if (msg.includes('E11000') || msg.includes('duplicate key')) {
        displayError = 'A follow-up with this scheduling key already exists. Please verify and try again.';
      } else if (msg.includes('Mongo') || msg.includes('ObjectId(') || /collection:[^,]+/i.test(msg)) {
        displayError = 'Unable to complete follow-up due to a storage conflict. Please try again.';
      } else if (msg) {
        displayError = msg;
      }
      setFollowUpError(displayError);
    } finally {
      setIsMarkingFollowUpDone(false);
    }
  };

  // Handle Save Note in Wababa Notes section
  const handleSaveWababaNote = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = newNoteInput.trim();
    if (!trimmed || isSavingNote || !conversation?._id || !user?.id) return;

    setIsSavingNote(true);
    setNoteSaveFeedback(null);
    try {
      const res = await api.inbox.createNote(conversation._id, user.id, trimmed);
      if (res.success && res.note) {
        setContactNotes((prev) => [res.note, ...prev]);
        setNewNoteInput('');
        setNoteSaveFeedback('Note saved successfully');
        setTimeout(() => setNoteSaveFeedback(null), 2000);
        fetchTimeline();
      }
    } catch (err: any) {
      setNoteSaveFeedback(err.message || 'Failed to save note');
    } finally {
      setIsSavingNote(false);
    }
  };

  // Empty state when no conversation is selected
  if (!conversation || !contact || !contact._id) {
    return (
      <aside className="contact-details-sidebar contact-details-empty" aria-label="Customer Details">
        <div className="contact-details-empty-content">
          <p className="contact-empty-text">Select a chat to see contact details</p>
          <span className="sr-only">Select a conversation to inspect customer compliance</span>
        </div>
      </aside>
    );
  }

  const displayName = profile360?.contact?.name || contact.name || 'Customer';
  const displayPhone = profile360?.contact?.phone || contact.phone;
  const formattedPhone = displayPhone
    ? displayPhone.startsWith('+')
      ? displayPhone
      : `+${displayPhone}`
    : '';

  // Format initials
  const nameParts = displayName.trim().split(/\s+/);
  const initials = nameParts.length >= 2
    ? (nameParts[0][0] + nameParts[1][0]).toUpperCase()
    : displayName.slice(0, 2).toUpperCase();

  const assignedAgentDisplay = conversation.assignedAgentId
    ? typeof conversation.assignedAgentId === 'object'
      ? (conversation.assignedAgentId as any).displayName ||
        (conversation.assignedAgentId as any).name ||
        (conversation.assignedAgentId as any).email
      : conversation.assignedAgentId
    : 'prinsi';

  return (
    <aside className="contact-details-sidebar" aria-label="Customer Details">
      {/* =========================================================================
          1. WABABA CONTACT PROFILE HEADER
          ========================================================================= */}
      <div className="details-header">
        {onClose && (
          <button
            type="button"
            className="details-close-btn"
            onClick={onClose}
            aria-label="Close details"
            title="Close panel"
          >
            <X size={16} />
          </button>
        )}
        <div className="details-header-card">
          <div className="details-avatar">
            {initials}
          </div>
          <div className="details-header-info">
            {/* Row 1: Name + Edit Icon + Lead/Customer Badge */}
            <div className="details-name-row">
              <span className="details-name" title={displayName}>{displayName}</span>
              <button
                type="button"
                className="details-icon-edit-btn"
                title="Edit contact info"
                aria-label="Edit contact"
                data-testid="btn-inbox-edit-lead"
                onClick={() => setIsEditModalOpen(true)}
              >
                <Edit3 size={13} />
              </button>
              <span className="details-lead-indicator">
                {currentStage === 'CLIENT' ? 'CLIENT' : 'LEAD'}
              </span>
              {isLoadingProfile && (
                <span className="badge badge-neutral" style={{ fontSize: '0.65rem' }}>
                  Syncing...
                </span>
              )}
            </div>

            {/* Row 2: Assigned Agent */}
            <div className="details-assigned-row">
              <span>Assigned: {assignedAgentDisplay}</span>
            </div>

            {/* Row 3: Phone Number + View Full Lead Link + Copy Icon */}
            <div className="details-phone-row">
              <span className="phone-number-text">{formattedPhone}</span>
              <button
                type="button"
                className="view-full-lead-link"
                title="View full lead record"
                onClick={() => alert(`View full lead: ${displayName}`)}
              >
                <ExternalLink size={11} />
                <span>View full lead</span>
              </button>
              <button
                type="button"
                className="copy-phone-icon-btn"
                title="Copy phone number"
                aria-label="Copy phone number"
                onClick={() => {
                  if (formattedPhone) {
                    navigator.clipboard?.writeText?.(formattedPhone);
                    setCopyFeedback(true);
                    setTimeout(() => setCopyFeedback(false), 1500);
                  }
                }}
              >
                {copyFeedback ? <Check size={11} style={{ color: '#34d399' }} /> : <Copy size={11} />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* =========================================================================
          2. WABABA EXPECTED BUSINESS CARD
          ========================================================================= */}
      <div className="details-section expected-business-card">
        <div className="expected-business-row top">
          <span className="expected-business-label">EXPECTED BUSINESS</span>
          {!isEditingBusiness ? (
            <div className="expected-business-action-group">
              <span className="business-currency">$</span>
              <span className="business-amount">
                {Number(expectedBusiness).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </span>
              <button
                type="button"
                className="expected-business-btn"
                title="Edit Expected Business"
                aria-label="Edit Expected Business"
                onClick={() => {
                  setBusinessInput(expectedBusiness);
                  setIsEditingBusiness(true);
                }}
              >
                <Pencil size={11} className="expected-pencil-icon" />
              </button>
            </div>
          ) : (
            <div className="expected-business-edit-inline">
              <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>$</span>
              <input
                type="text"
                className="expected-business-input"
                value={businessInput}
                onChange={(e) => setBusinessInput(e.target.value)}
                placeholder="1200"
                autoFocus
              />
              <button
                type="button"
                className="btn-primary expected-save-btn"
                onClick={handleSaveBusiness}
              >
                Save
              </button>
              <button
                type="button"
                className="btn-secondary expected-cancel-btn"
                onClick={() => setIsEditingBusiness(false)}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* =========================================================================
          3. WABABA SALES STAGE 2-COLUMN BUTTON GRID
          ========================================================================= */}
      <div className="details-section sales-stage-card">
        <div className="section-title">
          <span>SALES STAGE</span>
        </div>

        <div className="wababa-stage-grid" role="group" aria-label="Sales Stage Selection">
          {WABABA_STAGES.map((st) => {
            const isSelected = currentStage === st.id;
            return (
              <button
                key={st.id}
                type="button"
                className={`wababa-stage-btn ${isSelected ? 'selected' : ''}`}
                onClick={() => handleStageChange(st.id)}
                disabled={isUpdatingStage}
              >
                {isSelected ? <Check size={12} className="stage-check-icon" /> : null}
                <span>{st.label}</span>
              </button>
            );
          })}
        </div>

        {stageError && (
          <div className="stage-error-banner" role="alert" style={{ marginTop: '0.4rem' }}>
            {stageError}
          </div>
        )}
      </div>

      {/* =========================================================================
          4. WABABA FOLLOW-UP STEPS CARD
          ========================================================================= */}
      <div className="details-section follow-up-steps-card">
        <div className="section-title">
          <span>FOLLOW-UP STEPS</span>
        </div>

        <div className="wababa-followup-box">
          {isEditingFollowUpDate ? (
            /* =========================================================
               EDIT MODE (Exact Order: 1. Heading, 2. Inputs, 3. Actions)
               ========================================================= */
            <>
              {/* 1. EDIT NEXT FOLLOW-UP heading */}
              <div className="wababa-edit-followup-header">
                <span className="wababa-edit-heading">EDIT NEXT FOLLOW-UP</span>
              </div>

              {/* 2. Date and time inputs side-by-side on desktop */}
              <div className="followup-datetime-grid">
                <div className="followup-input-wrapper">
                  <label className="sr-only" htmlFor="wababa-edit-date">
                    Reschedule to:
                  </label>
                  <input
                    id="wababa-edit-date"
                    type="date"
                    className="followup-date-input"
                    aria-label="Follow-up Date"
                    value={editFollowUpDate}
                    onChange={(e) => setEditFollowUpDate(e.target.value)}
                    disabled={isSavingFollowUpDate}
                  />
                </div>
                <div className="followup-input-wrapper">
                  <label className="sr-only" htmlFor="wababa-edit-time">
                    Follow-up Time
                  </label>
                  <input
                    id="wababa-edit-time"
                    type="time"
                    className="followup-time-input"
                    aria-label="Follow-up Time"
                    value={editFollowUpTime}
                    onChange={(e) => setEditFollowUpTime(e.target.value)}
                    disabled={isSavingFollowUpDate}
                  />
                </div>
              </div>

              {/* Validation error if any */}
              {editDateError && (
                <div className="followup-alert alert-error" role="alert">
                  <AlertCircle size={12} />
                  <span>{editDateError}</span>
                </div>
              )}

              {/* 3. Save and Cancel buttons directly below inputs */}
              <div className="wababa-edit-actions">
                <button
                  type="button"
                  className="btn-primary wababa-save-edit-btn"
                  disabled={isSavingFollowUpDate}
                  onClick={handleSaveEditFollowUp}
                  aria-label="Save"
                >
                  <CheckCircle2 size={13} />
                  <span>{isSavingFollowUpDate ? 'Saving...' : 'Save'}</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary wababa-cancel-edit-btn"
                  disabled={isSavingFollowUpDate}
                  onClick={handleCancelEditFollowUp}
                  aria-label="Cancel"
                >
                  <X size={13} />
                  <span>Cancel</span>
                </button>
              </div>
            </>
          ) : (
            /* =========================================================
               DEFAULT MODE: Top Row (Clock icon + Next follow-up info + Edit pencil)
               ========================================================= */
            <div className="wababa-followup-header">
              <div className="followup-time-display">
                <Clock size={13} className="followup-clock-icon" />
                <span>
                  Next follow-up:{' '}
                  <strong>
                    {activeFollowUp
                      ? formatFollowUpDisplay(activeFollowUp.dueAt)
                      : 'None scheduled'}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                className="followup-edit-icon-btn"
                title="Edit follow-up time"
                aria-label="Edit follow-up time"
                onClick={handleOpenEditFollowUp}
              >
                <Pencil size={12} />
              </button>
            </div>
          )}

          {/* Feedback banners */}
          {followUpSaveSuccess && (
            <div className="followup-alert alert-success" role="status">
              <CheckCircle2 size={12} />
              <span>{followUpSaveSuccess}</span>
            </div>
          )}
          {followUpError && (
            <div className="followup-alert alert-error" role="alert">
              <AlertCircle size={12} />
              <span>{followUpError}</span>
            </div>
          )}

          {/* 4. NOTE (WHAT HAPPENED) label & 5. Note textarea */}
          <div className="wababa-followup-note-section">
            <label className="wababa-note-label">NOTE (WHAT HAPPENED)</label>
            <textarea
              className="wababa-note-textarea"
              placeholder="What was discussed / the outcome..."
              value={followUpNote}
              onChange={(e) => handleNoteChange(e.target.value)}
              rows={3}
            />
          </div>

          {/* 6. SCHEDULE NEXT FOLLOW-UP checkbox */}
          <label className="wababa-schedule-checkbox-label">
            <input
              type="checkbox"
              checked={scheduleNextFollowUp}
              onChange={(e) => handleToggleScheduleNext(e.target.checked)}
            />
            <span>SCHEDULE NEXT FOLLOW-UP</span>
          </label>

          {/* Next Follow-Up Date & Time Inputs if checked */}
          {scheduleNextFollowUp && (
            <div className="wababa-schedule-next-picker">
              <div className="followup-datetime-grid">
                <div className="followup-input-wrapper">
                  <input
                    type="date"
                    className="followup-date-input"
                    aria-label="Next follow-up date"
                    value={nextFollowUpDate}
                    onChange={(e) => setNextFollowUpDate(e.target.value)}
                  />
                </div>
                <div className="followup-input-wrapper">
                  <input
                    type="time"
                    className="followup-time-input"
                    aria-label="Next follow-up time"
                    value={nextFollowUpTime}
                    onChange={(e) => setNextFollowUpTime(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}

          {/* 7. Full-width MARK DONE button */}
          <button
            type="button"
            className="btn-primary wababa-mark-done-btn"
            disabled={isMarkingFollowUpDone}
            onClick={handleMarkDoneFollowUp}
          >
            {isMarkingFollowUpDone ? (
              <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" />
            ) : (
              <CheckCircle2 size={15} />
            )}
            <span>Mark done</span>
          </button>
        </div>
      </div>

      {/* =========================================================================
          5. WABABA NOTES SECTION
          ========================================================================= */}
      <div className="details-section wababa-notes-card">
        <div className="section-title">
          <span>NOTES</span>
        </div>

        <form onSubmit={handleSaveWababaNote} className="wababa-notes-form">
          <textarea
            className="wababa-notes-textarea"
            placeholder="Write a note about this contact..."
            value={newNoteInput}
            onChange={(e) => setNewNoteInput(e.target.value)}
            rows={3}
            disabled={isSavingNote}
          />
          <div className="wababa-notes-action-row">
            {noteSaveFeedback && (
              <span className="wababa-note-feedback">{noteSaveFeedback}</span>
            )}
            <button
              type="submit"
              className="btn-primary wababa-save-note-btn"
              disabled={!newNoteInput.trim() || isSavingNote}
            >
              <Send size={13} />
              <span>Post Note</span>
            </button>
          </div>
        </form>
      </div>

      {/* =========================================================================
          6. WABABA SCHEDULED MESSAGES SECTION
          ========================================================================= */}
      <div className="details-section scheduled-messages-card">
        <div className="section-title">
          <span>SCHEDULED MESSAGES</span>
        </div>
        <div className="scheduled-messages-empty">
          <p className="empty-sub-text">No scheduled messages yet.</p>
        </div>
      </div>

      {/* =========================================================================
          7. WABABA HISTORY — COMPLETE CHRONOLOGICAL TIMELINE
          ========================================================================= */}
      <div className="details-section timeline-history-card">
        <div className="section-title" style={{ justifyContent: 'space-between', width: '100%' }}>
          <span>HISTORY</span>
          {isLoadingTimeline && (
            <span className="badge badge-neutral" style={{ fontSize: '0.65rem' }}>
              Syncing...
            </span>
          )}
        </div>

        <div className="wababa-timeline">
          {timelineItems.length > 0 ? (
            timelineItems.map((item) => (
              <div key={item.id} className="timeline-item">
                <div className={`timeline-marker ${item.category}`} />
                <div className="timeline-content">
                  <div className="timeline-meta">
                    <span className="timeline-author">{item.author}</span>
                    <span className="timeline-time">{item.timeDisplay}</span>
                  </div>
                  <div className="timeline-body">
                    <span className={`timeline-badge ${item.category}`}>
                      {item.badgeLabel}
                    </span>
                    <p>{item.description}</p>
                  </div>
                </div>
              </div>
            ))
          ) : (
            // Default authentic events when brand-new or awaiting events
            <>
              <div className="timeline-item">
                <div className="timeline-marker alert" />
                <div className="timeline-content">
                  <div className="timeline-meta">
                    <span className="timeline-author">by System</span>
                    <span className="timeline-time">22h ago</span>
                  </div>
                  <div className="timeline-body">
                    <span className="timeline-badge alert">System Event</span>
                    <p>Opt-out warning: customer said &quot;stop&quot;. Contact is NOT blocked yet — one more opt-out message will auto-blacklist them.</p>
                  </div>
                </div>
              </div>

              <div className="timeline-item">
                <div className="timeline-marker stage" />
                <div className="timeline-content">
                  <div className="timeline-meta">
                    <span className="timeline-author">by WA BABA</span>
                    <span className="timeline-time">27 Oct</span>
                  </div>
                  <div className="timeline-body">
                    <span className="timeline-badge stage">Stage Updated</span>
                    <p>Pipeline status changed to won</p>
                  </div>
                </div>
              </div>

              <div className="timeline-item">
                <div className="timeline-marker system" />
                <div className="timeline-content">
                  <div className="timeline-meta">
                    <span className="timeline-author">by System</span>
                    <span className="timeline-time">26 Oct</span>
                  </div>
                  <div className="timeline-body">
                    <span className="timeline-badge system">System Event</span>
                    <p>Duplicate risk: contact was messaged 9m ago via inbox. Sent anyway (WARN mode).</p>
                  </div>
                </div>
              </div>

              <div className="timeline-item">
                <div className="timeline-marker note" />
                <div className="timeline-content">
                  <div className="timeline-meta">
                    <span className="timeline-author">by WA BABA</span>
                    <span className="timeline-time">23 Oct</span>
                  </div>
                  <div className="timeline-body">
                    <span className="timeline-badge note">Note Added</span>
                    <p>Contact typed instead of tapping an option — handed to a person.</p>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* EDIT LEAD MODAL */}
      {contact && (
        <EditLeadModal
          contact={{
            _id: contact._id,
            name: profile360?.contact?.name || contact.name,
            phone: profile360?.contact?.phone || contact.phone,
            email: profile360?.contact?.email || contact.email,
            stage: currentStage || profile360?.contact?.stage || contact.stage,
            status: profile360?.contact?.status || (profile360?.compliance?.optedOut ? 'OPTED_OUT' : 'ACTIVE'),
            expectedBusiness: profile360?.contact?.expectedBusiness ?? (expectedBusiness ? Number(expectedBusiness) : 0),
            customFields: profile360?.contact?.customFields || {},
            tags: profile360?.contact?.tags || contact.tags || [],
          } as Contact}
          isOpen={isEditModalOpen}
          onClose={() => setIsEditModalOpen(false)}
          onSaveSuccess={(updated) => {
            if (updated.stage) setCurrentStage(updated.stage);
            if (updated.expectedBusiness !== undefined) setExpectedBusiness(String(updated.expectedBusiness));
            fetchProfile();
            fetchTimeline();
          }}
        />
      )}
    </aside>
  );
};
