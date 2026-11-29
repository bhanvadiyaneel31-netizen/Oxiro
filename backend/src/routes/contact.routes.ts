import { Router } from 'express';
import multer from 'multer';
import {
  listContacts,
  createContact,
  getContact,
  updateContact,
  deleteContact,
  getContactTags,
  bulkContactsOperation,
  getDuplicateContacts,
  listContactFollowUps,
  createContactFollowUp,
  importContacts,
  downloadImportTemplate,
  exportContactsCsv,
  importGoogleContactsCsv,
  getGoogleSyncStatus,
  getGoogleAuthUrl,
  disconnectGoogleSync,
} from '../controllers/contact.controller';
import { getContactOrders } from '../controllers/order.controller';
import { getCustomer360, getCustomerTimeline } from '../controllers/customer.controller';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15MB limit
  },
});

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
 * Route: POST /api/contacts/import
 * Imports contacts from uploaded CSV or Excel file.
 */
router.post('/import', upload.single('file'), importContacts);

/**
 * Route: GET /api/contacts/import/template
 * Downloads prefilled Excel or CSV contact template.
 */
router.get('/import/template', downloadImportTemplate);

/**
 * Route: GET /api/contacts/export
 * Exports contacts matching current query filters or selection to CSV.
 */
router.get('/export', exportContactsCsv);

/**
 * Route: POST /api/contacts/sync/google-csv
 * Imports contacts from Google Contacts CSV export file.
 */
router.post('/sync/google-csv', upload.single('file'), importGoogleContactsCsv);

/**
 * Route: GET /api/contacts/sync/google/status
 * Retrieves Google Sync connection status for workspace.
 */
router.get('/sync/google/status', getGoogleSyncStatus);

/**
 * Route: GET /api/contacts/sync/google/auth-url
 * Returns Google OAuth authorization URL.
 */
router.get('/sync/google/auth-url', getGoogleAuthUrl);

/**
 * Route: POST /api/contacts/sync/google/disconnect
 * Disconnects Google integration for workspace.
 */
router.post('/sync/google/disconnect', disconnectGoogleSync);

/**
 * Route: GET /api/contacts/duplicates
 * Reports contact duplicate groups for the authenticated tenant based on canonical phone normalization.
 */
router.get('/duplicates', getDuplicateContacts);

/**
 * Route: GET /api/contacts/tags
 * Aggregates all contact tags and their counts for the authenticated tenant.
 */
router.get('/tags', getContactTags);

/**
 * Route: POST /api/contacts/bulk
 * Performs bulk contact operations (addTags, removeTags, updateStage, assignAgent, delete).
 */
router.post('/bulk', bulkContactsOperation);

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
 * Route: DELETE /api/contacts/:contactId
 * Deletes a contact with tenant isolation.
 */
router.delete('/:contactId', deleteContact);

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
