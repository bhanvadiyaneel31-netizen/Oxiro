import { Types } from 'mongoose';
import { Order } from '../../models/Order';
import { logger } from '../../utils/logger';

export type RevenuePreset = 'today' | 'yesterday' | 'last7days' | 'last30days' | 'custom';

export interface RevenueSummary {
  tenantId: string;
  currency: string;
  dateRange: { from: Date; to: Date };

  // Revenue figures (in minor units)
  totalRevenueMinorUnits: number;    // sum of total for PAID orders
  refundedAmountMinorUnits: number;  // sum of total for REFUNDED orders

  // Order counts
  totalOrders: number;
  paidOrders: number;
  pendingPaymentOrders: number;
  cancelledOrders: number;
  refundedOrders: number;

  // Derived metrics (minor units)
  netRevenueMinorUnits: number;       // totalRevenue - refundedAmount
  averageOrderValueMinorUnits: number; // netRevenue / paidOrders (0 if no paid orders)
}

/**
 * ============================================================================
 * REVENUE SERVICE
 * ============================================================================
 * Tenant-scoped revenue and order metrics.
 * All calculations use MongoDB aggregation (no in-process summation).
 * All money values returned in minor units — callers convert for display.
 * ============================================================================
 */
export class RevenueService {

  /**
   * Resolves a date-range preset to exact From/To Date objects (UTC).
   */
  private resolveDateRange(
    preset: RevenuePreset,
    customFrom?: Date,
    customTo?: Date
  ): { from: Date; to: Date } {
    const now  = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    switch (preset) {
      case 'today': {
        const from = todayStart;
        const to   = new Date(from.getTime() + 86400000 - 1);
        return { from, to };
      }
      case 'yesterday': {
        const from = new Date(todayStart.getTime() - 86400000);
        const to   = new Date(todayStart.getTime() - 1);
        return { from, to };
      }
      case 'last7days': {
        const from = new Date(todayStart.getTime() - 6 * 86400000);
        return { from, to: now };
      }
      case 'last30days': {
        const from = new Date(todayStart.getTime() - 29 * 86400000);
        return { from, to: now };
      }
      case 'custom': {
        if (!customFrom || !customTo) {
          throw new Error('customFrom and customTo are required for custom date range');
        }
        if (customFrom > customTo) {
          throw new Error('customFrom must be before customTo');
        }
        return { from: customFrom, to: customTo };
      }
      default:
        throw new Error(`Unknown preset: ${preset}`);
    }
  }

  /**
   * Returns a comprehensive revenue summary for a tenant, bounded by date range.
   * Revenue is calculated from PAID orders only.
   * Cancelled/REFUNDED orders are counted but excluded from net revenue.
   */
  public async getSummary(
    tenantId: string | Types.ObjectId,
    opts: {
      preset?: RevenuePreset;
      customFrom?: Date;
      customTo?: Date;
      currency?: string;
    } = {}
  ): Promise<RevenueSummary> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const preset = opts.preset || 'last30days';
    const { from, to } = this.resolveDateRange(preset, opts.customFrom, opts.customTo);
    const currency = (opts.currency || 'INR').toUpperCase();

    logger.debug('[Revenue] Calculating summary', {
      tenantId: String(tenantObjectId),
      from: from.toISOString(),
      to: to.toISOString(),
      currency,
    });

    // Single aggregation pass for efficiency
    const agg = await Order.aggregate([
      {
        $match: {
          tenantId: tenantObjectId,
          currency,
          createdAt: { $gte: from, $lte: to },
        },
      },
      {
        $facet: {
          total: [{ $count: 'count' }],
          paid: [
            { $match: { paymentStatus: 'PAID' } },
            { $group: { _id: null, sum: { $sum: '$total' }, count: { $sum: 1 } } },
          ],
          pendingPayment: [
            { $match: { paymentStatus: 'PENDING' } },
            { $count: 'count' },
          ],
          cancelled: [
            { $match: { status: 'CANCELLED' } },
            { $count: 'count' },
          ],
          refunded: [
            { $match: { paymentStatus: 'REFUNDED' } },
            { $group: { _id: null, sum: { $sum: '$total' }, count: { $sum: 1 } } },
          ],
        },
      },
    ]);

    const facets = agg[0] || {};
    const totalOrders            = facets.total?.[0]?.count || 0;
    const paidOrders             = facets.paid?.[0]?.count || 0;
    const totalRevenueMinorUnits = facets.paid?.[0]?.sum || 0;
    const pendingPaymentOrders   = facets.pendingPayment?.[0]?.count || 0;
    const cancelledOrders        = facets.cancelled?.[0]?.count || 0;
    const refundedOrders         = facets.refunded?.[0]?.count || 0;
    const refundedAmountMinorUnits = facets.refunded?.[0]?.sum || 0;

    const netRevenueMinorUnits = Math.max(0, totalRevenueMinorUnits - refundedAmountMinorUnits);
    const averageOrderValueMinorUnits = paidOrders > 0
      ? Math.round(netRevenueMinorUnits / paidOrders)
      : 0;

    return {
      tenantId: String(tenantObjectId),
      currency,
      dateRange: { from, to },
      totalRevenueMinorUnits,
      refundedAmountMinorUnits,
      totalOrders,
      paidOrders,
      pendingPaymentOrders,
      cancelledOrders,
      refundedOrders,
      netRevenueMinorUnits,
      averageOrderValueMinorUnits,
    };
  }
}

export const revenueService = new RevenueService();
