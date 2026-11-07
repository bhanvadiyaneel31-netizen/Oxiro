import { Types } from 'mongoose';
import { getRedisClient } from '../../config/redis';
import { logger } from '../../utils/logger';
import {
  OutboundEligibilityError,
  OutboundEligibilityResult,
  OutboundEligibilityRule,
} from '../outbound/outboundEligibility.service';

export interface OutboundRateLimitOptions {
  maxPerNumber?: number;
  windowNumberSec?: number;
  maxPerTenant?: number;
  windowTenantSec?: number;
  maxMarketingPerPeriod?: number;
  periodMarketingSec?: number;
  periodLabel?: string;
}

export interface CheckRateLimitParams {
  tenantId: string | Types.ObjectId;
  whatsappNumberId: string | Types.ObjectId;
  contactId?: string | Types.ObjectId;
  category?: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | string;
  idempotencyKey?: string;
  rateLimitOptions?: OutboundRateLimitOptions;
  isWindowOpen?: boolean;
}

export interface OutboundRateLimitResult {
  allowed: boolean;
  rule: OutboundEligibilityRule;
  reason: string;
  retryAfterSec?: number;
  isWindowOpen?: boolean;
}

/**
 * Atomic Redis Lua script for multi-tier rate limiting and frequency capping.
 *
 * KEYS:
 *  1: number_rate_key (tenant-scoped per WhatsApp number)
 *  2: tenant_rate_key (tenant-scoped global outbound rate)
 *  3: frequency_key   (tenant-scoped per contact for marketing messages)
 *  4: idempotency_key (tenant-scoped per outbound job/request)
 *
 * ARGV:
 *  1: number_limit
 *  2: number_window_sec
 *  3: tenant_limit
 *  4: tenant_window_sec
 *  5: freq_limit (0 if not applicable)
 *  6: freq_window_sec (0 if not applicable)
 *  7: has_idemp ('1' or '0')
 */
const ATOMIC_RATE_LIMIT_LUA = `
local number_key = KEYS[1]
local tenant_key = KEYS[2]
local freq_key = KEYS[3]
local idemp_key = KEYS[4]

local number_limit = tonumber(ARGV[1])
local number_window = tonumber(ARGV[2])
local tenant_limit = tonumber(ARGV[3])
local tenant_window = tonumber(ARGV[4])
local freq_limit = tonumber(ARGV[5])
local freq_window = tonumber(ARGV[6])
local has_idemp = ARGV[7]

-- 1. Idempotency Check: if this exact job was already counted, allow without double-incrementing
if has_idemp == '1' and idemp_key ~= '' then
  if redis.call('EXISTS', idemp_key) == 1 then
    return {1, 'IDEMPOTENT_ALREADY_COUNTED', 0}
  end
end

-- 2. Per-Number Rate Limit Check
local current_number = tonumber(redis.call('GET', number_key) or '0')
if current_number >= number_limit then
  local ttl = redis.call('TTL', number_key)
  if ttl < 0 then ttl = number_window end
  return {0, 'NUMBER_RATE_LIMIT_EXCEEDED', ttl}
end

-- 3. Per-Tenant Rate Limit Check
local current_tenant = tonumber(redis.call('GET', tenant_key) or '0')
if current_tenant >= tenant_limit then
  local ttl = redis.call('TTL', tenant_key)
  if ttl < 0 then ttl = tenant_window end
  return {0, 'TENANT_RATE_LIMIT_EXCEEDED', ttl}
end

-- 4. Contact Marketing Frequency Cap Check (if applicable)
if freq_limit > 0 and freq_key ~= '' then
  local current_freq = tonumber(redis.call('GET', freq_key) or '0')
  if current_freq >= freq_limit then
    local ttl = redis.call('TTL', freq_key)
    if ttl < 0 then ttl = freq_window end
    return {0, 'FREQUENCY_CAP_EXCEEDED', ttl}
  end
end

-- 5. All checks passed: atomically increment counters and assign expiration
local new_number = redis.call('INCR', number_key)
if new_number == 1 then
  redis.call('EXPIRE', number_key, number_window)
end

local new_tenant = redis.call('INCR', tenant_key)
if new_tenant == 1 then
  redis.call('EXPIRE', tenant_key, tenant_window)
end

if freq_limit > 0 and freq_key ~= '' then
  local new_freq = redis.call('INCR', freq_key)
  if new_freq == 1 then
    redis.call('EXPIRE', freq_key, freq_window)
  end
end

-- Mark idempotency key to prevent double-counting on retry (24h retention)
if has_idemp == '1' and idemp_key ~= '' then
  redis.call('SET', idemp_key, '1', 'EX', 86400)
end

return {1, 'ALLOWED', 0}
`;

export class OutboundRateLimiterService {
  // Default limits (internal safety controls)
  private readonly DEFAULT_MAX_PER_NUMBER = 50; // 50 sends / 1s per number
  private readonly DEFAULT_WINDOW_NUMBER_SEC = 1;
  private readonly DEFAULT_MAX_PER_TENANT = 100; // 100 sends / 1s per tenant
  private readonly DEFAULT_WINDOW_TENANT_SEC = 1;
  private readonly DEFAULT_MAX_MARKETING_PER_WEEK = 3; // 3 marketing msgs / 7 days per contact
  private readonly DEFAULT_PERIOD_MARKETING_SEC = 7 * 86400; // 7 days in seconds
  private readonly DEFAULT_PERIOD_LABEL = '7d';

  /**
   * Generates strictly tenant-scoped Redis keys.
   */
  public getNumberRateKey(tenantId: string, whatsappNumberId: string): string {
    return `tenant:${tenantId}:rate:number:${whatsappNumberId}`;
  }

  public getTenantRateKey(tenantId: string): string {
    return `tenant:${tenantId}:rate:outbound`;
  }

  public getFrequencyKey(tenantId: string, contactId: string, period = '7d'): string {
    return `tenant:${tenantId}:frequency:${contactId}:marketing:${period}`;
  }

  public getIdempotencyKey(tenantId: string, idempotencyKey: string): string {
    return `tenant:${tenantId}:idemp:${idempotencyKey}`;
  }

  /**
   * Evaluates outbound rate limits atomically against Redis.
   * Enforces:
   * 1. Per-WhatsApp-number rate limiting
   * 2. Per-tenant rate limiting
   * 3. Per-contact marketing frequency capping (category-aware)
   * 4. Idempotency preservation on job retries
   * 5. Fail-closed on Redis failure or timeout
   */
  public async checkAndConsumeRateLimit(
    params: CheckRateLimitParams
  ): Promise<OutboundRateLimitResult> {
    const tenantIdStr = String(params.tenantId);
    const numberIdStr = String(params.whatsappNumberId);
    const contactIdStr = params.contactId ? String(params.contactId) : '';
    const category = (params.category || 'UTILITY').toUpperCase();
    const isMarketing = category === 'MARKETING';

    const opts = params.rateLimitOptions || {};
    const maxPerNumber = opts.maxPerNumber ?? this.DEFAULT_MAX_PER_NUMBER;
    const windowNumberSec = opts.windowNumberSec ?? this.DEFAULT_WINDOW_NUMBER_SEC;
    const maxPerTenant = opts.maxPerTenant ?? this.DEFAULT_MAX_PER_TENANT;
    const windowTenantSec = opts.windowTenantSec ?? this.DEFAULT_WINDOW_TENANT_SEC;
    const maxMarketing = opts.maxMarketingPerPeriod ?? this.DEFAULT_MAX_MARKETING_PER_WEEK;
    const periodMarketingSec = opts.periodMarketingSec ?? this.DEFAULT_PERIOD_MARKETING_SEC;
    const periodLabel = opts.periodLabel ?? this.DEFAULT_PERIOD_LABEL;

    // Keys
    const numberKey = this.getNumberRateKey(tenantIdStr, numberIdStr);
    const tenantKey = this.getTenantRateKey(tenantIdStr);
    const freqKey = isMarketing && contactIdStr ? this.getFrequencyKey(tenantIdStr, contactIdStr, periodLabel) : '';
    const idempKey = params.idempotencyKey ? this.getIdempotencyKey(tenantIdStr, params.idempotencyKey) : '';

    try {
      const redis = getRedisClient();

      // Execute atomic Lua script
      const result = (await redis.eval(
        ATOMIC_RATE_LIMIT_LUA,
        4,
        numberKey,
        tenantKey,
        freqKey,
        idempKey,
        maxPerNumber,
        windowNumberSec,
        maxPerTenant,
        windowTenantSec,
        isMarketing && contactIdStr ? maxMarketing : 0,
        isMarketing && contactIdStr ? periodMarketingSec : 0,
        params.idempotencyKey ? '1' : '0'
      )) as [number, string, number];

      const [allowedCode, status, ttl] = result;

      if (allowedCode === 1) {
        if (status === 'IDEMPOTENT_ALREADY_COUNTED') {
          logger.info('🔁 [RateLimiter] Idempotent retry detected, send allowed without double-counting', {
            tenantId: tenantIdStr,
            idempotencyKey: params.idempotencyKey,
          });
        }
        return {
          allowed: true,
          rule: 'WINDOW_OPEN',
          reason: 'Rate limit checks passed.',
        };
      }

      // Throttling rejections
      if (status === 'NUMBER_RATE_LIMIT_EXCEEDED') {
        const retryAfter = typeof ttl === 'number' && ttl > 0 ? ttl : windowNumberSec;
        logger.warn('⚠️ [RateLimiter] WhatsApp number outbound send rate limit exceeded', {
          tenantId: tenantIdStr,
          whatsappNumberId: numberIdStr,
          retryAfterSec: retryAfter,
        });
        return {
          allowed: false,
          rule: 'NUMBER_RATE_LIMIT_EXCEEDED',
          reason: `WhatsApp number send rate limit exceeded. Please retry after ${retryAfter} second(s).`,
          retryAfterSec: retryAfter,
        };
      }

      if (status === 'TENANT_RATE_LIMIT_EXCEEDED') {
        const retryAfter = typeof ttl === 'number' && ttl > 0 ? ttl : windowTenantSec;
        logger.warn('⚠️ [RateLimiter] Tenant outbound send rate limit exceeded', {
          tenantId: tenantIdStr,
          retryAfterSec: retryAfter,
        });
        return {
          allowed: false,
          rule: 'TENANT_RATE_LIMIT_EXCEEDED',
          reason: `Tenant outbound send rate limit exceeded. Please retry after ${retryAfter} second(s).`,
          retryAfterSec: retryAfter,
        };
      }

      if (status === 'FREQUENCY_CAP_EXCEEDED') {
        const retryAfter = typeof ttl === 'number' && ttl > 0 ? ttl : periodMarketingSec;
        logger.warn('⚠️ [RateLimiter] Marketing frequency cap exceeded for contact', {
          tenantId: tenantIdStr,
          contactId: contactIdStr,
          retryAfterSec: retryAfter,
        });
        return {
          allowed: false,
          rule: 'FREQUENCY_CAP_EXCEEDED',
          reason: `Marketing frequency cap reached for this recipient (${maxMarketing} per ${periodLabel}). Message blocked to prevent spamming.`,
          retryAfterSec: retryAfter,
        };
      }

      // Fallback rejection
      return {
        allowed: false,
        rule: 'RATE_LIMIT_SERVICE_UNAVAILABLE',
        reason: 'Rate limit could not be verified.',
      };
    } catch (error) {
      // FAIL-CLOSED: When Redis is unreachable or evaluation fails, block to prevent flooding
      logger.error('❌ [RateLimiter] Fail-closed: Redis rate limit check failed:', {
        message: error instanceof Error ? error.message : String(error),
        tenantId: tenantIdStr,
        whatsappNumberId: numberIdStr,
      });

      return {
        allowed: false,
        rule: 'RATE_LIMIT_SERVICE_UNAVAILABLE',
        reason: 'Outbound rate limit evaluation unavailable. Message blocked for safety (fail-closed).',
      };
    }
  }

  /**
   * Asserts that an outbound message passes rate limit checks.
   * Throws OutboundEligibilityError if throttled or Redis is unavailable.
   */
  public async assertOutboundRateLimit(params: CheckRateLimitParams): Promise<void> {
    const result = await this.checkAndConsumeRateLimit(params);
    if (!result.allowed) {
      const eligibilityResult: OutboundEligibilityResult = {
        allowed: false,
        rule: result.rule,
        reason: result.reason,
        isWindowOpen: params.isWindowOpen ?? false,
        retryAfterSec: result.retryAfterSec,
      };
      throw new OutboundEligibilityError(eligibilityResult);
    }
  }

  /**
   * Rolls back (decrements) the contact's marketing frequency counter if provider dispatch failed.
   * Ensures failed or unsent messages do NOT consume the contact's marketing quota.
   */
  public async rollbackMarketingFrequencyCap(params: {
    tenantId: string | Types.ObjectId;
    contactId: string | Types.ObjectId;
    periodLabel?: string;
    idempotencyKey?: string;
  }): Promise<void> {
    const tenantIdStr = String(params.tenantId);
    const contactIdStr = String(params.contactId);
    const periodLabel = params.periodLabel ?? this.DEFAULT_PERIOD_LABEL;
    const freqKey = this.getFrequencyKey(tenantIdStr, contactIdStr, periodLabel);
    const idempKey = params.idempotencyKey ? this.getIdempotencyKey(tenantIdStr, params.idempotencyKey) : '';

    try {
      const redis = getRedisClient();
      const script = `
        local freq_key = KEYS[1]
        local idemp_key = KEYS[2]
        local count = tonumber(redis.call('GET', freq_key) or '0')
        if count > 0 then
          local new_val = redis.call('DECR', freq_key)
          if new_val <= 0 then
            redis.call('DEL', freq_key)
          end
        end
        if idemp_key ~= '' then
          redis.call('DEL', idemp_key)
        end
        return 1
      `;
      await redis.eval(script, 2, freqKey, idempKey);
      logger.info('🔄 [RateLimiter] Rolled back marketing frequency cap after dispatch failure', {
        tenantId: tenantIdStr,
        contactId: contactIdStr,
        freqKey,
      });
    } catch (err) {
      logger.error('❌ [RateLimiter] Failed to rollback frequency cap counter:', {
        tenantId: tenantIdStr,
        contactId: contactIdStr,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Utility for testing and tenant administration: reset rate limit keys.
   */
  public async resetRateLimits(
    tenantId: string | Types.ObjectId,
    whatsappNumberId?: string | Types.ObjectId,
    contactId?: string | Types.ObjectId
  ): Promise<void> {
    try {
      const redis = getRedisClient();
      const tenantIdStr = String(tenantId);
      const keysToDelete: string[] = [this.getTenantRateKey(tenantIdStr)];

      if (whatsappNumberId) {
        keysToDelete.push(this.getNumberRateKey(tenantIdStr, String(whatsappNumberId)));
      }

      if (contactId) {
        keysToDelete.push(this.getFrequencyKey(tenantIdStr, String(contactId), '7d'));
      }

      await redis.del(...keysToDelete);
    } catch (error) {
      logger.warn('⚠️ [RateLimiter] Failed to reset keys in Redis:', error);
    }
  }
}

export const outboundRateLimiterService = new OutboundRateLimiterService();
