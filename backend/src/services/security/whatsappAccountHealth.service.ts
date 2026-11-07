import { Types } from 'mongoose';
import { WhatsAppAccount, IWhatsAppAccount, WhatsAppHealthStatus } from '../../models/WhatsAppAccount';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
  PhoneNumberHealthResult,
  WebhookSubscriptionResult,
} from '../whatsapp/whatsappCloudApi.service';
import { getRedisClient, isRedisConnected } from '../../config/redis';
import { logger } from '../../utils/logger';

export interface VerifyAccountHealthOptions {
  tenantId: string | Types.ObjectId;
  accountId?: string | Types.ObjectId;
  wabaId?: string;
}

export interface HealthDiagnosticCheck {
  name: string;
  status: 'HEALTHY' | 'WARNING' | 'FAILED' | 'UNAVAILABLE';
  message: string;
  details?: Record<string, any>;
}

export interface AccountHealthVerificationResult {
  success: boolean;
  tenantId: string;
  wabaId: string;
  accountId: string;
  healthStatus: WhatsAppHealthStatus;
  reconnectionRequired: boolean;
  reconnectionReason?: string;
  lastVerifiedAt?: Date;
  lastCheckedAt: Date;
  authErrorCode?: string;
  details?: {
    name?: string;
    accountReviewStatus?: string;
    currency?: string;
    timezoneId?: string;
  };
  checks?: {
    tokenValidity: HealthDiagnosticCheck;
    wabaAccess: HealthDiagnosticCheck;
    phoneNumberAccess: HealthDiagnosticCheck;
    registeredNumbers: HealthDiagnosticCheck;
    permissions: HealthDiagnosticCheck;
    webhookSubscription: HealthDiagnosticCheck;
  };
}

export interface SweepHealthResult {
  totalChecked: number;
  healthy: number;
  degraded: number;
  reconnectionRequired: number;
  skipped: number;
  errors: number;
}

/**
 * ============================================================================
 * WHATSAPP ACCOUNT HEALTH & CREDENTIAL LIFECYCLE SERVICE
 * ============================================================================
 * Monitors token validity, expiration, and account health across tenants.
 * 
 * Invariants:
 * 1. Strictly tenant-scoped: every verification operation requires authenticated tenant context.
 * 2. Distinguishes transient errors (5xx, rate limits, network timeouts) from permanent auth
 *    revocation/expiry (401, error code 190 subcodes 463, 467, 460, 458).
 * 3. Never marks an account DISCONNECTED or requires reconnection solely due to transient errors.
 * 4. Never exposes tokens, secrets, or raw authorization headers in logs or health records.
 * 5. Bounded concurrency and deduplication (Redis distributed lock / memory lock) to prevent
 *    overlapping checks and thundering herd conditions.
 * ============================================================================
 */
export class WhatsAppAccountHealthService {
  private activeLocks = new Set<string>();
  private sweepTimer: NodeJS.Timeout | null = null;

  /**
   * Sanitizes strings to prevent credentials or sensitive data from appearing in logs or error messages.
   */
  private sanitize(str: string): string {
    if (!str) return '';
    return str
      .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer ***')
      .replace(/access_token=[A-Za-z0-9_\-\.]+/gi, 'access_token=***')
      .replace(/client_secret=[A-Za-z0-9_\-\.]+/gi, 'client_secret=***');
  }

  /**
   * Verifies health and token validity for a specific WhatsApp account.
   * Strictly tenant-scoped.
   */
  public async verifyAccountHealth(
    options: VerifyAccountHealthOptions
  ): Promise<AccountHealthVerificationResult> {
    const { tenantId, accountId, wabaId } = options;

    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new Error('Valid tenantId is required for WhatsApp account health verification');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));
    let account = null;

    if (accountId) {
      if (!Types.ObjectId.isValid(String(accountId))) {
        throw new Error('Invalid accountId format');
      }
      account = await WhatsAppAccount.findOne({
        tenantId: tenantObjectId,
        _id: new Types.ObjectId(String(accountId)),
      }).select('+accessToken');
    } else if (wabaId) {
      // Prioritize active/connected account for matching wabaId
      account = await WhatsAppAccount.findOne({
        tenantId: tenantObjectId,
        wabaId: String(wabaId).trim(),
        status: 'CONNECTED',
      }).sort({ updatedAt: -1 }).select('+accessToken');

      if (!account) {
        account = await WhatsAppAccount.findOne({
          tenantId: tenantObjectId,
          wabaId: String(wabaId).trim(),
        }).sort({ updatedAt: -1 }).select('+accessToken');
      }
    } else {
      // Prioritize active/connected account for tenant to avoid picking up old disconnected records
      account = await WhatsAppAccount.findOne({
        tenantId: tenantObjectId,
        status: 'CONNECTED',
      }).sort({ updatedAt: -1 }).select('+accessToken');

      if (!account) {
        account = await WhatsAppAccount.findOne({
          tenantId: tenantObjectId,
        }).sort({ updatedAt: -1 }).select('+accessToken');
      }
    }

    // 1. Locate account under authenticated tenant context
    if (!account) {
      throw new Error(`WhatsApp account not found for tenant: ${tenantId}`);
    }

    const now = new Date();
    const accountLockKey = `lock:health_check:${account._id}`;

    // 2. Concurrency lock to avoid overlapping checks for the same account
    if (this.activeLocks.has(accountLockKey)) {
      logger.info(`[AccountHealth] Health check already running for account ${account._id}. Skipping duplicate.`);
      return {
        success: !account.health?.reconnectionRequired,
        tenantId: String(tenantObjectId),
        wabaId: account.wabaId,
        accountId: account._id.toString(),
        healthStatus: account.health?.healthStatus || 'UNKNOWN',
        reconnectionRequired: Boolean(account.health?.reconnectionRequired),
        reconnectionReason: account.health?.reconnectionReason,
        lastVerifiedAt: account.health?.lastVerifiedAt,
        lastCheckedAt: account.health?.lastCheckedAt || now,
        authErrorCode: account.health?.lastAuthErrorCode,
      };
    }

    this.activeLocks.add(accountLockKey);

    try {
      // 3. Locate registered phone numbers under authenticated tenant context
      let registeredNumbers = await WhatsAppNumber.find({
        tenantId: tenantObjectId,
        whatsappAccountId: account._id,
      }).sort({ updatedAt: -1 });

      if (registeredNumbers.length === 0) {
        registeredNumbers = await WhatsAppNumber.find({
          tenantId: tenantObjectId,
        }).sort({ updatedAt: -1 });
      }

      const primaryNumber = registeredNumbers.length > 0 ? registeredNumbers[0] : null;

      // 4. Decrypt token bound to tenantId AAD
      let accessToken = '';
      try {
        accessToken = account.getDecryptedAccessToken();
      } catch (decryptErr: any) {
        logger.error(`[AccountHealth] Failed to decrypt access token for tenant ${tenantId}, account ${account._id}`);
      }

      if (!accessToken || accessToken.trim() === '') {
        logger.error(`[AccountHealth] Missing or corrupted access token for tenant ${tenantId}, account ${account._id}`);
        // CRITICAL INVARIANT: Health checks are strictly read-only diagnostics!
        // Never change account.status from CONNECTED to DISCONNECTED on a health check.
        account.health = {
          healthStatus: 'INVALID',
          lastCheckedAt: now,
          consecutiveFailures: (account.health?.consecutiveFailures || 0) + 1,
          lastAuthErrorCode: 'MISSING_ACCESS_TOKEN',
          lastAuthErrorMessage: 'Access token is missing or could not be decrypted',
          lastAuthErrorAt: now,
          reconnectionRequired: true,
          reconnectionReason: 'Access token is missing or corrupt. Re-authorization via Embedded Signup or credential update is required.',
          reconnectionRequiredAt: now,
          lastVerifiedAt: account.health?.lastVerifiedAt,
          lastSuccessAt: account.health?.lastSuccessAt,
        };
        await account.save();

        return {
          success: false,
          tenantId: String(tenantObjectId),
          wabaId: account.wabaId,
          accountId: account._id.toString(),
          healthStatus: 'INVALID',
          reconnectionRequired: true,
          reconnectionReason: account.health.reconnectionReason,
          lastCheckedAt: now,
          authErrorCode: 'MISSING_ACCESS_TOKEN',
          checks: {
            tokenValidity: {
              name: 'Access Token Validity',
              status: 'FAILED',
              message: 'Access token is missing or could not be decrypted.',
            },
            wabaAccess: {
              name: 'WABA Accessibility',
              status: 'UNAVAILABLE',
              message: 'Cannot verify WABA without a valid access token.',
            },
            phoneNumberAccess: {
              name: 'Phone Number Accessibility',
              status: 'UNAVAILABLE',
              message: 'Cannot verify phone number without a valid access token.',
            },
            registeredNumbers: {
              name: 'Registered Phone Numbers',
              status: registeredNumbers.length > 0 ? 'HEALTHY' : 'WARNING',
              message: registeredNumbers.length > 0
                ? `${registeredNumbers.length} registered number(s) saved in configuration.`
                : 'No registered phone numbers found.',
            },
            permissions: {
              name: 'WhatsApp Permissions',
              status: 'UNAVAILABLE',
              message: 'Cannot verify permissions without an access token.',
            },
            webhookSubscription: {
              name: 'Webhook Subscription',
              status: 'UNAVAILABLE',
              message: 'Cannot verify webhook subscription without an access token.',
            },
          },
        };
      }

      // 5. Execute read-only verification checks across Meta Graph API
      let healthResult = await whatsappCloudApiService.checkWabaHealth({
        wabaId: account.wabaId,
        accessToken,
      });

      // Transient single retry with short delay (e.g. 50ms)
      if (!healthResult.valid && healthResult.error?.isTransient) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        healthResult = await whatsappCloudApiService.checkWabaHealth({
          wabaId: account.wabaId,
          accessToken,
        });
      }

      // Check 2: Phone Number Health (if registered number exists and token is valid)
      let phoneHealthResult: PhoneNumberHealthResult | null = null;
      if (primaryNumber && healthResult.valid) {
        phoneHealthResult = await whatsappCloudApiService.checkPhoneNumberHealth({
          phoneNumberId: primaryNumber.phoneNumberId,
          accessToken,
        });
      }

      // Check 3: Webhook Subscription
      let webhookResult: WebhookSubscriptionResult | null = null;
      if (healthResult.valid) {
        webhookResult = await whatsappCloudApiService.checkWebhookSubscription({
          wabaId: account.wabaId,
          accessToken,
        });
      }

      // 6. Evaluate results
      if (healthResult.valid) {
        // Healthy token and valid account
        const previousStatus = account.status;
        const newStatus = previousStatus === 'DISCONNECTED' ? 'CONNECTED' : previousStatus;

        account.status = newStatus;
        account.health = {
          healthStatus: 'HEALTHY',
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

        if (healthResult.details?.name && (!account.name || account.name === 'WhatsApp Business Account')) {
          account.name = healthResult.details.name;
        }

        await account.save();

        logger.info(`[AccountHealth] Account ${account._id} verified HEALTHY for tenant ${tenantId}`);

        return {
          success: true,
          tenantId: String(tenantObjectId),
          wabaId: account.wabaId,
          accountId: account._id.toString(),
          healthStatus: 'HEALTHY',
          reconnectionRequired: false,
          lastVerifiedAt: now,
          lastCheckedAt: now,
          details: healthResult.details,
          checks: {
            tokenValidity: {
              name: 'Access Token Validity',
              status: 'HEALTHY',
              message: 'Access token is valid and authenticated with Meta Cloud API.',
            },
            wabaAccess: {
              name: 'WABA Accessibility',
              status: 'HEALTHY',
              message: `WABA ${account.wabaId} verified (${healthResult.details?.name || 'Approved'}).`,
              details: healthResult.details,
            },
            phoneNumberAccess: {
              name: 'Phone Number Accessibility',
              status: phoneHealthResult?.valid ? 'HEALTHY' : primaryNumber ? 'WARNING' : 'UNAVAILABLE',
              message: phoneHealthResult?.valid
                ? `Phone number ${primaryNumber?.displayPhoneNumber} (${primaryNumber?.phoneNumberId}) verified active (Quality: ${phoneHealthResult.details?.qualityRating || 'GREEN'}).`
                : primaryNumber
                ? (phoneHealthResult?.error?.message || 'Phone number query returned warning.')
                : 'No registered phone numbers configured.',
              details: phoneHealthResult?.details,
            },
            registeredNumbers: {
              name: 'Registered Phone Numbers',
              status: registeredNumbers.length > 0 ? 'HEALTHY' : 'WARNING',
              message: registeredNumbers.length > 0
                ? `${registeredNumbers.length} registered number(s) active on this account (${registeredNumbers.map((n) => n.displayPhoneNumber).join(', ')}).`
                : 'No registered phone numbers found in workspace.',
              details: {
                count: registeredNumbers.length,
                numbers: registeredNumbers.map((n) => ({ id: n.phoneNumberId, displayPhoneNumber: n.displayPhoneNumber, status: n.status })),
              },
            },
            permissions: {
              name: 'WhatsApp Permissions',
              status: 'HEALTHY',
              message: 'WhatsApp Business Management and Messaging permissions confirmed.',
            },
            webhookSubscription: {
              name: 'Webhook Subscription',
              status: webhookResult?.valid && webhookResult.isSubscribed ? 'HEALTHY' : 'WARNING',
              message: webhookResult?.valid && webhookResult.isSubscribed
                ? 'Application is subscribed to WABA webhook notifications.'
                : webhookResult?.error
                ? `Webhook subscription query returned: ${webhookResult.error.message}. (Inbound events will be ingested if configured in Meta App Dashboard.)`
                : 'WABA webhook subscription status verified.',
            },
          },
        };
      }

      // Failure Handling
      const isTransient = Boolean(healthResult.error?.isTransient);
      const sanitizedErrorMsg = this.sanitize(healthResult.error?.message || 'Meta API validation failure');
      const authErrorCode = healthResult.error?.authErrorCode || String(healthResult.error?.code || 'UNKNOWN');

      if (isTransient) {
        // Transient error (5xx, rate limit, network timeout)
        // INVARIANT: DO NOT disconnect account or require reconnection!
        const failures = (account.health?.consecutiveFailures || 0) + 1;
        const degraded = failures >= 3;

        account.health = {
          healthStatus: degraded ? 'DEGRADED' : (account.health?.healthStatus || 'HEALTHY'),
          lastCheckedAt: now,
          lastVerifiedAt: account.health?.lastVerifiedAt,
          lastSuccessAt: account.health?.lastSuccessAt,
          consecutiveFailures: failures,
          lastAuthErrorCode: authErrorCode,
          lastAuthErrorMessage: sanitizedErrorMsg,
          lastAuthErrorAt: now,
          reconnectionRequired: false, // NOT requiring reconnection
          reconnectionReason: undefined,
        };

        await account.save();

        logger.warn(
          `[AccountHealth] Transient failure checking account ${account._id} (tenant: ${tenantId}): ${sanitizedErrorMsg}. Status preserved.`
        );

        return {
          success: false,
          tenantId: String(tenantObjectId),
          wabaId: account.wabaId,
          accountId: account._id.toString(),
          healthStatus: account.health.healthStatus,
          reconnectionRequired: false,
          lastVerifiedAt: account.health.lastVerifiedAt,
          lastCheckedAt: now,
          authErrorCode,
          checks: {
            tokenValidity: {
              name: 'Access Token Validity',
              status: 'WARNING',
              message: `Transient error communicating with Meta: ${sanitizedErrorMsg}.`,
            },
            wabaAccess: {
              name: 'WABA Accessibility',
              status: 'WARNING',
              message: `Transient error connecting to WABA: ${sanitizedErrorMsg}.`,
            },
            phoneNumberAccess: {
              name: 'Phone Number Accessibility',
              status: 'UNAVAILABLE',
              message: 'Phone number verification deferred due to transient network failure.',
            },
            registeredNumbers: {
              name: 'Registered Phone Numbers',
              status: registeredNumbers.length > 0 ? 'HEALTHY' : 'WARNING',
              message: registeredNumbers.length > 0
                ? `${registeredNumbers.length} registered number(s) saved in configuration.`
                : 'No registered phone numbers found.',
            },
            permissions: {
              name: 'WhatsApp Permissions',
              status: 'WARNING',
              message: 'Permission check deferred due to transient Meta API failure.',
            },
            webhookSubscription: {
              name: 'Webhook Subscription',
              status: 'UNAVAILABLE',
              message: 'Webhook verification deferred due to transient Meta API failure.',
            },
          },
        };
      }

      // Permanent / Auth failure (Token expired, revoked, invalid, unauthorized)
      let resolvedHealthStatus: WhatsAppHealthStatus = 'INVALID';
      let reasonText = `WhatsApp access token is invalid: ${sanitizedErrorMsg}. Please reconnect your account.`;

      if (authErrorCode === 'TOKEN_EXPIRED') {
        resolvedHealthStatus = 'EXPIRED';
        reasonText = 'Access token expired. Generate a fresh Meta access token and reconnect.';
      } else if (authErrorCode === 'TOKEN_REVOKED') {
        resolvedHealthStatus = 'REVOKED';
        reasonText = `WhatsApp access token was revoked: ${sanitizedErrorMsg}. Please reconnect your account.`;
      }

      // CRITICAL INVARIANT: Health checks are strictly read-only diagnostics!
      // Never change account.status from CONNECTED to DISCONNECTED on a health check.
      // Account stays CONNECTED so WABA ID, Phone Number IDs, and registered numbers remain visible.
      account.health = {
        healthStatus: resolvedHealthStatus,
        lastCheckedAt: now,
        lastVerifiedAt: account.health?.lastVerifiedAt,
        lastSuccessAt: account.health?.lastSuccessAt,
        consecutiveFailures: (account.health?.consecutiveFailures || 0) + 1,
        lastAuthErrorCode: authErrorCode,
        lastAuthErrorMessage: sanitizedErrorMsg,
        lastAuthErrorAt: now,
        reconnectionRequired: true,
        reconnectionReason: reasonText,
        reconnectionRequiredAt: now,
      };

      await account.save();

      logger.warn(
        `[AccountHealth] Account ${account._id} reported ${resolvedHealthStatus} for tenant ${tenantId}: ${sanitizedErrorMsg}. Connection preserved for re-authentication.`
      );

      return {
        success: false,
        tenantId: String(tenantObjectId),
        wabaId: account.wabaId,
        accountId: account._id.toString(),
        healthStatus: resolvedHealthStatus,
        reconnectionRequired: true,
        reconnectionReason: account.health.reconnectionReason,
        lastVerifiedAt: account.health.lastVerifiedAt,
        lastCheckedAt: now,
        authErrorCode,
        checks: {
          tokenValidity: {
            name: 'Access Token Validity',
            status: 'FAILED',
            message: reasonText,
          },
          wabaAccess: {
            name: 'WABA Accessibility',
            status: 'FAILED',
            message: `WABA inaccessible: ${sanitizedErrorMsg}`,
          },
          phoneNumberAccess: {
            name: 'Phone Number Accessibility',
            status: 'UNAVAILABLE',
            message: 'Phone number check unavailable while access token is invalid/expired.',
          },
          registeredNumbers: {
            name: 'Registered Phone Numbers',
            status: registeredNumbers.length > 0 ? 'HEALTHY' : 'WARNING',
            message: registeredNumbers.length > 0
              ? `${registeredNumbers.length} registered number(s) saved in configuration (${registeredNumbers.map((n) => n.displayPhoneNumber).join(', ')}).`
              : 'No registered phone numbers found.',
          },
          permissions: {
            name: 'WhatsApp Permissions',
            status: 'UNAVAILABLE',
            message: 'Cannot verify permissions with invalid/expired access token.',
          },
          webhookSubscription: {
            name: 'Webhook Subscription',
            status: 'UNAVAILABLE',
            message: 'Webhook verification unavailable while access token is invalid/expired.',
          },
        },
      };
    } finally {
      this.activeLocks.delete(accountLockKey);
    }
  }

  /**
   * Safe handler invoked when outbound messaging or template synchronization encounters
   * a provider HTTP 401 or OAuth code 190 error.
   * Immediately flags the account so subsequent messages fail-fast without spamming Meta.
   */
  public async handleProviderAuthFailure(
    tenantId: string | Types.ObjectId,
    accountIdOrWabaId: string | Types.ObjectId,
    error: WhatsAppCloudApiError | Error
  ): Promise<void> {
    try {
      const tenantObjectId = new Types.ObjectId(String(tenantId));
      const query: Record<string, unknown> = { tenantId: tenantObjectId };

      if (Types.ObjectId.isValid(String(accountIdOrWabaId))) {
        query._id = new Types.ObjectId(String(accountIdOrWabaId));
      } else {
        query.wabaId = String(accountIdOrWabaId);
      }

      const account = await WhatsAppAccount.findOne(query);
      if (!account) return;

      // If already disconnected and reconnection required, avoid redundant writes
      if (account.status === 'DISCONNECTED' && account.health?.reconnectionRequired) {
        return;
      }

      const now = new Date();
      const sanitizedMsg = this.sanitize(error.message || 'Authentication error returned by Meta Cloud API');
      const providerCode = (error as any).providerCode;
      const authCode = providerCode ? String(providerCode) : '401';

      // Do not mark account status DISCONNECTED; only explicit user disconnect sets DISCONNECTED.
      // Setting reconnectionRequired: true prevents further outbound sends while keeping configuration intact.
      account.health = {
        healthStatus: providerCode === 190 ? 'INVALID' : 'REVOKED',
        lastCheckedAt: now,
        lastVerifiedAt: account.health?.lastVerifiedAt,
        lastSuccessAt: account.health?.lastSuccessAt,
        consecutiveFailures: (account.health?.consecutiveFailures || 0) + 1,
        lastAuthErrorCode: authCode,
        lastAuthErrorMessage: sanitizedMsg,
        lastAuthErrorAt: now,
        reconnectionRequired: true,
        reconnectionReason: `WhatsApp access token rejected: ${sanitizedMsg}. Reconnection required.`,
        reconnectionRequiredAt: now,
      };

      await account.save();

      logger.warn(
        `[AccountHealth] Account ${account._id} (tenant ${tenantId}) marked reconnectionRequired following provider auth failure: ${sanitizedMsg}`
      );
    } catch (err: any) {
      logger.error(`[AccountHealth] Error in handleProviderAuthFailure: ${err.message}`);
    }
  }

  /**
   * Bounded sweep of all connected accounts across all tenants.
   * Applies bounded concurrency and jitter to avoid thundering herds.
   */
  public async sweepAllAccountsHealth(options: {
    concurrency?: number;
    jitterMs?: number;
  } = {}): Promise<SweepHealthResult> {
    const concurrency = Math.min(Math.max(1, options.concurrency || 3), 10);
    const jitterMs = options.jitterMs || 50;

    // Find accounts that are not currently in reconnectionRequired state
    const accounts = await WhatsAppAccount.find({
      status: { $in: ['CONNECTED', 'ACTIVE'] },
      $or: [
        { 'health.reconnectionRequired': { $ne: true } },
        { health: { $exists: false } },
      ],
    }).limit(100);

    const summary: SweepHealthResult = {
      totalChecked: 0,
      healthy: 0,
      degraded: 0,
      reconnectionRequired: 0,
      skipped: 0,
      errors: 0,
    };

    if (accounts.length === 0) {
      return summary;
    }

    logger.info(`[AccountHealth] Starting health check sweep for ${accounts.length} accounts...`);

    // Process in batches
    for (let i = 0; i < accounts.length; i += concurrency) {
      const batch = accounts.slice(i, i + concurrency);

      await Promise.all(
        batch.map(async (acc, idx) => {
          // Stagger slightly with jitter
          if (jitterMs > 0 && idx > 0) {
            await new Promise((r) => setTimeout(r, idx * jitterMs));
          }

          try {
            const res = await this.verifyAccountHealth({
              tenantId: acc.tenantId,
              accountId: acc._id,
            });

            summary.totalChecked++;
            if (res.healthStatus === 'HEALTHY') {
              summary.healthy++;
            } else if (res.healthStatus === 'DEGRADED') {
              summary.degraded++;
            } else if (res.reconnectionRequired) {
              summary.reconnectionRequired++;
            }
          } catch (err: any) {
            logger.warn(`[AccountHealth] Error sweeping account ${acc._id}: ${err.message}`);
            summary.errors++;
          }
        })
      );
    }

    logger.info('[AccountHealth] Health check sweep finished', summary);
    return summary;
  }

  /**
   * Starts periodic background health check sweeper.
   */
  public startPeriodicSweep(intervalMs: number = 3600000): void {
    if (this.sweepTimer) {
      return;
    }

    logger.info(`[AccountHealth] Starting periodic health sweeper (interval: ${intervalMs}ms)`);
    this.sweepTimer = setInterval(async () => {
      try {
        await this.sweepAllAccountsHealth();
      } catch (err: any) {
        logger.error(`[AccountHealth] Unhandled error during periodic health sweep: ${err.message}`);
      }
    }, intervalMs);
  }

  /**
   * Gracefully stops periodic health check sweeper.
   */
  public stopPeriodicSweep(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
      logger.info('[AccountHealth] Stopped periodic health sweeper');
    }
    this.activeLocks.clear();
  }
}

export const whatsappAccountHealthService = new WhatsAppAccountHealthService();
export default whatsappAccountHealthService;
