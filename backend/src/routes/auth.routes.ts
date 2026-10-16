import { Router } from 'express';
import {
  register,
  provisionUser,
  login,
  getProfile,
  createApiKeyEndpoint,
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

// Admin-only API key generation
router.post('/api-keys', authenticate, requireRole('ADMIN'), createApiKeyEndpoint);

export default router;
