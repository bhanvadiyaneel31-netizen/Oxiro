import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Template } from '../models/Template';
import { WhatsAppNumber } from '../models/WhatsAppNumber';
import {
  whatsappOutboundService,
  SendTemplateMessageOptions,
  OutboundEligibilityError,
} from '../services/outbound/whatsappOutbound.service';
import { WhatsAppCloudApiError } from '../services/whatsapp/whatsappCloudApi.service';
import { logger } from '../utils/logger';

/**
 * Mask a phone number to prevent PII exposure in responses and logs
 */
function maskPhoneNumber(phone?: string): string {
  if (!phone) return 'Unknown';
  const cleaned = phone.trim();
  if (cleaned.length <= 6) return '••••••';
  const prefix = cleaned.slice(0, 4);
  const suffix = cleaned.slice(-4);
  return `${prefix} •••• ${suffix}`;
}

/**
 * Check for SSRF risks in client-provided media URLs
 */
function validateMediaUrl(urlString: string): { valid: boolean; error?: string } {
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, error: 'Media URL must use http or https protocol' };
    }

    const hostname = parsed.hostname.toLowerCase();
    // Disallow loopback and private networks
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.') ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)
    ) {
      return { valid: false, error: 'Media URL cannot point to internal or private IP addresses' };
    }

    return { valid: true };
  } catch {
    return { valid: false, error: 'Malformed media URL' };
  }
}

/**
 * POST /api/public/v1/messages
 * POST /api/public/v1/messages/template
 *
 * Dispatches an approved WhatsApp message template via the authenticated tenant's WABA.
 * Authenticates via API Key (X-API-Key or Bearer token) and strictly binds tenant context.
 */
export async function sendPublicMessage(req: Request, res: Response): Promise<void> {
  try {
    const authTenantId = (req as any).tenantId;
    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: valid tenant credentials not found on request context',
      });
      return;
    }

    const tenantId = new Types.ObjectId(authTenantId);
    const body = req.body || {};

    // Defense-in-depth: Never trust client-supplied tenantId, ownerId, or wabaId
    if (body.tenantId && String(body.tenantId) !== String(tenantId)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Tenant ID mismatch. You cannot access or manipulate resources outside your authenticated tenant.',
      });
      return;
    }

    const {
      to,
      templateId,
      templateName,
      language,
      variables,
      parameters,
      mediaUrl,
      mediaId,
      filename,
      headerMedia,
      whatsappNumberId,
      idempotencyKey,
    } = body;

    // 1. Validate recipient phone number
    if (!to || typeof to !== 'string' || to.trim().length === 0) {
      res.status(400).json({
        success: false,
        error: 'Missing required field: "to". Please specify recipient phone number in international format (e.g. +14155552671).',
      });
      return;
    }

    const cleanedPhone = to.trim();
    const phoneDigits = cleanedPhone.replace(/\D/g, '');
    if (phoneDigits.length < 7 || phoneDigits.length > 20) {
      res.status(400).json({
        success: false,
        error: 'Invalid recipient phone number format. Must contain 7 to 20 digits with country code.',
      });
      return;
    }

    // 2. Validate template identifier
    if (!templateId && !templateName) {
      res.status(400).json({
        success: false,
        error: 'Missing template identifier: please provide either "templateName" or "templateId".',
      });
      return;
    }

    // 3. Resolve active WhatsApp Number for the tenant
    let resolvedNumber: any = null;
    if (whatsappNumberId && Types.ObjectId.isValid(whatsappNumberId)) {
      resolvedNumber = await WhatsAppNumber.findOne({
        _id: new Types.ObjectId(whatsappNumberId),
        tenantId,
        status: { $in: ['CONNECTED', 'ACTIVE'] },
      });
      if (!resolvedNumber) {
        res.status(400).json({
          success: false,
          error: `Specified WhatsApp number "${whatsappNumberId}" not found or not connected for this workspace.`,
        });
        return;
      }
    } else {
      resolvedNumber = await WhatsAppNumber.findOne({
        tenantId,
        status: { $in: ['CONNECTED', 'ACTIVE'] },
      }).sort({ isDefault: -1, updatedAt: -1 });

      if (!resolvedNumber) {
        res.status(400).json({
          success: false,
          error: 'No connected WhatsApp phone number found for this workspace. Please connect a WhatsApp business number in Settings / WhatsApp Onboarding.',
        });
        return;
      }
    }

    // 4. Resolve Template and enforce APPROVED status
    const templateQuery: Record<string, any> = { tenantId };
    if (templateId && Types.ObjectId.isValid(templateId)) {
      templateQuery._id = new Types.ObjectId(templateId);
    } else if (templateName) {
      templateQuery.name = templateName.trim();
      if (language) {
        templateQuery.language = language.trim();
      }
    }

    const template = await Template.findOne(templateQuery);
    if (!template) {
      res.status(404).json({
        success: false,
        error: `Template "${templateName || templateId}" not found in this workspace.`,
      });
      return;
    }

    if (template.status !== 'APPROVED') {
      res.status(400).json({
        success: false,
        error: `Template "${template.name}" is currently ${template.status}. Only APPROVED templates can be sent via the Outbound API.`,
      });
      return;
    }

    // 5. Dynamic variable parameter mapping & validation
    // Body variables are expected as a positional array: ["val1", "val2"] -> {{1}}, {{2}}
    const rawVariables = Array.isArray(variables) ? variables : (Array.isArray(parameters) ? parameters : []);
    const normalizedVariables: string[] = rawVariables.map((v: any) => (v != null ? String(v) : ''));

    // Count expected body variables
    const bodyComponent = template.components?.find((c: any) => c.type === 'BODY');
    const bodyText = bodyComponent?.text || '';
    const bodyMatches = bodyText.match(/\{\{\d+\}\}/g) || [];
    const uniquePositions = new Set(bodyMatches);
    const requiredVariableCount = uniquePositions.size;

    if (requiredVariableCount > 0 && normalizedVariables.length < requiredVariableCount) {
      res.status(400).json({
        success: false,
        error: `Missing required template variables. Template "${template.name}" requires ${requiredVariableCount} positional variable(s), but ${normalizedVariables.length} was provided. Pass variables as an array: ["value1", "value2"].`,
        requiredCount: requiredVariableCount,
        providedCount: normalizedVariables.length,
      });
      return;
    }

    // 6. Header media validation (IMAGE, VIDEO, DOCUMENT)
    const headerComponent = template.components?.find((c: any) => c.type === 'HEADER');
    const headerFormat = (headerComponent as any)?.format;
    let resolvedMediaUrl: string | undefined = mediaUrl || headerMedia?.url || headerMedia?.link;
    let resolvedMediaId: string | undefined = mediaId || headerMedia?.id || headerMedia?.mediaId;
    let resolvedFilename: string | undefined = filename || headerMedia?.filename;

    if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerFormat)) {
      if (!resolvedMediaUrl && !resolvedMediaId) {
        res.status(400).json({
          success: false,
          error: `Template "${template.name}" requires a ${headerFormat} header media attachment. Please supply "mediaUrl" (public HTTPS link) or "mediaId".`,
          headerFormat,
        });
        return;
      }

      if (resolvedMediaUrl) {
        const urlValidation = validateMediaUrl(resolvedMediaUrl);
        if (!urlValidation.valid) {
          res.status(400).json({
            success: false,
            error: `Invalid header media URL: ${urlValidation.error}`,
          });
          return;
        }
      }
    }

    // 7. Dispatch through authoritative outbound messaging service
    const sendOptions: SendTemplateMessageOptions = {
      tenantId,
      whatsappNumberId: resolvedNumber._id,
      to: cleanedPhone,
      templateId: template._id,
      templateName: template.name,
      language: template.language,
      parameters: normalizedVariables,
      category: template.category,
      idempotencyKey: idempotencyKey || undefined,
      source: 'PUBLIC_API',
    };

    if (headerFormat === 'IMAGE') {
      sendOptions.headerImage = {
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        link: resolvedMediaUrl,
        id: resolvedMediaId,
      };
    } else if (headerFormat === 'VIDEO') {
      sendOptions.headerVideo = {
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        link: resolvedMediaUrl,
        id: resolvedMediaId,
      };
    } else if (headerFormat === 'DOCUMENT') {
      sendOptions.headerDocument = {
        mediaUrl: resolvedMediaUrl,
        mediaId: resolvedMediaId,
        link: resolvedMediaUrl,
        id: resolvedMediaId,
        filename: resolvedFilename || 'document.pdf',
      };
    }

    logger.info('[PublicApi] Dispatching outbound template message', {
      tenantId: tenantId.toString(),
      templateName: template.name,
      recipient: maskPhoneNumber(cleanedPhone),
    });

    const result = await whatsappOutboundService.sendTemplateMessage(sendOptions);

    res.status(200).json({
      success: true,
      messageId: result.messageId,
      status: result.status || 'ACCEPTED',
      recipient: maskPhoneNumber(cleanedPhone),
      template: {
        id: template._id,
        name: template.name,
        language: template.language,
        category: template.category,
      },
    });
  } catch (error: any) {
    if (error instanceof OutboundEligibilityError) {
      res.status(403).json({
        success: false,
        error: error.message || 'Recipient not eligible for template dispatch (opted out or policy violation)',
      });
      return;
    }

    if (error instanceof WhatsAppCloudApiError) {
      logger.error('[PublicApi] Meta Cloud API error dispatching template:', error.message);
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        code: error.providerCode,
      });
      return;
    }

    logger.error('[PublicApi] Unexpected error dispatching template message:', error);
    res.status(500).json({
      success: false,
      error: error?.message || 'Failed to dispatch WhatsApp message',
    });
  }
}
