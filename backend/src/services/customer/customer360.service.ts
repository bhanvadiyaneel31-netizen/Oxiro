import { Types } from 'mongoose';
import { Contact } from '../../models/Contact';
import { Conversation } from '../../models/Conversation';
import { Message } from '../../models/Message';
import { Order } from '../../models/Order';
import { Campaign } from '../../models/Campaign';
import { CampaignRecipient } from '../../models/CampaignRecipient';
import { Agent } from '../../models/Agent';
import { fromMinorUnits } from '../orders/orderMoney.service';
import { logger } from '../../utils/logger';

// ─── Status Types ─────────────────────────────────────────────────────────────

export type CustomerWhatsAppStatus =
  | 'SAFE_TO_CONTACT'
  | 'MESSAGES_BLOCKED'
  | 'PERMISSION_NOT_RECORDED'
  | 'WINDOW_OPEN'
  | 'APPROVED_MESSAGE_REQUIRED';

export type TimelineEventType =
  | 'INBOUND_MESSAGE'
  | 'OUTBOUND_MESSAGE'
  | 'ORDER_CREATED'
  | 'ORDER_CONFIRMED'
  | 'PAYMENT_RECEIVED'
  | 'ORDER_SHIPPED'
  | 'ORDER_DELIVERED'
  | 'ORDER_CANCELLED'
  | 'CAMPAIGN_SENT'
  | 'CAMPAIGN_DELIVERED'
  | 'CAMPAIGN_READ'
  | 'CAMPAIGN_FAILED'
  | 'AGENT_ASSIGNED'
  | 'AGENT_CHANGED'
  | 'CONVERSATION_RESOLVED'
  | 'CONVERSATION_REOPENED'
  | 'CONSENT_GRANTED'
  | 'OPT_OUT'
  | 'RE_OPT_IN';

export interface CustomerTimelineEvent {
  id: string;
  type: TimelineEventType;
  timestamp: Date;
  title: string;
  description: string;
  source: 'MESSAGE' | 'ORDER' | 'CAMPAIGN' | 'CONVERSATION' | 'CONSENT';
  sourceId: string;
  metadata?: Record<string, unknown>;
}

export interface CustomerTimelineResponse {
  contactId: string;
  events: CustomerTimelineEvent[];
  nextCursor: string | null;
  hasMore: boolean;
  totalReturned: number;
}

export interface Customer360Profile {
  contact: {
    id: string;
    name?: string;
    phone: string;
    email?: string;
    stage: string;
    status?: string;
    expectedBusiness?: number;
    customFields?: Record<string, any>;
    tags: string[];
    createdAt: Date;
    lastInteractionAt?: Date | null;
  };
  summary: {
    totalOrders: number;
    paidOrders: number;
    totalSpent: number;
    totalSpentDisplay: string;
    averageOrderValue: number;
    averageOrderValueDisplay: string;
    totalConversations: number;
    openConversations: number;
    unreadMessages: number;
  };
  whatsapp: {
    status: CustomerWhatsAppStatus;
    statusLabel: string;
    conversationWindowOpen: boolean;
    windowExpiresAt?: Date | null;
    windowStatusLabel: string;
    canSendFreeForm: boolean;
  };
  orders: {
    total: number;
    paidCount: number;
    latest?: {
      id: string;
      orderNumber: string;
      total: number;
      totalDisplay: string;
      currency: string;
      status: string;
      statusLabel: string;
      paymentStatus: string;
      paymentStatusLabel: string;
      createdAt: Date;
    } | null;
    recent: Array<{
      id: string;
      orderNumber: string;
      total: number;
      totalDisplay: string;
      currency: string;
      status: string;
      paymentStatus: string;
      createdAt: Date;
    }>;
  };
  compliance: {
    optedOut: boolean;
    status: CustomerWhatsAppStatus;
    statusLabel: string;
    optOutAt?: Date | null;
    optOutSource?: string | null;
    consentSource?: string | null;
    consentTimestamp?: Date | null;
    marketingConsent: boolean;
    utilityConsent: boolean;
    authenticationConsent: boolean;
  };
  campaigns: {
    totalReceived: number;
    latest?: {
      campaignId: string;
      campaignName: string;
      status: string;
      sentAt?: Date | null;
    } | null;
  };
  assignedAgent?: {
    id: string;
    name: string;
    email?: string;
    isOnline: boolean;
  } | null;
  recentActivity: CustomerTimelineEvent[];
}

export interface TimelineQueryOptions {
  limit?: number;
  cursor?: string; // ISO date string
}

// ─── Currency Helpers ─────────────────────────────────────────────────────────

function formatMoneyDisplay(minorUnits: number, currency = 'INR'): string {
  const symbolMap: Record<string, string> = {
    INR: '₹',
    USD: '$',
    EUR: '€',
    GBP: '£',
    AED: 'AED ',
    SAR: 'SAR ',
  };
  const symbol = symbolMap[currency.toUpperCase()] || `${currency.toUpperCase()} `;
  const formattedDecimal = fromMinorUnits(minorUnits, currency);
  return `${symbol}${formattedDecimal}`;
}

// ─── Status Label Helpers ─────────────────────────────────────────────────────

function formatOrderStatusLabel(status: string): string {
  switch (status) {
    case 'PENDING':    return 'Pending';
    case 'CONFIRMED':  return 'Confirmed';
    case 'PROCESSING': return 'Processing';
    case 'SHIPPED':    return 'Shipped';
    case 'DELIVERED':  return 'Delivered';
    case 'CANCELLED':  return 'Cancelled';
    default:           return status;
  }
}

function formatPaymentStatusLabel(status: string): string {
  switch (status) {
    case 'PENDING':        return 'Pending';
    case 'PAID':           return 'Paid';
    case 'FAILED':         return 'Failed';
    case 'REFUNDED':       return 'Refunded';
    case 'PARTIALLY_PAID': return 'Partially Paid';
    default:               return status;
  }
}

// ─── Customer 360 Service ─────────────────────────────────────────────────────

export class Customer360Service {

  /**
   * Fetches the unified Customer 360 profile for a contact.
   * Strictly tenant-scoped.
   */
  public async getProfile(
    tenantId: string | Types.ObjectId,
    contactId: string | Types.ObjectId
  ): Promise<Customer360Profile> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const contactObjectId = new Types.ObjectId(String(contactId));

    // 1. Fetch Contact
    const contact = await Contact.findOne({
      _id: contactObjectId,
      tenantId: tenantObjectId,
    });

    if (!contact) {
      throw new Error('Contact not found for this tenant');
    }

    // 2. Fetch Conversations, Orders, Campaigns in parallel bounded queries
    const [
      conversations,
      totalConversations,
      orders,
      orderAgg,
      recipients,
      totalCampaignsReceived,
      recentTimeline,
    ] = await Promise.all([
      // Conversations (up to 10 newest)
      Conversation.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
      })
        .sort({ lastMessageAt: -1, createdAt: -1 })
        .limit(10),

      // Total conversations count
      Conversation.countDocuments({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
      }),

      // Orders (up to 5 recent)
      Order.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
      })
        .sort({ createdAt: -1 })
        .limit(5),

      // Order aggregation: total count, paid count, total spend
      Order.aggregate([
        {
          $match: {
            tenantId: tenantObjectId,
            contactId: contactObjectId,
          },
        },
        {
          $facet: {
            total: [{ $count: 'count' }],
            paid: [
              { $match: { paymentStatus: 'PAID' } },
              { $group: { _id: null, sum: { $sum: '$total' }, count: { $sum: 1 } } },
            ],
          },
        },
      ]),

      // Campaign Recipients (up to 5 recent)
      CampaignRecipient.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
      })
        .sort({ createdAt: -1 })
        .limit(5),

      // Total campaign messages received
      CampaignRecipient.countDocuments({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
        status: { $in: ['SENT', 'DELIVERED', 'READ', 'REPLIED'] },
      }),

      // Recent Activity (top 5 timeline events)
      this.getTimeline(tenantObjectId, contactObjectId, { limit: 5 }),
    ]);

    // ─── Process Conversations ─────────────────────────────────────────────
    const openConversations = conversations.filter((c) => c.status === 'OPEN').length;
    const unreadMessages = conversations.reduce((acc, c) => acc + (c.unreadCount || 0), 0);
    const latestConv = conversations[0] || null;

    // Check active conversation window
    const now = new Date();
    const windowUntil =
      latestConv?.serviceWindowExpiresAt ||
      latestConv?.conversationWindowUntil ||
      contact.serviceWindowExpiresAt ||
      contact.conversationWindowUntil;
    const isWindowActive = windowUntil ? new Date(windowUntil) > now : false;

    // Resolve assigned agent if present
    let assignedAgentInfo: Customer360Profile['assignedAgent'] = null;
    if (latestConv?.assignedAgentId) {
      const agent = await Agent.findOne({
        _id: latestConv.assignedAgentId,
        tenantId: tenantObjectId,
      });
      if (agent) {
        assignedAgentInfo = {
          id: String(agent._id),
          name: agent.displayName || agent.email || 'Agent',
          email: agent.email,
          isOnline: Boolean(agent.isOnline),
        };
      }
    }

    // ─── Process Orders ────────────────────────────────────────────────────
    const totalOrderCount = orderAgg[0]?.total?.[0]?.count || 0;
    const paidOrderCount = orderAgg[0]?.paid?.[0]?.count || 0;
    const totalSpentMinorUnits = orderAgg[0]?.paid?.[0]?.sum || 0;
    const aovMinorUnits = paidOrderCount > 0
      ? Math.round(totalSpentMinorUnits / paidOrderCount)
      : 0;

    const latestOrderDoc = orders[0] || null;
    const defaultCurrency = latestOrderDoc?.currency || 'INR';

    const latestOrderInfo = latestOrderDoc
      ? {
          id: String(latestOrderDoc._id),
          orderNumber: latestOrderDoc.orderNumber,
          total: latestOrderDoc.total,
          totalDisplay: formatMoneyDisplay(latestOrderDoc.total, latestOrderDoc.currency),
          currency: latestOrderDoc.currency,
          status: latestOrderDoc.status,
          statusLabel: formatOrderStatusLabel(latestOrderDoc.status),
          paymentStatus: latestOrderDoc.paymentStatus,
          paymentStatusLabel: formatPaymentStatusLabel(latestOrderDoc.paymentStatus),
          createdAt: latestOrderDoc.createdAt,
        }
      : null;

    const recentOrdersInfo = orders.map((o) => ({
      id: String(o._id),
      orderNumber: o.orderNumber,
      total: o.total,
      totalDisplay: formatMoneyDisplay(o.total, o.currency),
      currency: o.currency,
      status: o.status,
      paymentStatus: o.paymentStatus,
      createdAt: o.createdAt,
    }));

    // ─── Process Campaigns ─────────────────────────────────────────────────
    let latestCampaignInfo: Customer360Profile['campaigns']['latest'] = null;
    if (recipients.length > 0) {
      const topRecipient = recipients[0];
      const camp = await Campaign.findOne({
        _id: topRecipient.campaignId,
        tenantId: tenantObjectId,
      });
      latestCampaignInfo = {
        campaignId: String(topRecipient.campaignId),
        campaignName: camp?.name || 'Campaign',
        status: topRecipient.status,
        sentAt: topRecipient.sentAt || topRecipient.createdAt,
      };
    }

    // ─── Derive WhatsApp & Compliance Status ───────────────────────────────
    let whatsappStatus: CustomerWhatsAppStatus = 'SAFE_TO_CONTACT';
    let statusLabel = 'Can receive messages';
    let windowStatusLabel = 'Approved WhatsApp template required';

    if (contact.optedOut) {
      whatsappStatus = 'MESSAGES_BLOCKED';
      statusLabel = 'WhatsApp messages blocked';
      windowStatusLabel = 'Customer has opted out of WhatsApp messages';
    } else if (isWindowActive) {
      whatsappStatus = 'WINDOW_OPEN';
      statusLabel = 'Reply window active (free-form messaging allowed)';
      const timeStr = new Date(windowUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      windowStatusLabel = `Reply available until ${timeStr}`;
    } else if (!contact.consent?.source || contact.consent.source === 'NONE' || contact.consent.source === 'UNKNOWN') {
      whatsappStatus = 'PERMISSION_NOT_RECORDED';
      statusLabel = 'Permission not recorded';
      windowStatusLabel = 'No initial consent recorded. Template required';
    } else if (contact.marketingConsent || contact.utilityConsent) {
      whatsappStatus = 'APPROVED_MESSAGE_REQUIRED';
      statusLabel = 'Approved WhatsApp template required';
      windowStatusLabel = 'Conversation window closed. Approved template required';
    }

    // ─── Assemble Unified Customer 360 ─────────────────────────────────────
    return {
      contact: {
        id: String(contact._id),
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        stage: contact.stage,
        status: contact.status || (contact.optedOut ? 'OPTED_OUT' : 'ACTIVE'),
        expectedBusiness: contact.expectedBusiness ?? 0,
        customFields: contact.customFields || {},
        tags: contact.tags || [],
        createdAt: contact.createdAt,
        lastInteractionAt: contact.lastActivityAt || contact.lastInboundAt || contact.updatedAt,
      },
      summary: {
        totalOrders: totalOrderCount,
        paidOrders: paidOrderCount,
        totalSpent: totalSpentMinorUnits,
        totalSpentDisplay: formatMoneyDisplay(totalSpentMinorUnits, defaultCurrency),
        averageOrderValue: aovMinorUnits,
        averageOrderValueDisplay: formatMoneyDisplay(aovMinorUnits, defaultCurrency),
        totalConversations,
        openConversations,
        unreadMessages,
      },
      whatsapp: {
        status: whatsappStatus,
        statusLabel,
        conversationWindowOpen: isWindowActive,
        windowExpiresAt: windowUntil || null,
        windowStatusLabel,
        canSendFreeForm: isWindowActive && !contact.optedOut,
      },
      orders: {
        total: totalOrderCount,
        paidCount: paidOrderCount,
        latest: latestOrderInfo,
        recent: recentOrdersInfo,
      },
      compliance: {
        optedOut: Boolean(contact.optedOut),
        status: whatsappStatus,
        statusLabel,
        optOutAt: contact.optOutAt || null,
        optOutSource: contact.optOutSource || null,
        consentSource: contact.consent?.source || null,
        consentTimestamp: contact.consent?.timestamp || null,
        marketingConsent: Boolean(contact.marketingConsent),
        utilityConsent: Boolean(contact.utilityConsent),
        authenticationConsent: Boolean(contact.authenticationConsent),
      },
      campaigns: {
        totalReceived: totalCampaignsReceived,
        latest: latestCampaignInfo,
      },
      assignedAgent: assignedAgentInfo,
      recentActivity: recentTimeline.events,
    };
  }

  // ─── Unified Customer Timeline ──────────────────────────────────────────

  /**
   * Aggregates a chronological, unified timeline for a customer across:
   * - Inbound/Outbound Messages
   * - Order events (created, confirmed, shipped, delivered, cancelled, payment received)
   * - Campaign delivery events
   * - Consent / Opt-Out / Re-Opt-In events
   * - Conversation lifecycle events
   *
   * Fully tenant-scoped, cursor-paginated, bounded memory queries.
   */
  public async getTimeline(
    tenantId: string | Types.ObjectId,
    contactId: string | Types.ObjectId,
    options: TimelineQueryOptions = {}
  ): Promise<CustomerTimelineResponse> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const contactObjectId = new Types.ObjectId(String(contactId));

    const limit = Math.min(Math.max(1, options.limit || 20), 100);
    const cursorDate = options.cursor ? new Date(options.cursor) : null;
    const dateFilter = cursorDate ? { createdAt: { $lt: cursorDate } } : {};

    // 1. Verify Contact belongs to tenant
    const contact = await Contact.findOne({
      _id: contactObjectId,
      tenantId: tenantObjectId,
    });

    if (!contact) {
      throw new Error('Contact not found for this tenant');
    }

    // 2. Fetch bounded candidates in parallel across collections
    const [messages, orders, campaignRecipients, conversations] = await Promise.all([
      // Messages (bounded)
      Message.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
        ...dateFilter,
      })
        .sort({ createdAt: -1 })
        .limit(limit + 1),

      // Orders (bounded)
      Order.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
        ...dateFilter,
      })
        .sort({ createdAt: -1 })
        .limit(limit + 1),

      // Campaign Recipients (bounded)
      CampaignRecipient.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
        ...dateFilter,
      })
        .sort({ createdAt: -1 })
        .limit(limit + 1),

      // Conversations
      Conversation.find({
        tenantId: tenantObjectId,
        contactId: contactObjectId,
      })
        .sort({ createdAt: -1 })
        .limit(10),
    ]);

    const events: CustomerTimelineEvent[] = [];

    // ─── A. Messages ────────────────────────────────────────────────────────
    for (const msg of messages) {
      const isInbound = msg.direction === 'INBOUND';
      const textPreview = msg.content?.text
        ? msg.content.text.substring(0, 100)
        : `[${msg.type} message]`;

      events.push({
        id: `msg-${String(msg._id)}`,
        type: isInbound ? 'INBOUND_MESSAGE' : 'OUTBOUND_MESSAGE',
        timestamp: msg.createdAt,
        title: isInbound ? 'Customer replied' : 'WhatsApp message sent',
        description: textPreview,
        source: 'MESSAGE',
        sourceId: String(msg._id),
        metadata: {
          direction: msg.direction,
          type: msg.type,
          templateName: msg.content?.template?.name,
        },
      });
    }

    // ─── B. Orders & Audit Transitions ──────────────────────────────────────
    for (const ord of orders) {
      // Order Creation Event
      events.push({
        id: `ord-create-${String(ord._id)}`,
        type: 'ORDER_CREATED',
        timestamp: ord.createdAt,
        title: `Order created (${ord.orderNumber})`,
        description: `Total: ${formatMoneyDisplay(ord.total, ord.currency)} (${ord.items.length} items)`,
        source: 'ORDER',
        sourceId: String(ord._id),
        metadata: {
          orderNumber: ord.orderNumber,
          total: ord.total,
          currency: ord.currency,
          status: ord.status,
          paymentStatus: ord.paymentStatus,
        },
      });

      // Events from audit trail
      if (ord.auditTrail && Array.isArray(ord.auditTrail)) {
        for (const [idx, trail] of ord.auditTrail.entries()) {
          const trailDate = new Date(trail.timestamp);
          if (cursorDate && trailDate >= cursorDate) continue;

          if (trail.event === 'ORDER_STATUS_CHANGED') {
            let eventType: TimelineEventType | null = null;
            let title = `Order status: ${trail.newState}`;
            if (trail.newState === 'CONFIRMED')   { eventType = 'ORDER_CONFIRMED'; title = `Order confirmed (${ord.orderNumber})`; }
            if (trail.newState === 'SHIPPED')     { eventType = 'ORDER_SHIPPED';   title = `Order shipped (${ord.orderNumber})`; }
            if (trail.newState === 'DELIVERED')   { eventType = 'ORDER_DELIVERED'; title = `Order delivered (${ord.orderNumber})`; }
            if (trail.newState === 'CANCELLED')   { eventType = 'ORDER_CANCELLED'; title = `Order cancelled (${ord.orderNumber})`; }

            if (eventType) {
              events.push({
                id: `ord-audit-${String(ord._id)}-${idx}`,
                type: eventType,
                timestamp: trailDate,
                title,
                description: trail.reason || `Status updated to ${trail.newState}`,
                source: 'ORDER',
                sourceId: String(ord._id),
                metadata: {
                  orderNumber: ord.orderNumber,
                  previousState: trail.previousState,
                  newState: trail.newState,
                },
              });
            }
          } else if (trail.event === 'PAYMENT_STATUS_CHANGED' && trail.newState === 'PAID') {
            events.push({
              id: `ord-pay-${String(ord._id)}-${idx}`,
              type: 'PAYMENT_RECEIVED',
              timestamp: trailDate,
              title: `Payment received (${ord.orderNumber})`,
              description: `Amount: ${formatMoneyDisplay(ord.total, ord.currency)}`,
              source: 'ORDER',
              sourceId: String(ord._id),
              metadata: {
                orderNumber: ord.orderNumber,
                amount: ord.total,
                currency: ord.currency,
              },
            });
          }
        }
      }
    }

    // ─── C. Campaign Activity ───────────────────────────────────────────────
    for (const recipient of campaignRecipients) {
      let eventType: TimelineEventType = 'CAMPAIGN_SENT';
      let title = 'Received promotion';

      if (recipient.status === 'FAILED') {
        eventType = 'CAMPAIGN_FAILED';
        title = 'Campaign notification failed';
      } else if (recipient.status === 'DELIVERED') {
        eventType = 'CAMPAIGN_DELIVERED';
        title = 'Campaign delivered';
      } else if (recipient.status === 'SENT') {
        eventType = 'CAMPAIGN_SENT';
        title = 'Campaign sent';
      }

      events.push({
        id: `camp-${String(recipient._id)}`,
        type: eventType,
        timestamp: recipient.sentAt || recipient.createdAt,
        title,
        description: recipient.reason || `Campaign message status: ${recipient.status}`,
        source: 'CAMPAIGN',
        sourceId: String(recipient.campaignId),
        metadata: {
          recipientId: String(recipient._id),
          campaignId: String(recipient.campaignId),
          status: recipient.status,
        },
      });
    }

    // ─── D. Consent & Compliance Events ─────────────────────────────────────
    if (contact.consentHistory && Array.isArray(contact.consentHistory)) {
      for (const [idx, item] of contact.consentHistory.entries()) {
        const itemDate = new Date(item.timestamp);
        if (cursorDate && itemDate >= cursorDate) continue;

        let eventType: TimelineEventType = 'CONSENT_GRANTED';
        let title = 'WhatsApp consent recorded';

        if (item.type === 'OPT_OUT') {
          eventType = 'OPT_OUT';
          title = 'Customer opted out (STOP)';
        } else if (item.type === 'RE_OPT_IN') {
          eventType = 'RE_OPT_IN';
          title = 'Customer re-opted in (START)';
        }

        events.push({
          id: `consent-${String(contact._id)}-${idx}`,
          type: eventType,
          timestamp: itemDate,
          title,
          description: item.directive ? `Directive: ${item.directive}` : `Source: ${item.source}`,
          source: 'CONSENT',
          sourceId: String(contact._id),
          metadata: {
            consentType: item.type,
            source: item.source,
          },
        });
      }
    }

    // ─── E. Conversation Lifecycle Events ───────────────────────────────────
    for (const conv of conversations) {
      if (conv.closedAt) {
        const closedDate = new Date(conv.closedAt);
        if (!cursorDate || closedDate < cursorDate) {
          events.push({
            id: `conv-closed-${String(conv._id)}`,
            type: 'CONVERSATION_RESOLVED',
            timestamp: closedDate,
            title: 'Conversation resolved',
            description: 'Agent marked customer conversation as closed',
            source: 'CONVERSATION',
            sourceId: String(conv._id),
          });
        }
      }
    }

    // ─── Sort and Paginate ──────────────────────────────────────────────────
    events.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    const hasMore = events.length > limit;
    const paginatedEvents = events.slice(0, limit);
    const nextCursor = hasMore && paginatedEvents.length > 0
      ? paginatedEvents[paginatedEvents.length - 1].timestamp.toISOString()
      : null;

    logger.debug('[Customer360] Retrieved timeline', {
      tenantId: String(tenantObjectId),
      contactId: String(contactObjectId),
      eventsCount: paginatedEvents.length,
      hasMore,
    });

    return {
      contactId: String(contact._id),
      events: paginatedEvents,
      nextCursor,
      hasMore,
      totalReturned: paginatedEvents.length,
    };
  }
}

export const customer360Service = new Customer360Service();
