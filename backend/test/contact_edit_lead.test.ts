import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Contact, IContact } from '../src/models/Contact';
import { updateContact, getContact, createContact } from '../src/controllers/contact.controller';

test('▶ Contact Controller: Edit Lead & Customer 360 Persistence Suite', async (suite) => {
  let mongoServer: MongoMemoryServer;
  let tenant1Id: Types.ObjectId;
  let tenant2Id: Types.ObjectId;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    tenant1Id = new Types.ObjectId();
    tenant2Id = new Types.ObjectId();
  });

  suite.after(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  suite.beforeEach(async () => {
    await Contact.deleteMany({});
  });

  // Mock Request/Response Helper
  function createMockReqRes(params: any = {}, body: any = {}, userTenantId: Types.ObjectId = tenant1Id) {
    const req: any = {
      params,
      body,
      tenantId: userTenantId,
      user: {
        tenantId: userTenantId,
        id: new Types.ObjectId(),
      },
    };
    let statusCode = 200;
    let jsonBody: any = null;
    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        jsonBody = data;
        return this;
      },
    };
    return {
      req,
      res,
      getStatus: () => statusCode,
      getBody: () => jsonBody,
    };
  }

  await suite.test('1. successfully updates name, phone, email, stage, status, expectedBusiness, tags, and customFields', async () => {
    const contact = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543210',
      name: 'Initial Name',
      email: 'initial@example.com',
      stage: 'NEW_LEAD',
      status: 'ACTIVE',
      expectedBusiness: 5000,
      customFields: { City: 'Surat' },
      tags: ['lead'],
      consent: {
        source: 'MANUAL_CRM',
        timestamp: new Date(),
        proof: 'Test proof',
      },
      optedOut: false,
    });

    const { req, res, getStatus, getBody } = createMockReqRes(
      { contactId: String(contact._id) },
      {
        name: 'Aarav Sharma',
        phone: '+91 9876543299',
        email: 'aarav@sharma.com',
        stage: 'CLIENT',
        status: 'ACTIVE',
        expectedBusiness: 35000,
        customFields: { City: 'Mumbai', Industry: 'Fintech' },
        tags: ['vip', 'enterprise'],
      },
      tenant1Id
    );

    await updateContact(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(getBody().success, true);
    assert.equal(getBody().contact.name, 'Aarav Sharma');
    assert.equal(getBody().contact.phone, '919876543299');
    assert.equal(getBody().contact.stage, 'CLIENT');
    assert.equal(getBody().contact.expectedBusiness, 35000);
    assert.deepEqual(getBody().contact.customFields, { City: 'Mumbai', Industry: 'Fintech' });
    assert.deepEqual(getBody().contact.tags, ['vip', 'enterprise']);

    // Verify persisted in DB
    const persisted = await Contact.findById(contact._id);
    assert.ok(persisted);
    assert.equal(persisted.name, 'Aarav Sharma');
    assert.equal(persisted.phone, '919876543299');
    assert.equal(persisted.expectedBusiness, 35000);
    assert.equal(persisted.customFields.Industry, 'Fintech');
  });

  await suite.test('2. rejects update if new phone conflicts with another contact in the same tenant (409 Conflict)', async () => {
    // Contact A
    const contactA = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543210',
      name: 'Contact A',
      stage: 'NEW_LEAD',
      consent: { source: 'CRM', timestamp: new Date(), proof: 'test' },
      optedOut: false,
    });

    // Contact B
    const contactB = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543211',
      name: 'Contact B',
      stage: 'NEW_LEAD',
      consent: { source: 'CRM', timestamp: new Date(), proof: 'test' },
      optedOut: false,
    });

    // Attempt to change Contact B phone to Contact A's phone
    const { req, res, getStatus, getBody } = createMockReqRes(
      { contactId: String(contactB._id) },
      { phone: '919876543210' },
      tenant1Id
    );

    await updateContact(req, res);

    assert.equal(getStatus(), 409);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /already exists in this workspace/i);
  });

  await suite.test('3. validates that expectedBusiness cannot be negative (400 Bad Request)', async () => {
    const contact = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543210',
      name: 'Test Contact',
      stage: 'NEW_LEAD',
      consent: { source: 'CRM', timestamp: new Date(), proof: 'test' },
      optedOut: false,
    });

    const { req, res, getStatus, getBody } = createMockReqRes(
      { contactId: String(contact._id) },
      { expectedBusiness: -200 },
      tenant1Id
    );

    await updateContact(req, res);

    assert.equal(getStatus(), 400);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /non-negative number/i);
  });

  await suite.test('4. validates that custom field names cannot contain $ or . characters (400 Bad Request)', async () => {
    const contact = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543210',
      name: 'Test Contact',
      stage: 'NEW_LEAD',
      consent: { source: 'CRM', timestamp: new Date(), proof: 'test' },
      optedOut: false,
    });

    const { req, res, getStatus, getBody } = createMockReqRes(
      { contactId: String(contact._id) },
      { customFields: { '$bad.key': 'value' } },
      tenant1Id
    );

    await updateContact(req, res);

    assert.equal(getStatus(), 400);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /cannot contain '\$' or '\.'/i);
  });

  await suite.test('5. enforces tenant isolation: cannot edit or read a contact belonging to another workspace', async () => {
    const contactTenant1 = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543210',
      name: 'Tenant 1 Contact',
      stage: 'NEW_LEAD',
      consent: { source: 'CRM', timestamp: new Date(), proof: 'test' },
      optedOut: false,
    });

    // Attempt to update with Tenant 2 credentials
    const { req, res, getStatus, getBody } = createMockReqRes(
      { contactId: String(contactTenant1._id) },
      { name: 'Hacked Name' },
      tenant2Id // different tenant!
    );

    await updateContact(req, res);

    assert.equal(getStatus(), 404);
    assert.equal(getBody().success, false);
    assert.match(getBody().error, /Contact not found/i);

    // Verify DB was unchanged
    const unchanged = await Contact.findById(contactTenant1._id);
    assert.equal(unchanged?.name, 'Tenant 1 Contact');
  });

  await suite.test('6. preserves consent and opt-out history when editing fields without touching compliance', async () => {
    const contact = await Contact.create({
      tenantId: tenant1Id,
      phone: '919876543210',
      name: 'Consent Protected Lead',
      stage: 'NEW_LEAD',
      consent: {
        source: 'INBOUND_WHATSAPP',
        timestamp: new Date('2026-01-01T00:00:00Z'),
        proof: 'Customer sent inbound message',
      },
      optedOut: false,
      marketingConsent: true,
      consentHistory: [
        {
          type: 'OPT_IN',
          source: 'INBOUND_WHATSAPP',
          timestamp: new Date('2026-01-01T00:00:00Z'),
          proof: 'Customer sent inbound message',
        },
      ],
    });

    const { req, res, getStatus } = createMockReqRes(
      { contactId: String(contact._id) },
      {
        name: 'Consent Protected Lead Renamed',
        expectedBusiness: 12000,
        customFields: { Source: 'Referral' },
      },
      tenant1Id
    );

    await updateContact(req, res);
    assert.equal(getStatus(), 200);

    const verified = await Contact.findById(contact._id);
    assert.ok(verified);
    assert.equal(verified.optedOut, false);
    assert.equal(verified.marketingConsent, true);
    assert.equal(verified.consent.source, 'INBOUND_WHATSAPP');
    assert.equal(verified.consentHistory?.length, 1);
  });

  await suite.test('7. createContact: successfully creates lead with extended fields (status, expectedBusiness, customFields)', async () => {
    const { req, res, getStatus, getBody } = createMockReqRes(
      {},
      {
        name: 'Wababa New Lead',
        phone: '919876543210',
        email: 'wababa.lead@example.com',
        stage: 'NEW_LEAD',
        status: 'ACTIVE',
        expectedBusiness: 50000,
        customFields: { Requirement: 'Enterprise CRM', Budget: 'High' },
        tags: ['vip', 'enterprise'],
      },
      tenant1Id
    );

    await createContact(req, res);
    assert.equal(getStatus(), 201);
    const body = getBody();
    assert.equal(body.success, true);
    assert.equal(body.contact.name, 'Wababa New Lead');
    assert.equal(body.contact.phone, '919876543210');
    assert.equal(body.contact.expectedBusiness, 50000);
    assert.equal(body.contact.customFields.Requirement, 'Enterprise CRM');
    assert.equal(body.contact.status, 'ACTIVE');

    const inDb = await Contact.findById(body.contact._id);
    assert.ok(inDb);
    assert.equal(inDb.tenantId.toString(), tenant1Id.toString());
    assert.equal(inDb.expectedBusiness, 50000);
    assert.deepEqual(inDb.tags, ['vip', 'enterprise']);
  });

  await suite.test('8. createContact: rejects negative expectedBusiness (400 Bad Request)', async () => {
    const { req, res, getStatus, getBody } = createMockReqRes(
      {},
      {
        name: 'Invalid Business Lead',
        phone: '919876543211',
        expectedBusiness: -100,
      },
      tenant1Id
    );

    await createContact(req, res);
    assert.equal(getStatus(), 400);
    const body = getBody();
    assert.equal(body.success, false);
    assert.match(body.error, /Expected business must be a non-negative number/i);
  });

  await suite.test('9. createContact: rejects invalid characters in customFields keys ($ or .)', async () => {
    const { req, res, getStatus, getBody } = createMockReqRes(
      {},
      {
        name: 'Malicious Custom Field Lead',
        phone: '919876543212',
        customFields: { '$injection': 'attack' },
      },
      tenant1Id
    );

    await createContact(req, res);
    assert.equal(getStatus(), 400);
    const body = getBody();
    assert.equal(body.success, false);
    assert.match(body.error, /cannot contain "\$" or "\." characters/i);
  });

  await suite.test('10. createContact: enforces tenant isolation on phone uniqueness (409 on duplicate within tenant, allowed across tenants)', async () => {
    // 1. Create in tenant 1
    const { req: req1, res: res1, getStatus: getStatus1 } = createMockReqRes(
      {},
      {
        name: 'Tenant 1 Lead',
        phone: '919999999999',
      },
      tenant1Id
    );
    await createContact(req1, res1);
    assert.equal(getStatus1(), 201);

    // 2. Attempt duplicate in tenant 1 -> 409 Conflict
    const { req: reqDup, res: resDup, getStatus: getStatusDup, getBody: getBodyDup } = createMockReqRes(
      {},
      {
        name: 'Duplicate Tenant 1 Lead',
        phone: '919999999999',
      },
      tenant1Id
    );
    await createContact(reqDup, resDup);
    assert.equal(getStatusDup(), 409);
    assert.match(getBodyDup().error, /already exists in this workspace/i);

    // 3. Create same phone in tenant 2 -> allowed (tenant isolation)
    const { req: reqTenant2, res: resTenant2, getStatus: getStatusTenant2 } = createMockReqRes(
      {},
      {
        name: 'Tenant 2 Lead',
        phone: '919999999999',
      },
      tenant2Id
    );
    await createContact(reqTenant2, resTenant2);
    assert.equal(getStatusTenant2(), 201);
  });
});
