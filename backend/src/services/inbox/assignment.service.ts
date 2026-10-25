import { Types } from 'mongoose';
import { Conversation, IConversation } from '../../models/Conversation';
import { Agent, IAgent } from '../../models/Agent';
import { Tenant } from '../../models/Tenant';
import { logger } from '../../utils/logger';
import { inboxEventsService } from './inboxEvents.service';

export interface AssignmentResult {
  assigned: boolean;
  agentId?: Types.ObjectId | null;
  agentName?: string;
  method?: 'MANUAL' | 'STICKY' | 'ROUND_ROBIN' | 'WORKLOAD';
  reason?: string;
}

export class AssignmentService {
  /**
   * Evaluates and assigns an inbound conversation according to the multi-tier policy:
   * 1. Existing Owner (keep active owner)
   * 2. Sticky Routing (prior agent within lookback window if active and has capacity)
   * 3. Workload Filtering (agents under maxOpenConversations)
   * 4. Round Robin Tie Breaker (oldest lastAutoAssignmentAt)
   */
  public async assignInboundConversation(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    contactId: string | Types.ObjectId
  ): Promise<AssignmentResult> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));
    const contactObjectId = new Types.ObjectId(String(contactId));

    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });

    if (!conversation) {
      throw new Error(`Conversation ${conversationId} not found for tenant ${tenantId}`);
    }

    // ─── 1. Existing Active Owner ──────────────────────────────────────────────
    // Ongoing OPEN conversations preserve their active owner without re-evaluating capacity/sticky
    const wasClosed = conversation.status === 'CLOSED' || !!conversation.closedAt;
    if (!wasClosed && conversation.assignmentStatus === 'ASSIGNED' && conversation.assignedAgentId) {
      const existingAgent = await Agent.findOne({
        _id: conversation.assignedAgentId,
        tenantId: tenantObjectId,
        status: 'ACTIVE',
      });

      if (existingAgent) {
        logger.info('👤 [Assignment] Preserved existing active owner', {
          tenantId: String(tenantObjectId),
          conversationId: String(conversationObjectId),
          agentId: String(existingAgent._id),
        });
        return {
          assigned: true,
          agentId: existingAgent._id,
          agentName: existingAgent.displayName,
          method: conversation.lastAssignmentMethod || 'ROUND_ROBIN',
        };
      }
    }

    // Load tenant routing settings (defaults: 14 days sticky, round-robin)
    const tenant = await Tenant.findById(tenantObjectId);
    const stickyDays = tenant?.settings?.routing?.stickyRoutingDays ?? 14;

    // ─── 2. Sticky Routing ─────────────────────────────────────────────────────
    const lookbackDate = new Date(Date.now() - stickyDays * 86400 * 1000);
    const pastConversations = await Conversation.find({
      tenantId: tenantObjectId,
      contactId: contactObjectId,
      assignedAgentId: { $ne: null },
      updatedAt: { $gte: lookbackDate },
    })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .limit(5);

    for (const pastConv of pastConversations) {
      if (!pastConv.assignedAgentId) continue;

      const candidateAgent = await Agent.findOne({
        _id: pastConv.assignedAgentId,
        tenantId: tenantObjectId,
        status: 'ACTIVE',
        isOnline: true,
      });

      if (candidateAgent) {
        // Check candidate's current workload capacity
        const currentOpenCount = await Conversation.countDocuments({
          tenantId: tenantObjectId,
          assignedAgentId: candidateAgent._id,
          status: 'OPEN',
        });

        if (currentOpenCount < candidateAgent.maxOpenConversations) {
          const now = new Date();
          await Promise.all([
            Conversation.findByIdAndUpdate(conversationObjectId, {
              $set: {
                assignmentStatus: 'ASSIGNED',
                assignedAgentId: candidateAgent._id,
                lastAssignmentMethod: 'STICKY',
                closedAt: null,
              },
            }),
            Agent.findByIdAndUpdate(candidateAgent._id, {
              $set: { lastAutoAssignmentAt: now },
            }),
          ]);

          logger.info('🎯 [Assignment] Sticky routing assigned conversation', {
            tenantId: String(tenantObjectId),
            conversationId: String(conversationObjectId),
            agentId: String(candidateAgent._id),
          });

          return {
            assigned: true,
            agentId: candidateAgent._id,
            agentName: candidateAgent.displayName,
            method: 'STICKY',
          };
        }
      }
    }

    // ─── 3. Workload Filtering & Round Robin ──────────────────────────────────
    const activeAgents = await Agent.find({
      tenantId: tenantObjectId,
      status: 'ACTIVE',
      isOnline: true,
    });

    if (activeAgents.length === 0) {
      logger.info('ℹ️ [Assignment] No active online agents available for tenant', {
        tenantId: String(tenantObjectId),
      });
      return {
        assigned: false,
        reason: 'NO_ACTIVE_ONLINE_AGENTS',
      };
    }

    // Calculate workload per agent
    const eligibleAgents: { agent: IAgent; openCount: number }[] = [];
    for (const agent of activeAgents) {
      const openCount = await Conversation.countDocuments({
        tenantId: tenantObjectId,
        assignedAgentId: agent._id,
        status: 'OPEN',
      });

      if (openCount < agent.maxOpenConversations) {
        eligibleAgents.push({ agent, openCount });
      }
    }

    if (eligibleAgents.length === 0) {
      logger.info('ℹ️ [Assignment] All active agents are at capacity', {
        tenantId: String(tenantObjectId),
      });
      return {
        assigned: false,
        reason: 'ALL_AGENTS_AT_CAPACITY',
      };
    }

    // Tie-breaker: Round-robin by oldest lastAutoAssignmentAt (nulls first)
    eligibleAgents.sort((a, b) => {
      const timeA = a.agent.lastAutoAssignmentAt ? a.agent.lastAutoAssignmentAt.getTime() : 0;
      const timeB = b.agent.lastAutoAssignmentAt ? b.agent.lastAutoAssignmentAt.getTime() : 0;
      return timeA - timeB;
    });

    const chosen = eligibleAgents[0].agent;
    const now = new Date();

    await Promise.all([
      Conversation.findByIdAndUpdate(conversationObjectId, {
        $set: {
          assignmentStatus: 'ASSIGNED',
          assignedAgentId: chosen._id,
          lastAssignmentMethod: 'ROUND_ROBIN',
          closedAt: null,
        },
      }),
      Agent.findByIdAndUpdate(chosen._id, {
        $set: { lastAutoAssignmentAt: now },
      }),
    ]);

    logger.info('🔄 [Assignment] Round-robin assigned conversation', {
      tenantId: String(tenantObjectId),
      conversationId: String(conversationObjectId),
      agentId: String(chosen._id),
      previousOpenCount: eligibleAgents[0].openCount,
    });

    return {
      assigned: true,
      agentId: chosen._id,
      agentName: chosen.displayName,
      method: 'ROUND_ROBIN',
    };
  }

  /**
   * Resolves an authenticated user (by userId and/or email) to their verified active Agent profile within the tenant.
   * Strictly tenant-scoped: requires tenantId and status: 'ACTIVE'.
   * Never falls back across tenants or to inactive agents.
   */
  public async resolveAgentForUser(
    tenantId: string | Types.ObjectId,
    userId: string | Types.ObjectId,
    userEmail?: string
  ): Promise<IAgent | null> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));

    // 1. Try resolving by explicit userId link
    if (userId) {
      const userObjectId = Types.ObjectId.isValid(String(userId))
        ? new Types.ObjectId(String(userId))
        : null;

      const agentByUserId = await Agent.findOne({
        tenantId: tenantObjectId,
        status: 'ACTIVE',
        $or: [
          ...(userObjectId ? [{ userId: userObjectId }] : []),
          { userId: String(userId) },
        ],
      });
      if (agentByUserId) {
        return agentByUserId;
      }

      // 2. Try resolving if userId directly matches Agent._id (direct Agent profile ID)
      if (userObjectId) {
        const agentById = await Agent.findOne({
          _id: userObjectId,
          tenantId: tenantObjectId,
          status: 'ACTIVE',
        });
        if (agentById) {
          return agentById;
        }
      }
    }

    // 3. Try resolving by verified email within tenant
    // Strictly guard against resolving an agent profile explicitly bound to a different userId
    if (userEmail && typeof userEmail === 'string' && userEmail.trim() !== '') {
      const agentByEmail = await Agent.findOne({
        tenantId: tenantObjectId,
        email: userEmail.trim().toLowerCase(),
        status: 'ACTIVE',
      });
      if (agentByEmail) {
        if (agentByEmail.userId && userId) {
          const boundUserIdStr = String(agentByEmail.userId);
          const currentUserIdStr = String(userId);
          if (boundUserIdStr !== currentUserIdStr) {
            // Agent profile is explicitly bound to a different user! Reject.
            return null;
          }
        }
        return agentByEmail;
      }
    }

    return null;
  }

  /**
   * Manually assigns a conversation to a specific agent within the same tenant.
   * Resolves either direct Agent ID or linked User ID safely.
   */
  public async assignManually(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    agentOrUserId: string | Types.ObjectId,
    userEmail?: string
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    // Verify conversation belongs to tenant
    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error(`Conversation not found for tenant`);
    }

    // Resolve agent identity:
    let agent: IAgent | null = null;

    if (agentOrUserId) {
      const isObjectId = Types.ObjectId.isValid(String(agentOrUserId));
      if (isObjectId) {
        // Direct Agent ID check
        agent = await Agent.findOne({
          _id: new Types.ObjectId(String(agentOrUserId)),
          tenantId: tenantObjectId,
          status: 'ACTIVE',
        });
      }

      // If not resolved as direct Agent ID, resolve via User ID / email
      if (!agent) {
        agent = await this.resolveAgentForUser(tenantObjectId, agentOrUserId, userEmail);
      }
    }

    if (!agent) {
      throw new Error(`Active agent not found for tenant`);
    }

    const updated = await Conversation.findOneAndUpdate(
      {
        _id: conversationObjectId,
        tenantId: tenantObjectId,
      },
      {
        $set: {
          assignmentStatus: 'ASSIGNED',
          assignedAgentId: agent._id,
          lastAssignmentMethod: 'MANUAL',
          closedAt: null,
        },
      },
      { new: true }
    )
      .populate('contactId')
      .populate('assignedAgentId', 'displayName email status isOnline');

    if (!updated) {
      throw new Error('Failed to update conversation assignment');
    }

    logger.info('✋ [Assignment] Manually assigned conversation', {
      tenantId: String(tenantObjectId),
      conversationId: String(conversationObjectId),
      agentId: String(agent._id),
    });

    inboxEventsService.emitToTenant(tenantObjectId, 'conversation.assigned', {
      conversationId: String(conversationObjectId),
      agentId: String(agent._id),
      assignedAgentId: String(agent._id),
      conversation: updated.toObject ? updated.toObject() : updated,
    });

    return updated;
  }

  /**
   * Unassigns a conversation, setting assignmentStatus to UNASSIGNED and clearing assignedAgentId.
   * Does NOT modify conversation window or messages.
   */
  public async unassignConversation(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversation> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    const updated = await Conversation.findOneAndUpdate(
      {
        _id: conversationObjectId,
        tenantId: tenantObjectId,
      },
      {
        $set: {
          assignmentStatus: 'UNASSIGNED',
          assignedAgentId: null,
          lastAssignmentMethod: null,
        },
      },
      { new: true }
    );

    if (!updated) {
      throw new Error(`Conversation not found for tenant`);
    }

    logger.info('🔓 [Assignment] Unassigned conversation', {
      tenantId: String(tenantObjectId),
      conversationId: String(conversationObjectId),
    });

    inboxEventsService.emitToTenant(tenantObjectId, 'conversation.unassigned', {
      conversationId: String(conversationObjectId),
      conversation: updated.toObject ? updated.toObject() : updated,
    });

    return updated;
  }
}

export const assignmentService = new AssignmentService();
