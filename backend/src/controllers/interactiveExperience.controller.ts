import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { interactiveExperienceService } from '../services/interactive/interactiveExperience.service';
import { whatsappOutboundService } from '../services/outbound/whatsappOutbound.service';
import { WhatsAppNumber } from '../models/WhatsAppNumber';
import { logger } from '../utils/logger';

function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId || (req as any).user?.tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(String(authTenantId))) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }
  return new Types.ObjectId(String(authTenantId));
}

/**
 * GET /api/interactive-experiences
 * List all interactive experiences for the tenant
 */
export const listExperiences = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const experiences = await interactiveExperienceService.listExperiences(tenantId);
    res.status(200).json({ success: true, experiences });
  } catch (err: any) {
    logger.error('Failed to list interactive experiences:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/interactive-experiences/preset
 * Get standard Jasper's Market starter preset configuration
 */
export const getPreset = async (_req: Request, res: Response): Promise<void> => {
  try {
    const preset = interactiveExperienceService.getJaspersMarketPreset();
    res.status(200).json({ success: true, preset });
  } catch (err: any) {
    logger.error('Failed to get interactive preset:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/interactive-experiences/:id
 * Retrieve a specific experience by ID
 */
export const getExperience = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid experience ID format' });
      return;
    }

    const experience = await interactiveExperienceService.getExperience(tenantId, id);
    if (!experience) {
      res.status(404).json({ success: false, error: 'Interactive experience not found' });
      return;
    }

    res.status(200).json({ success: true, experience });
  } catch (err: any) {
    logger.error('Failed to get interactive experience:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/interactive-experiences
 * Create a new interactive experience
 */
export const createExperience = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const experience = await interactiveExperienceService.createExperience(tenantId, req.body);
    res.status(201).json({ success: true, experience });
  } catch (err: any) {
    logger.error('Failed to create interactive experience:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PUT /api/interactive-experiences/:id
 * Update an existing interactive experience
 */
export const updateExperience = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid experience ID format' });
      return;
    }

    const experience = await interactiveExperienceService.updateExperience(tenantId, id, req.body);
    if (!experience) {
      res.status(404).json({ success: false, error: 'Interactive experience not found' });
      return;
    }

    res.status(200).json({ success: true, experience });
  } catch (err: any) {
    logger.error('Failed to update interactive experience:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/interactive-experiences/:id/toggle
 * Toggle enabled state of an experience
 */
export const toggleExperience = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid experience ID format' });
      return;
    }

    const experience = await interactiveExperienceService.toggleExperience(tenantId, id);
    if (!experience) {
      res.status(404).json({ success: false, error: 'Interactive experience not found' });
      return;
    }

    res.status(200).json({ success: true, experience });
  } catch (err: any) {
    logger.error('Failed to toggle interactive experience:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * DELETE /api/interactive-experiences/:id
 * Delete an interactive experience
 */
export const deleteExperience = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid experience ID format' });
      return;
    }

    const deleted = await interactiveExperienceService.deleteExperience(tenantId, id);
    if (!deleted) {
      res.status(404).json({ success: false, error: 'Interactive experience not found' });
      return;
    }

    res.status(200).json({ success: true, message: 'Experience deleted successfully' });
  } catch (err: any) {
    logger.error('Failed to delete interactive experience:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/interactive-experiences/:id/test-send
 * Test-send welcome message for an experience to a recipient phone number
 */
export const testSendExperience = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { to, whatsappNumberId } = req.body;

    if (!id || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid experience ID format' });
      return;
    }

    if (!to || typeof to !== 'string' || to.trim() === '') {
      res.status(400).json({ success: false, error: 'Recipient phone number ("to") is required' });
      return;
    }

    const trimmedPhone = to.trim();
    if (!/^\+?[0-9]{8,15}$/.test(trimmedPhone)) {
      res.status(400).json({
        success: false,
        error: 'Invalid recipient phone number format. Must contain 8 to 15 digits.',
      });
      return;
    }

    const exp = await interactiveExperienceService.getExperience(tenantId, id);
    if (!exp) {
      res.status(404).json({ success: false, error: 'Interactive experience not found' });
      return;
    }

    // Resolve tenant's whatsapp number if not explicitly specified
    let targetNumberId = whatsappNumberId;
    if (targetNumberId) {
      if (!Types.ObjectId.isValid(String(targetNumberId))) {
        res.status(400).json({ success: false, error: 'Invalid whatsappNumberId format' });
        return;
      }
      const verifiedNumber = await WhatsAppNumber.findOne({
        _id: new Types.ObjectId(String(targetNumberId)),
        tenantId,
      });
      if (!verifiedNumber) {
        res.status(400).json({
          success: false,
          error: 'WhatsApp phone number not found for this tenant',
        });
        return;
      }
      targetNumberId = verifiedNumber._id;
    } else {
      const defaultNumber = await WhatsAppNumber.findOne({
        tenantId,
        status: { $in: ['CONNECTED', 'ACTIVE'] },
      });
      if (!defaultNumber) {
        res.status(400).json({
          success: false,
          error: 'No connected WhatsApp phone number found for this tenant',
        });
        return;
      }
      targetNumberId = defaultNumber._id;
    }

    const sendResult = await whatsappOutboundService.sendInteractiveButtonMessage({
      tenantId,
      whatsappNumberId: targetNumberId,
      to,
      bodyText: exp.welcomeMessage.bodyText,
      headerText: exp.welcomeMessage.headerText,
      footerText: exp.welcomeMessage.footerText,
      buttons: exp.welcomeMessage.buttons,
      source: 'HUMAN_AGENT',
    });

    res.status(200).json({
      success: true,
      message: 'Test interactive experience message sent successfully',
      result: sendResult,
    });
  } catch (err: any) {
    logger.error('Failed to test-send interactive experience:', {
      tenantId: req.params?.id,
      errorMessage: err?.message || String(err),
    });
    res.status(400).json({ success: false, error: err.message });
  }
};
