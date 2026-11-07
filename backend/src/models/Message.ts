import mongoose, { Document, Schema, Types } from 'mongoose';

export type MessageDirection = 'INBOUND' | 'OUTBOUND';

export type MessageType =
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

export interface IMessageMedia {
  mediaId?: string;
  mimeType?: string;
  filename?: string;
  sha256?: string;
  uploadedAt?: Date;
  uploadProvenance?: 'OXIRIO_OUTBOUND_UPLOAD' | 'INBOUND_CUSTOMER_MEDIA';
}

export interface IMessageLocation {
  latitude?: number;
  longitude?: number;
  name?: string;
  address?: string;
}

export interface IMessageTemplateInfo {
  templateId?: Types.ObjectId;
  name?: string;
  language?: string;
  parameters?: string[];
  headerImage?: {
    link?: string;
    id?: string;
  };
  carouselCards?: any[];
  limitedTimeOffer?: {
    expirationTimeMs?: number;
  };
  buttons?: any[];
}

export interface IMessageInteractiveInfo {
  type?: string;
  header?: string;
  body?: string;
  footer?: string;
  buttons?: Array<{ id: string; title: string }>;
  buttonReply?: { id: string; title: string };
  listReply?: { id: string; title: string; description?: string };
}

export interface IMessageContent {
  text?: string;
  mediaUrl?: string;
  caption?: string;
  media?: IMessageMedia;
  location?: IMessageLocation;
  contacts?: unknown[];
  template?: IMessageTemplateInfo;
  interactive?: IMessageInteractiveInfo;
}

export interface IMessageProviderError {
  code?: number;
  title?: string;
  message?: string;
  details?: string;
}

export interface IMessageProvider {
  name?: string;
  messageId?: string;
  status?: string;
  timestamp?: Date;
  statusTimestamp?: Date;
  error?: IMessageProviderError;
}

export interface IMessageContext {
  messageId?: string;
  from?: string;
  forwarded?: boolean;
  frequentlyForwarded?: boolean;
}

export interface IMessage extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  conversationId: Types.ObjectId;
  contactId: Types.ObjectId;
  whatsappNumberId: Types.ObjectId;
  campaignId?: Types.ObjectId;
  direction: MessageDirection;
  type: MessageType;
  content: IMessageContent;
  provider: IMessageProvider;
  context?: IMessageContext;
  replyToMessageId?: Types.ObjectId;
  idempotencyKey?: string;
  source?: string;
  agentId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const MessageMediaSchema = new Schema<IMessageMedia>(
  {
    mediaId: { type: String, trim: true },
    mimeType: { type: String, trim: true },
    filename: { type: String, trim: true },
    sha256: { type: String, trim: true },
    uploadedAt: { type: Date },
    uploadProvenance: { type: String, trim: true },
  },
  { _id: false }
);

const MessageLocationSchema = new Schema<IMessageLocation>(
  {
    latitude: { type: Number },
    longitude: { type: Number },
    name: { type: String, trim: true },
    address: { type: String, trim: true },
  },
  { _id: false }
);

const MessageTemplateSchema = new Schema<IMessageTemplateInfo>(
  {
    templateId: { type: Schema.Types.ObjectId, ref: 'Template' },
    name: { type: String, trim: true },
    language: { type: String, trim: true },
    parameters: { type: [String], default: undefined },
    headerImage: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    carouselCards: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    limitedTimeOffer: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    buttons: {
      type: [Schema.Types.Mixed],
      default: undefined,
    },
  },
  { _id: false }
);

const MessageContentSchema = new Schema<IMessageContent>(
  {
    text: { type: String },
    mediaUrl: { type: String },
    caption: { type: String },
    media: { type: MessageMediaSchema },
    location: { type: MessageLocationSchema },
    contacts: { type: [Schema.Types.Mixed], default: undefined },
    template: { type: MessageTemplateSchema },
    interactive: { type: Schema.Types.Mixed, default: undefined },
  },
  { _id: false }
);

const MessageProviderErrorSchema = new Schema<IMessageProviderError>(
  {
    code: { type: Number },
    title: { type: String, trim: true },
    message: { type: String, trim: true },
    details: { type: String, trim: true },
  },
  { _id: false }
);

const MessageProviderSchema = new Schema<IMessageProvider>(
  {
    name: { type: String, default: 'WHATSAPP', trim: true },
    messageId: { type: String, trim: true },
    status: { type: String, trim: true },
    timestamp: { type: Date },
    statusTimestamp: { type: Date },
    error: { type: MessageProviderErrorSchema },
  },
  { _id: false }
);

const MessageContextSchema = new Schema<IMessageContext>(
  {
    messageId: { type: String, trim: true },
    from: { type: String, trim: true },
    forwarded: { type: Boolean },
    frequentlyForwarded: { type: Boolean },
  },
  { _id: false }
);

const MessageSchema = new Schema<IMessage>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'conversationId is required'],
      index: true,
    },
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'Contact',
      required: [true, 'contactId is required'],
      index: true,
    },
    whatsappNumberId: {
      type: Schema.Types.ObjectId,
      ref: 'WhatsAppNumber',
      required: [true, 'whatsappNumberId is required'],
      index: true,
    },
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'Campaign',
      index: true,
      sparse: true,
    },
    direction: {
      type: String,
      enum: ['INBOUND', 'OUTBOUND'],
      required: [true, 'Message direction is required'],
    },
    type: {
      type: String,
      enum: [
        'TEXT',
        'IMAGE',
        'VIDEO',
        'AUDIO',
        'DOCUMENT',
        'LOCATION',
        'CONTACT',
        'STICKER',
        'TEMPLATE',
        'INTERACTIVE',
        'UNKNOWN',
      ],
      default: 'TEXT',
      required: true,
    },
    content: {
      type: MessageContentSchema,
      default: () => ({}),
    },
    provider: {
      type: MessageProviderSchema,
      default: () => ({}),
    },
    context: {
      type: MessageContextSchema,
      default: undefined,
    },
    replyToMessageId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      sparse: true,
    },
    idempotencyKey: {
      type: String,
      trim: true,
      index: true,
      sparse: true,
    },
    source: {
      type: String,
      trim: true,
    },
    agentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      sparse: true,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for conversation history & provider idempotency
MessageSchema.index({ tenantId: 1, conversationId: 1, createdAt: 1 });
MessageSchema.index({ tenantId: 1, conversationId: 1, direction: 1, createdAt: -1 });
MessageSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
MessageSchema.index({ tenantId: 1, 'provider.messageId': 1 });
MessageSchema.index({ 'provider.messageId': 1 }, { unique: true, sparse: true });
MessageSchema.index(
  { tenantId: 1, 'provider.name': 1, 'provider.messageId': 1 },
  { unique: true, sparse: true }
);
MessageSchema.index({ tenantId: 1, 'context.messageId': 1 }, { sparse: true });
MessageSchema.index({ tenantId: 1, conversationId: 1, replyToMessageId: 1 }, { sparse: true });
MessageSchema.index({ tenantId: 1, idempotencyKey: 1 }, { sparse: true });
MessageSchema.index({ tenantId: 1, campaignId: 1, createdAt: -1 }, { sparse: true });
MessageSchema.index({ tenantId: 1, createdAt: -1 });

export const Message =
  mongoose.models.Message || mongoose.model<IMessage>('Message', MessageSchema);
export default Message;
