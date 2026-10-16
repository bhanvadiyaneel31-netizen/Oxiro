import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { User, UserRole } from '../models/User';
import { Tenant } from '../models/Tenant';
import { verifyJwt, hashSha256 } from '../utils/crypto';
import { logger } from '../utils/logger';

export interface AuthenticatedUser {
  id: Types.ObjectId;
  tenantId: Types.ObjectId;
  role: UserRole;
  email: string;
  displayName: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      tenantId?: Types.ObjectId;
    }
  }
}

/**
 * ============================================================================
 * AUTHENTICATION MIDDLEWARE FOR MULTI-TENANT SAAS
 * ============================================================================
 * Cryptographically verifies user identity using Bearer JWT or API Key.
 * Binds the resolved tenantId strictly to req.tenantId and req.user.
 * Rejects requests with mismatched or forged tenant IDs (403 Forbidden).
 * ============================================================================
 */
export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers['authorization'];
    const apiKeyHeader = req.headers['x-api-key'] as string;

    let userDoc: any = null;

    // 1. Bearer Token Authentication
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring('Bearer '.length).trim();
      const jwtSecret = process.env.JWT_SECRET;

      if (!jwtSecret) {
        logger.error('[AUTH] Critical: JWT_SECRET environment variable is not configured');
        res.status(500).json({
          success: false,
          error: 'Authentication configuration error: JWT_SECRET is not configured on the server',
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

      userDoc = await User.findById(payload.userId);
    }
    // 2. API Key Authentication
    else if (apiKeyHeader && typeof apiKeyHeader === 'string') {
      const keyHash = hashSha256(apiKeyHeader.trim());
      userDoc = await User.findOne({ 'apiKeys.keyHash': keyHash });

      if (userDoc) {
        // Record lastUsedAt asynchronously
        User.updateOne(
          { _id: userDoc._id, 'apiKeys.keyHash': keyHash },
          { $set: { 'apiKeys.$.lastUsedAt': new Date() } }
        ).catch((err) => logger.error('[AUTH] Failed to update API key lastUsedAt:', err));
      }
    }
    // 3. No credentials supplied
    else {
      res.status(401).json({
        success: false,
        error: 'Authentication required. Please provide a Bearer token in Authorization header or an API key in X-API-Key header.',
      });
      return;
    }

    // 4. Validate resolved User
    if (!userDoc) {
      res.status(401).json({
        success: false,
        error: 'User not found or credentials have been revoked',
      });
      return;
    }

    if (userDoc.status !== 'ACTIVE') {
      res.status(403).json({
        success: false,
        error: `User account is ${userDoc.status.toLowerCase()}`,
      });
      return;
    }

    // 5. Validate Tenant Status
    const tenantDoc = await Tenant.findById(userDoc.tenantId);
    if (!tenantDoc) {
      res.status(403).json({
        success: false,
        error: 'Tenant associated with this account does not exist',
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

    // 6. Bind authenticated identity to Request
    const authenticatedTenantId = new Types.ObjectId(userDoc.tenantId);
    req.user = {
      id: userDoc._id,
      tenantId: authenticatedTenantId,
      role: userDoc.role,
      email: userDoc.email,
      displayName: userDoc.displayName,
    };
    req.tenantId = authenticatedTenantId;

    // 7. CRITICAL SECURITY CHECK: Cross-tenant ID Forgery Prevention
    // Check if the client attempted to pass a different tenantId in header, query, or body
    const clientSuppliedTenantId =
      (req.headers && (req.headers['x-tenant-id'] as string)) ||
      (req.query && (req.query.tenantId as string)) ||
      (req.body && typeof req.body === 'object' && req.body.tenantId);

    if (clientSuppliedTenantId) {
      const normalizedSupplied = clientSuppliedTenantId.toString().trim();
      const normalizedAuth = authenticatedTenantId.toString();

      if (normalizedSupplied !== normalizedAuth) {
        logger.warn(
          `[AUTH FORGERY REJECTED] Authenticated tenant "${normalizedAuth}" attempted request claiming tenant "${normalizedSupplied}"`
        );
        res.status(403).json({
          success: false,
          error: 'Forbidden: Tenant ID mismatch. You cannot access or manipulate resources outside your authenticated tenant.',
        });
        return;
      }
    }

    // If body contains tenantId, normalize it to the authenticated tenantId
    if (req.body && typeof req.body === 'object' && 'tenantId' in req.body) {
      req.body.tenantId = authenticatedTenantId.toString();
    }

    next();
  } catch (error: any) {
    logger.error('[AUTH] Unexpected authentication error:', error);
    res.status(500).json({
      success: false,
      error: 'Internal authentication error',
    });
  }
}

/**
 * Role-Based Access Control (RBAC) middleware
 * Enforces specific role requirements for endpoints.
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      logger.warn(
        `[RBAC FORBIDDEN] User "${req.user.id}" with role "${req.user.role}" attempted action requiring [${allowedRoles.join(', ')}]`
      );
      res.status(403).json({
        success: false,
        error: `Forbidden: Action requires one of the following roles: ${allowedRoles.join(', ')}`,
      });
      return;
    }

    next();
  };
}

/**
 * Helper to securely get the authenticated tenant ID in controllers
 */
export function getAuthenticatedTenantId(req: Request): Types.ObjectId {
  if (!req.tenantId) {
    throw new Error('Unauthenticated request: tenantId is not present on the request context');
  }
  return req.tenantId;
}
