import { Router } from 'express';
import {
  getOverview,
  getPlans,
  getInvoices,
  submitUpgradeInquiry,
} from '../controllers/billing.controller';
import { requireRole } from '../middleware/auth.middleware';

const router = Router();

// Strict RBAC: only ADMIN users may access billing information or submit inquiries
router.use(requireRole('ADMIN'));

router.get('/overview', getOverview);
router.get('/plans', getPlans);
router.get('/invoices', getInvoices);
router.post('/upgrade-inquiry', submitUpgradeInquiry);

export default router;
