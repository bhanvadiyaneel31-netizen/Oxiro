import mongoose, { Document, Schema, Types } from 'mongoose';

export interface ICannedResponse extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  title?: string;
  shortcut: string;
  content: string;
  category?: string;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const CannedResponseSchema = new Schema<ICannedResponse>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
    },
    shortcut: {
      type: String,
      required: [true, 'Shortcut is required'],
      trim: true,
      lowercase: true,
    },
    content: {
      type: String,
      required: [true, 'Content is required'],
      trim: true,
    },
    category: {
      type: String,
      trim: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual title field for API backwards-compatibility with frontend
CannedResponseSchema.virtual('title').get(function (this: ICannedResponse) {
  return this.name;
});

// Indexes: tenant-scoped unique shortcut
CannedResponseSchema.index({ tenantId: 1, shortcut: 1 }, { unique: true });
CannedResponseSchema.index({ tenantId: 1, name: 1 });

export const CannedResponse =
  mongoose.models.CannedResponse ||
  mongoose.model<ICannedResponse>('CannedResponse', CannedResponseSchema);
export default CannedResponse;
