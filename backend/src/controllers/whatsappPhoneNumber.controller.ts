import { Request, Response } from 'express';
import { whatsappOnboardingService, OnboardingError } from '../services/onboarding/whatsappOnboarding.service';
import { logger } from '../utils/logger';

/**
 * ============================================================================
 * WHATSAPP PHONE NUMBER CONTROLLER
 * ============================================================================
 * Handles WhatsApp Cloud API phone number registration and lifecycle operations.
 * 
 * Security Invariants:
 * - Requires authenticated Tenant Administrator (ADMIN role).
 * - Tenant identity derived exclusively from server-side req.tenantId.
 * - PIN is strictly validated (6 numeric digits) and never logged or returned.
 * - Confirms phone number belongs to tenant's connected WABA before Meta call.
 * ============================================================================
 */

/**
 * Endpoint: POST /api/whatsapp/phone-numbers/:phoneNumberId/register
 * Registers a phone number with Meta WhatsApp Cloud API using two-step verification PIN.
 */
export async function registerPhoneNumber(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const tenantId = req.tenantId.toString();
    const userId = req.user.id.toString();
    const phoneNumberId = req.params.phoneNumberId;
    const { pin, data_localization_region } = req.body || {};

    if (!phoneNumberId || typeof phoneNumberId !== 'string' || phoneNumberId.trim() === '') {
      res.status(400).json({ success: false, error: 'Missing required route parameter: phoneNumberId' });
      return;
    }

    if (!pin || typeof pin !== 'string') {
      res.status(400).json({ success: false, error: 'Missing required body field: pin', code: 'MISSING_PIN' });
      return;
    }

    if (!/^\d{6}$/.test(pin.trim())) {
      res.status(400).json({
        success: false,
        error: 'Invalid PIN format. Two-step verification PIN must be a 6-digit numeric string (0-9).',
        code: 'INVALID_PIN_FORMAT',
      });
      return;
    }

    const result = await whatsappOnboardingService.registerPhoneNumber({
      tenantId,
      userId,
      phoneNumberId,
      pin,
      dataLocalizationRegion: data_localization_region,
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

    logger.error('[PhoneNumberController] Unexpected error during phone number registration:', error);
    res.status(500).json({
      success: false,
      error: error.message || 'Internal error processing phone number registration',
    });
  }
}
