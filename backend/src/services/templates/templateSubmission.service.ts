import { Types } from 'mongoose';
import { Template, ITemplate, TemplateStatus } from '../../models/Template';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
} from '../whatsapp/whatsappCloudApi.service';
import { templateValidationService } from './templateValidation.service';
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

      // 9. Dispatch to Meta Graph API via WhatsAppCloudApiService
      const metaResponse = await whatsappCloudApiService.createMessageTemplate({
        wabaId: targetWabaId,
        accessToken,
        name: template.name,
        category: template.category,
        language: template.language,
        components: template.components,
      });

      const confirmedId = metaResponse.id;
      const providerStatus = (metaResponse.status || 'PENDING').toUpperCase() as TemplateStatus;
      const finalStatus: TemplateStatus = providerStatus === 'APPROVED' ? 'APPROVED' : 'PENDING';

      template.status = finalStatus;
      template.providerTemplateId = confirmedId;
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

        // Permanent content / policy rejection (HTTP 400)
        if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
          template.status = 'REJECTED';
          template.rejectionReason = errMsg;
          template.rejectedAt = new Date();
          template.submissionError = errMsg;
          await template.save();

          throw new TemplateSubmissionError(
            `Meta rejected template: ${errMsg}`,
            400,
            'META_REJECTED'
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
      template.status = 'DRAFT';
      template.submissionError = errMsg;
      await template.save();
      throw error;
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
