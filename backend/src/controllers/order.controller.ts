import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { orderService } from '../services/orders/order.service';
import { revenueService, RevenuePreset } from '../services/orders/revenue.service';
import { orderNotificationService } from '../services/orders/orderNotification.service';
import { fromMinorUnits } from '../services/orders/orderMoney.service';
import { logger } from '../utils/logger';
import { OrderStatus, PaymentStatus, OrderSource } from '../models/Order';

/**
 * Extracts and validates tenantId from request context.
 * Reads: x-tenant-id header → query.tenantId → body.tenantId
 */
function extractTenantId(req: Request): Types.ObjectId {
  const rawTenantId =
    (req.headers['x-tenant-id'] as string) ||
    (req.query.tenantId as string) ||
    (req.body?.tenantId as string);

  if (!rawTenantId || !Types.ObjectId.isValid(rawTenantId)) {
    throw new Error('Valid tenantId is required (x-tenant-id header, query param, or body)');
  }
  return new Types.ObjectId(rawTenantId);
}

/**
 * Formats money values in an order for client-facing responses.
 * Converts minor units to decimal strings for display.
 */
function formatOrderMoney(order: any, currency: string): object {
  const fmt = (v: number) => fromMinorUnits(v, currency);
  return {
    subtotal:    fmt(order.subtotal),
    discount:    fmt(order.discount),
    tax:         fmt(order.tax),
    shippingFee: fmt(order.shippingFee),
    total:       fmt(order.total),
    currency,
  };
}

// ─── POST /api/orders ─────────────────────────────────────────────────────────

export const createOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const idempotencyKey = req.headers['idempotency-key'] as string | undefined;

    const order = await orderService.createOrder({
      tenantId,
      contactId:       req.body.contactId,
      conversationId:  req.body.conversationId,
      assignedAgentId: req.body.assignedAgentId,
      items:           req.body.items,
      discount:        req.body.discount,
      tax:             req.body.tax,
      shippingFee:     req.body.shippingFee,
      currency:        req.body.currency,
      paymentMethod:   req.body.paymentMethod,
      source:          req.body.source as OrderSource,
      notes:           req.body.notes,
      metadata:        req.body.metadata,
      idempotencyKey,
      actor:           req.body.actor,
    });

    res.status(201).json({ success: true, order });
  } catch (error: any) {
    logger.error('❌ [OrderController] createOrder:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

// ─── GET /api/orders ──────────────────────────────────────────────────────────

export const listOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      status, paymentStatus, contactId, assignedAgentId,
      source, orderNumber, startDate, endDate, cursor, limit,
    } = req.query;

    const result = await orderService.listOrders(tenantId, {
      status:          status as OrderStatus,
      paymentStatus:   paymentStatus as PaymentStatus,
      contactId:       contactId as string,
      assignedAgentId: assignedAgentId as string,
      source:          source as OrderSource,
      orderNumber:     orderNumber as string,
      startDate:       startDate ? new Date(startDate as string) : undefined,
      endDate:         endDate   ? new Date(endDate as string)   : undefined,
      cursor:          cursor as string,
      limit:           limit ? parseInt(limit as string, 10) : 50,
    });

    res.status(200).json({
      success: true,
      orders:     result.orders,
      nextCursor: result.nextCursor,
      hasMore:    result.hasMore,
    });
  } catch (error: any) {
    logger.error('❌ [OrderController] listOrders:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

// ─── GET /api/orders/:id ──────────────────────────────────────────────────────

export const getOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid order ID format' });
      return;
    }

    const order = await orderService.getOrder(tenantId, id);
    res.status(200).json({ success: true, order });
  } catch (error: any) {
    logger.error('❌ [OrderController] getOrder:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};

// ─── PUT /api/orders/:id ──────────────────────────────────────────────────────

export const updateOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid order ID format' });
      return;
    }

    const order = await orderService.updateOrder(tenantId, id, {
      notes:           req.body.notes,
      paymentMethod:   req.body.paymentMethod,
      assignedAgentId: req.body.assignedAgentId,
      metadata:        req.body.metadata,
      actor:           req.body.actor,
    });

    res.status(200).json({ success: true, order });
  } catch (error: any) {
    logger.error('❌ [OrderController] updateOrder:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};

// ─── POST /api/orders/:id/status ─────────────────────────────────────────────

export const transitionOrderStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid order ID format' });
      return;
    }

    const { newStatus, reason, actor } = req.body;
    if (!newStatus) {
      res.status(400).json({ success: false, error: 'newStatus is required' });
      return;
    }

    const order = await orderService.transitionStatus(tenantId, id, { newStatus, reason, actor });
    res.status(200).json({ success: true, order });
  } catch (error: any) {
    logger.error('❌ [OrderController] transitionStatus:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};

// ─── POST /api/orders/:id/payment ────────────────────────────────────────────

export const transitionPaymentStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid order ID format' });
      return;
    }

    const { newPaymentStatus, paymentMethod, reason, actor } = req.body;
    if (!newPaymentStatus) {
      res.status(400).json({ success: false, error: 'newPaymentStatus is required' });
      return;
    }

    const order = await orderService.transitionPayment(tenantId, id, {
      newPaymentStatus,
      paymentMethod,
      reason,
      actor,
    });

    res.status(200).json({ success: true, order });
  } catch (error: any) {
    logger.error('❌ [OrderController] transitionPayment:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};

// ─── POST /api/orders/:id/cancel ─────────────────────────────────────────────

export const cancelOrder = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid order ID format' });
      return;
    }

    const { reason, actor } = req.body;
    const order = await orderService.cancelOrder(tenantId, id, { reason, actor });
    res.status(200).json({ success: true, order });
  } catch (error: any) {
    logger.error('❌ [OrderController] cancelOrder:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};

// ─── GET /api/orders/revenue/summary ─────────────────────────────────────────

export const getRevenueSummary = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const preset   = (req.query.preset as RevenuePreset) || 'last30days';
    const currency = (req.query.currency as string) || 'INR';

    let customFrom: Date | undefined;
    let customTo: Date | undefined;

    if (preset === 'custom') {
      if (!req.query.from || !req.query.to) {
        res.status(400).json({ success: false, error: 'from and to are required for custom range' });
        return;
      }
      customFrom = new Date(req.query.from as string);
      customTo   = new Date(req.query.to as string);
      if (isNaN(customFrom.getTime()) || isNaN(customTo.getTime())) {
        res.status(400).json({ success: false, error: 'Invalid date format for from/to' });
        return;
      }
    }

    const summary = await revenueService.getSummary(tenantId, {
      preset,
      customFrom,
      customTo,
      currency,
    });

    // Convert minor units to display strings for the response
    const fmt = (v: number) => fromMinorUnits(v, currency);

    res.status(200).json({
      success: true,
      summary: {
        ...summary,
        // Human-readable decimal display
        totalRevenue:    fmt(summary.totalRevenueMinorUnits),
        refundedAmount:  fmt(summary.refundedAmountMinorUnits),
        netRevenue:      fmt(summary.netRevenueMinorUnits),
        averageOrderValue: fmt(summary.averageOrderValueMinorUnits),
      },
    });
  } catch (error: any) {
    logger.error('❌ [OrderController] getRevenueSummary:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

// ─── GET /api/contacts/:contactId/orders ─────────────────────────────────────

export const getContactOrders = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId  = extractTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contactId format' });
      return;
    }

    const limit  = req.query.limit ? parseInt(req.query.limit as string, 10) : 10;
    const result = await orderService.getContactOrderHistory(tenantId, contactId, limit);

    const currency = result.currency;
    const fmt = (v: number) => fromMinorUnits(v, currency);

    res.status(200).json({
      success: true,
      contactId,
      totalOrders:       result.totalOrders,
      totalSpent:        fmt(result.totalPaidMinorUnits),
      averageOrderValue: fmt(result.averageOrderValueMinorUnits),
      currency:          result.currency,
      latestOrderNumber: result.latestOrderNumber,
      recentOrders:      result.recentOrders,
    });
  } catch (error: any) {
    logger.error('❌ [OrderController] getContactOrders:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};

// ─── POST /api/orders/:id/notify ─────────────────────────────────────────────

export const sendOrderNotification = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid order ID format' });
      return;
    }

    const { event, whatsappNumberId, templateId, actor } = req.body;
    if (!event || !whatsappNumberId) {
      res.status(400).json({ success: false, error: 'event and whatsappNumberId are required' });
      return;
    }

    const order = await orderService.getOrder(tenantId, id);

    const templateParameters = req.body.templateParameters ||
      orderNotificationService.buildParameters(order, event);

    const result = await orderNotificationService.notify({
      order,
      event,
      tenantId,
      whatsappNumberId,
      templateId,
      templateParameters,
      actor,
    });

    // Notification failure does NOT cause HTTP 500 — order is always preserved
    res.status(200).json({
      success: true,
      notification: result,
    });
  } catch (error: any) {
    logger.error('❌ [OrderController] sendOrderNotification:', error.message);
    const status = error.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: error.message });
  }
};
