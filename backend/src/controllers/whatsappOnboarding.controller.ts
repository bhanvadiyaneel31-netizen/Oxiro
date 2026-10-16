import { Request, Response } from 'express';
import { whatsappOnboardingService, OnboardingError } from '../services/onboarding/whatsappOnboarding.service';
import { whatsappAccountHealthService } from '../services/security/whatsappAccountHealth.service';
import { logger } from '../utils/logger';

/**
 * Endpoint: GET /api/whatsapp/onboarding/config
 * Returns public configuration and a signed CSRF state nonce bound to the authenticated tenant session.
 */
export async function getOnboardingConfig(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const userId = req.user.id.toString();

    const config = whatsappOnboardingService.getPublicConfig(tenantId, userId);

    if (!config.configured) {
      res.status(400).json({
        success: false,
        configured: false,
        error: config.error,
      });
      return;
    }

    res.status(200).json({
      success: true,
      configured: true,
      appId: config.appId,
      configId: config.configId,
      graphVersion: config.graphVersion,
      version: config.version,
      state: config.state,
    });
  } catch (error: any) {
    logger.error('[OnboardingController] Error fetching configuration:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error fetching onboarding configuration',
    });
  }
}

/**
 * Endpoint: POST /api/whatsapp/onboarding/exchange
 * Exchanges authorization code with Meta, verifies WABA and Phone Number, validates state,
 * prevents cross-tenant reassignment, and persists encrypted credentials for the authenticated tenant.
 */
export async function exchangeOnboardingCode(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const userId = req.user.id.toString();
    const { code, state, wabaId, phoneNumberId } = req.body || {};

    if (!code || typeof code !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required field: code' });
      return;
    }

    if (!state || typeof state !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required field: state' });
      return;
    }

    const result = await whatsappOnboardingService.exchangeAndRegister({
      tenantId,
      userId,
      code,
      state,
      wabaId,
      phoneNumberId,
    });

    res.status(200).json(result);
  } catch (error: any) {
    if (error instanceof OnboardingError) {
      res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
      });
      return;
    }

    logger.error('[OnboardingController] Unexpected error during exchange:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error processing onboarding exchange',
    });
  }
}

/**
 * Endpoint: GET /api/whatsapp/onboarding/status
 * Returns sanitized connection status for the authenticated tenant.
 */
export async function getOnboardingStatus(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const status = await whatsappOnboardingService.getConnectionStatus(tenantId);

    res.status(200).json(status);
  } catch (error: any) {
    logger.error('[OnboardingController] Error fetching status:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error fetching onboarding status',
    });
  }
}

/**
 * Endpoint: POST /api/whatsapp/onboarding/health-check
 * Triggers a tenant-scoped credential validity and health check for the connected WhatsApp account.
 */
export async function checkAccountHealthController(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const { accountId, wabaId } = req.body || {};

    const result = await whatsappAccountHealthService.verifyAccountHealth({
      tenantId,
      accountId,
      wabaId,
    });

    res.status(200).json(result);
  } catch (error: any) {
    logger.error('[OnboardingController] Error during account health check:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error executing account health check',
    });
  }
}

