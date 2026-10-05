import { Types } from 'mongoose';
import { Contact } from '../../models/Contact';
import { ICampaign, ICampaignSafetySummary } from '../../models/Campaign';
import { campaignAudienceService } from './campaignAudience.service';
import { Template } from '../../models/Template';

export interface CampaignPreflightResult {
  safetySummary: ICampaignSafetySummary;
  safetyScore: number;
  isEligibleForDispatch: boolean;
  warnings: string[];
}

/**
 * ============================================================================
 * CAMPAIGN SAFETY & PREFLIGHT SERVICE
 * ============================================================================
 * Calculates pre-send safety scores and exclusion metrics.
 *
 * Compliance Notice:
 * This safety score is an internal Oxiro protective heuristic.
 * It is NOT an official Meta quality score or throughput guarantee.
 * Preflight estimates exclusions, while send-time gateway checks remain authoritative.
 * ============================================================================
 */
export class CampaignSafetyService {
  /**
   * Evaluates campaign audience safety, exclusions, and eligibility score.
   */
  public async evaluatePreflight(
    campaign: ICampaign
  ): Promise<CampaignPreflightResult> {
    const tenantId = campaign.tenantId;
    const audience = campaign.audience;

    // 1. Template validation
    const template = await Template.findOne({
      _id: campaign.templateId,
      tenantId,
    });

    const isMarketing = (template?.category || 'MARKETING').toUpperCase() === 'MARKETING';

    // 2. Base Audience Query (supporting direct filter and centralized Segment)
    const baseQuery = await campaignAudienceService.resolveAudienceQuery(tenantId, audience);

    // 3. Perform aggregate/parallel counts within the audience
    const [
      totalAudience,
      optedOutCount,
      missingConsentCount,
      invalidPhoneCount,
      duplicateAgg,
    ] = await Promise.all([
      // Total matching audience
      Contact.countDocuments(baseQuery),

      // Opted-out contacts within audience
      Contact.countDocuments({
        ...baseQuery,
        optedOut: true,
      }),

      // Missing explicit marketing consent
      isMarketing
        ? Contact.countDocuments({
            ...baseQuery,
            optedOut: { $ne: true },
            marketingConsent: { $ne: true },
          })
        : Promise.resolve(0),

      // Invalid / Malformed phone numbers (missing, empty, or less than 8 digits)
      Contact.countDocuments({
        ...baseQuery,
        $or: [
          { phone: { $exists: false } },
          { phone: '' },
          { phone: { $regex: '^.{0,7}$' } },
        ],
      }),

      // Duplicate phone numbers within audience (canonical normalized digits comparison)
      Contact.aggregate([
        { $match: baseQuery },
        {
          $project: {
            cleanPhone: {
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
          },
        },
        {
          $group: {
            _id: {
              $replaceAll: {
                input: '$cleanPhone',
                find: ' ',
                replacement: '',
              },
            },
            count: { $sum: 1 },
          },
        },
        { $match: { count: { $gt: 1 } } },
        {
          $group: {
            _id: null,
            duplicates: { $sum: { $subtract: ['$count', 1] } },
          },
        },
      ]),
    ]);

    const duplicatePhoneCount = duplicateAgg[0]?.duplicates || 0;

    // Calculate exclusions
    const excludedContacts =
      optedOutCount + missingConsentCount + invalidPhoneCount + duplicatePhoneCount;
    const eligibleContacts = Math.max(0, totalAudience - excludedContacts);

    // Safety Score (0 - 100 internal score)
    const safetyScore =
      totalAudience === 0
        ? 100
        : Math.max(0, Math.min(100, Math.round((eligibleContacts / totalAudience) * 100)));

    const warnings: string[] = [];
    if (optedOutCount > 0) {
      warnings.push(`${optedOutCount} contact(s) are opted-out and will be excluded automatically.`);
    }
    if (missingConsentCount > 0) {
      warnings.push(`${missingConsentCount} contact(s) lack required marketing consent.`);
    }
    if (invalidPhoneCount > 0) {
      warnings.push(`${invalidPhoneCount} contact(s) have invalid phone numbers.`);
    }
    if (duplicatePhoneCount > 0) {
      warnings.push(`${duplicatePhoneCount} contact(s) have duplicate phone numbers and will be deduplicated.`);
    }
    if (eligibleContacts === 0 && totalAudience > 0) {
      warnings.push('Zero eligible contacts in audience. Campaign dispatch would result in no sends.');
    }

    const safetySummary: ICampaignSafetySummary = {
      totalAudience,
      eligibleContacts,
      excludedContacts,
      missingConsentCount,
      optedOutCount,
      frequencyCapCount: 0, // Frequency cap is authoritatively enforced at dispatch time
      invalidPhoneCount,
      duplicatePhoneCount,
      otherExclusionsCount: 0,
      calculatedAt: new Date(),
    };

    const isEligibleForDispatch = eligibleContacts > 0 && !!template && template.status === 'APPROVED';

    return {
      safetySummary,
      safetyScore,
      isEligibleForDispatch,
      warnings,
    };
  }
}

export const campaignSafetyService = new CampaignSafetyService();
