import { Router } from 'express';
import {
  listExperiences,
  getPreset,
  getExperience,
  createExperience,
  updateExperience,
  toggleExperience,
  deleteExperience,
  testSendExperience,
} from '../controllers/interactiveExperience.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

router.get('/preset', getPreset);
router.get('/', listExperiences);
router.get('/:id', getExperience);
router.post('/', requireRole('ADMIN'), createExperience);
router.put('/:id', requireRole('ADMIN'), updateExperience);
router.patch('/:id', requireRole('ADMIN'), updateExperience);
router.patch('/:id/toggle', requireRole('ADMIN'), toggleExperience);
router.delete('/:id', requireRole('ADMIN'), deleteExperience);
router.post('/:id/test-send', requireRole('ADMIN'), testSendExperience);

export default router;
