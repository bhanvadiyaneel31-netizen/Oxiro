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
  const requestId = `req_health_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, requestId, error: 'Authentication required' });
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
    logger.error(`[OnboardingController] [${requestId}] Error during account health check:`, error);

    const isClientError =
      error.message?.includes('Invalid accountId') ||
      error.message?.includes('Valid tenantId is required') ||
      error.message?.includes('WhatsApp account not found');

    res.status(isClientError ? 404 : 500).json({
      success: false,
      requestId,
      error: isClientError ? error.message : 'Internal error executing account health check',
    });
  }
}

/**
 * Endpoint: POST /api/whatsapp/onboarding/connect-test-account
 * Connects a Meta-provided WhatsApp Cloud API Developer Test Number directly for local testing.
 * Protected: Authenticated Tenant Admin only.
 */
export async function connectDeveloperTestAccountController(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const userId = req.user.id.toString();
    const { accessToken, phoneNumberId, wabaId, label } = req.body || {};

    if (!accessToken || typeof accessToken !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required field: accessToken' });
      return;
    }

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required field: phoneNumberId' });
      return;
    }

    if (!wabaId || typeof wabaId !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required field: wabaId' });
      return;
    }

    const result = await whatsappOnboardingService.connectDeveloperTestAccount({
      tenantId,
      userId,
      accessToken,
      phoneNumberId,
      wabaId,
      label,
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

    logger.error('[OnboardingController] Error connecting developer test account:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error connecting developer test account',
    });
  }
}

/**
 * Endpoint: POST /api/whatsapp/onboarding/disconnect
 * Disconnects active WhatsApp account and associated phone numbers for the tenant.
 * Protected: Authenticated Tenant Admin only.
 */
export async function disconnectAccountController(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const result = await whatsappOnboardingService.disconnectAccount(tenantId);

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

    logger.error('[OnboardingController] Error disconnecting WhatsApp account:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error disconnecting WhatsApp account',
    });
  }
}

/**
 * Endpoint: POST /api/whatsapp/onboarding/test-send
 * Sends an explicit test message to a verified recipient phone number.
 * Protected: Authenticated Tenant Admin only.
 */
export async function sendTestMessageController(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const { recipientPhone, messageText, phoneNumberId } = req.body || {};

    if (!recipientPhone || typeof recipientPhone !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required field: recipientPhone' });
      return;
    }

    const result = await whatsappOnboardingService.sendTestMessage({
      tenantId,
      recipientPhone,
      messageText,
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

    logger.error('[OnboardingController] Error sending test message:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error sending test message',
    });
  }
}

