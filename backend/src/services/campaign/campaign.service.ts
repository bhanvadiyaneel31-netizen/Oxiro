import { Types } from 'mongoose';
import {
  Campaign,
  ICampaign,
  ICampaignAudience,
  ICampaignSchedule,
} from '../../models/Campaign';
import { CampaignRecipient, ICampaignRecipient } from '../../models/CampaignRecipient';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import { Template } from '../../models/Template';
import { campaignSafetyService } from './campaignSafety.service';
import { whatsappOutboundService } from '../outbound/whatsappOutbound.service';
import { campaignSchedulerService } from './campaignScheduler.service';
import { logger } from '../../utils/logger';

export interface CreateCampaignParams {
  tenantId: string | Types.ObjectId;
  name: string;
  templateId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  audience?: ICampaignAudience;
  schedule?: ICampaignSchedule;
  templateParameters?: string[];
  templateHeaderImage?: string;
  gracePeriodSeconds?: number;
  createdBy?: string;
}

export interface TriggerCampaignOptions {
  scheduledAt?: Date | string;
}

/**
 * ============================================================================
 * CAMPAIGN LIFECYCLE SERVICE
 * ============================================================================
 * Manages campaign state machine, preflight validation, test sends,
 * undo grace periods, and lifecycle transitions (pause, resume, cancel).
 * ============================================================================
 */
export class CampaignService {
  /**
   * Helper to append an immutable audit event to the campaign.
   */
  private addAudit(
    campaign: ICampaign,
    event: string,
    details?: Record<string, unknown>,
    performedBy?: string
  ): void {
    campaign.auditTrail.push({
      event,
      timestamp: new Date(),
      details,
      performedBy,
    });
    logger.info(`📋 [CampaignAudit] ${event}`, {
      tenantId: String(campaign.tenantId),
      campaignId: String(campaign._id),
      details,
    });
  }

  /**
   * Creates a new campaign in DRAFT state.
   */
  public async createCampaign(params: CreateCampaignParams): Promise<ICampaign> {
    const tenantObjectId = new Types.ObjectId(String(params.tenantId));
    const numberObjectId = new Types.ObjectId(String(params.whatsappNumberId));
    const templateObjectId = new Types.ObjectId(String(params.templateId));

    // 1. Verify WhatsAppNumber ownership (strictly tenant-scoped)
    const whatsappNumber = await WhatsAppNumber.findOne({
      _id: numberObjectId,
      tenantId: tenantObjectId,
    });
    if (!whatsappNumber) {
      throw new Error(`WhatsAppNumber ${params.whatsappNumberId} not found for tenant`);
    }

    // 2. Verify Template ownership & approval status (strictly tenant-scoped)
    const template = await Template.findOne({
      _id: templateObjectId,
      tenantId: tenantObjectId,
    });
    if (!template) {
      throw new Error(`Template ${params.templateId} not found for tenant`);
    }
    if (template.status !== 'APPROVED') {
      throw new Error(`Template "${template.name}" is ${template.status}. Only APPROVED templates are eligible for campaigns.`);
    }

    // 3. Verify Segment ownership if segmentId provided (strictly tenant-scoped)
    if (params.audience?.segmentId) {
      const SegmentModel = (await import('../../models/Segment')).Segment;
      const segment = await SegmentModel.findOne({
        _id: params.audience.segmentId,
        tenantId: tenantObjectId,
      });
      if (!segment) {
        throw new Error(`Segment ${params.audience.segmentId} not found for tenant`);
      }
      if (segment.status === 'ARCHIVED') {
        throw new Error(`Segment ${params.audience.segmentId} is ARCHIVED and cannot be used for campaigns.`);
      }
    }

    const campaign = new Campaign({
      tenantId: tenantObjectId,
      name: params.name.trim(),
      templateId: templateObjectId,
      templateName: template.name,
      language: template.language || 'en_US',
      templateParameters: params.templateParameters && params.templateParameters.length > 0
        ? params.templateParameters
        : (template.defaults?.variables
            ? Object.entries(template.defaults.variables).sort(([a], [b]) => Number(a) - Number(b)).map(([, v]) => v)
            : []),
      templateHeaderImage:
        params.templateHeaderImage ||
        template.defaults?.headerMedia?.url ||
        (template.defaults?.headerMedia?.mediaAssetId
          ? `/api/templates/media/${template.defaults.headerMedia.mediaAssetId}`
          : undefined) ||
        template.mediaAsset?.url ||
        (template.mediaAssetId ? `/api/templates/media/${template.mediaAssetId}` : undefined),
      whatsappNumberId: numberObjectId,
      audience: params.audience || { filterType: 'ALL', hasMarketingConsent: true },
      schedule: params.schedule || { isScheduled: false },
      status: 'DRAFT',
      gracePeriodSeconds: params.gracePeriodSeconds ?? 60,
      cursor: { batchesProcessed: 0 },
      counters: {
        targeted: 0,
        eligible: 0,
        excluded: 0,
        queued: 0,
        sent: 0,
        failed: 0,
        cancelled: 0,
      },
      targetedCount: 0,
      eligibleCount: 0,
      excludedCount: 0,
      queuedCount: 0,
      sentCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      auditTrail: [],
      createdBy: params.createdBy,
    });

    this.addAudit(campaign, 'CAMPAIGN_CREATED', {
      templateName: template.name,
      whatsappNumberId: String(numberObjectId),
    });

    await campaign.save();
    return campaign;
  }

  /**
   * Retrieves a campaign by ID with strict tenant isolation.
   */
  public async getCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId
  ): Promise<ICampaign> {
    const campaign = await Campaign.findOne({
      _id: new Types.ObjectId(String(campaignId)),
      tenantId: new Types.ObjectId(String(tenantId)),
    });
    if (!campaign) {
      throw new Error(`Campaign ${campaignId} not found for tenant`);
    }
    return campaign;
  }

  /**
   * Lists campaigns for a tenant.
   */
  public async listCampaigns(
    tenantId: string | Types.ObjectId,
    filter?: { status?: string; limit?: number; offset?: number }
  ): Promise<{ campaigns: ICampaign[]; total: number }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const query: Record<string, unknown> = { tenantId: tenantObjectId };

    if (filter?.status) {
      query.status = filter.status;
    }

    const limit = Math.min(filter?.limit || 50, 100);
    const skip = filter?.offset || 0;

    const [campaigns, total] = await Promise.all([
      Campaign.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Campaign.countDocuments(query),
    ]);

    return { campaigns, total };
  }

  /**
   * Validates a campaign and computes preflight safety metrics.
   * State Transition: DRAFT -> PENDING_TEST (if eligible)
   */
  public async validateCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId
  ): Promise<ICampaign> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    campaign.status = 'VALIDATING';
    const preflight = await campaignSafetyService.evaluatePreflight(campaign);

    campaign.safetySummary = preflight.safetySummary;
    campaign.safetyScore = preflight.safetyScore;
    campaign.counters.targeted = preflight.safetySummary.totalAudience;
    campaign.counters.eligible = preflight.safetySummary.eligibleContacts;
    campaign.counters.excluded = preflight.safetySummary.excludedContacts;
    campaign.targetedCount = preflight.safetySummary.totalAudience;
    campaign.eligibleCount = preflight.safetySummary.eligibleContacts;
    campaign.excludedCount = preflight.safetySummary.excludedContacts;

    // Transition to authoritative PENDING_TEST state
    campaign.status = 'PENDING_TEST';

    this.addAudit(campaign, 'CAMPAIGN_VALIDATED', {
      safetyScore: preflight.safetyScore,
      eligible: preflight.safetySummary.eligibleContacts,
      excluded: preflight.safetySummary.excludedContacts,
      warnings: preflight.warnings,
    });

    await campaign.save();
    return campaign;
  }

  /**
   * Generates a template preview against a small bounded sample (3 contacts) from the audience.
   */
  public async previewCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    sampleSize: number = 3
  ): Promise<{
    campaignId: string;
    templateName: string;
    sampleRecipients: Array<{
      contactId: string;
      phone: string;
      name?: string;
      renderedText: string;
      parameters: string[];
    }>;
  }> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    const template = await Template.findOne({
      _id: campaign.templateId,
      tenantId: campaign.tenantId,
    });
    if (!template) {
      throw new Error(`Template ${campaign.templateId} not found for tenant`);
    }
    if (template.status !== 'APPROVED') {
      throw new Error(`Template "${template.name}" is ${template.status}. Only APPROVED templates can be previewed.`);
    }

    const bodyComponent = template.components?.find((c: any) => c.type === 'BODY');
    const rawText = bodyComponent?.text || '';
    const placeholderMatches = rawText.match(/\{\{(\d+)\}\}/g) || [];
    const requiredVars = placeholderMatches.length > 0 ? placeholderMatches.length : (template.variableCount || 0);

    // Query bounded sample (up to sampleSize contacts) without loading whole audience
    const ContactModel = (await import('../../models/Contact')).Contact;
    const { campaignAudienceService } = await import('./campaignAudience.service');
    const baseQuery = await campaignAudienceService.resolveAudienceQuery(campaign.tenantId, campaign.audience);
    const sampleContacts = await ContactModel.find(baseQuery)
      .limit(sampleSize)
      .select('_id phone name email');

    const sampleRecipients = sampleContacts.map((contact) => {
      let renderedText = rawText;
      const contactName = (contact.name || '').trim();
      const firstName = contactName ? contactName.split(/\s+/)[0] : 'Customer';
      const phone = (contact.phone || '').trim();
      const email = ((contact as any).email || '').trim();

      const resolvedParams: string[] = [];

      for (let vIdx = 0; vIdx < requiredVars; vIdx++) {
        let val: string | undefined = undefined;

        // 1. Campaign parameter with token substitution
        const campParam = campaign.templateParameters?.[vIdx];
        if (campParam !== undefined && campParam !== null && String(campParam).trim() !== '') {
          let replaced = String(campParam)
            .replace(/\{\{first_name\}\}/gi, firstName)
            .replace(/\{\{name\}\}/gi, contactName || 'Customer')
            .replace(/\{\{full_name\}\}/gi, contactName || 'Customer')
            .replace(/\{\{contact\.name\}\}/gi, contactName || 'Customer')
            .replace(/\{\{phone\}\}/gi, phone)
            .replace(/\{\{email\}\}/gi, email);

          if (replaced.trim() !== '') {
            val = replaced.trim();
          }
        }

        // 2. Saved template defaults
        if (!val) {
          const key = String(vIdx + 1);
          const defVal = template.defaults?.variables?.[key];
          if (defVal !== undefined && defVal !== null && String(defVal).trim() !== '') {
            val = String(defVal).trim();
          } else {
            // Body example fallback
            const fallbackEx = bodyComponent?.example?.body_text?.[0]?.[vIdx];
            if (fallbackEx && typeof fallbackEx === 'string' && fallbackEx.trim() !== '') {
              val = fallbackEx.trim();
            }
          }
        }

        resolvedParams.push(val || `{{${vIdx + 1}}}`);
      }

      resolvedParams.forEach((val, idx) => {
        renderedText = renderedText.replace(new RegExp(`\\{\\{${idx + 1}\\}\\}`, 'g'), val);
      });

      return {
        contactId: String(contact._id),
        phone: contact.phone,
        name: contact.name,
        renderedText,
        parameters: resolvedParams,
      };
    });

    return {
      campaignId: String(campaign._id),
      templateName: template.name,
      sampleRecipients,
    };
  }

  /**
   * Sends a mandatory test message for the campaign before bulk send is unlocked.
   * Dispatched strictly through the centralized Outbound Gateway.
   * State Transition: PENDING_TEST -> READY_TO_DEPLOY
   */
  public async sendTestMessage(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    testRecipient: string,
    customParameters?: string[]
  ): Promise<{ success: boolean; messageId: string; campaign: ICampaign }> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    if (!testRecipient || typeof testRecipient !== 'string' || testRecipient.trim() === '') {
      throw new Error('Valid test recipient phone number is required');
    }

    // Verify template is APPROVED
    const template = await Template.findOne({
      _id: campaign.templateId,
      tenantId: campaign.tenantId,
    });
    if (!template || template.status !== 'APPROVED') {
      throw new Error('Template is not approved for test messaging');
    }

    this.addAudit(campaign, 'CAMPAIGN_TEST_REQUESTED', { testRecipient });

    const requiredVars = template.variableCount || 0;
    const resolvedTestParams: string[] = [];
    for (let vIdx = 0; vIdx < requiredVars; vIdx++) {
      let val =
        (customParameters && customParameters[vIdx]) ||
        (campaign.templateParameters && campaign.templateParameters[vIdx]);
      if (val) {
        val = String(val)
          .replace(/\{\{first_name\}\}/gi, 'Test')
          .replace(/\{\{name\}\}/gi, 'Test User')
          .replace(/\{\{full_name\}\}/gi, 'Test User')
          .replace(/\{\{contact\.name\}\}/gi, 'Test User')
          .replace(/\{\{phone\}\}/gi, testRecipient)
          .replace(/\{\{email\}\}/gi, 'test@example.com');
      }
      if (!val || val.trim() === '') {
        const key = String(vIdx + 1);
        val =
          template.defaults?.variables?.[key] ||
          template.components?.find((c: any) => c.type === 'BODY')?.example?.body_text?.[0]?.[vIdx] ||
          'Test';
      }
      resolvedTestParams.push(String(val || 'Test'));
    }

    const headerComp = template.components?.find((c: any) => c.type === 'HEADER');
    const headerFormat = headerComp?.format ? String(headerComp.format).toUpperCase() : null;
    let headerImageParam: { mediaUrl?: string; mediaId?: string } | undefined = undefined;
    if (headerFormat === 'IMAGE') {
      const campImg = campaign.templateHeaderImage;
      if (campImg && campImg.trim()) {
        headerImageParam = { mediaUrl: campImg.trim() };
      } else if (template.defaults?.headerMedia?.type === 'IMAGE') {
        headerImageParam = {
          mediaUrl: template.defaults.headerMedia.url,
          mediaId: template.defaults.headerMedia.mediaAssetId,
        };
      } else if (template.mediaAssetId) {
        headerImageParam = {
          mediaId: template.mediaAssetId.toString(),
        };
      }
    }

    try {
      // Dispatch through the centralized Outbound Messaging Gateway (strictly adheres to compliance)
      const result = await whatsappOutboundService.sendTemplateMessage({
        tenantId: campaign.tenantId,
        whatsappNumberId: campaign.whatsappNumberId,
        to: testRecipient,
        templateId: campaign.templateId,
        templateName: campaign.templateName,
        language: campaign.language,
        parameters: resolvedTestParams,
        headerImage: headerImageParam,
        idempotencyKey: `test_${campaign._id}_${Date.now()}`,
        category: template.category || 'UTILITY',
      });

      campaign.testSentAt = new Date();
      campaign.testRecipient = testRecipient;
      campaign.testMessageId = result.messageId;
      campaign.testStatus = 'SUCCESS';
      // Transition to authoritative READY_TO_DEPLOY state
      campaign.status = 'READY_TO_DEPLOY';

      this.addAudit(campaign, 'CAMPAIGN_TEST_SUCCEEDED', {
        testRecipient,
        messageId: result.messageId,
      });

      await campaign.save();
      return {
        success: true,
        messageId: result.messageId,
        campaign,
      };
    } catch (testErr: any) {
      campaign.testStatus = 'FAILED';
      this.addAudit(campaign, 'CAMPAIGN_TEST_FAILED', {
        testRecipient,
        error: testErr.message,
      });
      await campaign.save();
      throw testErr;
    }
  }

  /**
   * Triggers a campaign: starts Undo Send grace period or schedules for future dispatch.
   * Enforces that test message MUST have passed first!
   * State Transition: READY_TO_DEPLOY -> SCHEDULED or UNDO_GRACE_WINDOW
   */
  public async triggerCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    options?: TriggerCampaignOptions
  ): Promise<ICampaign> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    // Mandatory test message enforcement:
    if (campaign.testStatus !== 'SUCCESS') {
      throw new Error('Mandatory test message must be sent and verified before bulk dispatch can be triggered.');
    }

    if (['DISPATCHING', 'COMPLETED', 'CANCELLED'].includes(campaign.status)) {
      throw new Error(`Cannot trigger campaign in status "${campaign.status}"`);
    }

    const now = new Date();
    const scheduledTime = options?.scheduledAt ? new Date(options.scheduledAt) : campaign.schedule?.scheduledAt;

    if (scheduledTime && scheduledTime.getTime() > now.getTime()) {
      // Future Schedule
      campaign.schedule = {
        isScheduled: true,
        scheduledAt: scheduledTime,
      };
      campaign.status = 'SCHEDULED';
      this.addAudit(campaign, 'CAMPAIGN_SCHEDULED', { scheduledAt: scheduledTime.toISOString() });
      await campaign.save();

      // Automatically register with reliable background scheduler
      await campaignSchedulerService.scheduleCampaign(campaign);
      return campaign;
    }

    // Immediate dispatch enters Undo Grace Period (default 60 seconds)
    const graceSeconds = campaign.gracePeriodSeconds || 60;
    const graceUntil = new Date(now.getTime() + graceSeconds * 1000);

    campaign.triggeredAt = now;
    campaign.graceUntil = graceUntil;
    campaign.status = 'UNDO_GRACE_WINDOW';

    this.addAudit(campaign, 'CAMPAIGN_GRACE_STARTED', {
      graceUntil: graceUntil.toISOString(),
      gracePeriodSeconds: graceSeconds,
    });

    await campaign.save();

    // Automatically register with reliable background scheduler
    await campaignSchedulerService.scheduleGracePeriod(campaign);
    return campaign;
  }

  /**
   * Reschedules an existing campaign for a new future execution date.
   */
  public async rescheduleCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    newScheduledAt: Date | string
  ): Promise<ICampaign> {
    const campaign = await this.getCampaign(tenantId, campaignId);
    if (['DISPATCHING', 'COMPLETED', 'CANCELLED'].includes(campaign.status)) {
      throw new Error(`Cannot reschedule campaign with status "${campaign.status}"`);
    }

    const scheduledTime = new Date(newScheduledAt);
    if (isNaN(scheduledTime.getTime())) {
      throw new Error('Invalid scheduledAt timestamp');
    }

    return this.triggerCampaign(tenantId, campaignId, { scheduledAt: scheduledTime });
  }

  /**
   * Pauses an actively dispatching campaign.
   */
  public async pauseCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId
  ): Promise<ICampaign> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    if (campaign.status !== 'DISPATCHING') {
      throw new Error(`Cannot pause campaign with status "${campaign.status}". Only DISPATCHING campaigns can be paused.`);
    }

    campaign.status = 'PAUSED';
    campaign.pausedAt = new Date();

    this.addAudit(campaign, 'CAMPAIGN_PAUSED', {
      lastProcessedContactId: campaign.cursor?.lastProcessedContactId,
    });

    await campaign.save();
    return campaign;
  }

  /**
   * Resumes a paused campaign.
   */
  public async resumeCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId
  ): Promise<ICampaign> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    if (campaign.status !== 'PAUSED') {
      throw new Error(`Cannot resume campaign with status "${campaign.status}". Only PAUSED campaigns can be resumed.`);
    }

    campaign.status = 'DISPATCHING';
    campaign.resumedAt = new Date();

    this.addAudit(campaign, 'CAMPAIGN_RESUMED', {
      resumedFromContactId: campaign.cursor?.lastProcessedContactId,
    });

    await campaign.save();
    return campaign;
  }

  /**
   * Cancels a campaign during grace period, scheduled state, or dispatching.
   */
  public async cancelCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    reason: string = 'User initiated cancellation'
  ): Promise<ICampaign> {
    const campaign = await this.getCampaign(tenantId, campaignId);

    if (campaign.status === 'COMPLETED' || campaign.status === 'CANCELLED') {
      throw new Error(`Campaign is already ${campaign.status}`);
    }

    campaign.status = 'CANCELLED';
    campaign.cancelledAt = new Date();

    // Mark pending/queued recipients as CANCELLED to prevent sending
    await CampaignRecipient.updateMany(
      {
        tenantId: campaign.tenantId,
        campaignId: campaign._id,
        status: { $in: ['PENDING', 'ELIGIBLE', 'QUEUED'] },
      },
      {
        $set: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          reason: `Campaign cancelled: ${reason}`,
        },
      }
    );

    this.addAudit(campaign, 'CAMPAIGN_CANCELLED', { reason });
    await campaign.save();
    return campaign;
  }

  /**
   * Gets paginated recipients for a campaign.
   */
  public async getCampaignRecipients(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    filter?: { status?: string; limit?: number; offset?: number }
  ): Promise<{ recipients: ICampaignRecipient[]; total: number }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const campaignObjectId = new Types.ObjectId(String(campaignId));

    const query: Record<string, unknown> = {
      tenantId: tenantObjectId,
      campaignId: campaignObjectId,
    };

    if (filter?.status) {
      query.status = filter.status;
    }

    const limit = Math.min(filter?.limit || 100, 500);
    const skip = filter?.offset || 0;

    const [recipients, total] = await Promise.all([
      CampaignRecipient.find(query).sort({ _id: 1 }).skip(skip).limit(limit),
      CampaignRecipient.countDocuments(query),
    ]);

    return { recipients, total };
  }
}

export const campaignService = new CampaignService();
