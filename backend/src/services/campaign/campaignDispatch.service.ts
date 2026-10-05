import { Types } from 'mongoose';
import { Campaign, ICampaign } from '../../models/Campaign';
import { CampaignRecipient } from '../../models/CampaignRecipient';
import { Template } from '../../models/Template';
import { campaignAudienceService } from './campaignAudience.service';
import { outboundQueueService } from '../queue/outboundQueue.service';
import { contactDeduplicationService } from '../contact/contactDeduplication.service';
import { logger } from '../../utils/logger';

export interface DispatchSummary {
  campaignId: string;
  status: string;
  processedInRun: number;
  queuedInRun: number;
  excludedInRun: number;
  completed: boolean;
}

/**
 * ============================================================================
 * CAMPAIGN DISPATCH ENGINE
 * ============================================================================
 * Streams campaign audience via cursor-based pagination and enqueues jobs into
 * BullMQ via OutboundQueueService.
 *
 * Invariants:
 * 1. NEVER calls Meta Cloud API directly
 * 2. Strictly routes through OutboundQueueService -> OutboundWorker -> Gateway
 * 3. Enforces deterministic recipient idempotency keys
 * 4. Checks campaign state between batches to immediately stop on PAUSE/CANCEL
 * 5. Respects Undo Send grace periods and test message prerequisite
 * ============================================================================
 */
export class CampaignDispatchService {
  private readonly DEFAULT_BATCH_SIZE = parseInt(
    process.env.CAMPAIGN_BATCH_SIZE || '100',
    10
  );

  /**
   * Generates a deterministic idempotency key for a campaign recipient.
   */
  public getRecipientIdempotencyKey(campaignId: string, contactId: string): string {
    return `camp_${campaignId}_cnt_${contactId}`;
  }

  /**
   * Kicks off or advances bulk dispatch for a campaign.
   */
  public async dispatchCampaign(
    tenantId: string | Types.ObjectId,
    campaignId: string | Types.ObjectId,
    batchSize: number = this.DEFAULT_BATCH_SIZE
  ): Promise<DispatchSummary> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const campaignObjectId = new Types.ObjectId(String(campaignId));

    // 1. Load Campaign with strict tenant isolation
    const campaign = await Campaign.findOne({
      _id: campaignObjectId,
      tenantId: tenantObjectId,
    });

    if (!campaign) {
      throw new Error(`Campaign ${campaignId} not found for tenant`);
    }

    // 2. State verification
    const now = new Date();

    // Check Grace Period expiration
    if (campaign.status === 'UNDO_GRACE_WINDOW' || campaign.status === 'GRACE_PERIOD') {
      if (campaign.graceUntil && now.getTime() < campaign.graceUntil.getTime()) {
        const remainingSec = Math.ceil((campaign.graceUntil.getTime() - now.getTime()) / 1000);
        logger.info(`⏳ [CampaignDispatch] Campaign ${campaign._id} is in UNDO_GRACE_WINDOW (${remainingSec}s remaining). Bulk send held.`);
        return {
          campaignId: String(campaign._id),
          status: campaign.status,
          processedInRun: 0,
          queuedInRun: 0,
          excludedInRun: 0,
          completed: false,
        };
      }
      // Grace period expired -> transition to DISPATCHING
      campaign.status = 'DISPATCHING';
      campaign.dispatchStartedAt = now;
      campaign.auditTrail.push({
        event: 'CAMPAIGN_STARTED',
        timestamp: now,
        details: { triggeredAt: campaign.triggeredAt },
      });
      await campaign.save();
    }

    // Check Scheduled time
    if (campaign.status === 'SCHEDULED') {
      if (campaign.schedule?.scheduledAt && now.getTime() < campaign.schedule.scheduledAt.getTime()) {
        logger.info(`📅 [CampaignDispatch] Campaign ${campaign._id} scheduled for ${campaign.schedule.scheduledAt}. Dispatch held.`);
        return {
          campaignId: String(campaign._id),
          status: 'SCHEDULED',
          processedInRun: 0,
          queuedInRun: 0,
          excludedInRun: 0,
          completed: false,
        };
      }
      campaign.status = 'DISPATCHING';
      campaign.dispatchStartedAt = now;
      campaign.auditTrail.push({
        event: 'CAMPAIGN_STARTED',
        timestamp: now,
        details: { scheduledAt: campaign.schedule?.scheduledAt },
      });
      await campaign.save();
    }

    if (campaign.status !== 'DISPATCHING') {
      throw new Error(`Campaign cannot be dispatched in status "${campaign.status}"`);
    }

    // 3. Mandatory test check
    if (campaign.testStatus !== 'SUCCESS') {
      throw new Error('Mandatory test message has not been completed successfully.');
    }

    // 4. Load approved template
    const template = await Template.findOne({
      _id: campaign.templateId,
      tenantId: tenantObjectId,
    });

    if (!template || template.status !== 'APPROVED') {
      throw new Error('Campaign template is missing or not approved.');
    }

    const isMarketing = (template.category || 'MARKETING').toUpperCase() === 'MARKETING';

    let processedInRun = 0;
    let queuedInRun = 0;
    let excludedInRun = 0;
    let currentCursor = campaign.cursor?.lastProcessedContactId;
    let isComplete = false;
    const seenPhones = new Set<string>();

    // 5. Cursor-based Streaming Loop
    while (true) {
      // Re-verify campaign state before every batch to catch PAUSE or CANCEL events immediately
      const freshCampaignState = await Campaign.findById(campaignObjectId).select('status');
      if (!freshCampaignState || freshCampaignState.status !== 'DISPATCHING') {
        logger.info(`🛑 [CampaignDispatch] Campaign state changed to "${freshCampaignState?.status}". Halting dispatch loop.`, {
          campaignId: String(campaignObjectId),
        });
        break;
      }

      // Fetch batch via indexed _id cursor
      const { contacts, nextCursor, hasMore } = await campaignAudienceService.fetchBatch(
        tenantObjectId,
        campaign.audience,
        currentCursor,
        batchSize
      );

      if (contacts.length === 0) {
        isComplete = true;
        break;
      }

      // Process batch
      for (const contact of contacts) {
        processedInRun++;
        const contactIdStr = String(contact._id);
        const idempotencyKey = this.getRecipientIdempotencyKey(
          String(campaign._id),
          contactIdStr
        );

        // A. Check Opt-Out Compliance
        if (contact.optedOut) {
          excludedInRun++;
          await CampaignRecipient.findOneAndUpdate(
            { tenantId: tenantObjectId, campaignId: campaign._id, contactId: contact._id },
            {
              tenantId: tenantObjectId,
              campaignId: campaign._id,
              contactId: contact._id,
              whatsappNumberId: campaign.whatsappNumberId,
              phone: contact.phone,
              status: 'EXCLUDED',
              reasonCode: 'OPTED_OUT',
              reason: 'Contact is opted out of WhatsApp messaging',
              idempotencyKey,
            },
            { upsert: true, returnDocument: 'after' }
          );
          await Campaign.findByIdAndUpdate(campaignObjectId, {
            $inc: { 'counters.excluded': 1, excludedCount: 1 },
          });
          continue;
        }

        // B. Check Marketing Consent
        if (isMarketing && !contact.marketingConsent) {
          excludedInRun++;
          await CampaignRecipient.findOneAndUpdate(
            { tenantId: tenantObjectId, campaignId: campaign._id, contactId: contact._id },
            {
              tenantId: tenantObjectId,
              campaignId: campaign._id,
              contactId: contact._id,
              whatsappNumberId: campaign.whatsappNumberId,
              phone: contact.phone,
              status: 'EXCLUDED',
              reasonCode: 'MISSING_CONSENT',
              reason: 'Contact lacks explicit marketing consent',
              idempotencyKey,
            },
            { upsert: true, returnDocument: 'after' }
          );
          await Campaign.findByIdAndUpdate(campaignObjectId, {
            $inc: { 'counters.excluded': 1, excludedCount: 1 },
          });
          continue;
        }

        // C. Check Phone validity & Canonical Deduplication
        const cleanPhone = contactDeduplicationService.normalizePhone(contact.phone);
        if (!cleanPhone || cleanPhone.length < 8) {
          excludedInRun++;
          await CampaignRecipient.findOneAndUpdate(
            { tenantId: tenantObjectId, campaignId: campaign._id, contactId: contact._id },
            {
              tenantId: tenantObjectId,
              campaignId: campaign._id,
              contactId: contact._id,
              whatsappNumberId: campaign.whatsappNumberId,
              phone: contact.phone,
              status: 'EXCLUDED',
              reasonCode: 'INVALID_PHONE',
              reason: 'Malformed or missing phone number',
              idempotencyKey,
            },
            { upsert: true, returnDocument: 'after' }
          );
          await Campaign.findByIdAndUpdate(campaignObjectId, {
            $inc: { 'counters.excluded': 1, excludedCount: 1 },
          });
          continue;
        }

        // Canonical Phone Deduplication within audience
        if (seenPhones.has(cleanPhone)) {
          excludedInRun++;
          await CampaignRecipient.findOneAndUpdate(
            { tenantId: tenantObjectId, campaignId: campaign._id, contactId: contact._id },
            {
              tenantId: tenantObjectId,
              campaignId: campaign._id,
              contactId: contact._id,
              whatsappNumberId: campaign.whatsappNumberId,
              phone: contact.phone,
              status: 'EXCLUDED',
              reasonCode: 'DUPLICATE_PHONE',
              reason: 'Duplicate canonical phone number in audience',
              idempotencyKey,
            },
            { upsert: true, returnDocument: 'after' }
          );
          await Campaign.findByIdAndUpdate(campaignObjectId, {
            $inc: { 'counters.excluded': 1, excludedCount: 1 },
          });
          continue;
        }
        seenPhones.add(cleanPhone);

        // D. Create / Update CampaignRecipient in QUEUED state
        const recipientDoc = await CampaignRecipient.findOneAndUpdate(
          { tenantId: tenantObjectId, campaignId: campaign._id, contactId: contact._id },
          {
            tenantId: tenantObjectId,
            campaignId: campaign._id,
            contactId: contact._id,
            whatsappNumberId: campaign.whatsappNumberId,
            phone: contact.phone,
            status: 'QUEUED',
            queuedAt: new Date(),
            idempotencyKey,
          },
          { upsert: true, returnDocument: 'after' }
        );

        // E. Enqueue Outbound Send Job via centralized OutboundQueueService
        try {
          const queueResult = await outboundQueueService.enqueueTemplate({
            tenantId: tenantObjectId,
            whatsappNumberId: campaign.whatsappNumberId,
            to: contact.phone,
            templateId: campaign.templateId,
            templateName: campaign.templateName,
            language: campaign.language,
            parameters: campaign.templateParameters,
            contactId: contact._id,
            category: template.category || 'MARKETING',
            idempotencyKey,
            attemptContext: {
              source: 'CAMPAIGN',
              campaignId: String(campaign._id),
              queuedAt: new Date().toISOString(),
            },
          });

          await CampaignRecipient.findByIdAndUpdate(recipientDoc._id, {
            $set: { outboundJobId: queueResult.jobId },
          });

          queuedInRun++;
          await Campaign.findByIdAndUpdate(campaignObjectId, {
            $inc: { 'counters.queued': 1, queuedCount: 1 },
          });
        } catch (enqueueErr: any) {
          logger.error(`❌ [CampaignDispatch] Failed to enqueue recipient ${contact._id}:`, enqueueErr.message);
          await CampaignRecipient.findByIdAndUpdate(recipientDoc._id, {
            $set: {
              status: 'FAILED',
              failedAt: new Date(),
              reason: enqueueErr.message,
            },
          });
          await Campaign.findByIdAndUpdate(campaignObjectId, {
            $inc: { 'counters.failed': 1, failedCount: 1 },
          });
        }
      }

      // Update campaign cursor
      currentCursor = nextCursor;
      await Campaign.findByIdAndUpdate(campaignObjectId, {
        $set: {
          'cursor.lastProcessedContactId': nextCursor,
        },
        $inc: {
          'cursor.batchesProcessed': 1,
        },
      });

      if (!hasMore) {
        isComplete = true;
        break;
      }
    }

    // 6. Complete campaign if all recipients have been streamed
    if (isComplete) {
      const completionTime = new Date();
      await Campaign.findByIdAndUpdate(campaignObjectId, {
        $set: {
          status: 'COMPLETED',
          completedAt: completionTime,
        },
        $push: {
          auditTrail: {
            event: 'CAMPAIGN_COMPLETED',
            timestamp: completionTime,
            details: {
              processedInRun,
              queuedInRun,
              excludedInRun,
            },
          },
        },
      });
      logger.info(`🎉 [CampaignDispatch] Campaign ${campaignObjectId} completed successfully.`);
    }

    return {
      campaignId: String(campaignObjectId),
      status: isComplete ? 'COMPLETED' : 'DISPATCHING',
      processedInRun,
      queuedInRun,
      excludedInRun,
      completed: isComplete,
    };
  }
}

export const campaignDispatchService = new CampaignDispatchService();
