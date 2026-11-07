import mongoose, { Document, Schema, Types } from 'mongoose';

export type FollowUpPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export type FollowUpStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'SNOOZED';

export type FollowUpType =
  | 'MANUAL_FOLLOWUP'
  | 'CALL'
  | 'WHATSAPP_MESSAGE'
  | 'CAMPAIGN_RESPONSE'
  | 'ORDER_ISSUE';

export interface IFollowUp extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  contactId: Types.ObjectId;
  conversationId: Types.ObjectId;
  campaignId?: Types.ObjectId | null;
  responseId?: Types.ObjectId | null;
  assignedAgentId?: Types.ObjectId | null;
  title: string;
  description?: string;
  dueAt: Date;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  type: FollowUpType;
  snoozedUntil?: Date | null;
  snoozeCount: number;
  completedAt?: Date | null;
  completedBy?: Types.ObjectId | null;
  completionNotes?: string;
  cancelledAt?: Date | null;
  cancelledReason?: string;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const FollowUpSchema = new Schema<IFollowUp>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    contactId: {
      type: Schema.Types.ObjectId,
      ref: 'Contact',
      required: [true, 'contactId is required'],
      index: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'conversationId is required'],
      index: true,
    },
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'Campaign',
      default: null,
      index: true,
    },
    responseId: {
      type: Schema.Types.ObjectId,
      ref: 'Response',
      default: null,
      index: true,
    },
    assignedAgentId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      default: null,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Follow-up title is required'],
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [2000, 'Description cannot exceed 2000 characters'],
    },
    dueAt: {
      type: Date,
      required: [true, 'Due date is required'],
      index: true,
    },
    priority: {
      type: String,
      enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      default: 'MEDIUM',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'SNOOZED'],
      default: 'PENDING',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['MANUAL_FOLLOWUP', 'CALL', 'WHATSAPP_MESSAGE', 'CAMPAIGN_RESPONSE', 'ORDER_ISSUE'],
      default: 'MANUAL_FOLLOWUP',
      required: true,
    },
    snoozedUntil: {
      type: Date,
      default: null,
    },
    snoozeCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    completedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    completionNotes: {
      type: String,
      trim: true,
      maxlength: [1000, 'Completion notes cannot exceed 1000 characters'],
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancelledReason: {
      type: String,
      trim: true,
      maxlength: [500, 'Cancellation reason cannot exceed 500 characters'],
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: undefined,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  }
);

// Performance & Filtering Compound Indexes
FollowUpSchema.index({ tenantId: 1, status: 1, dueAt: 1 });
FollowUpSchema.index({ tenantId: 1, priority: 1, status: 1 });
FollowUpSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
FollowUpSchema.index({ tenantId: 1, assignedAgentId: 1, status: 1 });
FollowUpSchema.index({ tenantId: 1, campaignId: 1 });
FollowUpSchema.index({ tenantId: 1, responseId: 1 });
FollowUpSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  {
    unique: true,
    name: 'tenantId_1_idempotencyKey_1',
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

export class FollowUpIndexMigrationError extends Error {
  public code: string;
  public cause?: any;

  constructor(message: string, code: string, cause?: any) {
    super(message);
    this.name = 'FollowUpIndexMigrationError';
    this.code = code;
    this.cause = cause;
  }
}

export function matchesExactFollowUpIndexKey(
  actualKey: Record<string, any> | undefined,
  expectedKey: Record<string, number>
): boolean {
  if (!actualKey || typeof actualKey !== 'object') return false;
  const actualEntries = Object.entries(actualKey);
  const expectedEntries = Object.entries(expectedKey);

  if (actualEntries.length !== expectedEntries.length) return false;

  for (let i = 0; i < expectedEntries.length; i++) {
    const [expectedField, expectedDir] = expectedEntries[i];
    const [actualField, actualDir] = actualEntries[i];
    if (actualField !== expectedField || actualDir !== expectedDir) {
      return false;
    }
  }
  return true;
}

export function isLegacyFollowUpIdempotencyIndex(idx: any): boolean {
  if (!matchesExactFollowUpIndexKey(idx?.key, { tenantId: 1, idempotencyKey: 1 })) {
    return false;
  }
  if (idx?.unique !== true) return false;
  if (idx?.sparse === true) return true;
  const pFilter = idx?.partialFilterExpression;
  if (!pFilter || typeof pFilter !== 'object') return true;
  if (pFilter?.idempotencyKey?.$type !== 'string') return true;
  return false;
}

export function isValidFollowUpIdempotencyIndex(idx: any): boolean {
  if (!matchesExactFollowUpIndexKey(idx?.key, { tenantId: 1, idempotencyKey: 1 })) {
    return false;
  }
  if (idx?.unique !== true) return false;
  if (idx?.sparse === true) return false;
  const pFilter = idx?.partialFilterExpression;
  if (!pFilter || typeof pFilter !== 'object') return false;
  return pFilter?.idempotencyKey?.$type === 'string';
}

export interface DuplicateFollowUpConflict {
  tenantId: string;
  idempotencyKey: string;
  count: number;
  followUpIds: string[];
}

export async function checkFollowUpIndexConflicts(
  connection?: mongoose.Connection
): Promise<DuplicateFollowUpConflict[]> {
  const conn = connection || mongoose.connection;
  const collection = conn.collection('followups');

  try {
    const duplicates = await collection
      .aggregate([
        { $match: { idempotencyKey: { $type: 'string' } } },
        {
          $group: {
            _id: { tenantId: '$tenantId', idempotencyKey: '$idempotencyKey' },
            count: { $sum: 1 },
            ids: { $push: '$_id' },
          },
        },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();

    return duplicates.map((dup) => ({
      tenantId: dup._id.tenantId ? String(dup._id.tenantId) : 'UNKNOWN_OR_MISSING',
      idempotencyKey: dup._id.idempotencyKey ? String(dup._id.idempotencyKey) : 'UNKNOWN_OR_MISSING',
      count: dup.count,
      followUpIds: (dup.ids || []).map((id: any) => String(id)),
    }));
  } catch (err: any) {
    if (err.code === 26 || err.codeName === 'NamespaceNotFound' || err.message?.includes('ns not found')) {
      return [];
    }
    throw new FollowUpIndexMigrationError(
      `Failed to check follow-up index conflicts: ${err.message}`,
      'CONFLICT_CHECK_FAILED',
      err
    );
  }
}

export async function auditFollowUpIndexes(connection?: mongoose.Connection) {
  const conn = connection || mongoose.connection;
  const collection = conn.collection('followups');
  let indexes: any[] = [];
  try {
    indexes = await collection.indexes();
  } catch (err: any) {
    if (err.code === 26 || err.codeName === 'NamespaceNotFound' || err.message?.includes('ns not found')) {
      return {
        indexes: [],
        legacyIndexes: [],
        hasValidIndex: false,
        requiresMigration: false,
      };
    }
    throw err;
  }

  const legacyIndexes = indexes.filter(isLegacyFollowUpIdempotencyIndex);
  const hasValidIndex = indexes.some(isValidFollowUpIdempotencyIndex);

  return {
    indexes,
    legacyIndexes,
    hasValidIndex,
    requiresMigration: legacyIndexes.length > 0 || !hasValidIndex,
  };
}

export async function applyFollowUpIndexMigration(connection?: mongoose.Connection) {
  const conn = connection || mongoose.connection;
  const collection = conn.collection('followups');

  // 1. Conflict check (fail-closed, zero document loss)
  const conflicts = await checkFollowUpIndexConflicts(conn);
  if (conflicts.length > 0) {
    throw new FollowUpIndexMigrationError(
      `Cannot apply index migration: duplicate non-null idempotencyKey values detected on ${conflicts.length} group(s).`,
      'DUPLICATE_CONFLICTS_EXIST',
      conflicts
    );
  }

  // 2. Audit existing indexes
  let indexes: any[] = [];
  try {
    indexes = await collection.indexes();
  } catch (err: any) {
    if (err.code === 26 || err.codeName === 'NamespaceNotFound') {
      await conn.createCollection('followups');
      indexes = await collection.indexes();
    } else {
      throw err;
    }
  }

  // 3. Drop legacy index(es)
  for (const idx of indexes) {
    if (isLegacyFollowUpIdempotencyIndex(idx)) {
      await collection.dropIndex(idx.name);
    }
  }

  // 4. Ensure valid partial unique index is created
  const postDropIndexes = await collection.indexes();
  const alreadyValid = postDropIndexes.some(isValidFollowUpIdempotencyIndex);
  if (!alreadyValid) {
    await collection.createIndex(
      { tenantId: 1, idempotencyKey: 1 },
      {
        unique: true,
        name: 'tenantId_1_idempotencyKey_1',
        partialFilterExpression: { idempotencyKey: { $type: 'string' } },
      }
    );
  }

  // 5. Final validation
  const finalIndexes = await collection.indexes();
  const validExists = finalIndexes.some(isValidFollowUpIdempotencyIndex);
  const legacyRemaining = finalIndexes.filter(isLegacyFollowUpIdempotencyIndex);

  if (!validExists || legacyRemaining.length > 0) {
    throw new FollowUpIndexMigrationError(
      'FollowUp index migration finished in an invalid state.',
      'MIGRATION_VALIDATION_FAILED',
      { finalIndexes }
    );
  }

  return { success: true, indexes: finalIndexes };
}

export async function validateFollowUpIndexes(connection?: mongoose.Connection) {
  const audit = await auditFollowUpIndexes(connection);
  if (audit.legacyIndexes.length > 0) {
    throw new FollowUpIndexMigrationError(
      'Legacy sparse index detected on followups collection. Run migration to replace it with partial unique index.',
      'MIGRATION_REQUIRED',
      audit
    );
  }
  if (!audit.hasValidIndex && audit.indexes.length > 1) {
    throw new FollowUpIndexMigrationError(
      'Missing required partial unique index tenantId_1_idempotencyKey_1 on followups collection.',
      'INDEX_MISSING',
      audit
    );
  }
  return audit;
}

export const FollowUp =
  mongoose.models.FollowUp || mongoose.model<IFollowUp>('FollowUp', FollowUpSchema);

export default FollowUp;
