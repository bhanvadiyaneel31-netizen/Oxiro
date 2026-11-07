import mongoose, { Document, Schema, Types } from 'mongoose';

export type CampaignStatus =
  | 'DRAFT'
  | 'PENDING_TEST'
  | 'READY_TO_DEPLOY'
  | 'SCHEDULED'
  | 'UNDO_GRACE_WINDOW'
  | 'DISPATCHING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED'
  | 'VALIDATING'
  | 'READY'
  | 'TEST_SENT'
  | 'GRACE_PERIOD';

export type AudienceType = 'FILTER' | 'SEGMENT';
export type AudienceFilterType = 'ALL' | 'TAGS' | 'STAGE' | 'CUSTOM';
export type CampaignTimezonePolicy = 'TENANT_DEFAULT' | 'RECIPIENT_LOCAL' | 'CAMPAIGN_DEFAULT';
export type CampaignPacingType = 'IMMEDIATE' | 'SPREAD_OVER_DURATION' | 'SCHEDULED_WINDOW';

export interface ICampaignAudience {
  filterType: AudienceFilterType;
  audienceType?: AudienceType;
  segmentId?: Types.ObjectId;
  tags?: string[];
  tagsInclude?: string[];
  tagsExclude?: string[];
  stage?: string[];
  hasMarketingConsent?: boolean;
  onlyActiveContacts?: boolean;
  lastInboundAfter?: Date;
  lastOutboundAfter?: Date;
  createdAtAfter?: Date;
  createdAtBefore?: Date;
  customQuery?: Record<string, unknown>;
}

export interface ICampaignSchedule {
  isScheduled: boolean;
  scheduledAt?: Date;
  schedulerJobId?: string;
  timezonePolicy?: CampaignTimezonePolicy | string;
  pacingType?: CampaignPacingType | string;
}

export interface ICampaignSafetySummary {
  totalAudience: number;
  eligibleContacts: number;
  excludedContacts: number;
  missingConsentCount: number;
  optedOutCount: number;
  frequencyCapCount: number;
  invalidPhoneCount: number;
  duplicatePhoneCount: number;
  otherExclusionsCount: number;
  calculatedAt?: Date;
}

export interface ICampaignCounters {
  targeted: number;
  eligible: number;
  excluded: number;
  queued: number;
  sent: number;
  delivered?: number;
  read?: number;
  replied?: number;
  failed: number;
  cancelled: number;
}

export interface ICampaignCursor {
  lastProcessedContactId?: Types.ObjectId;
  batchesProcessed: number;
}

export interface ICampaignAuditEvent {
  event: string;
  timestamp: Date;
  details?: Record<string, unknown>;
  performedBy?: string;
}

export interface ICampaignDispatchLease {
  leaseId: string;
  workerId?: string;
  leasedAt: Date;
  expiresAt: Date;
}

export interface ICampaign extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  templateId: Types.ObjectId;
  templateName: string;
  language: string;
  templateParameters?: string[];
  templateHeaderImage?: string;
  whatsappNumberId: Types.ObjectId;
  audience: ICampaignAudience;
  schedule?: ICampaignSchedule;
  status: CampaignStatus;
  safetyScore?: number;
  safetySummary?: ICampaignSafetySummary;
  testSentAt?: Date;
  testRecipient?: string;
  testMessageId?: string;
  testStatus?: 'PENDING' | 'SUCCESS' | 'FAILED';
  triggeredAt?: Date;
  gracePeriodSeconds: number;
  graceUntil?: Date;
  dispatchStartedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
  pausedAt?: Date;
  resumedAt?: Date;
  cursor: ICampaignCursor;
  counters: ICampaignCounters;
  targetedCount?: number;
  eligibleCount?: number;
  excludedCount?: number;
  queuedCount?: number;
  sentCount?: number;
  deliveredCount?: number;
  readCount?: number;
  repliedCount?: number;
  failedCount?: number;
  cancelledCount?: number;
  auditTrail: ICampaignAuditEvent[];
  dispatchLease?: ICampaignDispatchLease;
  lastReconciledAt?: Date;
  reconciliationFailures?: number;
  reconciliationError?: string;
  createdBy?: string;
  updatedBy?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CampaignAudienceSchema = new Schema<ICampaignAudience>(
  {
    filterType: {
      type: String,
      enum: ['ALL', 'TAGS', 'STAGE', 'CUSTOM'],
      default: 'ALL',
      required: true,
    },
    audienceType: {
      type: String,
      enum: ['FILTER', 'SEGMENT'],
      default: 'FILTER',
    },
    segmentId: { type: Schema.Types.ObjectId },
    tags: { type: [String], default: [] },
    tagsInclude: { type: [String], default: [] },
    tagsExclude: { type: [String], default: [] },
    stage: { type: [String], default: [] },
    hasMarketingConsent: { type: Boolean, default: true },
    onlyActiveContacts: { type: Boolean, default: false },
    lastInboundAfter: { type: Date },
    lastOutboundAfter: { type: Date },
    createdAtAfter: { type: Date },
    createdAtBefore: { type: Date },
    customQuery: { type: Schema.Types.Mixed, default: undefined },
  },
  { _id: false }
);

const CampaignScheduleSchema = new Schema<ICampaignSchedule>(
  {
    isScheduled: { type: Boolean, default: false },
    scheduledAt: { type: Date },
    schedulerJobId: { type: String, trim: true },
    timezonePolicy: {
      type: String,
      default: 'TENANT_DEFAULT',
      trim: true,
    },
    pacingType: {
      type: String,
      enum: ['IMMEDIATE', 'SPREAD_OVER_DURATION', 'SCHEDULED_WINDOW'],
      default: 'IMMEDIATE',
    },
  },
  { _id: false }
);

const CampaignSafetySummarySchema = new Schema<ICampaignSafetySummary>(
  {
    totalAudience: { type: Number, default: 0 },
    eligibleContacts: { type: Number, default: 0 },
    excludedContacts: { type: Number, default: 0 },
    missingConsentCount: { type: Number, default: 0 },
    optedOutCount: { type: Number, default: 0 },
    frequencyCapCount: { type: Number, default: 0 },
    invalidPhoneCount: { type: Number, default: 0 },
    duplicatePhoneCount: { type: Number, default: 0 },
    otherExclusionsCount: { type: Number, default: 0 },
    calculatedAt: { type: Date },
  },
  { _id: false }
);

const CampaignCountersSchema = new Schema<ICampaignCounters>(
  {
    targeted: { type: Number, default: 0 },
    eligible: { type: Number, default: 0 },
    excluded: { type: Number, default: 0 },
    queued: { type: Number, default: 0 },
    sent: { type: Number, default: 0 },
    delivered: { type: Number, default: 0 },
    read: { type: Number, default: 0 },
    replied: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    cancelled: { type: Number, default: 0 },
  },
  { _id: false }
);

const CampaignCursorSchema = new Schema<ICampaignCursor>(
  {
    lastProcessedContactId: { type: Schema.Types.ObjectId, ref: 'Contact' },
    batchesProcessed: { type: Number, default: 0 },
  },
  { _id: false }
);

const CampaignAuditEventSchema = new Schema<ICampaignAuditEvent>(
  {
    event: { type: String, required: true, trim: true },
    timestamp: { type: Date, default: Date.now },
    details: { type: Schema.Types.Mixed },
    performedBy: { type: String, trim: true },
  },
  { _id: false }
);

const CampaignDispatchLeaseSchema = new Schema<ICampaignDispatchLease>(
  {
    leaseId: { type: String, required: true },
    workerId: { type: String },
    leasedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { _id: false }
);

const CampaignSchema = new Schema<ICampaign>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Campaign name is required'],
      trim: true,
    },
    templateId: {
      type: Schema.Types.ObjectId,
      ref: 'Template',
      required: [true, 'templateId is required'],
      index: true,
    },
    templateName: {
      type: String,
      required: [true, 'templateName is required'],
      trim: true,
    },
    language: {
      type: String,
      default: 'en_US',
      trim: true,
    },
    templateParameters: {
      type: [String],
      default: [],
    },
    templateHeaderImage: {
      type: String,
      trim: true,
      default: undefined,
    },
    whatsappNumberId: {
      type: Schema.Types.ObjectId,
      ref: 'WhatsAppNumber',
      required: [true, 'whatsappNumberId is required'],
      index: true,
    },
    audience: {
      type: CampaignAudienceSchema,
      default: () => ({ filterType: 'ALL', hasMarketingConsent: true }),
    },
    schedule: {
      type: CampaignScheduleSchema,
      default: () => ({ isScheduled: false }),
    },
    status: {
      type: String,
      enum: [
        'DRAFT',
        'PENDING_TEST',
        'READY_TO_DEPLOY',
        'SCHEDULED',
        'UNDO_GRACE_WINDOW',
        'DISPATCHING',
        'PAUSED',
        'COMPLETED',
        'CANCELLED',
        'FAILED',
        'VALIDATING',
        'READY',
        'TEST_SENT',
        'GRACE_PERIOD',
      ],
      default: 'DRAFT',
      required: true,
      index: true,
    },
    safetyScore: {
      type: Number,
      min: 0,
      max: 100,
    },
    safetySummary: {
      type: CampaignSafetySummarySchema,
      default: () => ({}),
    },
    testSentAt: { type: Date },
    testRecipient: { type: String, trim: true },
    testMessageId: { type: String, trim: true },
    testStatus: {
      type: String,
      enum: ['PENDING', 'SUCCESS', 'FAILED'],
    },
    triggeredAt: { type: Date },
    gracePeriodSeconds: {
      type: Number,
      default: 60,
      min: 0,
      max: 300,
    },
    graceUntil: { type: Date },
    dispatchStartedAt: { type: Date },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
    pausedAt: { type: Date },
    resumedAt: { type: Date },
    cursor: {
      type: CampaignCursorSchema,
      default: () => ({ batchesProcessed: 0 }),
    },
    counters: {
      type: CampaignCountersSchema,
      default: () => ({
        targeted: 0,
        eligible: 0,
        excluded: 0,
        queued: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        failed: 0,
        cancelled: 0,
      }),
    },
    targetedCount: { type: Number, default: 0 },
    eligibleCount: { type: Number, default: 0 },
    excludedCount: { type: Number, default: 0 },
    queuedCount: { type: Number, default: 0 },
    sentCount: { type: Number, default: 0 },
    deliveredCount: { type: Number, default: 0 },
    readCount: { type: Number, default: 0 },
    repliedCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    cancelledCount: { type: Number, default: 0 },
    auditTrail: {
      type: [CampaignAuditEventSchema],
      default: [],
    },
    dispatchLease: {
      type: CampaignDispatchLeaseSchema,
      default: undefined,
    },
    lastReconciledAt: { type: Date },
    reconciliationFailures: { type: Number, default: 0 },
    reconciliationError: { type: String, trim: true },
    createdBy: { type: String, trim: true },
    updatedBy: { type: String, trim: true },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Compound indexes for tenant isolation, lifecycle queries, and status filtering
CampaignSchema.index({ tenantId: 1, status: 1 });
CampaignSchema.index({ tenantId: 1, createdAt: -1 });
CampaignSchema.index({ tenantId: 1, 'schedule.scheduledAt': 1 });
CampaignSchema.index({ status: 1, 'schedule.scheduledAt': 1 });
CampaignSchema.index({ status: 1, graceUntil: 1 });
CampaignSchema.index({ status: 1, 'dispatchLease.expiresAt': 1 });
CampaignSchema.index({ status: 1, updatedAt: -1 });
CampaignSchema.index({ status: 1, lastReconciledAt: 1 });

export const Campaign =
  mongoose.models.Campaign || mongoose.model<ICampaign>('Campaign', CampaignSchema);
export default Campaign;
