import { Router } from 'express';
import { getDuplicateContacts } from '../controllers/contact.controller';
import { getContactOrders } from '../controllers/order.controller';
import { getCustomer360, getCustomerTimeline } from '../controllers/customer.controller';

const router = Router();

/**
 * Route: GET /api/contacts/duplicates
 * Reports contact duplicate groups for the authenticated tenant based on canonical phone normalization.
 */
router.get('/duplicates', getDuplicateContacts);

/**
 * Route: GET /api/contacts/:contactId/orders
 * Returns purchase history, total spend, and recent orders for a specific contact.
 */
router.get('/:contactId/orders', getContactOrders);

/**
 * Route: GET /api/contacts/:contactId/360
 * Returns the unified 360-degree customer profile view.
 */
router.get('/:contactId/360', getCustomer360);

/**
 * Route: GET /api/contacts/:contactId/timeline
 * Returns the chronological activity timeline for a customer.
 */
router.get('/:contactId/timeline', getCustomerTimeline);

export default router;
