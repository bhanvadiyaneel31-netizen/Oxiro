import { Router } from 'express';
import {
  getOnboardingConfig,
  exchangeOnboardingCode,
  getOnboardingStatus,
  checkAccountHealthController,
  connectDeveloperTestAccountController,
  disconnectAccountController,
  sendTestMessageController,
} from '../controllers/whatsappOnboarding.controller';
import { registerPhoneNumber } from '../controllers/whatsappPhoneNumber.controller';

const router = Router();

/**
 * Route: GET /api/whatsapp/onboarding/config
 * Retrieves Meta Embedded Signup configuration and state nonce.
 * Protected: Authenticated Tenant Admin only.
 */
router.get('/config', getOnboardingConfig);

/**
 * Route: POST /api/whatsapp/onboarding/exchange
 * Performs server-side OAuth exchange, verification, cross-tenant security checks, and encrypted persistence.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/exchange', exchangeOnboardingCode);

/**
 * Route: GET /api/whatsapp/onboarding/status
 * Retrieves sanitized connection status for the authenticated tenant.
 * Protected: Authenticated Tenant Admin only.
 */
router.get('/status', getOnboardingStatus);

/**
 * Route: POST /api/whatsapp/onboarding/health-check
 * Triggers an on-demand credential validity and account health check for authenticated tenant.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/health-check', checkAccountHealthController);

/**
 * Route: POST /api/whatsapp/onboarding/connect-test-account
 * Connects a Meta-provided WhatsApp Cloud API Developer Test Number for local end-to-end testing.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/connect-test-account', connectDeveloperTestAccountController);

/**
 * Route: POST /api/whatsapp/onboarding/disconnect
 * Disconnects active WhatsApp account and associated phone numbers for the tenant.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/disconnect', disconnectAccountController);

/**
 * Route: POST /api/whatsapp/onboarding/test-send
 * Sends an explicit test message to a verified recipient phone number.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/test-send', sendTestMessageController);

/**
 * Route: POST /api/whatsapp/onboarding/phone-numbers/:phoneNumberId/register
 * Registers a connected WhatsApp phone number with Meta Cloud API using a 6-digit PIN.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/phone-numbers/:phoneNumberId/register', registerPhoneNumber);

export default router;
