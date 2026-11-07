import { Types } from 'mongoose';
import crypto from 'crypto';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import { whatsappCloudApiService } from '../whatsapp/whatsappCloudApi.service';
import { createJwt, verifyJwt, JwtPayload } from '../../utils/crypto';
import { logger } from '../../utils/logger';
import { getRedisClient, isRedisConnected } from '../../config/redis';

export class OnboardingError extends Error {
  public statusCode: number;
  public code: string;

  constructor(message: string, statusCode: number = 400, code: string = 'ONBOARDING_ERROR') {
    super(message);
    this.name = 'OnboardingError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface OnboardingConfigResult {
  configured: boolean;
  appId?: string;
  configId?: string;
  graphVersion?: string;
  version?: string;
  state?: string;
  error?: string;
}

export interface OnboardingExchangeParams {
  tenantId: string;
  userId: string;
  code: string;
  state: string;
  wabaId?: string;
  phoneNumberId?: string;
}

export interface OnboardingExchangeResult {
  success: boolean;
  account: {
    id: string;
    wabaId: string;
    name?: string;
    status: string;
  };
  number: {
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName?: string;
    status: string;
    qualityRating?: string;
  };
}

export interface ConnectDeveloperTestAccountParams {
  tenantId: string;
  userId: string;
  accessToken: string;
  phoneNumberId: string;
  wabaId: string;
  label?: string;
}

export interface ConnectDeveloperTestAccountResult {
  success: boolean;
  account: {
    id: string;
    wabaId: string;
    name?: string;
    status: string;
    credentialMetadata?: {
      tokenType?: string;
      credentialSource?: string;
      acquiredAt?: Date;
      expiresAt?: Date;
      isNonExpiring?: boolean;
    };
  };
  number: {
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName?: string;
    status: string;
    qualityRating?: string;
  };
}

export interface SendTestMessageParams {
  tenantId: string;
  recipientPhone: string;
  messageText?: string;
  phoneNumberId?: string;
}

export interface SendTestMessageResult {
  success: boolean;
  messageId: string;
  recipientId: string;
}

export interface OnboardingStatusResult {
  success: boolean;
  connected: boolean;
  allowDevTestConnection?: boolean;
  account: {
    id: string;
    wabaId: string;
    name?: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    credentialMetadata?: {
      tokenType?: string;
      credentialSource?: string;
      acquiredAt?: Date;
      expiresAt?: Date;
      isNonExpiring?: boolean;
    };
    health?: {
      healthStatus: string;
      lastCheckedAt?: Date;
      lastVerifiedAt?: Date;
      lastSuccessAt?: Date;
      reconnectionRequired: boolean;
      reconnectionReason?: string;
      lastAuthErrorCode?: string | number;
      lastAuthErrorMessage?: string;
    };
  } | null;
  numbers: Array<{
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName?: string;
    status: string;
    qualityRating?: string;
    messagingTier?: string;
    isRegistered?: boolean;
    registeredAt?: Date;
  }>;
  phoneNumbers?: Array<{
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName?: string;
    status: string;
    qualityRating?: string;
    messagingTier?: string;
    isRegistered?: boolean;
    registeredAt?: Date;
  }>;
}

export interface RegisterPhoneNumberParams {
  tenantId: string;
  userId: string;
  phoneNumberId: string;
  pin: string;
  dataLocalizationRegion?: string;
}

export interface RegisterPhoneNumberResult {
  success: boolean;
  message: string;
  phoneNumber: {
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    status: string;
    isRegistered: boolean;
    registeredAt?: Date;
  };
}

export interface MetaTokenExchangeResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
}

export interface MetaWabaDetails {
  id: string;
  name?: string;
  currency?: string;
  timezone_id?: string;
}

export interface MetaPhoneNumberDetails {
  id: string;
  display_phone_number: string;
  verified_name?: string;
  quality_rating?: string;
  messaging_limit_tier?: string;
}

export type MetaMockHandler = (
  endpoint: string,
  options: { method: string; params?: Record<string, string>; headers?: Record<string, string>; body?: any }
) => Promise<any>;

/**
 * ============================================================================
 * ONE-TIME STATE NONCE STORE (ANTI-REPLAY & CONCURRENCY PROTECTION)
 * ============================================================================
 * Prevents CSRF state token replay attacks and duplicate/concurrent callback
 * processing from creating race conditions or inconsistent records.
 * Uses atomic Redis SET NX with TTL when connected, with local in-memory fallback.
 * ============================================================================
 */
export interface MockRedisClient {
  set(key: string, value: string, mode: string, duration: number, flag: string): Promise<string | null>;
}

export class OnboardingStateStore {
  private inMemoryConsumedNonces = new Map<string, number>();
  private mockRedisClient: MockRedisClient | null = null;
  private forceProductionMode: boolean = false;

  public setMockRedis(client: MockRedisClient | null): void {
    this.mockRedisClient = client;
  }

  public setForceProductionMode(enabled: boolean): void {
    this.forceProductionMode = enabled;
  }

  public isProduction(): boolean {
    return this.forceProductionMode || process.env.NODE_ENV === 'production';
  }

  /**
   * Attempts to atomically consume a nonce.
   * Returns true if successfully consumed (first time).
   * Returns false if already consumed or currently active.
   * In production, strictly requires Redis (fail-closed, no silent memory fallback).
   */
  public async consumeNonce(nonce: string, ttlSeconds: number = 900): Promise<boolean> {
    if (!nonce || typeof nonce !== 'string') return false;

    const key = `onboarding:state:${nonce}`;
    const prod = this.isProduction();

    // 1. Mock Redis check (for isolated and deterministic testing)
    if (this.mockRedisClient) {
      try {
        const res = await this.mockRedisClient.set(key, 'consumed', 'EX', ttlSeconds, 'NX');
        return res === 'OK';
      } catch (err: any) {
        logger.error(`[OnboardingStateStore] Mock Redis error: ${err.message}`);
        throw new OnboardingError(
          'Security state store error during nonce verification (Redis failure)',
          503,
          'STATE_STORE_UNAVAILABLE'
        );
      }
    }

    // 2. Production: Redis is strictly mandatory (Fail-closed)
    if (prod) {
      if (!isRedisConnected()) {
        logger.error('[OnboardingStateStore] Fail-closed: Redis is not connected in production. Rejecting state consumption.');
        throw new OnboardingError(
          'Security state store is unavailable (Redis is required in production for anti-replay verification)',
          503,
          'STATE_STORE_UNAVAILABLE'
        );
      }

      try {
        const redis = getRedisClient();
        const res = await redis.set(key, 'consumed', 'EX', ttlSeconds, 'NX');
        return res === 'OK';
      } catch (err: any) {
        logger.error(`[OnboardingStateStore] Fail-closed: Redis error during nonce consumption: ${err.message}`);
        throw new OnboardingError(
          'Security state store error during nonce verification (Redis failure)',
          503,
          'STATE_STORE_UNAVAILABLE'
        );
      }
    }

    // 3. Non-production (development / test): Use Redis if connected, otherwise in-memory store
    if (isRedisConnected()) {
      try {
        const redis = getRedisClient();
        const res = await redis.set(key, 'consumed', 'EX', ttlSeconds, 'NX');
        return res === 'OK';
      } catch (err: any) {
        logger.warn(`[OnboardingStateStore] Non-prod Redis error (falling back to memory): ${err.message}`);
      }
    }

    // In-memory fallback (ONLY permitted in non-production development and test environments)
    const now = Date.now();
    for (const [k, expiresAt] of this.inMemoryConsumedNonces.entries()) {
      if (expiresAt <= now) {
        this.inMemoryConsumedNonces.delete(k);
      }
    }

    if (this.inMemoryConsumedNonces.has(nonce)) {
      return false;
    }

    this.inMemoryConsumedNonces.set(nonce, now + ttlSeconds * 1000);
    return true;
  }

  public clear(): void {
    this.inMemoryConsumedNonces.clear();
    this.mockRedisClient = null;
    this.forceProductionMode = false;
  }
}

/**
 * ============================================================================
 * META WHATSAPP EMBEDDED SIGNUP ONBOARDING SERVICE
 * ============================================================================
 * Handles the secure server-side onboarding lifecycle:
 * 1. Generates cryptographically bound CSRF state nonces tied to the tenant admin session.
 * 2. Exchanges Meta Embedded Signup authorization code for an access token server-side.
 * 3. Verifies authorized WABA ID and Phone Number ID against Meta Graph API.
 * 4. Subscribes the WABA to application webhooks.
 * 5. Strictly prevents cross-tenant reassignment of existing accounts/numbers.
 * 6. Persists tenant-scoped records with authenticated encryption at rest (AES-256-GCM).
 * 7. Returns sanitized connection data (never leaking tokens or secrets).
 * ============================================================================
 */
export class WhatsAppOnboardingService {
  private mockHandler: MetaMockHandler | null = null;
  private stateStore = new OnboardingStateStore();
  private registrationLocks = new Set<string>();

  public setMockHandler(handler: MetaMockHandler | null): void {
    this.mockHandler = handler;
  }

  public resetStateStore(): void {
    this.stateStore.clear();
    this.registrationLocks.clear();
  }

  public getStateStore(): OnboardingStateStore {
    return this.stateStore;
  }

  private getGraphApiVersion(): string {
    return process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0';
  }

  private getStateSecret(): string {
    const secret = process.env.JWT_SECRET || process.env.META_APP_SECRET;
    if (!secret || secret.trim() === '') {
      throw new OnboardingError('Server authentication secret is not configured', 500, 'SECRET_NOT_CONFIGURED');
    }
    return secret;
  }

  /**
   * Sanitizes strings to prevent sensitive credentials and PINs from ever appearing in logs or error messages.
   */
  private sanitize(str: string): string {
    if (!str) return '';
    return str
      .replace(/client_secret=[A-Za-z0-9_\-\.]+/gi, 'client_secret=***')
      .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer ***')
      .replace(/access_token=[A-Za-z0-9_\-\.]+/gi, 'access_token=***')
      .replace(/code=[A-Za-z0-9_\-\.]+/gi, 'code=***')
      .replace(/"pin"\s*:\s*"[^"]+"/gi, '"pin":"***"')
      .replace(/pin=\d+/gi, 'pin=***');
  }

  /**
   * Generates a signed CSRF state token bound to the initiating tenant admin session.
   * Expiration: 15 minutes (900 seconds).
   */
  public generateStateToken(tenantId: string, userId: string): string {
    const secret = this.getStateSecret();
    const nonce = crypto.randomBytes(16).toString('hex');

    const payload: JwtPayload = {
      userId,
      tenantId,
      role: 'ADMIN',
      purpose: 'whatsapp_embedded_signup',
      nonce,
    };

    return createJwt(payload, secret, 900);
  }

  /**
   * Cryptographically validates the state token and verifies it matches the current tenant and user session.
   */
  public validateStateToken(stateToken: string, expectedTenantId: string, expectedUserId: string): JwtPayload {
    if (!stateToken || typeof stateToken !== 'string') {
      throw new OnboardingError('Missing or invalid authorization state token', 400, 'INVALID_STATE');
    }

    const secret = this.getStateSecret();
    let payload: JwtPayload;

    try {
      payload = verifyJwt(stateToken, secret);
    } catch (err: any) {
      logger.warn(`[Onboarding] State verification failed: ${err.message}`);
      throw new OnboardingError(`Invalid or expired authorization state: ${err.message}`, 403, 'STATE_VERIFICATION_FAILED');
    }

    if (payload.purpose !== 'whatsapp_embedded_signup') {
      throw new OnboardingError('Mismatched state token purpose', 403, 'STATE_PURPOSE_MISMATCH');
    }

    if (payload.tenantId !== expectedTenantId) {
      logger.warn(`[Onboarding] Cross-tenant state mismatch! Token tenant: ${payload.tenantId}, Expected: ${expectedTenantId}`);
      throw new OnboardingError('Authorization state does not match authenticated tenant session', 403, 'TENANT_STATE_MISMATCH');
    }

    if (payload.userId !== expectedUserId) {
      logger.warn(`[Onboarding] Cross-user state mismatch! Token user: ${payload.userId}, Expected: ${expectedUserId}`);
      throw new OnboardingError('Authorization state does not match authenticated user session', 403, 'USER_STATE_MISMATCH');
    }

    return payload;
  }

  /**
   * Validates state token and atomically consumes its nonce to prevent replay and concurrent duplicate processing.
   */
  public async validateAndConsumeStateToken(
    stateToken: string,
    expectedTenantId: string,
    expectedUserId: string
  ): Promise<JwtPayload> {
    const payload = this.validateStateToken(stateToken, expectedTenantId, expectedUserId);

    const nonce = (payload as any).nonce;
    if (!nonce) {
      throw new OnboardingError('State token is missing required cryptographic nonce', 400, 'INVALID_STATE_NONCE');
    }

    const consumed = await this.stateStore.consumeNonce(nonce, 900);
    if (!consumed) {
      logger.warn(`[Onboarding] State token replay detected for tenant: ${expectedTenantId}, user: ${expectedUserId}`);
      throw new OnboardingError(
        'Authorization state token has already been used or is currently being processed. Please initiate a new signup request.',
        400,
        'STATE_ALREADY_USED'
      );
    }

    return payload;
  }

  /**
   * Returns public configuration required by frontend to initiate Meta Embedded Signup (v4).
   */
  public getPublicConfig(tenantId: string, userId: string): OnboardingConfigResult {
    const appId = process.env.META_APP_ID;
    const configId = process.env.WHATSAPP_CONFIG_ID || process.env.META_EMBEDDED_SIGNUP_CONFIG_ID;
    const graphVersion = this.getGraphApiVersion();

    if (!appId || !configId) {
      return {
        configured: false,
        error: 'Meta WhatsApp Embedded Signup is not fully configured on the server. Required environment variables: META_APP_ID, WHATSAPP_CONFIG_ID.',
      };
    }

    const state = this.generateStateToken(tenantId, userId);

    return {
      configured: true,
      appId,
      configId,
      graphVersion,
      version: 'v4',
      state,
    };
  }

  /**
   * Executes Meta Graph API call with error handling, timeout, and mock support.
   */
  private async callMetaGraphApi<T>(
    endpoint: string,
    options: {
      method?: 'GET' | 'POST';
      params?: Record<string, string>;
      headers?: Record<string, string>;
      body?: any;
    } = {}
  ): Promise<T> {
    const method = options.method || 'GET';
    const params = options.params || {};
    const headers = options.headers || {};

    // Check test mock handler (strictly restricted to test mode)
    if (this.mockHandler && process.env.NODE_ENV === 'test') {
      return await this.mockHandler(endpoint, { method, params, headers, body: options.body });
    }

    // Default mock behavior strictly restricted to test environment
    const isMockMode =
      process.env.NODE_ENV === 'test' &&
      (process.env.WHATSAPP_MOCK_OUTBOUND === 'true' ||
        Boolean(params.code?.startsWith('mock_')) ||
        Boolean(params.access_token?.startsWith('mock_')) ||
        Boolean(headers['Authorization']?.includes('mock_')));

    if (isMockMode) {
      return this.handleDefaultMockCall<T>(endpoint, { method, params, headers, body: options.body });
    }

    const version = this.getGraphApiVersion();
    const url = new URL(`https://graph.facebook.com/${version}/${endpoint.replace(/^\//, '')}`);
    for (const [key, val] of Object.entries(params)) {
      url.searchParams.set(key, val);
    }

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch (networkErr: any) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[Onboarding] Network error communicating with Meta: ${this.sanitize(errMsg)}`);
      throw new OnboardingError(`Failed to connect to Meta Graph API: ${this.sanitize(errMsg)}`, 502, 'META_NETWORK_ERROR');
    }

    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new OnboardingError(`Invalid non-JSON response from Meta Graph API (HTTP ${response.status})`, 502, 'META_INVALID_RESPONSE');
    }

    if (!response.ok || data.error) {
      const metaErrMsg = data.error?.message || `Meta API error (HTTP ${response.status})`;
      const metaErrCode = data.error?.code || response.status;
      logger.error(`[Onboarding] Meta Graph API rejected request: HTTP ${response.status}, Code: ${metaErrCode}, Message: ${this.sanitize(metaErrMsg)}`);
      throw new OnboardingError(`Meta API error: ${this.sanitize(metaErrMsg)}`, response.status >= 500 ? 502 : 400, 'META_API_ERROR');
    }

    return data as T;
  }

  /**
   * Deterministic simulated mock responses for test environments without live Meta credentials.
   */
  private handleDefaultMockCall<T>(
    endpoint: string,
    options: { method: string; params: Record<string, string>; headers: Record<string, string>; body?: any }
  ): T {
    const authHeader = options.headers?.Authorization || '';
    const tokenParam = options.params?.access_token || '';
    if (authHeader.includes('invalid') || tokenParam.includes('invalid') || authHeader.includes('expired') || tokenParam.includes('expired')) {
      throw new OnboardingError('Meta API error: Invalid or expired OAuth access token', 400, 'META_API_ERROR');
    }

    if (endpoint.includes('oauth/access_token')) {
      const code = options.params.code;
      if (code === 'invalid_code' || code === 'expired_code') {
        throw new OnboardingError('Meta API error: Invalid or expired authorization code', 400, 'META_API_ERROR');
      }
      return {
        access_token: `mock_user_token_${Date.now()}`,
        token_type: 'bearer',
      } as T;
    }

    if (endpoint.endsWith('subscribed_apps')) {
      return { success: true } as T;
    }

    if (endpoint.endsWith('/register') || endpoint.includes('/register') || endpoint.endsWith('register')) {
      const pin = options.body?.pin;
      if (pin === '000000' || pin === 'invalid_pin' || pin === '666666') {
        throw new OnboardingError('Meta API error: Invalid two-step verification PIN format or verification rejected', 400, 'META_API_ERROR');
      }
      return { success: true } as T;
    }

    // Listing WABA phone numbers
    if (endpoint.includes('phone_numbers')) {
      return {
        data: [
          { id: '1303957239475438', display_phone_number: '+1 (555) 019-9000' },
          { id: 'mock_phone_1', display_phone_number: '+1 (555) 123-4567' },
          { id: 'mock_phone_valid', display_phone_number: '+1 (555) 987-6543' },
        ],
      } as T;
    }

    // Inspect phone number (matches phone fields or endpoint name)
    const fields = options.params?.fields || '';
    if (fields.includes('display_phone_number') || fields.includes('quality_rating') || endpoint.includes('phone_')) {
      const phoneId = endpoint.split('?')[0];
      return {
        id: phoneId,
        display_phone_number: '+1 (555) 123-4567',
        verified_name: 'Test Business Store',
        quality_rating: 'GREEN',
        messaging_limit_tier: 'TIER_10K',
      } as T;
    }

    // Inspect WABA (matches WABA fields or fallback)
    if (fields.includes('currency') || fields.includes('timezone_id') || endpoint.includes('waba_') || endpoint.match(/^[0-9]+$/)) {
      const wabaId = endpoint.split('?')[0];
      return {
        id: wabaId,
        name: 'Test Business WhatsApp Account',
        currency: 'USD',
        timezone_id: '1',
      } as T;
    }

    return { success: true } as T;
  }

  /**
   * Exchanges Meta authorization code, verifies WABA and phone details, checks tenant ownership,
   * and registers the account and number securely under the authenticated tenant context.
   */
  public async exchangeAndRegister(params: OnboardingExchangeParams): Promise<OnboardingExchangeResult> {
    const { tenantId, userId, code, state, wabaId, phoneNumberId } = params;

    // 1. Mandatory state validation and one-time consumption (anti-replay defense)
    await this.validateAndConsumeStateToken(state, tenantId, userId);

    if (!code || typeof code !== 'string' || code.trim() === '') {
      throw new OnboardingError('Authorization code is required', 400, 'MISSING_CODE');
    }

    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;

    if (!appId || !appSecret) {
      logger.error('[Onboarding] META_APP_ID or META_APP_SECRET is not configured on the server');
      throw new OnboardingError('Server is not configured with Meta credentials (META_APP_ID or META_APP_SECRET missing)', 500, 'CONFIG_ERROR');
    }

    // 2. Exchange code for user access token server-side
    const tokenResult = await this.callMetaGraphApi<MetaTokenExchangeResponse>('oauth/access_token', {
      method: 'GET',
      params: {
        client_id: appId,
        client_secret: appSecret,
        code: code.trim(),
      },
    });

    const accessToken = tokenResult.access_token;
    if (!accessToken || typeof accessToken !== 'string') {
      throw new OnboardingError('Failed to obtain valid access token from Meta OAuth exchange', 502, 'TOKEN_EXCHANGE_FAILED');
    }

    // 3. Resolve and verify WABA ID and Phone Number ID
    const targetWabaId = (wabaId || '').trim();
    const targetPhoneId = (phoneNumberId || '').trim();

    if (!targetWabaId) {
      throw new OnboardingError('WABA ID (wabaId) was not provided by the onboarding flow', 400, 'MISSING_WABA_ID');
    }

    if (!targetPhoneId) {
      throw new OnboardingError('Phone Number ID (phoneNumberId) was not provided by the onboarding flow', 400, 'MISSING_PHONE_NUMBER_ID');
    }

    // Verify WABA with Meta
    const wabaDetails = await this.callMetaGraphApi<MetaWabaDetails>(`${targetWabaId}`, {
      method: 'GET',
      params: {
        fields: 'id,name,currency,timezone_id',
        access_token: accessToken,
      },
    });

    // Verify Phone Number with Meta
    const phoneDetails = await this.callMetaGraphApi<MetaPhoneNumberDetails>(`${targetPhoneId}`, {
      method: 'GET',
      params: {
        fields: 'id,display_phone_number,verified_name,quality_rating,messaging_limit_tier',
        access_token: accessToken,
      },
    });

    // 4. Subscribe WABA to Application Webhooks
    try {
      await this.callMetaGraphApi<{ success: boolean }>(`${targetWabaId}/subscribed_apps`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      logger.info(`[Onboarding] Successfully subscribed app to webhooks for WABA: ${targetWabaId}`);
    } catch (subErr: any) {
      logger.warn(`[Onboarding] Note: Subscribed apps webhook registration returned: ${subErr.message}`);
    }

    // 5. CRITICAL SECURITY GUARD: Cross-Tenant Reassignment Prevention
    // An existing account or phone number registered to another tenant must NOT be silently transferred!
    const tenantObjectId = new Types.ObjectId(tenantId);

    const conflictingAccount = await WhatsAppAccount.findOne({
      wabaId: targetWabaId,
      tenantId: { $ne: tenantObjectId },
    });

    if (conflictingAccount) {
      logger.warn(
        `[Onboarding] Cross-tenant conflict! WABA ${targetWabaId} is already owned by tenant ${conflictingAccount.tenantId}. Rejected reassignment for tenant ${tenantId}.`
      );
      throw new OnboardingError(
        `WhatsApp Business Account ${targetWabaId} is already registered to another tenant. Account reassignment is forbidden.`,
        409,
        'ACCOUNT_ALREADY_EXISTS_ANOTHER_TENANT'
      );
    }

    const conflictingNumber = await WhatsAppNumber.findOne({
      phoneNumberId: targetPhoneId,
      tenantId: { $ne: tenantObjectId },
    });

    if (conflictingNumber) {
      logger.warn(
        `[Onboarding] Cross-tenant conflict! Phone number ${targetPhoneId} is already owned by tenant ${conflictingNumber.tenantId}. Rejected reassignment for tenant ${tenantId}.`
      );
      throw new OnboardingError(
        `WhatsApp Phone Number ${targetPhoneId} is already registered to another tenant. Phone number reassignment is forbidden.`,
        409,
        'PHONE_ALREADY_EXISTS_ANOTHER_TENANT'
      );
    }

    // 6. Persist / Upsert WhatsAppAccount under authenticated tenant
    let account = await WhatsAppAccount.findOne({
      tenantId: tenantObjectId,
      wabaId: targetWabaId,
    });

    const accountName = wabaDetails?.name || phoneDetails?.verified_name || 'WhatsApp Business Account';
    const acquiredAt = new Date();
    const expiresAt =
      tokenResult.expires_in && typeof tokenResult.expires_in === 'number'
        ? new Date(acquiredAt.getTime() + tokenResult.expires_in * 1000)
        : undefined;
    const isNonExpiring =
      !tokenResult.expires_in &&
      (tokenResult.token_type || '').toLowerCase() === 'system_user';

    const credentialMetadata = {
      tokenType: (tokenResult.token_type || 'BEARER').toUpperCase(),
      credentialSource: 'EMBEDDED_SIGNUP' as const,
      acquiredAt,
      expiresAt,
      isNonExpiring,
    };

    const healthMetadata = {
      healthStatus: 'HEALTHY' as const,
      lastCheckedAt: acquiredAt,
      lastVerifiedAt: acquiredAt,
      lastSuccessAt: acquiredAt,
      consecutiveFailures: 0,
      reconnectionRequired: false,
      reconnectionReason: undefined,
      lastAuthErrorCode: undefined,
      lastAuthErrorMessage: undefined,
      lastAuthErrorAt: undefined,
      reconnectionRequiredAt: undefined,
    };

    if (!account) {
      account = new WhatsAppAccount({
        tenantId: tenantObjectId,
        wabaId: targetWabaId,
        name: accountName,
        status: 'CONNECTED',
        accessToken, // Handled by pre('save') hook with AES-256-GCM encryption
        credentialMetadata,
        health: healthMetadata,
      });
    } else {
      account.name = accountName;
      account.status = 'CONNECTED';
      account.accessToken = accessToken;
      account.credentialMetadata = credentialMetadata;
      account.health = healthMetadata;
    }

    await account.save();

    // 7. Persist / Upsert WhatsAppNumber under authenticated tenant
    let number = await WhatsAppNumber.findOne({
      tenantId: tenantObjectId,
      phoneNumberId: targetPhoneId,
    });

    const displayPhone = phoneDetails?.display_phone_number || 'Unknown';
    const verifiedName = phoneDetails?.verified_name || accountName;
    const qualityRating = phoneDetails?.quality_rating || 'UNKNOWN';

    if (!number) {
      number = new WhatsAppNumber({
        tenantId: tenantObjectId,
        whatsappAccountId: account._id,
        phoneNumberId: targetPhoneId,
        displayPhoneNumber: displayPhone,
        verifiedName,
        status: 'CONNECTED',
        qualityRating,
      });
    } else {
      number.whatsappAccountId = account._id;
      number.displayPhoneNumber = displayPhone;
      number.verifiedName = verifiedName;
      number.status = 'CONNECTED';
      number.qualityRating = qualityRating;
    }

    await number.save();

    logger.info(`[Onboarding] Tenant ${tenantId} successfully registered WhatsApp WABA ${targetWabaId} and number ${targetPhoneId}`);

    // 8. Return strictly sanitized response
    return {
      success: true,
      account: {
        id: account._id.toString(),
        wabaId: account.wabaId,
        name: account.name,
        status: account.status,
      },
      number: {
        id: number._id.toString(),
        phoneNumberId: number.phoneNumberId,
        displayPhoneNumber: number.displayPhoneNumber,
        verifiedName: number.verifiedName,
        status: number.status,
        qualityRating: number.qualityRating,
      },
    };
  }

  /**
   * Checks whether developer test connection is allowed in the current environment.
   * In production, disabled by default unless ALLOW_DEV_TEST_CONNECTION === 'true'.
   * In non-production (development, test), enabled by default unless ALLOW_DEV_TEST_CONNECTION !== 'false'.
   */
  public isDevTestConnectionAllowed(): boolean {
    if (process.env.NODE_ENV === 'production') {
      return process.env.ALLOW_DEV_TEST_CONNECTION === 'true';
    }
    return process.env.ALLOW_DEV_TEST_CONNECTION !== 'false';
  }

  /**
   * Retrieves current connection status for authenticated tenant.
   */
  public async getConnectionStatus(tenantId: string): Promise<OnboardingStatusResult> {
    const tenantObjectId = new Types.ObjectId(tenantId);

    // Prioritize active/connected account for tenant to avoid picking up old disconnected records
    let account = await WhatsAppAccount.findOne({
      tenantId: tenantObjectId,
      status: 'CONNECTED',
    }).sort({ updatedAt: -1 });

    if (!account) {
      account = await WhatsAppAccount.findOne({
        tenantId: tenantObjectId,
      }).sort({ updatedAt: -1 });
    }

    let numbers: any[] = [];
    if (account) {
      numbers = await WhatsAppNumber.find({
        tenantId: tenantObjectId,
        whatsappAccountId: account._id,
      }).sort({ updatedAt: -1 });
    }
    if (numbers.length === 0) {
      numbers = await WhatsAppNumber.find({
        tenantId: tenantObjectId,
      }).sort({ updatedAt: -1 });
    }

    const isConnected = !!account && account.status === 'CONNECTED';

    const mappedNumbers = numbers.map((n) => ({
      id: n._id.toString(),
      phoneNumberId: n.phoneNumberId,
      displayPhoneNumber: n.displayPhoneNumber,
      verifiedName: n.verifiedName,
      status: n.status,
      qualityRating: n.qualityRating,
      messagingTier: n.messagingTier,
      isRegistered: Boolean(n.isRegistered),
      registeredAt: n.registeredAt,
    }));

    return {
      success: true,
      connected: isConnected,
      allowDevTestConnection: this.isDevTestConnectionAllowed(),
      account: account
        ? {
            id: account._id.toString(),
            wabaId: account.wabaId,
            name: account.name,
            status: account.status,
            createdAt: account.createdAt,
            updatedAt: account.updatedAt,
            credentialMetadata: account.credentialMetadata
              ? {
                  tokenType: account.credentialMetadata.tokenType,
                  credentialSource: account.credentialMetadata.credentialSource,
                  acquiredAt: account.credentialMetadata.acquiredAt,
                  expiresAt: account.credentialMetadata.expiresAt,
                  isNonExpiring: account.credentialMetadata.isNonExpiring,
                }
              : undefined,
            health: account.health
              ? {
                  healthStatus: account.health.healthStatus,
                  lastCheckedAt: account.health.lastCheckedAt,
                  lastVerifiedAt: account.health.lastVerifiedAt,
                  lastSuccessAt: account.health.lastSuccessAt,
                  reconnectionRequired: Boolean(account.health.reconnectionRequired),
                  reconnectionReason: account.health.reconnectionReason,
                  lastAuthErrorCode: account.health.lastAuthErrorCode,
                  lastAuthErrorMessage: account.health.lastAuthErrorMessage,
                }
              : undefined,
          }
        : null,
      numbers: mappedNumbers,
      phoneNumbers: mappedNumbers,
    };
  }

  /**
   * Connects a Meta-provided WhatsApp Cloud API Developer Test Number directly for local end-to-end testing.
   * Performs server-side verification:
   * 1. Verifies token and retrieves phone number details.
   * 2. Verifies token and retrieves WABA details.
   * 3. Verifies phone number belongs to WABA where permissions allow.
   * 4. Enforces cross-tenant reassignment prevention.
   * 5. Encrypts token at rest via AES-256-GCM bound to tenantId.
   * 6. Marks account CONNECTED and phone number registered.
   */
  public async connectDeveloperTestAccount(
    params: ConnectDeveloperTestAccountParams
  ): Promise<ConnectDeveloperTestAccountResult> {
    const { tenantId, userId, accessToken, phoneNumberId, wabaId, label } = params;

    // 1. Guard against accidental exposure in production
    if (!this.isDevTestConnectionAllowed()) {
      logger.warn(`[Onboarding] Manual developer test connection rejected: disabled in current environment.`);
      throw new OnboardingError(
        'Manual developer test connection is disabled in production environment unless ALLOW_DEV_TEST_CONNECTION=true is configured',
        403,
        'DEV_TEST_CONNECTION_DISABLED'
      );
    }

    if (!accessToken || typeof accessToken !== 'string' || accessToken.trim() === '') {
      throw new OnboardingError('Meta Access Token is required', 400, 'MISSING_ACCESS_TOKEN');
    }

    if (!phoneNumberId || typeof phoneNumberId !== 'string' || phoneNumberId.trim() === '') {
      throw new OnboardingError('WhatsApp Phone Number ID is required', 400, 'MISSING_PHONE_NUMBER_ID');
    }

    if (!wabaId || typeof wabaId !== 'string' || wabaId.trim() === '') {
      throw new OnboardingError('WhatsApp Business Account ID (WABA ID) is required', 400, 'MISSING_WABA_ID');
    }

    const cleanToken = accessToken.trim();
    const cleanPhoneId = phoneNumberId.trim();
    const cleanWabaId = wabaId.trim();

    // 2. Verify Phone Number with Meta Graph API
    const phoneDetails = await this.callMetaGraphApi<MetaPhoneNumberDetails>(cleanPhoneId, {
      method: 'GET',
      params: {
        fields: 'id,display_phone_number,verified_name,quality_rating,messaging_limit_tier',
      },
      headers: {
        Authorization: `Bearer ${cleanToken}`,
      },
    });

    if (!phoneDetails || !phoneDetails.id) {
      throw new OnboardingError('Failed to verify Phone Number ID with Meta Graph API', 400, 'INVALID_PHONE_NUMBER_ID');
    }

    // 3. Verify WABA with Meta Graph API
    const wabaDetails = await this.callMetaGraphApi<MetaWabaDetails>(cleanWabaId, {
      method: 'GET',
      params: {
        fields: 'id,name,currency,timezone_id',
      },
      headers: {
        Authorization: `Bearer ${cleanToken}`,
      },
    });

    if (!wabaDetails || !wabaDetails.id) {
      throw new OnboardingError('Failed to verify WABA ID with Meta Graph API', 400, 'INVALID_WABA_ID');
    }

    // 4. Verify Phone Number belongs to WABA where permissions allow
    try {
      const phoneNumbersList = await this.callMetaGraphApi<{ data?: Array<{ id: string; display_phone_number?: string }> }>(
        `${cleanWabaId}/phone_numbers`,
        {
          method: 'GET',
          params: {
            fields: 'id,display_phone_number',
          },
          headers: {
            Authorization: `Bearer ${cleanToken}`,
          },
        }
      );

      if (phoneNumbersList && Array.isArray(phoneNumbersList.data) && phoneNumbersList.data.length > 0) {
        const matches = phoneNumbersList.data.some((p) => p.id === cleanPhoneId);
        if (!matches) {
          logger.warn(`[Onboarding] Phone Number ${cleanPhoneId} not found in WABA ${cleanWabaId} phone numbers list`);
          throw new OnboardingError(
            `Phone Number ID ${cleanPhoneId} does not belong to WhatsApp Business Account ${cleanWabaId}`,
            400,
            'PHONE_NUMBER_NOT_IN_WABA'
          );
        }
      }
    } catch (listErr: any) {
      if (listErr instanceof OnboardingError && listErr.code === 'PHONE_NUMBER_NOT_IN_WABA') {
        throw listErr;
      }
      logger.warn(`[Onboarding] Note: WABA phone_numbers query returned: ${listErr.message}`);
    }

    // 5. CRITICAL SECURITY GUARD: Cross-Tenant Reassignment Prevention
    const tenantObjectId = new Types.ObjectId(tenantId);

    const conflictingAccount = await WhatsAppAccount.findOne({
      wabaId: cleanWabaId,
      tenantId: { $ne: tenantObjectId },
    });

    if (conflictingAccount) {
      logger.warn(
        `[Onboarding] Cross-tenant conflict! WABA ${cleanWabaId} is already owned by tenant ${conflictingAccount.tenantId}.`
      );
      throw new OnboardingError(
        `WhatsApp Business Account ${cleanWabaId} is already registered to another tenant. Account reassignment is forbidden.`,
        409,
        'ACCOUNT_ALREADY_EXISTS_ANOTHER_TENANT'
      );
    }

    const conflictingNumber = await WhatsAppNumber.findOne({
      phoneNumberId: cleanPhoneId,
      tenantId: { $ne: tenantObjectId },
    });

    if (conflictingNumber) {
      logger.warn(
        `[Onboarding] Cross-tenant conflict! Phone number ${cleanPhoneId} is already owned by tenant ${conflictingNumber.tenantId}.`
      );
      throw new OnboardingError(
        `WhatsApp Phone Number ${cleanPhoneId} is already registered to another tenant. Phone number reassignment is forbidden.`,
        409,
        'PHONE_ALREADY_EXISTS_ANOTHER_TENANT'
      );
    }

    // 6. Subscribe WABA to Application Webhooks
    try {
      await this.callMetaGraphApi<{ success: boolean }>(`${cleanWabaId}/subscribed_apps`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
        },
      });
      logger.info(`[Onboarding] Subscribed app to webhooks for WABA: ${cleanWabaId}`);
    } catch (subErr: any) {
      logger.warn(`[Onboarding] Note: Subscribed apps webhook registration returned: ${subErr.message}`);
    }

    // 7. Persist / Upsert WhatsAppAccount under authenticated tenant
    let account = await WhatsAppAccount.findOne({
      tenantId: tenantObjectId,
      wabaId: cleanWabaId,
    });

    const accountName = label?.trim() || wabaDetails?.name || phoneDetails?.verified_name || 'Meta Developer Test Account';
    const now = new Date();
    // Meta Developer Test Tokens typically expire in ~24 hours
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const credentialMetadata = {
      tokenType: 'BEARER',
      credentialSource: 'MANUAL' as const,
      acquiredAt: now,
      expiresAt,
      isNonExpiring: false,
    };

    const healthMetadata = {
      healthStatus: 'HEALTHY' as const,
      lastCheckedAt: now,
      lastVerifiedAt: now,
      lastSuccessAt: now,
      consecutiveFailures: 0,
      reconnectionRequired: false,
      reconnectionReason: undefined,
      lastAuthErrorCode: undefined,
      lastAuthErrorMessage: undefined,
      lastAuthErrorAt: undefined,
      reconnectionRequiredAt: undefined,
    };

    if (!account) {
      account = new WhatsAppAccount({
        tenantId: tenantObjectId,
        wabaId: cleanWabaId,
        name: accountName,
        status: 'CONNECTED',
        accessToken: cleanToken, // Encrypted on save via pre('save') hook with AES-256-GCM
        credentialMetadata,
        health: healthMetadata,
      });
    } else {
      account.name = accountName;
      account.status = 'CONNECTED';
      account.accessToken = cleanToken;
      account.credentialMetadata = credentialMetadata;
      account.health = healthMetadata;
    }

    await account.save();

    // 8. Persist / Upsert WhatsAppNumber under authenticated tenant
    let number = await WhatsAppNumber.findOne({
      tenantId: tenantObjectId,
      phoneNumberId: cleanPhoneId,
    });

    const displayPhone = phoneDetails?.display_phone_number || 'Unknown';
    const verifiedName = phoneDetails?.verified_name || accountName;
    const qualityRating = phoneDetails?.quality_rating || 'GREEN';

    if (!number) {
      number = new WhatsAppNumber({
        tenantId: tenantObjectId,
        whatsappAccountId: account._id,
        phoneNumberId: cleanPhoneId,
        displayPhoneNumber: displayPhone,
        verifiedName,
        status: 'CONNECTED',
        qualityRating,
        isRegistered: true,
        registeredAt: now,
      });
    } else {
      number.whatsappAccountId = account._id;
      number.displayPhoneNumber = displayPhone;
      number.verifiedName = verifiedName;
      number.status = 'CONNECTED';
      number.qualityRating = qualityRating;
      number.isRegistered = true;
      number.registeredAt = number.registeredAt || now;
    }

    await number.save();

    logger.info(
      `[Onboarding] Tenant ${tenantId} successfully connected Meta Developer Test Number ${cleanPhoneId} (WABA ${cleanWabaId})`
    );

    // 9. Return strictly sanitized response (NEVER return access token!)
    return {
      success: true,
      account: {
        id: account._id.toString(),
        wabaId: account.wabaId,
        name: account.name,
        status: account.status,
        credentialMetadata: {
          tokenType: account.credentialMetadata?.tokenType,
          credentialSource: account.credentialMetadata?.credentialSource,
          acquiredAt: account.credentialMetadata?.acquiredAt,
          expiresAt: account.credentialMetadata?.expiresAt,
          isNonExpiring: account.credentialMetadata?.isNonExpiring,
        },
      },
      number: {
        id: number._id.toString(),
        phoneNumberId: number.phoneNumberId,
        displayPhoneNumber: number.displayPhoneNumber,
        verifiedName: number.verifiedName,
        status: number.status,
        qualityRating: number.qualityRating,
      },
    };
  }

  /**
   * Disconnects active WhatsApp account and associated phone numbers for the tenant.
   */
  public async disconnectAccount(tenantId: string): Promise<{ success: boolean; message: string }> {
    const tenantObjectId = new Types.ObjectId(tenantId);

    await WhatsAppAccount.updateMany(
      { tenantId: tenantObjectId, status: 'CONNECTED' },
      {
        $set: {
          status: 'DISCONNECTED',
          'health.reconnectionRequired': true,
          'health.reconnectionReason': 'Manually disconnected by user',
        },
      }
    );

    await WhatsAppNumber.updateMany(
      { tenantId: tenantObjectId, status: 'CONNECTED' },
      { $set: { status: 'DISCONNECTED' } }
    );

    logger.info(`[Onboarding] Tenant ${tenantId} manually disconnected WhatsApp account and phone numbers`);

    return {
      success: true,
      message: 'WhatsApp account and phone numbers disconnected successfully',
    };
  }

  /**
   * Sends an explicitly requested test message to a verified recipient phone number.
   */
  public async sendTestMessage(params: SendTestMessageParams): Promise<SendTestMessageResult> {
    const { tenantId, recipientPhone, messageText, phoneNumberId } = params;

    if (!recipientPhone || typeof recipientPhone !== 'string' || recipientPhone.trim().replace(/[^0-9]/g, '').length < 7) {
      throw new OnboardingError('Valid recipient phone number is required (minimum 7 digits)', 400, 'INVALID_RECIPIENT_PHONE');
    }

    const tenantObjectId = new Types.ObjectId(tenantId);

    let numberQuery: Record<string, any> = { tenantId: tenantObjectId, status: 'CONNECTED' };
    if (phoneNumberId && typeof phoneNumberId === 'string' && phoneNumberId.trim() !== '') {
      numberQuery.phoneNumberId = phoneNumberId.trim();
    }

    const number = await WhatsAppNumber.findOne(numberQuery).sort({ updatedAt: -1 });
    if (!number) {
      throw new OnboardingError(
        'No connected WhatsApp phone number found for this tenant. Please connect an account first.',
        404,
        'PHONE_NUMBER_NOT_FOUND'
      );
    }

    const account = await WhatsAppAccount.findOne({
      _id: number.whatsappAccountId,
      tenantId: tenantObjectId,
    }).select('+accessToken');

    if (!account || account.status === 'DISCONNECTED') {
      throw new OnboardingError(
        'Associated WhatsApp Business Account is not connected or requires re-authentication',
        400,
        'ACCOUNT_NOT_CONNECTED'
      );
    }

    const accessToken = account.getDecryptedAccessToken();
    if (!accessToken) {
      throw new OnboardingError(
        'Unable to decrypt access token for test message send. Please reconnect the account.',
        500,
        'DECRYPTION_FAILED'
      );
    }

    const textToSend = messageText?.trim() || 'Hello from Oxiro! Your WhatsApp Cloud API test number is successfully connected.';

    logger.info(
      `[Onboarding] Sending explicit test message to ${recipientPhone} from phone number ${number.phoneNumberId} (tenant: ${tenantId})`
    );

    const result = await whatsappCloudApiService.sendTextMessage({
      phoneNumberId: number.phoneNumberId,
      accessToken,
      to: recipientPhone.trim(),
      text: textToSend,
    });

    return {
      success: true,
      messageId: result.messageId,
      recipientId: result.recipientId || recipientPhone,
    };
  }

  /**
   * Securely registers a connected WhatsApp Business phone number with Meta Cloud API.
   * - Validates 6-digit PIN format
   * - Derives tenant identity strictly from authenticated context
   * - Verifies that the phone number belongs to the tenant's connected WhatsApp Business Account
   * - Decrypts access token server-side via AES-256-GCM (never exposed to client or logs)
   * - Acquires atomic lock on phoneNumberId to prevent duplicate / concurrent registrations
   * - Submits POST /{phoneNumberId}/register to Meta Graph API
   * - Confirms success before marking isRegistered: true in database
   * - Completely redacts PIN and credentials from error logs and response
   */
  public async registerPhoneNumber(params: RegisterPhoneNumberParams): Promise<RegisterPhoneNumberResult> {
    const { tenantId, userId, phoneNumberId, pin, dataLocalizationRegion } = params;

    if (!phoneNumberId || typeof phoneNumberId !== 'string' || phoneNumberId.trim() === '') {
      throw new OnboardingError('Missing or invalid phoneNumberId parameter', 400, 'MISSING_PHONE_NUMBER_ID');
    }

    const cleanPhoneId = phoneNumberId.trim();

    if (!pin || typeof pin !== 'string') {
      throw new OnboardingError('Two-step verification PIN is required for phone number registration', 400, 'MISSING_PIN');
    }

    const cleanPin = pin.trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      throw new OnboardingError(
        'Invalid PIN format. Two-step verification PIN must be a 6-digit numeric string (0-9).',
        400,
        'INVALID_PIN_FORMAT'
      );
    }

    let cleanRegion: string | undefined = undefined;
    if (dataLocalizationRegion) {
      if (typeof dataLocalizationRegion !== 'string' || !/^[A-Za-z]{2}$/.test(dataLocalizationRegion.trim())) {
        throw new OnboardingError(
          'Invalid data_localization_region format. Must be a 2-letter uppercase country code (e.g. CH, DE).',
          400,
          'INVALID_DATA_LOCALIZATION_REGION'
        );
      }
      cleanRegion = dataLocalizationRegion.trim().toUpperCase();
    }

    // Concurrency protection: atomic lock per phone number
    const lockKey = `lock:phone_reg:${cleanPhoneId}`;
    let lockAcquired = false;

    if (this.registrationLocks.has(cleanPhoneId)) {
      throw new OnboardingError(
        `Registration is currently in progress for phone number ${cleanPhoneId}. Please wait.`,
        409,
        'REGISTRATION_IN_PROGRESS'
      );
    }

    if (isRedisConnected()) {
      try {
        const redis = getRedisClient();
        const res = await redis.set(lockKey, 'locked', 'EX', 30, 'NX');
        if (res !== 'OK') {
          throw new OnboardingError(
            `Registration is currently in progress for phone number ${cleanPhoneId}. Please wait.`,
            409,
            'REGISTRATION_IN_PROGRESS'
          );
        }
        lockAcquired = true;
      } catch (err: any) {
        if (err instanceof OnboardingError) throw err;
        logger.warn(`[Onboarding] Redis registration lock warning: ${err.message}`);
      }
    }

    this.registrationLocks.add(cleanPhoneId);

    try {
      const tenantObjectId = new Types.ObjectId(tenantId);

      // Verify ownership: Phone number MUST belong to authenticated tenant
      const number = await WhatsAppNumber.findOne({
        phoneNumberId: cleanPhoneId,
        tenantId: tenantObjectId,
      });

      if (!number) {
        // Check if number exists under another tenant
        const otherTenantNumber = await WhatsAppNumber.findOne({
          phoneNumberId: cleanPhoneId,
        });
        if (otherTenantNumber) {
          logger.warn(
            `[Onboarding] Cross-tenant registration attempt! Authenticated tenant ${tenantId} tried registering phone number ${cleanPhoneId} belonging to tenant ${otherTenantNumber.tenantId}.`
          );
          throw new OnboardingError(
            'Phone number not found or does not belong to the authenticated tenant',
            404,
            'PHONE_NUMBER_NOT_FOUND'
          );
        }
        throw new OnboardingError(
          'Phone number not found for this tenant. Please connect the number via Meta Embedded Signup first.',
          404,
          'PHONE_NUMBER_NOT_FOUND'
        );
      }

      // Verify associated WhatsApp Business Account belongs to authenticated tenant
      const account = await WhatsAppAccount.findOne({
        _id: number.whatsappAccountId,
        tenantId: tenantObjectId,
      }).select('+accessToken');

      if (!account) {
        throw new OnboardingError(
          'Associated WhatsApp Business Account not found for this tenant',
          404,
          'ACCOUNT_NOT_FOUND'
        );
      }

      if (account.status === 'DISCONNECTED') {
        throw new OnboardingError(
          'Associated WhatsApp Business Account is disconnected. Please reconnect before registering.',
          400,
          'ACCOUNT_NOT_CONNECTED'
        );
      }

      // Decrypt access token server-side (bound to tenantId AAD)
      const accessToken = account.getDecryptedAccessToken();
      if (!accessToken) {
        logger.error(`[Onboarding] Failed to decrypt access token for account ${account._id} on tenant ${tenantId}`);
        throw new OnboardingError(
          'Unable to decrypt access token for registration. Account may require re-authentication.',
          500,
          'DECRYPTION_FAILED'
        );
      }

      // Execute Meta Graph API call: POST /{phoneNumberId}/register
      // PIN and token are NEVER written to logs
      logger.info(
        `[Onboarding] Registering WhatsApp phone number with Meta Cloud API: ${cleanPhoneId} (tenant: ${tenantId}, user: ${userId})`
      );

      const requestBody: Record<string, any> = {
        messaging_product: 'whatsapp',
        pin: cleanPin,
      };
      if (cleanRegion) {
        requestBody.data_localization_region = cleanRegion;
      }

      const metaResponse = await this.callMetaGraphApi<{ success: boolean }>(`${cleanPhoneId}/register`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: requestBody,
      });

      if (!metaResponse || metaResponse.success !== true) {
        throw new OnboardingError(
          'Meta Graph API did not confirm successful phone number registration',
          502,
          'REGISTRATION_NOT_CONFIRMED'
        );
      }

      // Persist registration status
      number.isRegistered = true;
      number.registeredAt = new Date();
      number.status = 'CONNECTED';
      await number.save();

      logger.info(`[Onboarding] Successfully registered WhatsApp phone number ${cleanPhoneId} for tenant ${tenantId}`);

      return {
        success: true,
        message: 'Phone number successfully registered with WhatsApp Cloud API',
        phoneNumber: {
          id: number._id.toString(),
          phoneNumberId: number.phoneNumberId,
          displayPhoneNumber: number.displayPhoneNumber,
          status: number.status,
          isRegistered: true,
          registeredAt: number.registeredAt,
        },
      };
    } finally {
      this.registrationLocks.delete(cleanPhoneId);
      if (lockAcquired && isRedisConnected()) {
        try {
          const redis = getRedisClient();
          await redis.del(lockKey);
        } catch (err: any) {
          logger.warn(`[Onboarding] Error releasing Redis registration lock: ${err.message}`);
        }
      }
    }
  }
}

export const whatsappOnboardingService = new WhatsAppOnboardingService();
export default whatsappOnboardingService;
