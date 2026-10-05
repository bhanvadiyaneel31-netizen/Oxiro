import { Types } from 'mongoose';
import {
  Order,
  IOrder,
  OrderStatus,
  PaymentStatus,
  OrderSource,
  ORDER_STATUS_TRANSITIONS,
  PAYMENT_STATUS_TRANSITIONS,
} from '../../models/Order';
import { Contact } from '../../models/Contact';
import { Conversation } from '../../models/Conversation';
import { Agent } from '../../models/Agent';
import { orderNumberService } from './orderNumber.service';
import { computeOrderMoney, OrderItemInput } from './orderMoney.service';
import { logger } from '../../utils/logger';

// ─── DTOs ─────────────────────────────────────────────────────────────────────

export interface CreateOrderDto {
  tenantId: string | Types.ObjectId;
  contactId: string | Types.ObjectId;
  conversationId?: string | Types.ObjectId;
  assignedAgentId?: string | Types.ObjectId;
  items: OrderItemInput[];
  discount?: number;
  tax?: number;
  shippingFee?: number;
  currency?: string;
  paymentMethod?: string;
  source?: OrderSource;
  notes?: string;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
  actor?: string;
}

export interface UpdateOrderDto {
  notes?: string;
  paymentMethod?: string;
  assignedAgentId?: string | Types.ObjectId | null;
  metadata?: Record<string, unknown>;
  actor?: string;
}

export interface TransitionStatusDto {
  newStatus: OrderStatus;
  reason?: string;
  actor?: string;
}

export interface TransitionPaymentDto {
  newPaymentStatus: PaymentStatus;
  paymentMethod?: string;
  reason?: string;
  actor?: string;
}

export interface ListOrdersOptions {
  status?: OrderStatus;
  paymentStatus?: PaymentStatus;
  contactId?: string;
  assignedAgentId?: string;
  source?: OrderSource;
  orderNumber?: string;
  startDate?: Date;
  endDate?: Date;
  cursor?: string;       // ISO date string (createdAt cursor)
  limit?: number;
}

// ─── Service ──────────────────────────────────────────────────────────────────

export class OrderService {

  /**
   * Appends an immutable audit event to the order.
   */
  private addAudit(
    order: IOrder,
    event: string,
    opts?: {
      actor?: string;
      previousState?: string;
      newState?: string;
      reason?: string;
      details?: Record<string, unknown>;
    }
  ): void {
    order.auditTrail.push({
      event,
      timestamp: new Date(),
      actor: opts?.actor,
      previousState: opts?.previousState,
      newState: opts?.newState,
      reason: opts?.reason,
      details: opts?.details,
    });

    logger.info(`📋 [OrderAudit] ${event}`, {
      tenantId: String(order.tenantId),
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      ...opts,
    });
  }

  // ─── Create ───────────────────────────────────────────────────────────────

  public async createOrder(dto: CreateOrderDto): Promise<IOrder> {
    const tenantObjectId  = new Types.ObjectId(String(dto.tenantId));
    const contactObjectId = new Types.ObjectId(String(dto.contactId));

    // 1. Idempotency: return existing order if same tenant + key already exists
    if (dto.idempotencyKey) {
      const existing = await Order.findOne({
        tenantId: tenantObjectId,
        idempotencyKey: dto.idempotencyKey,
      });
      if (existing) {
        logger.info('[Order] Idempotent request — returning existing order', {
          tenantId: String(tenantObjectId),
          idempotencyKey: dto.idempotencyKey,
          orderId: String(existing._id),
        });
        return existing;
      }
    }

    // 2. Verify contact belongs to tenant
    const contact = await Contact.findOne({
      _id: contactObjectId,
      tenantId: tenantObjectId,
    });
    if (!contact) {
      throw new Error('Contact not found for this tenant');
    }

    // 3. Verify conversation if provided
    if (dto.conversationId) {
      const convId = new Types.ObjectId(String(dto.conversationId));
      const conv = await Conversation.findOne({
        _id: convId,
        tenantId: tenantObjectId,
      });
      if (!conv) {
        throw new Error('Conversation not found for this tenant');
      }
    }

    // 4. Verify agent if provided
    if (dto.assignedAgentId) {
      const agentId = new Types.ObjectId(String(dto.assignedAgentId));
      const agent = await Agent.findOne({
        _id: agentId,
        tenantId: tenantObjectId,
        status: 'ACTIVE',
      });
      if (!agent) {
        throw new Error('Active agent not found for this tenant');
      }
    }

    // 5. Server-side money computation (never trust client totals)
    const currency = (dto.currency || 'INR').toUpperCase();
    const money = computeOrderMoney({
      items: dto.items,
      discount: dto.discount,
      tax: dto.tax,
      shippingFee: dto.shippingFee,
      currency,
    });

    // 6. Generate collision-safe order number
    const orderNumber = await orderNumberService.generate(tenantObjectId);

    // 7. Create order document
    const order = new Order({
      tenantId: tenantObjectId,
      orderNumber,
      contactId: contactObjectId,
      conversationId:  dto.conversationId  ? new Types.ObjectId(String(dto.conversationId))  : null,
      assignedAgentId: dto.assignedAgentId ? new Types.ObjectId(String(dto.assignedAgentId)) : null,
      items:       money.items,
      subtotal:    money.subtotal,
      discount:    money.discount,
      tax:         money.tax,
      shippingFee: money.shippingFee,
      total:       money.total,
      currency:    money.currency,
      status:       'PENDING',
      paymentStatus: 'PENDING',
      paymentMethod: dto.paymentMethod,
      source:        dto.source || 'MANUAL',
      notes:         dto.notes,
      metadata:      dto.metadata,
      idempotencyKey: dto.idempotencyKey,
      auditTrail: [],
    });

    this.addAudit(order, 'ORDER_CREATED', {
      actor: dto.actor,
      details: {
        orderNumber,
        contactId: String(contactObjectId),
        total: money.total,
        currency: money.currency,
        source: dto.source || 'MANUAL',
      },
    });

    try {
      await order.save();
      return order;
    } catch (err: any) {
      if (err?.code === 11000 && dto.idempotencyKey) {
        const existing = await Order.findOne({
          tenantId: tenantObjectId,
          idempotencyKey: dto.idempotencyKey,
        });
        if (existing) return existing;
      }
      throw err;
    }
  }

  // ─── Read ────────────────────────────────────────────────────────────────

  public async getOrder(
    tenantId: string | Types.ObjectId,
    orderId: string | Types.ObjectId
  ): Promise<IOrder> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const orderObjectId  = new Types.ObjectId(String(orderId));

    const order = await Order.findOne({
      _id: orderObjectId,
      tenantId: tenantObjectId,
    });

    if (!order) {
      throw new Error('Order not found for this tenant');
    }
    return order;
  }

  public async getOrderByNumber(
    tenantId: string | Types.ObjectId,
    orderNumber: string
  ): Promise<IOrder> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const order = await Order.findOne({
      tenantId: tenantObjectId,
      orderNumber: orderNumber.toUpperCase().trim(),
    });
    if (!order) {
      throw new Error(`Order ${orderNumber} not found for this tenant`);
    }
    return order;
  }

  public async listOrders(
    tenantId: string | Types.ObjectId,
    options: ListOrdersOptions = {}
  ): Promise<{ orders: IOrder[]; nextCursor: string | null; hasMore: boolean }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const limit = Math.min(Math.max(options.limit || 50, 1), 100);

    const query: Record<string, unknown> = { tenantId: tenantObjectId };

    if (options.status)        query.status        = options.status;
    if (options.paymentStatus) query.paymentStatus = options.paymentStatus;
    if (options.source)        query.source        = options.source;

    if (options.contactId && Types.ObjectId.isValid(options.contactId)) {
      query.contactId = new Types.ObjectId(options.contactId);
    }
    if (options.assignedAgentId && Types.ObjectId.isValid(options.assignedAgentId)) {
      query.assignedAgentId = new Types.ObjectId(options.assignedAgentId);
    }
    if (options.orderNumber) {
      query.orderNumber = options.orderNumber.toUpperCase().trim();
    }

    // Date range filter
    if (options.startDate || options.endDate) {
      const dateFilter: Record<string, Date> = {};
      if (options.startDate) dateFilter.$gte = options.startDate;
      if (options.endDate)   dateFilter.$lte = options.endDate;
      query.createdAt = dateFilter;
    }

    // Cursor-based pagination (createdAt descending)
    if (options.cursor) {
      const cursorDate = new Date(options.cursor);
      if (!isNaN(cursorDate.getTime())) {
        query.createdAt = { ...(query.createdAt as object || {}), $lt: cursorDate };
      }
    }

    const orders = await Order.find(query)
      .sort({ createdAt: -1 })
      .limit(limit + 1);

    const hasMore = orders.length > limit;
    const items   = hasMore ? orders.slice(0, limit) : orders;
    const nextCursor = hasMore && items.length > 0
      ? items[items.length - 1].createdAt.toISOString()
      : null;

    return { orders: items, nextCursor, hasMore };
  }

  // ─── Update ───────────────────────────────────────────────────────────────

  public async updateOrder(
    tenantId: string | Types.ObjectId,
    orderId: string | Types.ObjectId,
    dto: UpdateOrderDto
  ): Promise<IOrder> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const orderObjectId  = new Types.ObjectId(String(orderId));

    const order = await Order.findOne({ _id: orderObjectId, tenantId: tenantObjectId });
    if (!order) throw new Error('Order not found for this tenant');

    // Validate agent if being re-assigned
    if (dto.assignedAgentId !== undefined) {
      if (dto.assignedAgentId === null) {
        order.assignedAgentId = null;
      } else {
        const agentId = new Types.ObjectId(String(dto.assignedAgentId));
        const agent = await Agent.findOne({ _id: agentId, tenantId: tenantObjectId, status: 'ACTIVE' });
        if (!agent) throw new Error('Active agent not found for this tenant');
        order.assignedAgentId = agentId;
      }
    }

    if (dto.notes !== undefined)         order.notes = dto.notes;
    if (dto.paymentMethod !== undefined) order.paymentMethod = dto.paymentMethod;
    if (dto.metadata !== undefined)      order.metadata = dto.metadata;

    this.addAudit(order, 'ORDER_UPDATED', { actor: dto.actor });

    await order.save();
    return order;
  }

  // ─── Status Transition ────────────────────────────────────────────────────

  public async transitionStatus(
    tenantId: string | Types.ObjectId,
    orderId: string | Types.ObjectId,
    dto: TransitionStatusDto
  ): Promise<IOrder> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const orderObjectId  = new Types.ObjectId(String(orderId));

    const order = await Order.findOne({ _id: orderObjectId, tenantId: tenantObjectId });
    if (!order) throw new Error('Order not found for this tenant');

    const currentStatus = order.status as OrderStatus;
    const validNext     = ORDER_STATUS_TRANSITIONS[currentStatus];

    if (!validNext.includes(dto.newStatus)) {
      throw new Error(
        `Cannot change order status from ${currentStatus} to ${dto.newStatus}. ` +
        `Valid transitions from ${currentStatus}: ${validNext.join(', ') || 'none (terminal state)'}.`
      );
    }

    const previousState = currentStatus;
    order.status = dto.newStatus;

    // Set relevant timestamps
    const now = new Date();
    if (dto.newStatus === 'SHIPPED')    order.shippedAt   = now;
    if (dto.newStatus === 'DELIVERED')  order.deliveredAt = now;
    if (dto.newStatus === 'CANCELLED')  order.cancelledAt = now;

    this.addAudit(order, 'ORDER_STATUS_CHANGED', {
      actor: dto.actor,
      previousState,
      newState: dto.newStatus,
      reason: dto.reason,
    });

    await order.save();
    return order;
  }

  // ─── Payment Transition ───────────────────────────────────────────────────

  public async transitionPayment(
    tenantId: string | Types.ObjectId,
    orderId: string | Types.ObjectId,
    dto: TransitionPaymentDto
  ): Promise<IOrder> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const orderObjectId  = new Types.ObjectId(String(orderId));

    const order = await Order.findOne({ _id: orderObjectId, tenantId: tenantObjectId });
    if (!order) throw new Error('Order not found for this tenant');

    const currentPayment = order.paymentStatus as PaymentStatus;
    const validNext      = PAYMENT_STATUS_TRANSITIONS[currentPayment];

    if (!validNext.includes(dto.newPaymentStatus)) {
      throw new Error(
        `Cannot change payment status from ${currentPayment} to ${dto.newPaymentStatus}. ` +
        `Valid transitions: ${validNext.join(', ') || 'none (terminal state)'}.`
      );
    }

    const previousState = currentPayment;
    order.paymentStatus = dto.newPaymentStatus;

    if (dto.paymentMethod) order.paymentMethod = dto.paymentMethod;

    const now = new Date();
    // Set paidAt only once (preserve historical timestamp)
    if (dto.newPaymentStatus === 'PAID' && !order.paidAt) {
      order.paidAt = now;
    }
    if (dto.newPaymentStatus === 'REFUNDED' && !order.refundedAt) {
      order.refundedAt = now;
    }

    this.addAudit(order, 'PAYMENT_STATUS_CHANGED', {
      actor: dto.actor,
      previousState,
      newState: dto.newPaymentStatus,
      reason: dto.reason,
    });

    await order.save();
    return order;
  }

  // ─── Cancel ───────────────────────────────────────────────────────────────

  public async cancelOrder(
    tenantId: string | Types.ObjectId,
    orderId: string | Types.ObjectId,
    opts: { reason?: string; actor?: string } = {}
  ): Promise<IOrder> {
    return this.transitionStatus(tenantId, orderId, {
      newStatus: 'CANCELLED',
      reason: opts.reason,
      actor: opts.actor,
    });
  }

  // ─── Contact Purchase History ─────────────────────────────────────────────

  public async getContactOrderHistory(
    tenantId: string | Types.ObjectId,
    contactId: string | Types.ObjectId,
    limit: number = 10
  ): Promise<{
    totalOrders: number;
    totalPaidMinorUnits: number;
    currency: string;
    averageOrderValueMinorUnits: number;
    latestOrderNumber: string | null;
    recentOrders: IOrder[];
  }> {
    const tenantObjectId  = new Types.ObjectId(String(tenantId));
    const contactObjectId = new Types.ObjectId(String(contactId));

    // Verify contact belongs to tenant
    const contact = await Contact.findOne({ _id: contactObjectId, tenantId: tenantObjectId });
    if (!contact) throw new Error('Contact not found for this tenant');

    const [totalOrders, recentOrders, paidAgg] = await Promise.all([
      Order.countDocuments({ tenantId: tenantObjectId, contactId: contactObjectId }),
      Order.find({ tenantId: tenantObjectId, contactId: contactObjectId })
        .sort({ createdAt: -1 })
        .limit(Math.min(limit, 50)),
      Order.aggregate([
        {
          $match: {
            tenantId: tenantObjectId,
            contactId: contactObjectId,
            paymentStatus: 'PAID',
          },
        },
        {
          $group: {
            _id: '$currency',
            totalPaid: { $sum: '$total' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const primaryCurrency = paidAgg[0]?._id || 'INR';
    const totalPaidMinorUnits = paidAgg[0]?.totalPaid || 0;
    const paidCount = paidAgg[0]?.count || 0;
    const averageOrderValueMinorUnits = paidCount > 0 ? Math.round(totalPaidMinorUnits / paidCount) : 0;

    return {
      totalOrders,
      totalPaidMinorUnits,
      currency: primaryCurrency,
      averageOrderValueMinorUnits,
      latestOrderNumber: recentOrders[0]?.orderNumber || null,
      recentOrders,
    };
  }
}

export const orderService = new OrderService();
