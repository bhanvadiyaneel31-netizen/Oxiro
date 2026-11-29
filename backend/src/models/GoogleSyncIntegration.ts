import mongoose, { Document, Schema, Types } from 'mongoose';

export type GoogleSyncStatus = 'DISCONNECTED' | 'CONNECTED' | 'SYNCING' | 'ERROR';

export interface IGoogleSyncIntegration extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  connected: boolean;
  googleEmail?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiry?: Date;
  lastSyncedAt?: Date;
  status: GoogleSyncStatus;
  lastError?: string;
  syncedContactsCount?: number;
  createdAt: Date;
  updatedAt: Date;
}

const GoogleSyncIntegrationSchema = new Schema<IGoogleSyncIntegration>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      unique: true,
      index: true,
    },
    connected: {
      type: Boolean,
      default: false,
    },
    googleEmail: {
      type: String,
      trim: true,
      lowercase: true,
    },
    accessToken: {
      type: String,
      trim: true,
    },
    refreshToken: {
      type: String,
      trim: true,
    },
    tokenExpiry: {
      type: Date,
    },
    lastSyncedAt: {
      type: Date,
    },
    status: {
      type: String,
      enum: ['DISCONNECTED', 'CONNECTED', 'SYNCING', 'ERROR'],
      default: 'DISCONNECTED',
      required: true,
    },
    lastError: {
      type: String,
      trim: true,
    },
    syncedContactsCount: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

export const GoogleSyncIntegration =
  mongoose.models.GoogleSyncIntegration ||
  mongoose.model<IGoogleSyncIntegration>('GoogleSyncIntegration', GoogleSyncIntegrationSchema);

export default GoogleSyncIntegration;

