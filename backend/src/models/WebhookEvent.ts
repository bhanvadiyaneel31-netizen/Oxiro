import mongoose, { Document, Schema, Types } from 'mongoose';

export type WebhookProvider = 'WHATSAPP';
export type WebhookEventStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'FAILED';

export interface IWebhookEvent extends Document {
  _id: Types.ObjectId;
  tenantId?: Types.ObjectId;
  provider: WebhookProvider;
  eventType: string;
  providerEventId: string;
  payload: Record<string, unknown>;
  status: WebhookEventStatus;
  claimId?: string;
  leaseExpiresAt?: Date;
  attempts: number;
  processed: boolean;
  processedAt?: Date;
  error?: string;
  isTerminal?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const WebhookEventSchema = new Schema<IWebhookEvent>(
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
    eventType: {
      type: String,
      required: [true, 'eventType is required'],
      trim: true,
    },
    providerEventId: {
      type: String,
      required: [true, 'providerEventId is required'],
      trim: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: [true, 'payload is required'],
    },
    status: {
      type: String,
      enum: ['PENDING', 'PROCESSING', 'PROCESSED', 'FAILED'],
      default: 'PENDING',
      index: true,
    },
    claimId: {
      type: String,
      trim: true,
      index: true,
      sparse: true,
    },
    leaseExpiresAt: {
      type: Date,
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    processed: {
      type: Boolean,
      default: false,
      index: true,
    },
    processedAt: {
      type: Date,
    },
    error: {
      type: String,
    },
    isTerminal: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Unique index for webhook event idempotency
WebhookEventSchema.index({ provider: 1, providerEventId: 1 }, { unique: true });
WebhookEventSchema.index({ provider: 1, providerEventId: 1, status: 1, leaseExpiresAt: 1 });
WebhookEventSchema.index({ attempts: 1 });

// Completed-event retention TTL index (expires PROCESSED events after 30 days)
// FAILED (dead-letter) and in-flight/pending events are preserved indefinitely for audit
WebhookEventSchema.index(
  { processedAt: 1 },
  {
    expireAfterSeconds: 30 * 24 * 60 * 60,
    partialFilterExpression: { status: 'PROCESSED' },
  }
);

export const WebhookEvent =
  mongoose.models.WebhookEvent ||
  mongoose.model<IWebhookEvent>('WebhookEvent', WebhookEventSchema);
export default WebhookEvent;
