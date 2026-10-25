import { Router } from 'express';
import {
  createCampaign,
  listCampaigns,
  getCampaign,
  validateCampaign,
  previewCampaign,
  sendTestMessage,
  triggerCampaign,
  rescheduleCampaign,
  dispatchCampaign,
  pauseCampaign,
  resumeCampaign,
  cancelCampaign,
  reconcileCampaign,
  getCampaignRecipients,
} from '../controllers/campaign.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

/**
 * Route: POST /api/campaigns
 * Creates a new campaign (Admin only)
 */
router.post('/', requireRole('ADMIN'), createCampaign);

/**
 * Route: GET /api/campaigns
 * Lists campaigns for a tenant (Admin or Agent)
 */
router.get('/', listCampaigns);

/**
 * Route: GET /api/campaigns/:id
 * Retrieves a single campaign by ID (Admin or Agent)
 */
router.get('/:id', getCampaign);

/**
 * Route: POST /api/campaigns/:id/validate
 * Validates campaign and generates safety preflight score (Admin or Agent)
 */
router.post('/:id/validate', validateCampaign);

/**
 * Route: POST /api/campaigns/:id/preview
 * Renders sample template preview for bounded sample of contacts (Admin or Agent)
 */
router.post('/:id/preview', previewCampaign);

/**
 * Route: POST /api/campaigns/:id/test
 * Sends a mandatory test message for the campaign (Admin only)
 */
router.post('/:id/test', requireRole('ADMIN'), sendTestMessage);

/**
 * Route: POST /api/campaigns/:id/send
 * Triggers campaign execution (Admin only)
 */
router.post('/:id/send', requireRole('ADMIN'), triggerCampaign);

/**
 * Route: POST /api/campaigns/:id/reschedule
 * Updates scheduled execution date for a scheduled campaign (Admin only)
 */
router.post('/:id/reschedule', requireRole('ADMIN'), rescheduleCampaign);

/**
 * Route: POST /api/campaigns/:id/dispatch
 * Advances or streams recipient cursor batches (Admin only)
 */
router.post('/:id/dispatch', requireRole('ADMIN'), dispatchCampaign);

/**
 * Route: POST /api/campaigns/:id/pause
 * Pauses an active dispatching campaign (Admin only)
 */
router.post('/:id/pause', requireRole('ADMIN'), pauseCampaign);

/**
 * Route: POST /api/campaigns/:id/resume
 * Resumes a paused campaign (Admin only)
 */
router.post('/:id/resume', requireRole('ADMIN'), resumeCampaign);

/**
 * Route: POST /api/campaigns/:id/cancel
 * Cancels a campaign (Admin only)
 */
router.post('/:id/cancel', requireRole('ADMIN'), cancelCampaign);

/**
 * Route: POST /api/campaigns/:id/reconcile
 * Authoritatively reconciles and recalculates aggregate campaign counters (Admin only)
 */
router.post('/:id/reconcile', requireRole('ADMIN'), reconcileCampaign);

/**
 * Route: GET /api/campaigns/:id/recipients
 * Returns paginated recipients for a campaign (Admin or Agent)
 */
router.get('/:id/recipients', getCampaignRecipients);

export default router;
