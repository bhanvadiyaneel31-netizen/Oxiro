import { Request, Response, NextFunction } from 'express';
import { verifyMetaWebhookSignature } from '../utils/crypto';
import { logger } from '../utils/logger';

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

/**
 * ============================================================================
 * META WEBHOOK HMAC-SHA256 SIGNATURE VERIFICATION MIDDLEWARE
 * ============================================================================
 * Meta signs every incoming webhook POST request with an HMAC-SHA256 hash of
 * the raw HTTP request body, calculated using the Meta App Secret.
 * 
 * Header: X-Hub-Signature-256: sha256=<hex_digest>
 * 
 * Security Guarantees:
 * 1. Validates the raw request payload buffer before any controller sees it.
 * 2. Uses timingSafeEqual to avoid timing side-channel vulnerabilities.
 * 3. Never logs the META_APP_SECRET or sensitive payload contents.
 * 4. Fails closed: Rejects immediately if META_APP_SECRET is missing.
 * 5. GET requests (Meta hub.challenge verification) pass through untouched.
 * ============================================================================
 */
export function verifyWebhookSignature(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Only verify signature for POST events; GET subscription verification has its own verify_token check
  if (req.method !== 'POST') {
    return next();
  }

  const appSecret = process.env.META_APP_SECRET;
  if (!appSecret || appSecret.trim() === '') {
    logger.error(
      '[WEBHOOK_SECURITY] Critical: META_APP_SECRET is not configured on the server. Rejecting webhook request to fail secure.'
    );
    res.status(500).json({
      error: 'Server misconfiguration: META_APP_SECRET is not configured',
    });
    return;
  }

  const signatureHeader = req.headers['x-hub-signature-256'] as string | undefined;

  // Use rawBody buffer preserved during body parsing
  const rawBody = req.rawBody || (req.body ? Buffer.from(JSON.stringify(req.body), 'utf8') : undefined);

  const result = verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret);

  if (!result.valid) {
    logger.warn('[WEBHOOK_SECURITY] Webhook signature verification failed:', {
      reason: result.reason,
      hasSignatureHeader: !!signatureHeader,
      hasRawBody: !!rawBody,
      ip: req.ip || req.socket?.remoteAddress,
    });

    switch (result.reason) {
      case 'SIGNATURE_HEADER_MISSING':
        res.status(401).json({
          error: 'Missing X-Hub-Signature-256 header',
        });
        return;

      case 'MALFORMED_HEADER':
        res.status(401).json({
          error: 'Malformed X-Hub-Signature-256 header. Expected format: sha256=<hex_digest>',
        });
        return;

      case 'RAW_BODY_MISSING':
        res.status(400).json({
          error: 'Missing raw request body for signature verification',
        });
        return;

      case 'SIGNATURE_MISMATCH':
      default:
        res.status(401).json({
          error: 'Invalid webhook signature: HMAC-SHA256 signature mismatch',
        });
        return;
    }
  }

  next();
}
