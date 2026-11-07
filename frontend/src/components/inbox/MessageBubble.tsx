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
  Image,
  ExternalLink,
  Phone,
} from 'lucide-react';

interface MessageBubbleProps {
  message: Message;
  onReply?: (message: Message) => void;
  onScrollToMessage?: (messageIdOrWamid: string) => void;
}

/**
 * WhatsApp inline text formatting parser (bold, italic, strikethrough, monospace inline code)
 */
const formatWhatsAppInline = (text: string): React.ReactNode[] => {
  const parts: React.ReactNode[] = [];
  const regex = /(`([^`\n]+)`)|(\*([^*\n]+)\*)|(~([^~\n]+)~)|(_([^_\n]+)_)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }

    if (match[1]) {
      // Monospace inline code
      parts.push(
        <code key={`code-${match.index}`} className="wa-inline-code">
          {match[2]}
        </code>
      );
    } else if (match[3]) {
      // Bold
      parts.push(
        <strong key={`bold-${match.index}`} className="wa-bold">
          {match[4]}
        </strong>
      );
    } else if (match[5]) {
      // Strikethrough
      parts.push(
        <del key={`strike-${match.index}`} className="wa-strike">
          {match[6]}
        </del>
      );
    } else if (match[7]) {
      // Italic
      parts.push(
        <em key={`italic-${match.index}`} className="wa-italic">
          {match[8]}
        </em>
      );
    }

    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts.length > 0 ? parts : [text];
};

/**
 * Renders WhatsApp formatted text including code blocks, bullet points, numbered lists, and inline styles.
 */
export const renderFormattedWhatsAppText = (rawText: string): React.ReactNode => {
  if (!rawText) return null;

  // If text contains no formatting tokens, return string as-is for maximum efficiency
  if (!/[`*_~•\n-]/.test(rawText) && !rawText.includes('```')) {
    return rawText;
  }

  // Handle multiline code blocks ```...```
  if (rawText.includes('```')) {
    const codeBlockRegex = /```([\s\S]*?)```/g;
    const blocks: React.ReactNode[] = [];
    let prevIndex = 0;
    let cbMatch: RegExpExecArray | null;

    while ((cbMatch = codeBlockRegex.exec(rawText)) !== null) {
      if (cbMatch.index > prevIndex) {
        blocks.push(
          <span key={`txt-${prevIndex}`}>
            {renderFormattedWhatsAppText(rawText.slice(prevIndex, cbMatch.index))}
          </span>
        );
      }
      blocks.push(
        <pre key={`cb-${cbMatch.index}`} className="wa-code-block">
          <code>{cbMatch[1]}</code>
        </pre>
      );
      prevIndex = codeBlockRegex.lastIndex;
    }

    if (prevIndex < rawText.length) {
      blocks.push(
        <span key={`txt-${prevIndex}`}>
          {renderFormattedWhatsAppText(rawText.slice(prevIndex))}
        </span>
      );
    }

    return blocks;
  }

  const lines = rawText.split('\n');
  return lines.map((line, lineIdx) => {
    const isLast = lineIdx === lines.length - 1;
    const trimmed = line.trimStart();
    const isBullet = trimmed.startsWith('• ') || trimmed.startsWith('- ');
    const isNumber = /^\d+\.\s/.test(trimmed);

    let contentNode: React.ReactNode;
    if (isBullet) {
      const bulletContent = trimmed.slice(2);
      contentNode = (
        <span className="wa-list-item bullet">
          <span className="wa-list-bullet">•</span>
          <span>{formatWhatsAppInline(bulletContent)}</span>
        </span>
      );
    } else if (isNumber) {
      const matchNum = trimmed.match(/^(\d+\.)\s(.*)$/);
      contentNode = (
        <span className="wa-list-item number">
          <span className="wa-list-num">{matchNum?.[1]}</span>
          <span>{formatWhatsAppInline(matchNum?.[2] || '')}</span>
        </span>
      );
    } else {
      contentNode = formatWhatsAppInline(line);
    }

    return (
      <React.Fragment key={lineIdx}>
        {contentNode}
        {!isLast && <br />}
      </React.Fragment>
    );
  });
};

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

  const extractInteractiveButtons = (): any[] => {
    if (message.content?.interactive?.action?.buttons) {
      return message.content.interactive.action.buttons;
    }
    if ((message.content?.template as any)?.buttons) {
      return (message.content?.template as any).buttons;
    }
    if ((message.content?.template as any)?.components) {
      const btnComponent = (message.content?.template as any).components.find(
        (c: any) => c.type === 'BUTTONS' || c.type === 'buttons'
      );
      if (btnComponent && (btnComponent.buttons || (btnComponent as any).parameters)) {
        return btnComponent.buttons || (btnComponent as any).parameters || [];
      }
    }
    if ((message as any).buttons) {
      return (message as any).buttons;
    }
    if ((message as any).interactiveButtons) {
      return (message as any).interactiveButtons;
    }
    return [];
  };

  const extractFooterText = (): string | null => {
    if (message.content?.interactive?.footer?.text) {
      return message.content.interactive.footer.text;
    }
    if ((message.content?.template as any)?.footer) {
      return (message.content?.template as any).footer;
    }
    if ((message.content?.template as any)?.components) {
      const footerComp = (message.content?.template as any).components.find(
        (c: any) => c.type === 'FOOTER' || c.type === 'footer'
      );
      if (footerComp?.text) {
        return footerComp.text;
      }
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
    const interactiveButtons = extractInteractiveButtons();
    const footerText = extractFooterText();

    if (message.type === 'TEMPLATE') {
      const templateBody = message.body || (message.content?.template?.name ? `[Template: ${message.content.template.name}]` : '[Template message]');

      return (
        <div className="message-template-render" data-testid="message-template-render">
          {message.content?.template?.headerImage?.link && (
            <div style={{ marginBottom: '0.35rem', borderRadius: '6px', overflow: 'hidden' }}>
              <img
                src={message.content.template.headerImage.link}
                alt="Template Header"
                style={{ width: '100%', maxHeight: '160px', objectFit: 'cover' }}
              />
            </div>
          )}
          {message.content?.template?.couponCode && (
            <div
              style={{
                display: 'inline-block',
                background: 'rgba(217, 119, 6, 0.2)',
                border: '1px solid #d97706',
                color: '#fbbf24',
                padding: '2px 8px',
                borderRadius: '4px',
                fontSize: '0.75rem',
                fontWeight: 600,
                marginBottom: '0.3rem',
              }}
            >
              🎟️ Offer Code: {message.content.template.couponCode}
            </div>
          )}
          {message.content?.template?.carouselCards && message.content.template.carouselCards.length > 0 && (
            <div
              style={{
                background: 'rgba(59, 130, 246, 0.15)',
                border: '1px solid #3b82f6',
                color: '#93c5fd',
                padding: '2px 8px',
                borderRadius: '4px',
                fontSize: '0.75rem',
                fontWeight: 600,
                marginBottom: '0.4rem',
                display: 'inline-block',
              }}
            >
              🎠 Carousel ({message.content.template.carouselCards.length} Cards)
            </div>
          )}
          <div className="message-text-body" style={{ whiteSpace: 'pre-wrap' }}>
            {renderFormattedWhatsAppText(templateBody)}
          </div>

          {/* Interactive Horizontal Carousel Cards Strip */}
          {message.content?.template?.carouselCards && message.content.template.carouselCards.length > 0 && (
            <div className="message-carousel-slider" data-testid="message-carousel-slider">
              {[...message.content.template.carouselCards]
                .sort((a, b) => (a.cardIndex ?? 0) - (b.cardIndex ?? 0))
                .map((card, cIdx) => {
                  const cardIndex = card.cardIndex ?? cIdx;
                  const cardImgUrl =
                    card.headerImage?.link ||
                    card.headerImage?.mediaUrl ||
                    card.headerImage?.url ||
                    card.mediaUrl ||
                    (card.headerImage?.mediaAssetId
                      ? `/api/templates/media/${card.headerImage.mediaAssetId}`
                      : undefined) ||
                    (card.headerImage?.id && /^[0-9a-fA-F]{24}$/.test(String(card.headerImage.id))
                      ? `/api/templates/media/${card.headerImage.id}`
                      : undefined);
                  const cardBody =
                    card.bodyText ||
                    card.text ||
                    (card.parameters && card.parameters.length > 0 ? card.parameters.join(' ') : '');
                  const cardButtons = card.buttons || [];

                  return (
                    <div
                      key={cardIndex}
                      className="message-carousel-card"
                      data-testid={`message-carousel-card-${cardIndex}`}
                    >
                      <div
                        className="message-carousel-card-media"
                        data-testid={`message-carousel-card-${cardIndex}-media`}
                      >
                        {cardImgUrl ? (
                          <img
                            src={cardImgUrl}
                            alt={`Card ${cIdx + 1}`}
                            className="message-carousel-card-img"
                            loading="lazy"
                            onError={(e) => {
                              const target = e.currentTarget;
                              target.style.display = 'none';
                              const parent = target.parentElement;
                              if (parent) {
                                parent.classList.add('media-fallback');
                              }
                            }}
                          />
                        ) : (
                          <div className="message-carousel-card-placeholder">
                            <Image size={22} style={{ color: '#94a3b8', marginBottom: 2 }} />
                            <span>Card {cIdx + 1}</span>
                          </div>
                        )}
                      </div>

                      {cardBody && (
                        <div className="message-carousel-card-body">
                          {renderFormattedWhatsAppText(cardBody)}
                        </div>
                      )}

                      {cardButtons.length > 0 && (
                        <div className="message-carousel-card-buttons">
                          {cardButtons.map((btn: any, bIdx: number) => {
                            const bText = btn.text || btn.reply?.title || btn.title || `Action ${bIdx + 1}`;
                            const isUrl = btn.type === 'URL' || !!btn.url;
                            const isPhone = btn.type === 'PHONE_NUMBER' || !!btn.phone_number || !!btn.phoneNumber;
                            const btnUrl = btn.url;
                            return (
                              <div
                                key={bIdx}
                                className={`message-carousel-card-btn ${isUrl ? 'is-url' : ''}`}
                                onClick={() => {
                                  if (isUrl && btnUrl) {
                                    window.open(btnUrl, '_blank', 'noopener,noreferrer');
                                  }
                                }}
                              >
                                {isUrl && <ExternalLink size={11} />}
                                {isPhone && <Phone size={11} />}
                                {!isUrl && !isPhone && <Reply size={11} />}
                                <span>{bText}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          )}

          {footerText && (
            <div className="template-footer-text">
              {footerText}
            </div>
          )}

          {interactiveButtons.length > 0 && (
            <div className="message-quick-replies-stack">
              {interactiveButtons.map((btn: any, idx: number) => {
                const title = btn.reply?.title || btn.text || btn.title || `Option ${idx + 1}`;
                return (
                  <div key={idx} className="quick-reply-bubble-item">
                    <span className="quick-reply-arrow">↳</span>
                    <span className="quick-reply-text">{title}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    }

    return (
      <>
        {renderMedia()}

        {captionText ? (
          <div className="message-text-body" style={{ marginTop: isMedia ? '0.25rem' : 0 }}>
            {renderFormattedWhatsAppText(captionText)}
          </div>
        ) : isMedia ? null : message.type === 'STICKER' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Sticker]</div>
        ) : message.type === 'LOCATION' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Location]</div>
        ) : message.type === 'CONTACT' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Contact card]</div>
        ) : message.type === 'INTERACTIVE' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.85 }}>[Interactive message]</div>
        ) : message.type === 'UNKNOWN' ? (
          <div style={{ fontStyle: 'italic', opacity: 0.75, display: 'flex', alignItems: 'center', gap: 4 }}>
            <FileQuestion size={14} /> [Unsupported message format]
          </div>
        ) : (
          <div><em>Empty message</em></div>
        )}

        {footerText && (
          <div className="template-footer-text">
            {footerText}
          </div>
        )}

        {/* Wababa-style WhatsApp Interactive Quick Reply Options */}
        {interactiveButtons.length > 0 && (
          <div className="message-quick-replies-stack">
            {interactiveButtons.map((btn: any, idx: number) => {
              const title = btn.reply?.title || btn.text || btn.title || `Option ${idx + 1}`;
              return (
                <div key={idx} className="quick-reply-bubble-item">
                  <span className="quick-reply-arrow">↳</span>
                  <span className="quick-reply-text">{title}</span>
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  };

  const hasCarousel = !!(message.content?.template?.carouselCards && message.content.template.carouselCards.length > 0);

  return (
    <div
      className={`message-bubble-wrapper ${isOutbound ? 'outbound' : 'inbound'} ${hasCarousel ? 'has-carousel' : ''}`}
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
