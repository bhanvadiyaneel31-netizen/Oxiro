import { Types } from 'mongoose';
import { Contact, IContact } from '../../models/Contact';
import { logger } from '../../utils/logger';

export interface OptOutDetectionResult {
  isOptOut: boolean;
  keyword?: string;
  normalizedText?: string;
}

export interface ReOptInDetectionResult {
  isReOptIn: boolean;
  directive?: string;
  normalizedText?: string;
}

export interface RecordOptOutParams {
  tenantId: Types.ObjectId;
  phone: string;
  messageId: string;
  messageTimestamp: Date;
  keyword?: string;
}

export interface RecordReOptInParams {
  tenantId: Types.ObjectId;
  phone: string;
  messageId: string;
  messageTimestamp: Date;
  directive?: string;
}

/**
 * ============================================================================
 * OPT-OUT & CONSENT COMPLIANCE SERVICE
 * ============================================================================
 * Provides deterministic detection of customer opt-out instructions and
 * maintains immutable consent compliance records across Oxiro tenants.
 *
 * Supported Opt-Out Directives:
 * - Single keywords: STOP, UNSUBSCRIBE, CANCEL, QUIT, END, OPTOUT, OPT-OUT, REVOKE
 * - Explicit opt-out phrases: STOP ALL, STOP PROMOTIONS, PLEASE STOP, UNSUBSCRIBE ME, CANCEL SUBSCRIPTION, OPT OUT
 *
 * Normalization Rules:
 * - Case-insensitive (e.g. "stop", "STOP", "Stop")
 * - Trims whitespace and collapses repeated spaces
 * - Strips leading/trailing punctuation (e.g. "STOP!", "stop.", "CANCEL?")
 *
 * False-Positive Protection:
 * - Conversational phrases like "please stop the order", "I want to cancel my order",
 *   or "stop sending the invoice until tomorrow" do NOT trigger an opt-out.
 * ============================================================================
 */
export class OptOutService {
  /**
   * Recognized single-token opt-out keywords.
   */
  private readonly OPT_OUT_KEYWORDS: ReadonlySet<string> = new Set([
    'STOP',
    'UNSUBSCRIBE',
    'CANCEL',
    'QUIT',
    'END',
    'OPTOUT',
    'OPT-OUT',
    'REVOKE',
  ]);

  /**
   * Recognized multi-token opt-out compliance phrases.
   */
  private readonly OPT_OUT_PHRASES: ReadonlySet<string> = new Set([
    'STOP ALL',
    'STOP PROMOTIONS',
    'PLEASE STOP',
    'UNSUBSCRIBE ME',
    'CANCEL SUBSCRIPTION',
    'OPT OUT',
  ]);

  /**
   * Recognized re-opt-in / resubscribe directives.
   */
  private readonly RE_OPT_IN_DIRECTIVES: ReadonlySet<string> = new Set([
    'START',
    'UNSTOP',
  ]);

  /**
   * Normalizes incoming text for compliance evaluation.
   * Strips surrounding whitespace and edge punctuation.
   */
  public normalizeText(text?: string | null): string {
    if (!text || typeof text !== 'string') {
      return '';
    }

    return text
      .trim()
      // Strip leading and trailing punctuation (e.g. "STOP!", "!STOP", "stop.")
      .replace(/^[\s.,!?;:'"“”‘’/\\#*~`]+|[\s.,!?;:'"“”‘’/\\#*~`]+$/g, '')
      .replace(/\s+/g, ' ')
      .toUpperCase();
  }

  /**
   * Detects whether an inbound message contains an explicit opt-out instruction.
   */
  public detectOptOut(text?: string | null): OptOutDetectionResult {
    const normalizedText = this.normalizeText(text);

    if (!normalizedText) {
      return { isOptOut: false };
    }

    // Check single-word keywords
    if (this.OPT_OUT_KEYWORDS.has(normalizedText)) {
      return {
        isOptOut: true,
        keyword: normalizedText,
        normalizedText,
      };
    }

    // Check standardized multi-word compliance phrases
    if (this.OPT_OUT_PHRASES.has(normalizedText)) {
      return {
        isOptOut: true,
        keyword: normalizedText,
        normalizedText,
      };
    }

    return {
      isOptOut: false,
      normalizedText,
    };
  }

  /**
   * Detects whether an inbound message contains an explicit re-opt-in directive (e.g. START, UNSTOP).
   *
   * False-Positive Protection:
   * Only explicit, exact-match single directives (e.g. "START", "UNSTOP", "START!", "start.")
   * trigger re-opt-in. Sentences containing words like "start the order", "start my delivery",
   * or "please start processing" return isReOptIn: false to protect against false positives.
   */
  public detectReOptIn(text?: string | null): ReOptInDetectionResult {
    const normalizedText = this.normalizeText(text);

    if (!normalizedText) {
      return { isReOptIn: false };
    }

    if (this.RE_OPT_IN_DIRECTIVES.has(normalizedText)) {
      return {
        isReOptIn: true,
        directive: normalizedText,
        normalizedText,
      };
    }

    return {
      isReOptIn: false,
      normalizedText,
    };
  }

  /**
   * Records an opt-out event on the tenant-scoped Contact.
   * Preserves existing opt-in evidence while updating opt-out state.
   */
  public async recordContactOptOut(params: RecordOptOutParams): Promise<IContact | null> {
    const { tenantId, phone, messageId, messageTimestamp, keyword } = params;

    const normalizedPhone = phone.replace(/[^0-9]/g, '');

    const existingContact = await Contact.findOne({
      tenantId,
      phone: normalizedPhone,
    });
    const previousOptedOutState = existingContact ? existingContact.optedOut : false;

    const historyEvent = {
      type: 'OPT_OUT' as const,
      source: 'INBOUND_WHATSAPP_MESSAGE',
      timestamp: messageTimestamp,
      proof: messageId,
      directive: keyword || 'STOP',
      previousOptedOutState,
      newOptedOutState: true,
    };

    const updatedContact = await Contact.findOneAndUpdate(
      {
        tenantId,
        phone: normalizedPhone,
      },
      {
        $set: {
          optedOut: true,
          optOutAt: messageTimestamp,
          optedOutAt: messageTimestamp,
          optOutSource: 'INBOUND_WHATSAPP_MESSAGE',
          optOutProof: messageId,
          marketingConsent: false,
          utilityConsent: false,
          authenticationConsent: false,
          lastInboundAt: messageTimestamp,
          lastActivityAt: messageTimestamp,
        },
        $push: {
          consentHistory: historyEvent,
        },
      },
      { returnDocument: 'after' }
    );

    if (updatedContact) {
      logger.info('🛑 [Compliance] Contact opted out of WhatsApp messaging', {
        tenantId: String(tenantId),
        phone: normalizedPhone,
        keyword: keyword || 'UNKNOWN',
        proof: messageId,
        optOutAt: messageTimestamp.toISOString(),
      });
    }

    return updatedContact;
  }

  /**
   * Records an explicit re-opt-in event on the tenant-scoped Contact.
   *
   * Compliance Guarantees:
   * 1. Restores optedOut = false
   * 2. Sets reOptInAt, reOptInSource, reOptInProof, and reOptInDirective
   * 3. Atomically pushes an auditable RE_OPT_IN event to consentHistory
   * 4. Does NOT erase historical optOutAt, optOutSource, or optOutProof
   * 5. Does NOT automatically grant blanket marketingConsent (preserves category separation)
   */
  public async recordContactReOptIn(params: RecordReOptInParams): Promise<IContact | null> {
    const { tenantId, phone, messageId, messageTimestamp, directive } = params;

    const normalizedPhone = phone.replace(/[^0-9]/g, '');

    const existingContact = await Contact.findOne({
      tenantId,
      phone: normalizedPhone,
    });

    if (!existingContact) {
      return null;
    }

    const previousOptedOutState = existingContact.optedOut;
    const historyEvent = {
      type: 'RE_OPT_IN' as const,
      source: 'INBOUND_WHATSAPP_MESSAGE',
      timestamp: messageTimestamp,
      proof: messageId,
      directive: directive || 'START',
      previousOptedOutState,
      newOptedOutState: false,
    };

    const updatedContact = await Contact.findOneAndUpdate(
      {
        tenantId,
        phone: normalizedPhone,
      },
      {
        $set: {
          optedOut: false,
          reOptInAt: messageTimestamp,
          reOptInSource: 'INBOUND_WHATSAPP_MESSAGE',
          reOptInProof: messageId,
          reOptInDirective: directive || 'START',
          lastInboundAt: messageTimestamp,
          lastActivityAt: messageTimestamp,
        },
        $push: {
          consentHistory: historyEvent,
        },
      },
      { returnDocument: 'after' }
    );

    if (updatedContact) {
      logger.info('🟢 [Compliance] Contact re-opted in to WhatsApp messaging', {
        tenantId: String(tenantId),
        phone: normalizedPhone,
        directive: directive || 'START',
        proof: messageId,
        reOptInAt: messageTimestamp.toISOString(),
        previousOptedOutState,
      });
    }

    return updatedContact;
  }
}

export const optOutService = new OptOutService();
