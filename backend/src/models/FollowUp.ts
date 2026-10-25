import mongoose, { Document, Schema, Types } from 'mongoose';

export type FollowUpPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export type FollowUpStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'SNOOZED';

export type FollowUpType =
  | 'MANUAL_FOLLOWUP'
  | 'CALL'
  | 'WHATSAPP_MESSAGE'
  | 'CAMPAIGN_RESPONSE'
  | 'ORDER_ISSUE';

export interface IFollowUp extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  contactId: Types.ObjectId;
  conversationId: Types.ObjectId;
  campaignId?: Types.ObjectId | null;
  responseId?: Types.ObjectId | null;
  assignedAgentId?: Types.ObjectId | null;
  title: string;
  description?: string;
  dueAt: Date;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  type: FollowUpType;
  snoozedUntil?: Date | null;
  snoozeCount: number;
  completedAt?: Date | null;
  completedBy?: Types.ObjectId | null;
  completionNotes?: string;
  cancelledAt?: Date | null;
  cancelledReason?: string;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const FollowUpSchema = new Schema<IFollowUp>(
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
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'Campaign',
      default: null,
      index: true,
    },
    responseId: {
      type: Schema.Types.ObjectId,
      ref: 'Response',
      default: null,
      index: true,
    },
    assignedAgentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Follow-up title is required'],
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [2000, 'Description cannot exceed 2000 characters'],
    },
    dueAt: {
      type: Date,
      required: [true, 'Due date is required'],
      index: true,
    },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'SNOOZED'],
      default: 'PENDING',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['MANUAL_FOLLOWUP', 'CALL', 'WHATSAPP_MESSAGE', 'CAMPAIGN_RESPONSE', 'ORDER_ISSUE'],
      default: 'MANUAL_FOLLOWUP',
      required: true,
    },
    snoozedUntil: {
      type: Date,
      default: null,
    },
    snoozeCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    completedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    completionNotes: {
      type: String,
      trim: true,
      maxlength: [1000, 'Completion notes cannot exceed 1000 characters'],
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledReason: {
      type: String,
      trim: true,
      maxlength: [500, 'Cancellation reason cannot exceed 500 characters'],
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: null,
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

// Performance & Filtering Compound Indexes
FollowUpSchema.index({ tenantId: 1, status: 1, dueAt: 1 });
FollowUpSchema.index({ tenantId: 1, priority: 1, status: 1 });
FollowUpSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
FollowUpSchema.index({ tenantId: 1, assignedAgentId: 1, status: 1 });
FollowUpSchema.index({ tenantId: 1, campaignId: 1 });
FollowUpSchema.index({ tenantId: 1, responseId: 1 });
FollowUpSchema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true, sparse: true });

export const FollowUp =
  mongoose.models.FollowUp || mongoose.model<IFollowUp>('FollowUp', FollowUpSchema);

export default FollowUp;
