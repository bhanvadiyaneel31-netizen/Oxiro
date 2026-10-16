import { Router } from 'express';
import { registerPhoneNumber } from '../controllers/whatsappPhoneNumber.controller';

const router = Router();

/**
 * ============================================================================
 * WHATSAPP PHONE NUMBER ROUTES
 * ============================================================================
 * Protected routes for WhatsApp Cloud API phone number management.
 * Requires cryptographically authenticated session and ADMIN role.
 * ============================================================================
 */

/**
 * Route: POST /api/whatsapp/phone-numbers/:phoneNumberId/register
 * Registers a connected WhatsApp phone number with Meta Cloud API using a 6-digit PIN.
 * Protected: Authenticated Tenant Admin only.
 */
router.post('/:phoneNumberId/register', registerPhoneNumber);

export default router;
