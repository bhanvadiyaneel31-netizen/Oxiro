import { Types, ClientSession } from 'mongoose';
import {
  Response,
  IResponse,
  ResponseIntent,
  ResponseSentiment,
  CampaignRecipient,
  Campaign,
  IContact,
  IConversation,
  IMessage,
} from '../../models';
import { inboxEventsService } from '../inbox/inboxEvents.service';
import { logger } from '../../utils/logger';

export interface ProcessInboundResponseParams {
  tenantId: Types.ObjectId | string;
  contact: IContact;
  conversation: IConversation;
  messageDoc: IMessage;
  rawMessage?: any;
  session?: ClientSession;
}

export class ResponseCorrelationService {
  /**
   * Classifies user intent from raw text body
   */
  public classifyIntent(text?: string): ResponseIntent {
    if (!text || typeof text !== 'string') return 'GENERAL';
    const lower = text.toLowerCase().trim();

    // 1. Opt-out intent
    if (['stop', 'cancel', 'unsubscribe', 'optout', 'opt out', 'quit'].some((kw) => lower.includes(kw))) {
      return 'OPT_OUT';
    }

    // 2. Support intent
    if (['help', 'issue', 'problem', 'broken', 'refund', 'complaint', 'support', 'agent', 'executive'].some((kw) => lower.includes(kw))) {
      return 'SUPPORT';
    }

    // 3. Not interested intent
    if (['no', 'not interested', 'no thanks', 'wrong number', 'never', 'do not contact'].some((kw) => lower.includes(kw))) {
      return 'NOT_INTERESTED';
    }

    // 4. Interested intent
    if (
      ['interested', 'yes', 'quote', 'pricing', 'price', 'cost', 'buy', 'order', 'demo', 'call me', 'details', 'tell me more'].some(
        (kw) => lower.includes(kw)
      )
    ) {
      return 'INTERESTED';
    }

    // 5. Question intent
    if (lower.includes('?') || ['how', 'what', 'when', 'where', 'why', 'who'].some((kw) => lower.startsWith(kw))) {
      return 'QUESTION';
    }

    return 'GENERAL';
  }

  /**
   * Classifies user sentiment from raw text body
   */
  public classifySentiment(text?: string): ResponseSentiment {
    if (!text || typeof text !== 'string') return 'NEUTRAL';
    const lower = text.toLowerCase().trim();

    if (['great', 'thanks', 'thank you', 'awesome', 'good', 'perfect', 'excellent', 'love', 'yes'].some((kw) => lower.includes(kw))) {
      return 'POSITIVE';
    }

    if (['bad', 'worst', 'terrible', 'stop', 'angry', 'hate', 'fraud', 'useless', 'disappointed'].some((kw) => lower.includes(kw))) {
      return 'NEGATIVE';
    }

    if (lower.includes('?')) {
      return 'QUESTION';
    }

    return 'NEUTRAL';
  }

  /**
   * Correlates an incoming WhatsApp message with recent campaigns and registers
   * an authoritative Response document with real-time SSE notification.
   */
  public async processInboundResponse(params: ProcessInboundResponseParams): Promise<IResponse | null> {
    const { tenantId, contact, conversation, messageDoc, session } = params;
    const tenantObjectId = typeof tenantId === 'string' ? new Types.ObjectId(tenantId) : tenantId;
    const messageDate = messageDoc.createdAt || new Date();
    const textBody = messageDoc.content?.text || messageDoc.content?.caption || '[Media/Interactive Message]';

    const intent = this.classifyIntent(textBody);
    const sentiment = this.classifySentiment(textBody);

    // 1. Look up recent campaign recipient for this contact
    // Attribution window: recipient received/read a campaign message in the past 7 days
    const attributionCutoff = new Date(messageDate.getTime() - 7 * 24 * 60 * 60 * 1000);

    const recentRecipient = await CampaignRecipient.findOne(
      {
        tenantId: tenantObjectId,
        contactId: contact._id,
        status: { $in: ['SENT', 'DELIVERED', 'READ'] },
        sentAt: { $gte: attributionCutoff },
      },
      null,
      session ? { session } : {}
    ).sort({ sentAt: -1 });

    let campaignId: Types.ObjectId | null = null;
    let campaignRecipientId: Types.ObjectId | null = null;
    let campaignName: string | undefined = undefined;

    if (recentRecipient) {
      campaignId = recentRecipient.campaignId;
      campaignRecipientId = recentRecipient._id;

      // Fetch campaign name
      const campaignDoc = await Campaign.findOne(
        { _id: recentRecipient.campaignId, tenantId: tenantObjectId },
        { name: 1 },
        session ? { session } : {}
      );
      if (campaignDoc) {
        campaignName = campaignDoc.name;
      }

      // Mark CampaignRecipient as REPLIED and record repliedAt
      await CampaignRecipient.updateOne(
        { _id: recentRecipient._id, tenantId: tenantObjectId },
        {
          $set: {
            status: 'REPLIED',
            repliedAt: messageDate,
          },
        },
        session ? { session } : {}
      );

      // Atomically increment Campaign replied counter if not already incremented
      if (!recentRecipient.countersIncremented?.replied) {
        await Campaign.updateOne(
          { _id: recentRecipient.campaignId, tenantId: tenantObjectId },
          { $inc: { 'counters.replied': 1 } },
          session ? { session } : {}
        );

        await CampaignRecipient.updateOne(
          { _id: recentRecipient._id, tenantId: tenantObjectId },
          { $set: { 'countersIncremented.replied': true } },
          session ? { session } : {}
        );

        logger.info(
          `📊 [CampaignAnalytics] Inbound reply attributed to Campaign ${recentRecipient.campaignId} (Recipient ${recentRecipient._id})`
        );
      }
    }

    // 2. Idempotently create or update Response document
    let responseDoc: IResponse | null = await Response.findOne(
      {
        tenantId: tenantObjectId,
        messageId: messageDoc._id,
      },
      null,
      session ? { session } : {}
    );

    if (!responseDoc) {
      try {
        const newResponse = new Response({
          tenantId: tenantObjectId,
          contactId: contact._id,
          conversationId: conversation._id,
          messageId: messageDoc._id,
          providerMessageId: messageDoc.provider?.messageId,
          campaignId,
          campaignRecipientId,
          campaignName,
          contactPhone: contact.phone,
          contactName: contact.name,
          responseText: textBody,
          receivedAt: messageDate,
          sentiment,
          intent,
          status: 'NEW',
          assignedAgentId: conversation.assignedAgentId || null,
        });

        await newResponse.save(session ? { session } : {});
        responseDoc = newResponse;

        logger.info(
          `📥 [ResponseService] Recorded inbound customer response: ID ${newResponse._id} (Intent: ${intent}, Campaign: ${
            campaignName || 'Organic'
          })`
        );
      } catch (insertErr: any) {
        if (insertErr?.code === 11000) {
          responseDoc = await Response.findOne(
            { tenantId: tenantObjectId, messageId: messageDoc._id },
            null,
            session ? { session } : {}
          );
        } else {
          throw insertErr;
        }
      }
    }

    // 3. Emit real-time SSE event for dashboard and response lists
    if (responseDoc) {
      inboxEventsService.emitToTenant(tenantObjectId, 'response.received', {
        responseId: responseDoc._id.toString(),
        contactId: contact._id.toString(),
        conversationId: conversation._id.toString(),
        campaignId: campaignId ? campaignId.toString() : null,
        campaignName,
        contactPhone: contact.phone,
        contactName: contact.name,
        responseText: textBody,
        intent,
        sentiment,
        status: responseDoc.status,
        receivedAt: responseDoc.receivedAt,
      });
    }

    return responseDoc;
  }
}

export const responseCorrelationService = new ResponseCorrelationService();
