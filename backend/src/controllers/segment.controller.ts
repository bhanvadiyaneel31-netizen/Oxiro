import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { segmentService } from '../services/segment/segment.service';
import { logger } from '../utils/logger';

/**
 * Extracts and strictly validates tenantId from request context (headers, query, or body).
 */
function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }

  return new Types.ObjectId(authTenantId);
}

/**
 * POST /api/segments
 * Creates a new segment
 */
export const createSegment = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const userId = req.user?.id?.toString();
    if (!userId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: authenticated user identity not found on request context',
      });
      return;
    }
    const segment = await segmentService.createSegment(tenantId, req.body, userId);
    res.status(201).json({
      success: true,
      segment,
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] createSegment error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/segments
 * Lists segments for a tenant
 */
export const listSegments = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const status = req.query.status as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

    const result = await segmentService.listSegments(tenantId, { status, limit, offset });
    res.status(200).json({
      success: true,
      total: result.total,
      segments: result.segments,
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] listSegments error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/segments/:id
 * Retrieves a single segment by ID
 */
export const getSegment = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const segment = await segmentService.getSegment(tenantId, id);
    res.status(200).json({
      success: true,
      segment,
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] getSegment error:', error.message);
    res.status(error.message.includes('not found') ? 404 : 400).json({
      success: false,
      error: error.message,
    });
  }
};

/**
 * PUT /api/segments/:id
 * Updates an existing segment
 */
export const updateSegment = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const userId = req.user?.id?.toString();
    if (!userId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: authenticated user identity not found on request context',
      });
      return;
    }
    const segment = await segmentService.updateSegment(tenantId, id, req.body, userId);
    res.status(200).json({
      success: true,
      segment,
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] updateSegment error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * DELETE /api/segments/:id
 * Deletes a segment
 */
export const deleteSegment = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    await segmentService.deleteSegment(tenantId, id);
    res.status(200).json({
      success: true,
      message: 'Segment deleted successfully',
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] deleteSegment error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/segments/:id/preview
 * Previews a segment with a bounded sample of contacts
 */
export const previewSegment = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const sampleLimit = req.body?.sampleLimit ? parseInt(req.body.sampleLimit, 10) : 20;

    const preview = await segmentService.previewSegment(tenantId, id, sampleLimit);
    res.status(200).json({
      success: true,
      count: preview.totalMatching,
      sampleSize: preview.sampleSize,
      sample: preview.sample,
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] previewSegment error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/segments/:id/contacts
 * Streams segment contacts using cursor-based pagination
 */
export const getSegmentContacts = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const cursor = req.query.cursor as string;
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;

    const result = await segmentService.getSegmentContacts(tenantId, id, { cursor, limit });
    res.status(200).json({
      success: true,
      contacts: result.contacts,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
      totalCount: result.totalCount,
    });
  } catch (error: any) {
    logger.error('❌ [SegmentController] getSegmentContacts error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};
