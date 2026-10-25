import mongoose, { Document, Schema, Types } from 'mongoose';

export type CampaignRecipientStatus =
  | 'PENDING'
  | 'EXCLUDED'
  | 'ELIGIBLE'
  | 'QUEUED'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'REPLIED'
  | 'FAILED'
  | 'CANCELLED';

export interface ICampaignRecipientCountersIncremented {
  sent?: boolean;
  delivered?: boolean;
  read?: boolean;
  replied?: boolean;
  failed?: boolean;
}

export interface ICampaignRecipient extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  campaignId: Types.ObjectId;
  contactId: Types.ObjectId;
  whatsappNumberId: Types.ObjectId;
  phone: string;
  status: CampaignRecipientStatus;
  reason?: string;
  reasonCode?: string;
  queuedAt?: Date;
  sentAt?: Date;
  deliveredAt?: Date;
  readAt?: Date;
  repliedAt?: Date;
  failedAt?: Date;
  cancelledAt?: Date;
  outboundJobId?: string;
  idempotencyKey?: string;
  providerMessageId?: string;
  countersIncremented?: ICampaignRecipientCountersIncremented;
  createdAt: Date;
  updatedAt: Date;
}

const CampaignRecipientSchema = new Schema<ICampaignRecipient>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'Campaign',
      required: [true, 'campaignId is required'],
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
    },
    phone: {
      type: String,
      required: [true, 'Recipient phone number is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: [
        'PENDING',
        'EXCLUDED',
        'ELIGIBLE',
        'QUEUED',
        'SENT',
        'DELIVERED',
        'READ',
        'REPLIED',
        'FAILED',
        'CANCELLED',
      ],
      default: 'PENDING',
      required: true,
      index: true,
    },
    reason: { type: String, trim: true },
    reasonCode: { type: String, trim: true },
    queuedAt: { type: Date },
    sentAt: { type: Date },
    deliveredAt: { type: Date },
    readAt: { type: Date },
    repliedAt: { type: Date },
    failedAt: { type: Date },
    cancelledAt: { type: Date },
    outboundJobId: { type: String, trim: true },
    idempotencyKey: { type: String, trim: true },
    providerMessageId: { type: String, trim: true },
    countersIncremented: {
      sent: { type: Boolean, default: false },
      delivered: { type: Boolean, default: false },
      read: { type: Boolean, default: false },
      replied: { type: Boolean, default: false },
      failed: { type: Boolean, default: false },
    },
  },
  {
    timestamps: true,
  }
);

// Unique tenant-scoped recipient mapping: prevents duplicate recipient records for a campaign
CampaignRecipientSchema.index(
  { tenantId: 1, campaignId: 1, contactId: 1 },
  { unique: true }
);

// Query indexes for pagination and status metrics
CampaignRecipientSchema.index({ tenantId: 1, campaignId: 1, status: 1 });
CampaignRecipientSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
CampaignRecipientSchema.index({ tenantId: 1, campaignId: 1, _id: 1 });
CampaignRecipientSchema.index({ tenantId: 1, idempotencyKey: 1 }, { sparse: true });
CampaignRecipientSchema.index({ tenantId: 1, providerMessageId: 1 }, { sparse: true });
CampaignRecipientSchema.index({ tenantId: 1, sentAt: 1 });

export const CampaignRecipient =
  mongoose.models.CampaignRecipient ||
  mongoose.model<ICampaignRecipient>('CampaignRecipient', CampaignRecipientSchema);
export default CampaignRecipient;
