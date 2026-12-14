import { Types } from 'mongoose';
import { WhatsAppNumber } from '../../models/WhatsAppNumber';
import { Tenant } from '../../models/Tenant';
import { WhatsAppAccount } from '../../models/WhatsAppAccount';
import { logger } from '../../utils/logger';

export interface ResolvedTenantContext {
  tenantId: Types.ObjectId;
  whatsappNumberId: Types.ObjectId;
  whatsappAccountId?: Types.ObjectId;
}

/**
 * ============================================================================
 * TENANT RESOLVER SERVICE (MULTI-TENANT ROUTING)
 * ============================================================================
 * Resolves an incoming WhatsApp phone_number_id to its corresponding
 * Tenant and WhatsAppNumber records.
 * 
 * Multi-tenant Resolution Hierarchy:
 *   phone_number_id (Meta Webhook)
 *         ↓
 *   WhatsAppNumber
 *         ↓
 *   tenantId + whatsappNumberId
 * 
 * TEMPORARY DEVELOPMENT MAPPING:
 * If no WhatsAppNumber exists yet in the database for the given phone_number_id,
 * this service provisions a default development Tenant, WhatsAppAccount, and
 * WhatsAppNumber so that webhook ingestion and message persistence can be tested
 * end-to-end without requiring manual onboarding API calls.
 * ============================================================================
 */
export class TenantResolverService {
  /**
   * Resolves tenant context from phone_number_id
   */
  public async resolveByPhoneNumberId(params: {
    phoneNumberId: string;
    displayPhoneNumber?: string;
    wabaId?: string;
  }): Promise<ResolvedTenantContext | null> {
    const { phoneNumberId, displayPhoneNumber = '', wabaId = '' } = params;

    if (!phoneNumberId || phoneNumberId === 'unknown') {
      logger.error('Cannot resolve tenant: missing or unknown phone_number_id');
      return null;
    }

    // 1. Production resolution: Lookup registered WhatsAppNumber in MongoDB
    // Multi-tenant safety: Check for duplicate/ambiguous registrations across tenants
    const matchingNumbers = await WhatsAppNumber.find({ phoneNumberId });
    if (matchingNumbers.length > 1) {
      logger.error(
        `[TENANT_RESOLVER_QUARANTINE] Ambiguous routing: phone_number_id "${phoneNumberId}" is registered to ${matchingNumbers.length} tenants (${matchingNumbers.map((m) => m.tenantId.toString()).join(', ')}). Quarantining webhook event to prevent cross-tenant data leakage.`
      );
      return null;
    }

    if (
      matchingNumbers.length === 1 &&
      ['ACTIVE', 'CONNECTED'].includes(matchingNumbers[0].status)
    ) {
      const registeredNumber = matchingNumbers[0];
      return {
        tenantId: registeredNumber.tenantId,
        whatsappNumberId: registeredNumber._id,
        whatsappAccountId: registeredNumber.whatsappAccountId,
      };
    }

    // 2. Strict Production Guard: Reject unknown phone_number_ids in production
    // Development auto-provisioning is strictly disabled unless explicitly in development mode
    // Never allow the development fallback in production, even if this
    // service is invoked without the application-level environment validator.
    const isDevelopment =
      process.env.NODE_ENV === 'development' ||
      (process.env.NODE_ENV !== 'production' &&
        process.env.ENABLE_DEV_TENANT_PROVISIONING === 'true');

    if (!isDevelopment) {
      logger.warn(
        `[TENANT_RESOLVER] Rejecting unknown phone_number_id: "${phoneNumberId}" in production mode. Auto-provisioning is disabled.`
      );
      return null;
    }

    // 3. Temporary Development Fallback (Accessible ONLY in explicit development mode)
    logger.warn(
      `[DEV-MAPPING] No WhatsAppNumber record found for phone_number_id: "${phoneNumberId}". Auto-provisioning development tenant context (development mode active).`
    );

    return await this.provisionDevTenantMapping({
      phoneNumberId,
      displayPhoneNumber,
      wabaId,
    });
  }

  /**
   * [TEMPORARY DEV-ONLY]
   * Ensures a default test tenant and WhatsAppNumber exist in MongoDB Atlas.
   */
  private async provisionDevTenantMapping(params: {
    phoneNumberId: string;
    displayPhoneNumber: string;
    wabaId: string;
  }): Promise<ResolvedTenantContext> {
    const { phoneNumberId, displayPhoneNumber, wabaId } = params;

    // 1. Find or create default Dev Tenant
    let devTenant = await Tenant.findOne({ slug: 'dev-tenant' });
    if (!devTenant) {
      devTenant = await Tenant.create({
        name: 'Oxiro Dev Tenant',
        slug: 'dev-tenant',
        status: 'ACTIVE',
      });
      logger.info(`[DEV-MAPPING] Created development Tenant (ID: ${devTenant._id})`);
    }

    // 2. Find or create default Dev WhatsAppAccount
    const accountWabaId = wabaId || 'dev-waba-account';
    let devAccount = await WhatsAppAccount.findOne({
      tenantId: devTenant._id,
      wabaId: accountWabaId,
    });

    if (!devAccount) {
      devAccount = await WhatsAppAccount.create({
        tenantId: devTenant._id,
        wabaId: accountWabaId,
        name: 'Development WhatsApp Account',
        status: 'ACTIVE',
        accessToken: process.env.WHATSAPP_ACCESS_TOKEN || 'mock_development_token',
      });
      logger.info(`[DEV-MAPPING] Created development WhatsAppAccount (ID: ${devAccount._id})`);
    }

    // 3. Find or create WhatsAppNumber
    let devNumber = await WhatsAppNumber.findOne({
      tenantId: devTenant._id,
      phoneNumberId,
    });

    if (!devNumber) {
      devNumber = await WhatsAppNumber.create({
        tenantId: devTenant._id,
        whatsappAccountId: devAccount._id,
        phoneNumberId,
        displayPhoneNumber: displayPhoneNumber || 'Unknown',
        status: 'ACTIVE',
      });
      logger.info(`[DEV-MAPPING] Created development WhatsAppNumber (ID: ${devNumber._id}) for phone_number_id: ${phoneNumberId}`);
    }

    return {
      tenantId: devTenant._id,
      whatsappNumberId: devNumber._id,
      whatsappAccountId: devAccount._id,
    };
  }
}

export const tenantResolverService = new TenantResolverService();
