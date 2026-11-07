import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { User, Tenant, UserRole } from '../models';
import {
  hashPassword,
  verifyPassword,
  createJwt,
  generateApiKey,
} from '../utils/crypto';
import { logger } from '../utils/logger';
import { env } from '../config/env';
import { billingService } from '../services/billing/billing.service';
import { assignmentService } from '../services/inbox/assignment.service';

/**
 * ============================================================================
 * AUTHENTICATION & IDENTITY CONTROLLER
 * ============================================================================
 * Implements secure login, user provisioning, role-based key management,
 * and profile verification without exposing credentials or secrets.
 * ============================================================================
 */

/**
 * POST /api/auth/register
 * Public self-service signup: Registers an initial tenant workspace and its founding Admin user.
 */
export async function register(req: Request, res: Response): Promise<void> {
  try {
    const { email, password, displayName, tenantName } = req.body;

    if (!email || !password || !displayName) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields: email, password, and displayName are required',
      });
      return;
    }

    if (password.length < 8) {
      res.status(400).json({
        success: false,
        error: 'Password must be at least 8 characters long',
      });
      return;
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Self-service signup: Create a new Tenant
    const resolvedTenantName = tenantName?.trim() || `${displayName}'s Workspace`;
    const baseSlug =
      resolvedTenantName
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '') || 'workspace';

    // Ensure unique slug
    let uniqueSlug = baseSlug;
    let counter = 1;
    while (await Tenant.findOne({ slug: uniqueSlug })) {
      uniqueSlug = `${baseSlug}-${counter++}`;
    }

    const tenant = await Tenant.create({
      name: resolvedTenantName,
      slug: uniqueSlug,
      status: 'ACTIVE',
    });

    const tenantId = tenant._id;

    // Idempotently provision initial trial subscription (non-blocking on transient errors)
    try {
      await billingService.provisionTrialSubscription(tenantId, tenant.createdAt);
    } catch (billingErr: any) {
      logger.warn('Initial trial subscription provisioning deferred or failed during signup', {
        tenantId: tenantId.toString(),
        error: billingErr?.message,
      });
    }

    // Check for duplicate email in this newly created tenant (sanity check)
    const existingUser = await User.findOne({ tenantId, email: normalizedEmail });
    if (existingUser) {
      res.status(409).json({
        success: false,
        error: 'A user with this email already exists in this tenant',
      });
      return;
    }

    // Hash password with scrypt
    const passwordHash = await hashPassword(password);

    // Founding user is always an ADMIN
    const newUser = await User.create({
      tenantId,
      email: normalizedEmail,
      displayName: displayName.trim(),
      passwordHash,
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    // Idempotently provision initial Agent profile for founding workspace administrator
    try {
      await assignmentService.ensureAgentProfileForUser({
        tenantId,
        userId: newUser._id,
        displayName: newUser.displayName,
        email: newUser.email,
        role: 'ADMIN',
        status: 'ACTIVE',
      });
    } catch (agentErr: any) {
      logger.warn('[AUTH] Initial agent profile provisioning warning:', agentErr);
    }

    const jwtSecret = env.JWT_SECRET;
    const token = createJwt(
      {
        userId: newUser._id.toString(),
        tenantId: tenantId.toString(),
        role: newUser.role,
        email: newUser.email,
      },
      jwtSecret,
      86400 * 7 // 7 days
    );

    res.status(201).json({
      success: true,
      token,
      user: {
        id: newUser._id,
        email: newUser.email,
        displayName: newUser.displayName,
        role: newUser.role,
        tenantId: newUser.tenantId,
      },
      tenant: {
        id: tenant._id,
        name: tenant.name,
        slug: tenant.slug,
      },
    });
  } catch (error: any) {
    logger.error('[AUTH] Registration error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to complete registration',
    });
  }
}

/**
 * POST /api/auth/users
 * Authenticated Admin user provisioning: Provisions an agent or administrator inside an existing workspace.
 */
export async function provisionUser(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified user context not found',
      });
      return;
    }

    if (req.user.role !== 'ADMIN') {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Only ADMIN users can provision new users in this workspace',
      });
      return;
    }

    const tenantId = req.tenantId;
    const { email, password, displayName, role = 'AGENT' } = req.body;

    if (!email || !password || !displayName) {
      res.status(400).json({
        success: false,
        error: 'Missing required fields: email, password, and displayName are required',
      });
      return;
    }

    if (password.length < 8) {
      res.status(400).json({
        success: false,
        error: 'Password must be at least 8 characters long',
      });
      return;
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check for duplicate email within this tenant
    const existingUser = await User.findOne({ tenantId, email: normalizedEmail });
    if (existingUser) {
      res.status(409).json({
        success: false,
        error: 'A user with this email already exists in this workspace',
      });
      return;
    }

    const passwordHash = await hashPassword(password);
    const userRole: UserRole = role === 'ADMIN' ? 'ADMIN' : 'AGENT';

    const newUser = await User.create({
      tenantId,
      email: normalizedEmail,
      displayName: displayName.trim(),
      passwordHash,
      role: userRole,
      status: 'ACTIVE',
    });

    // Idempotently provision matching workspace agent profile
    try {
      await assignmentService.ensureAgentProfileForUser({
        tenantId,
        userId: newUser._id,
        displayName: newUser.displayName,
        email: newUser.email,
        role: userRole,
        status: 'ACTIVE',
      });
    } catch (agentErr: any) {
      logger.warn('[AUTH] Provisioned user agent profile warning:', agentErr);
    }

    res.status(201).json({
      success: true,
      user: {
        id: newUser._id,
        email: newUser.email,
        displayName: newUser.displayName,
        role: newUser.role,
        tenantId: newUser.tenantId,
      },
    });
  } catch (error: any) {
    logger.error('[AUTH] User provisioning error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to provision user',
    });
  }
}

/**
 * POST /api/auth/login
 * Validates credentials and returns a secure JWT bearer token.
 * Disambiguates duplicate emails across workspaces without non-deterministic selection.
 */
export async function login(req: Request, res: Response): Promise<void> {
  try {
    const { email, password, tenantSlug } = req.body;

    if (!email || !password) {
      res.status(400).json({
        success: false,
        error: 'Email and password are required',
      });
      return;
    }

    const normalizedEmail = email.toLowerCase().trim();
    let targetTenantId: Types.ObjectId | null = null;

    if (tenantSlug && typeof tenantSlug === 'string' && tenantSlug.trim() !== '') {
      const tenant = await Tenant.findOne({ slug: tenantSlug.toLowerCase().trim() });
      if (!tenant) {
        res.status(401).json({
          success: false,
          error: 'Invalid email, password, or workspace',
        });
        return;
      }
      targetTenantId = tenant._id;
    } else {
      // tenantSlug omitted: check how many users have this email
      const matchingUsers = await User.find({ email: normalizedEmail }).limit(2).select('_id tenantId');
      if (matchingUsers.length === 0) {
        res.status(401).json({
          success: false,
          error: 'Invalid email, password, or workspace',
        });
        return;
      }

      if (matchingUsers.length > 1) {
        // Multiple workspaces contain this email: mandate workspace identifier
        res.status(400).json({
          success: false,
          error: 'This email is associated with multiple workspaces. Please provide your workspace slug (tenantSlug) to sign in.',
          code: 'WORKSPACE_REQUIRED',
        });
        return;
      }

      targetTenantId = matchingUsers[0].tenantId;
    }

    // Lookup user strictly scoped to the resolved tenantId
    const user = await User.findOne({ tenantId: targetTenantId, email: normalizedEmail }).select('+passwordHash');
    if (!user || !user.passwordHash) {
      res.status(401).json({
        success: false,
        error: 'Invalid email, password, or workspace',
      });
      return;
    }

    if (user.status !== 'ACTIVE') {
      res.status(403).json({
        success: false,
        error: `Account is ${user.status.toLowerCase()}`,
      });
      return;
    }

    // Verify password using scrypt & timingSafeEqual
    const isValidPassword = await verifyPassword(password, user.passwordHash);
    if (!isValidPassword) {
      res.status(401).json({
        success: false,
        error: 'Invalid email, password, or workspace',
      });
      return;
    }

    // Verify tenant status
    const tenant = await Tenant.findById(user.tenantId);
    if (!tenant || tenant.status === 'SUSPENDED') {
      res.status(403).json({
        success: false,
        error: 'Tenant workspace is suspended or inaccessible',
      });
      return;
    }

    const jwtSecret = env.JWT_SECRET;
    const token = createJwt(
      {
        userId: user._id.toString(),
        tenantId: user.tenantId.toString(),
        role: user.role,
        email: user.email,
      },
      jwtSecret,
      86400 * 7 // 7 days
    );

    res.status(200).json({
      success: true,
      token,
      user: {
        id: user._id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        tenantId: user.tenantId,
      },
    });
  } catch (error: any) {
    logger.error('[AUTH] Login error:', error);
    res.status(500).json({
      success: false,
      error: 'Authentication failed',
    });
  }
}

/**
 * GET /api/auth/me
 * Returns authenticated user details and tenant context.
 */
export async function getProfile(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user || !req.tenantId) {
      res.status(401).json({
        success: false,
        error: 'Unauthorized',
      });
      return;
    }

    const tenant = await Tenant.findById(req.tenantId);
    res.status(200).json({
      success: true,
      user: req.user,
      tenant: tenant
        ? {
            id: tenant._id,
            name: tenant.name,
            slug: tenant.slug,
            status: tenant.status,
          }
        : null,
    });
  } catch (error: any) {
    logger.error('[AUTH] Profile fetch error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch user profile',
    });
  }
}

/**
 * POST /api/auth/api-keys
 * Generates a new API key for the authenticated user's tenant.
 * Requires ADMIN role.
 */
export async function createApiKeyEndpoint(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const { name = 'Default API Key' } = req.body;
    const { rawKey, keyHash, preview } = generateApiKey();

    await User.findByIdAndUpdate(req.user.id, {
      $push: {
        apiKeys: {
          name: name.trim(),
          keyHash,
          preview,
          createdAt: new Date(),
        },
      },
    });

    res.status(201).json({
      success: true,
      message: 'API Key generated successfully. Store it securely; it will not be shown again.',
      apiKey: rawKey,
      preview,
      name,
    });
  } catch (error: any) {
    logger.error('[AUTH] API Key generation error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to generate API key',
    });
  }
}

/**
 * GET /api/auth/api-keys
 * Lists API key metadata (preview, name, createdAt, lastUsedAt) for the authenticated user.
 * Never exposes raw keys or hashes.
 */
export async function listApiKeysEndpoint(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const user = await User.findById(req.user.id).select('apiKeys');
    if (!user) {
      res.status(404).json({ success: false, error: 'User not found' });
      return;
    }

    const safeKeys = (user.apiKeys || []).map((k: any) => ({
      _id: (k as any)._id,
      name: k.name,
      preview: k.preview,
      createdAt: k.createdAt,
      lastUsedAt: k.lastUsedAt,
    }));

    res.status(200).json({
      success: true,
      apiKeys: safeKeys,
    });
  } catch (error: any) {
    logger.error('[AUTH] List API keys error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to retrieve API keys',
    });
  }
}

/**
 * POST /api/auth/api-keys/rotate
 * Atomically invalidates existing API keys and issues a new cryptographically secure API key.
 * Returns the new raw key once.
 */
export async function rotateApiKeyEndpoint(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }

    const { name = 'Production API Key' } = req.body || {};
    const { rawKey, keyHash, preview } = generateApiKey();

    const createdAt = new Date();
    await User.findByIdAndUpdate(req.user.id, {
      $set: {
        apiKeys: [
          {
            name: name.trim(),
            keyHash,
            preview,
            createdAt,
          },
        ],
      },
    });

    logger.info('[AUTH] API key rotated successfully', {
      userId: req.user.id.toString(),
      tenantId: req.user.tenantId.toString(),
      preview,
    });

    res.status(200).json({
      success: true,
      message: 'API Key rotated successfully. Previous keys are now invalidated.',
      apiKey: rawKey,
      preview,
      name,
      createdAt,
    });
  } catch (error: any) {
    logger.error('[AUTH] API Key rotation error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to rotate API key',
    });
  }
}

