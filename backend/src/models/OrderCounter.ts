import mongoose, { Document, Schema, Types } from 'mongoose';

/**
 * OrderCounter — atomic per-tenant per-day sequence counter.
 * Used exclusively by orderNumberService to generate collision-safe human-readable order numbers.
 * Format: OX-YYYYMMDD-NNNNNN
 */
export interface IOrderCounter extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  date: string;  // YYYYMMDD — resets daily
  seq: number;   // atomic counter, starts at 1
}

const OrderCounterSchema = new Schema<IOrderCounter>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
    },
    date: {
      type: String,
      required: [true, 'date is required'],
    },
    seq: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: false }
);

// Unique constraint: one counter per tenant per date
OrderCounterSchema.index({ tenantId: 1, date: 1 }, { unique: true });

export const OrderCounter =
  mongoose.models.OrderCounter ||
  mongoose.model<IOrderCounter>('OrderCounter', OrderCounterSchema);
export default OrderCounter;
