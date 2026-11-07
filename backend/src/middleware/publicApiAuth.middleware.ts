import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { User } from '../models/User';
import { Tenant } from '../models/Tenant';
import { verifyJwt, hashSha256 } from '../utils/crypto';
import { logger } from '../utils/logger';

export interface AuthenticatedApiKey {
  preview: string;
  name: string;
  userId: Types.ObjectId;
  tenantId: Types.ObjectId;
}

declare global {
  namespace Express {
    interface Request {
      apiKey?: AuthenticatedApiKey;
      isApiKeyAuth?: boolean;
    }
  }
}

/**
 * ============================================================================
 * DEDICATED PUBLIC API KEY AUTHENTICATION MIDDLEWARE (/api/public/v1/*)
 * ============================================================================
 * Strictly authenticates public API consumers (e.g. external store integrations,
 * WooCommerce, custom webhooks, or in-dashboard test dispatches).
 *
 * Security Boundary Invariants:
 * 1. Accepts ONLY public API keys (X-API-Key or Bearer ox_live_... / ox_test_...)
 *    or authenticated dashboard user sessions (JWT Bearer tokens).
 * 2. Derives tenantId exclusively from the verified database record; NEVER trusts
 *    client-supplied headers, query params, or body attributes.
 * 3. Does NOT assign interactive user session privileges (req.user is omitted for
 *    API key callers), preventing public API keys from calling administrative
 *    or user management endpoints.
 * 4. Rejects revoked, deleted, or invalid keys with 401 Unauthorized.
 * 5. Rejects inactive users or suspended tenants with 403 Forbidden.
 * 6. Strictly enforces cross-tenant forgery protection.
 * ============================================================================
 */
export async function authenticatePublicApiKey(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeaderRaw = req.headers['authorization'];
    const authHeader = Array.isArray(authHeaderRaw) ? authHeaderRaw[0] : authHeaderRaw;
    const apiKeyHeaderRaw = req.headers['x-api-key'];
    const apiKeyHeader = Array.isArray(apiKeyHeaderRaw) ? apiKeyHeaderRaw[0] : apiKeyHeaderRaw;

    let resolvedTenantId: Types.ObjectId | null = null;
    let apiKeyMetadata: AuthenticatedApiKey | null = null;

    // A. Check for API Key via X-API-Key header or Authorization: Bearer ox_live_... / ox_test_...
    let rawApiKey: string | null = null;

    if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
      rawApiKey = apiKeyHeader.trim();
    } else if (authHeader && typeof authHeader === 'string') {
      const trimmedAuth = authHeader.trim();
      if (/^Bearer\s+/i.test(trimmedAuth)) {
        const token = trimmedAuth.replace(/^Bearer\s+/i, '').trim();
        if (token.startsWith('ox_live_') || token.startsWith('ox_test_')) {
          rawApiKey = token;
        }
      } else if (trimmedAuth.startsWith('ox_live_') || trimmedAuth.startsWith('ox_test_')) {
        rawApiKey = trimmedAuth;
      }
    }

    if (rawApiKey) {
      // 1. Validate API Key format
      if (!rawApiKey.startsWith('ox_live_') && !rawApiKey.startsWith('ox_test_')) {
        res.status(401).json({
          success: false,
          error: 'Invalid API key format. API keys must start with "ox_live_" or "ox_test_".',
        });
        return;
      }

      const keyHash = hashSha256(rawApiKey);
      const userDoc = await User.findOne({ 'apiKeys.keyHash': keyHash });

      if (!userDoc) {
        res.status(401).json({
          success: false,
          error: 'Invalid or revoked API key',
        });
        return;
      }

      if (userDoc.status !== 'ACTIVE') {
        res.status(403).json({
          success: false,
          error: `User associated with this API key is ${userDoc.status.toLowerCase()}`,
        });
        return;
      }

      const tenantDoc = await Tenant.findById(userDoc.tenantId);
      if (!tenantDoc) {
        res.status(403).json({
          success: false,
          error: 'Tenant associated with this API key does not exist',
        });
        return;
      }

      if (tenantDoc.status === 'SUSPENDED') {
        res.status(403).json({
          success: false,
          error: 'Tenant account is currently suspended. Please contact support.',
        });
        return;
      }

      // Find the matched key metadata
      const matchedKey = (userDoc.apiKeys || []).find((k: any) => k.keyHash === keyHash);

      // Asynchronously update lastUsedAt
      User.updateOne(
        { _id: userDoc._id, 'apiKeys.keyHash': keyHash },
        { $set: { 'apiKeys.$.lastUsedAt': new Date() } }
      ).catch((err) => logger.error('[PublicApiAuth] Failed to update API key lastUsedAt:', err));

      resolvedTenantId = new Types.ObjectId(userDoc.tenantId);
      apiKeyMetadata = {
        preview: matchedKey?.preview || 'ox_...',
        name: matchedKey?.name || 'Public API Key',
        userId: userDoc._id,
        tenantId: resolvedTenantId,
      };

      req.isApiKeyAuth = true;
      req.apiKey = apiKeyMetadata;
      // Intentionally DO NOT set req.user to ensure zero interactive user session privileges!
      delete (req as any).user;
    } else if (authHeader && typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader.trim())) {
      // B. Authenticate via Interactive JWT session (e.g. from Dashboard Connect Modal test sender)
      const token = authHeader.trim().replace(/^Bearer\s+/i, '').trim();
      const jwtSecret = process.env.JWT_SECRET;

      if (!jwtSecret) {
        logger.error('[PublicApiAuth] Critical: JWT_SECRET environment variable is not configured');
        res.status(500).json({
          success: false,
          error: 'Server authentication configuration error',
        });
        return;
      }

      let payload: any;
      try {
        payload = verifyJwt(token, jwtSecret);
      } catch (err: any) {
        res.status(401).json({
          success: false,
          error: `Invalid or expired authentication token: ${err.message}`,
        });
        return;
      }

      if (!payload.userId || !payload.tenantId) {
        res.status(401).json({
          success: false,
          error: 'Malformed authentication token payload',
        });
        return;
      }

      const userDoc = await User.findById(payload.userId);
      if (!userDoc || userDoc.status !== 'ACTIVE') {
        res.status(401).json({
          success: false,
          error: 'User not found or account is not active',
        });
        return;
      }

      const tenantDoc = await Tenant.findById(userDoc.tenantId);
      if (!tenantDoc || tenantDoc.status === 'SUSPENDED') {
        res.status(403).json({
          success: false,
          error: 'Tenant account is inactive or suspended',
        });
        return;
      }

      resolvedTenantId = new Types.ObjectId(userDoc.tenantId);
      req.user = {
        id: userDoc._id,
        tenantId: resolvedTenantId,
        role: userDoc.role,
        email: userDoc.email,
        displayName: userDoc.displayName,
      };
      req.isApiKeyAuth = false;
    } else {
      res.status(401).json({
        success: false,
        error: 'Authentication required. Please provide a valid API key in X-API-Key header or Authorization: Bearer <api-key>.',
      });
      return;
    }

    // Bind authoritative verified tenantId to request context
    req.tenantId = resolvedTenantId;

    // Cross-tenant ID Forgery Prevention:
    // If client supplied tenantId in headers, query, or body, verify it matches the authenticated tenant
    const clientSuppliedTenantId =
      (req.headers && (req.headers['x-tenant-id'] as string)) ||
      (req.query && (req.query.tenantId as string)) ||
      (req.body && typeof req.body === 'object' && req.body.tenantId);

    if (clientSuppliedTenantId) {
      const normalizedSupplied = clientSuppliedTenantId.toString().trim();
      const normalizedAuth = resolvedTenantId.toString();

      if (normalizedSupplied !== normalizedAuth) {
        logger.warn(
          `[PublicApiAuth FORGERY REJECTED] Authenticated tenant "${normalizedAuth}" attempted request claiming tenant "${normalizedSupplied}"`
        );
        res.status(403).json({
          success: false,
          error: 'Forbidden: Tenant ID mismatch. You cannot access or manipulate resources outside your authenticated tenant.',
        });
        return;
      }
    }

    // Always overwrite body.tenantId with the verified tenantId
    if (req.body && typeof req.body === 'object') {
      req.body.tenantId = resolvedTenantId.toString();
      // Disallow client injection of internal ownership fields
      delete req.body.ownerId;
      delete req.body.wabaId;
    }

    if (req.query && typeof req.query === 'object') {
      delete (req.query as any).ownerId;
      delete (req.query as any).wabaId;
    }

    next();
  } catch (error: any) {
    logger.error('[PublicApiAuth] Unexpected error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal authentication error',
    });
  }
}
