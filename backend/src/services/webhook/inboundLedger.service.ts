import mongoose, { ClientSession, Types } from 'mongoose';
import { InboundMessageLedger, IInboundMessageLedger } from '../../models/InboundMessageLedger';
import { logger } from '../../utils/logger';

export type InboundLedgerClaimResult =
  | { status: 'CLAIMED'; ledger: IInboundMessageLedger }
  | { status: 'ALREADY_COMPLETED'; ledger: IInboundMessageLedger }
  | { status: 'IN_FLIGHT'; ledger: IInboundMessageLedger };

/**
 * ============================================================================
 * INBOUND MESSAGE IDEMPOTENCY LEDGER SERVICE
 * ============================================================================
 * Coordinates unbounded, durable idempotency and crash recovery for inbound
 * WhatsApp messages:
 *
 * 1. Independent of conversation message volume (no finite 100-item ring buffer).
 * 2. Survives process crashes, restarts, and delayed multi-instance retries.
 * 3. Enforces atomic multi-step state transitions with claim-level fencing.
 * 4. Gracefully adapts between replica set transactions and standalone topologies.
 * ============================================================================
 */
export class InboundLedgerService {
  private static transactionSupportCached: boolean | null = null;
  private static lastConnectedEndpoint: string | null = null;

  /**
   * Deterministically detects whether the connected MongoDB topology supports transactions.
   * Caches result per connected endpoint to avoid probe overhead while adapting across topology shifts.
   */
  public async supportsTransactions(): Promise<boolean> {
    if (mongoose.connection.readyState !== 1) {
      return false;
    }

    const currentEndpoint = `${mongoose.connection.host}:${mongoose.connection.port}/${mongoose.connection.name}`;
    if (
      InboundLedgerService.lastConnectedEndpoint === currentEndpoint &&
      InboundLedgerService.transactionSupportCached !== null
    ) {
      return InboundLedgerService.transactionSupportCached;
    }

    InboundLedgerService.lastConnectedEndpoint = currentEndpoint;

    const topologyType = (mongoose.connection as any)?.client?.topology?.description?.type;
    if (topologyType === 'Single') {
      InboundLedgerService.transactionSupportCached = false;
      return false;
    }

    try {
      const session = await mongoose.connection.startSession();
      try {
        session.startTransaction();
        await mongoose.connection.db?.collection('__tx_probe__').findOne({}, { session });
        await session.abortTransaction();
        InboundLedgerService.transactionSupportCached = true;
      } finally {
        await session.endSession();
      }
    } catch {
      InboundLedgerService.transactionSupportCached = false;
    }

    return InboundLedgerService.transactionSupportCached;
  }

  /**
   * Resets the topology cache (used in test teardown/setup).
   */
  public resetTopologyCache(): void {
    InboundLedgerService.transactionSupportCached = null;
    InboundLedgerService.lastConnectedEndpoint = null;
  }

  /**
   * Atomically acquires or claims an idempotency ledger record for a provider message ID.
   * Enforces lease-expiry and claim fencing so a stale worker cannot overwrite an active claim.
   */
  public async acquireLedgerClaim(
    options: {
      provider: 'WHATSAPP';
      providerMessageId: string;
      claimId: string;
      tenantId?: Types.ObjectId;
      leaseDurationMs?: number;
    },
    session?: ClientSession
  ): Promise<InboundLedgerClaimResult> {
    const { provider, providerMessageId, claimId, tenantId, leaseDurationMs = 30000 } = options;
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

    // Step 1: Ensure ledger record exists
    try {
      await InboundMessageLedger.updateOne(
        { provider, providerMessageId },
        {
          $setOnInsert: {
            provider,
            providerMessageId,
            tenantId,
            status: 'CLAIMED',
            claimId,
            leaseExpiresAt,
            attempts: 0,
            conversationUpdated: false,
            messageCreated: false,
            contactUpdated: false,
            downstreamCompleted: false,
          },
        },
        { upsert: true, ...(session ? { session } : {}) }
      );
    } catch (insertErr: any) {
      if (insertErr.code !== 11000) {
        logger.error(`[InboundLedger] Unexpected error inserting ledger for ${providerMessageId}:`, insertErr);
        throw insertErr;
      }
    }

    // Step 2: Check existing state
    const existing = await InboundMessageLedger.findOne(
      { provider, providerMessageId },
      null,
      session ? { session } : {}
    );
    if (!existing) {
      throw new Error(`[InboundLedger] Failed to resolve ledger record for ${providerMessageId}`);
    }

    if (existing.status === 'COMPLETED') {
      logger.info(`🔁 [InboundLedger] Message ${providerMessageId} is already COMPLETED in ledger.`);
      return { status: 'ALREADY_COMPLETED', ledger: existing };
    }

    // Step 3: Atomically assign claimId and increment attempts.
    // FENCING: Only claims if not completed AND (CLAIMED, FAILED, matching claimId, or lease expired).
    // A stale worker cannot overwrite an active lease held by another worker.
    const claimed = await InboundMessageLedger.findOneAndUpdate(
      {
        provider,
        providerMessageId,
        status: { $ne: 'COMPLETED' },
        $or: [
          { status: 'FAILED' },
          { claimId },
          { leaseExpiresAt: { $lt: now } },
          { leaseExpiresAt: { $exists: false } },
        ],
      },
      {
        $set: {
          status: 'PROCESSING',
          claimId,
          leaseExpiresAt,
          ...(tenantId ? { tenantId } : {}),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) }
    );

    if (claimed) {
      return { status: 'CLAIMED', ledger: claimed };
    }

    // If another worker completed in the gap
    const finalCheck = await InboundMessageLedger.findOne(
      { provider, providerMessageId },
      null,
      session ? { session } : {}
    );
    if (finalCheck?.status === 'COMPLETED') {
      return { status: 'ALREADY_COMPLETED', ledger: finalCheck };
    }

    return { status: 'IN_FLIGHT', ledger: existing };
  }

  /**
   * Retrieves an existing ledger record.
   */
  public async getLedger(
    provider: 'WHATSAPP',
    providerMessageId: string,
    session?: ClientSession
  ): Promise<IInboundMessageLedger | null> {
    return InboundMessageLedger.findOne(
      { provider, providerMessageId },
      null,
      session ? { session } : {}
    );
  }

  /**
   * Atomically records that Contact compliance & profile update was committed.
   */
  public async recordContactUpdated(
    providerMessageId: string,
    claimId: string,
    contactId: Types.ObjectId,
    session?: ClientSession
  ): Promise<boolean> {
    const res = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
      },
      {
        $set: {
          contactUpdated: true,
          contactUpdatedAt: new Date(),
          contactId,
          leaseExpiresAt: new Date(Date.now() + 30000),
        },
      },
      session ? { session } : {}
    );
    return Boolean(res);
  }

  /**
   * Atomically records that Conversation unread count was committed.
   * Guarantees unreadCount increment is strictly recorded once.
   */
  public async recordConversationUpdated(
    providerMessageId: string,
    claimId: string,
    conversationId: Types.ObjectId,
    session?: ClientSession
  ): Promise<boolean> {
    const res = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
      },
      {
        $set: {
          conversationUpdated: true,
          conversationUpdatedAt: new Date(),
          conversationId,
          leaseExpiresAt: new Date(Date.now() + 30000),
        },
      },
      session ? { session } : {}
    );
    return Boolean(res);
  }

  /**
   * Atomically records that Message document was committed.
   */
  public async recordMessageCreated(
    providerMessageId: string,
    claimId: string,
    data: {
      messageDocId: Types.ObjectId;
      conversationId?: Types.ObjectId;
      contactId?: Types.ObjectId;
    },
    session?: ClientSession
  ): Promise<boolean> {
    const res = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
      },
      {
        $set: {
          messageCreated: true,
          messageCreatedAt: new Date(),
          messageDocId: data.messageDocId,
          leaseExpiresAt: new Date(Date.now() + 30000),
          ...(data.conversationId ? { conversationId: data.conversationId } : {}),
          ...(data.contactId ? { contactId: data.contactId } : {}),
        },
      },
      session ? { session } : {}
    );
    return Boolean(res);
  }

  /**
   * Atomically records that downstream effects (assignment engine + SSE emissions) were committed.
   */
  public async recordDownstreamCompleted(
    providerMessageId: string,
    claimId: string,
    session?: ClientSession
  ): Promise<boolean> {
    const res = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
      },
      {
        $set: {
          downstreamCompleted: true,
          downstreamCompletedAt: new Date(),
        },
      },
      session ? { session } : {}
    );
    return Boolean(res);
  }

  /**
   * Atomically marks the entire inbound message lifecycle as COMPLETED.
   */
  public async markCompleted(
    providerMessageId: string,
    claimId: string,
    tenantId?: Types.ObjectId,
    session?: ClientSession
  ): Promise<boolean> {
    const res = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
      },
      {
        $set: {
          status: 'COMPLETED',
          processedAt: new Date(),
          ...(tenantId ? { tenantId } : {}),
        },
      },
      session ? { session } : {}
    );
    return Boolean(res);
  }

  /**
   * Records failure on the ledger.
   */
  public async markFailed(
    providerMessageId: string,
    claimId: string,
    error: string,
    session?: ClientSession
  ): Promise<boolean> {
    const res = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
      },
      {
        $set: {
          status: 'FAILED',
          error,
        },
      },
      session ? { session } : {}
    );
    return Boolean(res);
  }

  /**
   * Extends the lease of an actively processing ledger claim (Heartbeat Renewal).
   */
  public async renewLedgerClaim(
    providerMessageId: string,
    claimId: string,
    extensionMs: number = 30000,
    session?: ClientSession
  ): Promise<boolean> {
    const now = new Date();
    const newExpiresAt = new Date(now.getTime() + extensionMs);
    const updated = await InboundMessageLedger.findOneAndUpdate(
      {
        provider: 'WHATSAPP',
        providerMessageId,
        claimId,
        status: 'PROCESSING',
        leaseExpiresAt: { $gt: now },
      },
      {
        $set: {
          leaseExpiresAt: newExpiresAt,
        },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) }
    );
    return Boolean(updated);
  }
}

export const inboundLedgerService = new InboundLedgerService();
