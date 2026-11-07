import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Template, computeTemplateVariableCount, canonicalizeTemplateComponents, deriveTemplateDefaults } from '../models/Template';
import { Message } from '../models/Message';
import { Campaign } from '../models/Campaign';
import { TemplateMediaAsset } from '../models/TemplateMediaAsset';
import { templateSyncService, TemplateSyncError } from '../services/templates/templateSync.service';
import { templateValidationService } from '../services/templates/templateValidation.service';
import { templateMediaStorageService } from '../services/templates/templateMediaStorage.service';
import { templateMediaValidationService, TemplateMediaValidationError } from '../services/templates/templateMediaValidation.service';
import { WhatsAppAccount } from '../models/WhatsAppAccount';
import {
  templateSubmissionService,
  TemplateSubmissionError,
} from '../services/templates/templateSubmission.service';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../services/whatsapp/whatsappCloudApi.service';
import { logger } from '../utils/logger';

export interface MetaTemplateDiagnostic {
  code: string;
  statusCode: number;
  message: string;
  resolutionSteps: string[];
  wabaId?: string;
  templateName?: string;
  providerTemplateId?: string;
}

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

    const enrichedTemplates = templates.map((t) => {
      const obj: any = t.toObject ? t.toObject() : { ...t };
      if (!obj.defaults) {
        obj.defaults = deriveTemplateDefaults(obj);
      }
      return obj;
    });

    res.status(200).json({
      success: true,
      count: enrichedTemplates.length,
      templates: enrichedTemplates,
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

    const templateObj: any = template.toObject ? template.toObject() : { ...template };
    if (!templateObj.defaults) {
      templateObj.defaults = deriveTemplateDefaults(templateObj);
    }

    res.status(200).json({
      success: true,
      template: templateObj,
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
    const { name, language, category, requestedCategory, components, status, submit, wabaId, mediaAssetId, defaults } = req.body;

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

    let linkedMediaAsset: any = undefined;
    let validMediaAssetId: Types.ObjectId | undefined = undefined;

    if (mediaAssetId && typeof mediaAssetId === 'string' && Types.ObjectId.isValid(mediaAssetId)) {
      const asset = await TemplateMediaAsset.findOne({
        _id: new Types.ObjectId(mediaAssetId),
        tenantId: new Types.ObjectId(tenantId),
        storageStatus: 'STORED',
      });
      if (asset) {
        validMediaAssetId = asset._id;
        linkedMediaAsset = {
          mediaAssetId: asset._id,
          gridFsFileId: asset.gridFsFileId,
          originalFilename: asset.originalFilename,
          detectedMimeType: asset.detectedMimeType,
          headerFormat: asset.headerFormat,
          sizeBytes: asset.sizeBytes,
          sha256: asset.sha256,
        };
      }
    }

    const variableCount = computeTemplateVariableCount(components || []);

    let initialDefaults = defaults;
    if (!initialDefaults || Object.keys(initialDefaults).length === 0) {
      initialDefaults = deriveTemplateDefaults({
        components: components || [],
        mediaAssetId: validMediaAssetId,
        mediaAsset: linkedMediaAsset,
      });
    }

    const template = await Template.create({
      tenantId: new Types.ObjectId(tenantId),
      name: name.trim().toLowerCase(),
      language: language || 'en_US',
      category,
      requestedCategory: requestedCategory || category,
      components: components || [],
      variableCount,
      defaults: initialDefaults,
      status: status || 'DRAFT',
      ...(validMediaAssetId ? { mediaAssetId: validMediaAssetId, mediaAsset: linkedMediaAsset } : {}),
      ...(wabaId ? { wabaId } : {}),
    });

    if (validMediaAssetId) {
      await TemplateMediaAsset.findByIdAndUpdate(validMediaAssetId, {
        $set: { templateId: template._id },
      });
    }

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

/**
 * Update an existing template draft
 * PUT /api/templates/:id
 */
export const updateTemplate = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({
                success: false,
                error: 'Authentication required: verified tenantId not found on request context',
            });
            return;
        }
        const { id } = req.params;
        if (!id || !Types.ObjectId.isValid(id)) {
            res.status(400).json({ success: false, error: 'Invalid template ID format' });
            return;
        }
        const tenantId = authTenantId;
        const template = await Template.findOne({
            _id: new Types.ObjectId(id),
            tenantId: new Types.ObjectId(tenantId),
        });
        if (!template) {
            res.status(404).json({ success: false, error: 'Template not found for this tenant' });
            return;
        }
        if (['APPROVED', 'PENDING', 'SUBMITTED', 'SUBMISSION_PENDING'].includes(template.status)) {
            res.status(409).json({
                success: false,
                error: `Template with status ${template.status} cannot be modified directly. Only DRAFT or REJECTED templates may be edited.`,
                code: 'TEMPLATE_LOCKED',
            });
            return;
        }
        const { name, language, category, requestedCategory, components, wabaId, mediaAssetId, defaults, submit } = req.body;
        if (name !== undefined) {
            if (typeof name !== 'string' || name.trim() === '') {
                res.status(400).json({ success: false, error: 'Template name cannot be empty' });
                return;
            }
            template.name = name.trim().toLowerCase();
        }
        if (language !== undefined)
            template.language = language;
        if (category !== undefined)
            template.category = category;
        if (requestedCategory !== undefined)
            template.requestedCategory = requestedCategory;
        if (wabaId !== undefined)
            template.wabaId = wabaId;
        if (components !== undefined) {
            const sanitizedComponents = canonicalizeTemplateComponents(components);
            template.components = sanitizedComponents;
            template.variableCount = computeTemplateVariableCount(sanitizedComponents);
            template.markModified('components');
        }
        if (defaults !== undefined) {
            template.defaults = defaults;
            template.markModified('defaults');
        }
        if (mediaAssetId !== undefined) {
            if (mediaAssetId === null || mediaAssetId === '') {
                template.mediaAssetId = undefined;
                template.mediaAsset = undefined;
            }
            else {
                if (!Types.ObjectId.isValid(String(mediaAssetId))) {
                    res.status(400).json({ success: false, error: 'Invalid mediaAssetId format' });
                    return;
                }
                const asset = await TemplateMediaAsset.findOne({
                    _id: new Types.ObjectId(String(mediaAssetId)),
                    tenantId: new Types.ObjectId(tenantId),
                    storageStatus: 'STORED',
                });
                if (!asset) {
                    res.status(400).json({
                        success: false,
                        error: 'Media asset not found or does not belong to the authenticated tenant',
                    });
                    return;
                }
                template.mediaAssetId = asset._id;
                template.mediaAsset = {
                    mediaAssetId: asset._id,
                    gridFsFileId: asset.gridFsFileId,
                    originalFilename: asset.originalFilename,
                    detectedMimeType: asset.detectedMimeType,
                    headerFormat: asset.headerFormat,
                    sizeBytes: asset.sizeBytes,
                    sha256: asset.sha256,
                };
                asset.templateId = template._id;
                await asset.save();
            }
        }
        await template.save();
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
                wabaId: template.wabaId || wabaId,
            });
            const updatedTemplate = await Template.findById(template._id);
            res.status(200).json({
                success: true,
                template: updatedTemplate,
                submission: submissionResult,
            });
            return;
        }
        res.status(200).json({
            success: true,
            template,
        });
    }
    catch (error) {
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
        logger.error('[TemplateController] Error updating template:', errMsg);
        res.status(400).json({ success: false, error: errMsg });
    }
};

/**
 * Get persistent defaults for a template (works for APPROVED, DRAFT, etc.)
 * GET /api/templates/:id/defaults
 */
export const getTemplateDefaults = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({ success: false, error: 'Authentication required' });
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

        const defaults = template.defaults || deriveTemplateDefaults(template);
        res.status(200).json({
            success: true,
            defaults,
        });
    } catch (error: unknown) {
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error getting template defaults:', errMsg);
        res.status(500).json({ success: false, error: errMsg });
    }
};

/**
 * Update persistent defaults for a template (supports APPROVED, DRAFT, etc.)
 * PUT /api/templates/:id/defaults
 */
export const updateTemplateDefaults = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({ success: false, error: 'Authentication required' });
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

        const { defaults } = req.body;
        if (!defaults || typeof defaults !== 'object') {
            res.status(400).json({ success: false, error: 'defaults object is required' });
            return;
        }

        const existingDefaults = (template.defaults?.toObject ? template.defaults.toObject() : template.defaults) || {};
        const incomingDefaults = { ...defaults };
        const mergedDefaults: any = {
            ...existingDefaults,
            ...incomingDefaults,
            variables: {
                ...(existingDefaults.variables || {}),
                ...(incomingDefaults.variables || {}),
            },
        };

        if (incomingDefaults.headerMedia === null) {
            delete mergedDefaults.headerMedia;
        } else if (incomingDefaults.headerMedia === undefined && existingDefaults.headerMedia) {
            mergedDefaults.headerMedia = existingDefaults.headerMedia;
        }

        // Verify tenant isolation on referenced header media asset
        if (mergedDefaults.headerMedia?.mediaAssetId) {
            const assetId = String(mergedDefaults.headerMedia.mediaAssetId);
            if (Types.ObjectId.isValid(assetId)) {
                const existsOther = await TemplateMediaAsset.findById(assetId);
                const asset = await TemplateMediaAsset.findOne({
                    _id: new Types.ObjectId(assetId),
                    tenantId: new Types.ObjectId(authTenantId),
                    storageStatus: 'STORED',
                });
                if (!asset) {
                    res.status(existsOther ? 403 : 404).json({
                        success: false,
                        error: existsOther
                            ? 'Referenced header mediaAssetId does not belong to tenant'
                            : 'Referenced header media asset not found',
                    });
                    return;
                }
                mergedDefaults.headerMedia.url = `/api/templates/media/${asset._id}`;
                mergedDefaults.headerMedia.originalFilename = asset.originalFilename;
                mergedDefaults.headerMedia.detectedMimeType = asset.detectedMimeType;
                mergedDefaults.headerMedia.sizeBytes = asset.sizeBytes;
            }
        }

        // Verify tenant isolation on referenced carousel card media assets
        if (Array.isArray(mergedDefaults.carouselCards)) {
            for (const card of mergedDefaults.carouselCards) {
                if (card.headerMedia?.mediaAssetId) {
                    const cardAssetId = String(card.headerMedia.mediaAssetId);
                    if (Types.ObjectId.isValid(cardAssetId)) {
                        const existsOther = await TemplateMediaAsset.findById(cardAssetId);
                        const asset = await TemplateMediaAsset.findOne({
                            _id: new Types.ObjectId(cardAssetId),
                            tenantId: new Types.ObjectId(authTenantId),
                            storageStatus: 'STORED',
                        });
                        if (!asset) {
                            res.status(existsOther ? 403 : 404).json({
                                success: false,
                                error: existsOther
                                    ? `Referenced carousel card media asset ${cardAssetId} does not belong to tenant`
                                    : `Referenced carousel card media asset ${cardAssetId} not found`,
                            });
                            return;
                        }
                        card.headerMedia.url = `/api/templates/media/${asset._id}`;
                        card.headerMedia.originalFilename = asset.originalFilename;
                        card.headerMedia.detectedMimeType = asset.detectedMimeType;
                        card.headerMedia.sizeBytes = asset.sizeBytes;
                    }
                }
            }
        }

        mergedDefaults.updatedAt = new Date();
        template.defaults = mergedDefaults;
        template.markModified('defaults');
        await template.save();

        res.status(200).json({
            success: true,
            template,
            defaults: template.defaults,
        });
    } catch (error: unknown) {
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error updating template defaults:', errMsg);
        res.status(500).json({ success: false, error: errMsg });
    }
};

/**
 * Upload a media attachment for a template draft to MongoDB GridFS
 * POST /api/templates/media/upload
 */
export const uploadTemplateMedia = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({
                success: false,
                error: 'Authentication required: verified tenantId not found on request context',
            });
            return;
        }
        if (!req.file) {
            res.status(400).json({
                success: false,
                error: 'No file uploaded. Please provide a valid file in the "file" field.',
            });
            return;
        }
        const { headerFormat, templateId, category } = req.body;
        if (!headerFormat || !['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(headerFormat).toUpperCase())) {
            res.status(400).json({
                success: false,
                error: 'Invalid or missing headerFormat. Must be IMAGE, VIDEO, or DOCUMENT.',
            });
            return;
        }
        const uploaderId = (req as any).user?._id;
        const asset = await templateMediaStorageService.storeMedia({
            tenantId: authTenantId,
            templateId,
            uploaderId,
            headerFormat: String(headerFormat).toUpperCase() as any,
            originalFilename: req.file.originalname,
            buffer: req.file.buffer,
            category,
        });
        res.status(201).json({
            success: true,
            asset: {
                mediaAssetId: asset._id.toString(),
                originalFilename: asset.originalFilename,
                detectedMimeType: asset.detectedMimeType,
                headerFormat: asset.headerFormat,
                sizeBytes: asset.sizeBytes,
                url: `/api/templates/media/${asset._id.toString()}`,
            },
        });
    }
    catch (error) {
        if (error instanceof TemplateMediaValidationError) {
            res.status(error.statusCode).json({
                success: false,
                error: error.message,
                code: error.code,
            });
            return;
        }
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error uploading template media:', errMsg);
        res.status(400).json({ success: false, error: errMsg });
    }
};

/**
 * Request or retrieve a Meta Resumable Upload sample handle for a stored media asset.
 * POST /api/templates/media/:assetId/meta-sample-handle
 * Enforces strict tenant isolation and uses the tenant's connected WhatsApp account.
 */
export const uploadMediaSampleToMeta = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId;
    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
      });
      return;
    }

    const { assetId } = req.params;
    if (!assetId || !Types.ObjectId.isValid(assetId)) {
      res.status(400).json({ success: false, error: 'Invalid media asset ID', code: 'INVALID_ASSET_ID' });
      return;
    }

    const tenantObjectId = new Types.ObjectId(authTenantId);
    const assetObjectId = new Types.ObjectId(assetId);

    const asset = await TemplateMediaAsset.findOne({
      _id: assetObjectId,
      tenantId: tenantObjectId,
      storageStatus: 'STORED',
    });

    if (!asset) {
      res.status(404).json({ success: false, error: 'Media asset not found for this tenant', code: 'ASSET_NOT_FOUND' });
      return;
    }

    // Resolve connected WhatsApp Account
    let account = await WhatsAppAccount.findOne({
      tenantId: tenantObjectId,
      status: { $in: ['CONNECTED', 'ACTIVE'] },
    }).sort({ updatedAt: -1 });

    if (!account) {
      account = await WhatsAppAccount.findOne({ tenantId: tenantObjectId }).sort({ updatedAt: -1 });
    }

    if (!account || !account.wabaId) {
      res.status(400).json({
        success: false,
        error: 'No connected WhatsApp Business Account found for this tenant. Please connect an account first.',
        code: 'MISSING_WABA_ACCOUNT',
      });
      return;
    }

    const targetWabaId = account.wabaId;

    // Check if we already have a valid unexpired handle for this exact WABA
    const now = Date.now();
    if (
      asset.metaHandle &&
      asset.metaHandleExpiresAt &&
      new Date(asset.metaHandleExpiresAt).getTime() > now &&
      (!asset.metaHandleWabaId || asset.metaHandleWabaId === targetWabaId)
    ) {
      res.status(200).json({
        success: true,
        handle: asset.metaHandle,
        expiresAt: asset.metaHandleExpiresAt,
        wabaId: targetWabaId,
        reused: true,
      });
      return;
    }

    // Retrieve binary buffer from GridFS
    const { buffer } = await templateMediaStorageService.getMediaBuffer(assetObjectId, tenantObjectId);

    // Resolve Meta access token
    let accessToken: string;
    try {
      accessToken = account.getDecryptedAccessToken();
    } catch {
      accessToken = (account as any).accessToken || '';
    }

    const uploadResult = await whatsappCloudApiService.uploadTemplateSampleMedia({
      wabaId: targetWabaId,
      appId: account.businessId || process.env.META_APP_ID,
      accessToken,
      filename: asset.originalFilename,
      mimeType: asset.detectedMimeType,
      fileBuffer: buffer,
    });

    if (!uploadResult || !uploadResult.headerHandle) {
      throw new Error('Meta resumable upload returned an empty media handle');
    }

    const headerHandle = uploadResult.headerHandle;
    asset.metaHandle = headerHandle;
    asset.metaHandleExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    asset.metaHandleWabaId = targetWabaId;
    await asset.save();

    res.status(200).json({
      success: true,
      handle: headerHandle,
      expiresAt: asset.metaHandleExpiresAt,
      wabaId: targetWabaId,
      reused: false,
    });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error);
    logger.error('[TemplateController] Error uploading media sample to Meta:', errMsg);
    res.status(502).json({
      success: false,
      error: `Failed to upload media sample to Meta: ${errMsg}`,
      code: 'META_MEDIA_UPLOAD_FAILED',
    });
  }
};



/**
 * Stream an authorized template media attachment from MongoDB GridFS
 * GET /api/templates/media/:assetId
 */
export const getTemplateMedia = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({
                success: false,
                error: 'Authentication required: verified tenantId not found on request context',
            });
            return;
        }
        const { assetId } = req.params;
        const { stream, asset } = await templateMediaStorageService.getMediaStream(assetId, authTenantId);
        res.setHeader('Content-Type', asset.detectedMimeType);
        res.setHeader('Content-Length', asset.sizeBytes);
        res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(asset.originalFilename)}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=86400');
        stream.on('error', (streamErr) => {
            logger.error(`[TemplateController] Stream error for asset ${assetId}:`, streamErr);
            if (!res.headersSent) {
                res.status(500).json({ success: false, error: 'Failed to stream media asset' });
            }
        });
        stream.pipe(res);
    }
    catch (error) {
        if (error instanceof TemplateMediaValidationError) {
            res.status(error.statusCode).json({
                success: false,
                error: error.message,
                code: error.code,
            });
            return;
        }
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error retrieving template media:', errMsg);
        res.status(500).json({ success: false, error: errMsg });
    }
};

/**
 * Delete a draft template media attachment from MongoDB GridFS
 * DELETE /api/templates/media/:assetId
 */
export const deleteTemplateMedia = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({
                success: false,
                error: 'Authentication required: verified tenantId not found on request context',
            });
            return;
        }
        const { assetId } = req.params;
        await templateMediaStorageService.deleteMediaAsset(assetId, authTenantId);
        res.status(200).json({
            success: true,
            message: 'Media attachment deleted successfully',
        });
    }
    catch (error) {
        if (error instanceof TemplateMediaValidationError) {
            res.status(error.statusCode).json({
                success: false,
                error: error.message,
                code: error.code,
            });
            return;
        }
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error deleting template media:', errMsg);
        res.status(400).json({ success: false, error: errMsg });
    }
};

/**
 * Diagnostic helper to translate raw Meta Graph API errors into actionable,
 * user-friendly error messages and step-by-step resolution guidance.
 */
export function diagnoseMetaTemplateError(error: any, context: { wabaId?: string; templateName?: string; providerTemplateId?: string }): MetaTemplateDiagnostic {
    const errMsg = error?.message || (error instanceof Error ? error.message : String(error));
    const errCode = error?.providerCode || error?.code;
    const subcode = error?.subcode;
    const isNotFound = Boolean(error?.isNotFound ||
        error?.statusCode === 404 ||
        subcode === 33 ||
        errMsg.toLowerCase().includes('not found') ||
        errMsg.toLowerCase().includes('does not exist') ||
        errMsg.toLowerCase().includes('unsupported delete request'));
    if (isNotFound) {
        return {
            code: 'TEMPLATE_NOT_FOUND_ON_META',
            statusCode: 404,
            message: `Template "${context.templateName || ''}" does not exist on Meta WhatsApp Business Platform (it may have been deleted directly in Meta Business Manager).`,
            resolutionSteps: [
                'The template was already deleted or does not exist on Meta.',
                'Local record can be safely removed from Oxiro.',
            ],
            ...context,
        };
    }
    // Check for WABA permission error (#100 Need permission on either WhatsApp Business Account or owner/shared business)
    if (errMsg.includes('Need permission on either WhatsApp Business Account') ||
        errMsg.includes('owner/shared business') ||
        (errCode === 100 && errMsg.toLowerCase().includes('permission'))) {
        return {
            code: 'META_WABA_PERMISSION_DENIED',
            statusCode: 403,
            message: `Meta WhatsApp Cloud API error: (#100) Need permission on either WhatsApp Business Account or owner/shared business. Your Meta access token lacks assigned permissions for WABA ${context.wabaId || 'account'}.`,
            resolutionSteps: [
                '1. Open Meta Business Suite (https://business.facebook.com) or Meta Business Manager.',
                '2. Navigate to Business Settings > Accounts > WhatsApp Accounts.',
                `3. Select the WhatsApp Business Account (WABA ID: ${context.wabaId || 'configured WABA'}).`,
                '4. Click "Assign People" or "Assign System Users".',
                '5. Select your System User or User account and enable "Full Control" (Manage WhatsApp Business Account).',
                '6. If managing across shared business portfolios, verify that your Business Portfolio has Admin ownership or shared template management access to the WABA.',
                '7. If using a single-language delete, ensure the Meta Provider ID (hsm_id) is included.',
            ],
            ...context,
        };
    }
    // Check for #200 Permission Denied (missing OAuth permission)
    if (errCode === 200 ||
        errMsg.includes('Permission denied (#200)') ||
        errMsg.toLowerCase().includes('permissions disallowed')) {
        return {
            code: 'META_PERMISSION_DENIED',
            statusCode: 403,
            message: `Meta WhatsApp Cloud API error: (#200) Permission denied. The access token is missing the required "whatsapp_business_management" scope.`,
            resolutionSteps: [
                '1. Open Meta Business Manager > System Users.',
                '2. Generate a new token with "whatsapp_business_management" and "whatsapp_business_messaging" permissions checked.',
                '3. Go to Oxiro Settings > WhatsApp Integration and update your connection with the new token.',
            ],
            ...context,
        };
    }
    // Check for #190 Token Expired / Revoked
    if (errCode === 190 ||
        subcode === 463 ||
        subcode === 467 ||
        subcode === 458 ||
        errMsg.toLowerCase().includes('session has expired') ||
        errMsg.toLowerCase().includes('error validating access token')) {
        return {
            code: subcode === 458 ? 'META_TOKEN_REVOKED' : 'META_TOKEN_EXPIRED',
            statusCode: 401,
            message: `Meta WhatsApp Cloud API error: (#190) The WhatsApp access token has expired or been revoked.`,
            resolutionSteps: [
                '1. In Oxiro, go to Settings > WhatsApp Integration.',
                '2. Reconnect your WhatsApp Business Account via Embedded Signup or generate a new System User token in Meta Business Manager.',
            ],
            ...context,
        };
    }
    // Generic / Default
    return {
        code: error?.providerCode ? `META_ERROR_${error.providerCode}` : 'META_DELETION_FAILED',
        statusCode: error?.statusCode || 400,
        message: errMsg,
        resolutionSteps: [
            'Check Meta WhatsApp Cloud API status and verify your WhatsApp Business Account is in good standing.',
            'Verify that the template is not blocked by Meta review or policy violations.',
        ],
        ...context,
    };
}
/**
 * Delete a template (draft or Meta-registered)
 * DELETE /api/templates/:id?deleteFromMeta=true&force=false
 * Requires ADMIN role and strict tenant isolation.
 */
export const deleteTemplate = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({
                success: false,
                error: 'Authentication required: verified tenantId not found on request context',
            });
            return;
        }
        const userRole = (req as any).user?.role;
        if (userRole && userRole !== 'ADMIN') {
            res.status(403).json({
                success: false,
                error: 'Forbidden: ADMIN role required to delete WhatsApp templates',
                code: 'FORBIDDEN',
            });
            return;
        }
        const { id } = req.params;
        if (!id || !Types.ObjectId.isValid(id)) {
            res.status(400).json({ success: false, error: 'Invalid template ID format' });
            return;
        }
        const tenantObjectId = new Types.ObjectId(authTenantId);
        const templateObjectId = new Types.ObjectId(id);
        // 1. Locate template strictly under authenticated tenant
        const template = await Template.findOne({
            _id: templateObjectId,
            tenantId: tenantObjectId,
        });
        if (!template) {
            const existsInOtherTenant = await Template.exists({ _id: templateObjectId });
            if (existsInOtherTenant) {
                logger.warn(`[TemplateController] Cross-tenant deletion attempt blocked! Tenant ${authTenantId} tried to delete template ${id}`);
            }
            res.status(404).json({ success: false, error: 'Template not found' });
            return;
        }
        // 2. Prevent deletion if template is in uncertain in-flight state
        if (template.status === 'SUBMISSION_PENDING') {
            res.status(409).json({
                success: false,
                error: `Template "${template.name}" has an in-flight submission or uncertain remote status. Please synchronize templates to reconcile remote state before deleting.`,
                code: 'UNCERTAIN_REMOTE_STATE',
            });
            return;
        }
        // 3. Campaign Dependency Guard: Check for active campaigns referencing this template
        const activeCampaigns = await Campaign.find({
            tenantId: tenantObjectId,
            templateId: templateObjectId,
            status: {
                $in: [
                    'SCHEDULED',
                    'DISPATCHING',
                    'UNDO_GRACE_WINDOW',
                    'GRACE_PERIOD',
                    'READY_TO_DEPLOY',
                    'READY',
                    'PAUSED',
                ],
            },
        }).select('name status');
        const force = req.query.force === 'true' || req.body?.force === true;
        if (activeCampaigns.length > 0 && !force) {
            res.status(409).json({
                success: false,
                error: `Template "${template.name}" is actively referenced by ${activeCampaigns.length} campaign(s): ${activeCampaigns.map((c) => `"${c.name}" (${c.status})`).join(', ')}. Please cancel or update these campaigns before deleting, or confirm force deletion (force=true).`,
                code: 'TEMPLATE_IN_USE_BY_CAMPAIGNS',
                activeCampaigns: activeCampaigns.map((c) => ({ id: c._id, name: c.name, status: c.status })),
                resolutionSteps: [
                    'Cancel, reschedule, or reassign active campaigns referencing this template before deleting.',
                    'Alternatively, pass force=true to proceed with template deletion despite active campaigns.',
                ],
            });
            return;
        }
        const isMetaRegistered = Boolean(template.providerTemplateId || template.status !== 'DRAFT');
        const deleteFromMeta = req.query.deleteFromMeta === 'true' || req.body?.deleteFromMeta === true;
        // 4. For Meta-registered templates, explicit confirmation is required
        if (isMetaRegistered && !deleteFromMeta) {
            res.status(400).json({
                success: false,
                error: `Template "${template.name}" is registered with Meta (Provider ID: ${template.providerTemplateId || 'N/A'}). Remote deletion confirmation is required (deleteFromMeta=true).`,
                code: 'REMOTE_DELETION_CONFIRMATION_REQUIRED',
            });
            return;
        }
        // 5. Remote Meta Deletion if registered
        let deletedMeta = false;
        if (isMetaRegistered && deleteFromMeta) {
            // Resolve target WABA
            let targetWabaId = template.wabaId;
            if (!targetWabaId) {
                let accountCandidate = await WhatsAppAccount.findOne({
                    tenantId: tenantObjectId,
                    status: { $in: ['CONNECTED', 'ACTIVE'] },
                }).sort({ updatedAt: -1 });
                if (!accountCandidate) {
                    accountCandidate = await WhatsAppAccount.findOne({
                        tenantId: tenantObjectId,
                    }).sort({ updatedAt: -1 });
                }
                if (accountCandidate?.wabaId) {
                    targetWabaId = accountCandidate.wabaId;
                }
            }
            if (!targetWabaId) {
                res.status(400).json({
                    success: false,
                    error: 'WABA ID could not be resolved for Meta template deletion. Connected WhatsApp Business Account required.',
                    code: 'MISSING_WABA_ID',
                });
                return;
            }
            // Verify WABA ownership strictly under tenant
            const otherTenantAccount = await WhatsAppAccount.findOne({
                wabaId: targetWabaId,
                tenantId: { $ne: tenantObjectId },
            });
            if (otherTenantAccount) {
                logger.warn(`[TemplateController] Cross-tenant WABA deletion blocked! Tenant ${authTenantId} requested delete on WABA ${targetWabaId} owned by tenant ${otherTenantAccount.tenantId}`);
                res.status(403).json({
                    success: false,
                    error: `WhatsApp Business Account ${targetWabaId} does not belong to the authenticated tenant.`,
                    code: 'CROSS_TENANT_WABA_FORBIDDEN',
                });
                return;
            }
            const account = await WhatsAppAccount.findOne({
                tenantId: tenantObjectId,
                wabaId: targetWabaId,
            }).select('+accessToken');
            if (!account) {
                res.status(404).json({
                    success: false,
                    error: `Connected WhatsApp Business Account not found for WABA: ${targetWabaId}`,
                    code: 'ACCOUNT_NOT_FOUND',
                });
                return;
            }
            let accessToken;
            try {
                accessToken = account.getDecryptedAccessToken();
            }
            catch (decryptErr) {
                logger.error(`[TemplateController] Failed to decrypt accessToken for tenant ${authTenantId}, account ${account._id}`);
                res.status(400).json({
                    success: false,
                    error: 'WhatsApp access token could not be decrypted for this account. Please reconnect via Embedded Signup.',
                    code: 'MISSING_ACCESS_TOKEN',
                });
                return;
            }
            // Pre-deletion Meta Template ID Auto-Resolution:
            // If template lacks providerTemplateId, resolve it from Meta to ensure language-level deletion with hsm_id
            let resolvedTemplateId = template.providerTemplateId;
            let alreadyAbsentOnMeta = false;
            if (!resolvedTemplateId) {
                try {
                    const remoteTemplates = await whatsappCloudApiService.getMessageTemplates({
                        wabaId: targetWabaId,
                        accessToken,
                        name: template.name,
                    });
                    const sameNameTemplates = (remoteTemplates || []).filter((t) => t.name.toLowerCase() === template.name.toLowerCase());
                    if (sameNameTemplates.length === 0) {
                        // Template does not exist on Meta at all (already deleted or never synced)
                        alreadyAbsentOnMeta = true;
                        logger.info(`[TemplateController] Template "${template.name}" does not exist on Meta WABA ${targetWabaId}. Skipping Meta DELETE call and proceeding with local record removal.`);
                    }
                    else {
                        const langMatch = sameNameTemplates.find((t) => t.language === template.language);
                        if (langMatch) {
                            resolvedTemplateId = langMatch.id;
                            template.providerTemplateId = langMatch.id;
                            template.wabaId = targetWabaId;
                            await template.save();
                            logger.info(`[TemplateController] Auto-resolved missing Meta providerTemplateId (${langMatch.id}) for template "${template.name}" (${template.language})`);
                        }
                        else {
                            // Other languages exist on Meta for this template name, but this language does not exist!
                            // Invariant: DO NOT call DELETE by name alone, as that would delete all other languages!
                            alreadyAbsentOnMeta = true;
                            logger.info(`[TemplateController] Language "${template.language}" for template "${template.name}" not found on Meta among versions [${sameNameTemplates.map((t) => t.language).join(', ')}]. Preserving other languages and proceeding with local cleanup.`);
                        }
                    }
                }
                catch (resolveErr: any) {
                    logger.warn(`[TemplateController] Failed to auto-resolve remote template ID before deletion: ${resolveErr?.message || resolveErr}`);
                    const diag = diagnoseMetaTemplateError(resolveErr, {
                        wabaId: targetWabaId,
                        templateName: template.name,
                    });
                    if (diag.statusCode === 401 || diag.statusCode === 403) {
                        res.status(diag.statusCode).json({
                            success: false,
                            error: diag.message,
                            code: diag.code,
                            resolutionSteps: diag.resolutionSteps,
                            details: {
                                wabaId: targetWabaId,
                                templateName: template.name,
                            },
                        });
                        return;
                    }
                }
            }
            if (!alreadyAbsentOnMeta) {
                // Invoke Meta Graph API deletion
                try {
                    await whatsappCloudApiService.deleteMessageTemplate({
                        wabaId: targetWabaId,
                        accessToken,
                        name: template.name,
                        templateId: resolvedTemplateId,
                    });
                    deletedMeta = true;
                    logger.info(`[TemplateController] Deleted template "${template.name}" from Meta (WABA: ${targetWabaId}, Provider ID: ${resolvedTemplateId || 'all'})`);
                }
                catch (metaErr) {
                    const diag = diagnoseMetaTemplateError(metaErr, {
                        wabaId: targetWabaId,
                        templateName: template.name,
                        providerTemplateId: resolvedTemplateId,
                    });
                    if (diag.code === 'TEMPLATE_NOT_FOUND_ON_META') {
                        logger.info(`[TemplateController] Template "${template.name}" was not found on Meta during deletion. Proceeding with local cleanup.`);
                        deletedMeta = true;
                    }
                    else {
                        logger.error(`[TemplateController] Meta template deletion failed for "${template.name}":`, diag.message);
                        res.status(diag.statusCode).json({
                            success: false,
                            error: diag.message,
                            code: diag.code,
                            resolutionSteps: diag.resolutionSteps,
                            details: {
                                wabaId: targetWabaId,
                                templateName: template.name,
                                providerTemplateId: resolvedTemplateId,
                            },
                        });
                        return;
                    }
                }
            }
            else {
                deletedMeta = true;
            }
        }
        // 6. Clean up associated GridFS media if unreferenced by any other template in tenant
        if (template.mediaAssetId) {
            const otherReferences = await Template.countDocuments({
                _id: { $ne: template._id },
                tenantId: tenantObjectId,
                mediaAssetId: template.mediaAssetId,
            });
            if (otherReferences === 0) {
                try {
                    await templateMediaStorageService.deleteMediaAsset(template.mediaAssetId, tenantObjectId);
                    logger.info(`[TemplateController] Cleaned up unreferenced media asset ${template.mediaAssetId} for template ${template._id}`);
                }
                catch (mediaErr: any) {
                    logger.warn(`[TemplateController] Non-fatal media cleanup notice: ${mediaErr?.message || mediaErr}`);
                }
            }
        }
        // 7. Delete local MongoDB record
        await Template.deleteOne({ _id: template._id, tenantId: tenantObjectId });
        logger.info(`[TemplateController] Deleted template "${template.name}" (${template._id}) for tenant ${authTenantId}`);
        res.status(200).json({
            success: true,
            message: deletedMeta
                ? `Template "${template.name}" was successfully deleted from Meta and removed locally.`
                : `Local template draft "${template.name}" was deleted successfully.`,
            deletedLocal: true,
            deletedMeta,
        });
    }
    catch (error) {
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error deleting template:', errMsg);
        res.status(500).json({ success: false, error: errMsg });
    }
};

/**
 * Mask a phone number to prevent PII exposure (e.g. "+1234 •••• 5678")
 */
function maskPhoneNumber(phone: string): string {
    if (!phone)
        return 'Unknown';
    const cleaned = phone.trim();
    if (cleaned.length <= 6)
        return '••••••';
    const prefix = cleaned.slice(0, 4);
    const suffix = cleaned.slice(-4);
    return `${prefix} •••• ${suffix}`;
}
/**
 * GET /api/templates/logs
 * Retrieves sent message logs and delivery status for templates within the tenant.
 * Strictly tenant-isolated. Phone numbers are redacted to comply with Zero PII policy.
 */
export const getTemplateLogs = async (req: Request, res: Response): Promise<void> => {
    try {
        const authTenantId = (req as any).tenantId;
        if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
            res.status(401).json({
                success: false,
                error: 'Authentication required: verified tenantId not found on request context',
            });
            return;
        }
        const tenantObjectId = new Types.ObjectId(authTenantId);
        const { templateId, templateName, limit = 50 } = req.query;
        const query: any = {
            tenantId: tenantObjectId,
            type: 'TEMPLATE',
        };
        const templateIdStr = typeof templateId === 'string' ? templateId : undefined;
        if (templateIdStr && Types.ObjectId.isValid(templateIdStr)) {
            query.$or = [
                { 'content.template.templateId': new Types.ObjectId(templateIdStr) },
                ...(templateName ? [{ 'content.template.name': templateName }] : []),
            ];
        }
        else if (templateName) {
            query['content.template.name'] = templateName;
        }
        const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 100);
        const messages = await Message.find(query)
            .populate('contactId', 'phone name')
            .sort({ createdAt: -1 })
            .limit(safeLimit)
            .lean();
        const logs = messages.map((msg) => {
            const contact = msg.contactId;
            const rawPhone = contact?.phone || '';
            return {
                _id: msg._id,
                messageId: msg._id,
                providerMessageId: msg.provider?.messageId || null,
                templateName: msg.content?.template?.name || 'template',
                templateLanguage: msg.content?.template?.language || 'en_US',
                parameters: msg.content?.template?.parameters || [],
                recipient: maskPhoneNumber(rawPhone),
                contactName: contact?.name || 'Customer',
                status: msg.provider?.status || 'ACCEPTED',
                timestamp: msg.createdAt,
                error: msg.provider?.error?.message || null,
            };
        });
        res.status(200).json({
            success: true,
            logs,
        });
    }
    catch (error) {
        const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
        logger.error('[TemplateController] Error retrieving template logs:', errMsg);
        res.status(500).json({ success: false, error: errMsg });
    }
};

