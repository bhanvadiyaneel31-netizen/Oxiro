import { Types } from 'mongoose';
import {
  InteractiveExperience,
  IInteractiveExperience,
  IInteractiveButton,
  IInteractiveButtonAction,
  IInteractiveFallbackAction,
  IInteractiveWelcomeMessage,
  InteractiveActionType,
  Template,
  Conversation,
  IContact,
  IConversation,
  IMessage,
} from '../../models';
import { whatsappOutboundService } from '../outbound/whatsappOutbound.service';
import { conversationHandoffService } from '../inbox/conversationHandoff.service';
import { followUpService } from '../response/followUp.service';
import { logger } from '../../utils/logger';

export interface CreateInteractiveExperienceInput {
  name: string;
  description?: string;
  enabled?: boolean;
  triggerKeywords?: string[];
  triggerOnNewConversation?: boolean;
  welcomeMessage: IInteractiveWelcomeMessage;
  buttonActions: IInteractiveButtonAction[];
  fallbackAction?: IInteractiveFallbackAction;
}

export interface UpdateInteractiveExperienceInput extends Partial<CreateInteractiveExperienceInput> {}

export interface ProcessInteractiveMessageParams {
  tenantId: string | Types.ObjectId;
  contact: IContact;
  conversation: IConversation;
  messageDoc: IMessage;
  whatsappNumberId?: string | Types.ObjectId;
  rawMessage?: any;
}

export interface ProcessInteractiveResult {
  triggered: boolean;
  experienceId?: string;
  actionExecuted?: string;
  buttonId?: string;
  skippedReason?: string;
}

export class InteractiveExperienceService {
  /**
   * Returns a standard, configurable Jasper's Market-inspired starter preset.
   */
  public getJaspersMarketPreset(): {
    name: string;
    description: string;
    triggerKeywords: string[];
    welcomeMessage: IInteractiveWelcomeMessage;
    buttonActions: IInteractiveButtonAction[];
    fallbackAction: IInteractiveFallbackAction;
  } {
    return {
      name: "Jasper's Market Experience",
      description: "Interactive customer welcome journey inspired by Meta's Jasper's Market sample.",
      triggerKeywords: ['start', 'menu', 'help', 'hi', 'hello', 'market'],
      welcomeMessage: {
        headerText: "Welcome to Jasper's Market!",
        bodyText: "Welcome to Jasper's Market! What can we help you with today?",
        footerText: 'Select an option below:',
        buttons: [
          { id: 'reply-interactive-with-media', title: 'Shop online' },
          { id: 'reply-media-card-carousel', title: 'Get recipe ideas' },
          { id: 'reply-offer', title: 'Current promo' },
        ],
      },
      buttonActions: [
        {
          buttonId: 'reply-interactive-with-media',
          actionType: 'TEMPLATE',
          templateName: 'grocery_delivery_utility',
          templateLanguage: 'en_US',
          templateHeaderImage: {
            mediaUrl:
              'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=1530053877871776',
          },
        },
        {
          buttonId: 'reply-media-card-carousel',
          actionType: 'TEMPLATE',
          templateName: 'recipe_media_carousel',
          templateLanguage: 'en_US',
          templateCarouselCards: [
            {
              cardIndex: 0,
              headerImage: {
                mediaUrl:
                  'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=1389202275965231',
              },
            },
            {
              cardIndex: 1,
              headerImage: {
                mediaUrl:
                  'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=3255815791260974',
              },
            },
          ],
        },
        {
          buttonId: 'reply-offer',
          actionType: 'TEMPLATE',
          templateName: 'strawberries_limited_offer',
          templateLanguage: 'en_US',
          templateHeaderImage: {
            mediaUrl:
              'https://scontent.xx.fbcdn.net/mci_ab/uap/asset_manager/id/?ab_b=e&ab_page=AssetManagerID&ab_entry=1393969325614091',
          },
          templateCouponCode: 'BERRIES20',
          templateLimitedTimeOffer: {
            expirationHours: 48,
          },
        },
      ],
      fallbackAction: {
        enabled: true,
        actionType: 'TEXT',
        textMessage: "Welcome to Jasper's Market! What can we help you with today?",
      },
    };
  }

  /**
   * Validates experience input and enforces:
   * 1. 1 to 3 buttons max
   * 2. Button titles <= 20 chars
   * 3. Button IDs unique
   * 4. Referenced templates exist, belong to tenant, and are strictly APPROVED
   */
  public async validateExperienceInput(
    tenantId: Types.ObjectId,
    input: CreateInteractiveExperienceInput
  ): Promise<void> {
    if (!input.name || typeof input.name !== 'string' || input.name.trim() === '') {
      throw new Error('Experience name is required');
    }

    if (!input.welcomeMessage || !input.welcomeMessage.bodyText || input.welcomeMessage.bodyText.trim() === '') {
      throw new Error('Welcome message body text is required');
    }

    if (input.welcomeMessage.bodyText.length > 1024) {
      throw new Error('Welcome message body text exceeds WhatsApp limit of 1024 characters');
    }

    const buttons = input.welcomeMessage.buttons;
    if (!Array.isArray(buttons) || buttons.length === 0) {
      throw new Error('At least one button (up to 3) is required');
    }

    if (buttons.length > 3) {
      throw new Error('WhatsApp allows a maximum of 3 quick-reply buttons');
    }

    const buttonIds = new Set<string>();
    for (const btn of buttons) {
      if (!btn.id || btn.id.trim() === '') {
        throw new Error('Button ID cannot be empty');
      }
      if (btn.id.length > 256) {
        throw new Error(`Button ID "${btn.id}" exceeds 256 characters`);
      }
      if (buttonIds.has(btn.id)) {
        throw new Error(`Duplicate button ID "${btn.id}". Button IDs must be unique.`);
      }
      buttonIds.add(btn.id);

      if (!btn.title || btn.title.trim() === '') {
        throw new Error(`Button title for "${btn.id}" cannot be empty`);
      }
      if (btn.title.length > 20) {
        throw new Error(`Button title "${btn.title}" exceeds maximum length of 20 characters`);
      }
    }

    // Validate button action references (especially templates)
    if (Array.isArray(input.buttonActions)) {
      for (const action of input.buttonActions) {
        if (action.actionType === 'TEMPLATE') {
          if (!action.templateId && !action.templateName) {
            throw new Error(`Action for button "${action.buttonId}" requires a valid template reference`);
          }

          const templateQuery: Record<string, unknown> = { tenantId };
          if (action.templateId) {
            if (!Types.ObjectId.isValid(String(action.templateId))) {
              throw new Error(`Invalid templateId for button "${action.buttonId}"`);
            }
            templateQuery._id = new Types.ObjectId(String(action.templateId));
          } else if (action.templateName) {
            templateQuery.name = action.templateName;
            if (action.templateLanguage) {
              templateQuery.language = action.templateLanguage;
            }
          }

          const template = await Template.findOne(templateQuery);
          if (!template) {
            throw new Error(
              `Referenced template not found or does not belong to this tenant for button "${action.buttonId}"`
            );
          }

          if (template.status !== 'APPROVED') {
            throw new Error(
              `Template "${template.name}" cannot be configured because its status is ${template.status}. Only APPROVED templates are eligible for customer experiences.`
            );
          }

          // Parameter count validation: required variables must have configured parameters
          const requiredVars = template.variableCount || 0;
          const paramCount = Array.isArray(action.templateParameters) ? action.templateParameters.length : 0;
          if (requiredVars > 0 && paramCount < requiredVars) {
            throw new Error(
              `Template "${template.name}" requires ${requiredVars} parameter(s), but only ${paramCount} parameter(s) were configured for button "${action.buttonId}".`
            );
          }

          // Component format parity validation: verify template supports header format and does not use unsupported carousel
          if (Array.isArray(template.components)) {
            for (const comp of template.components) {
              if (comp.type === 'HEADER' && comp.format) {
                const headerFormat = comp.format.toUpperCase();
                if (headerFormat === 'IMAGE') {
                  const headerImg = action.templateHeaderImage;
                  const imgUrl = headerImg?.mediaUrl || headerImg?.link;
                  const imgId = headerImg?.mediaId || headerImg?.id;
                  if (!headerImg || (!imgUrl && !imgId)) {
                    throw new Error(
                      `Template "${template.name}" has an IMAGE header component, which requires media asset parameters not supported without configuring a valid image URL or media ID. Please select a text-based approved template or provide an image.`
                    );
                  }
                  if (imgUrl) {
                    try {
                      const parsed = new URL(imgUrl);
                      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                        throw new Error(`Header image URL must use http: or https: protocol`);
                      }
                    } catch (urlErr: any) {
                      throw new Error(`Invalid header image URL for button "${action.buttonId}": ${urlErr.message}`);
                    }
                  }
                } else if (headerFormat === 'VIDEO') {
                  throw new Error(
                    `Template "${template.name}" has a VIDEO header component. Video-header templates are not supported.`
                  );
                } else if (headerFormat === 'DOCUMENT') {
                  throw new Error(
                    `Template "${template.name}" has a DOCUMENT header component. Document-header templates are not supported.`
                  );
                } else if (headerFormat !== 'TEXT') {
                  throw new Error(
                    `Template "${template.name}" has an unsupported ${comp.format} header component.`
                  );
                }
              }
              if (String(comp.type).toUpperCase() === 'CAROUSEL') {
                if (String(template.category || '').toUpperCase() !== 'MARKETING') {
                  throw new Error(
                    `Carousel template "${template.name}" must have category "MARKETING", but has category "${template.category}".`
                  );
                }
                const cards = Array.isArray(comp.cards) ? comp.cards : [];
                if (cards.length < 2 || cards.length > 10) {
                  throw new Error(
                    `Carousel template "${template.name}" must contain between 2 and 10 cards.`
                  );
                }
                for (let ci = 0; ci < cards.length; ci++) {
                  const card = cards[ci];
                  const ch = (card.components || []).find((c: any) => c.type === 'HEADER');
                  if (ch && String(ch.format || '').toUpperCase() === 'VIDEO') {
                    throw new Error(
                      `Carousel template "${template.name}" has a VIDEO card header at index ${ci}. Video carousels are not supported.`
                    );
                  }
                  if (!ch || String(ch.format || '').toUpperCase() !== 'IMAGE') {
                    throw new Error(
                      `Carousel template "${template.name}" card at index ${ci} must have an IMAGE header.`
                    );
                  }
                }
                const cardConfigs = action.templateCarouselCards;
                if (!Array.isArray(cardConfigs) || cardConfigs.length !== cards.length) {
                  throw new Error(
                    `Template "${template.name}" is a Carousel template and requires ${cards.length} card configurations for button "${action.buttonId}".`
                  );
                }
                for (let ci = 0; ci < cardConfigs.length; ci++) {
                  const cfg = cardConfigs[ci];
                  const img = cfg.headerImage;
                  const imgUrl = img?.mediaUrl || img?.link;
                  const imgId = img?.mediaId || img?.id;
                  if (!img || (!imgUrl && !imgId)) {
                    throw new Error(
                      `Carousel card at index ${ci} requires a valid image URL or media ID for button "${action.buttonId}".`
                    );
                  }
                  if (imgUrl) {
                    try {
                      const parsed = new URL(imgUrl);
                      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                        throw new Error(`Carousel card header image URL must use http: or https: protocol`);
                      }
                    } catch (urlErr: any) {
                      throw new Error(
                        `Invalid carousel card image URL at index ${ci} for button "${action.buttonId}": ${urlErr.message}`
                      );
                    }
                  }
                }
              }
              if (String(comp.type).toUpperCase() === 'LIMITED_TIME_OFFER') {
                if (String(template.category || '').toUpperCase() !== 'MARKETING') {
                  throw new Error(
                    `Limited-time offer template "${template.name}" must have category "MARKETING", but has category "${template.category}".`
                  );
                }
              }
              if (String(comp.type).toUpperCase() === 'BUTTONS' && Array.isArray(comp.buttons)) {
                const hasCopyCode = comp.buttons.some(
                  (b: any) => String(b.type || '').toUpperCase() === 'COPY_CODE'
                );
                if (hasCopyCode && (!action.templateCouponCode || action.templateCouponCode.trim() === '')) {
                  throw new Error(
                    `Template "${template.name}" has a COPY_CODE button and requires a configured templateCouponCode for button "${action.buttonId}".`
                  );
                }
              }
            }
          }
        }
      }
    }

    // Validate fallback template if used
    if (input.fallbackAction?.enabled && input.fallbackAction.actionType === 'TEMPLATE' && input.fallbackAction.templateId) {
      if (!Types.ObjectId.isValid(String(input.fallbackAction.templateId))) {
        throw new Error('Invalid templateId for fallback action');
      }
      const fbTemplate = await Template.findOne({
        _id: new Types.ObjectId(String(input.fallbackAction.templateId)),
        tenantId,
      });
      if (!fbTemplate) {
        throw new Error('Fallback template not found or does not belong to this tenant');
      }
      if (fbTemplate.status !== 'APPROVED') {
        throw new Error(`Fallback template "${fbTemplate.name}" must be APPROVED by Meta (current: ${fbTemplate.status})`);
      }
      if (Array.isArray(fbTemplate.components)) {
        for (const comp of fbTemplate.components) {
          if (comp.type === 'HEADER' && comp.format) {
            const headerFormat = comp.format.toUpperCase();
            if (headerFormat === 'IMAGE') {
              const headerImg = input.fallbackAction?.templateHeaderImage;
              const imgUrl = headerImg?.mediaUrl || headerImg?.link;
              const imgId = headerImg?.mediaId || headerImg?.id;
              if (!headerImg || (!imgUrl && !imgId)) {
                throw new Error(
                  `Fallback template "${fbTemplate.name}" has an IMAGE header component, which requires a valid header image.`
                );
              }
              if (imgUrl) {
                try {
                  const parsed = new URL(imgUrl);
                  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    throw new Error(`Fallback header image URL must use http: or https: protocol`);
                  }
                } catch (urlErr: any) {
                  throw new Error(`Invalid fallback header image URL: ${urlErr.message}`);
                }
              }
            } else if (headerFormat === 'VIDEO') {
              throw new Error(
                `Fallback template "${fbTemplate.name}" has a VIDEO header component. Video-header templates are not supported.`
              );
            } else if (headerFormat === 'DOCUMENT') {
              throw new Error(
                `Fallback template "${fbTemplate.name}" has a DOCUMENT header component. Document-header templates are not supported.`
              );
            } else if (headerFormat !== 'TEXT') {
              throw new Error(
                `Fallback template "${fbTemplate.name}" has an unsupported ${comp.format} header component.`
              );
            }
          }
          if (String(comp.type).toUpperCase() === 'CAROUSEL') {
            throw new Error(
              `Fallback template "${fbTemplate.name}" is a Carousel template, which is not supported.`
            );
          }
        }
      }
    }
  }

  /**
   * Lists all experiences for a tenant
   */
  public async listExperiences(tenantId: string | Types.ObjectId): Promise<IInteractiveExperience[]> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    return InteractiveExperience.find({ tenantId: tenantObjectId }).sort({ updatedAt: -1 });
  }

  /**
   * Retrieves a single experience by ID (strictly tenant-scoped)
   */
  public async getExperience(
    tenantId: string | Types.ObjectId,
    id: string | Types.ObjectId
  ): Promise<IInteractiveExperience | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    if (!Types.ObjectId.isValid(String(id))) return null;
    return InteractiveExperience.findOne({
      _id: new Types.ObjectId(String(id)),
      tenantId: tenantObjectId,
    });
  }

  /**
   * Creates a new interactive experience (strictly tenant-scoped)
   */
  public async createExperience(
    tenantId: string | Types.ObjectId,
    input: CreateInteractiveExperienceInput
  ): Promise<IInteractiveExperience> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    await this.validateExperienceInput(tenantObjectId, input);

    return InteractiveExperience.create({
      tenantId: tenantObjectId,
      name: input.name.trim(),
      description: input.description?.trim() || '',
      enabled: input.enabled !== undefined ? input.enabled : true,
      triggerKeywords: Array.isArray(input.triggerKeywords)
        ? input.triggerKeywords.map((k) => k.toLowerCase().trim()).filter(Boolean)
        : ['start', 'menu', 'help', 'hi', 'hello'],
      triggerOnNewConversation: Boolean(input.triggerOnNewConversation),
      welcomeMessage: input.welcomeMessage,
      buttonActions: input.buttonActions || [],
      fallbackAction: input.fallbackAction || {
        enabled: true,
        actionType: 'TEXT',
        textMessage: 'Please select one of the options above or reply to talk to our team.',
      },
    });
  }

  /**
   * Updates an existing experience (strictly tenant-scoped)
   */
  public async updateExperience(
    tenantId: string | Types.ObjectId,
    id: string | Types.ObjectId,
    input: UpdateInteractiveExperienceInput
  ): Promise<IInteractiveExperience | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    if (!Types.ObjectId.isValid(String(id))) return null;

    const existing = await InteractiveExperience.findOne({
      _id: new Types.ObjectId(String(id)),
      tenantId: tenantObjectId,
    });

    if (!existing) return null;

    const merged: CreateInteractiveExperienceInput = {
      name: input.name !== undefined ? input.name : existing.name,
      description: input.description !== undefined ? input.description : existing.description,
      enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
      triggerKeywords: input.triggerKeywords !== undefined ? input.triggerKeywords : existing.triggerKeywords,
      triggerOnNewConversation:
        input.triggerOnNewConversation !== undefined
          ? input.triggerOnNewConversation
          : existing.triggerOnNewConversation,
      welcomeMessage: input.welcomeMessage || existing.welcomeMessage,
      buttonActions: input.buttonActions !== undefined ? input.buttonActions : existing.buttonActions,
      fallbackAction: input.fallbackAction || existing.fallbackAction,
    };

    await this.validateExperienceInput(tenantObjectId, merged);

    existing.name = merged.name;
    existing.description = merged.description;
    existing.enabled = merged.enabled !== undefined ? merged.enabled : true;
    existing.triggerKeywords = merged.triggerKeywords || existing.triggerKeywords || [];
    existing.triggerOnNewConversation = Boolean(merged.triggerOnNewConversation);
    existing.welcomeMessage = merged.welcomeMessage || existing.welcomeMessage;
    existing.buttonActions = merged.buttonActions || existing.buttonActions;
    if (merged.fallbackAction) {
      existing.fallbackAction = merged.fallbackAction;
    }

    return existing.save();
  }

  /**
   * Toggles enabled state of an experience
   */
  public async toggleExperience(
    tenantId: string | Types.ObjectId,
    id: string | Types.ObjectId
  ): Promise<IInteractiveExperience | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    if (!Types.ObjectId.isValid(String(id))) return null;

    const exp = await InteractiveExperience.findOne({
      _id: new Types.ObjectId(String(id)),
      tenantId: tenantObjectId,
    });

    if (!exp) return null;

    exp.enabled = !exp.enabled;
    return exp.save();
  }

  /**
   * Deletes an experience (strictly tenant-scoped)
   */
  public async deleteExperience(
    tenantId: string | Types.ObjectId,
    id: string | Types.ObjectId
  ): Promise<boolean> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    if (!Types.ObjectId.isValid(String(id))) return false;

    const result = await InteractiveExperience.deleteOne({
      _id: new Types.ObjectId(String(id)),
      tenantId: tenantObjectId,
    });

    return (result.deletedCount || 0) > 0;
  }

  /**
   * Helper to identify if an experience is inspired by Meta's Jasper's Market sample.
   */
  public isJaspersMarketExperience(exp: IInteractiveExperience): boolean {
    if (!exp) return false;
    if (typeof exp.name === 'string' && exp.name.toLowerCase().includes('jasper')) {
      return true;
    }
    const buttons = exp.welcomeMessage?.buttons || [];
    return buttons.some(
      (b) =>
        b.id === 'reply-interactive-with-media' ||
        b.id === 'reply-media-card-carousel' ||
        b.id === 'reply-offer'
    );
  }

  /**
   * Extracts interactive reply ID from raw message payload or parsed message doc.
   */
  public extractReplyId(rawMessage: any, messageDoc?: IMessage): string | null {
    if (rawMessage) {
      if (rawMessage.type === 'interactive' && rawMessage.interactive) {
        if (rawMessage.interactive.type === 'button_reply' && rawMessage.interactive.button_reply?.id) {
          return String(rawMessage.interactive.button_reply.id);
        }
        if (rawMessage.interactive.type === 'list_reply' && rawMessage.interactive.list_reply?.id) {
          return String(rawMessage.interactive.list_reply.id);
        }
      }
      if (rawMessage.type === 'button' && rawMessage.button) {
        if (rawMessage.button.payload) return String(rawMessage.button.payload);
        if (rawMessage.button.text) return String(rawMessage.button.text);
      }
    }

    if (messageDoc?.content?.interactive?.buttonReply?.id) {
      return String(messageDoc.content.interactive.buttonReply.id);
    }

    return null;
  }

  /**
   * Deterministic keyword matching and conflict resolution across multiple experiences:
   * 1. Exact match has higher precedence than prefix/word boundary match.
   * 2. Specificity (longer keyword) has higher precedence than shorter/generic keyword.
   * 3. Deterministic tie-breaker: Most recently updated experience wins.
   */
  public findMatchingExperience(
    experiences: IInteractiveExperience[],
    text: string
  ): { experience: IInteractiveExperience; matchedKeyword: string; matchType: 'EXACT' | 'PREFIX' } | null {
    if (!Array.isArray(experiences) || experiences.length === 0 || !text) {
      return null;
    }

    const raw = text.trim().toLowerCase();
    const cleaned = raw.replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?]/g, '').trim();

    let bestMatch: {
      experience: IInteractiveExperience;
      matchedKeyword: string;
      matchType: 'EXACT' | 'PREFIX';
      score: number;
      updatedAtMs: number;
    } | null = null;

    for (const exp of experiences) {
      if (!exp.enabled) continue;
      const keywords = exp.triggerKeywords || [];

      for (const kw of keywords) {
        const normKw = (kw || '').trim().toLowerCase();
        if (!normKw) continue;

        let matchType: 'EXACT' | 'PREFIX' | null = null;
        if (raw === normKw || cleaned === normKw) {
          matchType = 'EXACT';
        } else if (raw.startsWith(normKw + ' ') || cleaned.startsWith(normKw + ' ')) {
          matchType = 'PREFIX';
        }

        if (matchType) {
          const baseScore = matchType === 'EXACT' ? 20000 : 10000;
          const score = baseScore + normKw.length * 10;
          const updatedAtMs = exp.updatedAt ? new Date(exp.updatedAt).getTime() : 0;

          if (
            !bestMatch ||
            score > bestMatch.score ||
            (score === bestMatch.score && updatedAtMs > bestMatch.updatedAtMs)
          ) {
            bestMatch = {
              experience: exp,
              matchedKeyword: normKw,
              matchType,
              score,
              updatedAtMs,
            };
          }
        }
      }
    }

    if (bestMatch) {
      return {
        experience: bestMatch.experience,
        matchedKeyword: bestMatch.matchedKeyword,
        matchType: bestMatch.matchType,
      };
    }

    return null;
  }

  /**
   * Inbound processor:
   * 1. Detects button clicks / interactive replies and routes to configured button action.
   * 2. Detects keyword triggers (e.g. "hi", "start", "menu") and dispatches the welcome interactive experience.
   */
  public async processInboundExperience(
    params: ProcessInteractiveMessageParams
  ): Promise<ProcessInteractiveResult> {
    const { tenantId, contact, conversation, messageDoc, whatsappNumberId, rawMessage } = params;
    const tenantObjectId = new Types.ObjectId(String(tenantId));

    // Invariant 1: Inbound messages only
    if (messageDoc.direction !== 'INBOUND') {
      return { triggered: false, skippedReason: 'Message is not INBOUND' };
    }

    // Invariant 2: Contact opt-out check
    if (contact.optedOut) {
      logger.info('🛑 [InteractiveExperience] Suppressed: Contact has opted out', {
        tenantId: String(tenantId),
        contactId: String(contact._id),
      });
      return { triggered: false, skippedReason: 'Contact is opted out' };
    }

    // Invariant 3: Bot pause / human handoff check
    if (conversationHandoffService.isBotPaused(conversation)) {
      logger.info('🤖⏸️ [InteractiveExperience] Suppressed: Bot is paused for human agent in this conversation', {
        tenantId: String(tenantId),
        conversationId: String(conversation._id),
      });
      return { triggered: false, skippedReason: 'Bot paused for human agent' };
    }

    const replyId = this.extractReplyId(rawMessage, messageDoc);

    // ------------------------------------------------------------------------
    // CASE A: Interactive Button Reply Detected
    // ------------------------------------------------------------------------
    if (replyId) {
      logger.info(`✨ [InteractiveExperience] Interactive reply detected: "${replyId}" from ${contact.phone}`);

      // Find active experience for this tenant
      const experience = await InteractiveExperience.findOne({
        tenantId: tenantObjectId,
        enabled: true,
      }).sort({ updatedAt: -1, _id: -1 });

      if (!experience) {
        logger.info(`[InteractiveExperience] No enabled interactive experience for tenant ${tenantId}.`);
        return { triggered: false, skippedReason: 'No enabled experience found' };
      }

      // Match selected reply ID against configured button actions
      const matchedAction = (experience.buttonActions || []).find((a) => a.buttonId === replyId);

      if (matchedAction) {
        logger.info(
          `🎯 [InteractiveExperience] Action matched for button "${replyId}": ${matchedAction.actionType}`
        );

        const idempotencyKey = `interactive:${messageDoc._id}:${experience._id}:${replyId}`;

        try {
          if (matchedAction.actionType === 'TEMPLATE') {
            // Verify template still exists and is strictly APPROVED
            const template = await Template.findOne({
              tenantId: tenantObjectId,
              ...(matchedAction.templateId
                ? { _id: matchedAction.templateId }
                : { name: matchedAction.templateName }),
            });

            if (!template) {
              logger.warn(`⚠️ [InteractiveExperience] Template for button "${replyId}" not found for tenant`);
              return { triggered: false, skippedReason: 'Referenced template not found' };
            }

            if (template.status !== 'APPROVED') {
              logger.warn(
                `⚠️ [InteractiveExperience] Template "${template.name}" is not APPROVED (status: ${template.status}). Action skipped.`
              );
              return { triggered: false, skippedReason: `Template status is ${template.status}` };
            }

            const headerComp = (template.components || []).find((c: any) => c.type === 'HEADER');
            if (headerComp && String(headerComp.format).toUpperCase() === 'IMAGE') {
              const headerImg = matchedAction.templateHeaderImage;
              const imgUrl = headerImg?.mediaUrl || headerImg?.link;
              const imgId = headerImg?.mediaId || headerImg?.id;
              if (!headerImg || (!imgUrl && !imgId)) {
                logger.warn(
                  `⚠️ [InteractiveExperience] Template "${template.name}" requires an image header, but none was provided for button "${replyId}". Action skipped.`
                );
                return {
                  triggered: false,
                  skippedReason: `Template requires an image header, but none was provided`,
                };
              }
            }

            const carouselComp = (template.components || []).find(
              (c: any) => String(c.type).toUpperCase() === 'CAROUSEL'
            );
            if (carouselComp) {
              if (String(template.category || '').toUpperCase() !== 'MARKETING') {
                logger.warn(
                  `⚠️ [InteractiveExperience] Template "${template.name}" has category "${template.category}". Only MARKETING carousel templates are supported. Action skipped.`
                );
                return {
                  triggered: false,
                  skippedReason: `Carousel template "${template.name}" has category "${template.category}". Only MARKETING carousel templates are supported.`,
                };
              }
              if (template.status !== 'APPROVED') {
                logger.warn(
                  `⚠️ [InteractiveExperience] Template "${template.name}" is not APPROVED (status: ${template.status}). Action skipped.`
                );
                return {
                  triggered: false,
                  skippedReason: `Template "${template.name}" is not APPROVED (status: ${template.status})`,
                };
              }
              const cards = Array.isArray(carouselComp.cards) ? carouselComp.cards : [];
              const cardConfigs = matchedAction.templateCarouselCards || [];
              if (cardConfigs.length !== cards.length) {
                logger.warn(
                  `⚠️ [InteractiveExperience] Template "${template.name}" requires ${cards.length} carousel card configurations, but received ${cardConfigs.length} for button "${replyId}". Action skipped.`
                );
                return {
                  triggered: false,
                  skippedReason: `Template requires ${cards.length} carousel card configurations, but received ${cardConfigs.length}`,
                };
              }
            }

            const ltoComp = (template.components || []).find(
              (c: any) => String(c.type || '').toUpperCase() === 'LIMITED_TIME_OFFER'
            );
            let limitedTimeOfferParam: { expirationTimeMs: number } | undefined = undefined;
            if (ltoComp) {
              if (String(template.category || '').toUpperCase() !== 'MARKETING') {
                logger.warn(
                  `⚠️ [InteractiveExperience] Template "${template.name}" has category "${template.category}". Only MARKETING limited-time offer templates are supported. Action skipped.`
                );
                return {
                  triggered: false,
                  skippedReason: `Template "${template.name}" has category "${template.category}". Only MARKETING limited-time offer templates are supported.`,
                };
              }
              let expMs = matchedAction.templateLimitedTimeOffer?.expirationTimeMs;
              if (!expMs && matchedAction.templateLimitedTimeOffer?.expirationHours) {
                expMs = Date.now() + matchedAction.templateLimitedTimeOffer.expirationHours * 60 * 60 * 1000;
              } else if (!expMs) {
                expMs = Date.now() + 48 * 60 * 60 * 1000;
              }
              limitedTimeOfferParam = { expirationTimeMs: expMs };
            }

            const buttonsComp = (template.components || []).find(
              (c: any) => String(c.type || '').toUpperCase() === 'BUTTONS'
            );
            let couponCodeParam = matchedAction.templateCouponCode;
            if (buttonsComp && Array.isArray(buttonsComp.buttons)) {
              const hasCopyCode = buttonsComp.buttons.some(
                (b: any) => String(b.type || '').toUpperCase() === 'COPY_CODE'
              );
              if (hasCopyCode && !couponCodeParam) {
                couponCodeParam = 'BERRIES20';
              }
            }

            if (whatsappNumberId) {
              const requiredVars = template.variableCount || 0;
              const providedParams = matchedAction.templateParameters || [];
              if (requiredVars > 0 && providedParams.length < requiredVars) {
                logger.warn(
                  `⚠️ [InteractiveExperience] Template "${template.name}" requires ${requiredVars} parameter(s), but only ${providedParams.length} were configured for button "${replyId}". Action skipped.`
                );
                return {
                  triggered: false,
                  skippedReason: `Template requires ${requiredVars} parameters but received ${providedParams.length}`,
                };
              }

              await whatsappOutboundService.sendTemplateMessage({
                tenantId: tenantObjectId,
                whatsappNumberId,
                to: contact.phone,
                templateId: template._id,
                templateName: template.name,
                language: matchedAction.templateLanguage || template.language || 'en_US',
                parameters: matchedAction.templateParameters || [],
                headerImage: matchedAction.templateHeaderImage,
                carouselCards: matchedAction.templateCarouselCards,
                limitedTimeOffer: limitedTimeOfferParam,
                couponCode: couponCodeParam,
                source: 'AUTOMATION',
                idempotencyKey,
              });
            }
          } else if (matchedAction.actionType === 'TEXT' && matchedAction.textMessage) {
            if (whatsappNumberId) {
              await whatsappOutboundService.sendTextMessage({
                tenantId: tenantObjectId,
                whatsappNumberId,
                to: contact.phone,
                message: matchedAction.textMessage,
                source: 'AUTOMATION',
                idempotencyKey,
              });
            }
          } else if (matchedAction.actionType === 'HUMAN_HANDOFF') {
            const minutes = matchedAction.handoffMinutes || 30;
            await conversationHandoffService.pauseBotForHuman(tenantObjectId, conversation._id, minutes);
            if (matchedAction.agentId) {
              await Conversation.updateOne(
                { _id: conversation._id, tenantId: tenantObjectId },
                {
                  $set: {
                    assignmentStatus: 'ASSIGNED',
                    assignmentMethod: 'MANUAL',
                    assignedAgentId: matchedAction.agentId,
                  },
                }
              );
            }
          } else if (matchedAction.actionType === 'FOLLOW_UP') {
            const dueHours = matchedAction.followUpDueHours || 24;
            const dueAt = new Date(Date.now() + dueHours * 60 * 60 * 1000);
            await followUpService.createFollowUp({
              tenantId: tenantObjectId,
              contactId: contact._id,
              conversationId: conversation._id,
              title: matchedAction.followUpTitle || `Follow up for button: ${replyId}`,
              dueAt,
              priority: 'MEDIUM',
              type: 'WHATSAPP_MESSAGE',
              metadata: { source: 'INTERACTIVE_EXPERIENCE' },
            });
          }

          // Atomically update experience telemetry
          await InteractiveExperience.updateOne(
            { _id: experience._id },
            {
              $inc: { executionCount: 1 },
              $set: { lastTriggeredAt: new Date() },
            }
          );

          return {
            triggered: true,
            experienceId: String(experience._id),
            buttonId: replyId,
            actionExecuted: matchedAction.actionType,
          };
        } catch (actionErr) {
          logger.error(`❌ [InteractiveExperience] Failed to execute action for button ${replyId}:`, actionErr);
          throw actionErr;
        }
      } else {
        // Unknown or unconfigured button ID: execute default welcome for Jasper's Market experience or fallback if configured
        logger.info(`⚠️ [InteractiveExperience] Unrecognized button ID "${replyId}". Evaluating fallback.`);
        if (this.isJaspersMarketExperience(experience)) {
          logger.info(`✨ [InteractiveExperience] Unrecognized button ID "${replyId}" on Jasper's Market experience. Re-sending welcome menu.`);
          const welcomeIdempotencyKey = `interactive_welcome:${messageDoc._id}:${experience._id}`;
          if (whatsappNumberId) {
            await whatsappOutboundService.sendInteractiveButtonMessage({
              tenantId: tenantObjectId,
              whatsappNumberId,
              to: contact.phone,
              bodyText: experience.welcomeMessage.bodyText,
              headerText: experience.welcomeMessage.headerText,
              footerText: experience.welcomeMessage.footerText,
              buttons: experience.welcomeMessage.buttons,
              source: 'AUTOMATION',
              idempotencyKey: welcomeIdempotencyKey,
            });

            await InteractiveExperience.updateOne(
              { _id: experience._id },
              {
                $inc: { executionCount: 1 },
                $set: { lastTriggeredAt: new Date() },
              }
            );

            return {
              triggered: true,
              experienceId: String(experience._id),
              buttonId: replyId,
              actionExecuted: 'SEND_WELCOME_INTERACTIVE',
            };
          }
        } else if (experience.fallbackAction?.enabled) {
          const fallback = experience.fallbackAction;
          const fallbackIdempotencyKey = `interactive_fallback:${messageDoc._id}:${experience._id}:${replyId}`;

          if (fallback.actionType === 'TEXT' && fallback.textMessage && whatsappNumberId) {
            await whatsappOutboundService.sendTextMessage({
              tenantId: tenantObjectId,
              whatsappNumberId,
              to: contact.phone,
              message: fallback.textMessage,
              source: 'AUTOMATION',
              idempotencyKey: fallbackIdempotencyKey,
            });
          } else if (fallback.actionType === 'TEMPLATE' && fallback.templateId && whatsappNumberId) {
            await whatsappOutboundService.sendTemplateMessage({
              tenantId: tenantObjectId,
              whatsappNumberId,
              to: contact.phone,
              templateId: fallback.templateId,
              headerImage: fallback.templateHeaderImage,
              source: 'AUTOMATION',
              idempotencyKey: fallbackIdempotencyKey,
            });
          } else if (fallback.actionType === 'HUMAN_HANDOFF') {
            await conversationHandoffService.pauseBotForHuman(
              tenantObjectId,
              conversation._id,
              fallback.handoffMinutes || 30
            );
          }

          return {
            triggered: true,
            experienceId: String(experience._id),
            buttonId: replyId,
            actionExecuted: 'FALLBACK_' + fallback.actionType,
          };
        }

        return { triggered: false, skippedReason: 'Button ID not recognized and fallback disabled' };
      }
    }

    // ------------------------------------------------------------------------
    // CASE B: Inbound Text Message -> Evaluate Trigger Keywords for Welcome Experience
    // ------------------------------------------------------------------------
    const messageText = (messageDoc.content?.text || '').trim();
    if (messageText && whatsappNumberId) {
      const activeExperiences = await InteractiveExperience.find({
        tenantId: tenantObjectId,
        enabled: true,
      }).sort({ updatedAt: -1, _id: -1 });

      const match = this.findMatchingExperience(activeExperiences, messageText);

      let targetExp: IInteractiveExperience | null = null;
      if (match) {
        targetExp = match.experience;
        logger.info(
          `✨ [InteractiveExperience] Deterministic keyword match (${match.matchType}): "${match.matchedKeyword}" for experience "${targetExp.name}"`
        );
      } else {
        // Meta Jasper's Market sample default behavior: inbound messages that do not match
        // one of the configured reply IDs receive the welcome menu.
        const jasperExp = activeExperiences.find((e) => this.isJaspersMarketExperience(e));
        if (jasperExp) {
          targetExp = jasperExp;
          logger.info(
            `✨ [InteractiveExperience] Default welcome behavior for Jasper's Market experience "${jasperExp.name}" triggered on inbound text.`
          );
        }
      }

      if (targetExp) {
        const welcomeIdempotencyKey = `interactive_welcome:${messageDoc._id}:${targetExp._id}`;

        await whatsappOutboundService.sendInteractiveButtonMessage({
          tenantId: tenantObjectId,
          whatsappNumberId,
          to: contact.phone,
          bodyText: targetExp.welcomeMessage.bodyText,
          headerText: targetExp.welcomeMessage.headerText,
          footerText: targetExp.welcomeMessage.footerText,
          buttons: targetExp.welcomeMessage.buttons,
          source: 'AUTOMATION',
          idempotencyKey: welcomeIdempotencyKey,
        });

        await InteractiveExperience.updateOne(
          { _id: targetExp._id },
          {
            $inc: { executionCount: 1 },
            $set: { lastTriggeredAt: new Date() },
          }
        );

        return {
          triggered: true,
          experienceId: String(targetExp._id),
          actionExecuted: 'SEND_WELCOME_INTERACTIVE',
        };
      }
    }

    return { triggered: false, skippedReason: 'No interactive reply or trigger keyword matched' };
  }
}

export const interactiveExperienceService = new InteractiveExperienceService();
