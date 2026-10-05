import { Types } from 'mongoose';
import { OrderCounter } from '../../models/OrderCounter';

/**
 * ============================================================================
 * ORDER NUMBER SERVICE
 * ============================================================================
 * Generates human-readable, collision-safe, tenant-scoped order numbers.
 *
 * Format: OX-YYYYMMDD-NNNNNN
 * Example: OX-20261004-000001
 *
 * Strategy: MongoDB findOneAndUpdate with $inc provides atomic increment,
 * preventing duplicate order numbers even under high concurrency.
 * Sequence resets daily per tenant (facilitates human readability).
 * ============================================================================
 */
export class OrderNumberService {
  /**
   * Returns today's date string in YYYYMMDD format (UTC).
   */
  private getDateString(date: Date = new Date()): string {
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = String(date.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }

  /**
   * Atomically generates the next order number for a tenant.
   * Uses MongoDB $inc upsert — safe under concurrent requests.
   */
  public async generate(
    tenantId: string | Types.ObjectId,
    date?: Date
  ): Promise<string> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const dateStr = this.getDateString(date);

    const counter = await OrderCounter.findOneAndUpdate(
      { tenantId: tenantObjectId, date: dateStr },
      { $inc: { seq: 1 } },
      { upsert: true, new: true }
    );

    if (!counter) {
      throw new Error('Failed to generate order number — counter unavailable');
    }

    const seq = String(counter.seq).padStart(6, '0');
    return `OX-${dateStr}-${seq}`;
  }
}

export const orderNumberService = new OrderNumberService();
