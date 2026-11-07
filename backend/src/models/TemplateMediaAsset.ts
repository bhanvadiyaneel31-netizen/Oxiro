import mongoose, { Document, Schema, Types } from 'mongoose';

export type TemplateMediaHeaderFormat = 'IMAGE' | 'VIDEO' | 'DOCUMENT';
export type TemplateMediaStorageStatus = 'STORED' | 'PENDING' | 'DELETED';

export interface ITemplateMediaAsset extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  templateId?: Types.ObjectId;
  gridFsFileId: Types.ObjectId;
  originalFilename: string;
  detectedMimeType: string;
  headerFormat: TemplateMediaHeaderFormat;
  sizeBytes: number;
  sha256: string;
  storageStatus: TemplateMediaStorageStatus;
  metaHandle?: string;
  metaHandleExpiresAt?: Date;
  metaHandleWabaId?: string;
  whatsappMediaId?: string;
  whatsappMediaExpiresAt?: Date;
  whatsappMediaPhoneNumberId?: string;
  uploaderId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const TemplateMediaAssetSchema = new Schema<ITemplateMediaAsset>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    templateId: {
      type: Schema.Types.ObjectId,
      ref: 'Template',
      index: true,
    },
    gridFsFileId: {
      type: Schema.Types.ObjectId,
      required: [true, 'gridFsFileId is required'],
    },
    originalFilename: {
      type: String,
      required: [true, 'originalFilename is required'],
      trim: true,
    },
    detectedMimeType: {
      type: String,
      required: [true, 'detectedMimeType is required'],
      trim: true,
    },
    headerFormat: {
      type: String,
      enum: ['IMAGE', 'VIDEO', 'DOCUMENT'],
      required: [true, 'headerFormat is required'],
    },
    sizeBytes: {
      type: Number,
      required: [true, 'sizeBytes is required'],
      min: 1,
    },
    sha256: {
      type: String,
      required: [true, 'sha256 is required'],
      trim: true,
    },
    storageStatus: {
      type: String,
      enum: ['STORED', 'PENDING', 'DELETED'],
      default: 'STORED',
      required: true,
      index: true,
    },
    metaHandle: {
      type: String,
      trim: true,
    },
    metaHandleExpiresAt: {
      type: Date,
    },
    metaHandleWabaId: {
      type: String,
      trim: true,
    },
    whatsappMediaId: {
      type: String,
      trim: true,
    },
    whatsappMediaExpiresAt: {
      type: Date,
    },
    whatsappMediaPhoneNumberId: {
      type: String,
      trim: true,
    },
    uploaderId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for optimal tenant-scoped lookups
TemplateMediaAssetSchema.index({ tenantId: 1, _id: 1 });
TemplateMediaAssetSchema.index({ tenantId: 1, templateId: 1 });
TemplateMediaAssetSchema.index({ tenantId: 1, storageStatus: 1 });
TemplateMediaAssetSchema.index({ tenantId: 1, whatsappMediaPhoneNumberId: 1 });

export const TemplateMediaAsset =
  mongoose.models.TemplateMediaAsset ||
  mongoose.model<ITemplateMediaAsset>('TemplateMediaAsset', TemplateMediaAssetSchema);
export default TemplateMediaAsset;
