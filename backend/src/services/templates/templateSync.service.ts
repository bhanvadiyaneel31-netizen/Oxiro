import { Types } from 'mongoose';
import {
  Template,
  ITemplate,
  TemplateStatus,
  TemplateCategory,
  computeTemplateVariableCount,
  canonicalizeTemplateComponents,
  deriveTemplateDefaults,
} from '../../models/Template';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import {
  whatsappCloudApiService,
  MetaTemplateData,
  WhatsAppCloudApiError,
} from '../whatsapp/whatsappCloudApi.service';
import { whatsappAccountHealthService } from '../security/whatsappAccountHealth.service';
import { logger } from '../../utils/logger';

export class TemplateSyncError extends Error {
  public statusCode: number;
  public code: string;

  constructor(message: string, statusCode: number = 400, code: string = 'TEMPLATE_SYNC_ERROR') {
    super(message);
    this.name = 'TemplateSyncError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface SyncTemplatesOptions {
  tenantId: string | Types.ObjectId;
  wabaId?: string;
}

export interface SyncTemplatesResult {
  success: boolean;
  tenantId: string;
  wabaId: string;
  syncedCount: number;
  synced: number;
  templates: Array<{
    id: string;
    providerTemplateId?: string;
    name: string;
    language: string;
    category: string;
    status: string;
    variableCount: number;
    lastSyncedAt?: Date;
  }>;
}

/**
 * ============================================================================
 * TEMPLATE SYNCHRONIZATION SERVICE
 * ============================================================================
 * Synchronizes WhatsApp Message Templates from Meta Graph API into Oxiro.
 * 
 * Invariants:
 * 1. Strictly tenant-scoped: requires tenantId and validates WhatsAppAccount ownership.
 * 2. Multi-WABA aware: distinguishes templates by { tenantId, wabaId, name, language }
 *    and Meta providerTemplateId so multiple WABAs owned by the same tenant never collide.
 * 3. Never trusts client-supplied tenantId.
 * 4. Idempotent: repeated synchronizations update existing records without creating duplicates.
 * 5. Clears stale rejectionReason and pausedAt metadata upon transition to APPROVED/RESTORED.
 * 6. Handles full pagination across all Meta template pages without partial corruption.
 * 7. Soft-deletes missing templates (marks DELETED) only after a complete, successful sync
 *    for the specific WABA, never physically deleting records.
 * 8. Applies template status webhooks strictly scoped to the verified WABA and template ID.
 * ============================================================================
 */
export class TemplateSyncService {
  /**
   * Maps Meta template status to internal TemplateStatus enum
   */
  public normalizeStatus(providerStatus?: string): TemplateStatus {
    const s = (providerStatus || '').toUpperCase();
    if (s === 'APPROVED') return 'APPROVED';
    if (s === 'REJECTED') return 'REJECTED';
    if (s === 'PENDING') return 'PENDING';
    if (s === 'PAUSED') return 'PAUSED';
    if (s === 'DISABLED') return 'DISABLED';
    if (s === 'ARCHIVED') return 'ARCHIVED';
    if (s === 'DELETED') return 'DELETED';
    return 'SUBMITTED';
  }

  /**
   * Maps Meta template category to internal TemplateCategory enum
   */
  public normalizeCategory(providerCategory?: string): TemplateCategory {
    const c = (providerCategory || '').toUpperCase();
    if (c === 'MARKETING') return 'MARKETING';
    if (c === 'AUTHENTICATION') return 'AUTHENTICATION';
    return 'UTILITY';
  }

  /**
   * Synchronizes templates from Meta for a given tenant and WABA.
   */
  public async syncTemplates(options: SyncTemplatesOptions): Promise<SyncTemplatesResult> {
    const { tenantId, wabaId: requestedWabaId } = options;

    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new TemplateSyncError('Valid tenantId is required for template synchronization', 400, 'INVALID_TENANT_ID');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));

    // 1. Resolve tenant's WhatsAppAccount (strictly tenant-scoped)
    // If a specific wabaId was requested, verify ownership first
    if (requestedWabaId) {
      const anyAccountWithWaba = await WhatsAppAccount.findOne({ wabaId: requestedWabaId });
      if (anyAccountWithWaba && !anyAccountWithWaba.tenantId.equals(tenantObjectId)) {
        throw new TemplateSyncError(
          'Requested WABA does not belong to the authenticated tenant',
          403,
          'CROSS_TENANT_WABA_FORBIDDEN'
        );
      }
      if (!anyAccountWithWaba) {
        throw new TemplateSyncError(
          `Connected WhatsAppAccount not found for WABA: ${requestedWabaId}`,
          404,
          'ACCOUNT_NOT_FOUND'
        );
      }
      if (anyAccountWithWaba.status === 'DISCONNECTED' || anyAccountWithWaba.health?.reconnectionRequired) {
        throw new TemplateSyncError(
          'WhatsApp account is disconnected or requires reconnection. Please reconnect before syncing templates.',
          400,
          'ACCOUNT_NOT_CONNECTED'
        );
      }
    }

    // Resolve tenant's active/connected WhatsAppAccount
    const accountQuery: Record<string, unknown> = {
      tenantId: tenantObjectId,
      status: { $in: ['CONNECTED', 'ACTIVE'] },
      $or: [
        { 'health.reconnectionRequired': { $ne: true } },
        { health: { $exists: false } },
      ],
    };
    if (requestedWabaId) {
      accountQuery.wabaId = requestedWabaId;
    }

    const account = await WhatsAppAccount.findOne(accountQuery).select('+accessToken');
    if (!account) {
      const disconnectedAccount = await WhatsAppAccount.findOne({
        tenantId: tenantObjectId,
        ...(requestedWabaId ? { wabaId: requestedWabaId } : {}),
      });
      if (
        disconnectedAccount &&
        (disconnectedAccount.status === 'DISCONNECTED' || disconnectedAccount.health?.reconnectionRequired)
      ) {
        throw new TemplateSyncError(
          'WhatsApp account is disconnected or requires reconnection. Please reconnect before syncing templates.',
          400,
          'ACCOUNT_NOT_CONNECTED'
        );
      }
      throw new TemplateSyncError(
        `Active or connected WhatsAppAccount not found for tenant: ${tenantId}`,
        404,
        'ACCOUNT_NOT_FOUND'
      );
    }

    const wabaId = account.wabaId;
    if (!wabaId) {
      throw new TemplateSyncError(`WhatsAppAccount ${account._id} is missing wabaId`, 400, 'MISSING_WABA_ID');
    }

    let accessToken: string;
    try {
      accessToken = account.getDecryptedAccessToken();
    } catch (decryptErr: any) {
      logger.error(`[TemplateSync] Failed to decrypt accessToken for tenant ${tenantId}, account ${account._id}`);
      throw new TemplateSyncError(
        'WhatsApp access token could not be decrypted for this account. Please reconnect via Embedded Signup.',
        400,
        'MISSING_ACCESS_TOKEN'
      );
    }

    if (!accessToken || accessToken.trim() === '') {
      throw new TemplateSyncError(
        'WhatsApp access token is not configured or could not be decrypted',
        400,
        'MISSING_ACCESS_TOKEN'
      );
    }

    logger.info(`[TemplateSync] Fetching templates for tenant ${tenantId}, WABA: ${wabaId}`);

    // 2. Fetch provider templates with full cursor pagination
    let providerTemplates: MetaTemplateData[];
    try {
      providerTemplates = await whatsappCloudApiService.getMessageTemplates({
        wabaId,
        accessToken,
      });
    } catch (fetchErr: any) {
      if (
        fetchErr instanceof WhatsAppCloudApiError &&
        (fetchErr.statusCode === 401 || fetchErr.providerCode === 190)
      ) {
        await whatsappAccountHealthService.handleProviderAuthFailure(
          tenantObjectId,
          account._id,
          fetchErr
        );
      }
      throw fetchErr;
    }

    const now = new Date();
    const syncedTemplatesSummary = [];
    const seenTemplateKeys = new Set<string>();

    // 3. Upsert each template idempotently into MongoDB
    for (const tpl of providerTemplates) {
      const templateKey = `${tpl.name}:${tpl.language || 'en_US'}`;
      seenTemplateKeys.add(templateKey);

      const category = this.normalizeCategory(tpl.category);
      const status = this.normalizeStatus(tpl.status);
      const variableCount = computeTemplateVariableCount(tpl.components);

      // Locate existing template: priority to matching WABA + name + language, or matching providerTemplateId
      let existingDoc = await Template.findOne({
        tenantId: tenantObjectId,
        $or: [
          { wabaId, name: tpl.name, language: tpl.language || 'en_US' },
          { providerTemplateId: tpl.id },
        ],
      });

      // If not found, adopt matching legacy template without wabaId if one exists
      if (!existingDoc) {
        const legacyDoc = await Template.findOne({
          tenantId: tenantObjectId,
          name: tpl.name,
          language: tpl.language || 'en_US',
          wabaId: { $in: [null, undefined] },
        });
        if (legacyDoc) {
          existingDoc = legacyDoc;
        }
      }

      const updateFilter: Record<string, unknown> = existingDoc
        ? { _id: existingDoc._id, tenantId: tenantObjectId }
        : {
            tenantId: tenantObjectId,
            wabaId,
            name: tpl.name,
            language: tpl.language || 'en_US',
          };

      const updateData: Partial<ITemplate> = {
        category,
        providerCategory: tpl.category,
        status,
        providerTemplateId: tpl.id,
        wabaId,
        components: canonicalizeTemplateComponents(
          (tpl.components || []).map((c: any) => ({
            type: c.type,
            format: c.format,
            text: c.text,
            buttons: c.buttons,
            cards: c.cards,
            example: c.example,
          }))
        ),
        variableCount,
        lastSyncedAt: now,
      };

      const $unset: Record<string, number> = {};

      // Status transition handling and clearing of stale metadata
      if (status === 'APPROVED') {
        updateData.approvedAt = now;
        $unset.rejectionReason = 1;
        $unset.pausedAt = 1;
        $unset.submissionError = 1;
      } else if (status === 'REJECTED') {
        updateData.rejectedAt = now;
        updateData.rejectionReason = tpl.rejected_reason || 'Rejected by Meta';
        $unset.approvedAt = 1;
        $unset.pausedAt = 1;
      } else if (status === 'PAUSED') {
        updateData.pausedAt = now;
        if (tpl.rejected_reason) {
          updateData.rejectionReason = tpl.rejected_reason;
        }
      } else if (status === 'DISABLED') {
        if (tpl.rejected_reason) {
          updateData.rejectionReason = tpl.rejected_reason;
        }
      } else if (status === 'PENDING') {
        $unset.rejectionReason = 1;
        $unset.approvedAt = 1;
        $unset.pausedAt = 1;
        $unset.submissionError = 1;
      }

      const updateQuery: Record<string, unknown> = {
        $set: updateData,
        $setOnInsert: {
          tenantId: tenantObjectId,
          name: tpl.name,
          language: tpl.language || 'en_US',
          requestedCategory: category,
          createdAt: now,
        },
      };

      if (Object.keys($unset).length > 0) {
        updateQuery.$unset = $unset;
      }

      const upserted = await Template.findOneAndUpdate(updateFilter, updateQuery, {
        upsert: true,
        returnDocument: 'after',
      });

      // Preserve existing defaults, but synthesize initial defaults from Meta examples if not set
      if (!upserted.defaults || Object.keys(upserted.defaults).length === 0) {
        const derived = deriveTemplateDefaults(upserted);
        if (
          (derived.variables && Object.keys(derived.variables).length > 0) ||
          derived.headerMedia ||
          (derived.carouselCards && derived.carouselCards.length > 0)
        ) {
          upserted.defaults = derived;
          await upserted.save();
        }
      }

      syncedTemplatesSummary.push({
        id: upserted._id.toString(),
        providerTemplateId: upserted.providerTemplateId,
        name: upserted.name,
        language: upserted.language,
        category: upserted.category,
        status: upserted.status,
        variableCount: upserted.variableCount,
        lastSyncedAt: upserted.lastSyncedAt,
      });
    }

    // 4. Handle templates previously synced for this WABA that are no longer returned by Meta
    // Strictly scoped to tenantId AND wabaId (will never touch templates of another WABA)
    // Note: Never auto-delete local DRAFT or SUBMISSION_PENDING templates
    const existingTemplates = await Template.find({
      tenantId: tenantObjectId,
      wabaId,
      status: { $nin: ['DELETED', 'ARCHIVED', 'DRAFT', 'SUBMISSION_PENDING'] },
      providerTemplateId: { $exists: true, $ne: null },
    });

    for (const existing of existingTemplates) {
      const key = `${existing.name}:${existing.language}`;
      if (!seenTemplateKeys.has(key)) {
        await Template.updateOne(
          { _id: existing._id },
          {
            $set: {
              status: 'DELETED',
              rejectionReason: 'Template no longer returned by Meta WhatsApp Business Account',
              lastSyncedAt: now,
            },
          }
        );
      }
    }

    logger.info(
      `[TemplateSync] Successfully synced ${syncedTemplatesSummary.length} templates for tenant ${tenantId} (WABA: ${wabaId})`
    );

    return {
      success: true,
      tenantId: String(tenantObjectId),
      wabaId,
      syncedCount: syncedTemplatesSummary.length,
      synced: syncedTemplatesSummary.length,
      templates: syncedTemplatesSummary,
    };
  }

  /**
   * Processes a verified Meta `message_template_status_update` webhook event.
   * Strictly scopes template lookup and mutation to the verified WABA.
   */
  public async processTemplateStatusWebhook(wabaId: string, value: any): Promise<ITemplate | null> {
    if (
      !wabaId ||
      typeof wabaId !== 'string' ||
      wabaId.trim() === '' ||
      wabaId === 'unknown_waba' ||
      !value ||
      typeof value !== 'object'
    ) {
      logger.warn('[TemplateSync] Invalid webhook payload or missing wabaId for template status update');
      return null;
    }

    // Verify WABA ownership against authenticated tenant accounts
    const account = await WhatsAppAccount.findOne({
      wabaId,
      status: { $in: ['CONNECTED', 'ACTIVE'] },
    });

    if (!account) {
      logger.warn(`[TemplateSync] Received template status webhook for unknown or disconnected WABA: ${wabaId}`);
      return null;
    }

    const tenantId = account.tenantId;
    const event = value.event ? String(value.event).toUpperCase() : undefined;
    const providerTemplateId = value.message_template_id ? String(value.message_template_id) : undefined;
    const name = value.message_template_name ? String(value.message_template_name) : undefined;
    const language = value.message_template_language ? String(value.message_template_language) : 'en_US';
    const category = value.message_template_category
      ? this.normalizeCategory(value.message_template_category)
      : undefined;
    const reason = value.reason || value.rejection_info?.reason;

    if (!event) {
      logger.warn('[TemplateSync] Template status webhook missing event field');
      return null;
    }

    const status = this.normalizeStatus(event);
    const now = new Date();

    // 1. Primary lookup: Match exact Meta template ID within the verified WABA
    let template: ITemplate | null = null;

    if (providerTemplateId) {
      template = await Template.findOne({
        tenantId,
        wabaId,
        providerTemplateId,
      });

      // 2. If not found in this WABA, check if an existing legacy template matches providerTemplateId without a wabaId
      if (!template) {
        template = await Template.findOne({
          tenantId,
          providerTemplateId,
          wabaId: { $in: [null, undefined] },
        });
      }
    }

    // 3. Fallback lookup: If not found by Meta template ID, match by name and language within the verified WABA
    if (!template && name) {
      template = await Template.findOne({
        tenantId,
        wabaId,
        name,
        language,
      });
    }

    // Prevent reverting a newer template state if an older event arrives late (e.g. PENDING arriving after APPROVED)
    const isOutdatedReversion =
      template &&
      (template.status === 'APPROVED' || template.status === 'DELETED') &&
      (status === 'PENDING' || status === 'SUBMITTED' || status === 'SUBMISSION_PENDING');

    if (template && isOutdatedReversion) {
      logger.warn(
        `[TemplateSync] Ignoring out-of-order template status webhook (${status}) for template "${template.name}" currently in ${template.status}`
      );
      if (providerTemplateId && !template.providerTemplateId) {
        template.providerTemplateId = providerTemplateId;
        template.lastSyncedAt = now;
        await template.save();
      }
      return template;
    }

    const updateFilter: Record<string, unknown> = template
      ? { _id: template._id, tenantId }
      : {
          tenantId,
          wabaId,
          ...(providerTemplateId
            ? { providerTemplateId }
            : { name: name || `template_${Date.now()}`, language }),
        };

    const updateData: Record<string, unknown> = {
      status,
      lastSyncedAt: now,
      wabaId,
      category: category || 'UTILITY',
    };
    const $unset: Record<string, number> = {};

    if (category) {
      updateData.providerCategory = value.message_template_category;
    }
    if (providerTemplateId) {
      updateData.providerTemplateId = providerTemplateId;
    }

    // Status-specific transitions and clearing stale metadata
    if (status === 'APPROVED') {
      updateData.approvedAt = now;
      $unset.rejectionReason = 1;
      $unset.pausedAt = 1;
      $unset.submissionError = 1;
    } else if (status === 'REJECTED') {
      updateData.rejectedAt = now;
      if (reason) updateData.rejectionReason = String(reason);
      $unset.approvedAt = 1;
      $unset.pausedAt = 1;
    } else if (status === 'PAUSED') {
      updateData.pausedAt = now;
      if (reason) updateData.rejectionReason = String(reason);
    } else if (status === 'DISABLED') {
      if (reason) updateData.rejectionReason = String(reason);
    } else if (status === 'PENDING') {
      $unset.rejectionReason = 1;
      $unset.approvedAt = 1;
      $unset.pausedAt = 1;
      $unset.submissionError = 1;
    }

    const updateQuery: Record<string, unknown> = {
      $set: updateData,
      $setOnInsert: {
        tenantId,
        name: name || `template_${providerTemplateId}`,
        language,
        components: [],
        variableCount: 0,
        createdAt: now,
      },
    };

    if (Object.keys($unset).length > 0) {
      updateQuery.$unset = $unset;
    }

    const updatedTemplate = await Template.findOneAndUpdate(updateFilter, updateQuery, {
      upsert: true,
      returnDocument: 'after',
    });

    logger.info(
      `[TemplateSync] Successfully updated template "${updatedTemplate.name}" (WABA: ${wabaId}) status to ${status} via webhook for tenant ${tenantId}`
    );

    return updatedTemplate;
  }
}

export const templateSyncService = new TemplateSyncService();
