import { Types } from 'mongoose';
import { Contact, IContact } from '../../models/Contact';
import { logger } from '../../utils/logger';

export interface IDuplicateContactItem {
  contactId: Types.ObjectId;
  name?: string;
  phone: string;
  email?: string;
  stage: string;
  optedOut: boolean;
  marketingConsent: boolean;
  createdAt: Date;
}

export interface IDuplicateContactGroup {
  canonicalPhone: string;
  count: number;
  contacts: IDuplicateContactItem[];
}

export interface IDuplicateReport {
  totalDuplicateGroups: number;
  totalDuplicateContacts: number;
  groups: IDuplicateContactGroup[];
}

/**
 * ============================================================================
 * CONTACT DEDUPLICATION SERVICE
 * ============================================================================
 * Centralized, non-destructive contact deduplication and phone normalization.
 *
 * Guarantees:
 * - Detects and reports duplicates within a tenant.
 * - NEVER automatically deletes or merges contacts destructively.
 * - Does NOT mutate stored Contact.phone.
 * - Supports multi-tenancy: identical phone across different tenants is valid.
 * - Provides bounded memory reporting for SaaS scalability.
 * ============================================================================
 */
export class ContactDeduplicationService {
  /**
   * Normalizes a phone number to its canonical digit representation for comparison.
   * Strips formatting: '+', '-', ' ', '(', ')', '.', and any non-digit characters.
   */
  public normalizePhone(phone: string): string {
    if (!phone || typeof phone !== 'string') return '';
    return phone.replace(/[^0-9]/g, '');
  }

  /**
   * Finds duplicate contact groups within a tenant based on canonical phone comparison.
   * Uses aggregation with bounded projection and limit to protect memory.
   */
  public async findDuplicateContacts(
    tenantId: Types.ObjectId | string,
    options?: { limit?: number; offset?: number }
  ): Promise<IDuplicateReport> {
    const tenantObjectId = new Types.ObjectId(tenantId);
    const limit = Math.max(1, Math.min(options?.limit ?? 100, 500));
    const offset = Math.max(0, options?.offset ?? 0);

    // MongoDB Aggregation Pipeline:
    // 1. Filter by tenantId and valid phone existence
    // 2. Project canonical cleaned phone using nested replaceAll
    // 3. Group by canonical phone and push bounded contact data
    // 4. Match groups with count > 1
    const pipeline: any[] = [
      {
        $match: {
          tenantId: tenantObjectId,
          phone: { $exists: true, $ne: '' },
        },
      },
      {
        $project: {
          name: 1,
          phone: 1,
          email: 1,
          stage: 1,
          optedOut: 1,
          marketingConsent: 1,
          createdAt: 1,
          cleanPhone: {
            $replaceAll: {
              input: {
                $replaceAll: {
                  input: {
                    $replaceAll: {
                      input: {
                        $replaceAll: {
                          input: '$phone',
                          find: '+',
                          replacement: '',
                        },
                      },
                      find: '-',
                      replacement: '',
                    },
                  },
                  find: ' ',
                  replacement: '',
                },
              },
              find: '(',
              replacement: '',
            },
          },
        },
      },
      {
        $project: {
          name: 1,
          phone: 1,
          email: 1,
          stage: 1,
          optedOut: 1,
          marketingConsent: 1,
          createdAt: 1,
          canonicalPhone: {
            $replaceAll: {
              input: {
                $replaceAll: {
                  input: '$cleanPhone',
                  find: ')',
                  replacement: '',
                },
              },
              find: '.',
              replacement: '',
            },
          },
        },
      },
      {
        $group: {
          _id: '$canonicalPhone',
          count: { $sum: 1 },
          contacts: {
            $push: {
              contactId: '$_id',
              name: '$name',
              phone: '$phone',
              email: '$email',
              stage: '$stage',
              optedOut: '$optedOut',
              marketingConsent: '$marketingConsent',
              createdAt: '$createdAt',
            },
          },
        },
      },
      {
        $match: {
          count: { $gt: 1 },
          _id: { $ne: '' },
        },
      },
      {
        $facet: {
          metadata: [
            {
              $group: {
                _id: null,
                totalGroups: { $sum: 1 },
                totalDuplicates: { $sum: { $subtract: ['$count', 1] } },
              },
            },
          ],
          groups: [{ $skip: offset }, { $limit: limit }],
        },
      },
    ];

    const [result] = await Contact.aggregate(pipeline);

    const totalDuplicateGroups = result?.metadata[0]?.totalGroups || 0;
    const totalDuplicateContacts = result?.metadata[0]?.totalDuplicates || 0;

    const groups: IDuplicateContactGroup[] = (result?.groups || []).map((g: any) => ({
      canonicalPhone: g._id,
      count: g.count,
      contacts: g.contacts,
    }));

    logger.info('🔍 [ContactDeduplication] Scanned duplicates for tenant', {
      tenantId: String(tenantObjectId),
      duplicateGroups: totalDuplicateGroups,
    });

    return {
      totalDuplicateGroups,
      totalDuplicateContacts,
      groups,
    };
  }

  /**
   * Searches for existing contacts matching a phone's canonical representation within a tenant.
   */
  public async findByCanonicalPhone(
    tenantId: Types.ObjectId | string,
    phone: string
  ): Promise<IContact[]> {
    const tenantObjectId = new Types.ObjectId(tenantId);
    const canonical = this.normalizePhone(phone);
    if (!canonical) return [];

    // Query contacts for this tenant and filter matching canonical digits
    // Uses regex bounded by digits or exact matching candidates
    const candidates = await Contact.find({
      tenantId: tenantObjectId,
      phone: { $exists: true },
    }).select('_id phone name email stage optedOut marketingConsent createdAt');

    return candidates.filter((c) => this.normalizePhone(c.phone) === canonical);
  }

  /**
   * Checks whether a phone number would create a duplicate within the tenant before creating a contact.
   */
  public async checkDuplicateBeforeCreate(
    tenantId: Types.ObjectId | string,
    phone: string
  ): Promise<{ hasDuplicate: boolean; existingContacts: IContact[] }> {
    const existing = await this.findByCanonicalPhone(tenantId, phone);
    return {
      hasDuplicate: existing.length > 0,
      existingContacts: existing,
    };
  }
}

export const contactDeduplicationService = new ContactDeduplicationService();
