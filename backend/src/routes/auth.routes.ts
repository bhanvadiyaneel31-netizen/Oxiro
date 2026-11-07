import { Router } from 'express';
import {
  register,
  provisionUser,
  login,
  getProfile,
  createApiKeyEndpoint,
  listApiKeysEndpoint,
  rotateApiKeyEndpoint,
} from '../controllers/auth.controller';
import { authenticate, requireRole } from '../middleware/auth.middleware';

const router = Router();

// Public Authentication endpoints
router.post('/register', register);
router.post('/login', login);

// Protected Identity endpoints
router.get('/me', authenticate, getProfile);

// Admin-only User Provisioning within authenticated tenant
router.post('/users', authenticate, requireRole('ADMIN'), provisionUser);

// API key management (requires authenticated user)
router.get('/api-keys', authenticate, listApiKeysEndpoint);
router.post('/api-keys', authenticate, requireRole('ADMIN'), createApiKeyEndpoint);
router.post('/api-keys/rotate', authenticate, requireRole('ADMIN'), rotateApiKeyEndpoint);

export default router;
