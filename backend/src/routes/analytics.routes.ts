import { Router } from 'express';
import {
  getOverviewAnalytics,
  getCampaignAnalytics,
  getAudienceAnalytics,
  getResponseAnalytics,
} from '../controllers/analytics.controller';

const router = Router();

/**
 * Route: GET /api/analytics/overview
 * Returns executive dashboard summary metrics.
 */
router.get('/overview', getOverviewAnalytics);

/**
 * Route: GET /api/analytics/campaigns
 * Returns campaign performance summary and sortable comparison table.
 */
router.get('/campaigns', getCampaignAnalytics);

/**
 * Route: GET /api/analytics/audience
 * Returns contact growth, stage distributions, and segment metrics.
 */
router.get('/audience', getAudienceAnalytics);

/**
 * Route: GET /api/analytics/responses
 * Returns response attribution, sentiment/intent distributions, and follow-up task resolution.
 */
router.get('/responses', getResponseAnalytics);

export default router;
