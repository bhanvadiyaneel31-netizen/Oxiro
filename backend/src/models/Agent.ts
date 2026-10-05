import mongoose, { Document, Schema, Types } from 'mongoose';

export type AgentRole = 'ADMIN' | 'AGENT';
export type AgentStatus = 'ACTIVE' | 'INACTIVE';

export interface IAgent extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  userId?: Types.ObjectId | string;
  displayName: string;
  email?: string;
  role: AgentRole;
  status: AgentStatus;
  isOnline: boolean;
  maxOpenConversations: number;
  lastAutoAssignmentAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const AgentSchema = new Schema<IAgent>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    userId: {
      type: Schema.Types.Mixed,
      trim: true,
    },
    displayName: {
      type: String,
      required: [true, 'displayName is required'],
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
    },
    role: {
      type: String,
      enum: ['ADMIN', 'AGENT'],
      default: 'AGENT',
      required: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE'],
      default: 'ACTIVE',
      required: true,
      index: true,
    },
    isOnline: {
      type: Boolean,
      default: true,
      index: true,
    },
    maxOpenConversations: {
      type: Number,
      default: 10,
      min: 1,
    },
    lastAutoAssignmentAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes for tenant isolation and workload / round-robin queries
AgentSchema.index({ tenantId: 1, status: 1, isOnline: 1, lastAutoAssignmentAt: 1 });
AgentSchema.index({ tenantId: 1, email: 1 }, { sparse: true });
AgentSchema.index({ tenantId: 1, userId: 1 }, { sparse: true });

export const Agent =
  mongoose.models.Agent || mongoose.model<IAgent>('Agent', AgentSchema);
export default Agent;
