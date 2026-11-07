import mongoose, { Document, Schema, Types } from 'mongoose';

export type ContactStage =
  | 'NEW_LEAD'
  | 'LEAD'
  | 'CONTACTED'
  | 'DEMO'
  | 'CLIENT'
  | 'NOT_INTERESTED';

export type ConsentEventType = 'OPT_IN' | 'OPT_OUT' | 'RE_OPT_IN';

export interface IConsentHistoryEvent {
  type: ConsentEventType;
  source: string;
  timestamp: Date;
  proof: string;
  directive?: string;
  previousOptedOutState?: boolean;
  newOptedOutState?: boolean;
}

export interface IContactConsent {
  source: string;
  timestamp: Date;
  proof: string;
}

export interface IContact extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name?: string;
  phone: string;
  email?: string;
  stage: ContactStage;
  status?: string;
  expectedBusiness?: number;
  customFields?: Record<string, any>;
  tags: string[];
  assignedAgentId?: Types.ObjectId | null;
  consent: IContactConsent;
  optedOut: boolean;
  marketingOptOut?: boolean;
  optOutCategories?: string[];
  optedOutPhoneNumbers?: string[];
  optedOutAt?: Date;
  optOutAt?: Date;
  optOutSource?: string;
  optOutProof?: string;
  reOptInAt?: Date;
  reOptInSource?: string;
  reOptInProof?: string;
  reOptInDirective?: string;
  consentHistory?: IConsentHistoryEvent[];
  marketingConsent: boolean;
  utilityConsent: boolean;
  authenticationConsent: boolean;
  lastInboundAt?: Date;
  lastInboundMessageAt?: Date;
  lastOutboundAt?: Date;
  conversationWindowUntil?: Date;
  serviceWindowExpiresAt?: Date;
  isServiceWindowOpen?: boolean;
  lastActivityAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const ContactConsentSchema = new Schema<IContactConsent>(
  {
    source: {
      type: String,
      required: [true, 'Consent source is required'],
      trim: true,
    },
    timestamp: {
      type: Date,
      required: [true, 'Consent timestamp is required'],
    },
    proof: {
      type: String,
      required: [true, 'Consent proof is required'],
      trim: true,
    },
  },
  { _id: false }
);

const ContactSchema = new Schema<IContact>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    name: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      required: [true, 'Contact phone number is required'],
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
    },
    stage: {
      type: String,
      enum: ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'],
      default: 'NEW_LEAD',
      required: true,
    },
    status: {
      type: String,
      default: 'ACTIVE',
      trim: true,
    },
    expectedBusiness: {
      type: Number,
      default: 0,
      min: [0, 'Expected business cannot be negative'],
    },
    customFields: {
      type: Schema.Types.Mixed,
      default: {},
    },
    tags: {
      type: [String],
      default: [],
    },
    assignedAgentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
      index: true,
    },
    consent: {
      type: ContactConsentSchema,
      required: [true, 'Consent is required for creating a Contact'],
      default: () => ({
        source: 'SYSTEM',
        timestamp: new Date(),
        proof: 'system_default_consent',
      }),
    },
    optedOut: {
      type: Boolean,
      default: false,
    },
    marketingOptOut: {
      type: Boolean,
      default: false,
    },
    optOutCategories: {
      type: [String],
      default: [],
    },
    optedOutPhoneNumbers: {
      type: [String],
      default: [],
    },
    optedOutAt: {
      type: Date,
    },
    optOutAt: {
      type: Date,
    },
    optOutSource: {
      type: String,
      trim: true,
    },
    optOutProof: {
      type: String,
      trim: true,
    },
    reOptInAt: {
      type: Date,
    },
    reOptInSource: {
      type: String,
      trim: true,
    },
    reOptInProof: {
      type: String,
      trim: true,
    },
    reOptInDirective: {
      type: String,
      trim: true,
    },
    consentHistory: {
      type: [
        new Schema(
          {
            type: {
              type: String,
              enum: ['OPT_IN', 'OPT_OUT', 'RE_OPT_IN'],
              required: true,
            },
            source: {
              type: String,
              required: true,
              trim: true,
            },
            timestamp: {
              type: Date,
              required: true,
            },
            proof: {
              type: String,
              required: true,
              trim: true,
            },
            directive: {
              type: String,
              trim: true,
            },
            previousOptedOutState: {
              type: Boolean,
            },
            newOptedOutState: {
              type: Boolean,
            },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    marketingConsent: {
      type: Boolean,
      default: false,
    },
    utilityConsent: {
      type: Boolean,
      default: false,
    },
    authenticationConsent: {
      type: Boolean,
      default: false,
    },
    lastInboundAt: {
      type: Date,
    },
    lastInboundMessageAt: {
      type: Date,
    },
    lastOutboundAt: {
      type: Date,
    },
    conversationWindowUntil: {
      type: Date,
    },
    serviceWindowExpiresAt: {
      type: Date,
    },
    lastActivityAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual for real-time customer service window status
ContactSchema.virtual('isServiceWindowOpen').get(function (this: IContact) {
  const expiresAt = this.serviceWindowExpiresAt || this.conversationWindowUntil;
  return Boolean(expiresAt && new Date(expiresAt).getTime() > Date.now());
});

// Compound unique index: tenantId + phone prevents duplicate contacts inside one tenant
ContactSchema.index({ tenantId: 1, phone: 1 }, { unique: true });
ContactSchema.index({ tenantId: 1, stage: 1 });
ContactSchema.index({ tenantId: 1, optedOut: 1 });
ContactSchema.index({ tenantId: 1, lastActivityAt: -1 });
// Segment engine support indexes
ContactSchema.index({ tenantId: 1, marketingConsent: 1 });
ContactSchema.index({ tenantId: 1, tags: 1 });
ContactSchema.index({ tenantId: 1, lastInboundAt: -1 });
ContactSchema.index({ tenantId: 1, lastOutboundAt: -1 });
ContactSchema.index({ tenantId: 1, createdAt: -1 });

export const Contact =
  mongoose.models.Contact || mongoose.model<IContact>('Contact', ContactSchema);
export default Contact;
