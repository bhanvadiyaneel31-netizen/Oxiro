import vm from 'vm';
import { Types } from 'mongoose';
import {
  AutoReplyRule,
  IAutoReplyRule,
  IWorkingHourSchedule,
  MatchType,
  TriggerType,
  BusinessHoursPolicy,
  IContact,
  IConversation,
  IMessage,
  Contact,
  Conversation,
} from '../../models';
import { ResponseIntent } from '../../models/Response';
import { responseCorrelationService } from '../response/responseCorrelation.service';
import { whatsappOutboundService } from '../outbound/whatsappOutbound.service';
import { conversationHandoffService } from '../inbox/conversationHandoff.service';
import { followUpService } from '../response/followUp.service';
import { inboxEventsService } from '../inbox/inboxEvents.service';
import { getRedisClient, isRedisConnected } from '../../config/redis';
import { logger } from '../../utils/logger';

export interface CreateAutoReplyRuleInput {
  name: string;
  description?: string;
  enabled?: boolean;
  priority?: number;
  triggerType: TriggerType;
  keywords?: string[];
  matchType?: MatchType;
  intents?: ResponseIntent[];
  businessHoursPolicy?: BusinessHoursPolicy;
  timezone?: string;
  workingHours?: IWorkingHourSchedule[];
  actions: IAutoReplyRule['actions'];
  cooldownMinutes?: number;
  stopProcessing?: boolean;
}

export interface UpdateAutoReplyRuleInput extends Partial<CreateAutoReplyRuleInput> {}

export interface ListAutoReplyRulesOptions {
  page?: number;
  limit?: number;
  search?: string;
  enabled?: boolean;
  triggerType?: TriggerType;
}

export interface BusinessHoursCheckResult {
  isWithinHours: boolean;
  localTimeStr: string;
  dayOfWeek: number;
  scheduleForDay?: IWorkingHourSchedule;
  timezone: string;
}

export interface RuleMatchResult {
  matched: boolean;
  reason?: string;
  matchedKeyword?: string;
  matchedIntent?: ResponseIntent;
  businessHoursResult: BusinessHoursCheckResult;
}

export interface RuleSimulationResult {
  ruleId: string;
  ruleName: string;
  priority: number;
  triggerType: TriggerType;
  enabled: boolean;
  businessHoursPolicy: BusinessHoursPolicy;
  matchResult: RuleMatchResult;
  cooldownActive: boolean;
  wouldExecute: boolean;
  actionsPreview: Record<string, unknown>;
}

export interface SimulationReport {
  timestamp: string;
  input: {
    messageText: string;
    classifiedIntent: ResponseIntent;
    simulatedDate: string;
    contactId?: string;
  };
  totalRulesEvaluated: number;
  matchedRule: RuleSimulationResult | null;
  ruleEvaluations: RuleSimulationResult[];
}

export interface ProcessAutoReplyParams {
  tenantId: Types.ObjectId | string;
  contact: IContact;
  conversation: IConversation;
  messageDoc: IMessage;
  whatsappNumberId?: Types.ObjectId | string;
}

export interface ProcessAutoReplyResult {
  triggered: boolean;
  ruleId?: string;
  ruleName?: string;
  actionsExecuted: string[];
  skippedReason?: string;
}

export class AutoReplyService {
  // Cooldown tracker: `${tenantId}:${ruleId}:${contactId}` -> expiry epoch timestamp
  private readonly cooldownCache = new Map<string, number>();

  /**
   * Helper to normalize keywords for safe matching:
   * Strips excessive whitespace, normalizes Unicode (NFKC), and converts to lowercase.
   */
  public normalizeText(text: string): string {
    if (!text || typeof text !== 'string') return '';
    return text.normalize('NFKC').toLowerCase().trim();
  }

  /**
   * Helper to sanitize and deduplicate a list of keywords
   */
  public sanitizeKeywords(keywords: string[] = []): string[] {
    const seen = new Set<string>();
    const cleaned: string[] = [];

    for (const kw of keywords) {
      if (!kw || typeof kw !== 'string') continue;
      const normalized = this.normalizeText(kw);
      if (normalized.length > 0 && !seen.has(normalized)) {
        seen.add(normalized);
        cleaned.push(normalized);
      }
    }

    return cleaned;
  }

  /**
   * Validates regex patterns to prevent syntax crashes or catastrophic backtracking (ReDoS)
   */
  public validateRegexPattern(pattern: string): { valid: boolean; error?: string } {
    if (!pattern || typeof pattern !== 'string') {
      return { valid: false, error: 'Pattern must be a non-empty string' };
    }

    if (pattern.length > 150) {
      return { valid: false, error: 'Regex pattern must not exceed 150 characters' };
    }

    // Reject dangerous nested quantifiers: (a+)+, (a*)*, (x+){2,}
    const nestedQuantifierRegex = /\([^)]*([*+]|\{\d+,?\d*\})[^)]*\)([*+]|\{\d+,?\d*\})/;
    if (nestedQuantifierRegex.test(pattern)) {
      return { valid: false, error: 'Regex pattern contains nested quantifiers with high risk of catastrophic backtracking (ReDoS)' };
    }

    try {
      new RegExp(pattern, 'iu');
    } catch (err: any) {
      return { valid: false, error: err.message || 'Invalid regular expression' };
    }

    // Dynamic execution probe with adversarial suffix to verify no catastrophic backtracking
    const adversarialProbe = 'a'.repeat(35) + '!';
    try {
      const script = new vm.Script('rx.test(text)');
      const context = vm.createContext({ rx: new RegExp(pattern, 'iu'), text: adversarialProbe });
      script.runInContext(context, { timeout: 30 });
    } catch (probeErr: any) {
      if (probeErr.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
        return { valid: false, error: 'Regex pattern exhibits catastrophic backtracking (timed out on test probe)' };
      }
    }

    return { valid: true };
  }

  /**
   * Bounded regex execution using Node.js vm to protect against catastrophic backtracking (ReDoS)
   */
  public safeRegexTest(pattern: string, text: string, timeoutMs: number = 50): boolean {
    if (!pattern || typeof text !== 'string') return false;
    if (pattern.length > 150) return false;

    try {
      const rx = new RegExp(pattern, 'iu');
      const script = new vm.Script('rx.test(text)');
      const context = vm.createContext({ rx, text });
      return script.runInContext(context, { timeout: timeoutMs });
    } catch (err: any) {
      if (err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
        logger.warn(`⚠️ [AutoReply] Regex execution timed out (> ${timeoutMs}ms) for pattern: ${pattern.slice(0, 30)}...`);
      }
      return false;
    }
  }

  /**
   * Evaluates if a given date/time falls within the rule's configured business hours.
   * Accurately supports IANA timezones and overnight shifts (e.g. 22:00 to 04:00) with next-day rollover.
   */
  public evaluateBusinessHours(rule: IAutoReplyRule, date: Date = new Date()): BusinessHoursCheckResult {
    let timezone = rule.timezone || 'UTC';
    let parts: Intl.DateTimeFormatPart[];

    try {
      const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
      parts = dtf.formatToParts(date);
    } catch (_tzErr) {
      // Fallback to UTC if timezone is invalid
      timezone = 'UTC';
      const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
      parts = dtf.formatToParts(date);
    }

    const weekdayStr = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
    const hourStr = parts.find((p) => p.type === 'hour')?.value || '00';
    const minuteStr = parts.find((p) => p.type === 'minute')?.value || '00';

    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    const dayOfWeek = weekdayMap[weekdayStr] ?? 1;

    const currentHour = parseInt(hourStr, 10);
    const currentMin = parseInt(minuteStr, 10);
    const currentTotalMinutes = currentHour * 60 + currentMin;
    const localTimeStr = `${String(currentHour).padStart(2, '0')}:${String(currentMin).padStart(2, '0')}`;

    const workingHours = rule.workingHours || [];
    const scheduleToday = workingHours.find((s) => s.dayOfWeek === dayOfWeek);

    // Check 1: Active shift that started today
    if (scheduleToday && scheduleToday.isOpen) {
      const [openH, openM] = (scheduleToday.openTime || '09:00').split(':').map((v) => parseInt(v, 10));
      const [closeH, closeM] = (scheduleToday.closeTime || '18:00').split(':').map((v) => parseInt(v, 10));
      const openMinutes = openH * 60 + openM;
      const closeMinutes = closeH * 60 + closeM;

      if (openMinutes <= closeMinutes) {
        if (currentTotalMinutes >= openMinutes && currentTotalMinutes < closeMinutes) {
          return {
            isWithinHours: true,
            localTimeStr,
            dayOfWeek,
            scheduleForDay: scheduleToday,
            timezone,
          };
        }
      } else {
        // Overnight shift starting today (before midnight)
        if (currentTotalMinutes >= openMinutes) {
          return {
            isWithinHours: true,
            localTimeStr,
            dayOfWeek,
            scheduleForDay: scheduleToday,
            timezone,
          };
        }
      }
    }

    // Check 2: Active overnight shift that started yesterday and rolls over into today
    const yesterdayDayOfWeek = (dayOfWeek + 6) % 7;
    const scheduleYesterday = workingHours.find((s) => s.dayOfWeek === yesterdayDayOfWeek);
    if (scheduleYesterday && scheduleYesterday.isOpen) {
      const [openH, openM] = (scheduleYesterday.openTime || '09:00').split(':').map((v) => parseInt(v, 10));
      const [closeH, closeM] = (scheduleYesterday.closeTime || '18:00').split(':').map((v) => parseInt(v, 10));
      const openMinutes = openH * 60 + openM;
      const closeMinutes = closeH * 60 + closeM;

      if (openMinutes > closeMinutes && currentTotalMinutes < closeMinutes) {
        return {
          isWithinHours: true,
          localTimeStr,
          dayOfWeek,
          scheduleForDay: scheduleYesterday,
          timezone,
        };
      }
    }

    return {
      isWithinHours: false,
      localTimeStr,
      dayOfWeek,
      scheduleForDay: scheduleToday,
      timezone,
    };
  }

  /**
   * Evaluates policy compliance based on rule's businessHoursPolicy:
   * 'ALWAYS' -> passes unconditionally
   * 'WITHIN_HOURS' -> passes only during open business hours
   * 'OUTSIDE_HOURS' -> passes only outside business hours (e.g. out-of-office message)
   */
  public checkBusinessHoursPolicy(rule: IAutoReplyRule, date: Date = new Date()): BusinessHoursCheckResult & { policyPasses: boolean } {
    const hoursResult = this.evaluateBusinessHours(rule, date);
    let policyPasses = true;

    if (rule.businessHoursPolicy === 'WITHIN_HOURS') {
      policyPasses = hoursResult.isWithinHours;
    } else if (rule.businessHoursPolicy === 'OUTSIDE_HOURS') {
      policyPasses = !hoursResult.isWithinHours;
    }

    return {
      ...hoursResult,
      policyPasses,
    };
  }

  /**
   * Matches keyword triggers against normalized inbound message text
   */
  public matchKeywords(
    text: string,
    keywords: string[],
    matchType: MatchType
  ): { matched: boolean; matchedKeyword?: string } {
    if (!keywords || keywords.length === 0) {
      return { matched: false };
    }

    const normalizedText = this.normalizeText(text);
    if (!normalizedText) {
      return { matched: false };
    }

    // Strip common punctuation for fuzzy exact matches (e.g. "pricing!" -> "pricing")
    const punctuationCleanedText = normalizedText.replace(/[^\p{L}\p{N}\s]/gu, '').trim();

    for (const kw of keywords) {
      const normalizedKw = this.normalizeText(kw);
      if (!normalizedKw) continue;

      if (matchType === 'EXACT') {
        if (normalizedText === normalizedKw || punctuationCleanedText === normalizedKw) {
          return { matched: true, matchedKeyword: kw };
        }
      } else if (matchType === 'CONTAINS') {
        // Match if keyword is substring or whole token
        if (normalizedText.includes(normalizedKw) || punctuationCleanedText.includes(normalizedKw)) {
          return { matched: true, matchedKeyword: kw };
        }
      } else if (matchType === 'STARTS_WITH') {
        if (normalizedText.startsWith(normalizedKw) || punctuationCleanedText.startsWith(normalizedKw)) {
          return { matched: true, matchedKeyword: kw };
        }
      } else if (matchType === 'REGEX') {
        const matches = this.safeRegexTest(kw, text) || this.safeRegexTest(kw, normalizedText);
        if (matches) {
          return { matched: true, matchedKeyword: kw };
        }
      }
    }

    return { matched: false };
  }

  /**
   * Comprehensive rule evaluation against an incoming message and context
   */
  public evaluateRuleMatch(
    rule: IAutoReplyRule,
    text: string,
    classifiedIntent: ResponseIntent,
    date: Date = new Date()
  ): RuleMatchResult {
    const hoursCheck = this.checkBusinessHoursPolicy(rule, date);

    if (!hoursCheck.policyPasses) {
      const condition = rule.businessHoursPolicy === 'WITHIN_HOURS' ? 'within business hours' : 'outside business hours';
      return {
        matched: false,
        reason: `Rule policy requires execution ${condition}. Current local time is ${hoursCheck.localTimeStr} (open: ${hoursCheck.scheduleForDay?.openTime}-${hoursCheck.scheduleForDay?.closeTime}).`,
        businessHoursResult: hoursCheck,
      };
    }

    if (rule.triggerType === 'KEYWORD') {
      const kwMatch = this.matchKeywords(text, rule.keywords, rule.matchType);
      if (!kwMatch.matched) {
        return {
          matched: false,
          reason: `No keyword matched under mode '${rule.matchType}'.`,
          businessHoursResult: hoursCheck,
        };
      }
      return {
        matched: true,
        matchedKeyword: kwMatch.matchedKeyword,
        businessHoursResult: hoursCheck,
      };
    }

    if (rule.triggerType === 'INTENT') {
      if (!rule.intents || rule.intents.length === 0) {
        return {
          matched: false,
          reason: 'Rule has no intents configured.',
          businessHoursResult: hoursCheck,
        };
      }
      if (rule.intents.includes(classifiedIntent)) {
        return {
          matched: true,
          matchedIntent: classifiedIntent,
          businessHoursResult: hoursCheck,
        };
      }
      return {
        matched: false,
        reason: `Classified intent '${classifiedIntent}' is not among configured intents [${rule.intents.join(', ')}].`,
        businessHoursResult: hoursCheck,
      };
    }

    if (rule.triggerType === 'DEFAULT_FALLBACK') {
      return {
        matched: true,
        reason: 'Default fallback trigger matched.',
        businessHoursResult: hoursCheck,
      };
    }

    return {
      matched: false,
      reason: 'Unknown trigger type.',
      businessHoursResult: hoursCheck,
    };
  }

  /**
   * Evaluates if cooldown is currently active for this contact and rule across workers (Redis + fallback cache)
   */
  public async isCooldownActive(tenantId: string, ruleId: string, contactId: string): Promise<boolean> {
    const redisKey = `oxiro:autoreply:cooldown:${tenantId}:${ruleId}:${contactId}`;
    const localKey = `${tenantId}:${ruleId}:${contactId}`;

    // 1. Try Redis first if available
    try {
      if (isRedisConnected()) {
        const client = getRedisClient();
        const exists = await client.exists(redisKey);
        if (exists === 1) return true;
      }
    } catch (err: any) {
      logger.warn('⚠️ [AutoReply] Redis error checking cooldown, falling back to local cache:', err.message);
    }

    // 2. Check local fallback cache
    const expiresAt = this.cooldownCache.get(localKey);
    if (!expiresAt) return false;

    if (Date.now() >= expiresAt) {
      this.cooldownCache.delete(localKey);
      return false;
    }

    return true;
  }

  /**
   * Atomically acquires cooldown claim across workers using Redis SET NX EX,
   * falling back safely to local in-memory claim if Redis is unreachable.
   * Returns true if claimed, false if already claimed / cooldown active.
   */
  public async acquireCooldownClaim(
    tenantId: string,
    ruleId: string,
    contactId: string,
    cooldownMinutes: number
  ): Promise<boolean> {
    if (cooldownMinutes <= 0) return true;

    const redisKey = `oxiro:autoreply:cooldown:${tenantId}:${ruleId}:${contactId}`;
    const localKey = `${tenantId}:${ruleId}:${contactId}`;
    const ttlSeconds = Math.max(1, Math.round(cooldownMinutes * 60));
    const expiresAt = Date.now() + ttlSeconds * 1000;

    // 1. Try Redis atomic claim with NX (only set if key does not exist)
    try {
      if (isRedisConnected()) {
        const client = getRedisClient();
        const result = await client.set(redisKey, '1', 'EX', ttlSeconds, 'NX');
        if (result === 'OK') {
          this.cooldownCache.set(localKey, expiresAt);
          return true;
        } else {
          this.cooldownCache.set(localKey, expiresAt);
          return false;
        }
      }
    } catch (err: any) {
      logger.warn('⚠️ [AutoReply] Redis error acquiring cooldown claim, falling back to local cache:', err.message);
    }

    // 2. Safe local fallback policy: if Redis is disconnected, use process-local atomic claim
    const currentLocal = this.cooldownCache.get(localKey);
    if (currentLocal && Date.now() < currentLocal) {
      return false;
    }

    this.cooldownCache.set(localKey, expiresAt);

    // Evict expired entries if cache grows large
    if (this.cooldownCache.size > 10000) {
      const now = Date.now();
      for (const [k, v] of this.cooldownCache.entries()) {
        if (now >= v) this.cooldownCache.delete(k);
      }
    }

    return true;
  }

  /**
   * Sets cooldown for contact and rule
   */
  public async recordCooldown(tenantId: string, ruleId: string, contactId: string, cooldownMinutes: number): Promise<void> {
    await this.acquireCooldownClaim(tenantId, ruleId, contactId, cooldownMinutes);
  }

  /**
   * Process an inbound message through the Auto Reply engine
   */
  public async processInboundAutoReply(params: ProcessAutoReplyParams): Promise<ProcessAutoReplyResult> {
    const { tenantId, contact, conversation, messageDoc, whatsappNumberId } = params;
    const tenantStr = String(tenantId);
    const tenantObjectId = new Types.ObjectId(tenantStr);

    // 1. Invariant: Only inbound messages trigger auto-replies
    if (messageDoc.direction !== 'INBOUND') {
      return { triggered: false, actionsExecuted: [], skippedReason: 'Message is not INBOUND' };
    }

    const messageText = messageDoc.content?.text || messageDoc.content?.caption || '';

    // 2. Invariant: Never auto-reply to opted-out contacts or STOP directives
    const classifiedIntent = responseCorrelationService.classifyIntent(messageText);
    if (contact.optedOut || classifiedIntent === 'OPT_OUT') {
      logger.info('🛑 [AutoReply] Suppressed: Contact has opted out or sent opt-out keyword', {
        tenantId: tenantStr,
        contactId: String(contact._id),
      });
      return { triggered: false, actionsExecuted: [], skippedReason: 'Contact is opted out' };
    }

    // 3. Invariant: Never auto-reply if bot is paused (human handoff active)
    if (conversationHandoffService.isBotPaused(conversation)) {
      logger.info('🤖⏸️ [AutoReply] Suppressed: Bot is paused for human agent in this conversation', {
        tenantId: tenantStr,
        conversationId: String(conversation._id),
      });
      return { triggered: false, actionsExecuted: [], skippedReason: 'Bot paused for human agent' };
    }

    // 4. Fetch enabled rules for tenant ordered by priority desc, updatedAt desc, _id desc
    const rules = await AutoReplyRule.find({
      tenantId: tenantObjectId,
      enabled: true,
    }).sort({ priority: -1, updatedAt: -1, _id: -1 });

    if (rules.length === 0) {
      return { triggered: false, actionsExecuted: [], skippedReason: 'No enabled rules found' };
    }

    const now = messageDoc.createdAt || new Date();
    const contactIdStr = String(contact._id);

    // 5. Evaluate rules in deterministic precedence order
    for (const rule of rules) {
      const ruleIdStr = String(rule._id);

      // Cooldown pre-check to prevent unnecessary evaluation if active
      if (rule.cooldownMinutes > 0) {
        const inCooldown = await this.isCooldownActive(tenantStr, ruleIdStr, contactIdStr);
        if (inCooldown) {
          logger.debug(`⏳ [AutoReply] Rule '${rule.name}' skipped: Cooldown active for contact ${contactIdStr}`);
          continue;
        }
      }

      const matchResult = this.evaluateRuleMatch(rule, messageText, classifiedIntent, now);
      if (!matchResult.matched) {
        continue;
      }

      // Atomically claim cooldown slot across workers before executing any actions
      if (rule.cooldownMinutes > 0) {
        const claimed = await this.acquireCooldownClaim(tenantStr, ruleIdStr, contactIdStr, rule.cooldownMinutes);
        if (!claimed) {
          logger.info(`⏳ [AutoReply] Rule '${rule.name}' skipped: Cooldown already claimed concurrently by another worker`);
          continue;
        }
      }

      // MATCH FOUND! Execute configured actions
      logger.info(`✨ [AutoReply] Rule matched: '${rule.name}' (priority: ${rule.priority}) for contact ${contact.phone}`);
      const actionsExecuted: string[] = [];
      let ruleExecutionError: any = null;

      try {
        // Action 1: Send Approved Text Reply (with deterministic idempotency key)
        if (rule.actions.sendReply?.enabled && rule.actions.sendReply.message) {
          if (whatsappNumberId) {
            const sendReplyIdempotencyKey = `autoreply:${messageDoc._id}:${rule._id}:reply`;
            await whatsappOutboundService.sendTextMessage({
              tenantId: tenantObjectId,
              whatsappNumberId,
              to: contact.phone,
              message: rule.actions.sendReply.message,
              source: 'AUTOMATION',
              idempotencyKey: sendReplyIdempotencyKey,
            });
            actionsExecuted.push('SEND_REPLY');
          } else {
            logger.warn(`⚠️ [AutoReply] Cannot send reply: No whatsappNumberId provided`);
          }
        }

        // Action 2: Assign Agent
        if (rule.actions.assignAgent?.enabled) {
          const targetAgentId = rule.actions.assignAgent.agentId;
          await Conversation.updateOne(
            { _id: conversation._id, tenantId: tenantObjectId },
            {
              $set: {
                assignmentStatus: 'ASSIGNED',
                assignmentMethod: 'MANUAL',
                assignedAgentId: targetAgentId || null,
              },
            }
          );
          actionsExecuted.push('ASSIGN_AGENT');
        }

        // Action 3: Pause Bot (Human Handoff)
        if (rule.actions.pauseBot?.enabled) {
          const minutes = rule.actions.pauseBot.handoffMinutes || 30;
          await conversationHandoffService.pauseBotForHuman(tenantObjectId, conversation._id, minutes);
          actionsExecuted.push('PAUSE_BOT');
        }

        // Action 4: Create Scheduled Follow-up (with deterministic idempotency key)
        if (rule.actions.createFollowUp?.enabled) {
          const dueHours = rule.actions.createFollowUp.dueInHours || 24;
          const dueAt = new Date(Date.now() + dueHours * 60 * 60 * 1000);
          const followUpIdempotencyKey = `autoreply:${messageDoc._id}:${rule._id}:followup`;
          await followUpService.createFollowUp({
            tenantId: tenantObjectId,
            contactId: contact._id,
            conversationId: conversation._id,
            title: rule.actions.createFollowUp.title || `Follow up: ${rule.name}`,
            dueAt,
            priority: rule.actions.createFollowUp.priority || 'MEDIUM',
            type: rule.actions.createFollowUp.type || 'WHATSAPP_MESSAGE',
            description: `Auto-generated follow-up from automation rule: ${rule.name}`,
            idempotencyKey: followUpIdempotencyKey,
          });
          actionsExecuted.push('CREATE_FOLLOW_UP');
        }

        // Action 5: Add Contact Tags
        if (rule.actions.addTags?.enabled && rule.actions.addTags.tags?.length) {
          await Contact.updateOne(
            { _id: contact._id, tenantId: tenantObjectId },
            {
              $addToSet: { tags: { $each: rule.actions.addTags.tags } },
            }
          );
          actionsExecuted.push('ADD_TAGS');
        }
      } catch (execErr: any) {
        ruleExecutionError = execErr;
        logger.error(`❌ [AutoReply] Failed executing actions for rule '${rule.name}':`, execErr);
      }

      // Record rule stats & SSE event if any actions succeeded
      try {
        if (actionsExecuted.length > 0) {
          await AutoReplyRule.updateOne(
            { _id: rule._id, tenantId: tenantObjectId },
            {
              $inc: { executionCount: 1 },
              $set: { lastTriggeredAt: new Date() },
            }
          );

          // Emit real-time SSE notification
          inboxEventsService.emitToTenant(tenantObjectId, 'autoreply.triggered', {
            ruleId: ruleIdStr,
            ruleName: rule.name,
            conversationId: String(conversation._id),
            contactId: contactIdStr,
            actionsExecuted,
            triggeredAt: new Date().toISOString(),
          });
        }
      } catch (postErr: any) {
        logger.warn('⚠️ [AutoReply] Error recording rule statistics or emitting SSE event:', postErr.message);
      }

      // PRECEDENCE BARRIER:
      // When stopProcessing is true (default), we MUST halt rule processing
      // and never evaluate lower-priority rules, even if an action partially failed!
      if (rule.stopProcessing) {
        return {
          triggered: actionsExecuted.length > 0,
          ruleId: ruleIdStr,
          ruleName: rule.name,
          actionsExecuted,
          ...(ruleExecutionError ? { skippedReason: `Action execution error: ${ruleExecutionError.message || ruleExecutionError}` } : {}),
        };
      }
    }

    return { triggered: false, actionsExecuted: [], skippedReason: 'No rules matched conditions' };
  }

  /**
   * Dry-Run / Preview Simulator:
   * Evaluates rules against hypothetical text/date without sending WhatsApp messages or mutating database.
   */
  public async simulate(params: {
    tenantId: Types.ObjectId | string;
    messageText: string;
    classifiedIntent?: ResponseIntent;
    simulatedDate?: string | Date;
    contactId?: string;
  }): Promise<SimulationReport> {
    const { tenantId, messageText, contactId } = params;
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const now = params.simulatedDate ? new Date(params.simulatedDate) : new Date();

    const intent = params.classifiedIntent || responseCorrelationService.classifyIntent(messageText);

    const rules = await AutoReplyRule.find({
      tenantId: tenantObjectId,
    }).sort({ priority: -1, updatedAt: -1, _id: -1 });

    const evaluations: RuleSimulationResult[] = [];
    let matchedWinner: RuleSimulationResult | null = null;

    for (const rule of rules) {
      const ruleIdStr = String(rule._id);
      const isCooldown = contactId && rule.cooldownMinutes > 0 ? await this.isCooldownActive(String(tenantId), ruleIdStr, contactId) : false;

      let matchResult: RuleMatchResult;
      if (!rule.enabled) {
        matchResult = {
          matched: false,
          reason: 'Rule is disabled.',
          businessHoursResult: this.evaluateBusinessHours(rule, now),
        };
      } else {
        matchResult = this.evaluateRuleMatch(rule, messageText, intent, now);
      }

      const wouldExecute = rule.enabled && matchResult.matched && !isCooldown && (!matchedWinner || !matchedWinner.wouldExecute);

      const simResult: RuleSimulationResult = {
        ruleId: ruleIdStr,
        ruleName: rule.name,
        priority: rule.priority,
        triggerType: rule.triggerType,
        enabled: rule.enabled,
        businessHoursPolicy: rule.businessHoursPolicy,
        matchResult,
        cooldownActive: isCooldown,
        wouldExecute,
        actionsPreview: {
          sendReply: rule.actions.sendReply?.enabled ? rule.actions.sendReply.message : null,
          assignAgent: rule.actions.assignAgent?.enabled ? rule.actions.assignAgent.agentId : null,
          pauseBotMinutes: rule.actions.pauseBot?.enabled ? rule.actions.pauseBot.handoffMinutes : null,
          createFollowUp: rule.actions.createFollowUp?.enabled ? rule.actions.createFollowUp.title : null,
          addTags: rule.actions.addTags?.enabled ? rule.actions.addTags.tags : null,
        },
      };

      evaluations.push(simResult);

      if (wouldExecute && !matchedWinner) {
        matchedWinner = simResult;
      }
    }

    return {
      timestamp: new Date().toISOString(),
      input: {
        messageText,
        classifiedIntent: intent,
        simulatedDate: now.toISOString(),
        contactId,
      },
      totalRulesEvaluated: rules.length,
      matchedRule: matchedWinner,
      ruleEvaluations: evaluations,
    };
  }

  // ─── CRUD Operations ──────────────────────────────────────────────────────────

  public async createRule(tenantId: Types.ObjectId | string, input: CreateAutoReplyRuleInput): Promise<IAutoReplyRule> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));

    // Keyword sanitization
    const keywords = this.sanitizeKeywords(input.keywords || []);
    if (input.triggerType === 'KEYWORD' && keywords.length === 0) {
      throw new Error('At least one keyword is required when trigger type is KEYWORD.');
    }

    // Regex safety validation
    if (input.matchType === 'REGEX' && keywords.length > 0) {
      for (const kw of keywords) {
        const check = this.validateRegexPattern(kw);
        if (!check.valid) {
          throw new Error(`Invalid regular expression in keyword "${kw}": ${check.error}`);
        }
      }
    }

    const rule = await AutoReplyRule.create({
      ...input,
      tenantId: tenantObjectId,
      keywords,
    });

    inboxEventsService.emitToTenant(tenantObjectId, 'autoreply.rule_created', {
      ruleId: String(rule._id),
      name: rule.name,
    });

    return rule;
  }

  public async listRules(
    tenantId: Types.ObjectId | string,
    options: ListAutoReplyRulesOptions = {}
  ): Promise<{ rules: IAutoReplyRule[]; total: number; page: number; totalPages: number }> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 20));
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = { tenantId: tenantObjectId };

    if (typeof options.enabled === 'boolean') {
      filter.enabled = options.enabled;
    }

    if (options.triggerType) {
      filter.triggerType = options.triggerType;
    }

    if (options.search && options.search.trim()) {
      const searchRegex = new RegExp(options.search.trim(), 'i');
      filter.$or = [{ name: searchRegex }, { description: searchRegex }, { keywords: searchRegex }];
    }

    const [rules, total] = await Promise.all([
      AutoReplyRule.find(filter).sort({ priority: -1, updatedAt: -1, _id: -1 }).skip(skip).limit(limit),
      AutoReplyRule.countDocuments(filter),
    ]);

    return {
      rules,
      total,
      page,
      totalPages: Math.ceil(total / limit),
    };
  }

  public async getRuleById(tenantId: Types.ObjectId | string, ruleId: Types.ObjectId | string): Promise<IAutoReplyRule | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const ruleObjectId = new Types.ObjectId(String(ruleId));
    return AutoReplyRule.findOne({ _id: ruleObjectId, tenantId: tenantObjectId });
  }

  public async updateRule(
    tenantId: Types.ObjectId | string,
    ruleId: Types.ObjectId | string,
    input: UpdateAutoReplyRuleInput
  ): Promise<IAutoReplyRule | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const ruleObjectId = new Types.ObjectId(String(ruleId));

    const updatePayload: Record<string, unknown> = { ...input };

    if (input.keywords) {
      updatePayload.keywords = this.sanitizeKeywords(input.keywords);
    }

    if (input.matchType === 'REGEX' && updatePayload.keywords) {
      for (const kw of updatePayload.keywords as string[]) {
        const check = this.validateRegexPattern(kw);
        if (!check.valid) {
          throw new Error(`Invalid regular expression in keyword "${kw}": ${check.error}`);
        }
      }
    }

    const updated = await AutoReplyRule.findOneAndUpdate(
      { _id: ruleObjectId, tenantId: tenantObjectId },
      { $set: updatePayload },
      { new: true, runValidators: true }
    );

    if (updated) {
      inboxEventsService.emitToTenant(tenantObjectId, 'autoreply.rule_updated', {
        ruleId: String(updated._id),
        name: updated.name,
      });
    }

    return updated;
  }

  public async toggleRule(
    tenantId: Types.ObjectId | string,
    ruleId: Types.ObjectId | string,
    enabled: boolean
  ): Promise<IAutoReplyRule | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const ruleObjectId = new Types.ObjectId(String(ruleId));

    const updated = await AutoReplyRule.findOneAndUpdate(
      { _id: ruleObjectId, tenantId: tenantObjectId },
      { $set: { enabled } },
      { new: true }
    );

    if (updated) {
      inboxEventsService.emitToTenant(tenantObjectId, 'autoreply.rule_updated', {
        ruleId: String(updated._id),
        name: updated.name,
        enabled: updated.enabled,
      });
    }

    return updated;
  }

  public async deleteRule(tenantId: Types.ObjectId | string, ruleId: Types.ObjectId | string): Promise<boolean> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const ruleObjectId = new Types.ObjectId(String(ruleId));

    const result = await AutoReplyRule.deleteOne({ _id: ruleObjectId, tenantId: tenantObjectId });
    if (result.deletedCount > 0) {
      inboxEventsService.emitToTenant(tenantObjectId, 'autoreply.rule_deleted', {
        ruleId: String(ruleObjectId),
      });
      return true;
    }
    return false;
  }
}

export const autoReplyService = new AutoReplyService();
