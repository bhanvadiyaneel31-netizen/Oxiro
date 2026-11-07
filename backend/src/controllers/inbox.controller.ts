import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { inboxService } from '../services/inbox/inbox.service';
import { assignmentService } from '../services/inbox/assignment.service';
import { conversationNoteService } from '../services/inbox/conversationNote.service';
import { cannedResponseService } from '../services/inbox/cannedResponse.service';
import { inboxEventsService } from '../services/inbox/inboxEvents.service';
import fs from 'fs';
import { Agent, AgentRole, AgentStatus } from '../models/Agent';
import { User } from '../models/User';
import { logger } from '../utils/logger';

/**
 * Extracts and strictly validates tenantId from request context (headers, query, or body).
 */
export function extractTenantId(req: Request): Types.ObjectId {
  const authTenantId = (req as any).tenantId;
  if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
    throw new Error('Authentication required: verified tenantId not found on request context');
  }

  return new Types.ObjectId(authTenantId);
}

/**
 * GET /api/inbox/conversations
 */
export const listConversations = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const {
      status,
      operationalStatus,
      assignmentStatus,
      assignedAgentId,
      agent,
      stage,
      tags,
      campaignId,
      search,
      unreadOnly,
      cursor,
      limit,
      sortBy,
      sortOrder,
    } = req.query;

    const user = (req as any).user;
    const currentUserId = user ? String(user.id || user._id) : undefined;

    // Production endpoint strictly calculates operational status using trusted server time.
    // Client-supplied 'now' query parameters are intentionally omitted and never forwarded.
    const result = await inboxService.listConversations(tenantId, {
      status: status as any,
      operationalStatus: operationalStatus as any,
      assignmentStatus: assignmentStatus as any,
      assignedAgentId: assignedAgentId as string,
      agent: agent as string,
      stage: stage as string,
      tags: tags as any,
      campaignId: campaignId as string,
      search: search as string,
      unreadOnly: unreadOnly === 'true',
      cursor: cursor as string,
      limit: limit ? parseInt(limit as string, 10) : undefined,
      sortBy: sortBy as any,
      sortOrder: sortOrder as any,
      currentUserId,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (err.name === 'MongoServerError' && err.code === 50) {
      logger.warn('Search query exceeded database execution time limit:', err.message);
      res.status(504).json({
        success: false,
        error: 'Search query exceeded execution time limit. Please refine your search term.',
      });
      return;
    }
    logger.error('Failed to list conversations:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/filter-options
 */
export const getFilterOptions = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const options = await inboxService.getFilterOptions(tenantId);
    res.status(200).json({ success: true, ...options });
  } catch (err: any) {
    logger.error('Failed to get filter options:', err);
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/conversations/:id
 */
export const getConversation = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const conversation = await inboxService.getConversation(tenantId, id);
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(404).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/conversations/:id/messages
 */
export const listMessages = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { cursor, limit } = req.query;

    const result = await inboxService.listMessages(tenantId, id, {
      cursor: cursor as string,
      limit: limit ? parseInt(limit as string, 10) : undefined,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/conversations/:id/eligible-templates
 * GET /api/inbox/templates/eligible
 * Returns messaging window status and eligible approved templates for a conversation/tenant.
 */
export const getEligibleTemplates = async (req: Request, res: Response): Promise<void> => {
  try {
    const authTenantId = (req as any).tenantId;
    if (!authTenantId || !Types.ObjectId.isValid(authTenantId)) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified tenantId not found on request context',
      });
      return;
    }
    const tenantId = new Types.ObjectId(authTenantId);
    const { id } = req.params;

    const result = await inboxService.getEligibleTemplates(tenantId, id);
    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/send
 */
export const sendHumanMessage = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    // STRICT IDENTITY DERIVATION: Derive sending actor exclusively from authenticated session (req.user).
    // Never trust client-supplied agentId, x-agent-id, or x-user-id headers/body parameters.
    const user = (req as any).user;
    if (!user || !user.id) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified user context not found',
      });
      return;
    }

    // Resolve authenticated user to their active tenant-scoped Agent profile
    const agent = await assignmentService.resolveAgentForUser(tenantId, user.id, user.email);
    if (!agent) {
      res.status(403).json({
        success: false,
        error: 'Authenticated user has no active agent profile in this workspace',
      });
      return;
    }

    const result = await inboxService.sendHumanMessage(tenantId, id, agent._id, req.body);
    res.status(200).json(result);

  } catch (err: any) {
    logger.error('Failed to send human message:', err);
    const statusCode = err.statusCode === 409 ? 409 : 400;
    res.status(statusCode).json({
      success: false,
      error: err.message,
      rule: err.rule,
      code: err.code,
    });
  }
};

/**
 * POST /api/inbox/conversations/:id/media
 * Uploads and dispatches a media message from an authorized agent.
 */
export const sendMediaMessage = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    // STRICT IDENTITY DERIVATION: Derive sending actor exclusively from authenticated session (req.user).
    const user = (req as any).user;
    if (!user || !user.id) {
      res.status(401).json({
        success: false,
        error: 'Authentication required: verified user context not found',
      });
      return;
    }

    // Resolve authenticated user to their active tenant-scoped Agent profile
    const agent = await assignmentService.resolveAgentForUser(tenantId, user.id, user.email);
    if (!agent) {
      res.status(403).json({
        success: false,
        error: 'Authenticated user has no active agent profile in this workspace',
      });
      return;
    }

    if (!req.file || (!req.file.buffer && !req.file.path)) {
      res.status(400).json({
        success: false,
        error: 'File attachment is required',
        code: 'MISSING_FILE',
      });
      return;
    }

    const tempFilePath = req.file.path;
    const cleanupTempFile = async () => {
      if (tempFilePath) {
        try {
          await fs.promises.unlink(tempFilePath);
        } catch {
          // Ignore already removed or nonexistent
        }
      }
    };

    // Guarantee cleanup on client abort/disconnect
    if (typeof req.on === 'function') {
      req.on('close', () => {
        if (!res.writableEnded) {
          cleanupTempFile();
        }
      });
    }

    const { caption, idempotencyKey, type, replyToMessageId } = req.body;
    const headerIdempotencyKey = req.headers['idempotency-key'] as string | undefined;

    try {
      const result = await inboxService.sendMediaMessage(tenantId, id, agent._id, {
        fileBuffer: req.file.buffer,
        filePath: req.file.path,
        fileSize: req.file.size,
        mimeType: req.file.mimetype,
        filename: req.file.originalname,
        caption,
        idempotencyKey: idempotencyKey || headerIdempotencyKey,
        type,
        replyToMessageId,
      });

      res.status(200).json(result);
    } finally {
      await cleanupTempFile();
    }
  } catch (err: any) {
    logger.error('Failed to send media message:', err);
    const statusCode = err.name === 'OutboundEligibilityError' ? 400 : (err.statusCode || 400);
    res.status(statusCode).json({
      success: false,
      error: err.message,
      rule: err.rule,
      code: err.code,
    });
  }
};

/**
 * GET /api/inbox/conversations/:id/messages/:messageId/media
 * Streams verified message media to authenticated tenant agents with strict response safety.
 */
export const streamMessageMedia = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id, messageId } = req.params;

    const streamResult = await inboxService.getMediaStream(tenantId, id, messageId);

    // Sanitize filename to prevent CRLF injection, quotes, path traversal, or control characters
    const rawFilename = streamResult.filename || 'attachment';
    const sanitizedFilename = rawFilename
      .replace(/[\r\n\0\x1f\x7f]/g, '') // Strip CRLF and control characters
      .replace(/["\\]/g, '_') // Strip quotes and backslashes
      .trim();

    const asciiFilename = (sanitizedFilename.replace(/[^\x20-\x7E]/g, '_') || 'attachment').trim();

    // Strict Content-Type handling: prevent HTML execution / XSS
    let safeContentType = streamResult.contentType;
    let dispositionType = 'inline';
    const dangerousMimes = [
      'text/html',
      'application/xhtml+xml',
      'image/svg+xml',
      'text/javascript',
      'application/javascript',
      'application/x-javascript',
    ];
    if (dangerousMimes.includes(safeContentType.toLowerCase().trim())) {
      safeContentType = 'application/octet-stream';
      dispositionType = 'attachment';
    }

    res.setHeader('Content-Type', safeContentType);
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(sanitizedFilename)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.status(200).send(streamResult.buffer);
  } catch (err: any) {
    logger.error('Failed to stream message media:', err);
    const statusCode = err.message?.includes('not found') ? 404 : 400;
    res.status(statusCode).json({
      success: false,
      error: err.message,
    });
  }
};

/**
 * POST /api/inbox/conversations/:id/assign
 */
export const assignConversation = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const { agentId } = req.body;
    const user = (req as any).user;

    let targetAgentOrUserId = agentId;
    if (!targetAgentOrUserId || targetAgentOrUserId === 'me') {
      if (!user || !user.id) {
        res.status(400).json({ success: false, error: 'agentId or authenticated user is required' });
        return;
      }
      targetAgentOrUserId = user.id;
    }

    const conversation = await assignmentService.assignManually(
      tenantId,
      id,
      targetAgentOrUserId,
      user?.email
    );
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/unassign
 */
export const unassignConversation = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const conversation = await assignmentService.unassignConversation(tenantId, id);
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/resolve
 */
export const resolveConversation = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const conversation = await inboxService.resolveConversation(tenantId, id);
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/reopen
 */
export const reopenConversation = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const conversation = await inboxService.reopenConversation(tenantId, id);
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/read
 */
export const markRead = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const user = (req as any).user;
    if (user && user.role && !['ADMIN', 'AGENT'].includes(user.role)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Action requires one of the following roles: ADMIN, AGENT',
      });
      return;
    }
    const { id } = req.params;

    if (!id || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid conversation identifier' });
      return;
    }

    const conversation = await inboxService.markConversationRead(tenantId, id);
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/unread
 */
export const markUnread = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const user = (req as any).user;
    if (user && user.role && !['ADMIN', 'AGENT'].includes(user.role)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Action requires one of the following roles: ADMIN, AGENT',
      });
      return;
    }
    const { id } = req.params;

    if (!id || !Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, error: 'Invalid conversation identifier' });
      return;
    }

    const conversation = await inboxService.markConversationUnread(tenantId, id);
    res.status(200).json({ success: true, conversation });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/conversations/:id/notes
 */
export const createNote = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const user = (req as any).user;
    let authorId: any = undefined;

    if (user && user.id) {
      const agent = await assignmentService.resolveAgentForUser(tenantId, user.id, user.email);
      if (agent) {
        authorId = agent._id;
      }
    }

    if (!authorId) {
      authorId = (req.headers['x-agent-id'] as string) || req.body.authorId || user?.id;
    }

    if (!authorId) {
      res.status(400).json({ success: false, error: 'authorId is required' });
      return;
    }

    const note = await conversationNoteService.createNote(tenantId, id, authorId, req.body.body);
    res.status(201).json({ success: true, note });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/conversations/:id/notes
 */
export const listNotes = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;

    const notes = await conversationNoteService.listNotes(tenantId, id);
    res.status(200).json({ success: true, notes });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

const serializeCanned = (item: any) => {
  if (!item) return item;
  const obj = typeof item.toObject === 'function' ? item.toObject({ virtuals: true }) : { ...item };
  const name = obj.name || obj.title || '';
  return {
    ...obj,
    name,
    title: name,
  };
};

/**
 * POST /api/inbox/canned-responses
 */
export const createCannedResponse = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const createdBy = (req.headers['x-agent-id'] as string) || req.body.createdBy;

    const response = await cannedResponseService.createCannedResponse(tenantId, {
      ...req.body,
      createdBy,
    });
    res.status(201).json({ success: true, cannedResponse: serializeCanned(response) });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/canned-responses
 */
export const listCannedResponses = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const responses = await cannedResponseService.listCannedResponses(tenantId);
    res.status(200).json({ success: true, cannedResponses: responses.map(serializeCanned) });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * PUT /api/inbox/canned-responses/:id
 */
export const updateCannedResponse = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const updated = await cannedResponseService.updateCannedResponse(tenantId, id, req.body);
    res.status(200).json({ success: true, cannedResponse: serializeCanned(updated) });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * DELETE /api/inbox/canned-responses/:id
 */
export const deleteCannedResponse = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const deleted = await cannedResponseService.deleteCannedResponse(tenantId, id);
    res.status(200).json({ success: true, deleted });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/agents
 * Provisions an agent profile strictly scoped to the tenant (Admin only).
 */
export const createAgent = async (req: Request, res: Response): Promise<void> => {
  try {
    const user = (req as any).user;
    if (user && user.role !== 'ADMIN') {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Only ADMIN users can create agent profiles',
      });
      return;
    }

    const tenantId = extractTenantId(req);
    const { displayName, email, role, status, isOnline, maxOpenConversations, userId } = req.body;

    if (!displayName || typeof displayName !== 'string' || displayName.trim() === '') {
      res.status(400).json({
        success: false,
        error: 'displayName is required',
      });
      return;
    }

    const agentRole: AgentRole = role === 'ADMIN' ? 'ADMIN' : 'AGENT';
    const agentStatus: AgentStatus = status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
    const parsedConversations =
      typeof maxOpenConversations === 'number' && maxOpenConversations >= 1 && maxOpenConversations <= 100
        ? maxOpenConversations
        : 10;

    const agent = await Agent.create({
      tenantId,
      displayName: displayName.trim(),
      ...(email && typeof email === 'string' ? { email: email.trim().toLowerCase() } : {}),
      ...(userId ? { userId } : {}),
      role: agentRole,
      status: agentStatus,
      isOnline: isOnline === false ? false : true,
      maxOpenConversations: parsedConversations,
    });

    res.status(201).json({ success: true, agent });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/agents
 */
export const listAgents = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const agents = await Agent.find({ tenantId }).sort({ displayName: 1 });
    res.status(200).json({ success: true, agents });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/agents/me
 * Retrieves the active agent profile for the authenticated user, or indicates if activation is available.
 */
export const getMyAgentProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const user = (req as any).user;
    if (!user || !user.id) {
      res.status(401).json({ success: false, error: 'Unauthorized: verified user context not found' });
      return;
    }

    const agent = await assignmentService.resolveAgentForUser(tenantId, user.id, user.email);
    res.status(200).json({
      success: true,
      agent,
      canActivate: !agent && ['ADMIN', 'AGENT'].includes(user.role),
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/inbox/agents/me/activate
 * Explicit, authorized activation/repair of an agent profile for the authenticated workspace user.
 * Guarantees idempotency and strict tenant isolation.
 */
export const activateMyAgentProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const user = (req as any).user;
    if (!user || !user.id) {
      res.status(401).json({ success: false, error: 'Unauthorized: verified user context not found' });
      return;
    }

    if (!['ADMIN', 'AGENT'].includes(user.role)) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: Current user role cannot be activated as an agent',
      });
      return;
    }

    // Verify user is an active member in this tenant
    const activeUser = await User.findOne({
      _id: new Types.ObjectId(String(user.id)),
      tenantId: new Types.ObjectId(String(tenantId)),
      status: 'ACTIVE',
    });

    if (!activeUser) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: No active workspace membership found for this user and tenant',
      });
      return;
    }

    const agent = await assignmentService.ensureAgentProfileForUser({
      tenantId,
      userId: activeUser._id,
      displayName: activeUser.displayName,
      email: activeUser.email,
      role: activeUser.role,
      status: 'ACTIVE',
    });

    res.status(200).json({ success: true, agent });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/inbox/events (SSE Stream)
 */
export const subscribeEvents = (req: Request, res: Response): void => {
  try {
    const tenantId = extractTenantId(req);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const unsubscribe = inboxEventsService.subscribeTenant(tenantId, (event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });

    req.on('close', () => {
      unsubscribe();
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
};
