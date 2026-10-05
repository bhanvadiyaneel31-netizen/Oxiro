import mongoose, { Document, Schema, Types } from 'mongoose';

export type WhatsAppNumberStatus = 'ACTIVE' | 'INACTIVE';

export interface IWhatsAppNumber extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  whatsappAccountId: Types.ObjectId;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName?: string;
  status: WhatsAppNumberStatus;
  qualityRating?: string;
  messagingTier?: string;
  messagingLimit?: number;
  createdAt: Date;
  updatedAt: Date;
}

const WhatsAppNumberSchema = new Schema<IWhatsAppNumber>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    whatsappAccountId: {
      type: Schema.Types.ObjectId,
      ref: 'WhatsAppAccount',
      required: [true, 'whatsappAccountId is required'],
      index: true,
    },
    phoneNumberId: {
      type: String,
      required: [true, 'phoneNumberId is required'],
      trim: true,
      index: true,
    },
    displayPhoneNumber: {
      type: String,
      required: [true, 'displayPhoneNumber is required'],
      trim: true,
    },
    verifiedName: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE'],
      default: 'ACTIVE',
      required: true,
    },
    qualityRating: {
      type: String,
      trim: true,
    },
    messagingTier: {
      type: String,
      trim: true,
    },
    messagingLimit: {
      type: Number,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes
WhatsAppNumberSchema.index({ tenantId: 1, phoneNumberId: 1 }, { unique: true });
WhatsAppNumberSchema.index({ tenantId: 1, whatsappAccountId: 1 });

export const WhatsAppNumber =
  mongoose.models.WhatsAppNumber ||
  mongoose.model<IWhatsAppNumber>('WhatsAppNumber', WhatsAppNumberSchema);
export default WhatsAppNumber;
