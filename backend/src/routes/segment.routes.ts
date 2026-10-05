import { Router } from 'express';
import {
  createSegment,
  listSegments,
  getSegment,
  updateSegment,
  deleteSegment,
  previewSegment,
  getSegmentContacts,
} from '../controllers/segment.controller';

const router = Router();

/**
 * Route: POST /api/segments
 * Creates a new CRM segment
 */
router.post('/', createSegment);

/**
 * Route: GET /api/segments
 * Lists segments for authenticated tenant
 */
router.get('/', listSegments);

/**
 * Route: GET /api/segments/:id
 * Retrieves single segment details
 */
router.get('/:id', getSegment);

/**
 * Route: PUT /api/segments/:id
 * Updates an existing segment
 */
router.put('/:id', updateSegment);

/**
 * Route: DELETE /api/segments/:id
 * Deletes a segment
 */
router.delete('/:id', deleteSegment);

/**
 * Route: POST /api/segments/:id/preview
 * Previews segment matching count and bounded sample contacts
 */
router.post('/:id/preview', previewSegment);

/**
 * Route: GET /api/segments/:id/contacts
 * Streams segment contacts via cursor-based pagination
 */
router.get('/:id/contacts', getSegmentContacts);

export default router;
