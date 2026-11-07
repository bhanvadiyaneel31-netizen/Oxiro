import { Types } from 'mongoose';
import { Template, ITemplate, TemplateStatus, canonicalizeTemplateComponents } from '../../models/Template';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../whatsapp/whatsappCloudApi.service';
import { templateValidationService } from './templateValidation.service';
import { templateMediaStorageService } from './templateMediaStorage.service';
import { whatsappAccountHealthService } from '../security/whatsappAccountHealth.service';
import { getRedisClient, isRedisConnected } from '../../config/redis';
import { logger } from '../../utils/logger';

export class TemplateSubmissionError extends Error {
  public statusCode: number;
  public code: string;
  public details?: unknown;

  constructor(
    message: string,
    statusCode: number = 400,
    code: string = 'TEMPLATE_SUBMISSION_ERROR',
    details?: unknown
  ) {
    super(message);
    this.name = 'TemplateSubmissionError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface SubmitTemplateOptions {
  tenantId: string | Types.ObjectId;
  templateId: string | Types.ObjectId;
  wabaId?: string;
}

export interface TemplateSubmissionResult {
  success: boolean;
  templateId: string;
  providerTemplateId: string;
  status: TemplateStatus;
  name: string;
  language: string;
  wabaId: string;
  message?: string;
}

/**
 * ============================================================================
 * WHATSAPP TEMPLATE SUBMISSION PIPELINE SERVICE
 * ============================================================================
 * Orchestrates the submission of local template drafts to Meta WhatsApp
 * Business Platform.
 * 
 * Invariants:
 * 1. Strictly tenant-scoped: verified tenantId is required on all queries.
 * 2. Cross-tenant isolation: rejects cross-tenant WABA or template access.
 * 3. Enforces pre-submission component syntax, length, and variable validation.
 * 4. Account health guard: blocks submission if WhatsApp account is disconnected
 *    or requires reconnection.
 * 5. Duplicate protection: prevents re-submitting already approved, pending, or
 *    in-flight templates.
 * 6. Timeout safety: uncertain timeout responses are retained as SUBMISSION_PENDING
 *    and directed to template synchronization reconciliation, NEVER resubmitted blind.
 * 7. Zero secret exposure: access tokens and authorization headers are never logged.
 * ============================================================================
 */
/**
 * Sanitizes template components into Meta Graph API strict payload structure.
 * Strips internal database fields (_id, mediaAssetId, mediaUrl, etc.) from top-level
 * and carousel card components, ensuring only Meta-recognized schema fields are transmitted.
 */
export function sanitizeComponentsForMeta(components: any[]): any[] {
  if (!Array.isArray(components)) return [];

  return components.map((comp) => {
    const c: any = { type: comp.type };
    if (comp.format) c.format = String(comp.format).toUpperCase();
    if (comp.text) c.text = comp.text;

    if (comp.example && typeof comp.example === 'object') {
      const ex: any = {};
      if (Array.isArray(comp.example.header_handle)) {
        ex.header_handle = comp.example.header_handle.filter(
          (h: any) => typeof h === 'string' && !h.startsWith('http') && !h.startsWith('blob:') && !h.startsWith('data:')
        );
      }
      if (Array.isArray(comp.example.header_text)) {
        ex.header_text = comp.example.header_text;
      }
      if (Array.isArray(comp.example.body_text)) {
        ex.body_text = comp.example.body_text;
      }
      if (Object.keys(ex).length > 0) {
        c.example = ex;
      }
    }

    if (comp.type === 'BUTTONS' && Array.isArray(comp.buttons)) {
      c.buttons = comp.buttons.map((btn: any) => {
        const bType = String(btn.type || '').toUpperCase();
        const b: any = { type: bType, text: btn.text };
        if (bType === 'URL') {
          b.url = btn.url;
          if (Array.isArray(btn.example) && btn.example.length > 0) {
            b.example = btn.example;
          }
        } else if (bType === 'PHONE_NUMBER') {
          b.phone_number = btn.phone_number || btn.phoneNumber;
        } else if (bType === 'COPY_CODE') {
          b.example = btn.example || btn.coupon_code || 'PROMO20';
        }
        return b;
      });
    }

    if (comp.type === 'CAROUSEL' && Array.isArray(comp.cards)) {
      c.cards = comp.cards.map((card: any) => {
        const cardComps = Array.isArray(card.components)
          ? card.components.map((cardComp: any) => {
              const cc: any = { type: cardComp.type };
              if (cardComp.format) cc.format = String(cardComp.format).toUpperCase();
              if (cardComp.text) cc.text = cardComp.text;

              if (cardComp.example && typeof cardComp.example === 'object') {
                const ex: any = {};
                if (Array.isArray(cardComp.example.header_handle)) {
                  ex.header_handle = cardComp.example.header_handle.filter(
                    (h: any) =>
                      typeof h === 'string' &&
                      !h.startsWith('http') &&
                      !h.startsWith('blob:') &&
                      !h.startsWith('data:') &&
                      !h.startsWith('/api/')
                  );
                }
                if (Array.isArray(cardComp.example.body_text)) {
                  ex.body_text = cardComp.example.body_text;
                }
                if (Object.keys(ex).length > 0) {
                  cc.example = ex;
                }
              }

              if (cardComp.type === 'BUTTONS' && Array.isArray(cardComp.buttons)) {
                cc.buttons = cardComp.buttons.map((btn: any) => {
                  const bType = String(btn.type || '').toUpperCase();
                  const b: any = { type: bType, text: btn.text };
                  if (bType === 'URL') {
                    b.url = btn.url;
                    if (Array.isArray(btn.example) && btn.example.length > 0) {
                      b.example = btn.example;
                    }
                  }
                  return b;
                });
              }

              return cc;
            })
          : [];

        // STRICT Meta schema: card ONLY contains components!
        return { components: cardComps };
      });
    }

    return c;
  });
}

export class TemplateSubmissionService {
  private activeLocks = new Set<string>();

  /**
   * Submits a tenant-owned template draft to Meta for review.
   */
  public async submitTemplate(options: SubmitTemplateOptions): Promise<TemplateSubmissionResult> {
    const { tenantId, templateId, wabaId: requestedWabaId } = options;

    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new TemplateSubmissionError('Valid tenantId is required for template submission', 400, 'INVALID_TENANT_ID');
    }

    if (!templateId || !Types.ObjectId.isValid(String(templateId))) {
      throw new TemplateSubmissionError('Valid templateId is required for template submission', 400, 'INVALID_TEMPLATE_ID');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const templateObjectId = new Types.ObjectId(String(templateId));

    // 1. Locate template strictly under authenticated tenant
    const template = await Template.findOne({
      _id: templateObjectId,
      tenantId: tenantObjectId,
    });

    if (!template) {
      // Check if template exists under another tenant for audit logging
      const otherTenantDoc = await Template.findOne({ _id: templateObjectId });
      if (otherTenantDoc) {
        logger.warn(
          `[TemplateSubmission] Cross-tenant access attempt! Tenant ${tenantId} tried to submit template ${templateId} belonging to tenant ${otherTenantDoc.tenantId}`
        );
        throw new TemplateSubmissionError(
          'Template not found or does not belong to the authenticated tenant',
          404,
          'TEMPLATE_NOT_FOUND'
        );
      }
      throw new TemplateSubmissionError('Template not found for this tenant', 404, 'TEMPLATE_NOT_FOUND');
    }

    // 2. Duplicate Submission & Lifecycle Guard
    if (template.status === 'APPROVED') {
      throw new TemplateSubmissionError(
        `Template "${template.name}" is already APPROVED by Meta. Duplicate submission rejected.`,
        409,
        'TEMPLATE_ALREADY_APPROVED'
      );
    }

    if (template.status === 'PENDING' || template.status === 'SUBMITTED') {
      throw new TemplateSubmissionError(
        `Template "${template.name}" is already submitted to Meta and awaiting review (Provider ID: ${template.providerTemplateId || 'pending'}). Duplicate submission rejected.`,
        409,
        'TEMPLATE_ALREADY_SUBMITTED'
      );
    }

    if (template.status === 'SUBMISSION_PENDING') {
      throw new TemplateSubmissionError(
        `Template "${template.name}" has an in-flight submission or uncertain remote status. Please synchronize templates to reconcile remote state before retrying.`,
        409,
        'SUBMISSION_IN_PROGRESS'
      );
    }

    if (template.providerTemplateId) {
      throw new TemplateSubmissionError(
        `Template "${template.name}" already has an associated Meta provider template ID (${template.providerTemplateId}). Re-submission rejected.`,
        409,
        'PROVIDER_ID_ALREADY_EXISTS'
      );
    }

    // 3. Pre-submission Content & Component Validation
    template.components = canonicalizeTemplateComponents(template.components);
    if (typeof template.markModified === 'function') {
      template.markModified('components');
    }

    const validation = templateValidationService.validateTemplatePayload({
      name: template.name,
      category: template.category,
      language: template.language,
      components: template.components,
    });

    if (!validation.valid) {
      throw new TemplateSubmissionError(
        `Template validation failed: ${validation.errors.join('; ')}`,
        400,
        'VALIDATION_FAILED'
      );
    }

    // 4. Resolve Target WABA and Verify Ownership
    let targetWabaId = requestedWabaId ? String(requestedWabaId).trim() : template.wabaId;

    if (!targetWabaId) {
      // Find tenant's active WhatsAppAccount or any existing account
      let accountCandidate = await WhatsAppAccount.findOne({
        tenantId: tenantObjectId,
        status: { $in: ['CONNECTED', 'ACTIVE'] },
      }).sort({ updatedAt: -1 });

      if (!accountCandidate) {
        accountCandidate = await WhatsAppAccount.findOne({
          tenantId: tenantObjectId,
        }).sort({ updatedAt: -1 });
      }

      if (accountCandidate && accountCandidate.wabaId) {
        targetWabaId = accountCandidate.wabaId;
      }
    }

    if (!targetWabaId) {
      throw new TemplateSubmissionError(
        'WABA ID (wabaId) could not be resolved. Please connect a WhatsApp Business Account or specify wabaId.',
        400,
        'MISSING_WABA_ID'
      );
    }

    // Cross-tenant WABA ownership verification
    const otherTenantAccount = await WhatsAppAccount.findOne({
      wabaId: targetWabaId,
      tenantId: { $ne: tenantObjectId },
    });

    if (otherTenantAccount) {
      logger.warn(
        `[TemplateSubmission] Cross-tenant WABA conflict! Tenant ${tenantId} requested submission for WABA ${targetWabaId} owned by tenant ${otherTenantAccount.tenantId}`
      );
      throw new TemplateSubmissionError(
        `WhatsApp Business Account ${targetWabaId} does not belong to the authenticated tenant.`,
        403,
        'CROSS_TENANT_WABA_FORBIDDEN'
      );
    }

    const account = await WhatsAppAccount.findOne({
      tenantId: tenantObjectId,
      wabaId: targetWabaId,
    }).select('+accessToken');

    if (!account) {
      throw new TemplateSubmissionError(
        `Connected WhatsApp Business Account not found for WABA: ${targetWabaId}`,
        404,
        'ACCOUNT_NOT_FOUND'
      );
    }

    // 5. Account Health & Reconnection Safeguard
    if (account.status === 'DISCONNECTED' || account.health?.reconnectionRequired) {
      const reason =
        account.health?.reconnectionReason ||
        'WhatsApp account is disconnected or requires reconnection. Template submission suspended.';
      throw new TemplateSubmissionError(
        `WhatsApp account is disconnected or requires reconnection: ${reason}`,
        400,
        'ACCOUNT_NOT_CONNECTED'
      );
    }

    // 6. Decrypt Access Token Server-Side (bound to tenant AAD)
    let accessToken: string;
    try {
      accessToken = account.getDecryptedAccessToken();
    } catch (decryptErr: any) {
      logger.error(`[TemplateSubmission] Failed to decrypt accessToken for tenant: ${tenantId}, account: ${account._id}`);
      throw new TemplateSubmissionError(
        'WhatsApp access token could not be decrypted for this account. Please reconnect via Embedded Signup.',
        400,
        'MISSING_ACCESS_TOKEN'
      );
    }

    if (!accessToken || accessToken.trim() === '') {
      throw new TemplateSubmissionError(
        'WhatsApp access token could not be decrypted or is not configured for this account.',
        400,
        'MISSING_ACCESS_TOKEN'
      );
    }

    // 7. Atomic Lock: Prevent concurrent duplicate submission for this template
    const lockKey = `lock:tpl_submit:${template._id}`;
    let lockAcquired = false;

    if (this.activeLocks.has(lockKey)) {
      throw new TemplateSubmissionError(
        `Template submission is already in progress for "${template.name}". Please wait.`,
        409,
        'SUBMISSION_IN_PROGRESS'
      );
    }

    if (isRedisConnected()) {
      try {
        const redis = getRedisClient();
        const res = await redis.set(lockKey, 'locked', 'EX', 60, 'NX');
        if (res !== 'OK') {
          throw new TemplateSubmissionError(
            `Template submission is already in progress for "${template.name}". Please wait.`,
            409,
            'SUBMISSION_IN_PROGRESS'
          );
        }
        lockAcquired = true;
      } catch (err: any) {
        if (err instanceof TemplateSubmissionError) throw err;
        logger.warn(`[TemplateSubmission] Redis lock warning: ${err.message}`);
      }
    }

    this.activeLocks.add(lockKey);

    const now = new Date();

    try {
      // 8. Transition status to SUBMISSION_PENDING before provider dispatch
      template.status = 'SUBMISSION_PENDING';
      template.wabaId = targetWabaId;
      template.submittedAt = now;
      template.submissionError = undefined;
      await template.save();

      logger.info(
        `[TemplateSubmission] Submitting template "${template.name}" (${template.language}, category: ${template.category}) to Meta for WABA: ${targetWabaId}`
      );

      // 8b. If template includes a media HEADER (IMAGE, VIDEO, DOCUMENT), upload sample to Meta first
      const headerCompIndex = (template.components || []).findIndex(
        (c: any) => c.type === 'HEADER' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(c.format || '').toUpperCase())
      );

      if (headerCompIndex !== -1) {
        const headerComp = template.components[headerCompIndex];
        const format = String(headerComp.format || '').toUpperCase();

        let headerHandle: string | undefined;

        if (template.mediaAssetId) {
          logger.info(
            `[TemplateSubmission] Preparing media sample upload for ${format} header (assetId: ${template.mediaAssetId})`
          );
          const { buffer, asset } = await templateMediaStorageService.getMediaBuffer(
            template.mediaAssetId,
            tenantObjectId
          );

          if (asset.headerFormat !== format) {
            throw new TemplateSubmissionError(
              `Stored media attachment format (${asset.headerFormat}) does not match template header format (${format})`,
              400,
              'MEDIA_HEADER_MISMATCH'
            );
          }

          const uploadResult = await whatsappCloudApiService.uploadTemplateSampleMedia({
            wabaId: targetWabaId,
            appId: account.businessId,
            accessToken,
            filename: asset.originalFilename,
            mimeType: asset.detectedMimeType,
            fileBuffer: buffer,
          });

          headerHandle = uploadResult.headerHandle;
          asset.metaHandle = headerHandle;
          asset.metaHandleExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
          await asset.save();
        } else {
          const ex = headerComp.example as any;
          if (
            ex &&
            Array.isArray(ex.header_handle) &&
            ex.header_handle.length > 0 &&
            typeof ex.header_handle[0] === 'string'
          ) {
            headerHandle = ex.header_handle[0];
          } else {
            throw new TemplateSubmissionError(
              `Template with ${format} header requires an uploaded media attachment before submission to Meta.`,
              400,
              'MISSING_MEDIA_ATTACHMENT'
            );
          }
        }

        if (headerHandle) {
          template.components[headerCompIndex].example = {
            header_handle: [headerHandle],
          };
          template.markModified('components');
          await template.save();
        }
      }

      // 8c. If template includes a CAROUSEL component, ensure every card header has a valid sample handle
      const carouselCompIndex = (template.components || []).findIndex((c: any) => c.type === 'CAROUSEL');
      if (carouselCompIndex !== -1) {
        const carouselComp = template.components[carouselCompIndex];
        const cards = (carouselComp as any).cards;
        if (Array.isArray(cards)) {
          let carouselModified = false;
          const cardErrors: { cardIndex: number; message: string; code: string; statusCode?: number }[] = [];

          for (let c = 0; c < cards.length; c++) {
            const card = cards[c];
            if (!card || !Array.isArray(card.components)) {
              cardErrors.push({
                cardIndex: c + 1,
                message: `Carousel card ${c + 1} has an invalid component structure.`,
                code: 'INVALID_CARD_STRUCTURE',
                statusCode: 400,
              });
              continue;
            }

            const cardHeaderIdx = card.components.findIndex((cp: any) => cp.type === 'HEADER');
            if (cardHeaderIdx === -1) {
              cardErrors.push({
                cardIndex: c + 1,
                message: `Carousel card ${c + 1} is missing a HEADER component.`,
                code: 'MISSING_CARD_HEADER',
                statusCode: 400,
              });
              continue;
            }

            const cardHeader = card.components[cardHeaderIdx];
            const format = String(cardHeader.format || 'IMAGE').toUpperCase();
            if (format !== 'IMAGE' && format !== 'VIDEO') {
              cardErrors.push({
                cardIndex: c + 1,
                message: `Carousel card ${c + 1} header format must be IMAGE or VIDEO (found: "${format}").`,
                code: 'INVALID_MEDIA_FORMAT',
                statusCode: 400,
              });
              continue;
            }

            let cardHandle: string | undefined;

            // Check if card specifies a mediaAssetId
            let cardAssetId = card.mediaAssetId || (cardHeader as any).mediaAssetId;

            // Extract asset ID from mediaUrl if formatted as /api/templates/media/:assetId
            const candidateUrl =
              card.mediaUrl || (cardHeader as any).mediaUrl || (card as any).mediaPreviewUrl;
            if (!cardAssetId && typeof candidateUrl === 'string') {
              const match = candidateUrl.match(/\/api\/templates\/media\/([a-f0-9]{24})/i);
              if (match) {
                cardAssetId = match[1];
              }
            }

            // If an external web URL is provided instead of an uploaded asset, fetch and persist to storage
            if (
              !cardAssetId &&
              typeof candidateUrl === 'string' &&
              (candidateUrl.startsWith('http://') || candidateUrl.startsWith('https://'))
            ) {
              try {
                logger.info(
                  `[TemplateSubmission] Fetching external media from ${candidateUrl} for carousel card ${c + 1}`
                );
                const fetched = await fetch(candidateUrl);
                if (!fetched.ok) {
                  throw new Error(`External media fetch failed with status ${fetched.status}`);
                }
                const arrayBuf = await fetched.arrayBuffer();
                const buf = Buffer.from(arrayBuf);
                const ext = format === 'VIDEO' ? 'mp4' : 'jpg';
                const storedAsset = await templateMediaStorageService.storeMedia({
                  tenantId: tenantObjectId,
                  templateId: template._id,
                  headerFormat: format as any,
                  originalFilename: `carousel_card_${c + 1}.${ext}`,
                  buffer: buf,
                  category: template.category,
                });
                cardAssetId = storedAsset._id.toString();
                card.mediaAssetId = cardAssetId;
                (cardHeader as any).mediaAssetId = cardAssetId;
              } catch (fetchErr: any) {
                logger.warn(
                  `[TemplateSubmission] Failed to auto-download external media URL for card ${c + 1}: ${fetchErr.message}`
                );
              }
            }

            if (cardAssetId && Types.ObjectId.isValid(cardAssetId)) {
              logger.info(
                `[TemplateSubmission] Preparing media sample upload for carousel card ${c + 1} ${format} header (assetId: ${cardAssetId})`
              );
              let mediaData: { buffer: Buffer; asset: any };
              try {
                mediaData = await templateMediaStorageService.getMediaBuffer(
                  new Types.ObjectId(cardAssetId),
                  tenantObjectId
                );
              } catch (err: any) {
                cardErrors.push({
                  cardIndex: c + 1,
                  message: `Carousel card ${c + 1} media asset could not be retrieved from storage: ${err.message || err}`,
                  code: 'MEDIA_RETRIEVAL_FAILED',
                  statusCode: 400,
                });
                continue;
              }

              const { buffer, asset } = mediaData;

              if (asset.headerFormat !== format) {
                cardErrors.push({
                  cardIndex: c + 1,
                  message: `Carousel card ${c + 1} media attachment format (${asset.headerFormat}) does not match card header format (${format})`,
                  code: 'MEDIA_HEADER_MISMATCH',
                  statusCode: 400,
                });
                continue;
              }

              // Check if asset already has a valid, unexpired Meta handle matching target WABA
              const now = Date.now();
              if (
                asset.metaHandle &&
                asset.metaHandleExpiresAt &&
                new Date(asset.metaHandleExpiresAt).getTime() > now &&
                (!asset.metaHandleWabaId || asset.metaHandleWabaId === targetWabaId)
              ) {
                logger.info(
                  `[TemplateSubmission] Reusing existing valid Meta media handle for carousel card ${c + 1} (assetId: ${cardAssetId})`
                );
                cardHandle = asset.metaHandle;
              } else {
                try {
                  const uploadResult = await whatsappCloudApiService.uploadTemplateSampleMedia({
                    wabaId: targetWabaId,
                    appId: account.businessId,
                    accessToken,
                    filename: asset.originalFilename,
                    mimeType: asset.detectedMimeType,
                    fileBuffer: buffer,
                  });

                  if (!uploadResult || !uploadResult.headerHandle) {
                    throw new Error('Meta resumable upload returned an empty media handle');
                  }

                  cardHandle = uploadResult.headerHandle;
                  asset.metaHandle = cardHandle;
                  asset.metaHandleExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
                  asset.metaHandleWabaId = targetWabaId;
                  await asset.save();
                } catch (upErr: any) {
                  cardErrors.push({
                    cardIndex: c + 1,
                    message: `Failed to upload media sample for carousel card ${c + 1} to Meta: ${upErr.message}`,
                    code: 'META_MEDIA_UPLOAD_FAILED',
                    statusCode: 502,
                  });
                  continue;
                }
              }
            } else {
              const ex = cardHeader.example as any;
              if (
                ex &&
                Array.isArray(ex.header_handle) &&
                ex.header_handle.length > 0 &&
                typeof ex.header_handle[0] === 'string' &&
                ex.header_handle[0].trim() !== ''
              ) {
                const handleVal = ex.header_handle[0].trim();
                // Reject web URLs, blob URLs, data URLs, and API paths
                if (
                  handleVal.startsWith('http://') ||
                  handleVal.startsWith('https://') ||
                  handleVal.startsWith('blob:') ||
                  handleVal.startsWith('data:') ||
                  handleVal.startsWith('/api/')
                ) {
                  cardErrors.push({
                    cardIndex: c + 1,
                    message: `Carousel card ${c + 1} header handle cannot be a raw URL. Sample media must be uploaded via Meta Resumable Upload API.`,
                    code: 'INVALID_MEDIA_HANDLE',
                    statusCode: 400,
                  });
                  continue;
                }
                cardHandle = handleVal;
              } else {
                cardErrors.push({
                  cardIndex: c + 1,
                  message: `Carousel card ${c + 1} with ${format} header requires an uploaded media attachment sample handle before submission to Meta.`,
                  code: 'MISSING_MEDIA_ATTACHMENT',
                  statusCode: 400,
                });
                continue;
              }
            }

            if (cardHandle) {
              card.components[cardHeaderIdx].example = {
                header_handle: [cardHandle],
              };
              carouselModified = true;
            }
          }

          if (cardErrors.length > 0) {
            const firstErr = cardErrors[0];
            const consolidatedMsg = cardErrors.map((e) => e.message).join('\n');
            const primaryCode = cardErrors.length === 1 ? firstErr.code : (cardErrors.find(e => e.code === 'MISSING_MEDIA_ATTACHMENT')?.code || firstErr.code);
            const primaryStatusCode = cardErrors.length === 1 ? (firstErr.statusCode || 400) : (cardErrors.find(e => e.statusCode === 502)?.statusCode || 400);
            throw new TemplateSubmissionError(consolidatedMsg, primaryStatusCode, primaryCode);
          }

          if (carouselModified) {
            template.markModified('components');
            await template.save();
          }
        }
      }

      // 9. Dispatch to Meta Graph API via WhatsAppCloudApiService (sanitizing component structures)
      const sanitizedComponents = sanitizeComponentsForMeta(template.components);
      const metaResponse = await whatsappCloudApiService.createMessageTemplate({
        wabaId: targetWabaId,
        accessToken,
        name: template.name,
        category: template.category,
        language: template.language,
        components: sanitizedComponents,
      });

      const confirmedId = metaResponse.id;
      const providerStatus = (metaResponse.status || 'PENDING').toUpperCase() as TemplateStatus;
      const finalStatus: TemplateStatus = providerStatus === 'APPROVED' ? 'APPROVED' : 'PENDING';

      template.status = finalStatus;
      template.providerTemplateId = confirmedId;
      template.wabaId = targetWabaId;
      template.providerResponse = metaResponse as any;
      template.submissionError = undefined;

      if (finalStatus === 'APPROVED') {
        template.approvedAt = now;
      }

      await template.save();

      logger.info(
        `[TemplateSubmission] Successfully submitted template "${template.name}" to Meta (Provider ID: ${confirmedId}, Status: ${finalStatus})`
      );

      return {
        success: true,
        templateId: template._id.toString(),
        providerTemplateId: confirmedId,
        status: finalStatus,
        name: template.name,
        language: template.language,
        wabaId: targetWabaId,
        message:
          finalStatus === 'APPROVED'
            ? 'Template submitted and automatically approved by Meta'
            : 'Template successfully submitted to Meta and is currently under review',
      };
    } catch (error: any) {
      // 10. Fault Handling & Uncertain Outcome Recovery
      const errMsg = error.message || String(error);
      const isTimeout =
        error.statusCode === 504 ||
        errMsg.toLowerCase().includes('timeout') ||
        errMsg.toLowerCase().includes('abort');

      if (isTimeout) {
        // UNCERTAIN OUTCOME: Meta may have received and processed the template request!
        // INVARIANT: DO NOT reset to DRAFT or blindly retry! Retain SUBMISSION_PENDING and require sync reconciliation.
        logger.error(
          `[TemplateSubmission] Submission timed out for template "${template.name}". Outcome uncertain. Retaining SUBMISSION_PENDING for reconciliation.`
        );
        template.status = 'SUBMISSION_PENDING';
        template.submissionError = `Remote submission timed out with uncertain outcome. Reconcile via template synchronization before resubmitting. (${errMsg})`;
        await template.save();

        throw new TemplateSubmissionError(
          'Meta Graph API request timed out. The remote submission outcome is uncertain. Do not resubmit; use template synchronization to reconcile remote status.',
          504,
          'SUBMISSION_TIMEOUT_UNCERTAIN'
        );
      }

      if (error instanceof WhatsAppCloudApiError) {
        // Authentication error: token invalid / expired
        if (error.statusCode === 401 || error.providerCode === 190) {
          await whatsappAccountHealthService.handleProviderAuthFailure(tenantObjectId, account._id, error);
          template.status = 'DRAFT';
          template.submissionError = `Authentication failure: ${errMsg}`;
          await template.save();

          throw new TemplateSubmissionError(
            `WhatsApp Cloud API authentication failed: ${errMsg}. Account has been flagged for reconnection.`,
            401,
            'AUTHENTICATION_FAILED'
          );
        }

        // Rate limit error
        if (error.statusCode === 429 || error.providerCode === 80007 || error.providerCode === 131056) {
          template.status = 'DRAFT';
          template.submissionError = `Rate limit exceeded: ${errMsg}`;
          await template.save();

          throw new TemplateSubmissionError(
            `Meta WhatsApp Cloud API rate limit exceeded: ${errMsg}. Please wait before retrying.`,
            429,
            'META_RATE_LIMIT_EXCEEDED'
          );
        }

        // Permission denied
        if (error.statusCode === 403 || error.providerCode === 10 || error.providerCode === 200) {
          template.status = 'DRAFT';
          template.submissionError = `Permission denied: ${errMsg}`;
          await template.save();

          throw new TemplateSubmissionError(
            `Meta WhatsApp Cloud API permission denied: ${errMsg}. Ensure WABA permissions are granted to the app.`,
            403,
            'META_PERMISSION_DENIED'
          );
        }

        // Client-side / parameter submission error from Meta Graph API (HTTP 400 - 499)
        if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
          template.status = 'SUBMISSION_FAILED';
          template.submissionError = errMsg;
          await template.save();

          throw new TemplateSubmissionError(
            `Meta WhatsApp Cloud API error: ${errMsg}`,
            error.statusCode || 400,
            'SUBMISSION_FAILED'
          );
        }

        // Transient 5xx error from Meta
        template.status = 'DRAFT';
        template.submissionError = `Meta service error (HTTP ${error.statusCode}): ${errMsg}`;
        await template.save();

        const errCode = error.statusCode === 502 ? 'META_GATEWAY_ERROR' : 'META_SERVICE_ERROR';

        throw new TemplateSubmissionError(
          `Meta Graph API returned temporary error (${error.statusCode}): ${errMsg}`,
          error.statusCode || 502,
          errCode
        );
      }

      // Default error handling
      template.status = 'SUBMISSION_FAILED';
      template.submissionError = errMsg;
      await template.save();
      if (error instanceof TemplateSubmissionError) {
        throw error;
      }
      throw new TemplateSubmissionError(
        errMsg,
        error.statusCode || 400,
        error.code || 'SUBMISSION_FAILED'
      );
    } finally {
      this.activeLocks.delete(lockKey);
      if (lockAcquired && isRedisConnected()) {
        try {
          const redis = getRedisClient();
          await redis.del(lockKey);
        } catch (err: any) {
          logger.warn(`[TemplateSubmission] Error releasing Redis lock: ${err.message}`);
        }
      }
    }
  }
}

export const templateSubmissionService = new TemplateSubmissionService();
export default templateSubmissionService;
