import mongoose, { Document, Schema, Types } from 'mongoose';

export type SegmentType = 'DYNAMIC' | 'STATIC';
export type SegmentMatchType = 'ALL' | 'ANY';
export type SegmentStatus = 'ACTIVE' | 'ARCHIVED';

export type SegmentField =
  | 'stage'
  | 'phone'
  | 'email'
  | 'name'
  | 'tags'
  | 'marketingConsent'
  | 'utilityConsent'
  | 'authenticationConsent'
  | 'optedOut'
  | 'createdAt'
  | 'updatedAt'
  | 'lastInboundAt'
  | 'lastOutboundAt'
  | 'lastActivityAt'
  | 'conversationWindowUntil';

export type SegmentOperator =
  | 'equals'
  | 'not_equals'
  | 'contains'
  | 'not_contains'
  | 'in'
  | 'not_in'
  | 'greater_than'
  | 'less_than'
  | 'greater_than_or_equal'
  | 'less_than_or_equal'
  | 'before'
  | 'after'
  | 'exists'
  | 'contains_any'
  | 'contains_all'
  | 'is_true'
  | 'is_false';

export interface ISegmentCondition {
  field: SegmentField;
  operator: SegmentOperator;
  value?: any;
}

export interface ISegment extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  description?: string;
  type: SegmentType;
  matchType: SegmentMatchType;
  conditions: ISegmentCondition[];
  status: SegmentStatus;
  contactCount: number;
  lastCalculatedAt?: Date;
  staticContactIds?: Types.ObjectId[];
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const SegmentConditionSchema = new Schema<ISegmentCondition>(
  {
    field: {
      type: String,
      required: [true, 'Condition field is required'],
      trim: true,
    },
    operator: {
      type: String,
      required: [true, 'Condition operator is required'],
      trim: true,
    },
    value: {
      type: Schema.Types.Mixed,
      required: false,
    },
  },
  { _id: false }
);

const SegmentSchema = new Schema<ISegment>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Segment name is required'],
      trim: true,
      maxlength: 120,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    type: {
      type: String,
      enum: ['DYNAMIC', 'STATIC'],
      default: 'DYNAMIC',
      required: true,
    },
    matchType: {
      type: String,
      enum: ['ALL', 'ANY'],
      default: 'ALL',
      required: true,
    },
    conditions: {
      type: [SegmentConditionSchema],
      default: [],
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'ARCHIVED'],
      default: 'ACTIVE',
      required: true,
      index: true,
    },
    contactCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastCalculatedAt: {
      type: Date,
    },
    staticContactIds: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Contact' }],
      default: undefined,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for optimal tenant-scoped query performance
SegmentSchema.index({ tenantId: 1, status: 1 });
SegmentSchema.index({ tenantId: 1, createdAt: -1 });

export const Segment =
  mongoose.models.Segment || mongoose.model<ISegment>('Segment', SegmentSchema);
export default Segment;
