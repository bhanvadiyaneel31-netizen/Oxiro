import React from 'react';
import type { Message } from '../../types';
import { Check, CheckCheck, Clock, AlertCircle } from 'lucide-react';

interface MessageBubbleProps {
  message: Message;
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({ message }) => {
  const isOutbound = message.direction === 'OUTBOUND';

  const formatTime = (dateStr: string) => {
    try {
      const d = new Date(dateStr);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const renderStatus = () => {
    if (!isOutbound) return null;

    switch (message.status) {
      case 'PENDING':
        return (
          <span title="Sending...">
            <Clock size={12} className="status-icon pending" />
          </span>
        );
      case 'SENT':
        return (
          <span title="Sent to WhatsApp Cloud API">
            <Check size={13} className="status-icon sent" />
          </span>
        );
      case 'DELIVERED':
        return (
          <span title="Delivered to customer phone">
            <CheckCheck size={14} className="status-icon delivered" />
          </span>
        );
      case 'READ':
        return (
          <span title="Read by customer">
            <CheckCheck size={14} className="status-icon read" />
          </span>
        );
      case 'FAILED':
        return (
          <span title="Send failed">
            <AlertCircle size={13} className="status-icon failed" style={{ color: '#ef4444' }} />
          </span>
        );
      default:
        return (
          <span>
            <Check size={13} className="status-icon" />
          </span>
        );
    }
  };

  return (
    <div className={`message-bubble-wrapper ${isOutbound ? 'outbound' : 'inbound'}`}>
      <div className={`message-bubble ${isOutbound ? 'outbound' : 'inbound'}`}>
        {message.type === 'IMAGE' && message.mediaUrl && (
          <div style={{ marginBottom: '0.4rem', borderRadius: '4px', overflow: 'hidden' }}>
            <img src={message.mediaUrl} alt="Media attachment" style={{ maxWidth: '100%', display: 'block' }} />
          </div>
        )}
        <div>{message.body || <em>Empty message</em>}</div>
        <div className="message-meta">
          <span>{formatTime(message.createdAt)}</span>
          {renderStatus()}
        </div>
      </div>
    </div>
  );
};
