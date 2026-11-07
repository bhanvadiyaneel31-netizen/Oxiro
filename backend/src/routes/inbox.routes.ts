import { Router } from 'express';
import multer from 'multer';
import {
  listConversations,
  getConversation,
  listMessages,
  sendHumanMessage,
  sendMediaMessage,
  streamMessageMedia,
  assignConversation,
  unassignConversation,
  resolveConversation,
  reopenConversation,
  markRead,
  markUnread,
  createNote,
  listNotes,
  createCannedResponse,
  listCannedResponses,
  updateCannedResponse,
  deleteCannedResponse,
  createAgent,
  listAgents,
  getMyAgentProfile,
  activateMyAgentProfile,
  subscribeEvents,
  getFilterOptions,
  getEligibleTemplates,
} from '../controllers/inbox.controller';
import { requireRole } from '../middleware/auth.middleware';

import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { uploadAdmissionService } from '../services/inbox/uploadAdmission.service';

const router = Router();

const UPLOAD_TEMP_DIR = path.join(os.tmpdir(), 'oxiro-media-uploads');
try {
  if (!fs.existsSync(UPLOAD_TEMP_DIR)) {
    fs.mkdirSync(UPLOAD_TEMP_DIR, { recursive: true, mode: 0o700 });
  } else {
    fs.chmodSync(UPLOAD_TEMP_DIR, 0o700);
  }
  // Scavenge stale files on startup
  uploadAdmissionService.cleanupStaleUploads(UPLOAD_TEMP_DIR).catch(() => {});
} catch {
  // Gracefully handle directory permissions
}

const PROHIBITED_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.sh',
  '.bin',
  '.msi',
  '.dll',
  '.com',
  '.vbs',
  '.js',
  '.ts',
  '.py',
  '.elf',
  '.scr',
  '.jar',
  '.apk',
  '.dmg',
  '.iso',
]);

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_TEMP_DIR);
  },
  filename: (_req, _file, cb) => {
    // Strictly unpredictable, client-isolated random temporary filename with 0o600 semantics
    const randomHex = crypto.randomBytes(24).toString('hex');
    cb(null, `upload-${randomHex}.tmp`);
  },
});

// Bounded disk-backed multipart upload middleware (100 MB max provider limit)
const upload = multer({
  storage: diskStorage,
  limits: {
    fileSize: 100 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (PROHIBITED_EXTENSIONS.has(ext)) {
      return cb(new Error(`File extension "${ext}" is prohibited for security reasons`));
    }
    cb(null, true);
  },
});

const mediaUploadMiddleware = (req: any, res: any, next: any) => {
  // 1. Enforce admission control before buffering bytes
  let ticket: any;
  try {
    ticket = uploadAdmissionService.acquire();
  } catch (admissionErr: any) {
    return res.status(admissionErr.statusCode || 429).json({
      success: false,
      error: admissionErr.message,
      code: admissionErr.code || 'UPLOAD_CONCURRENCY_EXCEEDED',
    });
  }

  // Release ticket when request completes, aborts, or errors
  let released = false;
  const releaseTicket = () => {
    if (!released && ticket) {
      released = true;
      ticket.release();
    }
  };

  res.on('finish', releaseTicket);
  res.on('close', releaseTicket);

  upload.single('file')(req, res, (err: any) => {
    if (err) {
      releaseTicket();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            success: false,
            error: 'File size exceeds maximum allowed limit of 100 MB',
            code: 'UPLOAD_TOO_LARGE',
          });
        }
        return res.status(400).json({
          success: false,
          error: `Multipart upload error: ${err.message}`,
          code: 'MALFORMED_MULTIPART',
        });
      }
      return res.status(400).json({
        success: false,
        error: err.message,
        code: 'PROHIBITED_FILE_TYPE',
      });
    }
    next();
  });
};

// Realtime events (SSE)
router.get('/events', subscribeEvents);

// Filter options discovery
router.get('/filter-options', getFilterOptions);
router.get('/conversations/filter-options', getFilterOptions);

// Agent management
router.get('/agents/me', getMyAgentProfile);
router.post('/agents/me/activate', activateMyAgentProfile);
router.post('/agents', requireRole('ADMIN'), createAgent);
router.get('/agents', listAgents);

// Canned Responses
router.post('/canned-responses', createCannedResponse);
router.get('/canned-responses', listCannedResponses);
router.put('/canned-responses/:id', updateCannedResponse);
router.delete('/canned-responses/:id', deleteCannedResponse);

// Templates & Windows
router.get('/templates/eligible', getEligibleTemplates);

// Conversations
router.get('/conversations', listConversations);
router.get('/conversations/:id', getConversation);
router.get('/conversations/:id/messages', listMessages);
router.get('/conversations/:id/messages/:messageId/media', streamMessageMedia);
router.get('/conversations/:id/eligible-templates', getEligibleTemplates);
router.post('/conversations/:id/send', sendHumanMessage);
router.post('/conversations/:id/media', mediaUploadMiddleware, sendMediaMessage);
router.post('/conversations/:id/assign', assignConversation);
router.post('/conversations/:id/unassign', unassignConversation);
router.post('/conversations/:id/resolve', resolveConversation);
router.post('/conversations/:id/reopen', reopenConversation);
router.post('/conversations/:id/read', requireRole('ADMIN', 'AGENT'), markRead);
router.post('/conversations/:id/unread', requireRole('ADMIN', 'AGENT'), markUnread);

// Notes
router.post('/conversations/:id/notes', createNote);
router.get('/conversations/:id/notes', listNotes);

export default router;
