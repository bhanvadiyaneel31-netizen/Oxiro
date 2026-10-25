import { Router } from 'express';
import {
  listContacts,
  createContact,
  getContact,
  updateContact,
  getDuplicateContacts,
  listContactFollowUps,
  createContactFollowUp,
} from '../controllers/contact.controller';
import { getContactOrders } from '../controllers/order.controller';
import { getCustomer360, getCustomerTimeline } from '../controllers/customer.controller';

const router = Router();

/**
 * Route: GET /api/contacts
 * Lists contacts with search, filtering, and pagination.
 */
router.get('/', listContacts);

/**
 * Route: POST /api/contacts
 * Creates a new contact with phone normalization and consent audit.
 */
router.post('/', createContact);

/**
 * Route: GET /api/contacts/duplicates
 * Reports contact duplicate groups for the authenticated tenant based on canonical phone normalization.
 */
router.get('/duplicates', getDuplicateContacts);

/**
 * Route: GET /api/contacts/:contactId
 * Returns a single contact by ID.
 */
router.get('/:contactId', getContact);

/**
 * Route: PUT /api/contacts/:contactId
 * Updates contact properties with tenant isolation and compliance checks.
 */
router.put('/:contactId', updateContact);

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

/**
 * Route: GET /api/contacts/:contactId/follow-ups
 * Lists follow-ups strictly associated with the route-specified contact.
 */
router.get('/:contactId/follow-ups', listContactFollowUps);

/**
 * Route: POST /api/contacts/:contactId/follow-ups
 * Creates a follow-up strictly associated with the route-specified contact.
 */
router.post('/:contactId/follow-ups', createContactFollowUp);

export default router;
