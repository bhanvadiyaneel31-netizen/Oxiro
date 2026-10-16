import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { inboxService } from '../services/inbox/inbox.service';
import { assignmentService } from '../services/inbox/assignment.service';
import { conversationNoteService } from '../services/inbox/conversationNote.service';
import { cannedResponseService } from '../services/inbox/cannedResponse.service';
import { inboxEventsService } from '../services/inbox/inboxEvents.service';
import { Agent, AgentRole, AgentStatus } from '../models/Agent';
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
    const { status, assignmentStatus, assignedAgentId, unreadOnly, cursor, limit } = req.query;

    const result = await inboxService.listConversations(tenantId, {
      status: status as any,
      assignmentStatus: assignmentStatus as any,
      assignedAgentId: assignedAgentId as string,
      unreadOnly: unreadOnly === 'true',
      cursor: cursor as string,
      limit: limit ? parseInt(limit as string, 10) : undefined,
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    logger.error('Failed to list conversations:', err);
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
 * POST /api/inbox/conversations/:id/send
 */
export const sendHumanMessage = async (req: Request, res: Response): Promise<void> => {
  try {
    const tenantId = extractTenantId(req);
    const { id } = req.params;
    const agentId =
      (req.headers['x-agent-id'] as string) ||
      req.body.agentId ||
      (req.headers['x-user-id'] as string);

    if (!agentId) {
      res.status(400).json({ success: false, error: 'agentId or x-agent-id header is required' });
      return;
    }

    const result = await inboxService.sendHumanMessage(tenantId, id, agentId, req.body);
    res.status(200).json(result);

  } catch (err: any) {
    logger.error('Failed to send human message:', err);
    res.status(400).json({
      success: false,
      error: err.message,
      rule: err.rule,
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

    if (!agentId) {
      res.status(400).json({ success: false, error: 'agentId is required' });
      return;
    }

    const conversation = await assignmentService.assignManually(tenantId, id, agentId);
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
    const { id } = req.params;

    const conversation = await inboxService.markConversationRead(tenantId, id);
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
    const authorId =
      (req.headers['x-agent-id'] as string) ||
      req.body.authorId ||
      (req.headers['x-user-id'] as string);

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
    res.status(201).json({ success: true, cannedResponse: response });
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
    res.status(200).json({ success: true, cannedResponses: responses });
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
    res.status(200).json({ success: true, cannedResponse: updated });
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
