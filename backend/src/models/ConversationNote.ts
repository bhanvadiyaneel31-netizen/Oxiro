import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IConversationNote extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  conversationId: Types.ObjectId;
  authorId: Types.ObjectId;
  authorName: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

const ConversationNoteSchema = new Schema<IConversationNote>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: [true, 'conversationId is required'],
      index: true,
    },
    authorId: {
      type: Schema.Types.ObjectId,
      ref: 'Agent',
      required: [true, 'authorId is required'],
      index: true,
    },
    authorName: {
      type: String,
      required: [true, 'authorName is required'],
      trim: true,
    },
    body: {
      type: String,
      required: [true, 'Note body cannot be empty'],
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

// Indexes: tenant-scoped conversation notes in chronological order
ConversationNoteSchema.index({ tenantId: 1, conversationId: 1, createdAt: 1 });

export const ConversationNote =
  mongoose.models.ConversationNote ||
  mongoose.model<IConversationNote>('ConversationNote', ConversationNoteSchema);
export default ConversationNote;
