import { logger } from '../utils/logger';

/**
 * ============================================================================
 * TYPE DEFINITIONS FOR META WHATSAPP CLOUD API WEBHOOK PAYLOADS
 * ============================================================================
 */

export interface WhatsAppMetadata {
  display_phone_number: string;
  phone_number_id: string;
}

export interface WhatsAppContact {
  profile: {
    name: string;
  };
  wa_id: string;
}

export interface WhatsAppTextMessage {
  body: string;
}

export interface WhatsAppMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: WhatsAppTextMessage;
  image?: { id?: string; mime_type?: string; sha256?: string; caption?: string };
  audio?: { id?: string; mime_type?: string; sha256?: string };
  video?: { id?: string; mime_type?: string; sha256?: string; caption?: string };
  document?: { id?: string; filename?: string; mime_type?: string; sha256?: string; caption?: string };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  contacts?: unknown[];
  interactive?: {
    type: string;
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string; description?: string };
  };
  [key: string]: unknown;
}

export interface WhatsAppStatusError {
  code: number;
  title: string;
  message?: string;
  error_data?: { details: string };
}

export interface WhatsAppStatus {
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed' | string;
  timestamp: string;
  recipient_id: string;
  conversation?: {
    id: string;
    origin?: { type: string };
    expiration_timestamp?: string;
  };
  pricing?: {
    billable: boolean;
    pricing_model: string;
    category: string;
  };
  errors?: WhatsAppStatusError[];
}

export interface WhatsAppChangeValue {
  messaging_product: string;
  metadata: WhatsAppMetadata;
  contacts?: WhatsAppContact[];
  messages?: WhatsAppMessage[];
  statuses?: WhatsAppStatus[];
  [key: string]: unknown;
}

export interface WhatsAppChange {
  value: WhatsAppChangeValue;
  field: string;
}

export interface WhatsAppEntry {
  id: string; // WhatsApp Business Account ID (WABA ID)
  changes: WhatsAppChange[];
}

export interface WhatsAppWebhookPayload {
  object: string;
  entry?: WhatsAppEntry[];
  [key: string]: unknown;
}

/**
 * ============================================================================
 * IDEMPOTENCY STORE (DEVELOPMENT ONLY)
 * ============================================================================
 * In production Wababa / Oxiro, this will be replaced with Redis (e.g. SETNX with TTL)
 * or MongoDB unique indexes on the message ID to ensure zero duplicates across cluster workers.
 */
class InMemoryIdempotencyStore {
  private processedIds: Set<string> = new Set();
  private maxCapacity: number = 5000; // Prevent runaway memory usage in dev

  public has(id: string): boolean {
    return this.processedIds.has(id);
  }

  public add(id: string): void {
    if (this.processedIds.size >= this.maxCapacity) {
      // Remove oldest entries (FIFO simulation)
      const firstKey = this.processedIds.values().next().value;
      if (firstKey) this.processedIds.delete(firstKey);
    }
    this.processedIds.add(id);
  }

  public clear(): void {
    this.processedIds.clear();
  }
}

// Development-only singleton instance
const devIdempotencyStore = new InMemoryIdempotencyStore();

/**
 * ============================================================================
 * FUTURE EVENT PROCESSOR HOOKS
 * ============================================================================
 * Stubs ready for the Wababa / Oxiro SaaS architecture modules:
 * - Contact / CRM sync
 * - Conversation manager
 * - Message repository (MongoDB)
 * - Automation triggers (bot flows, opt-in/opt-out keywords)
 * - Auto-responder
 * - Quality Monitor & Delivery Tracking
 * - Immutable Audit Log
 */
export interface ParsedMessageEvent {
  wabaId: string;
  messagingProduct: string;
  displayPhoneNumber: string;
  phoneNumberId: string;
  senderWaId: string;
  senderProfileName?: string;
  messageId: string;
  timestamp: string;
  messageType: string;
  textBody?: string;
  rawMessage: WhatsAppMessage;
}

export interface ParsedStatusEvent {
  wabaId: string;
  messagingProduct: string;
  displayPhoneNumber: string;
  phoneNumberId: string;
  recipientId: string;
  messageId: string;
  status: string;
  timestamp: string;
  conversationId?: string;
  errors?: WhatsAppStatusError[];
  rawStatus: WhatsAppStatus;
}

import { whatsappWebhookProcessor } from './webhook/whatsappWebhookProcessor';
import { whatsappStatusProcessor } from './webhook/whatsappStatusProcessor';

class FutureEventProcessor {
  /**
   * Dispatches parsed incoming message to MongoDB webhook processor
   */
  public async handleIncomingMessage(event: ParsedMessageEvent): Promise<void> {
    await whatsappWebhookProcessor.processIncomingMessage(event);
  }

  /**
   * Dispatches message status update (sent/delivered/read/failed) to MongoDB status processor
   */
  public async handleStatusUpdate(status: ParsedStatusEvent): Promise<void> {
    await whatsappStatusProcessor.processMessageStatus(status);
  }
}

const futureEventProcessor = new FutureEventProcessor();

/**
 * ============================================================================
 * WHATSAPP WEBHOOK SERVICE
 * ============================================================================
 */
export class WhatsAppWebhookService {
  /**
   * Verify Meta Webhook Challenge Token
   */
  public verifyWebhookChallenge(mode?: string, token?: string, challenge?: string): string | null {
    const expectedToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;

    if (!expectedToken) {
      logger.error('WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured in environment variables.');
      return null;
    }

    if (mode === 'subscribe' && token === expectedToken) {
      logger.info('Meta WhatsApp Webhook subscription verified successfully.');
      return challenge || '';
    }

    logger.warn('Meta WhatsApp Webhook subscription verification failed. Token mismatch or invalid mode.', {
      receivedMode: mode,
      receivedTokenProvided: Boolean(token),
    });
    return null;
  }

  /**
   * Process Meta Webhook POST payload safely without throwing or crashing
   */
  public async processWebhookPayload(payload: WhatsAppWebhookPayload): Promise<void> {
    try {
      // 1. Basic structure validation
      if (!payload || typeof payload !== 'object') {
        logger.warn('Received empty or non-object webhook payload.');
        return;
      }

      if (payload.object !== 'whatsapp_business_account') {
        logger.warn(`Received webhook payload with unexpected object type: "${payload.object}". Expected "whatsapp_business_account".`);
        return;
      }

      if (!Array.isArray(payload.entry) || payload.entry.length === 0) {
        logger.info('Received webhook with no entries to process.');
        return;
      }

      // 2. Iterate through each entry in the webhook
      for (const entry of payload.entry) {
        const wabaId = entry.id || 'unknown_waba';

        if (!Array.isArray(entry.changes)) {
          continue;
        }

        for (const change of entry.changes) {
          if (change.field !== 'messages') {
            logger.info(`Ignoring non-messages field event: ${change.field}`);
            continue;
          }

          const value = change.value;
          if (!value) continue;

          const messagingProduct = value.messaging_product || 'whatsapp';
          const displayPhoneNumber = value.metadata?.display_phone_number || 'unknown';
          const phoneNumberId = value.metadata?.phone_number_id || 'unknown';

          // Extract contacts map for wa_id to profile name lookup
          const contactNameMap = new Map<string, string>();
          if (Array.isArray(value.contacts)) {
            for (const contact of value.contacts) {
              if (contact.wa_id) {
                contactNameMap.set(contact.wa_id, contact.profile?.name || '');
              }
            }
          }

          // -------------------------------------------------------------
          // Process Messages (Incoming message from customer)
          // -------------------------------------------------------------
          if (Array.isArray(value.messages)) {
            for (const msg of value.messages) {
              this.processIncomingMessage({
                wabaId,
                messagingProduct,
                displayPhoneNumber,
                phoneNumberId,
                contactNameMap,
                message: msg,
              });
            }
          }

          // -------------------------------------------------------------
          // Process Statuses (sent, delivered, read, failed)
          // -------------------------------------------------------------
          if (Array.isArray(value.statuses)) {
            for (const status of value.statuses) {
              this.processMessageStatus({
                wabaId,
                messagingProduct,
                displayPhoneNumber,
                phoneNumberId,
                status,
              });
            }
          }
        }
      }
    } catch (error) {
      // Safe boundary: NEVER crash the server on unexpected data
      logger.error('Unexpected error while processing WhatsApp webhook payload:', error);
    }
  }

  /**
   * Parse and handle individual incoming message
   */
  private async processIncomingMessage(params: {
    wabaId: string;
    messagingProduct: string;
    displayPhoneNumber: string;
    phoneNumberId: string;
    contactNameMap: Map<string, string>;
    message: WhatsAppMessage;
  }): Promise<void> {
    const { wabaId, messagingProduct, displayPhoneNumber, phoneNumberId, contactNameMap, message } = params;

    const messageId = message.id;
    if (!messageId) {
      logger.warn('Received WhatsApp message without an id. Skipping.');
      return;
    }

    // Idempotency check (DEVELOPMENT ONLY: In-memory Set)
    if (devIdempotencyStore.has(messageId)) {
      logger.info(`[Idempotency] Duplicate message received: ${messageId}. Skipping processing.`);
      return;
    }
    devIdempotencyStore.add(messageId);

    const senderWaId = message.from;
    const senderProfileName = contactNameMap.get(senderWaId) || undefined;
    const timestamp = message.timestamp;
    const messageType = message.type;
    const textBody = message.type === 'text' ? message.text?.body : undefined;

    // Structured logging of extracted fields
    logger.info('📩 [WhatsApp Incoming Message Received]', {
      messaging_product: messagingProduct,
      display_phone_number: displayPhoneNumber,
      phone_number_id: phoneNumberId,
      wa_id: senderWaId,
      from: senderWaId,
      sender_name: senderProfileName,
      message_id: messageId,
      timestamp: timestamp,
      message_type: messageType,
      text_body: textBody ?? '(non-text message)',
    });

    // Build event object for future SaaS processing
    const parsedEvent: ParsedMessageEvent = {
      wabaId,
      messagingProduct,
      displayPhoneNumber,
      phoneNumberId,
      senderWaId,
      senderProfileName,
      messageId,
      timestamp,
      messageType,
      textBody,
      rawMessage: message,
    };

    // Forward to future processor
    await futureEventProcessor.handleIncomingMessage(parsedEvent);
  }

  /**
   * Parse and handle individual status updates (sent, delivered, read, failed)
   */
  private async processMessageStatus(params: {
    wabaId: string;
    messagingProduct: string;
    displayPhoneNumber: string;
    phoneNumberId: string;
    status: WhatsAppStatus;
  }): Promise<void> {
    const { wabaId, messagingProduct, displayPhoneNumber, phoneNumberId, status } = params;

    const statusKey = `${status.id}:${status.status}:${status.timestamp}`;
    // Idempotency check for status events
    if (devIdempotencyStore.has(statusKey)) {
      logger.debug(`[Idempotency] Duplicate status update received: ${statusKey}. Skipping.`);
      return;
    }
    devIdempotencyStore.add(statusKey);

    logger.info(`📊 [WhatsApp Message Status Update: ${status.status?.toUpperCase()}]`, {
      messaging_product: messagingProduct,
      display_phone_number: displayPhoneNumber,
      phone_number_id: phoneNumberId,
      recipient_id: status.recipient_id,
      message_id: status.id,
      status: status.status,
      timestamp: status.timestamp,
      conversation_id: status.conversation?.id,
      errors: status.errors ?? 'none',
    });

    const parsedStatus: ParsedStatusEvent = {
      wabaId,
      messagingProduct,
      displayPhoneNumber,
      phoneNumberId,
      recipientId: status.recipient_id,
      messageId: status.id,
      status: status.status,
      timestamp: status.timestamp,
      conversationId: status.conversation?.id,
      errors: status.errors,
      rawStatus: status,
    };

    // Forward to future processor
    await futureEventProcessor.handleStatusUpdate(parsedStatus);
  }
}

export const whatsappWebhookService = new WhatsAppWebhookService();
