import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Template } from '../models/Template';
import { templateSyncService } from '../services/templates/templateSync.service';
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
    const tenantId = (req.query.tenantId as string) || (req.headers['x-tenant-id'] as string);

    if (!tenantId || !Types.ObjectId.isValid(tenantId)) {
      res.status(400).json({
        success: false,
        error: 'Valid tenantId is required as a query parameter or x-tenant-id header',
      });
      return;
    }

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
    const tenantId = (req.query.tenantId as string) || (req.headers['x-tenant-id'] as string);

    if (!tenantId || !Types.ObjectId.isValid(tenantId)) {
      res.status(400).json({
        success: false,
        error: 'Valid tenantId is required to query template',
      });
      return;
    }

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
    const { tenantId, name, language, category, requestedCategory, components, status } = req.body;

    if (!tenantId || !Types.ObjectId.isValid(tenantId)) {
      res.status(400).json({
        success: false,
        error: 'Valid tenantId is required',
      });
      return;
    }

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

    const template = await Template.create({
      tenantId: new Types.ObjectId(tenantId),
      name: name.trim().toLowerCase(),
      language: language || 'en_US',
      category,
      requestedCategory: requestedCategory || category,
      components: components || [],
      status: status || 'DRAFT',
    });

    res.status(201).json({
      success: true,
      template,
    });
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Error creating template:', errMsg);
    res.status(400).json({ success: false, error: errMsg });
  }
};

/**
 * Synchronize templates from Meta
 * POST /api/templates/sync
 */
export const syncTemplates = async (req: Request, res: Response): Promise<void> => {
  try {
    const { tenantId, wabaId } = req.body;

    if (!tenantId || !Types.ObjectId.isValid(tenantId)) {
      res.status(400).json({
        success: false,
        error: 'Valid tenantId is required to synchronize templates',
      });
      return;
    }

    const result = await templateSyncService.syncTemplates({
      tenantId,
      wabaId,
    });

    res.status(200).json(result);
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : 'Internal Server Error';
    logger.error('[TemplateController] Error syncing templates:', errMsg);
    res.status(400).json({ success: false, error: errMsg });
  }
};
