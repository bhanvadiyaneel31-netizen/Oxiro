import { Router } from 'express';
import {
  listRules,
  getRule,
  createRule,
  updateRule,
  toggleRule,
  deleteRule,
  simulate,
} from '../controllers/autoReply.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

router.get('/', listRules);
router.post('/simulate', simulate);
router.get('/:id', getRule);
router.post('/', requireRole('ADMIN'), createRule);
router.put('/:id', requireRole('ADMIN'), updateRule);
router.patch('/:id', requireRole('ADMIN'), updateRule);
router.patch('/:id/toggle', requireRole('ADMIN'), toggleRule);
router.delete('/:id', requireRole('ADMIN'), deleteRule);

export default router;
