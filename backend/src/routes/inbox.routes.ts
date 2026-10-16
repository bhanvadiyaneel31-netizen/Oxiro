import { Router } from 'express';
import {
  listConversations,
  getConversation,
  listMessages,
  sendHumanMessage,
  assignConversation,
  unassignConversation,
  resolveConversation,
  reopenConversation,
  markRead,
  createNote,
  listNotes,
  createCannedResponse,
  listCannedResponses,
  updateCannedResponse,
  deleteCannedResponse,
  createAgent,
  listAgents,
  subscribeEvents,
} from '../controllers/inbox.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

// Realtime events (SSE)
router.get('/events', subscribeEvents);

// Agent management
router.post('/agents', requireRole('ADMIN'), createAgent);
router.get('/agents', listAgents);

// Canned Responses
router.post('/canned-responses', createCannedResponse);
router.get('/canned-responses', listCannedResponses);
router.put('/canned-responses/:id', updateCannedResponse);
router.delete('/canned-responses/:id', deleteCannedResponse);

// Conversations
router.get('/conversations', listConversations);
router.get('/conversations/:id', getConversation);
router.get('/conversations/:id/messages', listMessages);
router.post('/conversations/:id/send', sendHumanMessage);
router.post('/conversations/:id/assign', assignConversation);
router.post('/conversations/:id/unassign', unassignConversation);
router.post('/conversations/:id/resolve', resolveConversation);
router.post('/conversations/:id/reopen', reopenConversation);
router.post('/conversations/:id/read', markRead);

// Notes
router.post('/conversations/:id/notes', createNote);
router.get('/conversations/:id/notes', listNotes);

export default router;
