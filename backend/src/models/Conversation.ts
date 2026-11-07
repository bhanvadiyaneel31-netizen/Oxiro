import mongoose, { Document, Schema, Types } from 'mongoose';

export type ConversationStatus = 'OPEN' | 'CLOSED';
export type AssignmentStatus = 'UNASSIGNED' | 'ASSIGNED';
export type AssignmentMethod = 'MANUAL' | 'STICKY' | 'ROUND_ROBIN' | 'WORKLOAD';

export interface IConversationMetadata {
  firstResponseTimeSeconds?: number;
  resolutionTimeSeconds?: number;
}

export interface IConversation extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  contactId: Types.ObjectId;
  whatsappNumberId: Types.ObjectId;
  status: ConversationStatus;
  assignmentStatus: AssignmentStatus;
  assignedAgentId?: Types.ObjectId | null;
  lastAssignmentMethod?: AssignmentMethod | null;
  isBotPaused: boolean;
  botPausedUntil?: Date | null;
  handoffWindowMinutes: number;
  unreadCount: number;
  firstInboundAt?: Date | null;
  firstResponseAt?: Date | null;
  closedAt?: Date | null;
  metadata?: IConversationMetadata;
  lastMessageAt?: Date;
  conversationWindowUntil?: Date;
  serviceWindowExpiresAt?: Date;
  lastInboundMessageAt?: Date;
  isServiceWindowOpen?: boolean;
  lastInboundMessageId?: string;
  unreadInboundMessageIds?: string[];
  processedInboundMessageIds?: string[];
  lastReadAt?: Date | null;
  isMarkedUnread?: boolean;
  markedUnreadAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const ConversationSchema = new Schema<IConversation>(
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
    whatsappNumberId: {
      type: Schema.Types.ObjectId,
      ref: 'WhatsAppNumber',
      required: [true, 'whatsappNumberId is required'],
      index: true,
    },
    status: {
      type: String,
      enum: ['OPEN', 'CLOSED'],
      default: 'OPEN',
      required: true,
      index: true,
    },
    assignmentStatus: {
      type: String,
      enum: ['UNASSIGNED', 'ASSIGNED'],
      default: 'UNASSIGNED',
      required: true,
      index: true,
    },
    assignedAgentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
      index: true,
    },
    lastAssignmentMethod: {
      type: String,
      enum: ['MANUAL', 'STICKY', 'ROUND_ROBIN', 'WORKLOAD'],
      default: null,
    },
    isBotPaused: {
      type: Boolean,
      default: false,
      index: true,
    },
    botPausedUntil: {
      type: Date,
      default: null,
    },
    handoffWindowMinutes: {
      type: Number,
      default: 30,
      min: 5,
      max: 120,
    },
    unreadCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    firstInboundAt: {
      type: Date,
      default: null,
    },
    firstResponseAt: {
      type: Date,
      default: null,
    },
    closedAt: {
      type: Date,
      default: null,
    },
    metadata: {
      firstResponseTimeSeconds: { type: Number },
      resolutionTimeSeconds: { type: Number },
    },
    lastMessageAt: {
      type: Date,
    },
    conversationWindowUntil: {
      type: Date,
    },
    serviceWindowExpiresAt: {
      type: Date,
      index: true,
    },
    lastInboundMessageAt: {
      type: Date,
      index: true,
    },
    lastInboundMessageId: {
      type: String,
      trim: true,
      index: true,
    },
    unreadInboundMessageIds: {
      type: [String],
      default: [],
    },
    processedInboundMessageIds: {
      type: [String],
      default: [],
    },
    lastReadAt: {
      type: Date,
      default: null,
    },
    isMarkedUnread: {
      type: Boolean,
      default: false,
      index: true,
    },
    markedUnreadAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual for real-time customer service window status
ConversationSchema.virtual('isServiceWindowOpen').get(function (this: IConversation) {
  const expiresAt = this.serviceWindowExpiresAt || this.conversationWindowUntil;
  return Boolean(expiresAt && new Date(expiresAt).getTime() > Date.now());
});

// Required indexes
ConversationSchema.index({ tenantId: 1, contactId: 1 });
ConversationSchema.index({ tenantId: 1, whatsappNumberId: 1 });
ConversationSchema.index({ tenantId: 1, status: 1, lastMessageAt: -1 });
ConversationSchema.index({ tenantId: 1, assignedAgentId: 1, status: 1 });
ConversationSchema.index({ tenantId: 1, assignmentStatus: 1, lastMessageAt: -1 });
ConversationSchema.index({ tenantId: 1, lastMessageAt: -1, _id: -1 });
ConversationSchema.index({ tenantId: 1, isBotPaused: 1, botPausedUntil: 1 });
ConversationSchema.index({ tenantId: 1, isMarkedUnread: 1, lastMessageAt: -1 });
ConversationSchema.index({ tenantId: 1, serviceWindowExpiresAt: 1 });


export const Conversation =
  mongoose.models.Conversation ||
  mongoose.model<IConversation>('Conversation', ConversationSchema);
export default Conversation;
