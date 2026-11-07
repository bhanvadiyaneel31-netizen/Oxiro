import { Schema, model, Document, Types } from 'mongoose';

export type InteractiveActionType = 'TEMPLATE' | 'TEXT' | 'HUMAN_HANDOFF' | 'FOLLOW_UP';

export interface IInteractiveButton {
  id: string; // Alphanumeric identifier, max 256 chars
  title: string; // Button text, max 20 chars for WhatsApp Cloud API
}

export interface IInteractiveCarouselCardConfig {
  cardIndex: number;
  headerImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  parameters?: string[];
  buttons?: Array<{
    type?: string;
    subType?: string;
    index?: number | string;
    payload?: string;
    text?: string;
  }>;
}

export interface IInteractiveButtonAction {
  buttonId: string;
  actionType: InteractiveActionType;
  templateId?: Types.ObjectId;
  templateName?: string;
  templateLanguage?: string;
  templateParameters?: string[];
  templateHeaderImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  templateCarouselCards?: IInteractiveCarouselCardConfig[];
  templateLimitedTimeOffer?: {
    expirationHours?: number;
    expirationTimeMs?: number;
  };
  templateCouponCode?: string;
  textMessage?: string;
  agentId?: Types.ObjectId;
  handoffMinutes?: number;
  followUpTitle?: string;
  followUpDueHours?: number;
}

export interface IInteractiveFallbackAction {
  enabled: boolean;
  actionType: 'TEXT' | 'TEMPLATE' | 'HUMAN_HANDOFF';
  textMessage?: string;
  templateId?: Types.ObjectId;
  templateHeaderImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  templateCarouselCards?: IInteractiveCarouselCardConfig[];
  handoffMinutes?: number;
}

export interface IInteractiveWelcomeMessage {
  headerText?: string;
  bodyText: string;
  footerText?: string;
  buttons: IInteractiveButton[];
}

export interface IInteractiveExperience extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  description?: string;
  enabled: boolean;
  triggerKeywords: string[];
  triggerOnNewConversation: boolean;
  welcomeMessage: IInteractiveWelcomeMessage;
  buttonActions: IInteractiveButtonAction[];
  fallbackAction: IInteractiveFallbackAction;
  executionCount: number;
  lastTriggeredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const InteractiveButtonSchema = new Schema<IInteractiveButton>(
  {
    id: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 20, // WhatsApp Cloud API limit for quick reply buttons
    },
  },
  { _id: false }
);

const InteractiveButtonActionSchema = new Schema<IInteractiveButtonAction>(
  {
    buttonId: {
      type: String,
      required: true,
      trim: true,
    },
    actionType: {
      type: String,
      enum: ['TEMPLATE', 'TEXT', 'HUMAN_HANDOFF', 'FOLLOW_UP'],
      required: true,
      default: 'TEXT',
    },
    templateId: {
      type: Schema.Types.ObjectId,
      ref: 'Template',
      default: null,
    },
    templateName: {
      type: String,
      trim: true,
    },
    templateLanguage: {
      type: String,
      trim: true,
      default: 'en_US',
    },
    templateParameters: {
      type: [String],
      default: [],
    },
    templateHeaderImage: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    templateCarouselCards: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    templateLimitedTimeOffer: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    templateCouponCode: {
      type: String,
      trim: true,
      default: undefined,
    },
    textMessage: {
      type: String,
      trim: true,
      maxlength: 4096,
    },
    agentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
    },
    handoffMinutes: {
      type: Number,
      default: 30,
      min: 5,
      max: 1440,
    },
    followUpTitle: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    followUpDueHours: {
      type: Number,
      default: 24,
      min: 1,
      max: 720,
    },
  },
  { _id: false }
);

const InteractiveFallbackActionSchema = new Schema<IInteractiveFallbackAction>(
  {
    enabled: {
      type: Boolean,
      default: true,
    },
    actionType: {
      type: String,
      enum: ['TEXT', 'TEMPLATE', 'HUMAN_HANDOFF'],
      default: 'TEXT',
    },
    textMessage: {
      type: String,
      trim: true,
      maxlength: 4096,
      default: 'Thank you for contacting us. Please choose one of the available options or reply to chat with our team.',
    },
    templateId: {
      type: Schema.Types.ObjectId,
      ref: 'Template',
      default: null,
    },
    templateHeaderImage: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    templateCarouselCards: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    handoffMinutes: {
      type: Number,
      default: 30,
      min: 5,
      max: 1440,
    },
  },
  { _id: false }
);

const InteractiveWelcomeMessageSchema = new Schema<IInteractiveWelcomeMessage>(
  {
    headerText: {
      type: String,
      trim: true,
      maxlength: 60,
    },
    bodyText: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1024, // WhatsApp Cloud API limit for body in interactive button messages
    },
    footerText: {
      type: String,
      trim: true,
      maxlength: 60, // WhatsApp Cloud API limit for footer
    },
    buttons: {
      type: [InteractiveButtonSchema],
      validate: [
        (val: IInteractiveButton[]) => val.length <= 3,
        '{PATH} exceeds the limit of 3 buttons',
      ],
      default: [],
    },
  },
  { _id: false }
);

const InteractiveExperienceSchema = new Schema<IInteractiveExperience>(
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
    triggerKeywords: {
      type: [String],
      default: ['start', 'menu', 'help', 'hi', 'hello'],
    },
    triggerOnNewConversation: {
      type: Boolean,
      default: false,
    },
    welcomeMessage: {
      type: InteractiveWelcomeMessageSchema,
      required: true,
    },
    buttonActions: {
      type: [InteractiveButtonActionSchema],
      default: [],
    },
    fallbackAction: {
      type: InteractiveFallbackActionSchema,
      default: () => ({
        enabled: true,
        actionType: 'TEXT',
        textMessage: 'Thank you for reaching out! Please pick an option from the menu above or reply to talk to an agent.',
      }),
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

// High-performance compound indexes for tenant-scoped experience lookup
InteractiveExperienceSchema.index({ tenantId: 1, enabled: 1, updatedAt: -1, _id: -1 });
InteractiveExperienceSchema.index({ tenantId: 1, createdAt: -1 });

export const InteractiveExperience = model<IInteractiveExperience>(
  'InteractiveExperience',
  InteractiveExperienceSchema
);
