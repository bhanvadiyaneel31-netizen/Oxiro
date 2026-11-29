import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Contact, ContactStage, IConsentHistoryEvent } from '../models/Contact';
import { FollowUp } from '../models/FollowUp';
import { contactDeduplicationService } from '../services/contact/contactDeduplication.service';
import { contactImportExportService } from '../services/contact/contactImportExport.service';
import { googleContactsSyncService } from '../services/contact/googleContactsSync.service';
import { inboxEventsService } from '../services/inbox/inboxEvents.service';
import { followUpService } from '../services/response/followUp.service';
import { logger } from '../utils/logger';

/**
 * Extracts and strictly validates tenantId from request context (headers, query, or body).
 */
function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }

  return new Types.ObjectId(authTenantId);
}

const VALID_STAGES: ContactStage[] = [
  'NEW_LEAD',
  'LEAD',
  'CONTACTED',
  'DEMO',
  'CLIENT',
  'NOT_INTERESTED',
];

/**
 * Shared Contact Query Filter Builder
 * Guarantees 100% filter parity between listing, counting, and bulk multi-page operations.
 * Strictly scopes all conditions to tenantId.
 */
export const buildContactQueryFilter = async (
  tenantId: Types.ObjectId,
  queryParams: any
): Promise<{ filter: any; error?: string }> => {
  const {
    search,
    stage,
    status,
    optedOut,
    marketingConsent,
    tag,
    tags,
    tagStatus,
    assignedAgentId,
    followUp,
    startDate,
    endDate,
    dateField,
    tzOffset,
  } = queryParams || {};

  const andConditions: any[] = [{ tenantId }];

  // 1. Stage Filtering
  if (stage && typeof stage === 'string' && stage.toUpperCase() !== 'ALL') {
    const normStage = stage.toUpperCase();
    if (VALID_STAGES.includes(normStage as ContactStage)) {
      andConditions.push({ stage: normStage });
    }
  }

  // 2. Status / Compliance Filtering (ACTIVE, INACTIVE, OPTED_OUT, ARCHIVED)
  if (status && typeof status === 'string' && status.toUpperCase() !== 'ALL') {
    const normStatus = status.toUpperCase();
    if (normStatus === 'ACTIVE') {
      andConditions.push({ $or: [{ status: 'ACTIVE' }, { status: { $exists: false } }] });
    } else if (['INACTIVE', 'ARCHIVED'].includes(normStatus)) {
      andConditions.push({ status: normStatus });
    } else if (normStatus === 'OPTED_OUT') {
      andConditions.push({ $or: [{ status: 'OPTED_OUT' }, { optedOut: true }] });
    } else if (normStatus === 'OPTED_IN') {
      andConditions.push({ optedOut: false });
    } else if (VALID_STAGES.includes(normStatus as ContactStage) && !stage) {
      andConditions.push({ stage: normStatus });
    }
  }

  // 3. Opted-Out Explicit Filter
  if (optedOut !== undefined && optedOut !== 'ALL') {
    const isOptedOut = String(optedOut) === 'true' || optedOut === 'OPTED_OUT';
    const isOptedIn = String(optedOut) === 'false' || optedOut === 'ACTIVE' || optedOut === 'OPTED_IN';
    if (isOptedOut) {
      andConditions.push({ optedOut: true });
    } else if (isOptedIn) {
      andConditions.push({ optedOut: false });
    }
  }

  if (marketingConsent !== undefined && marketingConsent !== 'ALL') {
    andConditions.push({ marketingConsent: String(marketingConsent) === 'true' });
  }

  // 4. Tag Filtering: ANY-match for multiple tags & case-insensitive matching
  const requestedTags = new Set<string>();
  if (tag && typeof tag === 'string' && tag.trim() && tag.toUpperCase() !== 'ALL') {
    requestedTags.add(tag.trim());
  }
  if (tags) {
    const tagList = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : String(tags).split(',').map((t) => t.trim()).filter(Boolean);
    tagList.forEach((t) => {
      if (t.toUpperCase() !== 'ALL') {
        requestedTags.add(t);
      }
    });
  }

  if (requestedTags.size > 0) {
    const tagRegexes = Array.from(requestedTags).map(
      (t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
    );
    andConditions.push({ tags: { $in: tagRegexes } });
  }

  // 5. Tag Status Filtering (Tagged / Untagged)
  if (tagStatus && typeof tagStatus === 'string' && tagStatus.toUpperCase() !== 'ALL') {
    const normTagStatus = tagStatus.toUpperCase();
    if (normTagStatus === 'TAGGED' || normTagStatus === 'HAS_TAGS') {
      andConditions.push({ 'tags.0': { $exists: true } });
    } else if (normTagStatus === 'UNTAGGED' || normTagStatus === 'NO_TAGS') {
      andConditions.push({ $or: [{ tags: { $size: 0 } }, { tags: { $exists: false } }, { tags: null }] });
    }
  }

  // 6. Date Range Filtering with Strict Validation
  if (startDate || endDate) {
    const targetDateField = (dateField === 'lastActivityAt' || dateField === 'updatedAt')
      ? dateField
      : 'createdAt';
    const dateRange: any = {};

    let parsedStart: Date | null = null;
    let parsedEnd: Date | null = null;

    if (startDate && typeof startDate === 'string') {
      parsedStart = new Date(startDate);
      if (isNaN(parsedStart.getTime())) {
        return { filter: null, error: 'Invalid start date format.' };
      }
      if (startDate.length === 10) {
        parsedStart.setUTCHours(0, 0, 0, 0);
      }
    }

    if (endDate && typeof endDate === 'string') {
      parsedEnd = new Date(endDate);
      if (isNaN(parsedEnd.getTime())) {
        return { filter: null, error: 'Invalid end date format.' };
      }
      if (endDate.length === 10) {
        parsedEnd.setUTCHours(23, 59, 59, 999);
      }
    }

    // Reject invalid range where startDate > endDate
    if (parsedStart && parsedEnd && parsedStart.getTime() > parsedEnd.getTime()) {
      return { filter: null, error: 'Start date cannot be after end date.' };
    }

    if (parsedStart) {
      dateRange.$gte = parsedStart;
    }
    if (parsedEnd) {
      dateRange.$lte = parsedEnd;
    }

    if (Object.keys(dateRange).length > 0) {
      andConditions.push({ [targetDateField]: dateRange });
    }
  }

  // 7. Follow-Up Filtering
  if (followUp && typeof followUp === 'string' && followUp.toUpperCase() !== 'ALL') {
    const normFollowUp = followUp.toUpperCase();
    const now = new Date();
    const maxTimeMS = 5000;
    const tzOffsetMinutes = parseInt(tzOffset as string, 10) || 0;
    const activeStatuses = ['PENDING', 'IN_PROGRESS', 'SNOOZED'];

    if (normFollowUp === 'OVERDUE') {
      const overdueIds = await FollowUp.find({
        tenantId,
        status: { $in: activeStatuses },
        dueAt: { $exists: true, $type: 'date', $lt: now },
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $in: overdueIds } });
    } else if (normFollowUp === 'DUE_TODAY') {
      const localNow = new Date(now.getTime() - tzOffsetMinutes * 60 * 1000);
      const startOfDayUTC = new Date(
        Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate(), 0, 0, 0, 0) +
          tzOffsetMinutes * 60 * 1000
      );
      const endOfDayUTC = new Date(
        Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate(), 23, 59, 59, 999) +
          tzOffsetMinutes * 60 * 1000
      );
      const dueTodayIds = await FollowUp.find({
        tenantId,
        status: { $in: activeStatuses },
        dueAt: { $exists: true, $type: 'date', $gte: startOfDayUTC, $lte: endOfDayUTC },
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $in: dueTodayIds } });
    } else if (normFollowUp === 'DUE_TOMORROW') {
      const localNow = new Date(now.getTime() - tzOffsetMinutes * 60 * 1000);
      const localTomorrow = new Date(localNow.getTime() + 24 * 60 * 60 * 1000);
      const startOfTomorrowUTC = new Date(
        Date.UTC(localTomorrow.getUTCFullYear(), localTomorrow.getUTCMonth(), localTomorrow.getUTCDate(), 0, 0, 0, 0) +
          tzOffsetMinutes * 60 * 1000
      );
      const endOfTomorrowUTC = new Date(
        Date.UTC(localTomorrow.getUTCFullYear(), localTomorrow.getUTCMonth(), localTomorrow.getUTCDate(), 23, 59, 59, 999) +
          tzOffsetMinutes * 60 * 1000
      );
      const dueTomorrowIds = await FollowUp.find({
        tenantId,
        status: { $in: activeStatuses },
        dueAt: { $exists: true, $type: 'date', $gte: startOfTomorrowUTC, $lte: endOfTomorrowUTC },
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $in: dueTomorrowIds } });
    } else if (normFollowUp === 'THIS_WEEK') {
      const localNow = new Date(now.getTime() - tzOffsetMinutes * 60 * 1000);
      const dayOfWeek = localNow.getUTCDay();
      const diffToMonday = (dayOfWeek + 6) % 7;
      const startOfWeekUTC = new Date(
        Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() - diffToMonday, 0, 0, 0, 0) +
          tzOffsetMinutes * 60 * 1000
      );
      const endOfWeekUTC = new Date(startOfWeekUTC.getTime() + 7 * 24 * 60 * 60 * 1000 - 1);
      const thisWeekIds = await FollowUp.find({
        tenantId,
        status: { $in: activeStatuses },
        dueAt: { $exists: true, $type: 'date', $gte: startOfWeekUTC, $lte: endOfWeekUTC },
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $in: thisWeekIds } });
    } else if (normFollowUp === 'NO_FOLLOWUP' || normFollowUp === 'NONE') {
      const activeIds = await FollowUp.find({
        tenantId,
        status: { $in: activeStatuses },
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $nin: activeIds } });
    } else if (normFollowUp === 'COMPLETED') {
      const completedIds = await FollowUp.find({
        tenantId,
        status: 'COMPLETED',
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $in: completedIds } });
    } else if (normFollowUp === 'SCHEDULED') {
      const scheduledIds = await FollowUp.find({
        tenantId,
        status: { $in: activeStatuses },
        dueAt: { $exists: true, $type: 'date', $gte: now },
      })
        .maxTimeMS(maxTimeMS)
        .distinct('contactId');
      andConditions.push({ _id: { $in: scheduledIds } });
    }
  }

  // 8. Assigned Agent Filtering
  if (assignedAgentId && typeof assignedAgentId === 'string' && assignedAgentId.toUpperCase() !== 'ALL') {
    if (assignedAgentId === 'UNASSIGNED') {
      andConditions.push({ $or: [{ assignedAgentId: null }, { assignedAgentId: { $exists: false } }] });
    } else if (Types.ObjectId.isValid(assignedAgentId)) {
      andConditions.push({ assignedAgentId: new Types.ObjectId(assignedAgentId) });
    }
  }

  // 9. Search Filtering (Name, Email, Phone - numeric and text)
  if (search && typeof search === 'string' && search.trim()) {
    const cleanSearch = search.trim();
    const escaped = cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const numericOnly = cleanSearch.replace(/[^\d]/g, '');

    const searchConditions: any[] = [
      { name: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
    ];

    if (numericOnly.length > 0) {
      searchConditions.push({ phone: { $regex: numericOnly } });
    }
    if (escaped) {
      searchConditions.push({ phone: { $regex: escaped, $options: 'i' } });
    }

    andConditions.push({ $or: searchConditions });
  }

  const finalFilter = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };
  return { filter: finalFilter };
};

/**
 * GET /api/contacts
 * Lists contacts for the authenticated tenant with pagination, search, and stage/status filtering.
 */
export const listContacts = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);

    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limitParam = req.query.limit as string;
    const isAllRows = limitParam === 'all' || limitParam === 'ALL' || limitParam === '-1';
    const limit = isAllRows ? 5000 : Math.min(5000, Math.max(1, parseInt(limitParam, 10) || 100));
    const skip = (page - 1) * limit;

    const { filter, error: filterError } = await buildContactQueryFilter(tenantId, req.query);
    if (filterError) {
      res.status(400).json({ success: false, error: filterError });
      return;
    }

    const [contacts, total] = await Promise.all([
      Contact.find(filter)
        .populate('assignedAgentId', 'displayName email role status')
        .sort({ lastActivityAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Contact.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      contacts,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    });
  } catch (error: any) {
    logger.error('❌ [ContactController] listContacts error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/contacts
 * Creates a new contact with canonical phone normalization, stage assignment, and consent auditing.
 */
export const createContact = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      name,
      phone,
      email,
      stage,
      status,
      expectedBusiness,
      customFields,
      tags,
      marketingConsent,
      utilityConsent,
      consentSource,
      consentProof,
    } = req.body;

    if (!phone || typeof phone !== 'string') {
      res.status(400).json({ success: false, error: 'Phone number is required' });
      return;
    }

    const normalizedPhone = phone.replace(/[^\d]/g, '');
    if (normalizedPhone.length < 7 || normalizedPhone.length > 15) {
      res.status(400).json({ success: false, error: 'Phone number must contain between 7 and 15 digits' });
      return;
    }

    // Enforce tenant-scoped unique phone constraint
    const existing = await Contact.findOne({ tenantId, phone: normalizedPhone });
    if (existing) {
      res.status(409).json({
        success: false,
        error: `A contact with phone number +${normalizedPhone} already exists in this workspace.`,
        contactId: existing._id,
      });
      return;
    }

    // Validate email format if supplied
    let validatedEmail: string | undefined;
    if (email !== undefined && email !== null && String(email).trim()) {
      const trimmedEmail = String(email).trim().toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(trimmedEmail)) {
        res.status(400).json({ success: false, error: 'Please enter a valid email address.' });
        return;
      }
      validatedEmail = trimmedEmail;
    }

    // Validate expectedBusiness if supplied
    let parsedExpectedBusiness: number | undefined;
    if (expectedBusiness !== undefined && expectedBusiness !== null && expectedBusiness !== '') {
      const num = Number(expectedBusiness);
      if (isNaN(num) || num < 0) {
        res.status(400).json({
          success: false,
          error: 'Expected business must be a non-negative number.',
        });
        return;
      }
      parsedExpectedBusiness = num;
    }

    // Validate customFields if supplied
    let validatedCustomFields: Record<string, string> | undefined;
    if (customFields !== undefined && customFields !== null) {
      if (typeof customFields !== 'object' || Array.isArray(customFields)) {
        res.status(400).json({
          success: false,
          error: 'Custom fields must be a key-value object.',
        });
        return;
      }
      for (const [key] of Object.entries(customFields)) {
        if (key.includes('$') || key.includes('.')) {
          res.status(400).json({
            success: false,
            error: `Custom field name "${key}" cannot contain "$" or "." characters.`,
          });
          return;
        }
      }
      validatedCustomFields = customFields;
    }

    const contactStage: ContactStage = VALID_STAGES.includes(stage) ? stage : 'NEW_LEAD';
    const tagList = Array.isArray(tags) ? tags.map((t: any) => String(t).trim().toLowerCase()).filter(Boolean) : [];

    const isOptedOut = status === 'OPTED_OUT';
    const contactStatus = status ? String(status).trim() : (isOptedOut ? 'OPTED_OUT' : 'ACTIVE');

    const source = consentSource ? String(consentSource).trim() : 'MANUAL_CRM';
    const proof = consentProof ? String(consentProof).trim() : 'Agent manual entry via CRM';

    const consentHistory: IConsentHistoryEvent[] = [];
    if (marketingConsent) {
      consentHistory.push({
        type: 'OPT_IN',
        source,
        timestamp: new Date(),
        proof,
        previousOptedOutState: false,
        newOptedOutState: false,
      });
    }

    const contact = await Contact.create({
      tenantId,
      phone: normalizedPhone,
      name: name ? String(name).trim() : undefined,
      email: validatedEmail,
      stage: contactStage,
      status: contactStatus,
      expectedBusiness: parsedExpectedBusiness !== undefined ? parsedExpectedBusiness : 0,
      customFields: validatedCustomFields,
      tags: tagList,
      consent: {
        source,
        timestamp: new Date(),
        proof,
      },
      consentHistory,
      optedOut: isOptedOut,
      marketingConsent: Boolean(marketingConsent),
      utilityConsent: Boolean(utilityConsent),
      authenticationConsent: false,
      lastActivityAt: new Date(),
    });

    logger.info('👤 [ContactController] CONTACT_CREATED', {
      tenantId: String(tenantId),
      contactId: String(contact._id),
      phone: normalizedPhone,
    });

    res.status(201).json({ success: true, contact });
  } catch (error: any) {
    logger.error('❌ [ContactController] createContact error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/contacts/:contactId
 * Retrieves a single contact by ID with tenant isolation.
 */
export const getContact = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const contact = await Contact.findOne({ _id: contactId, tenantId });
    if (!contact) {
      res.status(404).json({ success: false, error: 'Contact not found' });
      return;
    }

    res.status(200).json({ success: true, contact });
  } catch (error: any) {
    logger.error('❌ [ContactController] getContact error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * PUT /api/contacts/:contactId
 * Updates contact properties with tenant isolation and strict consent compliance transitions.
 */
export const updateContact = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { contactId } = req.params;
    const {
      name,
      phone,
      email,
      stage,
      status,
      expectedBusiness,
      customFields,
      tags,
      assignedAgentId,
      optedOut,
      marketingConsent,
      optOutReason,
      reOptInProof,
    } = req.body;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const contact = await Contact.findOne({ _id: contactId, tenantId });
    if (!contact) {
      res.status(404).json({ success: false, error: 'Contact not found' });
      return;
    }

    if (name !== undefined) contact.name = name ? String(name).trim() : undefined;

    if (phone !== undefined) {
      if (typeof phone !== 'string') {
        res.status(400).json({ success: false, error: 'Phone number must be a string' });
        return;
      }
      const normalized = phone.replace(/[^\d]/g, '');
      if (normalized.length < 7 || normalized.length > 15) {
        res.status(400).json({ success: false, error: 'Phone number must contain between 7 and 15 digits' });
        return;
      }
      if (normalized !== contact.phone) {
        const conflict = await Contact.findOne({
          tenantId,
          phone: normalized,
          _id: { $ne: contact._id },
        });
        if (conflict) {
          res.status(409).json({
            success: false,
            error: `A contact with phone number +${normalized} already exists in this workspace.`,
            contactId: conflict._id,
          });
          return;
        }
        contact.phone = normalized;
      }
    }

    if (email !== undefined) contact.email = email ? String(email).trim().toLowerCase() : undefined;

    if (expectedBusiness !== undefined) {
      const num = Number(expectedBusiness);
      if (isNaN(num) || num < 0) {
        res.status(400).json({
          success: false,
          error: 'Expected business must be a non-negative number.',
        });
        return;
      }
      contact.expectedBusiness = num;
    }

    if (customFields !== undefined) {
      if (typeof customFields !== 'object' || customFields === null || Array.isArray(customFields)) {
        res.status(400).json({
          success: false,
          error: 'Custom fields must be a key-value object.',
        });
        return;
      }
      const sanitized: Record<string, string> = {};
      for (const [key, val] of Object.entries(customFields)) {
        const trimmedKey = String(key).trim();
        if (!trimmedKey) continue;
        if (trimmedKey.includes('$') || trimmedKey.includes('.')) {
          res.status(400).json({
            success: false,
            error: `Custom field name "${trimmedKey}" cannot contain '$' or '.' characters.`,
          });
          return;
        }
        sanitized[trimmedKey] = val !== undefined && val !== null ? String(val).trim() : '';
      }
      contact.customFields = sanitized;
      contact.markModified('customFields');
    }

    if (status !== undefined) {
      const trimmedStatus = String(status).trim().toUpperCase();
      if (trimmedStatus === 'OPTED_OUT' && !contact.optedOut) {
        contact.optedOut = true;
        contact.optedOutAt = new Date();
        contact.optOutSource = 'MANUAL_CRM';
        contact.optOutProof = optOutReason || 'Customer marked opted out via Edit Lead';
        contact.marketingConsent = false;
        contact.consentHistory = contact.consentHistory || [];
        contact.consentHistory.push({
          type: 'OPT_OUT',
          source: 'MANUAL_CRM',
          timestamp: new Date(),
          proof: contact.optOutProof,
          previousOptedOutState: false,
          newOptedOutState: true,
        });
      } else if (trimmedStatus === 'ACTIVE' && contact.optedOut) {
        contact.optedOut = false;
        contact.reOptInAt = new Date();
        contact.reOptInSource = 'MANUAL_CRM';
        contact.reOptInProof = reOptInProof || 'Customer marked active via Edit Lead';
        contact.marketingConsent = true;
        contact.consentHistory = contact.consentHistory || [];
        contact.consentHistory.push({
          type: 'RE_OPT_IN',
          source: 'MANUAL_CRM',
          timestamp: new Date(),
          proof: contact.reOptInProof,
          previousOptedOutState: true,
          newOptedOutState: false,
        });
      }
      contact.status = trimmedStatus;
    }

    if (stage !== undefined) {
      if (!VALID_STAGES.includes(stage as ContactStage)) {
        res.status(400).json({
          success: false,
          error: `Invalid stage: "${stage}". Supported stages are: ${VALID_STAGES.join(', ')}`,
        });
        return;
      }
      contact.stage = stage as ContactStage;
    }

    if (tags !== undefined) {
      if (!Array.isArray(tags)) {
        res.status(400).json({ success: false, error: 'Tags must be an array of strings' });
        return;
      }
      if (tags.length > 50) {
        res.status(400).json({ success: false, error: 'Contact cannot have more than 50 tags' });
        return;
      }
      const seen = new Set<string>();
      const sanitizedTags: string[] = [];
      for (const rawTag of tags) {
        if (typeof rawTag !== 'string') {
          res.status(400).json({ success: false, error: 'Each tag must be a string' });
          return;
        }
        const trimmed = rawTag.trim();
        if (!trimmed) continue;
        if (trimmed.length > 50) {
          res.status(400).json({
            success: false,
            error: `Tag "${trimmed}" exceeds maximum allowed length of 50 characters`,
          });
          return;
        }
        const lower = trimmed.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          sanitizedTags.push(lower);
        }
      }
      contact.tags = sanitizedTags;
    }

    if (assignedAgentId !== undefined) {
      contact.assignedAgentId = assignedAgentId && Types.ObjectId.isValid(assignedAgentId)
        ? new Types.ObjectId(assignedAgentId)
        : null;
    }

    // Compliance state machine handling:
    if (optedOut === true && !contact.optedOut) {
      contact.optedOut = true;
      contact.optedOutAt = new Date();
      contact.optOutSource = 'MANUAL_CRM';
      contact.optOutProof = optOutReason || 'Customer requested opt-out via agent';
      contact.marketingConsent = false;
      contact.consentHistory = contact.consentHistory || [];
      contact.consentHistory.push({
        type: 'OPT_OUT',
        source: 'MANUAL_CRM',
        timestamp: new Date(),
        proof: contact.optOutProof,
        previousOptedOutState: false,
        newOptedOutState: true,
      });
    } else if (optedOut === false && contact.optedOut) {
      contact.optedOut = false;
      contact.reOptInAt = new Date();
      contact.reOptInSource = 'MANUAL_CRM';
      contact.reOptInProof = reOptInProof || 'Customer explicitly re-subscribed via agent';
      contact.marketingConsent = true;
      contact.consentHistory = contact.consentHistory || [];
      contact.consentHistory.push({
        type: 'RE_OPT_IN',
        source: 'MANUAL_CRM',
        timestamp: new Date(),
        proof: contact.reOptInProof,
        previousOptedOutState: true,
        newOptedOutState: false,
      });
    } else if (marketingConsent !== undefined && !contact.optedOut) {
      contact.marketingConsent = Boolean(marketingConsent);
    }

    contact.lastActivityAt = new Date();
    await contact.save();

    logger.info('👤 [ContactController] CONTACT_UPDATED', {
      tenantId: String(tenantId),
      contactId: String(contact._id),
      stage: contact.stage,
      optedOut: contact.optedOut,
    });

    inboxEventsService.emitToTenant(tenantId, 'contact.updated', {
      contactId: String(contact._id),
      stage: contact.stage,
      tags: contact.tags,
      contact: contact.toObject ? contact.toObject() : contact,
    });

    res.status(200).json({ success: true, contact });
  } catch (error: any) {
    logger.error('❌ [ContactController] updateContact error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/contacts/:contactId/follow-ups
 * Lists follow-ups strictly scoped to the route-validated contact and tenant.
 */
export const listContactFollowUps = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const contact = await Contact.findOne({ _id: contactId, tenantId });
    if (!contact) {
      res.status(404).json({ success: false, error: 'Contact not found' });
      return;
    }

    const { page, limit, filter, status, priority, type, assignedAgentId, search, sortBy, sortOrder } = req.query;

    const result = await followUpService.listFollowUps(tenantId, {
      page: page ? parseInt(page as string, 10) : undefined,
      limit: limit ? parseInt(limit as string, 10) : undefined,
      filter: filter as any,
      status: status as any,
      priority: priority as any,
      type: type as any,
      assignedAgentId: assignedAgentId as string,
      contactId: String(contact._id),
      search: search as string,
      sortBy: sortBy as string,
      sortOrder: sortOrder as any,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    logger.error('Failed to list contact follow-ups:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/contacts/:contactId/follow-ups
 * Creates a follow-up strictly associating it with the route-validated contact.
 */
export const createContactFollowUp = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const contact = await Contact.findOne({ _id: contactId, tenantId });
    if (!contact) {
      res.status(404).json({ success: false, error: 'Contact not found' });
      return;
    }

    const {
      title,
      description,
      dueAt,
      priority,
      type,
      conversationId,
      assignedAgentId,
      campaignId,
      responseId,
      idempotencyKey,
      metadata,
    } = req.body;

    if (!title || !dueAt) {
      res.status(400).json({
        success: false,
        error: 'title and dueAt are required fields',
      });
      return;
    }

    const headerKey = req.headers['idempotency-key'] as string | undefined;
    const effectiveIdempotencyKey = (idempotencyKey || headerKey) as string | undefined;

    // Derive contact association strictly from route
    const followUp = await followUpService.createFollowUp({
      tenantId,
      contactId: contact._id,
      conversationId,
      assignedAgentId,
      campaignId,
      responseId,
      title,
      description,
      dueAt,
      priority,
      type,
      idempotencyKey: effectiveIdempotencyKey ? String(effectiveIdempotencyKey).trim() : undefined,
      metadata,
    });

    res.status(201).json({ success: true, followUp });
  } catch (err: any) {
    logger.error('Failed to create contact follow-up:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/contacts/duplicates
 * Reports duplicate contact groups grouped by canonical phone number within the tenant.
 * Non-destructive: detects and reports without auto-merging or deleting.
 */
export const getDuplicateContacts = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : 50;
    const offset = req.query.offset ? parseInt(req.query.offset as string, 10) : 0;

    const report = await contactDeduplicationService.findDuplicateContacts(tenantId, { limit, offset });

    logger.info('📋 [ContactAudit] CONTACT_DUPLICATE_REPORTED', {
      tenantId: String(tenantId),
      duplicateGroups: report.totalDuplicateGroups,
    });

    res.status(200).json({
      success: true,
      totalDuplicateGroups: report.totalDuplicateGroups,
      totalDuplicateContacts: report.totalDuplicateContacts,
      groups: report.groups,
    });
  } catch (error: any) {
    logger.error('❌ [ContactController] getDuplicateContacts error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/contacts/tags
 * Aggregates all unique contact tags and their contact counts for the authenticated tenant.
 */
export const getContactTags = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const [tagCounts, totalContacts] = await Promise.all([
      Contact.aggregate([
        { $match: { tenantId } },
        { $unwind: '$tags' },
        { $group: { _id: '$tags', count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
      ]),
      Contact.countDocuments({ tenantId }),
    ]);

    const tags = tagCounts.map((t) => ({ name: t._id, count: t.count }));
    res.status(200).json({ success: true, tags, totalContacts });
  } catch (error: any) {
    logger.error('❌ [ContactController] getContactTags error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * DELETE /api/contacts/:contactId
 * Deletes a single contact strictly scoped to the authenticated tenant.
 */
export const deleteContact = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { contactId } = req.params;

    if (!Types.ObjectId.isValid(contactId)) {
      res.status(400).json({ success: false, error: 'Invalid contact ID format' });
      return;
    }

    const deleted = await Contact.findOneAndDelete({ _id: contactId, tenantId });
    if (!deleted) {
      res.status(404).json({ success: false, error: 'Contact not found' });
      return;
    }

    logger.info('🗑️ [ContactController] CONTACT_DELETED', {
      tenantId: String(tenantId),
      contactId,
    });

    inboxEventsService.emitToTenant(tenantId, 'contact.deleted', { contactId });

    res.status(200).json({ success: true, message: 'Contact deleted successfully' });
  } catch (error: any) {
    logger.error('❌ [ContactController] deleteContact error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/contacts/bulk
 * Executes bulk operations (addTags, removeTags, updateStage, assignAgent, delete)
 * strictly scoped to the authenticated tenant.
 */
export const bulkContactsOperation = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { action, contactIds, payload, selectAllMatching, filter } = req.body;

    let baseFilter: any;

    if (selectAllMatching === true) {
      const { filter: builtFilter, error: filterErr } = await buildContactQueryFilter(
        tenantId,
        filter || {}
      );
      if (filterErr) {
        res.status(400).json({ success: false, error: filterErr });
        return;
      }
      baseFilter = builtFilter;
    } else {
      if (!Array.isArray(contactIds) || contactIds.length === 0) {
        res.status(400).json({ success: false, error: 'contactIds array is required' });
        return;
      }

      const validIds = contactIds
        .filter((id) => Types.ObjectId.isValid(id))
        .map((id) => new Types.ObjectId(id));

      if (validIds.length === 0) {
        res.status(400).json({ success: false, error: 'No valid contact IDs provided' });
        return;
      }

      baseFilter = { _id: { $in: validIds }, tenantId };
    }

    let modifiedCount = 0;

    switch (action) {
      case 'addTags': {
        const rawTags = Array.isArray(payload?.tags) ? payload.tags : [payload?.tag];
        const tags = rawTags
          .map((t: any) => String(t).trim().toLowerCase())
          .filter(Boolean);
        if (tags.length === 0) {
          res.status(400).json({ success: false, error: 'At least one tag is required' });
          return;
        }
        const result = await Contact.updateMany(baseFilter, {
          $addToSet: { tags: { $each: tags } },
          $set: { lastActivityAt: new Date() },
        });
        modifiedCount = result.modifiedCount;
        break;
      }
      case 'removeTags': {
        const rawTags = Array.isArray(payload?.tags) ? payload.tags : [payload?.tag];
        const tags = rawTags
          .map((t: any) => String(t).trim().toLowerCase())
          .filter(Boolean);
        if (tags.length === 0) {
          res.status(400).json({ success: false, error: 'At least one tag is required' });
          return;
        }
        const result = await Contact.updateMany(baseFilter, {
          $pullAll: { tags },
          $set: { lastActivityAt: new Date() },
        });
        modifiedCount = result.modifiedCount;
        break;
      }
      case 'updateStage': {
        const stage = payload?.stage;
        if (!VALID_STAGES.includes(stage)) {
          res.status(400).json({
            success: false,
            error: `Invalid stage: "${stage}". Supported stages are: ${VALID_STAGES.join(', ')}`,
          });
          return;
        }
        const result = await Contact.updateMany(baseFilter, {
          $set: { stage, lastActivityAt: new Date() },
        });
        modifiedCount = result.modifiedCount;
        break;
      }
      case 'assignAgent': {
        const agentId = payload?.assignedAgentId;
        const parsedAgentId =
          agentId && Types.ObjectId.isValid(agentId) ? new Types.ObjectId(agentId) : null;
        const result = await Contact.updateMany(baseFilter, {
          $set: { assignedAgentId: parsedAgentId, lastActivityAt: new Date() },
        });
        modifiedCount = result.modifiedCount;
        break;
      }
      case 'editField': {
        const fieldName = payload?.fieldName ? String(payload.fieldName).trim() : '';
        const value = payload?.value;
        if (!fieldName) {
          res.status(400).json({ success: false, error: 'fieldName is required for editField' });
          return;
        }

        const updateDoc: any = { lastActivityAt: new Date() };

        if (fieldName === 'expectedBusiness') {
          const num = Number(value);
          if (isNaN(num) || num < 0) {
            res.status(400).json({
              success: false,
              error: 'expectedBusiness must be a non-negative number',
            });
            return;
          }
          updateDoc.expectedBusiness = num;
        } else if (fieldName === 'stage') {
          if (!VALID_STAGES.includes(value)) {
            res.status(400).json({
              success: false,
              error: `Invalid stage: "${value}". Supported stages are: ${VALID_STAGES.join(', ')}`,
            });
            return;
          }
          updateDoc.stage = value;
        } else if (fieldName === 'status') {
          const norm = String(value).trim().toUpperCase();
          if (norm === 'OPTED_OUT') {
            updateDoc.status = 'OPTED_OUT';
            updateDoc.optedOut = true;
          } else if (norm === 'OPTED_IN' || norm === 'ACTIVE') {
            updateDoc.status = norm === 'ACTIVE' ? 'ACTIVE' : 'OPTED_IN';
            updateDoc.optedOut = false;
          } else {
            updateDoc.status = String(value).trim();
          }
        } else if (fieldName === 'assignedAgentId') {
          updateDoc.assignedAgentId =
            value && Types.ObjectId.isValid(value) ? new Types.ObjectId(value) : null;
        } else {
          // Custom field: validate key
          const cleanKey = fieldName.startsWith('customFields.')
            ? fieldName.replace('customFields.', '')
            : fieldName;
          if (cleanKey.includes('$') || cleanKey.includes('.')) {
            res.status(400).json({
              success: false,
              error: `Custom field name "${cleanKey}" cannot contain "$" or "." characters.`,
            });
            return;
          }
          updateDoc[`customFields.${cleanKey}`] =
            value !== undefined && value !== null ? String(value).trim() : '';
        }

        const result = await Contact.updateMany(baseFilter, { $set: updateDoc });
        modifiedCount = result.modifiedCount;
        break;
      }
      case 'delete': {
        const result = await Contact.deleteMany(baseFilter);
        modifiedCount = result.deletedCount;
        break;
      }
      default: {
        res.status(400).json({ success: false, error: `Unsupported bulk action: "${action}"` });
        return;
      }
    }

    logger.info('👥 [ContactController] BULK_OPERATION_COMPLETED', {
      tenantId: String(tenantId),
      action,
      count: modifiedCount,
    });

    res.status(200).json({ success: true, action, modifiedCount });
  } catch (error: any) {
    logger.error('❌ [ContactController] bulkContactsOperation error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/contacts/import
 * Imports contacts from uploaded CSV or Excel file.
 */
export const importContacts = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const file = req.file;

    if (!file) {
      res.status(400).json({ success: false, error: 'Please select a CSV or Excel file to import.' });
      return;
    }

    const originalname = file.originalname || '';
    const lowerName = originalname.toLowerCase();
    if (!lowerName.endsWith('.csv') && !lowerName.endsWith('.xlsx') && !lowerName.endsWith('.xls')) {
      res.status(400).json({
        success: false,
        error: 'Unsupported file format. Please upload a CSV (.csv) or Excel (.xlsx, .xls) file.',
      });
      return;
    }

    const rows = contactImportExportService.parseImportFile(file.buffer, originalname);
    if (rows.length === 0) {
      res.status(400).json({
        success: false,
        error: 'The uploaded file is empty or contains no readable rows.',
      });
      return;
    }

    const summary = await contactImportExportService.importContacts(tenantId, rows, {
      source: 'IMPORT_CRM',
    });

    res.status(200).json({
      success: true,
      message: `Import processed: ${summary.importedCount} added, ${summary.duplicateCount} duplicates, ${summary.invalidCount} invalid.`,
      summary,
    });
  } catch (error: any) {
    logger.error('❌ [ContactController] importContacts error:', error.message);
    res.status(400).json({ success: false, error: error.message || 'Import failed.' });
  }
};

/**
 * GET /api/contacts/import/template
 * Downloads pre-filled Excel or CSV contact template.
 */
export const downloadImportTemplate = async (req: Request, res: Response): Promise<void> => {
  try {
    extractTenantId(req);
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const template = contactImportExportService.generateTemplate(format);

    res.setHeader('Content-Type', template.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${template.filename}"`);
    res.setHeader('Content-Length', template.buffer.length);
    res.status(200).send(template.buffer);
  } catch (error: any) {
    logger.error('❌ [ContactController] downloadImportTemplate error:', error.message);
    res.status(400).json({ success: false, error: error.message || 'Failed to generate template.' });
  }
};

/**
 * GET /api/contacts/export
 * Exports workspace contacts to CSV respecting tenant isolation and active query filters.
 */
export const exportContactsCsv = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);

    // Selected contacts take precedence if provided
    let selectedIds: string[] | undefined;
    if (req.query.selectedIds) {
      selectedIds = Array.isArray(req.query.selectedIds)
        ? (req.query.selectedIds as string[])
        : String(req.query.selectedIds)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    }

    const { filter, error } = await buildContactQueryFilter(tenantId, req.query);
    if (error) {
      res.status(400).json({ success: false, error });
      return;
    }

    const result = await contactImportExportService.exportContactsCsv(
      tenantId,
      filter,
      selectedIds
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.status(200).send(result.csv);
  } catch (error: any) {
    logger.error('❌ [ContactController] exportContactsCsv error:', error.message);
    res.status(400).json({ success: false, error: error.message || 'Failed to export CSV.' });
  }
};

/**
 * POST /api/contacts/sync/google-csv
 * Imports contacts from Google Contacts CSV export file.
 */
export const importGoogleContactsCsv = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const file = req.file;

    if (!file) {
      res.status(400).json({ success: false, error: 'Please select a Google Contacts CSV file.' });
      return;
    }

    const csvContent = file.buffer.toString('utf-8');
    const summary = await googleContactsSyncService.importGoogleContactsCsv(tenantId, csvContent);

    res.status(200).json({
      success: true,
      message: `Google Contacts CSV import processed: ${summary.importedCount} added, ${summary.duplicateCount} duplicates, ${summary.invalidCount} invalid.`,
      summary,
    });
  } catch (error: any) {
    logger.error('❌ [ContactController] importGoogleContactsCsv error:', error.message);
    res.status(400).json({
      success: false,
      error: error.message || 'Google Contacts CSV import failed.',
    });
  }
};

/**
 * GET /api/contacts/sync/google/status
 * Returns Google Sync connection status for workspace.
 */
export const getGoogleSyncStatus = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const status = await googleContactsSyncService.getStatus(tenantId);
    res.status(200).json({ success: true, ...status });
  } catch (error: any) {
    logger.error('❌ [ContactController] getGoogleSyncStatus error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * GET /api/contacts/sync/google/auth-url
 * Returns Google OAuth authorization URL.
 */
export const getGoogleAuthUrl = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const result = googleContactsSyncService.getAuthUrl(tenantId);
    res.status(200).json({ success: true, ...result });
  } catch (error: any) {
    logger.error('❌ [ContactController] getGoogleAuthUrl error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};

/**
 * POST /api/contacts/sync/google/disconnect
 * Disconnects Google integration for workspace.
 */
export const disconnectGoogleSync = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const result = await googleContactsSyncService.disconnect(tenantId);
    res.status(200).json(result);
  } catch (error: any) {
    logger.error('❌ [ContactController] disconnectGoogleSync error:', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
};


