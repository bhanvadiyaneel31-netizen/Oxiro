import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { contactDeduplicationService } from '../services/contact/contactDeduplication.service';
import { logger } from '../utils/logger';

/**
 * Extracts and strictly validates tenantId from request context (headers, query, or body).
 */
function extractTenantId(req: Request): Types.ObjectId {
  const rawTenantId =
    (req.headers['x-tenant-id'] as string) ||
    (req.query.tenantId as string) ||
    (req.body?.tenantId as string);

  if (!rawTenantId || !Types.ObjectId.isValid(rawTenantId)) {
    throw new Error('Valid tenantId is required as a header (x-tenant-id), query parameter, or in request body');
  }

  return new Types.ObjectId(rawTenantId);
}

/**
 * GET /api/contacts/duplicates
 * Reports duplicate contact groups grouped by canonical phone number within the tenant.
 * Non-destructive: detects and reports without auto-merging or deleting.
 */
export const getDuplicateContacts = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

    const report = await contactDeduplicationService.findDuplicateContacts(tenantId, { limit, offset });

    logger.info('📋 [ContactAudit] CONTACT_DUPLICATE_REPORTED', {
      tenantId: String(tenantId),
      duplicateGroups: report.totalDuplicateGroups,
    });

    res.status(200).json({
      success: true,
      totalDuplicateGroups: report.totalDuplicateGroups,
      totalDuplicateContacts: report.totalDuplicateContacts,
      groups: report.groups,
    });
  } catch (error: any) {
    logger.error('❌ [ContactController] getDuplicateContacts error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};
