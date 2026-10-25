import { Router } from 'express';
import {
  createFollowUp,
  listFollowUps,
  getFollowUpStats,
  getFollowUpById,
  updateFollowUp,
  completeFollowUp,
  snoozeFollowUp,
  cancelFollowUp,
  deleteFollowUp,
} from '../controllers/followUp.controller';

const router = Router();

router.post('/', createFollowUp);
router.get('/', listFollowUps);
router.get('/stats', getFollowUpStats);
router.get('/:id', getFollowUpById);
router.patch('/:id', updateFollowUp);
router.post('/:id/complete', completeFollowUp);
router.post('/:id/snooze', snoozeFollowUp);
router.post('/:id/cancel', cancelFollowUp);
router.delete('/:id', deleteFollowUp);

export default router;
