import React, { useEffect, useRef } from 'react';
import type { Conversation, Message } from '../../types';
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
} from 'lucide-react';
import './ChatPanel.css';

interface ChatPanelProps {
  conversation: Conversation | null;
  messages: Message[];
  isLoadingMessages: boolean;
  onSendMessage: (text: string) => Promise<void>;
  onAssignToMe: () => Promise<void>;
  onUnassign: () => Promise<void>;
  onResolve: () => Promise<void>;
  onReopen: () => Promise<void>;
}

export const ChatPanel: React.FC<ChatPanelProps> = ({
  conversation,
  messages,
  isLoadingMessages,
  onSendMessage,
  onAssignToMe,
  onUnassign,
  onResolve,
  onReopen,
}) => {
  const { user } = useAuth();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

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
  const isAssignedToMe =
    conversation.assignedAgentId &&
    (typeof conversation.assignedAgentId === 'object'
      ? conversation.assignedAgentId._id === user?.id
      : conversation.assignedAgentId === user?.id);

  const isClosed = conversation.status === 'CLOSED';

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
              {conversation.assignedAgentId && (
                <span className="badge badge-info" title="Assigned Agent">
                  <Shield size={11} />{' '}
                  {typeof conversation.assignedAgentId === 'object'
                    ? conversation.assignedAgentId.displayName
                    : 'Assigned'}
                </span>
              )}
            </span>
          </div>
        </div>

        <div className="chat-header-actions">
          {isAssignedToMe ? (
            <button
              type="button"
              className="btn-secondary"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
              onClick={onUnassign}
              title="Unassign conversation"
            >
              <UserX size={14} />
              <span>Unassign</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn-secondary"
              style={{ fontSize: '0.8rem', padding: '0.4rem 0.75rem' }}
              onClick={onAssignToMe}
              title="Assign this conversation to me"
            >
              <UserCheck size={14} />
              <span>Assign to Me</span>
            </button>
          )}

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

      <div className="messages-scroll-area" ref={scrollRef}>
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
            <MessageBubble key={msg._id} message={msg} />
          ))
        )}
      </div>

      <MessageComposer
        onSendMessage={onSendMessage}
        isOptedOut={contact?.optedOut}
        disabled={isClosed}
      />
    </div>
  );
};
