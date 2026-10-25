import { Types } from 'mongoose';
import { IMessage } from '../../models/Message';

export type CanonicalMessageType =
  | 'TEXT'
  | 'IMAGE'
  | 'VIDEO'
  | 'AUDIO'
  | 'DOCUMENT'
  | 'LOCATION'
  | 'CONTACT'
  | 'STICKER'
  | 'TEMPLATE'
  | 'INTERACTIVE'
  | 'UNKNOWN';

export type CanonicalDeliveryStatus =
  | 'PENDING'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'FAILED'
  | 'RECEIVED';

export interface CanonicalMessageMedia {
  mediaId?: string;
  mimeType?: string;
  filename?: string;
  sha256?: string;
  fileSize?: number;
}

export interface CanonicalQuotedMessage {
  _id?: string;
  whatsappMessageId?: string;
  body?: string;
  type?: CanonicalMessageType;
  direction?: 'INBOUND' | 'OUTBOUND';
  senderName?: string;
  mediaUrl?: string;
  unavailable?: boolean;
}

export interface CanonicalMessageDto {
  _id: string;
  tenantId: string;
  conversationId: string;
  whatsappMessageId?: string;
  direction: 'INBOUND' | 'OUTBOUND';
  type: CanonicalMessageType;
  body: string;
  mediaUrl?: string;
  caption?: string;
  media?: CanonicalMessageMedia;
  status: CanonicalDeliveryStatus;
  source?: 'HUMAN_AGENT' | 'BOT' | 'CAMPAIGN' | string;
  agentId?: string;
  context?: {
    messageId?: string;
    from?: string;
    forwarded?: boolean;
    frequentlyForwarded?: boolean;
  };
  replyToMessageId?: string;
  quotedMessage?: CanonicalQuotedMessage;
  createdAt: string;
  updatedAt: string;
}

/**
 * Maps a raw MongoDB Message document or object into the canonical API message DTO.
 * Guarantees consistent property mapping across list APIs, send endpoints, and SSE events.
 */
export function serializeMessage(doc: any, resolvedQuoted?: any): CanonicalMessageDto {
  if (!doc) {
    throw new Error('Cannot serialize null or undefined message document');
  }

  const raw = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const content = raw.content || {};
  const provider = raw.provider || {};

  // 1. Text / Body mapping:
  // Primary source: content.text. Secondary source: content.caption.
  // For non-text without text/caption, defaults to empty string so the UI can render media/type badges.
  const body = typeof content.text === 'string' && content.text.trim() !== ''
    ? content.text
    : (typeof content.caption === 'string' && content.caption.trim() !== ''
        ? content.caption
        : (typeof raw.body === 'string' ? raw.body : ''));

  // 2. Media URL and metadata mapping:
  const rawMedia = content.media || raw.media || {};
  let mediaUrl = content.mediaUrl || raw.mediaUrl || undefined;
  if (!mediaUrl && rawMedia.mediaId && raw.conversationId && raw._id) {
    mediaUrl = `/api/inbox/conversations/${raw.conversationId}/messages/${raw._id}/media`;
  }
  const caption = content.caption || raw.caption || undefined;

  const media: CanonicalMessageMedia | undefined =
    rawMedia.mediaId || rawMedia.mimeType || rawMedia.filename
      ? {
          mediaId: rawMedia.mediaId,
          mimeType: rawMedia.mimeType,
          filename: rawMedia.filename,
          sha256: rawMedia.sha256,
          fileSize: rawMedia.fileSize,
        }
      : undefined;

  // 3. Provider status mapping:
  let status: CanonicalDeliveryStatus = 'RECEIVED';
  if (raw.direction === 'OUTBOUND') {
    const rawStatus = String(provider.status || raw.status || '').toUpperCase();
    if (rawStatus === 'READ') {
      status = 'READ';
    } else if (rawStatus === 'DELIVERED') {
      status = 'DELIVERED';
    } else if (rawStatus === 'SENT') {
      status = 'SENT';
    } else if (rawStatus === 'FAILED') {
      status = 'FAILED';
    } else if (rawStatus === 'PENDING') {
      status = 'PENDING';
    } else {
      status = 'SENT';
    }
  } else {
    status = 'RECEIVED';
  }

  // 4. Provider messageId mapping:
  const whatsappMessageId = provider.messageId || raw.whatsappMessageId || undefined;

  // 5. Agent attribution:
  const agentId = raw.agentId ? String(raw.agentId) : undefined;

  // 6. Quoted message & context resolution:
  let quotedMessage: CanonicalQuotedMessage | undefined;
  const rawContext = raw.context;
  const rawReplyToId = raw.replyToMessageId;

  if (resolvedQuoted) {
    const qRaw = typeof resolvedQuoted.toObject === 'function' ? resolvedQuoted.toObject() : resolvedQuoted;
    const qContent = qRaw.content || {};
    const qBody =
      typeof qContent.text === 'string' && qContent.text.trim() !== ''
        ? qContent.text
        : (typeof qContent.caption === 'string' && qContent.caption.trim() !== ''
            ? qContent.caption
            : (typeof qRaw.body === 'string' ? qRaw.body : ''));

    let qMediaUrl = qContent.mediaUrl || qRaw.mediaUrl || undefined;
    const qRawMedia = qContent.media || qRaw.media || {};
    if (!qMediaUrl && qRawMedia.mediaId && qRaw.conversationId && qRaw._id) {
      qMediaUrl = `/api/inbox/conversations/${qRaw.conversationId}/messages/${qRaw._id}/media`;
    }

    const isQOutbound = qRaw.direction === 'OUTBOUND';
    const senderName = isQOutbound
      ? (qRaw.source === 'BOT' ? 'Bot' : 'Agent')
      : 'Customer';

    quotedMessage = {
      _id: qRaw._id ? String(qRaw._id) : undefined,
      whatsappMessageId:
        qRaw.provider?.messageId ||
        qRaw.whatsappMessageId ||
        (rawContext ? rawContext.messageId : undefined),
      body: qBody || (qRaw.type ? `[${qRaw.type}]` : ''),
      type: (qRaw.type as CanonicalMessageType) || 'TEXT',
      direction: isQOutbound ? 'OUTBOUND' : 'INBOUND',
      senderName,
      mediaUrl: qMediaUrl,
      unavailable: false,
    };
  } else if (raw.quotedMessage) {
    quotedMessage = raw.quotedMessage;
  } else if (rawContext?.messageId || rawReplyToId) {
    quotedMessage = {
      _id: rawReplyToId ? String(rawReplyToId) : undefined,
      whatsappMessageId: rawContext?.messageId,
      body: 'Original message unavailable',
      unavailable: true,
    };
  }

  const context =
    rawContext?.messageId || rawContext?.from
      ? {
          messageId: rawContext.messageId,
          from: rawContext.from,
          forwarded: rawContext.forwarded,
          frequentlyForwarded: rawContext.frequentlyForwarded,
        }
      : undefined;

  // 7. Timestamps:
  const createdAt = raw.createdAt
    ? new Date(raw.createdAt).toISOString()
    : new Date().toISOString();
  const updatedAt = raw.updatedAt
    ? new Date(raw.updatedAt).toISOString()
    : createdAt;

  return {
    _id: String(raw._id),
    tenantId: String(raw.tenantId),
    conversationId: String(raw.conversationId),
    whatsappMessageId,
    direction: raw.direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
    type: (raw.type as CanonicalMessageType) || 'TEXT',
    body,
    mediaUrl,
    caption,
    media,
    status,
    source: raw.source,
    agentId,
    context,
    replyToMessageId: rawReplyToId ? String(rawReplyToId) : undefined,
    quotedMessage,
    createdAt,
    updatedAt,
  };
}
