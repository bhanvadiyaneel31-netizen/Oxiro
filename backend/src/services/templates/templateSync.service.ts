import { Types } from 'mongoose';
import { Template, ITemplate, TemplateStatus, TemplateCategory, computeTemplateVariableCount } from '../../models/Template';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import { whatsappCloudApiService, MetaTemplateData } from '../whatsapp/whatsappCloudApi.service';
import { logger } from '../../utils/logger';

export interface SyncTemplatesOptions {
  tenantId: string | Types.ObjectId;
  wabaId?: string;
}

export interface SyncTemplatesResult {
  success: boolean;
  tenantId: string;
  syncedCount: number;
  templates: Array<{
    id: string;
    name: string;
    language: string;
    category: string;
    status: string;
    variableCount: number;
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
 * 2. Idempotent: upserts by { tenantId, name, language } to avoid duplicate documents.
 * 3. Never stores access tokens or secrets in Template documents.
 * 4. Computes variableCount from placeholders (e.g. {{1}}, {{2}}).
 * ============================================================================
 */
export class TemplateSyncService {
  /**
   * Maps Meta template status to internal TemplateStatus enum
   */
  private normalizeStatus(providerStatus?: string): TemplateStatus {
    const s = (providerStatus || '').toUpperCase();
    if (s === 'APPROVED') return 'APPROVED';
    if (s === 'REJECTED') return 'REJECTED';
    if (s === 'PENDING') return 'PENDING';
    if (s === 'PAUSED' || s === 'DISABLED') return 'REJECTED';
    return 'SUBMITTED';
  }

  /**
   * Maps Meta template category to internal TemplateCategory enum
   */
  private normalizeCategory(providerCategory?: string): TemplateCategory {
    const c = (providerCategory || '').toUpperCase();
    if (c === 'MARKETING') return 'MARKETING';
    if (c === 'AUTHENTICATION') return 'AUTHENTICATION';
    return 'UTILITY';
  }

  /**
   * Synchronizes templates from Meta for a given tenant.
   */
  public async syncTemplates(options: SyncTemplatesOptions): Promise<SyncTemplatesResult> {
    const { tenantId, wabaId: requestedWabaId } = options;

    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new Error('Valid tenantId is required for template synchronization');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));

    // 1. Resolve tenant's WhatsAppAccount (strictly tenant-scoped)
    const accountQuery: Record<string, unknown> = {
      tenantId: tenantObjectId,
      status: 'ACTIVE',
    };
    if (requestedWabaId) {
      accountQuery.wabaId = requestedWabaId;
    }

    const account = await WhatsAppAccount.findOne(accountQuery).select('+accessToken');
    if (!account) {
      throw new Error(`Active WhatsAppAccount not found for tenant: ${tenantId}`);
    }

    const wabaId = account.wabaId;
    if (!wabaId) {
      throw new Error(`WhatsAppAccount ${account._id} is missing wabaId`);
    }

    const accessToken = account.accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
    if (!accessToken || accessToken.trim() === '') {
      throw new Error('WhatsApp access token is not configured for this account');
    }

    logger.info(`[TemplateSync] Fetching templates for tenant ${tenantId}, WABA: ${wabaId}`);

    // 2. Fetch provider templates
    const providerTemplates: MetaTemplateData[] = await whatsappCloudApiService.getMessageTemplates({
      wabaId,
      accessToken,
    });

    const now = new Date();
    const syncedTemplatesSummary = [];

    // 3. Upsert each template idempotently into MongoDB
    for (const tpl of providerTemplates) {
      const category = this.normalizeCategory(tpl.category);
      const status = this.normalizeStatus(tpl.status);
      const variableCount = computeTemplateVariableCount(tpl.components);

      const updateData: Partial<ITemplate> = {
        category,
        providerCategory: tpl.category,
        status,
        providerTemplateId: tpl.id,
        components: (tpl.components || []).map((c) => ({
          type: c.type,
          format: c.format,
          text: c.text,
          buttons: c.buttons,
          example: c.example,
        })),
        variableCount,
        rejectionReason: tpl.rejected_reason,
        lastSyncedAt: now,
      };

      if (status === 'APPROVED') {
        updateData.approvedAt = now;
      } else if (status === 'REJECTED') {
        updateData.rejectedAt = now;
      }

      const upserted = await Template.findOneAndUpdate(
        {
          tenantId: tenantObjectId,
          name: tpl.name,
          language: tpl.language || 'en_US',
        },
        {
          $set: updateData,
          $setOnInsert: {
            tenantId: tenantObjectId,
            name: tpl.name,
            language: tpl.language || 'en_US',
            requestedCategory: category,
            createdAt: now,
          },
        },
        {
          upsert: true,
          returnDocument: 'after',
        }
      );

      syncedTemplatesSummary.push({
        id: upserted._id.toString(),
        name: upserted.name,
        language: upserted.language,
        category: upserted.category,
        status: upserted.status,
        variableCount: upserted.variableCount,
      });
    }

    logger.info(`[TemplateSync] Successfully synced ${syncedTemplatesSummary.length} templates for tenant ${tenantId}`);

    return {
      success: true,
      tenantId: String(tenantObjectId),
      syncedCount: syncedTemplatesSummary.length,
      templates: syncedTemplatesSummary,
    };
  }
}

export const templateSyncService = new TemplateSyncService();
