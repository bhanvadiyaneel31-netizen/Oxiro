import { Schema, model, Document, Types } from 'mongoose';
import { ResponseIntent } from './Response';
import { FollowUpPriority, FollowUpType } from './FollowUp';

export type TriggerType = 'KEYWORD' | 'INTENT' | 'DEFAULT_FALLBACK';
export type MatchType = 'EXACT' | 'CONTAINS' | 'STARTS_WITH' | 'REGEX';
export type BusinessHoursPolicy = 'ALWAYS' | 'WITHIN_HOURS' | 'OUTSIDE_HOURS';

export interface IWorkingHourSchedule {
  dayOfWeek: number; // 0 (Sun) to 6 (Sat)
  isOpen: boolean;
  openTime: string; // 'HH:mm' format
  closeTime: string; // 'HH:mm' format
}

export interface IAutoReplyActions {
  sendReply?: {
    enabled: boolean;
    message: string;
  };
  assignAgent?: {
    enabled: boolean;
    agentId?: Types.ObjectId | null;
  };
  pauseBot?: {
    enabled: boolean;
    handoffMinutes?: number;
  };
  createFollowUp?: {
    enabled: boolean;
    title: string;
    dueInHours?: number;
    priority?: FollowUpPriority;
    type?: FollowUpType;
  };
  addTags?: {
    enabled: boolean;
    tags: string[];
  };
}

export interface IAutoReplyRule extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  description?: string;
  enabled: boolean;
  priority: number;
  triggerType: TriggerType;
  keywords: string[];
  matchType: MatchType;
  intents: ResponseIntent[];
  businessHoursPolicy: BusinessHoursPolicy;
  timezone: string;
  workingHours: IWorkingHourSchedule[];
  actions: IAutoReplyActions;
  cooldownMinutes: number;
  stopProcessing: boolean;
  executionCount: number;
  lastTriggeredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const defaultWorkingHours: IWorkingHourSchedule[] = [
  { dayOfWeek: 0, isOpen: false, openTime: '09:00', closeTime: '18:00' }, // Sunday
  { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Monday
  { dayOfWeek: 2, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Tuesday
  { dayOfWeek: 3, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Wednesday
  { dayOfWeek: 4, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Thursday
  { dayOfWeek: 5, isOpen: true, openTime: '09:00', closeTime: '18:00' }, // Friday
  { dayOfWeek: 6, isOpen: false, openTime: '09:00', closeTime: '18:00' }, // Saturday
];

const WorkingHourScheduleSchema = new Schema<IWorkingHourSchedule>(
  {
    dayOfWeek: { type: Number, required: true, min: 0, max: 6 },
    isOpen: { type: Boolean, default: true },
    openTime: { type: String, default: '09:00', match: /^([01]\d|2[0-3]):([0-5]\d)$/ },
    closeTime: { type: String, default: '18:00', match: /^([01]\d|2[0-3]):([0-5]\d)$/ },
  },
  { _id: false }
);

const AutoReplyRuleSchema = new Schema<IAutoReplyRule>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    enabled: {
      type: Boolean,
      default: true,
      index: true,
    },
    priority: {
      type: Number,
      default: 10,
      index: true,
    },
    triggerType: {
      type: String,
      enum: ['KEYWORD', 'INTENT', 'DEFAULT_FALLBACK'],
      required: true,
      default: 'KEYWORD',
    },
    keywords: {
      type: [String],
      default: [],
    },
    matchType: {
      type: String,
      enum: ['EXACT', 'CONTAINS', 'STARTS_WITH', 'REGEX'],
      default: 'CONTAINS',
    },
    intents: {
      type: [String],
      enum: ['INTERESTED', 'NOT_INTERESTED', 'SUPPORT', 'QUESTION', 'OPT_OUT', 'GENERAL'],
      default: [],
    },
    businessHoursPolicy: {
      type: String,
      enum: ['ALWAYS', 'WITHIN_HOURS', 'OUTSIDE_HOURS'],
      default: 'ALWAYS',
    },
    timezone: {
      type: String,
      default: 'UTC',
      trim: true,
    },
    workingHours: {
      type: [WorkingHourScheduleSchema],
      default: defaultWorkingHours,
    },
    actions: {
      sendReply: {
        enabled: { type: Boolean, default: false },
        message: { type: String, trim: true, maxlength: 4096, default: '' },
      },
      assignAgent: {
        enabled: { type: Boolean, default: false },
        agentId: { type: Schema.Types.ObjectId, ref: 'Agent', default: null },
      },
      pauseBot: {
        enabled: { type: Boolean, default: false },
        handoffMinutes: { type: Number, default: 30, min: 5, max: 120 },
      },
      createFollowUp: {
        enabled: { type: Boolean, default: false },
        title: { type: String, trim: true, maxlength: 200, default: '' },
        dueInHours: { type: Number, default: 24, min: 1, max: 720 },
        priority: {
          type: String,
          enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
          default: 'MEDIUM',
        },
        type: {
          type: String,
          enum: ['MANUAL_FOLLOWUP', 'CALL', 'WHATSAPP_MESSAGE', 'CAMPAIGN_RESPONSE', 'ORDER_ISSUE'],
          default: 'WHATSAPP_MESSAGE',
        },
      },
      addTags: {
        enabled: { type: Boolean, default: false },
        tags: { type: [String], default: [] },
      },
    },
    cooldownMinutes: {
      type: Number,
      default: 5,
      min: 0,
      max: 1440,
    },
    stopProcessing: {
      type: Boolean,
      default: true,
    },
    executionCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastTriggeredAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// High-performance compound indexes for prioritized rule evaluation
AutoReplyRuleSchema.index({ tenantId: 1, enabled: 1, priority: -1, updatedAt: -1, _id: -1 });
AutoReplyRuleSchema.index({ tenantId: 1, triggerType: 1 });
AutoReplyRuleSchema.index({ tenantId: 1, createdAt: -1 });

export const AutoReplyRule = model<IAutoReplyRule>('AutoReplyRule', AutoReplyRuleSchema);
