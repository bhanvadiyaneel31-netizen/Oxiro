import mongoose, { Document, Schema, Types } from 'mongoose';

export type WhatsAppAccountStatus = 'ACTIVE' | 'INACTIVE';

export interface IWhatsAppAccount extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  wabaId: string;
  businessId?: string;
  name?: string;
  status: WhatsAppAccountStatus;
  accessToken?: string;
  createdAt: Date;
  updatedAt: Date;
}

const WhatsAppAccountSchema = new Schema<IWhatsAppAccount>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    wabaId: {
      type: String,
      required: [true, 'wabaId is required'],
      trim: true,
    },
    businessId: {
      type: String,
      trim: true,
    },
    name: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE'],
      default: 'ACTIVE',
      required: true,
    },
    accessToken: {
      type: String,
      select: false, // Security: do not expose or return in queries by default
    },
  },
  {
    timestamps: true,
  }
);

// Compound index for querying accounts inside a tenant
WhatsAppAccountSchema.index({ tenantId: 1, wabaId: 1 });

export const WhatsAppAccount =
  mongoose.models.WhatsAppAccount ||
  mongoose.model<IWhatsAppAccount>('WhatsAppAccount', WhatsAppAccountSchema);
export default WhatsAppAccount;
