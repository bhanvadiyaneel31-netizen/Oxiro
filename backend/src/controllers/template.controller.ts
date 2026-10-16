import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Template, computeTemplateVariableCount } from '../models/Template';
import { templateSyncService, TemplateSyncError } from '../services/templates/templateSync.service';
import { templateValidationService } from '../services/templates/templateValidation.service';
import {
  templateSubmissionService,
  TemplateSubmissionError,
} from '../services/templates/templateSubmission.service';
import { WhatsAppCloudApiError } from '../services/whatsapp/whatsappCloudApi.service';
import { logger } from '../utils/logger';

/**
 * ============================================================================
 * TEMPLATE MANAGEMENT CONTROLLER
 * ============================================================================
 * Handles CRUD and synchronization endpoints for WhatsApp Message Templates.
 * Enforces strict multi-tenant scoping on all queries and operations.
 * ============================================================================
 */

/**
 * List templates for a tenant
 * GET /api/templates?tenantId=...&status=...&category=...
 */
export const listTemplates = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
      });
      return;
    }

    const tenantId = authTenantId;

    const query: Record<string, unknown> = {
      tenantId: new Types.ObjectId(tenantId),
    };

    if (req.query.status) {
      query.status = req.query.status;
    }

    if (req.query.category) {
      query.category = req.query.category;
    }

    const templates = await Template.find(query).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: templates.length,
      templates,
    });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Error listing templates:', errMsg);
    res.status(500).json({ success: false, error: errMsg });
  }
};

/**
 * Get a single template by ID
 * GET /api/templates/:id?tenantId=...
 */
export const getTemplateById = async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const authTenantId = (req as any).tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
      });
      return;
    }

    const tenantId = authTenantId;

    if (!id || !Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        error: 'Invalid template ID format',
      });
      return;
    }

    const template = await Template.findOne({
      _id: new Types.ObjectId(id),
      tenantId: new Types.ObjectId(tenantId),
    });

    if (!template) {
      res.status(404).json({
        success: false,
        error: 'Template not found for this tenant',
      });
      return;
    }

    res.status(200).json({
      success: true,
      template,
    });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Error getting template by ID:', errMsg);
    res.status(500).json({ success: false, error: errMsg });
  }
};

/**
 * Create a local template (e.g. Draft / Local creation)
 * POST /api/templates
 */
export const createTemplate = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
      });
      return;
    }

    const tenantId = authTenantId;
    const { name, language, category, requestedCategory, components, status, submit, wabaId } = req.body;

    if (!name || typeof name !== 'string' || name.trim() === '') {
      res.status(400).json({
        success: false,
        error: 'Template name is required',
      });
      return;
    }

    if (!category) {
      res.status(400).json({
        success: false,
        error: 'Template category is required (MARKETING, UTILITY, AUTHENTICATION)',
      });
      return;
    }

    const variableCount = computeTemplateVariableCount(components || []);

    const template = await Template.create({
      tenantId: new Types.ObjectId(tenantId),
      name: name.trim().toLowerCase(),
      language: language || 'en_US',
      category,
      requestedCategory: requestedCategory || category,
      components: components || [],
      variableCount,
      status: status || 'DRAFT',
      ...(wabaId ? { wabaId } : {}),
    });

    if (submit === true) {
      const userRole = (req as any).user?.role;
      if (userRole && userRole !== 'ADMIN') {
        res.status(403).json({
          success: false,
          error: 'Forbidden: ADMIN role required to submit WhatsApp templates to Meta',
          code: 'FORBIDDEN',
        });
        return;
      }

      const submissionResult = await templateSubmissionService.submitTemplate({
        tenantId,
        templateId: template._id.toString(),
        wabaId,
      });

      const updatedTemplate = await Template.findById(template._id);

      res.status(201).json({
        success: true,
        template: updatedTemplate,
        submission: submissionResult,
      });
      return;
    }

    res.status(201).json({
      success: true,
      template,
    });
  } catch (error: unknown) {
    if (error instanceof TemplateSubmissionError) {
      res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
        details: error.details,
      });
      return;
    }

    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Error creating template:', errMsg);
    res.status(400).json({ success: false, error: errMsg });
  }
};

/**
 * Validate a template draft before Meta submission
 * POST /api/templates/validate
 * POST /api/templates/:id/validate
 */
export const validateTemplateDraft = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    const { id } = req.params;
    let templateData: { name: string; category: string; language: string; components: any[] };

    if (id) {
      if (!Types.ObjectId.isValid(id)) {
        res.status(400).json({ success: false, error: 'Invalid template ID format' });
        return;
      }

      const existing = await Template.findOne({
        _id: new Types.ObjectId(id),
        tenantId: new Types.ObjectId(authTenantId),
      });

      if (!existing) {
        res.status(404).json({ success: false, error: 'Template not found for this tenant' });
        return;
      }

      templateData = {
        name: existing.name,
        category: existing.category,
        language: existing.language,
        components: existing.components as any[],
      };
    } else {
      const { name, category, language, components } = req.body;
      templateData = { name, category, language, components };
    }

    const validation = templateValidationService.validateTemplatePayload(templateData);

    if (!validation.valid) {
      res.status(400).json({
        success: false,
        valid: false,
        errors: validation.errors,
      });
      return;
    }

    res.status(200).json({
      success: true,
      valid: true,
      message: 'Template draft is valid for Meta submission',
    });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Error validating template draft:', errMsg);
    res.status(500).json({ success: false, error: errMsg });
  }
};

/**
 * Submit an eligible template draft to Meta for review
 * POST /api/templates/:id/submit
 */
export const submitTemplateForReview = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId || (req as any).user?.tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    const userRole = (req as any).user?.role;
    if (userRole && userRole !== 'ADMIN') {
      res.status(403).json({
        success: false,
        error: 'Forbidden: ADMIN role required to submit WhatsApp templates to Meta',
        code: 'FORBIDDEN',
      });
      return;
    }

    const { id } = req.params;
    if (!id || !Types.ObjectId.isValid(id)) {
      res.status(400).json({
        success: false,
        error: 'Invalid template ID format',
        code: 'INVALID_TEMPLATE_ID',
      });
      return;
    }

    // Cross-tenant payload check: never allow client body to override authenticated tenant context
    if (req.body?.tenantId && String(req.body.tenantId) !== String(authTenantId)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Cross-tenant access attempt',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const { wabaId } = req.body || {};

    const result = await templateSubmissionService.submitTemplate({
      tenantId: String(authTenantId),
      templateId: id,
      wabaId: typeof wabaId === 'string' && wabaId.trim() !== '' ? wabaId.trim() : undefined,
    });

    const updatedTemplate = await Template.findById(id);

    res.status(200).json({
      success: true,
      message: 'Template submitted to Meta successfully',
      template: updatedTemplate,
      remoteId: result.providerTemplateId,
      status: result.status,
    });
  } catch (error: unknown) {
    if (error instanceof TemplateSubmissionError) {
      logger.warn(`[TemplateController] Template submission error: ${error.message} (${error.code})`);
      res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
        details: error.details,
      });
      return;
    }

    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Unexpected error submitting template:', errMsg);
    res.status(500).json({
      success: false,
      error: errMsg,
      code: 'SUBMISSION_FAILED',
    });
  }
};

/**
 * Get submission state of a template
 * GET /api/templates/:id/status
 */
export const getTemplateSubmissionState = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    const { id } = req.params;
    if (!id || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid template ID format' });
      return;
    }

    const template = await Template.findOne({
      _id: new Types.ObjectId(id),
      tenantId: new Types.ObjectId(authTenantId),
    });

    if (!template) {
      res.status(404).json({ success: false, error: 'Template not found for this tenant' });
      return;
    }

    res.status(200).json({
      success: true,
      submissionState: {
        id: template._id.toString(),
        name: template.name,
        language: template.language,
        status: template.status,
        providerTemplateId: template.providerTemplateId,
        wabaId: template.wabaId,
        submissionError: template.submissionError,
        rejectionReason: template.rejectionReason,
        approvedAt: template.approvedAt,
        rejectedAt: template.rejectedAt,
        lastSyncedAt: template.lastSyncedAt,
      },
    });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    res.status(500).json({ success: false, error: errMsg });
  }
};

/**
 * Synchronize templates from Meta
 * POST /api/templates/sync
 */
export const syncTemplates = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId || (req as any).user?.tenantId;

    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
        code: 'UNAUTHORIZED',
      });
      return;
    }

    const tenantId = String(authTenantId);

    // Require ADMIN role
    const userRole = (req as any).user?.role;
    if (userRole && userRole !== 'ADMIN') {
      res.status(403).json({
        success: false,
        error: 'Forbidden: ADMIN role required to synchronize WhatsApp templates',
        code: 'FORBIDDEN',
      });
      return;
    }

    // Tenant forgery defense: never allow client body to override authenticated tenant context
    if (req.body?.tenantId && String(req.body.tenantId) !== tenantId) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Cross-tenant access attempt',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const { wabaId } = req.body || {};

    const result = await templateSyncService.syncTemplates({
      tenantId,
      wabaId: typeof wabaId === 'string' && wabaId.trim() !== '' ? wabaId.trim() : undefined,
    });

    res.status(200).json(result);
  } catch (error: unknown) {
    if (error instanceof TemplateSyncError) {
      logger.warn(`[TemplateController] Template sync validation error: ${error.message} (${error.code})`);
      res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
      });
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error(`[TemplateController] Meta Graph API error during sync: ${error.message}`, {
        statusCode: error.statusCode,
        providerCode: error.providerCode,
      });

      // Handle Rate Limits (HTTP 429 or provider code 80007 / 131056)
      if (error.statusCode === 429 || error.providerCode === 80007 || error.providerCode === 131056) {
        res.status(429).json({
          success: false,
          error: error.message,
          code: 'META_RATE_LIMIT_EXCEEDED',
        });
        return;
      }

      // Handle Permission / Token Errors (provider code 10, 190, 200)
      if (error.providerCode === 10 || error.providerCode === 190 || error.providerCode === 200) {
        res.status(403).json({
          success: false,
          error: error.message,
          code: 'META_PERMISSION_DENIED',
        });
        return;
      }

      // Handle Gateway / Timeout Errors (HTTP 502 / 504)
      if (error.statusCode === 502 || error.statusCode === 504) {
        res.status(error.statusCode).json({
          success: false,
          error: error.message,
          code: 'META_GATEWAY_ERROR',
        });
        return;
      }

      res.status(error.statusCode || 500).json({
        success: false,
        error: error.message,
        code: 'META_API_ERROR',
      });
      return;
    }

    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Unexpected error syncing templates:', errMsg);
    res.status(500).json({
      success: false,
      error: errMsg,
      code: 'TEMPLATE_SYNC_FAILED',
    });
  }
};
