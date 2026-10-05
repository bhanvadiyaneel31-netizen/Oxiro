import mongoose, { Document, Schema, Types } from 'mongoose';

// ─── Status Enums ─────────────────────────────────────────────────────────────

export type OrderStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus =
  | 'PENDING'
  | 'PAID'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_PAID';

export type OrderSource =
  | 'MANUAL'
  | 'WHATSAPP'
  | 'API'
  | 'WEBSITE'
  | 'OTHER';

// ─── State Machine ────────────────────────────────────────────────────────────

/**
 * Valid order status transitions.
 * Terminal states: DELIVERED, CANCELLED
 */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING:    ['CONFIRMED', 'CANCELLED'],
  CONFIRMED:  ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['SHIPPED', 'CANCELLED'],
  SHIPPED:    ['DELIVERED', 'CANCELLED'],
  DELIVERED:  [],
  CANCELLED:  [],
};

/**
 * Valid payment status transitions.
 * Terminal states: REFUNDED
 */
export const PAYMENT_STATUS_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  PENDING:        ['PAID', 'FAILED'],
  PAID:           ['REFUNDED', 'PARTIALLY_PAID'],
  FAILED:         ['PENDING'],
  REFUNDED:       [],
  PARTIALLY_PAID: ['PAID', 'REFUNDED'],
};

// ─── Money Convention ─────────────────────────────────────────────────────────
//
// ALL monetary amounts are stored as INTEGER MINOR UNITS to avoid floating-point errors.
// Example: Rs.699.50 INR stored as 69950 (minor unit = paise for INR, cents for USD).
// The currency field (ISO 4217) determines the minor unit divisor.

// ─── Item ─────────────────────────────────────────────────────────────────────

export interface IOrderItem {
  productId?: string;
  name: string;
  sku?: string;
  quantity: number;        // integer > 0
  unitPrice: number;       // minor units, >= 0
  discount: number;        // minor units, >= 0
  tax: number;             // minor units, >= 0
  lineTotal: number;       // minor units: (unitPrice * quantity) - discount + tax
}

// ─── Audit Event ──────────────────────────────────────────────────────────────

export interface IOrderAuditEvent {
  event: string;
  timestamp: Date;
  actor?: string;
  previousState?: string;
  newState?: string;
  reason?: string;
  details?: Record<string, unknown>;
}

// ─── Main Document Interface ──────────────────────────────────────────────────

export interface IOrder extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  orderNumber: string;
  contactId: Types.ObjectId;
  conversationId?: Types.ObjectId | null;
  assignedAgentId?: Types.ObjectId | null;
  items: IOrderItem[];
  subtotal: number;
  discount: number;
  tax: number;
  shippingFee: number;
  total: number;
  currency: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod?: string;
  source: OrderSource;
  notes?: string;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
  paidAt?: Date | null;
  shippedAt?: Date | null;
  deliveredAt?: Date | null;
  cancelledAt?: Date | null;
  refundedAt?: Date | null;
  auditTrail: IOrderAuditEvent[];
  createdAt: Date;
  updatedAt: Date;
}

// ─── Sub-schemas ──────────────────────────────────────────────────────────────

const OrderItemSchema = new Schema<IOrderItem>(
  {
    productId: { type: String, trim: true },
    name: { type: String, required: [true, 'Item name is required'], trim: true },
    sku:  { type: String, trim: true },
    quantity:  { type: Number, required: true, min: [1, 'Quantity must be >= 1'] },
    unitPrice: { type: Number, required: true, min: [0, 'Unit price cannot be negative'] },
    discount:  { type: Number, default: 0, min: [0, 'Item discount cannot be negative'] },
    tax:       { type: Number, default: 0, min: [0, 'Item tax cannot be negative'] },
    lineTotal: { type: Number, required: true, min: [0, 'Line total cannot be negative'] },
  },
  { _id: false }
);

const OrderAuditEventSchema = new Schema<IOrderAuditEvent>(
  {
    event:         { type: String, required: true, trim: true },
    timestamp:     { type: Date, default: Date.now },
    actor:         { type: String, trim: true },
    previousState: { type: String, trim: true },
    newState:      { type: String, trim: true },
    reason:        { type: String, trim: true },
    details:       { type: Schema.Types.Mixed },
  },
  { _id: false }
);

// ─── Main Schema ──────────────────────────────────────────────────────────────

const OrderSchema = new Schema<IOrder>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    orderNumber: {
      type: String,
      required: [true, 'orderNumber is required'],
      trim: true,
    },
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'Contact',
      required: [true, 'contactId is required'],
      index: true,
    },
    conversationId:  { type: Schema.Types.ObjectId, ref: 'Conversation', default: null },
    assignedAgentId: { type: Schema.Types.ObjectId, ref: 'Agent', default: null },
    items: { type: [OrderItemSchema], required: [true, 'At least one item is required'] },
    subtotal:    { type: Number, required: true, min: [0, 'Subtotal cannot be negative'] },
    discount:    { type: Number, default: 0, min: [0, 'Discount cannot be negative'] },
    tax:         { type: Number, default: 0, min: [0, 'Tax cannot be negative'] },
    shippingFee: { type: Number, default: 0, min: [0, 'Shipping fee cannot be negative'] },
    total:       { type: Number, required: true, min: [0, 'Total cannot be negative'] },
    currency: {
      type: String,
      required: [true, 'Currency is required'],
      trim: true,
      uppercase: true,
      default: 'INR',
      minlength: [3, 'Currency must be ISO 4217'],
      maxlength: [3, 'Currency must be ISO 4217'],
    },
    status: {
      type: String,
      enum: ['PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
      default: 'PENDING',
      required: true,
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ['PENDING', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_PAID'],
      default: 'PENDING',
      required: true,
      index: true,
    },
    paymentMethod: { type: String, trim: true },
    source: {
      type: String,
      enum: ['MANUAL', 'WHATSAPP', 'API', 'WEBSITE', 'OTHER'],
      default: 'MANUAL',
      required: true,
    },
    notes:    { type: String, trim: true },
    metadata: { type: Schema.Types.Mixed },
    idempotencyKey: { type: String, trim: true, sparse: true },
    paidAt:       { type: Date, default: null },
    shippedAt:    { type: Date, default: null },
    deliveredAt:  { type: Date, default: null },
    cancelledAt:  { type: Date, default: null },
    refundedAt:   { type: Date, default: null },
    auditTrail: { type: [OrderAuditEventSchema], default: [] },
  },
  { timestamps: true }
);

// ─── Indexes ──────────────────────────────────────────────────────────────────

OrderSchema.index({ tenantId: 1, orderNumber: 1 }, { unique: true });
OrderSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
OrderSchema.index({ tenantId: 1, createdAt: -1 });
OrderSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
OrderSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
OrderSchema.index({ tenantId: 1, paymentStatus: 1, createdAt: -1 });
OrderSchema.index({ tenantId: 1, paymentStatus: 1, paidAt: -1 });

export const Order =
  mongoose.models.Order || mongoose.model<IOrder>('Order', OrderSchema);
export default Order;
