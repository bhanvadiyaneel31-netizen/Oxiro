import { Router } from 'express';
import {
  listTemplates,
  getTemplateById,
  createTemplate,
  syncTemplates,
  validateTemplateDraft,
  submitTemplateForReview,
  getTemplateSubmissionState,
} from '../controllers/template.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

/**
 * Route: GET /api/templates
 * Lists message templates for a tenant
 */
router.get('/', listTemplates);

/**
 * Route: POST /api/templates/validate
 * Validates a raw template draft against Meta constraints
 */
router.post('/validate', validateTemplateDraft);

/**
 * Route: POST /api/templates/sync
 * Syncs templates from Meta for a tenant (requires ADMIN role)
 */
router.post('/sync', requireRole('ADMIN'), syncTemplates);

/**
 * Route: GET /api/templates/:id/status
 * Retrieves submission state for a template
 */
router.get('/:id/status', getTemplateSubmissionState);

/**
 * Route: POST /api/templates/:id/validate
 * Validates an existing template draft against Meta constraints
 */
router.post('/:id/validate', validateTemplateDraft);

/**
 * Route: POST /api/templates/:id/submit
 * Submits an eligible draft to Meta for review (requires ADMIN role)
 */
router.post('/:id/submit', requireRole('ADMIN'), submitTemplateForReview);

/**
 * Route: GET /api/templates/:id
 * Retrieves a single template by ID (tenant-scoped)
 */
router.get('/:id', getTemplateById);

/**
 * Route: POST /api/templates
 * Creates a template draft locally (optionally submits if submit: true)
 */
router.post('/', createTemplate);

export default router;

