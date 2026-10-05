import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { customer360Service } from '../services/customer/customer360.service';
import { logger } from '../utils/logger';

/**
 * Resolves the authenticated tenant ID from request context.
 */
function resolveTenantId(req: Request): string {
  const tenantId =
    (req as any).tenantId ||
    req.headers['x-tenant-id'] ||
    req.query.tenantId ||
    (req.body && req.body.tenantId);

  if (!tenantId) {
    throw new Error('Tenant context required');
  }
  return String(tenantId);
}

/**
 * GET /api/contacts/:contactId/360
 * Returns the unified 360-degree customer view for a contact.
 */
export async function getCustomer360(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = resolveTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const profile = await customer360Service.getProfile(tenantId, contactId);

    res.status(200).json({
      success: true,
      data: profile,
    });
  } catch (err: any) {
    const message = err?.message || 'Error fetching customer profile';
    logger.error('[CustomerController] Error fetching 360 profile', { error: message });

    if (message.includes('Contact not found') || message.includes('not found for this tenant')) {
      res.status(404).json({ success: false, error: 'Customer not found' });
      return;
    }
    if (message.includes('Tenant context required')) {
      res.status(401).json({ success: false, error: message });
      return;
    }
    res.status(500).json({ success: false, error: message });
  }
}

/**
 * GET /api/contacts/:contactId/timeline
 * Returns the unified, chronological activity timeline for a customer.
 */
export async function getCustomerTimeline(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = resolveTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : undefined;
    const cursor = req.query.cursor ? String(req.query.cursor) : undefined;

    const timeline = await customer360Service.getTimeline(tenantId, contactId, {
      limit,
      cursor,
    });

    res.status(200).json({
      success: true,
      data: timeline,
    });
  } catch (err: any) {
    const message = err?.message || 'Error fetching customer timeline';
    logger.error('[CustomerController] Error fetching timeline', { error: message });

    if (message.includes('Contact not found') || message.includes('not found for this tenant')) {
      res.status(404).json({ success: false, error: 'Customer not found' });
      return;
    }
    if (message.includes('Tenant context required')) {
      res.status(401).json({ success: false, error: message });
      return;
    }
    res.status(500).json({ success: false, error: message });
  }
}
