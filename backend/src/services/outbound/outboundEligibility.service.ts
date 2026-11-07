import { Types } from 'mongoose';
import { IConversation } from '../../models/Conversation';
import { ITemplate } from '../../models/Template';
import { IContact } from '../../models/Contact';
import { MessageType } from '../../models/Message';
import { logger } from '../../utils/logger';

export type OutboundEligibilityRule =
  | 'WINDOW_OPEN'
  | 'TEMPLATE_OUTSIDE_WINDOW'
  | 'CONVERSATION_WINDOW_EXPIRED'
  | 'CONVERSATION_WINDOW_NOT_AVAILABLE'
  | 'TEMPLATE_REQUIRED'
  | 'TEMPLATE_NOT_APPROVED'
  | 'CONTACT_OPTED_OUT'
  | 'NUMBER_RATE_LIMIT_EXCEEDED'
  | 'TENANT_RATE_LIMIT_EXCEEDED'
  | 'FREQUENCY_CAP_EXCEEDED'
  | 'RATE_LIMIT_SERVICE_UNAVAILABLE'
  | 'BOT_PAUSED_FOR_HUMAN_HANDOFF';


export interface OutboundEligibilityContext {
  tenantId: Types.ObjectId;
  contactId: Types.ObjectId;
  contact?: IContact | null;
  conversation?: IConversation | null;
  messageType: MessageType;
  template?: ITemplate | null;
  currentTime?: Date;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  whatsappNumberId?: Types.ObjectId | string;
}

export interface OutboundEligibilityResult {
  allowed: boolean;
  rule: OutboundEligibilityRule;
  reason: string;
  requiredType?: 'TEMPLATE';
  isWindowOpen: boolean;
  windowUntil?: Date | null;
  serviceWindowExpiresAt?: Date | null;
  retryAfterSec?: number;
}

/**
 * Custom error class for outbound eligibility rejections.
 * Emits clean, machine-readable rules without leaking credentials or stack traces.
 */
export class OutboundEligibilityError extends Error {
  public code: string;
  public rule: OutboundEligibilityRule;
  public requiredType?: 'TEMPLATE';
  public isWindowOpen: boolean;
  public windowUntil?: Date | null;
  public retryAfterSec?: number;

  constructor(result: OutboundEligibilityResult) {
    super(result.reason);
    this.name = 'OutboundEligibilityError';
    this.code = 'OUTBOUND_ELIGIBILITY_ERROR';
    this.rule = result.rule;
    this.requiredType = result.requiredType;
    this.isWindowOpen = result.isWindowOpen;
    this.windowUntil = result.windowUntil;
    this.retryAfterSec = result.retryAfterSec;
  }
}

/**
 * ============================================================================
 * CENTRALIZED OUTBOUND ELIGIBILITY ENGINE
 * ============================================================================
 * Enforces WhatsApp compliance rules with strict precedence:
 *
 * Precedence Hierarchy:
 * 1. Opt-out Compliance (HIGHEST):
 *    If contact.optedOut === true, ALL outbound messages (including approved
 *    templates) are strictly BLOCKED.
 * 2. Conversation Window Compliance:
 *    If window is OPEN (conversationWindowUntil > current time):
 *      All supported types (TEXT, MEDIA, TEMPLATE) are allowed.
 *    If window is CLOSED / EXPIRED:
 *      Non-template messages are BLOCKED.
 *      Approved TEMPLATES are ALLOWED.
 * 3. Template Approval Requirement:
 *    Only templates with status === 'APPROVED' can ever be dispatched.
 * ============================================================================
 */
export class OutboundEligibilityService {
  /**
   * Evaluates whether an outbound message may be dispatched.
   */
  public evaluateOutboundEligibility(
    context: OutboundEligibilityContext
  ): OutboundEligibilityResult {
    const { contact, conversation, messageType, template, currentTime } = context;
    const now = currentTime || new Date();

    const windowUntil =
      conversation?.serviceWindowExpiresAt ||
      conversation?.conversationWindowUntil ||
      null;
    const isWindowOpen =
      windowUntil instanceof Date && windowUntil.getTime() > now.getTime();

    // 1. Compliance Opt-Out Check (HIGHEST PRECEDENCE)
    // 1a. Global opt-out: When a contact has opted out, ALL outbound messaging (including templates) is rejected.
    if (contact?.optedOut) {
      return {
        allowed: false,
        rule: 'CONTACT_OPTED_OUT',
        reason: 'This contact has opted out of WhatsApp messaging.',
        isWindowOpen,
        windowUntil,
      };
    }

    // 1b. Phone-number-specific opt-out: Contact opted out of messages from this specific WhatsApp number
    const targetNumberId = context.whatsappNumberId ? String(context.whatsappNumberId) : '';
    const optedOutNumbers = (contact as any)?.optedOutPhoneNumbers || (contact as any)?.optedOutNumbers || [];
    if (targetNumberId && Array.isArray(optedOutNumbers) && optedOutNumbers.map(String).includes(targetNumberId)) {
      return {
        allowed: false,
        rule: 'CONTACT_OPTED_OUT',
        reason: 'This contact has opted out of messages from this specific WhatsApp number.',
        isWindowOpen,
        windowUntil,
      };
    }

    // 1c. Category-specific marketing opt-out: Contact specifically opted out of marketing
    const effectiveCategory = (template?.category || context.category || '').toUpperCase();
    const hasMarketingOptOut =
      (contact as any)?.marketingOptOut === true ||
      (Array.isArray((contact as any)?.optOutCategories) && (contact as any).optOutCategories.includes('MARKETING'));
    if (effectiveCategory === 'MARKETING' && hasMarketingOptOut) {
      return {
        allowed: false,
        rule: 'CONTACT_OPTED_OUT',
        reason: 'This contact has opted out of marketing messages.',
        isWindowOpen,
        windowUntil,
      };
    }

    // 1. Template messages handling
    if (messageType === 'TEMPLATE') {
      if (template && template.status !== 'APPROVED') {
        return {
          allowed: false,
          rule: 'TEMPLATE_NOT_APPROVED',
          reason: `Template "${template.name}" cannot be sent because its status is ${template.status}. Only APPROVED templates are eligible for sending.`,
          isWindowOpen,
          windowUntil,
        };
      }

      if (isWindowOpen) {
        return {
          allowed: true,
          rule: 'WINDOW_OPEN',
          reason: `Customer service window is active until ${windowUntil?.toISOString()}`,
          isWindowOpen: true,
          windowUntil,
        };
      }

      return {
        allowed: true,
        rule: 'TEMPLATE_OUTSIDE_WINDOW',
        reason:
          'Template message is authorized to initiate or continue contact outside the 24-hour customer service window.',
        isWindowOpen: false,
        windowUntil,
      };
    }

    // 2. Non-template messages (TEXT, IMAGE, VIDEO, AUDIO, DOCUMENT)
    if (isWindowOpen) {
      return {
        allowed: true,
        rule: 'WINDOW_OPEN',
        reason: `Customer service window is active until ${windowUntil?.toISOString()}`,
        isWindowOpen: true,
        windowUntil,
      };
    }

    // Window is expired
    if (windowUntil instanceof Date) {
      return {
        allowed: false,
        rule: 'CONVERSATION_WINDOW_EXPIRED',
        reason:
          'The 24-hour customer service window has expired. Use an approved WhatsApp template to contact this customer.',
        requiredType: 'TEMPLATE',
        isWindowOpen: false,
        windowUntil,
      };
    }

    // Window has never been opened (no inbound message ever received)
    return {
      allowed: false,
      rule: 'CONVERSATION_WINDOW_NOT_AVAILABLE',
      reason:
        'The 24-hour customer service window is not available for this conversation. An approved WhatsApp template is required to initiate contact.',
      requiredType: 'TEMPLATE',
      isWindowOpen: false,
      windowUntil: null,
    };
  }
}

export const outboundEligibilityService = new OutboundEligibilityService();
