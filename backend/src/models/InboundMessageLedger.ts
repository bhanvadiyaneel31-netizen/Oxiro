import mongoose, { Document, Schema, Types } from 'mongoose';

export type InboundLedgerStatus = 'CLAIMED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export interface IInboundMessageLedger extends Document {
  _id: Types.ObjectId;
  tenantId?: Types.ObjectId;
  provider: 'WHATSAPP';
  providerMessageId: string;
  conversationId?: Types.ObjectId;
  contactId?: Types.ObjectId;
  messageDocId?: Types.ObjectId;
  claimId?: string;
  leaseExpiresAt?: Date;
  status: InboundLedgerStatus;
  conversationUpdated: boolean;
  conversationUpdatedAt?: Date;
  messageCreated: boolean;
  messageCreatedAt?: Date;
  contactUpdated: boolean;
  contactUpdatedAt?: Date;
  downstreamCompleted: boolean;
  downstreamCompletedAt?: Date;
  attempts: number;
  error?: string;
  processedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const InboundMessageLedgerSchema = new Schema<IInboundMessageLedger>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      index: true,
    },
    provider: {
      type: String,
      enum: ['WHATSAPP'],
      default: 'WHATSAPP',
      required: true,
    },
    providerMessageId: {
      type: String,
      required: [true, 'providerMessageId is required'],
      trim: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      index: true,
    },
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'Contact',
      index: true,
    },
    messageDocId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
      index: true,
    },
    claimId: {
      type: String,
      trim: true,
    },
    leaseExpiresAt: {
      type: Date,
      index: true,
    },
    status: {
      type: String,
      enum: ['CLAIMED', 'PROCESSING', 'COMPLETED', 'FAILED'],
      default: 'CLAIMED',
      index: true,
    },
    conversationUpdated: {
      type: Boolean,
      default: false,
    },
    conversationUpdatedAt: {
      type: Date,
    },
    messageCreated: {
      type: Boolean,
      default: false,
    },
    messageCreatedAt: {
      type: Date,
    },
    contactUpdated: {
      type: Boolean,
      default: false,
    },
    contactUpdatedAt: {
      type: Date,
    },
    downstreamCompleted: {
      type: Boolean,
      default: false,
    },
    downstreamCompletedAt: {
      type: Date,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    error: {
      type: String,
    },
    processedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Unique compound index: strictly one ledger entry per provider message ID
InboundMessageLedgerSchema.index({ provider: 1, providerMessageId: 1 }, { unique: true });
InboundMessageLedgerSchema.index({ tenantId: 1, providerMessageId: 1 });
InboundMessageLedgerSchema.index({ conversationId: 1, createdAt: -1 });
InboundMessageLedgerSchema.index({ status: 1, updatedAt: -1 });

export const InboundMessageLedger =
  mongoose.models.InboundMessageLedger ||
  mongoose.model<IInboundMessageLedger>('InboundMessageLedger', InboundMessageLedgerSchema);

export default InboundMessageLedger;
