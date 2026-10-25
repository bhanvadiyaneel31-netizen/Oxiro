import mongoose, { Document, Schema, Types } from 'mongoose';

export type ResponseSentiment = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'QUESTION';

export type ResponseIntent =
  | 'INTERESTED'
  | 'NOT_INTERESTED'
  | 'QUESTION'
  | 'SUPPORT'
  | 'OPT_OUT'
  | 'GENERAL';

export type ResponseStatus =
  | 'NEW'
  | 'ASSIGNED'
  | 'FOLLOW_UP_SCHEDULED'
  | 'HANDLED'
  | 'ARCHIVED';

export interface IResponse extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  contactId: Types.ObjectId;
  conversationId: Types.ObjectId;
  messageId: Types.ObjectId;
  providerMessageId?: string;
  campaignId?: Types.ObjectId | null;
  campaignRecipientId?: Types.ObjectId | null;
  campaignName?: string;
  contactPhone: string;
  contactName?: string;
  responseText: string;
  receivedAt: Date;
  sentiment: ResponseSentiment;
  intent: ResponseIntent;
  status: ResponseStatus;
  assignedAgentId?: Types.ObjectId | null;
  followUpId?: Types.ObjectId | null;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const ResponseSchema = new Schema<IResponse>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'Contact',
      required: [true, 'contactId is required'],
      index: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'conversationId is required'],
      index: true,
    },
    messageId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      required: [true, 'messageId is required'],
      index: true,
    },
    providerMessageId: {
      type: String,
      trim: true,
      index: true,
    },
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'Campaign',
      default: null,
      index: true,
    },
    campaignRecipientId: {
      type: Schema.Types.ObjectId,
      ref: 'CampaignRecipient',
      default: null,
    },
    campaignName: {
      type: String,
      trim: true,
    },
    contactPhone: {
      type: String,
      required: [true, 'contactPhone is required'],
      trim: true,
      index: true,
    },
    contactName: {
      type: String,
      trim: true,
    },
    responseText: {
      type: String,
      required: [true, 'responseText is required'],
      trim: true,
    },
    receivedAt: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
    sentiment: {
      type: String,
      enum: ['POSITIVE', 'NEUTRAL', 'NEGATIVE', 'QUESTION'],
      default: 'NEUTRAL',
      index: true,
    },
    intent: {
      type: String,
      enum: ['INTERESTED', 'NOT_INTERESTED', 'QUESTION', 'SUPPORT', 'OPT_OUT', 'GENERAL'],
      default: 'GENERAL',
      index: true,
    },
    status: {
      type: String,
      enum: ['NEW', 'ASSIGNED', 'FOLLOW_UP_SCHEDULED', 'HANDLED', 'ARCHIVED'],
      default: 'NEW',
      required: true,
      index: true,
    },
    assignedAgentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
      index: true,
    },
    followUpId: {
      type: Schema.Types.ObjectId,
      ref: 'FollowUp',
      default: null,
      index: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  }
);

// Compound unique index ensuring idempotency: exactly one Response record per inbound Message per tenant
ResponseSchema.index({ tenantId: 1, messageId: 1 }, { unique: true });

// Compound indexes for high-speed tenant dashboard filtering and query optimization
ResponseSchema.index({ tenantId: 1, createdAt: -1 });
ResponseSchema.index({ tenantId: 1, status: 1, receivedAt: -1 });
ResponseSchema.index({ tenantId: 1, campaignId: 1, receivedAt: -1 });
ResponseSchema.index({ tenantId: 1, intent: 1 });

export const Response =
  mongoose.models.Response || mongoose.model<IResponse>('Response', ResponseSchema);

export default Response;
