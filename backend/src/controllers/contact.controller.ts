import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Contact, ContactStage, IConsentHistoryEvent } from '../models/Contact';
import { contactDeduplicationService } from '../services/contact/contactDeduplication.service';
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
 * GET /api/contacts
 * Lists contacts for the authenticated tenant with pagination, search, and stage/status filtering.
 */
export const listContacts = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { search, stage, optedOut, marketingConsent, tag, tags, assignedAgentId } = req.query;
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string, 10) || 20));
    const skip = (page - 1) * limit;

    const filter: any = { tenantId };

    if (stage && VALID_STAGES.includes(stage as ContactStage)) {
      filter.stage = stage;
    }

    if (optedOut !== undefined) {
      filter.optedOut = optedOut === 'true';
    }

    if (marketingConsent !== undefined) {
      filter.marketingConsent = marketingConsent === 'true';
    }

    if (tag && typeof tag === 'string' && tag.trim()) {
      filter.tags = tag.trim().toLowerCase();
    } else if (tags) {
      const tagList = Array.isArray(tags)
        ? tags.map(t => String(t).trim().toLowerCase()).filter(Boolean)
        : String(tags).split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
      if (tagList.length > 0) {
        filter.tags = { $in: tagList };
      }
    }

    if (assignedAgentId && typeof assignedAgentId === 'string') {
      if (assignedAgentId === 'UNASSIGNED') {
        filter.$or = [{ assignedAgentId: null }, { assignedAgentId: { $exists: false } }];
      } else if (Types.ObjectId.isValid(assignedAgentId)) {
        filter.assignedAgentId = new Types.ObjectId(assignedAgentId);
      }
    }

    if (search && typeof search === 'string' && search.trim()) {
      const cleanSearch = search.trim();
      const escaped = cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const numericOnly = cleanSearch.replace(/[^\d]/g, '');

      const searchConditions: any[] = [
        { name: { $regex: escaped, $options: 'i' } },
        { email: { $regex: escaped, $options: 'i' } },
      ];

      if (numericOnly.length >= 3) {
        searchConditions.push({ phone: { $regex: numericOnly } });
      }

      filter.$or = searchConditions;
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
      totalPages: Math.ceil(total / limit),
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
    const { name, phone, email, stage, tags, marketingConsent, utilityConsent, consentSource, consentProof } = req.body;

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

    const contactStage: ContactStage = VALID_STAGES.includes(stage) ? stage : 'NEW_LEAD';
    const tagList = Array.isArray(tags) ? tags.map((t: any) => String(t).trim()).filter(Boolean) : [];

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
      email: email ? String(email).trim().toLowerCase() : undefined,
      stage: contactStage,
      tags: tagList,
      consent: {
        source,
        timestamp: new Date(),
        proof,
      },
      consentHistory,
      optedOut: false,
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
    const { action, contactIds, payload } = req.body;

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

    const baseFilter = { _id: { $in: validIds }, tenantId };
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

