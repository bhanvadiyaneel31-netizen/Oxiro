import mongoose, { Document, Schema, Types } from 'mongoose';

export type TenantStatus = 'ACTIVE' | 'SUSPENDED' | 'TRIAL';

export interface ITenantSettings {
  routing?: {
    assignmentMode?: 'STICKY' | 'ROUND_ROBIN' | 'WORKLOAD';
    handoffWindowMinutes?: number;
    stickyRoutingDays?: number;
  };
}

export interface ITenant extends Document {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  status: TenantStatus;
  settings?: ITenantSettings;
  createdAt: Date;
  updatedAt: Date;
}

const TenantSchema = new Schema<ITenant>(
  {
    name: {
      type: String,
      required: [true, 'Tenant name is required'],
      trim: true,
    },
    slug: {
      type: String,
      required: [true, 'Tenant slug is required'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'SUSPENDED', 'TRIAL'],
      default: 'TRIAL',
      required: true,
    },
    settings: {
      routing: {
        assignmentMode: {
          type: String,
          enum: ['STICKY', 'ROUND_ROBIN', 'WORKLOAD'],
          default: 'ROUND_ROBIN',
        },
        handoffWindowMinutes: {
          type: Number,
          default: 30,
          min: 5,
          max: 120,
        },
        stickyRoutingDays: {
          type: Number,
          default: 14,
          min: 1,
          max: 90,
        },
      },
    },
  },
  {
    timestamps: true,
  }
);


export const Tenant =
  mongoose.models.Tenant || mongoose.model<ITenant>('Tenant', TenantSchema);
export default Tenant;
