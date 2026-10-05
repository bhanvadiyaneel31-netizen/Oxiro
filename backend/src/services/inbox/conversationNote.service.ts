import { Types } from 'mongoose';
import { ConversationNote, IConversationNote } from '../../models/ConversationNote';
import { Conversation } from '../../models/Conversation';
import { Agent } from '../../models/Agent';
import { logger } from '../../utils/logger';

export class ConversationNoteService {
  /**
   * Creates an internal team note on a conversation.
   * Internal notes are strictly tenant-isolated and NEVER dispatched to Meta/WhatsApp.
   */
  public async createNote(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId,
    authorId: string | Types.ObjectId,
    body: string
  ): Promise<IConversationNote> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));
    const authorObjectId = new Types.ObjectId(String(authorId));

    if (!body || typeof body !== 'string' || body.trim() === '') {
      throw new Error('Note body cannot be empty');
    }

    // Verify conversation belongs to tenant
    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    // Verify author agent belongs to tenant
    const author = await Agent.findOne({
      _id: authorObjectId,
      tenantId: tenantObjectId,
    });
    const authorName = author?.displayName || 'Agent';

    const note = await ConversationNote.create({
      tenantId: tenantObjectId,
      conversationId: conversationObjectId,
      authorId: authorObjectId,
      authorName,
      body: body.trim(),
    });

    logger.info('📝 [InternalNotes] Note created', {
      tenantId: String(tenantObjectId),
      conversationId: String(conversationObjectId),
      authorId: String(authorObjectId),
      noteId: String(note._id),
    });

    return note;
  }

  /**
   * Retrieves all internal notes for a conversation in chronological order.
   * Strictly tenant-scoped: notes for other tenants cannot be read.
   */
  public async listNotes(
    tenantId: string | Types.ObjectId,
    conversationId: string | Types.ObjectId
  ): Promise<IConversationNote[]> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const conversationObjectId = new Types.ObjectId(String(conversationId));

    // Verify conversation belongs to tenant
    const conversation = await Conversation.findOne({
      _id: conversationObjectId,
      tenantId: tenantObjectId,
    });
    if (!conversation) {
      throw new Error('Conversation not found for tenant');
    }

    return ConversationNote.find({
      tenantId: tenantObjectId,
      conversationId: conversationObjectId,
    }).sort({ createdAt: 1 });
  }
}

export const conversationNoteService = new ConversationNoteService();
