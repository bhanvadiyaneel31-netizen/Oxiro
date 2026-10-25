import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import type { Conversation, Message, SendHumanMessagePayload, Agent } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { MessageBubble } from './MessageBubble';
import { MessageComposer } from './MessageComposer';
import {
  MessageSquare,
  UserCheck,
  UserX,
  CheckCircle,
  RotateCcw,
  Phone,
  Shield,
  ChevronDown,
  Loader2,
  AlertCircle,
  Mail,
} from 'lucide-react';
import './ChatPanel.css';

interface ChatPanelProps {
  conversation: Conversation | null;
  messages: Message[];
  isLoadingMessages?: boolean;
  hasMoreMessages?: boolean;
  isLoadingOlderMessages?: boolean;
  olderMessagesError?: string | null;
  onLoadOlderMessages?: () => Promise<void> | void;
  onSendMessage: (payload: string | SendHumanMessagePayload) => Promise<void>;
  onSendMedia?: (formData: FormData) => Promise<void>;
  onAssignToMe?: () => Promise<void>;
  onAssignTeammate?: (agentId: string | null) => Promise<void>;
  onUnassign?: () => Promise<void>;
  onResolve?: () => Promise<void>;
  onReopen?: () => Promise<void>;
  onMarkUnread?: () => Promise<void>;
  agents?: Agent[];
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  conversation,
  messages,
  isLoadingMessages,
  hasMoreMessages = false,
  isLoadingOlderMessages = false,
  olderMessagesError = null,
  onLoadOlderMessages,
  onSendMessage,
  onSendMedia,
  onAssignToMe,
  onAssignTeammate,
  onUnassign,
  onResolve,
  onReopen,
  onMarkUnread,
  agents = [],
}) => {
  const { user } = useAuth();
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevScrollHeightRef = useRef<number | null>(null);
  const isPrependingRef = useRef<boolean>(false);
  const isInitialLoadRef = useRef<boolean>(true);
  const isNearBottomRef = useRef<boolean>(true);
  const prevConvIdRef = useRef<string | null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState<boolean>(false);
  const [isAssigning, setIsAssigning] = useState<boolean>(false);
  const [assignmentError, setAssignmentError] = useState<string | null>(null);
  const [isMarkingUnread, setIsMarkingUnread] = useState<boolean>(false);
  const [unreadFeedback, setUnreadFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [replyingToMessage, setReplyingToMessage] = useState<Message | null>(null);

  // When selected conversation switches, reset flags so initial messages snap to bottom
  useEffect(() => {
    if (conversation?._id !== prevConvIdRef.current) {
      prevConvIdRef.current = conversation?._id || null;
      isInitialLoadRef.current = true;
      isNearBottomRef.current = true;
      setShowJumpToBottom(false);
      prevScrollHeightRef.current = null;
      isPrependingRef.current = false;
      setIsAssigning(false);
      setAssignmentError(null);
      setIsMarkingUnread(false);
      setUnreadFeedback(null);
      setReplyingToMessage(null);
    }
  }, [conversation?._id]);

  // Handle scroll preservation on prepend vs snap-to-bottom on initial load or near-bottom arrival
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    if (isPrependingRef.current && prevScrollHeightRef.current !== null) {
      // Preserve viewport position when older messages are prepended
      const delta = container.scrollHeight - prevScrollHeightRef.current;
      container.scrollTop += delta;
      isPrependingRef.current = false;
      prevScrollHeightRef.current = null;
      return;
    }

    if (isInitialLoadRef.current) {
      container.scrollTop = container.scrollHeight;
      isInitialLoadRef.current = false;
      isNearBottomRef.current = true;
      setShowJumpToBottom(false);
      return;
    }

    // Auto-scroll to bottom on new inbound/outbound messages only if already near bottom
    if (isNearBottomRef.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages]);

  const handleScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const { scrollTop, scrollHeight, clientHeight } = container;
    const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
    const nearBottom = distanceFromBottom < 80;
    isNearBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);
  };

  const handleLoadOlder = async () => {
    if (isLoadingOlderMessages || !onLoadOlderMessages) return;
    if (scrollRef.current) {
      prevScrollHeightRef.current = scrollRef.current.scrollHeight;
      isPrependingRef.current = true;
    }
    try {
      await onLoadOlderMessages();
    } catch {
      isPrependingRef.current = false;
      prevScrollHeightRef.current = null;
    }
  };

  const handleScrollToMessage = (targetRef: string) => {
    if (!targetRef) return;
    let el = document.getElementById(`msg-${targetRef}`);
    if (!el) {
      el = document.querySelector(`[data-whatsapp-id="${targetRef}"]`);
    }
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('highlight-target-message');
      setTimeout(() => {
        el?.classList.remove('highlight-target-message');
      }, 1500);
    }
  };

  const scrollToBottom = () => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    isNearBottomRef.current = true;
    setShowJumpToBottom(false);
  };

  if (!conversation) {
    return (
      <div className="chat-panel">
        <div className="empty-chat-state">
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: '50%',
              backgroundColor: 'var(--bg-tertiary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--accent-wa)',
            }}
          >
            <MessageSquare size={28} />
          </div>
          <h3 style={{ color: 'var(--text-main)', fontSize: '1.1rem' }}>No conversation selected</h3>
          <p style={{ maxWidth: 320, fontSize: '0.85rem' }}>
            Choose a customer conversation from the left to start collaborating and responding in real time.
          </p>
        </div>
      </div>
    );
  }

  const contact = conversation.contactId;
  const contactName = contact?.name || 'Customer';
  const contactPhone = contact?.phone ? `+${contact.phone}` : '';
  const currentAgentId =
    conversation.assignedAgentId && typeof conversation.assignedAgentId === 'object'
      ? conversation.assignedAgentId._id
      : conversation.assignedAgentId || '';

  const isAssignedToMe = Boolean(
    conversation.assignedAgentId &&
      user?.id &&
      (typeof conversation.assignedAgentId === 'object'
        ? conversation.assignedAgentId._id === user.id ||
          (conversation.assignedAgentId as any).userId === user.id ||
          (user.email &&
            conversation.assignedAgentId.email?.toLowerCase() === user.email.toLowerCase())
        : conversation.assignedAgentId === user.id)
  );

  const isClosed = conversation.status === 'CLOSED';

  const handleAssignToMe = async () => {
    if (isAssigning) return;
    setIsAssigning(true);
    setAssignmentError(null);
    try {
      if (onAssignToMe) {
        await onAssignToMe();
      } else if (onAssignTeammate && user?.id) {
        await onAssignTeammate(user.id);
      }
    } catch (err: any) {
      setAssignmentError(err.message || 'Failed to assign conversation to me');
    } finally {
      setIsAssigning(false);
    }
  };

  const handleUnassign = async () => {
    if (isAssigning) return;
    setIsAssigning(true);
    setAssignmentError(null);
    try {
      if (onUnassign) {
        await onUnassign();
      } else if (onAssignTeammate) {
        await onAssignTeammate(null);
      }
    } catch (err: any) {
      setAssignmentError(err.message || 'Failed to unassign conversation');
    } finally {
      setIsAssigning(false);
    }
  };

  const handleSelectTeammate = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const selectedAgentId = e.target.value;
    if (!selectedAgentId || selectedAgentId === currentAgentId || isAssigning) return;
    setIsAssigning(true);
    setAssignmentError(null);
    try {
      if (onAssignTeammate) {
        await onAssignTeammate(selectedAgentId);
      }
    } catch (err: any) {
      setAssignmentError(err.message || 'Failed to assign conversation to teammate');
    } finally {
      setIsAssigning(false);
    }
  };

  const handleMarkUnread = async () => {
    if (isMarkingUnread) return;
    setIsMarkingUnread(true);
    setUnreadFeedback(null);
    try {
      if (onMarkUnread) {
        await onMarkUnread();
        setUnreadFeedback({ type: 'success', message: 'Conversation marked as unread' });
      }
    } catch (err: any) {
      setUnreadFeedback({ type: 'error', message: err.message || 'Failed to mark conversation as unread' });
    } finally {
      setIsMarkingUnread(false);
    }
  };

  return (
    <div className="chat-panel" aria-label="Conversation Thread">
      <div className="chat-header">
        <div className="chat-header-info">
          <div className="chat-contact-avatar">
            {contactName.charAt(0).toUpperCase()}
          </div>
          <div className="chat-contact-details">
            <span className="chat-contact-name">{contactName}</span>
            <span className="chat-contact-sub">
              {contactPhone && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                  <Phone size={12} /> {contactPhone}
                </span>
              )}
              <span className={`badge ${isClosed ? 'badge-neutral' : 'badge-success'}`}>
                {conversation.status}
              </span>
              {conversation.assignedAgentId ? (
                <span className="badge badge-info" title="Assigned Agent">
                  <Shield size={11} />{' '}
                  {typeof conversation.assignedAgentId === 'object'
                    ? conversation.assignedAgentId.displayName ||
                      conversation.assignedAgentId.name ||
                      conversation.assignedAgentId.email
                    : conversation.assignedAgentId}
                </span>
              ) : (
                <span className="badge badge-neutral" data-testid="unassigned-badge" title="Unassigned">
                  Unassigned
                </span>
              )}
            </span>
          </div>
        </div>

        <div className="chat-header-actions">
          {agents && agents.length > 0 && (
            <div className="teammate-assign-wrapper">
              <select
                id="teammate-assign-select"
                data-testid="teammate-assign-select"
                className="teammate-select"
                aria-label="Assign conversation to teammate"
                value={currentAgentId}
                disabled={isAssigning || isClosed}
                onChange={handleSelectTeammate}
              >
                <option value="" disabled={Boolean(currentAgentId)}>
                  {currentAgentId ? 'Reassign to...' : 'Assign to teammate...'}
                </option>
                {agents.map((ag) => (
                  <option key={ag._id} value={ag._id}>
                    {ag.displayName || ag.name || ag.email}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!isAssignedToMe && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="quick-assign-me-btn"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
              onClick={handleAssignToMe}
              disabled={isAssigning || isClosed}
              title="Assign this conversation to me"
            >
              {isAssigning ? <Loader2 size={14} className="animate-spin" /> : <UserCheck size={14} />}
              <span>Assign to Me</span>
            </button>
          )}

          {Boolean(conversation.assignedAgentId) && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="quick-unassign-btn"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
              onClick={handleUnassign}
              disabled={isAssigning || isClosed}
              title="Unassign conversation"
            >
              {isAssigning ? <Loader2 size={14} className="animate-spin" /> : <UserX size={14} />}
              <span>Unassign</span>
            </button>
          )}

          {/* Mark as Unread Action */}
          <button
            type="button"
            className="btn-secondary"
            data-testid="mark-unread-btn"
            style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
            onClick={handleMarkUnread}
            disabled={isMarkingUnread}
            title="Mark conversation as unread"
          >
            {isMarkingUnread ? <Loader2 size={14} className="animate-spin" /> : <Mail size={14} />}
            <span>Mark as Unread</span>
          </button>

          {isClosed ? (
            <button
              type="button"
              className="btn-secondary"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
              onClick={onReopen}
              title="Reopen conversation"
            >
              <RotateCcw size={14} />
              <span>Reopen</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
              onClick={onResolve}
              title="Resolve and close conversation"
            >
              <CheckCircle size={14} />
              <span>Resolve</span>
            </button>
          )}
        </div>
      </div>

      {unreadFeedback && (
        <div
          data-testid="unread-feedback-banner"
          style={{
            padding: '0.4rem 1rem',
            backgroundColor:
              unreadFeedback.type === 'success'
                ? 'rgba(34, 197, 94, 0.15)'
                : 'rgba(239, 68, 68, 0.15)',
            borderBottom: `1px solid ${
              unreadFeedback.type === 'success'
                ? 'rgba(34, 197, 94, 0.3)'
                : 'rgba(239, 68, 68, 0.3)'
            }`,
            color: unreadFeedback.type === 'success' ? '#86efac' : '#fca5a5',
            fontSize: '0.8rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          {unreadFeedback.type === 'success' ? <CheckCircle size={14} /> : <AlertCircle size={14} />}
          <span>{unreadFeedback.message}</span>
        </div>
      )}

      {assignmentError && (
        <div
          data-testid="assignment-error-banner"
          style={{
            padding: '0.4rem 1rem',
            backgroundColor: 'rgba(239, 68, 68, 0.15)',
            borderBottom: '1px solid rgba(239, 68, 68, 0.3)',
            color: '#fca5a5',
            fontSize: '0.8rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.4rem',
          }}
          role="alert"
        >
          <AlertCircle size={14} />
          <span>{assignmentError}</span>
        </div>
      )}

      <div className="messages-scroll-area" ref={scrollRef} onScroll={handleScroll}>
        {hasMoreMessages ? (
          <div className="messages-history-header">
            {isLoadingOlderMessages ? (
              <div className="history-loading-indicator" role="status" aria-live="polite">
                <span className="history-spinner" />
                <span>Loading older messages...</span>
              </div>
            ) : olderMessagesError ? (
              <div className="history-error-banner" role="alert">
                <span>{olderMessagesError}</span>
                <button
                  type="button"
                  className="btn-history-retry"
                  onClick={handleLoadOlder}
                  aria-label="Retry loading older messages"
                >
                  Retry
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn-load-older-messages"
                onClick={handleLoadOlder}
                aria-label="Load older messages"
              >
                Load older messages
              </button>
            )}
          </div>
        ) : messages.length > 0 && !isLoadingMessages ? (
          <div className="messages-history-start">
            <span>Beginning of conversation history</span>
          </div>
        ) : null}

        {isLoadingMessages ? (
          <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
            Loading message history...
          </div>
        ) : messages.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
            No messages yet in this conversation.
          </div>
        ) : (
          messages.map((msg) => (
            <MessageBubble
              key={msg._id}
              message={msg}
              onReply={(m) => setReplyingToMessage(m)}
              onScrollToMessage={handleScrollToMessage}
            />
          ))
        )}
      </div>

      {showJumpToBottom && (
        <button
          type="button"
          className="jump-to-latest-btn"
          onClick={scrollToBottom}
          aria-label="Jump to latest messages"
          title="Jump to latest messages"
        >
          <ChevronDown size={15} />
          <span>Jump to latest</span>
        </button>
      )}

      <MessageComposer
        conversation={conversation}
        onSendMessage={onSendMessage}
        onSendMedia={onSendMedia}
        isOptedOut={contact?.optedOut}
        disabled={isClosed}
        replyingToMessage={replyingToMessage}
        onCancelReply={() => setReplyingToMessage(null)}
      />
    </div>
  );
};
