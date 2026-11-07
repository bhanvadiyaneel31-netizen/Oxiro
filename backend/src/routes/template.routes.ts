import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import {
  listTemplates,
  getTemplateById,
  createTemplate,
  updateTemplate,
  syncTemplates,
  validateTemplateDraft,
  submitTemplateForReview,
  getTemplateSubmissionState,
  uploadTemplateMedia,
  uploadMediaSampleToMeta,
  getTemplateMedia,
  deleteTemplateMedia,
  deleteTemplate,
  getTemplateLogs,
  getTemplateDefaults,
  updateTemplateDefaults,
} from '../controllers/template.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024, // 100 MiB boundary (Meta max for DOCUMENT)
    files: 1,
  },
});

const handleMulterUpload = (req: Request, res: Response, next: NextFunction): void => {
  upload.single('file')(req, res, (err: any) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({
          success: false,
          error: 'File size exceeds maximum allowed boundary of 100 MB.',
          code: 'FILE_TOO_LARGE',
        });
        return;
      }
      res.status(400).json({
        success: false,
        error: err.message || 'File upload failed',
        code: 'UPLOAD_ERROR',
      });
      return;
    }
    next();
  });
};

/**
 * Route: POST /api/templates/media/upload
 * Uploads a template draft media attachment to MongoDB GridFS
 */
router.post('/media/upload', handleMulterUpload, uploadTemplateMedia);

/**
 * Route: POST /api/templates/media/:assetId/meta-sample-handle
 * Requests or retrieves a Meta Resumable Upload sample handle for a stored media asset
 */
router.post('/media/:assetId/meta-sample-handle', uploadMediaSampleToMeta);

/**
 * Route: GET /api/templates/media/:assetId
 * Streams an authorized template media attachment from MongoDB GridFS
 */
router.get('/media/:assetId', getTemplateMedia);

/**
 * Route: DELETE /api/templates/media/:assetId
 * Deletes an unapproved/draft template media attachment from MongoDB GridFS
 */
router.delete('/media/:assetId', deleteTemplateMedia);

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
 * Route: GET /api/templates/logs
 * Retrieves sent message logs and delivery status for templates (tenant-scoped)
 */
router.get('/logs', getTemplateLogs);

/**
 * Route: GET /api/templates/:id/defaults
 * Retrieves saved sending defaults (variables, media) for a template (tenant-scoped)
 */
router.get('/:id/defaults', getTemplateDefaults);

/**
 * Route: PUT /api/templates/:id/defaults
 * Updates saved sending defaults (variables, media) for a template (tenant-scoped)
 */
router.put('/:id/defaults', updateTemplateDefaults);

/**
 * Route: GET /api/templates/:id
 * Retrieves a single template by ID (tenant-scoped)
 */
router.get('/:id', getTemplateById);

/**
 * Route: PUT /api/templates/:id
 * Route: PATCH /api/templates/:id
 * Updates an existing draft template (tenant-scoped)
 */
router.put('/:id', updateTemplate);
router.patch('/:id', updateTemplate);

/**
 * Route: DELETE /api/templates/:id
 * Deletes a template draft or Meta-registered template (requires ADMIN role)
 */
router.delete('/:id', requireRole('ADMIN'), deleteTemplate);

/**
 * Route: POST /api/templates
 * Creates a template draft locally (optionally submits if submit: true)
 */
router.post('/', createTemplate);

export default router;

