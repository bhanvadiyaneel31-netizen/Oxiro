import mongoose, { Document, Schema, Types } from 'mongoose';

export type UserRole = 'ADMIN' | 'AGENT';
export type UserStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';

export interface IUserApiKey {
  name: string;
  keyHash: string;
  preview: string;
  createdAt: Date;
  lastUsedAt?: Date;
}

export interface IUser extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  email: string;
  passwordHash?: string;
  role: UserRole;
  displayName: string;
  status: UserStatus;
  apiKeys: IUserApiKey[];
  createdAt: Date;
  updatedAt: Date;
}

const ApiKeySubSchema = new Schema<IUserApiKey>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    keyHash: {
      type: String,
      required: true,
    },
    preview: {
      type: String,
      required: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
    lastUsedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: true }
);

const UserSchema = new Schema<IUser>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    email: {
      type: String,
      required: [true, 'email is required'],
      trim: true,
      lowercase: true,
    },
    passwordHash: {
      type: String,
      select: false, // Prevent accidental leakage in query projections
    },
    role: {
      type: String,
      enum: ['ADMIN', 'AGENT'],
      default: 'AGENT',
      required: true,
    },
    displayName: {
      type: String,
      required: [true, 'displayName is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE', 'SUSPENDED'],
      default: 'ACTIVE',
      required: true,
      index: true,
    },
    apiKeys: {
      type: [ApiKeySubSchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

// Enforce unique email per tenant
UserSchema.index({ tenantId: 1, email: 1 }, { unique: true });
UserSchema.index({ 'apiKeys.keyHash': 1 }, { sparse: true });

export const User =
  mongoose.models.User || mongoose.model<IUser>('User', UserSchema);

export default User;
