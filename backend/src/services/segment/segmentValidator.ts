import { ISegmentCondition, SegmentField, SegmentOperator } from '../../models/Segment';
import { ContactStage } from '../../models/Contact';

export const VALID_SEGMENT_FIELDS: readonly SegmentField[] = [
  'stage',
  'phone',
  'email',
  'name',
  'tags',
  'marketingConsent',
  'utilityConsent',
  'authenticationConsent',
  'optedOut',
  'createdAt',
  'updatedAt',
  'lastInboundAt',
  'lastOutboundAt',
  'lastActivityAt',
  'conversationWindowUntil',
] as const;

export const VALID_SEGMENT_OPERATORS: readonly SegmentOperator[] = [
  'equals',
  'not_equals',
  'contains',
  'not_contains',
  'in',
  'not_in',
  'greater_than',
  'less_than',
  'greater_than_or_equal',
  'less_than_or_equal',
  'before',
  'after',
  'exists',
  'contains_any',
  'contains_all',
  'is_true',
  'is_false',
] as const;

export const VALID_CONTACT_STAGES: readonly ContactStage[] = [
  'NEW_LEAD',
  'CONTACTED',
  'DEMO',
  'CLIENT',
  'NOT_INTERESTED',
] as const;

const STRING_FIELDS = new Set<SegmentField>(['phone', 'email', 'name']);
const BOOLEAN_FIELDS = new Set<SegmentField>([
  'marketingConsent',
  'utilityConsent',
  'authenticationConsent',
  'optedOut',
]);
const DATE_FIELDS = new Set<SegmentField>([
  'createdAt',
  'updatedAt',
  'lastInboundAt',
  'lastOutboundAt',
  'lastActivityAt',
  'conversationWindowUntil',
]);
const ARRAY_FIELDS = new Set<SegmentField>(['tags']);

export class SegmentValidationError extends Error {
  constructor(message: string, public readonly conditionIndex?: number, public readonly field?: string) {
    super(message);
    this.name = 'SegmentValidationError';
  }
}

/**
 * Validates a single segment condition against strict schema rules.
 */
export function validateSegmentCondition(
  condition: ISegmentCondition,
  index?: number
): void {
  if (!condition || typeof condition !== 'object') {
    throw new SegmentValidationError('Condition must be a non-null object', index);
  }

  const { field, operator, value } = condition;

  // 1. Field validation
  if (!field || typeof field !== 'string') {
    throw new SegmentValidationError('Condition field is required and must be a string', index);
  }
  if (!VALID_SEGMENT_FIELDS.includes(field as SegmentField)) {
    throw new SegmentValidationError(
      `Unknown field "${field}". Supported fields are: ${VALID_SEGMENT_FIELDS.join(', ')}`,
      index,
      field
    );
  }

  // 2. Operator validation
  if (!operator || typeof operator !== 'string') {
    throw new SegmentValidationError(`Condition operator is required for field "${field}"`, index, field);
  }
  if (!VALID_SEGMENT_OPERATORS.includes(operator as SegmentOperator)) {
    throw new SegmentValidationError(
      `Unknown operator "${operator}". Supported operators are: ${VALID_SEGMENT_OPERATORS.join(', ')}`,
      index,
      field
    );
  }

  // 3. Security: Prevent MongoDB query injection in value
  if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
    const hasMongoOp = Object.keys(value).some((k) => k.startsWith('$'));
    if (hasMongoOp) {
      throw new SegmentValidationError(
        `Raw MongoDB query operators ($) are not permitted in condition value for field "${field}"`,
        index,
        field
      );
    }
  }

  // 4. Field-specific operator and value validation
  if (BOOLEAN_FIELDS.has(field)) {
    const allowedBoolOps: SegmentOperator[] = ['equals', 'not_equals', 'is_true', 'is_false', 'exists'];
    if (!allowedBoolOps.includes(operator)) {
      throw new SegmentValidationError(
        `Operator "${operator}" is not valid for boolean field "${field}". Allowed: ${allowedBoolOps.join(', ')}`,
        index,
        field
      );
    }
    if (['equals', 'not_equals'].includes(operator)) {
      if (typeof value !== 'boolean') {
        throw new SegmentValidationError(
          `Value for boolean field "${field}" with operator "${operator}" must be a boolean (true/false)`,
          index,
          field
        );
      }
    }
  } else if (DATE_FIELDS.has(field)) {
    const allowedDateOps: SegmentOperator[] = [
      'before',
      'after',
      'equals',
      'not_equals',
      'greater_than',
      'less_than',
      'greater_than_or_equal',
      'less_than_or_equal',
      'exists',
    ];
    if (!allowedDateOps.includes(operator)) {
      throw new SegmentValidationError(
        `Operator "${operator}" is not valid for date field "${field}". Allowed: ${allowedDateOps.join(', ')}`,
        index,
        field
      );
    }
    if (operator !== 'exists') {
      const parsedDate = new Date(value);
      if (isNaN(parsedDate.getTime())) {
        throw new SegmentValidationError(
          `Value for date field "${field}" must be a valid ISO date or timestamp, received "${value}"`,
          index,
          field
        );
      }
    }
  } else if (field === 'stage') {
    const allowedStageOps: SegmentOperator[] = ['equals', 'not_equals', 'in', 'not_in', 'exists'];
    if (!allowedStageOps.includes(operator)) {
      throw new SegmentValidationError(
        `Operator "${operator}" is not valid for stage. Allowed: ${allowedStageOps.join(', ')}`,
        index,
        field
      );
    }
    if (['equals', 'not_equals'].includes(operator)) {
      if (!VALID_CONTACT_STAGES.includes(value as ContactStage)) {
        throw new SegmentValidationError(
          `Invalid stage value "${value}". Allowed stages are: ${VALID_CONTACT_STAGES.join(', ')}`,
          index,
          field
        );
      }
    } else if (['in', 'not_in'].includes(operator)) {
      if (!Array.isArray(value) || value.length === 0) {
        throw new SegmentValidationError(
          `Value for operator "${operator}" on stage must be a non-empty array of valid stages`,
          index,
          field
        );
      }
      for (const s of value) {
        if (!VALID_CONTACT_STAGES.includes(s as ContactStage)) {
          throw new SegmentValidationError(
            `Invalid stage value "${s}" in array. Allowed: ${VALID_CONTACT_STAGES.join(', ')}`,
            index,
            field
          );
        }
      }
    }
  } else if (ARRAY_FIELDS.has(field)) {
    // tags
    const allowedArrayOps: SegmentOperator[] = [
      'contains',
      'not_contains',
      'contains_any',
      'contains_all',
      'equals',
      'not_equals',
      'in',
      'not_in',
      'exists',
    ];
    if (!allowedArrayOps.includes(operator)) {
      throw new SegmentValidationError(
        `Operator "${operator}" is not valid for array field "${field}". Allowed: ${allowedArrayOps.join(', ')}`,
        index,
        field
      );
    }
    if (['contains_any', 'contains_all', 'in', 'not_in'].includes(operator)) {
      if (!Array.isArray(value) || value.length === 0) {
        throw new SegmentValidationError(
          `Value for operator "${operator}" on field "${field}" must be a non-empty array`,
          index,
          field
        );
      }
    } else if (['contains', 'not_contains', 'equals'].includes(operator)) {
      if (typeof value !== 'string') {
        throw new SegmentValidationError(
          `Value for operator "${operator}" on field "${field}" must be a string`,
          index,
          field
        );
      }
    }
  } else if (STRING_FIELDS.has(field)) {
    const allowedStringOps: SegmentOperator[] = [
      'equals',
      'not_equals',
      'contains',
      'not_contains',
      'in',
      'not_in',
      'exists',
    ];
    if (!allowedStringOps.includes(operator)) {
      throw new SegmentValidationError(
        `Operator "${operator}" is not valid for string field "${field}". Allowed: ${allowedStringOps.join(', ')}`,
        index,
        field
      );
    }
    if (['in', 'not_in'].includes(operator)) {
      if (!Array.isArray(value) || value.length === 0) {
        throw new SegmentValidationError(
          `Value for operator "${operator}" on field "${field}" must be a non-empty array`,
          index,
          field
        );
      }
    } else if (operator !== 'exists' && typeof value !== 'string') {
      throw new SegmentValidationError(
        `Value for operator "${operator}" on field "${field}" must be a string`,
        index,
        field
      );
    }
  }

  // Operator-specific universal constraints
  if (['in', 'not_in', 'contains_any', 'contains_all'].includes(operator)) {
    if (!Array.isArray(value)) {
      throw new SegmentValidationError(
        `Operator "${operator}" requires an array value`,
        index,
        field
      );
    }
  }
}

/**
 * Validates an entire array of segment conditions.
 */
export function validateSegmentConditions(conditions: ISegmentCondition[]): void {
  if (!Array.isArray(conditions)) {
    throw new SegmentValidationError('Segment conditions must be an array');
  }

  conditions.forEach((cond, idx) => {
    validateSegmentCondition(cond, idx);
  });
}
