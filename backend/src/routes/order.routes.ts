import { Router } from 'express';
import {
  createOrder,
  listOrders,
  getOrder,
  updateOrder,
  transitionOrderStatus,
  transitionPaymentStatus,
  cancelOrder,
  getRevenueSummary,
  getContactOrders,
  sendOrderNotification,
} from '../controllers/order.controller';

const router = Router();

// Revenue summary (must be before /:id to avoid ID match on "revenue")
router.get('/revenue/summary', getRevenueSummary);

// Order CRUD
router.post('/',       createOrder);
router.get('/',        listOrders);
router.get('/:id',     getOrder);
router.put('/:id',     updateOrder);

// Order lifecycle actions
router.post('/:id/status',  transitionOrderStatus);
router.post('/:id/payment', transitionPaymentStatus);
router.post('/:id/cancel',  cancelOrder);

// WhatsApp notification (routed through outbound gateway, not Meta directly)
router.post('/:id/notify',  sendOrderNotification);

export default router;
