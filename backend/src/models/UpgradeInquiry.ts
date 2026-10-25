import mongoose, { Document, Schema, Types } from 'mongoose';

export type UpgradeInquiryStatus = 'PENDING' | 'CONTACTED' | 'RESOLVED';

export interface IUpgradeInquiry extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  userId: Types.ObjectId;
  requestedPlanId: string;
  contactEmail: string;
  companyName?: string;
  contactPhone?: string;
  notes?: string;
  status: UpgradeInquiryStatus;
  createdAt: Date;
  updatedAt: Date;
}

const UpgradeInquirySchema = new Schema<IUpgradeInquiry>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    requestedPlanId: {
      type: String,
      required: [true, 'requestedPlanId is required'],
      trim: true,
    },
    contactEmail: {
      type: String,
      required: [true, 'contactEmail is required'],
      trim: true,
      lowercase: true,
    },
    companyName: {
      type: String,
      trim: true,
    },
    contactPhone: {
      type: String,
      trim: true,
    },
    notes: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'CONTACTED', 'RESOLVED'],
      default: 'PENDING',
      required: true,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

UpgradeInquirySchema.index({ tenantId: 1, createdAt: -1 });
UpgradeInquirySchema.index({ tenantId: 1, requestedPlanId: 1, status: 1 });

export const UpgradeInquiry =
  mongoose.models.UpgradeInquiry ||
  mongoose.model<IUpgradeInquiry>('UpgradeInquiry', UpgradeInquirySchema);

export default UpgradeInquiry;
