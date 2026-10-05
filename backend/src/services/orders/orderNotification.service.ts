import { Types } from 'mongoose';
import { IOrder } from '../../models/Order';
import { Contact } from '../../models/Contact';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import { Template } from '../../models/Template';
import { whatsappOutboundService } from '../outbound/whatsappOutbound.service';
import { logger } from '../../utils/logger';
import { fromMinorUnits } from './orderMoney.service';

export type OrderNotificationEvent =
  | 'ORDER_CONFIRMED'
  | 'PAYMENT_RECEIVED'
  | 'ORDER_SHIPPED'
  | 'ORDER_DELIVERED'
  | 'ORDER_CANCELLED'
  | 'PAYMENT_FAILED';

export interface SendOrderNotificationResult {
  sent: boolean;
  reason?: string;         // business-language reason when not sent
  messageId?: string;
}

export interface OrderNotificationOptions {
  order: IOrder;
  event: OrderNotificationEvent;
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  templateId?: string | Types.ObjectId;  // approved template to use
  templateParameters?: string[];
  actor?: string;
}

/**
 * ============================================================================
 * ORDER NOTIFICATION SERVICE
 * ============================================================================
 * Routes all WhatsApp order notifications through the existing Oxiro
 * Outbound Gateway — NEVER calls Meta directly.
 *
 * Architecture:
 *   Order Event
 *     → OrderNotificationService
 *       → WhatsAppOutboundService (existing gateway)
 *         → OutboundEligibilityService (24h window, opt-out)
 *           → ConversationHandoffService.assertBotCanSend
 *             → OutboundRateLimiterService (Redis)
 *               → WhatsAppCloudApiService
 *                 → Meta Graph API
 *                   → MongoDB Message persistence
 *
 * Compliance guarantees preserved:
 * - 24-hour customer service window
 * - Opt-out / consent checks
 * - Rate limiting
 * - Approved templates only (outside 24h window)
 * - Tenant isolation
 *
 * NOTE: Order creation and notification delivery are INDEPENDENT concerns.
 * A notification failure NEVER rolls back a successfully created order.
 * ============================================================================
 */
export class OrderNotificationService {

  /**
   * Sends a WhatsApp notification about an order event.
   *
   * Business-language reasons are returned when notification is not sent:
   * - "Customer has opted out of WhatsApp messages."
   * - "WhatsApp notification will be sent when the customer is eligible."
   * - "This notification requires an approved WhatsApp message template."
   * - "Message is queued and will be sent safely."
   *
   * Returns { sent: false, reason: '...' } instead of throwing — order state is unaffected.
   */
  public async notify(opts: OrderNotificationOptions): Promise<SendOrderNotificationResult> {
    const tenantObjectId = new Types.ObjectId(String(opts.tenantId));

    try {
      // 1. Load contact to get phone number
      const contact = await Contact.findOne({
        _id: opts.order.contactId,
        tenantId: tenantObjectId,
      });

      if (!contact) {
        return { sent: false, reason: 'Customer contact not found.' };
      }

      // 2. Early opt-out check (business-language response)
      if (contact.optedOut) {
        logger.info('[OrderNotification] Contact opted out — notification suppressed', {
          tenantId: String(tenantObjectId),
          orderId: String(opts.order._id),
          event: opts.event,
        });
        return {
          sent: false,
          reason: 'Customer has opted out of WhatsApp messages.',
        };
      }

      // 3. Verify WhatsApp number belongs to this tenant
      const whatsappNumber = await WhatsAppNumber.findOne({
        _id: new Types.ObjectId(String(opts.whatsappNumberId)),
        tenantId: tenantObjectId,
        status: 'ACTIVE',
      });

      if (!whatsappNumber) {
        return { sent: false, reason: 'No active WhatsApp number found for this tenant.' };
      }

      // 4. Require an approved template
      if (!opts.templateId) {
        return {
          sent: false,
          reason: 'This notification requires an approved WhatsApp message template.',
        };
      }

      const template = await Template.findOne({
        _id: new Types.ObjectId(String(opts.templateId)),
        tenantId: tenantObjectId,
        status: 'APPROVED',
      });

      if (!template) {
        return {
          sent: false,
          reason: 'The specified template is not approved or does not belong to this tenant.',
        };
      }

      // 5. Build idempotency key for this specific notification
      const idempotencyKey = `order-notify-${String(opts.order._id)}-${opts.event}`;

      // 6. Route through the EXISTING outbound gateway (no direct Meta calls here)
      const result = await whatsappOutboundService.sendTemplateMessage({
        tenantId: String(tenantObjectId),
        whatsappNumberId: String(opts.whatsappNumberId),
        to: contact.phone,
        templateId: String(opts.templateId),
        templateName: template.name,
        language: template.language || 'en_US',
        parameters: opts.templateParameters,
        source: 'AUTOMATION',
        idempotencyKey,
      });

      logger.info('[OrderNotification] Notification queued via outbound gateway', {
        tenantId: String(tenantObjectId),
        orderId: String(opts.order._id),
        event: opts.event,
        messageId: result?.messageId,
      });

      return {
        sent: true,
        reason: 'Message is queued and will be sent safely.',
        messageId: result?.messageId,
      };

    } catch (err: any) {
      const errMsg: string = err?.message || 'Unknown error';

      // Map compliance errors to business-friendly messages
      let reason = 'WhatsApp notification could not be sent at this time.';

      if (errMsg.includes('opted out') || errMsg.includes('OPT_OUT')) {
        reason = 'Customer has opted out of WhatsApp messages.';
      } else if (errMsg.includes('24') || errMsg.includes('window') || errMsg.includes('WINDOW_CLOSED')) {
        reason = 'WhatsApp notification will be sent when the customer is eligible.';
      } else if (errMsg.includes('rate') || errMsg.includes('RATE_LIMIT')) {
        reason = 'Message is queued and will be sent safely.';
      } else if (errMsg.includes('template') || errMsg.includes('TEMPLATE')) {
        reason = 'This notification requires an approved WhatsApp message template.';
      } else if (errMsg.includes('BOT_PAUSED')) {
        reason = 'A human agent is currently handling this conversation.';
      }

      logger.warn('[OrderNotification] Notification not sent — compliance or error', {
        tenantId: String(opts.tenantId),
        orderId: String(opts.order._id),
        event: opts.event,
        reason,
        error: errMsg,
      });

      return { sent: false, reason };
    }
  }

  /**
   * Convenience: format order details into template parameters for common events.
   * Returns string array suitable for template {{1}}, {{2}}, etc.
   */
  public buildParameters(order: IOrder, event: OrderNotificationEvent): string[] {
    const totalDisplay = fromMinorUnits(order.total, order.currency);
    const currency = order.currency;

    switch (event) {
      case 'ORDER_CONFIRMED':
        return [order.orderNumber, `${currency} ${totalDisplay}`];
      case 'PAYMENT_RECEIVED':
        return [order.orderNumber, `${currency} ${totalDisplay}`];
      case 'ORDER_SHIPPED':
        return [order.orderNumber];
      case 'ORDER_DELIVERED':
        return [order.orderNumber];
      case 'ORDER_CANCELLED':
        return [order.orderNumber];
      case 'PAYMENT_FAILED':
        return [order.orderNumber, `${currency} ${totalDisplay}`];
      default:
        return [order.orderNumber];
    }
  }
}

export const orderNotificationService = new OrderNotificationService();
