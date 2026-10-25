import mongoose, { Document, Schema, Types } from 'mongoose';

export type InvoiceStatus = 'DRAFT' | 'OPEN' | 'PAID' | 'UNCOLLECTIBLE' | 'VOID';

export interface IInvoice extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  invoiceNumber: string;
  amountMinorUnits: number;
  currency: string;
  status: InvoiceStatus;
  issuedAt: Date;
  dueAt?: Date;
  paidAt?: Date;
  periodStart?: Date;
  periodEnd?: Date;
  downloadUrl?: string;
  providerInvoiceId?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const InvoiceSchema = new Schema<IInvoice>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    invoiceNumber: {
      type: String,
      required: [true, 'invoiceNumber is required'],
      trim: true,
    },
    amountMinorUnits: {
      type: Number,
      required: [true, 'amountMinorUnits is required'],
      min: [0, 'amountMinorUnits cannot be negative'],
    },
    currency: {
      type: String,
      required: [true, 'currency is required'],
      default: 'USD',
      uppercase: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['DRAFT', 'OPEN', 'PAID', 'UNCOLLECTIBLE', 'VOID'],
      default: 'OPEN',
      required: true,
      index: true,
    },
    issuedAt: {
      type: Date,
      required: [true, 'issuedAt is required'],
      default: Date.now,
      index: true,
    },
    dueAt: {
      type: Date,
      required: false,
    },
    paidAt: {
      type: Date,
      required: false,
    },
    periodStart: {
      type: Date,
      required: false,
    },
    periodEnd: {
      type: Date,
      required: false,
    },
    downloadUrl: {
      type: String,
      required: false,
      trim: true,
    },
    providerInvoiceId: {
      type: String,
      required: false,
      trim: true,
    },
    notes: {
      type: String,
      required: false,
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes: Tenant-scoped queries and unique invoice number per tenant
InvoiceSchema.index({ tenantId: 1, issuedAt: -1 });
InvoiceSchema.index({ tenantId: 1, invoiceNumber: 1 }, { unique: true });

export const Invoice =
  mongoose.models.Invoice || mongoose.model<IInvoice>('Invoice', InvoiceSchema);

export default Invoice;
