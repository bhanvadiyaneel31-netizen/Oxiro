import React, { useState } from 'react';
import type { Message } from '../../types';
import {
  Check,
  CheckCheck,
  Clock,
  AlertCircle,
  FileText,
  Download,
  FileQuestion,
  Reply,
} from 'lucide-react';

interface MessageBubbleProps {
  message: Message;
  onReply?: (message: Message) => void;
  onScrollToMessage?: (messageIdOrWamid: string) => void;
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  onReply,
  onScrollToMessage,
}) => {
  const isOutbound = message.direction === 'OUTBOUND';
  const [mediaError, setMediaError] = useState(false);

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

    switch (message.status?.toUpperCase()) {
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
      case 'ACCEPTED':
        return (
          <span title="Accepted by WhatsApp">
            <Check size={13} className="status-icon accepted" />
          </span>
        );
      case 'UNCERTAIN':
        return (
          <span title="Delivery outcome uncertain">
            <AlertCircle size={13} className="status-icon uncertain" style={{ color: '#f59e0b' }} />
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

  const renderQuotedPreview = () => {
    const quoted = message.quotedMessage;
    if (!quoted && !message.context?.messageId) return null;

    const isUnavailable =
      quoted?.unavailable ||
      (!quoted?.body && !quoted?.type && !quoted?.mediaUrl);
    const targetRef =
      quoted?._id || quoted?.whatsappMessageId || message.context?.messageId;

    const handleClick = () => {
      if (targetRef && onScrollToMessage) {
        onScrollToMessage(targetRef);
      }
    };

    if (isUnavailable) {
      return (
        <div
          className="bubble-quoted-preview unavailable"
          data-testid="bubble-quoted-preview"
          onClick={handleClick}
          role="button"
          tabIndex={0}
          title="Referenced message unavailable"
        >
          <div className="quoted-border-stripe" />
          <div className="quoted-content">
            <span className="quoted-sender">Original message</span>
            <span className="quoted-snippet unavailable-text">Original message unavailable</span>
          </div>
        </div>
      );
    }

    const sender =
      quoted?.senderName ||
      (quoted?.direction === 'OUTBOUND' ? 'You' : 'Customer');
    const snippet =
      quoted?.body || (quoted?.type ? `[${quoted.type}]` : 'Message');

    return (
      <div
        className="bubble-quoted-preview"
        data-testid="bubble-quoted-preview"
        onClick={handleClick}
        role="button"
        tabIndex={0}
        title={`Replying to ${sender}: ${snippet}`}
      >
        <div className="quoted-border-stripe" />
        <div className="quoted-content">
          <span className="quoted-sender">{sender}</span>
          <span className="quoted-snippet">{snippet}</span>
        </div>
        {quoted?.mediaUrl && (
          <div className="quoted-thumbnail">
            <img src={quoted.mediaUrl} alt="" className="quoted-thumb-img" />
          </div>
        )}
      </div>
    );
  };

  const renderMedia = () => {
    const isImage = message.type === 'IMAGE';
    const isVideo = message.type === 'VIDEO';
    const isAudio = message.type === 'AUDIO';
    const isDoc = message.type === 'DOCUMENT';

    if (!isImage && !isVideo && !isAudio && !isDoc) {
      return null;
    }

    if (mediaError || !message.mediaUrl) {
      // If document, we can still render the document card with filename even if URL is not yet streamable
      if (isDoc) {
        const docName = message.media?.filename || message.caption || 'Document';
        const docSub = message.media?.mimeType ? message.media.mimeType.split('/')[1]?.toUpperCase() : 'PDF';
        return (
          <div className="document-attachment-card" data-testid="document-attachment-card">
            <div className="document-icon-wrapper">
              <FileText size={20} />
            </div>
            <div className="document-info">
              <span className="document-name" title={docName}>{docName}</span>
              <span className="document-sub">{docSub}</span>
            </div>
            {message.mediaUrl && (
              <a
                href={message.mediaUrl}
                download={docName}
                target="_blank"
                rel="noopener noreferrer"
                className="document-download-btn"
                title="Download document"
                aria-label={`Download ${docName}`}
              >
                <Download size={15} />
              </a>
            )}
          </div>
        );
      }

      return (
        <div className="media-unavailable-card" role="status" data-testid="media-unavailable-fallback">
          <AlertCircle size={15} style={{ flexShrink: 0 }} />
          <span>Media attachment unavailable</span>
        </div>
      );
    }

    if (isImage) {
      return (
        <div className="message-media-container" data-testid="message-image-container">
          <img
            src={message.mediaUrl}
            alt={message.caption || 'Image attachment'}
            className="message-image"
            loading="lazy"
            onError={() => setMediaError(true)}
            onClick={() => {
              if (message.mediaUrl) {
                window.open(message.mediaUrl, '_blank', 'noopener,noreferrer');
              }
            }}
          />
        </div>
      );
    }

    if (isVideo) {
      return (
        <div className="message-media-container" data-testid="message-video-container">
          <video
            src={message.mediaUrl}
            controls
            preload="metadata"
            className="message-video"
            onError={() => setMediaError(true)}
          />
        </div>
      );
    }

    if (isAudio) {
      return (
        <div className="message-media-container" data-testid="message-audio-container">
          <audio
            src={message.mediaUrl}
            controls
            preload="metadata"
            className="message-audio"
            onError={() => setMediaError(true)}
          />
        </div>
      );
    }

    if (isDoc) {
      const docName = message.media?.filename || message.caption || 'Document';
      const docSub = message.media?.mimeType ? message.media.mimeType.split('/')[1]?.toUpperCase() : 'PDF';
      return (
        <div className="document-attachment-card" data-testid="document-attachment-card">
          <div className="document-icon-wrapper">
            <FileText size={20} />
          </div>
          <div className="document-info">
            <span className="document-name" title={docName}>{docName}</span>
            <span className="document-sub">{docSub}</span>
          </div>
          <a
            href={message.mediaUrl}
            download={docName}
            target="_blank"
            rel="noopener noreferrer"
            className="document-download-btn"
            title="Download document"
            aria-label={`Download ${docName}`}
          >
            <Download size={15} />
          </a>
        </div>
      );
    }

    return null;
  };

  const renderContent = () => {
    const isImage = message.type === 'IMAGE';
    const isVideo = message.type === 'VIDEO';
    const isAudio = message.type === 'AUDIO';
    const isDoc = message.type === 'DOCUMENT';
    const isMedia = isImage || isVideo || isAudio || isDoc;

    // Display text/caption
    // Note: If message.body is a synthetic placeholder like "[Document attachment]" and we're rendering media, suppress it
    const isSyntheticPlaceholder =
      message.body === '[Document attachment]' ||
      message.body === '[Voice note]' ||
      message.body === '[Video message]' ||
      message.body === '[Media attachment]';

    const captionText = message.caption || (!isSyntheticPlaceholder ? message.body : undefined);

    return (
      <>
        {renderMedia()}

        {captionText ? (
          <div className="message-text-body" style={{ marginTop: isMedia ? '0.25rem' : 0 }}>
            {captionText}
          </div>
        ) : isMedia ? null : message.type === 'STICKER' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Sticker]</div>
        ) : message.type === 'LOCATION' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Location]</div>
        ) : message.type === 'CONTACT' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Contact card]</div>
        ) : message.type === 'TEMPLATE' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>{message.body || '[Template message]'}</div>
        ) : message.type === 'INTERACTIVE' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Interactive message]</div>
        ) : message.type === 'UNKNOWN' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.75, display: 'flex', alignItems: 'center', gap: 4 }}>
            <FileQuestion size={14} /> [Unsupported message format]
          </div>
        ) : (
          <div><em>Empty message</em></div>
        )}
      </>
    );
  };

  return (
    <div
      className={`message-bubble-wrapper ${isOutbound ? 'outbound' : 'inbound'}`}
      data-testid="message-bubble-wrapper"
      id={`msg-${message._id}`}
      data-msg-id={message._id}
      data-whatsapp-id={message.whatsappMessageId || ''}
    >
      <div className={`message-bubble ${isOutbound ? 'outbound' : 'inbound'}`} data-testid="message-bubble">
        {renderQuotedPreview()}
        {renderContent()}
        <div className="message-meta">
          <span>{formatTime(message.createdAt)}</span>
          {renderStatus()}
        </div>
      </div>
      {onReply && (
        <button
          type="button"
          className="message-reply-btn"
          data-testid="message-reply-btn"
          aria-label="Reply to message"
          title="Reply"
          onClick={() => onReply(message)}
        >
          <Reply size={14} />
        </button>
      )}
    </div>
  );
};
