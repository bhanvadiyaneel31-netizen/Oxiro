import { Types } from 'mongoose';
import {
  ISegmentCondition,
  SegmentMatchType,
  SegmentField,
  SegmentOperator,
} from '../../models/Segment';
import { validateSegmentConditions } from './segmentValidator';

/**
 * Escapes regex special characters to prevent regex injection and ReDoS vulnerabilities.
 */
export function escapeRegex(text: string): string {
  return text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
}

/**
 * ============================================================================
 * SEGMENT QUERY SERVICE
 * ============================================================================
 * Converts declarative, controlled segment conditions into safe MongoDB queries.
 *
 * Security Guarantees:
 * - Always injects and enforces tenantId scoping.
 * - Rejects any raw MongoDB operator injection.
 * - Prevents cross-tenant query execution.
 * - Escapes regex strings.
 * ============================================================================
 */
export class SegmentQueryService {
  /**
   * Builds a safe tenant-scoped MongoDB filter query from controlled segment conditions.
   */
  public buildQuery(
    tenantId: Types.ObjectId | string,
    conditions: ISegmentCondition[],
    matchType: SegmentMatchType = 'ALL'
  ): Record<string, any> {
    const tenantObjectId = new Types.ObjectId(tenantId);

    // Baseline: Tenant isolation is always enforced
    const baseQuery: Record<string, any> = {
      tenantId: tenantObjectId,
    };

    if (!conditions || conditions.length === 0) {
      return baseQuery;
    }

    // Validate all conditions through strict schema validator
    validateSegmentConditions(conditions);

    const clauses: Record<string, any>[] = conditions.map((cond) =>
      this.translateCondition(cond)
    );

    if (clauses.length === 1) {
      return {
        tenantId: tenantObjectId,
        ...clauses[0],
      };
    }

    if (matchType === 'ANY') {
      return {
        tenantId: tenantObjectId,
        $or: clauses,
      };
    }

    // Default: 'ALL'
    return {
      tenantId: tenantObjectId,
      $and: clauses,
    };
  }

  /**
   * Translates a single validated condition into a MongoDB filter fragment.
   */
  private translateCondition(condition: ISegmentCondition): Record<string, any> {
    const { field, operator, value } = condition;

    switch (operator) {
      case 'equals':
        return { [field]: value };

      case 'not_equals':
        return { [field]: { $ne: value } };

      case 'contains':
        if (field === 'tags') {
          return { tags: value };
        }
        return { [field]: { $regex: escapeRegex(String(value)), $options: 'i' } };

      case 'not_contains':
        if (field === 'tags') {
          return { tags: { $ne: value } };
        }
        return {
          [field]: { $not: { $regex: escapeRegex(String(value)), $options: 'i' } },
        };

      case 'in':
        return { [field]: { $in: value } };

      case 'not_in':
        return { [field]: { $nin: value } };

      case 'greater_than':
        return {
          [field]: {
            $gt: this.isDateField(field) ? new Date(value) : value,
          },
        };

      case 'less_than':
        return {
          [field]: {
            $lt: this.isDateField(field) ? new Date(value) : value,
          },
        };

      case 'greater_than_or_equal':
        return {
          [field]: {
            $gte: this.isDateField(field) ? new Date(value) : value,
          },
        };

      case 'less_than_or_equal':
        return {
          [field]: {
            $lte: this.isDateField(field) ? new Date(value) : value,
          },
        };

      case 'before':
        return { [field]: { $lt: new Date(value) } };

      case 'after':
        return { [field]: { $gt: new Date(value) } };

      case 'exists':
        return Boolean(value)
          ? { [field]: { $exists: true, $ne: null } }
          : { [field]: { $exists: false } };

      case 'contains_any':
        return { [field]: { $in: value } };

      case 'contains_all':
        return { [field]: { $all: value } };

      case 'is_true':
        return { [field]: true };

      case 'is_false':
        return { [field]: { $in: [false, null] } };

      default:
        throw new Error(`Unsupported operator "${operator}"`);
    }
  }

  private isDateField(field: SegmentField): boolean {
    return [
      'createdAt',
      'updatedAt',
      'lastInboundAt',
      'lastOutboundAt',
      'lastActivityAt',
      'conversationWindowUntil',
    ].includes(field);
  }
}

export const segmentQueryService = new SegmentQueryService();
