import { Router } from 'express';
import {
  listResponses,
  getResponseStats,
  getResponseById,
  updateResponse,
} from '../controllers/response.controller';

const router = Router();

router.get('/', listResponses);
router.get('/stats', getResponseStats);
router.get('/:id', getResponseById);
router.patch('/:id', updateResponse);

export default router;
