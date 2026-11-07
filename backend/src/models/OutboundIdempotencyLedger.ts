import mongoose, { Document, Schema, Types } from 'mongoose';

export type OutboundIdempotencyStatus =
  | 'PROCESSING'
  | 'DISPATCHING'
  | 'UNCERTAIN'
  | 'COMPLETED'
  | 'FAILED';

export interface IOutboundIdempotencyLedger extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  idempotencyKey: string;
  requestFingerprint: string;
  conversationId: Types.ObjectId;
  agentId?: Types.ObjectId;
  status: OutboundIdempotencyStatus;
  claimId: string;
  leaseExpiresAt: Date;
  dispatchAttemptedAt?: Date;
  reconciledAt?: Date;
  reconciliationSource?: string;
  providerMediaId?: string;
  whatsappNumberId?: Types.ObjectId;
  mediaUploadedAt?: Date;
  uploadProvenance?: string;
  messageId?: string;
  internalMessageId?: Types.ObjectId;
  responsePayload?: Record<string, unknown>;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

const OutboundIdempotencyLedgerSchema = new Schema<IOutboundIdempotencyLedger>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: [true, 'idempotencyKey is required'],
      trim: true,
    },
    requestFingerprint: {
      type: String,
      required: [true, 'requestFingerprint is required'],
      trim: true,
      index: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    agentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
    },
    status: {
      type: String,
      enum: ['PROCESSING', 'DISPATCHING', 'UNCERTAIN', 'COMPLETED', 'FAILED'],
      default: 'PROCESSING',
      required: true,
      index: true,
    },
    claimId: {
      type: String,
      required: true,
      trim: true,
    },
    leaseExpiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    dispatchAttemptedAt: {
      type: Date,
    },
    reconciledAt: {
      type: Date,
    },
    reconciliationSource: {
      type: String,
      trim: true,
    },
    providerMediaId: {
      type: String,
      trim: true,
    },
    whatsappNumberId: {
      type: Schema.Types.ObjectId,
      ref: 'WhatsAppNumber',
      index: true,
    },
    mediaUploadedAt: {
      type: Date,
    },
    uploadProvenance: {
      type: String,
      trim: true,
    },
    messageId: {
      type: String,
      trim: true,
    },
    internalMessageId: {
      type: Schema.Types.ObjectId,
      ref: 'Message',
    },
    responsePayload: {
      type: Schema.Types.Mixed,
    },
    error: {
      type: String,
    },
  },
  {
    timestamps: true,
  }
);

// STRICT TENANT-SCOPED IDEMPOTENCY: Exactly one active or completed record per tenant + idempotencyKey
OutboundIdempotencyLedgerSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true }
);

export const OutboundIdempotencyLedger =
  mongoose.models.OutboundIdempotencyLedger ||
  mongoose.model<IOutboundIdempotencyLedger>(
    'OutboundIdempotencyLedger',
    OutboundIdempotencyLedgerSchema
  );

export default OutboundIdempotencyLedger;
