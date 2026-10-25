import mongoose, { Document, Schema, Types } from 'mongoose';
import { SubscriptionStatus, BillingInterval } from '../config/plans.config';

export interface ISubscriptionProviderData {
  name?: string;
  customerId?: string;
  subscriptionId?: string;
}

export interface ISubscription extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  planId: string;
  status: SubscriptionStatus;
  billingInterval?: BillingInterval;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  trialEndsAt?: Date;
  cancelAtPeriodEnd: boolean;
  cancelledAt?: Date;
  endedAt?: Date;
  provider?: ISubscriptionProviderData;
  createdAt: Date;
  updatedAt: Date;
}

const SubscriptionProviderSchema = new Schema<ISubscriptionProviderData>(
  {
    name: { type: String, trim: true },
    customerId: { type: String, trim: true },
    subscriptionId: { type: String, trim: true },
  },
  { _id: false }
);

const SubscriptionSchema = new Schema<ISubscription>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
    },
    planId: {
      type: String,
      required: [true, 'planId is required'],
      default: 'free_trial',
      trim: true,
    },
    status: {
      type: String,
      enum: ['TRIALING', 'ACTIVE', 'PAST_DUE', 'UNPAID', 'CANCELLED', 'EXPIRED'],
      default: 'TRIALING',
      required: true,
    },
    billingInterval: {
      type: String,
      enum: ['MONTHLY', 'ANNUAL'],
      required: false,
    },
    currentPeriodStart: {
      type: Date,
      required: true,
      default: Date.now,
    },
    currentPeriodEnd: {
      type: Date,
      required: true,
    },
    trialEndsAt: {
      type: Date,
      required: false,
    },
    cancelAtPeriodEnd: {
      type: Boolean,
      default: false,
    },
    cancelledAt: {
      type: Date,
      required: false,
    },
    endedAt: {
      type: Date,
      required: false,
    },
    provider: {
      type: SubscriptionProviderSchema,
      required: false,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
SubscriptionSchema.index({ tenantId: 1 }, { unique: true });
SubscriptionSchema.index({ status: 1 });
SubscriptionSchema.index({ planId: 1 });

export const Subscription =
  mongoose.models.Subscription ||
  mongoose.model<ISubscription>('Subscription', SubscriptionSchema);

export default Subscription;
