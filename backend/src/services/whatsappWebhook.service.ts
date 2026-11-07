import crypto from 'crypto';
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
  context?: {
    id?: string;
    from?: string;
    forwarded?: boolean;
    frequently_forwarded?: boolean;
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
  messaging_product?: string;
  metadata?: WhatsAppMetadata;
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
 * BOUNDED IDEMPOTENCY CACHE (PROCESS-LOCAL OPTIMIZATION)
 * ============================================================================
 * Short-term, bounded in-memory cache to quickly filter duplicate webhook deliveries
 * within the same Node.js worker before hitting the database.
 *
 * ARCHITECTURAL NOTICE:
 * This cache is an in-memory optimization ONLY, NOT the authoritative concurrency guarantee.
 * Authoritative cross-instance concurrency and idempotency is strictly enforced by
 * WebhookClaimManager using atomic MongoDB conditional updates with fencing tokens and leases.
 *
 * Properties:
 * - Explicit TTL (default: 10 minutes)
 * - Maximum capacity (default: 2,000 entries) with LRU/FIFO eviction
 * - Explicit delete() support so failed processing attempts can be retried immediately
 * ============================================================================
 */
export class BoundedIdempotencyCache {
  private cache: Map<string, number> = new Map(); // id -> expiresAt timestamp (ms)
  private readonly maxCapacity: number;
  private readonly ttlMs: number;

  constructor(maxCapacity: number = 2000, ttlMs: number = 10 * 60 * 1000) {
    this.maxCapacity = maxCapacity;
    this.ttlMs = ttlMs;
  }

  public has(id: string): boolean {
    const expiresAt = this.cache.get(id);
    if (!expiresAt) return false;
    if (Date.now() > expiresAt) {
      this.cache.delete(id);
      return false;
    }
    return true;
  }

  public add(id: string): void {
    const now = Date.now();
    // Clean up expired entries if approaching limit
    if (this.cache.size >= this.maxCapacity) {
      for (const [key, exp] of this.cache.entries()) {
        if (now > exp) {
          this.cache.delete(key);
        }
      }
    }
    // Evict oldest if still over capacity
    if (this.cache.size >= this.maxCapacity) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(id, now + this.ttlMs);
  }

  public delete(id: string): void {
    this.cache.delete(id);
  }

  public clear(): void {
    this.cache.clear();
  }

  public size(): number {
    return this.cache.size;
  }
}

// Process-local bounded cache optimization
export const devIdempotencyStore = new BoundedIdempotencyCache();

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
import { templateSyncService } from './templates/templateSync.service';

class FutureEventProcessor {
  /**
   * Dispatches parsed incoming message to MongoDB webhook processor
   */
  public async handleIncomingMessage(event: ParsedMessageEvent): Promise<void> {
    await whatsappWebhookProcessor.processIncomingMessage(event, { throwOnInFlight: true });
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

    if (!mode || !token || mode !== 'subscribe') {
      logger.warn('Meta WhatsApp Webhook subscription verification failed. Invalid mode or missing token.');
      return null;
    }

    // Constant-time timing-safe comparison on equal-length SHA-256 digests
    const expectedHash = crypto.createHash('sha256').update(expectedToken, 'utf8').digest();
    const actualHash = crypto.createHash('sha256').update(token, 'utf8').digest();

    if (crypto.timingSafeEqual(actualHash, expectedHash)) {
      logger.info('Meta WhatsApp Webhook subscription verified successfully.');
      return challenge || '';
    }

    logger.warn('Meta WhatsApp Webhook subscription verification failed. Token mismatch.');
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
          if (change.field === 'message_template_status_update') {
            await templateSyncService.processTemplateStatusWebhook(wabaId, change.value);
            continue;
          }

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
              try {
                await this.processIncomingMessage({
                  wabaId,
                  messagingProduct,
                  displayPhoneNumber,
                  phoneNumberId,
                  contactNameMap,
                  message: msg,
                });
              } catch (msgErr: any) {
                if (msgErr?.retryable || msgErr?.statusCode === 429 || msgErr?.name === 'WebhookRetryableError') {
                  throw msgErr;
                }
                logger.error(`Error processing incoming message ${msg.id}:`, msgErr);
              }
            }
          }

          // -------------------------------------------------------------
          // Process Statuses (sent, delivered, read, failed)
          // -------------------------------------------------------------
          if (Array.isArray(value.statuses)) {
            for (const status of value.statuses) {
              try {
                await this.processMessageStatus({
                  wabaId,
                  messagingProduct,
                  displayPhoneNumber,
                  phoneNumberId,
                  status,
                });
              } catch (statusErr) {
                logger.error(`Error processing status update ${status.id}:`, statusErr);
              }
            }
          }
        }
      }
    } catch (error: any) {
      if (error?.retryable || error?.statusCode === 429 || error?.name === 'WebhookRetryableError') {
        throw error;
      }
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

    // Forward to future processor (evict from bounded cache on error so retries can proceed)
    try {
      await futureEventProcessor.handleIncomingMessage(parsedEvent);
    } catch (msgErr) {
      devIdempotencyStore.delete(messageId);
      throw msgErr;
    }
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

    // Forward to future processor (evict from bounded cache on error so retries can proceed)
    try {
      await futureEventProcessor.handleStatusUpdate(parsedStatus);
    } catch (statusErr) {
      devIdempotencyStore.delete(statusKey);
      throw statusErr;
    }
  }
}

export const whatsappWebhookService = new WhatsAppWebhookService();
