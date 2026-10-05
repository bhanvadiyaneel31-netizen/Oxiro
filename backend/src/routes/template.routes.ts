import { Router } from 'express';
import {
  listTemplates,
  getTemplateById,
  createTemplate,
  syncTemplates,
} from '../controllers/template.controller';

const router = Router();

/**
 * Route: GET /api/templates
 * Lists message templates for a tenant
 */
router.get('/', listTemplates);

/**
 * Route: GET /api/templates/:id
 * Retrieves a single template by ID (tenant-scoped)
 */
router.get('/:id', getTemplateById);

/**
 * Route: POST /api/templates
 * Creates a template draft locally
 */
router.post('/', createTemplate);

/**
 * Route: POST /api/templates/sync
 * Syncs templates from Meta for a tenant
 */
router.post('/sync', syncTemplates);

export default router;
