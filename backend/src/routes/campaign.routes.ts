import { Router } from 'express';
import {
  createCampaign,
  listCampaigns,
  getCampaign,
  validateCampaign,
  previewCampaign,
  sendTestMessage,
  triggerCampaign,
  dispatchCampaign,
  pauseCampaign,
  resumeCampaign,
  cancelCampaign,
  getCampaignRecipients,
} from '../controllers/campaign.controller';

const router = Router();

/**
 * Route: POST /api/campaigns
 * Creates a new campaign
 */
router.post('/', createCampaign);

/**
 * Route: GET /api/campaigns
 * Lists campaigns for a tenant
 */
router.get('/', listCampaigns);

/**
 * Route: GET /api/campaigns/:id
 * Retrieves a single campaign by ID
 */
router.get('/:id', getCampaign);

/**
 * Route: POST /api/campaigns/:id/validate
 * Validates campaign and generates safety preflight score
 */
router.post('/:id/validate', validateCampaign);

/**
 * Route: POST /api/campaigns/:id/preview
 * Renders sample template preview for bounded sample of contacts
 */
router.post('/:id/preview', previewCampaign);

/**
 * Route: POST /api/campaigns/:id/test
 * Sends a mandatory test message for the campaign
 */
router.post('/:id/test', sendTestMessage);

/**
 * Route: POST /api/campaigns/:id/send
 * Triggers campaign execution (grace period or future schedule)
 */
router.post('/:id/send', triggerCampaign);

/**
 * Route: POST /api/campaigns/:id/dispatch
 * Advances or streams recipient cursor batches
 */
router.post('/:id/dispatch', dispatchCampaign);

/**
 * Route: POST /api/campaigns/:id/pause
 * Pauses an active dispatching campaign
 */
router.post('/:id/pause', pauseCampaign);

/**
 * Route: POST /api/campaigns/:id/resume
 * Resumes a paused campaign
 */
router.post('/:id/resume', resumeCampaign);

/**
 * Route: POST /api/campaigns/:id/cancel
 * Cancels a campaign
 */
router.post('/:id/cancel', cancelCampaign);

/**
 * Route: GET /api/campaigns/:id/recipients
 * Returns paginated recipients for a campaign
 */
router.get('/:id/recipients', getCampaignRecipients);

export default router;
