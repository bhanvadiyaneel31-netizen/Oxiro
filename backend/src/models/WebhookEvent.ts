import mongoose, { Document, Schema, Types } from 'mongoose';

export type WebhookProvider = 'WHATSAPP';

export interface IWebhookEvent extends Document {
  _id: Types.ObjectId;
  tenantId?: Types.ObjectId;
  provider: WebhookProvider;
  eventType: string;
  providerEventId: string;
  payload: Record<string, unknown>;
  processed: boolean;
  processedAt?: Date;
  error?: string;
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
  },
  {
    timestamps: true,
  }
);

// Unique index for webhook event idempotency
WebhookEventSchema.index({ provider: 1, providerEventId: 1 }, { unique: true });

export const WebhookEvent =
  mongoose.models.WebhookEvent ||
  mongoose.model<IWebhookEvent>('WebhookEvent', WebhookEventSchema);
export default WebhookEvent;
