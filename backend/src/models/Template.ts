import mongoose, { Document, Schema, Types } from 'mongoose';
import { logger } from '../utils/logger';

export type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';

export type TemplateStatus =
  | 'DRAFT'
  | 'LOCAL_VALIDATION_PASSED'
  | 'SUBMISSION_PENDING'
  | 'SUBMISSION_FAILED'
  | 'SUBMITTED'
  | 'SUBMITTED_TO_META'
  | 'IN_REVIEW'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'ARCHIVED'
  | 'DELETED';

export type TemplateComponentType = 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS' | 'CAROUSEL' | 'LIMITED_TIME_OFFER';

export interface ITemplateButton {
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'OTP' | 'COPY_CODE' | string;
  text: string;
  url?: string;
  phone_number?: string;
  phoneNumber?: string;
  example?: unknown;
  otp_type?: string;
}

export interface ITemplateCardComponent {
  type: 'HEADER' | 'BODY' | 'BUTTONS';
  format?: string;
  text?: string;
  buttons?: ITemplateButton[];
  example?: unknown;
}

export interface ITemplateCard {
  components: ITemplateCardComponent[];
}

export interface ITemplateComponent {
  type: TemplateComponentType;
  format?: string;
  text?: string;
  buttons?: ITemplateButton[];
  cards?: ITemplateCard[];
  limited_time_offer?: {
    text?: string;
    has_expiration?: boolean;
    expiration_time_ms?: number;
  };
  example?: unknown;
}

export interface ITemplateDefaults {
  variables?: Record<string, string>;
  headerMedia?: {
    type: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'TEXT' | 'LOCATION';
    mediaAssetId?: Types.ObjectId | string;
    url?: string;
    originalFilename?: string;
    detectedMimeType?: string;
    sizeBytes?: number;
  };
  carouselCards?: Array<{
    cardIndex: number;
    headerMedia?: {
      type: 'IMAGE' | 'VIDEO';
      mediaAssetId?: Types.ObjectId | string;
      url?: string;
      originalFilename?: string;
      detectedMimeType?: string;
      sizeBytes?: number;
    };
    variables?: Record<string, string>;
    buttons?: Array<{
      type: string;
      text: string;
      url?: string;
      urlVariable?: string;
    }>;
  }>;
  buttonVariables?: Record<string, string>;
  updatedAt?: Date;
}

export interface ITemplate extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  language: string;
  category: TemplateCategory;
  requestedCategory?: TemplateCategory;
  providerCategory?: string;
  status: TemplateStatus;
  providerTemplateId?: string;
  wabaId?: string;
  mediaAssetId?: Types.ObjectId;
  mediaAsset?: {
    mediaAssetId: Types.ObjectId;
    gridFsFileId: Types.ObjectId;
    originalFilename: string;
    detectedMimeType: string;
    headerFormat: string;
    sizeBytes: number;
    sha256?: string;
  };
  components: ITemplateComponent[];
  variableCount: number;
  defaults?: ITemplateDefaults;
  rejectionReason?: string;
  submissionError?: string;
  providerResponse?: Record<string, unknown>;
  submittedAt?: Date;
  approvedAt?: Date;
  rejectedAt?: Date;
  pausedAt?: Date;
  lastSyncedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Computes the total required variable count from template component texts (e.g. {{1}}, {{2}} in BODY).
 */
export function computeTemplateVariableCount(components?: Array<{ text?: string }> | ITemplateComponent[]): number {
  if (!Array.isArray(components) || components.length === 0) return 0;
  let maxVar = 0;
  for (const comp of components) {
    if (comp.text && typeof comp.text === 'string') {
      const matches = comp.text.match(/\{\{(\d+)\}\}/g);
      if (matches) {
        for (const m of matches) {
          const num = parseInt(m.replace(/\D/g, ''), 10);
          if (num > maxVar) maxVar = num;
        }
      }
    }
  }
  return maxVar;
}

/**
 * Renders template component text by substituting {{1}}, {{2}}, etc. with corresponding parameter values.
 */
export function renderTemplateText(
  components?: Array<{ type: string; text?: string; format?: string }>,
  parameters: string[] = []
): string {
  if (!Array.isArray(components) || components.length === 0) {
    return '';
  }

  const parts: string[] = [];

  for (const comp of components) {
    if (
      (comp.type === 'HEADER' && comp.format !== 'IMAGE' && comp.format !== 'VIDEO' && comp.format !== 'DOCUMENT') ||
      comp.type === 'BODY' ||
      comp.type === 'FOOTER'
    ) {
      if (comp.text && typeof comp.text === 'string') {
        let text = comp.text;
        text = text.replace(/\{\{(\d+)\}\}/g, (_match, digits) => {
          const varNum = parseInt(digits, 10);
          const val = parameters[varNum - 1];
          return val !== undefined && val !== null ? String(val) : _match;
        });
        if (text.trim()) {
          parts.push(text.trim());
        }
      }
    }
  }

  return parts.join('\n\n');
}

/**
 * Derives and enriches persistent template defaults from template metadata,
 * components, and media assets if explicit defaults are missing or incomplete.
 */
export function deriveTemplateDefaults(template: Partial<ITemplate>): ITemplateDefaults {
  const defaults: ITemplateDefaults = template.defaults ? { ...template.defaults } : {};
  if (!defaults.variables) {
    defaults.variables = {};
  }

  // Extract body variables from components if not present in defaults.variables
  const bodyComp = (template.components || []).find((c: any) => c.type === 'BODY');
  if (bodyComp && bodyComp.example && typeof bodyComp.example === 'object') {
    const exBody = (bodyComp.example as any).body_text;
    if (Array.isArray(exBody) && Array.isArray(exBody[0])) {
      exBody[0].forEach((val: any, idx: number) => {
        const key = String(idx + 1);
        if (!defaults.variables![key] && typeof val === 'string' && val.trim()) {
          defaults.variables![key] = val.trim();
        }
      });
    }
  }

  // Extract header media default if not present
  const headerComp = (template.components || []).find((c: any) => c.type === 'HEADER');
  if (headerComp && !defaults.headerMedia) {
    const fmt = String(headerComp.format || '').toUpperCase();
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(fmt)) {
      const assetId = template.mediaAssetId || (headerComp as any).mediaAssetId;
      const mediaAsset = (template as any).mediaAsset;
      if (assetId) {
        defaults.headerMedia = {
          type: fmt as any,
          mediaAssetId: assetId,
          url: `/api/templates/media/${assetId}`,
          originalFilename: mediaAsset?.originalFilename,
          detectedMimeType: mediaAsset?.detectedMimeType,
          sizeBytes: mediaAsset?.sizeBytes,
        };
      }
    }
  }

  // Extract carousel card defaults if not present
  const carouselComp = (template.components || []).find((c: any) => c.type === 'CAROUSEL');
  if (
    carouselComp &&
    Array.isArray((carouselComp as any).cards) &&
    (!defaults.carouselCards || defaults.carouselCards.length === 0)
  ) {
    defaults.carouselCards = (carouselComp as any).cards.map((card: any, idx: number) => {
      const cardHeader = (card.components || []).find((c: any) => c.type === 'HEADER');
      const cardAssetId = card.mediaAssetId || cardHeader?.mediaAssetId;
      const cardFormat = String(cardHeader?.format || 'IMAGE').toUpperCase();
      return {
        cardIndex: idx,
        headerMedia: cardAssetId
          ? {
              type: cardFormat as any,
              mediaAssetId: cardAssetId,
              url: `/api/templates/media/${cardAssetId}`,
            }
          : undefined,
      };
    });
  }

  return defaults;
}

/**
 * Canonicalizes template components and buttons:
 * - For PHONE_NUMBER buttons: converts `phoneNumber` or `phone_number` to normalized `phone_number`
 *   (stripping safe separators: whitespace, hyphens, parentheses, dots when unambiguous) and removes `phoneNumber`.
 * - Preserves URL, QUICK_REPLY, and other buttons as well as CAROUSEL card buttons without loss.
 */
export function canonicalizeTemplateComponents<T extends ITemplateComponent = ITemplateComponent>(
  components?: T[]
): T[] {
  if (!Array.isArray(components)) return [];

  const canonicalizeButtonList = (buttons: any[]) => {
    if (!Array.isArray(buttons)) return buttons;
    return buttons.map((btn) => {
      if (!btn || typeof btn !== 'object') return btn;
      const b = { ...btn };
      const btnType = (b.type || '').toUpperCase();
      if (btnType === 'PHONE_NUMBER') {
        const rawPhone = (b.phone_number !== undefined && b.phone_number !== null
          ? b.phone_number
          : b.phoneNumber !== undefined && b.phoneNumber !== null
          ? b.phoneNumber
          : '').toString().trim();

        if (rawPhone) {
          if (rawPhone.startsWith('+')) {
            b.phone_number = '+' + rawPhone.slice(1).replace(/[\s\-\(\)\.]/g, '');
          } else {
            b.phone_number = rawPhone;
          }
        }
        delete b.phoneNumber;
      }
      return b;
    });
  };

  return components.map((comp) => {
    if (!comp || typeof comp !== 'object') return comp;
    const c: any = { ...comp };
    if (c.type === 'BUTTONS' && Array.isArray(c.buttons)) {
      c.buttons = canonicalizeButtonList(c.buttons);
    }
    if (c.type === 'CAROUSEL' && Array.isArray(c.cards)) {
      c.cards = c.cards.map((card: any) => {
        if (!card || !Array.isArray(card.components)) return card;
        return {
          ...card,
          components: card.components.map((cardComp: any) => {
            if (cardComp?.type === 'BUTTONS' && Array.isArray(cardComp.buttons)) {
              return {
                ...cardComp,
                buttons: canonicalizeButtonList(cardComp.buttons),
              };
            }
            return cardComp;
          }),
        };
      });
    }
    return c;
  });
}


const TemplateComponentSchema = new Schema<ITemplateComponent>(
  {
    type: {
      type: String,
      enum: ['HEADER', 'BODY', 'FOOTER', 'BUTTONS', 'CAROUSEL', 'LIMITED_TIME_OFFER'],
      required: true,
    },
    format: { type: String, trim: true },
    text: { type: String },
    buttons: { type: [Schema.Types.Mixed], default: undefined },
    cards: { type: [Schema.Types.Mixed], default: undefined },
    limited_time_offer: { type: Schema.Types.Mixed, default: undefined },
    example: { type: Schema.Types.Mixed },
  },
  { _id: false }
);

const TemplateSchema = new Schema<ITemplate>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Template name is required'],
      trim: true,
    },
    language: {
      type: String,
      required: [true, 'Template language is required'],
      default: 'en_US',
      trim: true,
    },
    category: {
      type: String,
      enum: ['MARKETING', 'UTILITY', 'AUTHENTICATION'],
      required: [true, 'Template category is required'],
    },
    requestedCategory: {
      type: String,
      enum: ['MARKETING', 'UTILITY', 'AUTHENTICATION'],
    },
    providerCategory: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: [
        'DRAFT',
        'LOCAL_VALIDATION_PASSED',
        'SUBMISSION_PENDING',
        'SUBMISSION_FAILED',
        'SUBMITTED',
        'SUBMITTED_TO_META',
        'IN_REVIEW',
        'PENDING',
        'APPROVED',
        'REJECTED',
        'PAUSED',
        'DISABLED',
        'ARCHIVED',
        'DELETED',
      ],
      default: 'DRAFT',
      required: true,
      index: true,
    },
    submissionError: {
      type: String,
      trim: true,
    },
    providerTemplateId: {
      type: String,
      trim: true,
    },
    wabaId: {
      type: String,
      trim: true,
    },
    mediaAssetId: {
      type: Schema.Types.ObjectId,
      ref: 'TemplateMediaAsset',
    },
    mediaAsset: {
      type: Schema.Types.Mixed,
    },
    defaults: {
      type: Schema.Types.Mixed,
      default: undefined,
    },
    components: {
      type: [TemplateComponentSchema],
      default: () => [],
    },
    variableCount: {
      type: Number,
      default: 0,
    },
    rejectionReason: {
      type: String,
      trim: true,
    },
    providerResponse: {
      type: Schema.Types.Mixed,
    },
    submittedAt: {
      type: Date,
    },
    approvedAt: {
      type: Date,
    },
    rejectedAt: {
      type: Date,
    },
    pausedAt: {
      type: Date,
    },
    lastSyncedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    autoIndex: false,
    autoCreate: false,
  }
);

// Compound unique index for template identity per tenant and WABA (enforced when wabaId is present)
TemplateSchema.index(
  { tenantId: 1, wabaId: 1, name: 1, language: 1 },
  {
    unique: true,
    partialFilterExpression: {
      wabaId: { $type: 'string' },
    },
  }
);

// Unique index for querying by provider ID per tenant (enforced when providerTemplateId is present)
TemplateSchema.index(
  { tenantId: 1, providerTemplateId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      providerTemplateId: { $type: 'string' },
    },
  }
);

// Secondary non-unique index for fast lookup by tenant and name (supports multi-WABA tenants)
TemplateSchema.index({ tenantId: 1, name: 1, language: 1 });

// Index for querying templates by tenant and WABA
TemplateSchema.index({ tenantId: 1, wabaId: 1 });

// Pre-save hook to ensure variableCount is accurately calculated
TemplateSchema.pre('save', function () {
  if (this.components && Array.isArray(this.components)) {
    this.variableCount = computeTemplateVariableCount(this.components);
  }
});

export const Template =
  mongoose.models.Template || mongoose.model<ITemplate>('Template', TemplateSchema);

export class TemplateIndexMigrationError extends Error {
  public readonly code: string;
  public readonly originalError?: unknown;

  constructor(message: string, code: string = 'INDEX_MIGRATION_ERROR', originalError?: unknown) {
    super(message);
    this.name = 'TemplateIndexMigrationError';
    this.code = code;
    this.originalError = originalError;
    Object.setPrototypeOf(this, TemplateIndexMigrationError.prototype);
  }
}

export interface DuplicateTemplateConflict {
  type: 'WABA_NAME_LANGUAGE' | 'PROVIDER_TEMPLATE_ID';
  tenantId: string;
  wabaId?: string;
  name?: string;
  language?: string;
  providerTemplateId?: string;
  count: number;
  templateIds: string[];
}

/**
 * Scans the templates collection for records that violate the new unique index constraints:
 * 1. Duplicates on { tenantId, wabaId, name, language } where wabaId is a string
 * 2. Duplicates on { tenantId, providerTemplateId } where providerTemplateId is a string
 *
 * Returns an array of detected conflict objects without mutating or deleting any records.
 */
export async function checkTemplateIndexConflicts(): Promise<DuplicateTemplateConflict[]> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new TemplateIndexMigrationError(
      'MongoDB connection is not active (readyState !== 1). Cannot check template index conflicts.',
      'DB_NOT_CONNECTED'
    );
  }

  const conflicts: DuplicateTemplateConflict[] = [];

  try {
    const collections = await mongoose.connection.db.listCollections({ name: 'templates' }).toArray();
    if (!collections || collections.length === 0) {
      // Collection genuinely does not exist yet in MongoDB. Zero documents, zero conflicts.
      return [];
    }

    const collection = mongoose.connection.collection('templates');

    // 1. Check for duplicates on { tenantId, wabaId, name, language } where wabaId is a string
    const wabaDuplicates = await collection
      .aggregate([
        { $match: { wabaId: { $type: 'string' } } },
        {
          $group: {
            _id: { tenantId: '$tenantId', wabaId: '$wabaId', name: '$name', language: '$language' },
            count: { $sum: 1 },
            ids: { $push: '$_id' },
          },
        },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();

    for (const dup of wabaDuplicates) {
      conflicts.push({
        type: 'WABA_NAME_LANGUAGE',
        tenantId: dup._id.tenantId ? String(dup._id.tenantId) : 'UNKNOWN_OR_MISSING',
        wabaId: dup._id.wabaId ? String(dup._id.wabaId) : undefined,
        name: dup._id.name ? String(dup._id.name) : 'UNKNOWN_OR_MISSING',
        language: dup._id.language ? String(dup._id.language) : 'UNKNOWN_OR_MISSING',
        count: dup.count,
        templateIds: (dup.ids || []).map((id: any) => String(id)),
      });
    }

    // 2. Check for duplicates on { tenantId, providerTemplateId } where providerTemplateId is a string
    const providerDuplicates = await collection
      .aggregate([
        { $match: { providerTemplateId: { $type: 'string' } } },
        {
          $group: {
            _id: { tenantId: '$tenantId', providerTemplateId: '$providerTemplateId' },
            count: { $sum: 1 },
            ids: { $push: '$_id' },
          },
        },
        { $match: { count: { $gt: 1 } } },
      ])
      .toArray();

    for (const dup of providerDuplicates) {
      conflicts.push({
        type: 'PROVIDER_TEMPLATE_ID',
        tenantId: dup._id.tenantId ? String(dup._id.tenantId) : 'UNKNOWN_OR_MISSING',
        providerTemplateId: dup._id.providerTemplateId ? String(dup._id.providerTemplateId) : undefined,
        count: dup.count,
        templateIds: (dup.ids || []).map((id: any) => String(id)),
      });
    }
  } catch (err: any) {
    if (err instanceof TemplateIndexMigrationError) {
      throw err;
    }
    // Genuinely missing collection error (code 26: NamespaceNotFound)
    if (err.code === 26 || err.codeName === 'NamespaceNotFound' || err.message?.includes('ns not found')) {
      return [];
    }

    logger.error('[TemplateIndexMigration] Database error during conflict check (fail-closed):', err);
    throw new TemplateIndexMigrationError(
      `Failed to check template index conflicts: ${err.message}`,
      'CONFLICT_CHECK_FAILED',
      err
    );
  }

  return conflicts;
}

/**
 * Checks whether an index key specification exactly matches the expected ordered keys and directions.
 * Rejects any index that has extra, missing, or differently ordered fields.
 */
export function matchesExactIndexKey(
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

/**
 * Verifies that the partial filter expression exactly matches:
 * { providerTemplateId: { $type: "string" } }
 * Rejects literal string equality (e.g. { providerTemplateId: "string" }),
 * wrong types (e.g. $type: "int"), extra operators, or unexpected keys.
 */
export function isExactProviderPartialFilter(pFilter: any): boolean {
  if (!pFilter || typeof pFilter !== 'object') return false;
  const keys = Object.keys(pFilter);
  if (keys.length !== 1 || keys[0] !== 'providerTemplateId') return false;
  const val = pFilter.providerTemplateId;
  if (!val || typeof val !== 'object') return false;
  const valKeys = Object.keys(val);
  return valKeys.length === 1 && valKeys[0] === '$type' && val.$type === 'string';
}

/**
 * Verifies that the partial filter expression exactly matches:
 * { wabaId: { $type: "string" } }
 * Rejects literal string equality (e.g. { wabaId: "string" }),
 * wrong types (e.g. $type: "int"), extra operators, or unexpected keys.
 */
export function isExactWabaPartialFilter(pFilter: any): boolean {
  if (!pFilter || typeof pFilter !== 'object') return false;
  const keys = Object.keys(pFilter);
  if (keys.length !== 1 || keys[0] !== 'wabaId') return false;
  const val = pFilter.wabaId;
  if (!val || typeof val !== 'object') return false;
  const valKeys = Object.keys(val);
  return valKeys.length === 1 && valKeys[0] === '$type' && val.$type === 'string';
}

/**
 * Identifies the obsolete legacy unique index on { tenantId, name, language } (without wabaId).
 * Must match exact keys, unique: true, and have no partialFilterExpression.
 */
export function isLegacyUniqueIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, name: 1, language: 1 })) {
    return false;
  }
  if (idx?.unique !== true) return false;
  const pFilter = idx?.partialFilterExpression;
  if (pFilter && typeof pFilter === 'object' && Object.keys(pFilter).length > 0) return false;
  if (idx?.sparse || idx?.collation || idx?.expireAfterSeconds) return false;
  return true;
}

/**
 * Checks whether an index matches the valid schema-defined provider index:
 * - Exact key { tenantId: 1, providerTemplateId: 1 }
 * - unique: true
 * - partialFilterExpression: exact { providerTemplateId: { $type: 'string' } }
 */
export function isValidProviderIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, providerTemplateId: 1 })) {
    return false;
  }
  if (idx?.unique !== true) return false;
  if (idx?.sparse) return false;
  return isExactProviderPartialFilter(idx?.partialFilterExpression);
}

/**
 * Identifies explicitly recognized legacy providerTemplateId index definitions:
 * Must match exact keys { tenantId: 1, providerTemplateId: 1 } and have no partialFilterExpression.
 *
 * NOTE: Indexes with unexpected custom partialFilterExpression values are NOT dropped;
 * they are preserved and reported for manual review.
 */
export function isLegacyProviderIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, providerTemplateId: 1 })) {
    return false;
  }
  const pFilter = idx?.partialFilterExpression;
  if (pFilter && typeof pFilter === 'object' && Object.keys(pFilter).length > 0) return false;
  if (idx?.collation || idx?.expireAfterSeconds) return false;
  return true;
}

/**
 * Checks whether an index matches the valid schema-defined compound WABA index:
 * - Exact key { tenantId: 1, wabaId: 1, name: 1, language: 1 }
 * - unique: true
 * - partialFilterExpression: exact { wabaId: { $type: 'string' } }
 */
export function isValidWabaIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, wabaId: 1, name: 1, language: 1 })) {
    return false;
  }
  if (idx?.unique !== true) return false;
  if (idx?.sparse) return false;
  return isExactWabaPartialFilter(idx?.partialFilterExpression);
}

/**
 * Identifies explicitly recognized legacy compound WABA index definitions:
 * Must match exact keys { tenantId: 1, wabaId: 1, name: 1, language: 1 } and have no partialFilterExpression.
 *
 * NOTE: Indexes with unexpected custom partialFilterExpression values are NOT dropped;
 * they are preserved and reported for manual review.
 */
export function isLegacyWabaIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, wabaId: 1, name: 1, language: 1 })) {
    return false;
  }
  const pFilter = idx?.partialFilterExpression;
  if (pFilter && typeof pFilter === 'object' && Object.keys(pFilter).length > 0) return false;
  if (idx?.sparse || idx?.collation || idx?.expireAfterSeconds) return false;
  return true;
}

/**
 * Checks whether an index matches the valid schema-defined name lookup index:
 * - Exact key { tenantId: 1, name: 1, language: 1 }
 * - unique: false (or undefined)
 * - no partialFilterExpression
 */
export function isValidNameLookupIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, name: 1, language: 1 })) {
    return false;
  }
  if (idx?.unique === true) return false;
  const pFilter = idx?.partialFilterExpression;
  if (pFilter && typeof pFilter === 'object' && Object.keys(pFilter).length > 0) return false;
  if (idx?.sparse || idx?.collation || idx?.expireAfterSeconds) return false;
  return true;
}

/**
 * Checks whether an index matches the valid schema-defined WABA lookup index:
 * - Exact key { tenantId: 1, wabaId: 1 }
 * - unique: false (or undefined)
 * - no partialFilterExpression
 */
export function isValidWabaLookupIndex(idx: any): boolean {
  if (!matchesExactIndexKey(idx?.key, { tenantId: 1, wabaId: 1 })) {
    return false;
  }
  if (idx?.unique === true) return false;
  const pFilter = idx?.partialFilterExpression;
  if (pFilter && typeof pFilter === 'object' && Object.keys(pFilter).length > 0) return false;
  if (idx?.sparse || idx?.collation || idx?.expireAfterSeconds) return false;
  return true;
}

export interface SchemaRequiredIndexSpec {
  id: 'waba_unique' | 'provider_unique' | 'name_lookup' | 'waba_lookup';
  expectedName: string;
  expectedKey: Record<string, 1 | -1>;
  unique: boolean;
  partialFilterExpression?: Record<string, any>;
  description: string;
  isValid: (idx: any) => boolean;
}

export const SCHEMA_REQUIRED_INDEXES: SchemaRequiredIndexSpec[] = [
  {
    id: 'waba_unique',
    expectedName: 'tenantId_1_wabaId_1_name_1_language_1',
    expectedKey: { tenantId: 1, wabaId: 1, name: 1, language: 1 },
    unique: true,
    partialFilterExpression: { wabaId: { $type: 'string' } },
    description: 'compound unique index { tenantId: 1, wabaId: 1, name: 1, language: 1 } (partial filter: wabaId is string)',
    isValid: isValidWabaIndex,
  },
  {
    id: 'provider_unique',
    expectedName: 'tenantId_1_providerTemplateId_1',
    expectedKey: { tenantId: 1, providerTemplateId: 1 },
    unique: true,
    partialFilterExpression: { providerTemplateId: { $type: 'string' } },
    description: 'unique index { tenantId: 1, providerTemplateId: 1 } (partial filter: providerTemplateId is string)',
    isValid: isValidProviderIndex,
  },
  {
    id: 'name_lookup',
    expectedName: 'tenantId_1_name_1_language_1',
    expectedKey: { tenantId: 1, name: 1, language: 1 },
    unique: false,
    description: 'non-unique lookup index { tenantId: 1, name: 1, language: 1 }',
    isValid: isValidNameLookupIndex,
  },
  {
    id: 'waba_lookup',
    expectedName: 'tenantId_1_wabaId_1',
    expectedKey: { tenantId: 1, wabaId: 1 },
    unique: false,
    description: 'lookup index { tenantId: 1, wabaId: 1 }',
    isValid: isValidWabaLookupIndex,
  },
];

export type TemplateIndexAuditStatus =
  | 'ALREADY PRESENT AND VALID'
  | 'MISSING'
  | 'MISMATCHED'
  | 'LEGACY';

export interface RequiredIndexAuditResult {
  spec: SchemaRequiredIndexSpec;
  status: 'ALREADY PRESENT AND VALID' | 'MISSING' | 'MISMATCHED';
  matchedIndex?: any;
  mismatchedIndexes: any[];
  reasons: string[];
}

export interface ExistingIndexClassification {
  index: any;
  status: 'ALREADY PRESENT AND VALID' | 'LEGACY' | 'MISMATCHED' | 'STANDARD_ID' | 'CUSTOM_OR_UNRELATED';
  matchedSchemaId?: string;
  notes?: string;
}

export interface PlannedDropEntry {
  name: string;
  reason: string;
  action: 'DROP' | 'DROP_AND_RECONCILE';
}

export interface TemplateIndexAuditSummary {
  requiredComparisons: RequiredIndexAuditResult[];
  existingClassifications: ExistingIndexClassification[];
  legacyIndexes: any[];
  plannedDrops: PlannedDropEntry[];
  plannedCreations: SchemaRequiredIndexSpec[];
  allRequiredValid: boolean;
  conflictingIndexes: any[];
  conflictReasons: string[];
}

export interface ConflictingIndexReport {
  hasConflicts: boolean;
  conflictingIndexes: any[];
  reasons: string[];
}

/**
 * Pre-flight audit helper that detects unexpected index definitions that could conflict with migration.
 * Detects:
 * 1. Target index name collisions with incompatible definitions.
 * 2. Incompatible partial filters targeting providerTemplateId or wabaId.
 * 3. Conflicting unique constraints on non-partial target index keys { tenantId, name, language }.
 */
export function detectConflictingTemplateIndexes(
  existingIndexes: any[] = []
): ConflictingIndexReport {
  const conflictingIndexes: any[] = [];
  const reasons: string[] = [];

  for (const idx of existingIndexes) {
    if (!idx || !idx.name || idx.name === '_id_') continue;

    // Check 1: Target Index Name Collisions with invalid definitions
    if (idx.name === 'tenantId_1_providerTemplateId_1') {
      if (!isValidProviderIndex(idx) && !isLegacyProviderIndex(idx)) {
        conflictingIndexes.push(idx);
        reasons.push(
          `Index "${idx.name}" uses the schema provider index name but has conflicting options/filter: ` +
            JSON.stringify(idx.partialFilterExpression || {}) +
            '. Attempting to create schema index will cause Error 85 (IndexOptionsConflict).'
        );
        continue;
      }
    }

    if (idx.name === 'tenantId_1_wabaId_1_name_1_language_1') {
      if (!isValidWabaIndex(idx) && !isLegacyWabaIndex(idx)) {
        conflictingIndexes.push(idx);
        reasons.push(
          `Index "${idx.name}" uses the schema compound WABA index name but has conflicting options/filter: ` +
            JSON.stringify(idx.partialFilterExpression || {}) +
            '. Attempting to create schema index will cause Error 85 (IndexOptionsConflict).'
        );
        continue;
      }
    }

    if (idx.name === 'tenantId_1_name_1_language_1') {
      const isExpectedLookup =
        matchesExactIndexKey(idx.key, { tenantId: 1, name: 1, language: 1 }) &&
        idx.unique !== true &&
        (!idx.partialFilterExpression || Object.keys(idx.partialFilterExpression).length === 0);
      if (!isExpectedLookup && !isLegacyUniqueIndex(idx)) {
        conflictingIndexes.push(idx);
        reasons.push(
          `Index "${idx.name}" uses the schema lookup index name but has conflicting options: ` +
            `unique=${idx.unique}. Must be resolved before migration.`
        );
        continue;
      }
    }

    // Check 2: Conflicting partial filters targeting the same fields
    if (matchesExactIndexKey(idx.key, { tenantId: 1, providerTemplateId: 1 })) {
      if (!isValidProviderIndex(idx) && !isLegacyProviderIndex(idx)) {
        const pFilter = idx.partialFilterExpression;
        if (pFilter && typeof pFilter === 'object' && pFilter.providerTemplateId !== undefined) {
          conflictingIndexes.push(idx);
          reasons.push(
            `Index "${idx.name}" on { tenantId: 1, providerTemplateId: 1 } has an incompatible partialFilterExpression ` +
              `targeting providerTemplateId: ${JSON.stringify(pFilter)}. Expected { providerTemplateId: { $type: "string" } }.`
          );
          continue;
        }
      }
    }

    if (matchesExactIndexKey(idx.key, { tenantId: 1, wabaId: 1, name: 1, language: 1 })) {
      if (!isValidWabaIndex(idx) && !isLegacyWabaIndex(idx)) {
        const pFilter = idx.partialFilterExpression;
        if (pFilter && typeof pFilter === 'object' && pFilter.wabaId !== undefined) {
          conflictingIndexes.push(idx);
          reasons.push(
            `Index "${idx.name}" on { tenantId: 1, wabaId: 1, name: 1, language: 1 } has an incompatible partialFilterExpression ` +
              `targeting wabaId: ${JSON.stringify(pFilter)}. Expected { wabaId: { $type: "string" } }.`
          );
          continue;
        }
      }
    }

    // Check 3: Conflicting unique index on non-partial target key { tenantId, name, language }
    if (matchesExactIndexKey(idx.key, { tenantId: 1, name: 1, language: 1 })) {
      const isExpectedLookup =
        idx.unique !== true &&
        (!idx.partialFilterExpression || Object.keys(idx.partialFilterExpression).length === 0);
      if (!isExpectedLookup && !isLegacyUniqueIndex(idx)) {
        conflictingIndexes.push(idx);
        reasons.push(
          `Unexpected index "${idx.name}" on { tenantId: 1, name: 1, language: 1 } with unique=${idx.unique} ` +
            `or custom filter conflicts with schema replacement lookup index.`
        );
        continue;
      }
    }
    // Check 4: Conflicting lookup index on non-partial target key { tenantId, wabaId }
    if (idx.name === 'tenantId_1_wabaId_1') {
      const isExpectedLookup =
        matchesExactIndexKey(idx.key, { tenantId: 1, wabaId: 1 }) &&
        idx.unique !== true &&
        (!idx.partialFilterExpression || Object.keys(idx.partialFilterExpression).length === 0);
      if (!isExpectedLookup) {
        conflictingIndexes.push(idx);
        reasons.push(
          `Index "${idx.name}" uses the schema WABA lookup index name but has conflicting options: ` +
            `unique=${idx.unique}. Must be resolved before migration.`
        );
        continue;
      }
    }

    if (matchesExactIndexKey(idx.key, { tenantId: 1, wabaId: 1 })) {
      const isExpectedLookup =
        idx.unique !== true &&
        (!idx.partialFilterExpression || Object.keys(idx.partialFilterExpression).length === 0);
      if (!isExpectedLookup) {
        conflictingIndexes.push(idx);
        reasons.push(
          `Unexpected index "${idx.name}" on { tenantId: 1, wabaId: 1 } with unique=${idx.unique} ` +
            `or custom filter conflicts with schema replacement lookup index.`
        );
        continue;
      }
    }
  }

  return {
    hasConflicts: conflictingIndexes.length > 0,
    conflictingIndexes,
    reasons,
  };
}

/**
 * Compares existing collection indexes against schema requirements.
 * Classifies each existing and required index as ALREADY PRESENT AND VALID, MISSING, MISMATCHED, or LEGACY.
 * Returns planned drops and planned creations (only for missing or mismatched indexes).
 */
export function auditTemplateIndexes(
  existingIndexes: any[] = []
): TemplateIndexAuditSummary {
  const conflictReport = detectConflictingTemplateIndexes(existingIndexes);
  const legacyIndexes: any[] = [];
  const plannedDrops: PlannedDropEntry[] = [];
  const existingClassifications: ExistingIndexClassification[] = [];

  for (const idx of existingIndexes) {
    if (!idx || !idx.name) continue;

    if (idx.name === '_id_') {
      existingClassifications.push({
        index: idx,
        status: 'STANDARD_ID',
        notes: 'MongoDB default primary key index',
      });
      continue;
    }

    if (isLegacyUniqueIndex(idx)) {
      legacyIndexes.push(idx);
      plannedDrops.push({
        name: idx.name,
        reason: 'Obsolete legacy unique index on { tenantId, name, language } (without wabaId)',
        action: 'DROP',
      });
      existingClassifications.push({
        index: idx,
        status: 'LEGACY',
        notes: 'Obsolete unique index without wabaId to be dropped',
      });
      continue;
    }

    if (isLegacyProviderIndex(idx)) {
      legacyIndexes.push(idx);
      plannedDrops.push({
        name: idx.name,
        reason: 'Legacy provider index on { tenantId, providerTemplateId } lacking partial filter',
        action: 'DROP_AND_RECONCILE',
      });
      existingClassifications.push({
        index: idx,
        status: 'LEGACY',
        notes: 'Legacy index lacking partial filter to be dropped and reconciled',
      });
      continue;
    }

    if (isLegacyWabaIndex(idx)) {
      legacyIndexes.push(idx);
      plannedDrops.push({
        name: idx.name,
        reason: 'Legacy compound WABA index on { tenantId, wabaId, name, language } lacking partial filter',
        action: 'DROP_AND_RECONCILE',
      });
      existingClassifications.push({
        index: idx,
        status: 'LEGACY',
        notes: 'Legacy index lacking partial filter to be dropped and reconciled',
      });
      continue;
    }

    // Check if it matches any schema required index
    let matchedReq: SchemaRequiredIndexSpec | undefined;
    for (const spec of SCHEMA_REQUIRED_INDEXES) {
      if (spec.isValid(idx)) {
        matchedReq = spec;
        break;
      }
    }

    if (matchedReq) {
      existingClassifications.push({
        index: idx,
        status: 'ALREADY PRESENT AND VALID',
        matchedSchemaId: matchedReq.id,
        notes: `Matches schema ${matchedReq.description}`,
      });
      continue;
    }

    // Check if it matches key of a schema required index but failed validation (mismatched)
    let keyMatchedReq: SchemaRequiredIndexSpec | undefined;
    for (const spec of SCHEMA_REQUIRED_INDEXES) {
      if (matchesExactIndexKey(idx.key, spec.expectedKey)) {
        keyMatchedReq = spec;
        break;
      }
    }

    if (keyMatchedReq) {
      existingClassifications.push({
        index: idx,
        status: 'MISMATCHED',
        matchedSchemaId: keyMatchedReq.id,
        notes: `Key matches ${keyMatchedReq.description} but index options or partial filter do not match schema requirements`,
      });
      continue;
    }

    // Otherwise custom or unrelated
    existingClassifications.push({
      index: idx,
      status: 'CUSTOM_OR_UNRELATED',
      notes: 'Custom or unrelated index; will be preserved intact',
    });
  }

  // Evaluate required schema indexes against existing indexes
  const requiredComparisons: RequiredIndexAuditResult[] = [];
  const plannedCreations: SchemaRequiredIndexSpec[] = [];

  for (const spec of SCHEMA_REQUIRED_INDEXES) {
    const keyMatches = existingIndexes.filter((idx) =>
      matchesExactIndexKey(idx.key, spec.expectedKey)
    );
    const validMatch = keyMatches.find((idx) => spec.isValid(idx));

    if (validMatch) {
      requiredComparisons.push({
        spec,
        status: 'ALREADY PRESENT AND VALID',
        matchedIndex: validMatch,
        mismatchedIndexes: [],
        reasons: [],
      });
    } else if (keyMatches.length > 0) {
      requiredComparisons.push({
        spec,
        status: 'MISMATCHED',
        mismatchedIndexes: keyMatches,
        reasons: keyMatches.map(
          (idx) =>
            `Existing index "${idx.name}" key matches but does not satisfy schema definition (unique=${idx.unique}, filter=${JSON.stringify(idx.partialFilterExpression || {})})`
        ),
      });
      plannedCreations.push(spec);
    } else {
      requiredComparisons.push({
        spec,
        status: 'MISSING',
        mismatchedIndexes: [],
        reasons: ['No index with matching key pattern exists in the collection.'],
      });
      plannedCreations.push(spec);
    }
  }

  const allRequiredValid = requiredComparisons.every(
    (r) => r.status === 'ALREADY PRESENT AND VALID'
  );

  return {
    requiredComparisons,
    existingClassifications,
    legacyIndexes,
    plannedDrops,
    plannedCreations,
    allRequiredValid,
    conflictingIndexes: conflictReport.conflictingIndexes,
    conflictReasons: conflictReport.reasons,
  };
}

export interface TemplateIndexValidationResult {
  isValid: boolean;
  collectionExists: boolean;
  legacyUniqueIndexPresent: boolean;
  missingIndexes: string[];
  mismatchedIndexes: string[];
  reasons: string[];
}

export interface ValidateTemplateIndexesOptions {
  /**
   * If true, an absent 'templates' collection is treated as valid (e.g. fresh database initialization).
   * Default is false (production validation requires the collection and required indexes to exist).
   */
  allowMissingCollection?: boolean;
}

/**
 * Validates template collection indexes in a strictly read-only manner.
 * Does NOT drop, create, or alter any indexes or documents.
 */
export async function validateTemplateIndexes(
  options: ValidateTemplateIndexesOptions = {}
): Promise<TemplateIndexValidationResult> {
  if (mongoose.connection.readyState !== 1) {
    throw new TemplateIndexMigrationError(
      'MongoDB connection is not active (readyState !== 1). Cannot validate template indexes.',
      'DB_NOT_CONNECTED'
    );
  }

  const result: TemplateIndexValidationResult = {
    isValid: true,
    collectionExists: true,
    legacyUniqueIndexPresent: false,
    missingIndexes: [],
    mismatchedIndexes: [],
    reasons: [],
  };

  const handleMissingCollection = (): TemplateIndexValidationResult => {
    result.collectionExists = false;
    if (options.allowMissingCollection) {
      result.isValid = true;
      return result;
    }
    result.isValid = false;
    result.missingIndexes.push(
      'tenantId_1_wabaId_1_name_1_language_1',
      'tenantId_1_providerTemplateId_1'
    );
    result.reasons.push(
      'Collection "templates" does not exist in the database. Required indexes have not been provisioned.'
    );
    return result;
  };

  try {
    const collections = await mongoose.connection.db!.listCollections({ name: 'templates' }).toArray();
    if (!collections || collections.length === 0) {
      return handleMissingCollection();
    }

    const collection = mongoose.connection.collection('templates');
    const existingIndexes = await collection.indexes();

    // 1. Check for obsolete legacy unique index on exact key { tenantId: 1, name: 1, language: 1 }
    const legacyUniqueIdx = existingIndexes.find(isLegacyUniqueIndex);
    if (legacyUniqueIdx) {
      result.isValid = false;
      result.legacyUniqueIndexPresent = true;
      result.reasons.push(
        `Obsolete legacy unique index "${legacyUniqueIdx.name}" on { tenantId: 1, name: 1, language: 1 } is present. Must be dropped to support multi-WABA tenants.`
      );
    }

    // 2. Check compound WABA index: match both complete key pattern AND all required options
    const validWabaIdx = existingIndexes.find(isValidWabaIndex);
    if (!validWabaIdx) {
      result.isValid = false;
      const keyMatchingIndexes = existingIndexes.filter((idx) =>
        matchesExactIndexKey(idx.key, { tenantId: 1, wabaId: 1, name: 1, language: 1 })
      );
      if (keyMatchingIndexes.length === 0) {
        result.missingIndexes.push('tenantId_1_wabaId_1_name_1_language_1');
        result.reasons.push(
          'Missing compound unique index { tenantId: 1, wabaId: 1, name: 1, language: 1 }.'
        );
      } else {
        for (const idx of keyMatchingIndexes) {
          result.mismatchedIndexes.push(idx.name || 'tenantId_1_wabaId_1_name_1_language_1');
          result.reasons.push(
            `Index "${idx.name}" on { tenantId: 1, wabaId: 1, name: 1, language: 1 } exists but lacks required unique constraint or partialFilterExpression.`
          );
        }
      }
    } else {
      // If valid index exists, verify whether any un-filtered legacy index also co-exists
      const legacyWabaIdx = existingIndexes.find(isLegacyWabaIndex);
      if (legacyWabaIdx) {
        result.isValid = false;
        result.mismatchedIndexes.push(legacyWabaIdx.name || 'tenantId_1_wabaId_1_name_1_language_1');
        result.reasons.push(
          `Legacy index "${legacyWabaIdx.name || 'tenantId_1_wabaId_1_name_1_language_1'}" on { tenantId: 1, wabaId: 1, name: 1, language: 1 } lacking partial filter is present and must be migrated.`
        );
      }
    }

    // 3. Check providerTemplateId index: match both complete key pattern AND all required options
    const validProviderIdx = existingIndexes.find(isValidProviderIndex);
    if (!validProviderIdx) {
      result.isValid = false;
      const keyMatchingIndexes = existingIndexes.filter((idx) =>
        matchesExactIndexKey(idx.key, { tenantId: 1, providerTemplateId: 1 })
      );
      if (keyMatchingIndexes.length === 0) {
        result.missingIndexes.push('tenantId_1_providerTemplateId_1');
        result.reasons.push('Missing unique index { tenantId: 1, providerTemplateId: 1 }.');
      } else {
        for (const idx of keyMatchingIndexes) {
          result.mismatchedIndexes.push(idx.name || 'tenantId_1_providerTemplateId_1');
          result.reasons.push(
            `Index "${idx.name}" on { tenantId: 1, providerTemplateId: 1 } exists but lacks required unique constraint or partialFilterExpression.`
          );
        }
      }
    } else {
      // If valid index exists, verify whether any un-filtered legacy index also co-exists
      const legacyProviderIdx = existingIndexes.find(isLegacyProviderIndex);
      if (legacyProviderIdx) {
        result.isValid = false;
        result.mismatchedIndexes.push(legacyProviderIdx.name || 'tenantId_1_providerTemplateId_1');
        result.reasons.push(
          `Legacy index "${legacyProviderIdx.name || 'tenantId_1_providerTemplateId_1'}" on { tenantId: 1, providerTemplateId: 1 } lacking partial filter is present and must be migrated.`
        );
      }
    }
  } catch (err: any) {
    if (err.code === 26 || err.codeName === 'NamespaceNotFound') {
      return handleMissingCollection();
    }
    throw new TemplateIndexMigrationError(
      `Failed to validate template collection indexes: ${err.message}`,
      'INDEX_VALIDATION_FAILED',
      err
    );
  }

  return result;
}

export interface EnsureTemplateIndexesOptions {
  /**
   * If true, throws an error if the database connection is not ready (readyState !== 1).
   * Recommended during server bootstrap to prevent running unindexed in production.
   */
  throwOnDisconnected?: boolean;
  /**
   * If true, runs pre-flight duplicate check and throws if conflicting records exist.
   */
  checkConflicts?: boolean;
  /**
   * Explicit execution mode:
   * - 'validate': read-only check; fails if indexes do not match schema. (Default in production)
   * - 'apply': mutates collection indexes (drops obsolete, creates replacement). (Default in non-production)
   */
  mode?: 'validate' | 'apply';
  /**
   * If true, permits absent 'templates' collection during validation mode (for fresh dev environments).
   * Default is false (production validation fails if collection does not exist).
   */
  allowMissingCollection?: boolean;
}

/**
 * MIGRATION ORDERING & DATABASE CONSTRAINT RATIONALE:
 *
 * In MongoDB, replacement indexes CANNOT safely be created before obsolete indexes are dropped
 * due to database engine constraint conflicts:
 * 1. Name & Options Conflict (Error 85/86: IndexKeySpecsConflict / IndexOptionsConflict):
 *    The replacement non-unique index { tenantId: 1, name: 1, language: 1 } shares the exact
 *    same key pattern as the legacy unique index { tenantId: 1, name: 1, language: 1 }.
 *    MongoDB forbids creating an index with the same key pattern but different options (unique: false vs unique: true).
 * 2. Partial Filter Expression Conflict (Error 86: IndexKeySpecsConflict):
 *    The replacement indexes on { tenantId: 1, providerTemplateId: 1 } and
 *    { tenantId: 1, wabaId: 1, name: 1, language: 1 } require partialFilterExpressions.
 *    MongoDB forbids creating two indexes on the same collection with the same key pattern
 *    where one lacks a partial filter and the other specifies one.
 *
 * Therefore, obsolete conflicting index specifications must be dropped before creating
 * replacement schema indexes.
 *
 * SAFETY INVARIANTS:
 * 1. Pre-flight duplicate check occurs before any drops (fail-closed: aborts if duplicates exist).
 * 2. Exact index matching ensures ONLY recognized legacy definitions are dropped; unexpected compound
 *    or custom indexes are NEVER dropped.
 * 3. Dropped indexes are tracked so that if Template.createIndexes() fails, a detailed partial-state
 *    report and recovery instructions are surfaced without claiming success.
 * 4. Document data is NEVER mutated, merged, or deleted.
 */
export async function applyTemplateIndexMigration(
  options: EnsureTemplateIndexesOptions = {}
): Promise<void> {
  if (mongoose.connection.readyState !== 1) {
    throw new TemplateIndexMigrationError(
      'MongoDB connection is not active (readyState !== 1). Cannot apply template index migration.',
      'DB_NOT_CONNECTED'
    );
  }

  const collection = mongoose.connection.collection('templates');

  // 1. Pre-flight check: identify any existing conflicting records that would cause E11000 index build failure
  if (options.checkConflicts !== false) {
    const conflicts = await checkTemplateIndexConflicts();
    if (conflicts.length > 0) {
      logger.error('[TemplateIndexMigration] Conflicting template records found before index creation:', {
        conflictCount: conflicts.length,
        conflicts,
      });
      throw new TemplateIndexMigrationError(
        `Cannot create unique template indexes: ${conflicts.length} conflicting duplicate group(s) exist in the database. ` +
          'Existing records were preserved. Reconcile duplicates before index migration.',
        'DUPLICATE_RECORDS_EXIST'
      );
    }
  }

  let existingIndexes: any[] = [];
  try {
    existingIndexes = await collection.indexes();
  } catch (idxErr: any) {
    if (idxErr.code === 26 || idxErr.codeName === 'NamespaceNotFound') {
      existingIndexes = [];
    } else {
      throw idxErr;
    }
  }

  // 2. Pre-flight check: inspect existing indexes and detect conflicting index definitions (fail-closed)
  const conflictsReport = detectConflictingTemplateIndexes(existingIndexes);
  if (conflictsReport.hasConflicts) {
    logger.error(
      '[TemplateIndexMigration] Unexpected conflicting index definition(s) detected before index mutation:',
      conflictsReport
    );
    throw new TemplateIndexMigrationError(
      `Cannot apply template index migration: ${conflictsReport.conflictingIndexes.length} unexpected conflicting index definition(s) found in collection:\n` +
        conflictsReport.reasons.map((r) => `  - ${r}`).join('\n') +
        '\n\nZero indexes were dropped or created. Existing indexes and documents were preserved intact.\n' +
        'Please reconcile or remove conflicting index definitions manually before re-running migration.',
      'CONFLICTING_INDEX_DEFINITION'
    );
  }

  const droppedIndexes: string[] = [];
  for (const idx of existingIndexes) {
    if (!idx.name) continue;

    // 3. Drop obsolete legacy unique index on exact key { tenantId: 1, name: 1, language: 1 } (without wabaId)
    if (isLegacyUniqueIndex(idx)) {
      try {
        logger.info(`[TemplateIndexMigration] Dropping obsolete unique index: ${idx.name}`);
        await collection.dropIndex(idx.name);
        droppedIndexes.push(idx.name);
      } catch (dropErr: any) {
        if (dropErr.code !== 27) throw dropErr;
      }
    }

    // 4. Drop legacy index on exact key { tenantId: 1, providerTemplateId: 1 } if explicitly recognized legacy
    if (isLegacyProviderIndex(idx)) {
      try {
        logger.info(`[TemplateIndexMigration] Reconciling legacy index: ${idx.name}`);
        await collection.dropIndex(idx.name);
        droppedIndexes.push(idx.name);
      } catch (dropErr: any) {
        if (dropErr.code !== 27) throw dropErr;
      }
    } else if (
      matchesExactIndexKey(idx?.key, { tenantId: 1, providerTemplateId: 1 }) &&
      !isValidProviderIndex(idx)
    ) {
      logger.warn(
        `[TemplateIndexMigration] Preserving unexpected index "${idx.name}" on { tenantId: 1, providerTemplateId: 1 } ` +
          `with custom partialFilterExpression: ${JSON.stringify(idx.partialFilterExpression)}. Manual review required.`
      );
    }

    // 5. Drop legacy index on exact key { tenantId: 1, wabaId: 1, name: 1, language: 1 } if explicitly recognized legacy
    if (isLegacyWabaIndex(idx)) {
      try {
        logger.info(`[TemplateIndexMigration] Reconciling legacy index: ${idx.name}`);
        await collection.dropIndex(idx.name);
        droppedIndexes.push(idx.name);
      } catch (dropErr: any) {
        if (dropErr.code !== 27) throw dropErr;
      }
    } else if (
      matchesExactIndexKey(idx?.key, { tenantId: 1, wabaId: 1, name: 1, language: 1 }) &&
      !isValidWabaIndex(idx)
    ) {
      logger.warn(
        `[TemplateIndexMigration] Preserving unexpected index "${idx.name}" on { tenantId: 1, wabaId: 1, name: 1, language: 1 } ` +
          `with custom partialFilterExpression: ${JSON.stringify(idx.partialFilterExpression)}. Manual review required.`
      );
    }
  }

  // 6. Create new schema-defined indexes idempotently
  try {
    await Template.createIndexes();
    logger.info('[TemplateIndexMigration] Template indexes successfully created.');
  } catch (err: any) {
    logger.error('[TemplateIndexMigration] Failed to create replacement template indexes:', err);
    const recoveryInstructions =
      `Failed to create replacement template collection indexes: ${err.message}.\n` +
      `PARTIAL STATE REPORT: ${
        droppedIndexes.length > 0
          ? `Dropped legacy index(es): [${droppedIndexes.join(', ')}].`
          : 'No legacy indexes were dropped.'
      } Replacement indexes were NOT successfully built.\n` +
      'Recovery Instructions:\n' +
      '  1. Ensure template creation and update writes remain paused.\n' +
      '  2. Inspect conflicts or database constraints: npm run migrate:templates -- --dry-run\n' +
      '  3. Re-run index application: npm run migrate:templates -- --apply\n' +
      '  4. Existing template documents remain preserved and intact.';
    throw new TemplateIndexMigrationError(
      recoveryInstructions,
      err.code === 11000 ? 'DUPLICATE_KEY_ERROR' : 'INDEX_CREATION_FAILED',
      err
    );
  }
}

/**
 * Handles index verification at server startup.
 * In production: strictly validates required indexes without modifying or creating indexes automatically.
 * In development / test: applies indexes to support rapid local iterations.
 */
export async function ensureTemplateIndexes(
  options: EnsureTemplateIndexesOptions = {}
): Promise<void> {
  const isExplicitDevOrTest =
    process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  const isProduction = process.env.NODE_ENV === 'production' || !isExplicitDevOrTest;

  if (isProduction && options.mode === 'apply') {
    throw new TemplateIndexMigrationError(
      'Automatic index mutation on server startup is disabled in production. Run the migration script explicitly with --apply.',
      'AUTOMATIC_MUTATION_DISABLED'
    );
  }

  const mode = isProduction ? 'validate' : (options.mode || 'validate');
  const allowMissingCollection = isProduction ? false : (options.allowMissingCollection ?? false);

  if (mongoose.connection.readyState !== 1) {
    if (options.throwOnDisconnected) {
      throw new TemplateIndexMigrationError(
        'MongoDB connection is not active (readyState !== 1). Cannot ensure template indexes.',
        'DB_NOT_CONNECTED'
      );
    }
    logger.warn('[TemplateIndexMigration] MongoDB is not connected (readyState !== 1). Skipping index check.');
    return;
  }

  // In production (or explicit validate mode), ONLY validate without mutating!
  if (mode === 'validate') {
    logger.info('[TemplateIndexValidation] Validating template collection indexes (read-only mode)...');
    const validation = await validateTemplateIndexes({
      allowMissingCollection,
    });
    if (!validation.isValid) {
      const errorMsg =
        `Template collection index validation failed in ${isProduction ? 'production' : 'validation'} mode:\n` +
        validation.reasons.map((r) => `  - ${r}`).join('\n') +
        '\n\nAutomatic index mutation is disabled on server startup.\n' +
        'Please run the migration script to audit and apply index changes:\n' +
        '  1. Audit: npm run migrate:templates -- --dry-run\n' +
        '  2. Apply: npm run migrate:templates -- --apply\n';
      logger.error(`[TemplateIndexValidation] ${errorMsg}`);
      throw new TemplateIndexMigrationError(errorMsg, 'MIGRATION_REQUIRED');
    }
    logger.info('[TemplateIndexValidation] Template collection indexes are verified and healthy.');
    return;
  }

  // In non-production (dev/test/migration script apply mode), apply migration:
  await applyTemplateIndexMigration(options);
}

export default Template;
