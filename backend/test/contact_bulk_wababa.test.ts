import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Contact } from '../src/models/Contact';
import { bulkContactsOperation } from '../src/controllers/contact.controller';

test('▶ Contact Controller: Wababa Bulk Selection & Operations Suite', async (suite) => {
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

  function createMockReqRes(body: any = {}, userTenantId: Types.ObjectId = tenant1Id) {
    const req: any = {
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

  await suite.test('1. bulk editField updates stage across selected contactIds', async () => {
    const c1 = await Contact.create({
      tenantId: tenant1Id,
      phone: '+919081105349',
      name: 'Wababa Tech',
      stage: 'NEW_LEAD',
    });
    const c2 = await Contact.create({
      tenantId: tenant1Id,
      phone: '+919081811271',
      name: 'Emitting Energy',
      stage: 'NEW_LEAD',
    });

    const { req, res, getStatus, getBody } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id), String(c2._id)],
      payload: { fieldName: 'stage', value: 'CONTACTED' },
    });

    await bulkContactsOperation(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(getBody().success, true);
    assert.equal(getBody().modifiedCount, 2);

    const updatedC1 = await Contact.findById(c1._id);
    const updatedC2 = await Contact.findById(c2._id);
    assert.equal(updatedC1?.stage, 'CONTACTED');
    assert.equal(updatedC2?.stage, 'CONTACTED');
  });

  await suite.test('2. bulk editField updates status, expectedBusiness and custom fields', async () => {
    const c1 = await Contact.create({
      tenantId: tenant1Id,
      phone: '+919081105349',
      name: 'Alpha Contact',
      status: 'ACTIVE',
      expectedBusiness: 0,
    });

    // Update expectedBusiness
    const { req: r1, res: s1, getStatus: st1, getBody: b1 } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id)],
      payload: { fieldName: 'expectedBusiness', value: 75000 },
    });
    await bulkContactsOperation(r1, s1);
    assert.equal(st1(), 200);
    assert.equal(b1().modifiedCount, 1);

    // Update status to OPTED_OUT
    const { req: r2, res: s2, getStatus: st2 } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id)],
      payload: { fieldName: 'status', value: 'OPTED_OUT' },
    });
    await bulkContactsOperation(r2, s2);
    assert.equal(st2(), 200);

    // Update custom field
    const { req: r3, res: s3, getStatus: st3 } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id)],
      payload: { fieldName: 'customFields.industry', value: 'Automotive' },
    });
    await bulkContactsOperation(r3, s3);
    assert.equal(st3(), 200);

    const fresh = await Contact.findById(c1._id);
    assert.equal(fresh?.expectedBusiness, 75000);
    assert.equal(fresh?.status, 'OPTED_OUT');
    assert.equal(fresh?.optedOut, true);
    assert.equal((fresh?.customFields as any)?.industry, 'Automotive');
  });

  await suite.test('3. bulk editField validates field names and values', async () => {
    const c1 = await Contact.create({
      tenantId: tenant1Id,
      phone: '+919081105349',
      name: 'Validation Contact',
    });

    // Invalid stage
    const { req: r1, res: s1, getStatus: st1 } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id)],
      payload: { fieldName: 'stage', value: 'INVALID_STAGE_NAME' },
    });
    await bulkContactsOperation(r1, s1);
    assert.equal(st1(), 400);

    // Negative expected business
    const { req: r2, res: s2, getStatus: st2 } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id)],
      payload: { fieldName: 'expectedBusiness', value: -50 },
    });
    await bulkContactsOperation(r2, s2);
    assert.equal(st2(), 400);

    // Malicious custom field with $
    const { req: r3, res: s3, getStatus: st3 } = createMockReqRes({
      action: 'editField',
      contactIds: [String(c1._id)],
      payload: { fieldName: '$where', value: 'inject' },
    });
    await bulkContactsOperation(r3, s3);
    assert.equal(st3(), 400);
  });

  await suite.test('4. selectAllMatching: true applies bulk action across entire filtered dataset', async () => {
    // Create 5 contacts: 3 with stage NEW_LEAD, 2 with stage CLIENT
    await Contact.create([
      { tenantId: tenant1Id, phone: '+919000000001', name: 'Lead 1', stage: 'NEW_LEAD', tags: ['vip'] },
      { tenantId: tenant1Id, phone: '+919000000002', name: 'Lead 2', stage: 'NEW_LEAD', tags: ['vip'] },
      { tenantId: tenant1Id, phone: '+919000000003', name: 'Lead 3', stage: 'NEW_LEAD', tags: ['standard'] },
      { tenantId: tenant1Id, phone: '+919000000004', name: 'Client 4', stage: 'CLIENT', tags: ['vip'] },
      { tenantId: tenant1Id, phone: '+919000000005', name: 'Client 5', stage: 'CLIENT', tags: ['vip'] },
    ]);

    // Select all matching stage = NEW_LEAD and tag = vip (matches 2 contacts)
    const { req, res, getStatus, getBody } = createMockReqRes({
      action: 'addTags',
      selectAllMatching: true,
      filter: { stage: 'NEW_LEAD', tag: 'vip' },
      payload: { tags: ['broadcast-ready'] },
    });

    await bulkContactsOperation(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(getBody().success, true);
    assert.equal(getBody().modifiedCount, 2);

    const tagged = await Contact.find({ tenantId: tenant1Id, tags: 'broadcast-ready' });
    assert.equal(tagged.length, 2);
    assert.ok(tagged.every((c) => c.stage === 'NEW_LEAD'));
  });

  await suite.test('5. tenant isolation: bulk operations strictly scoped to authenticated tenant', async () => {
    const t1Contact = await Contact.create({
      tenantId: tenant1Id,
      phone: '+919111111111',
      name: 'Tenant 1 Contact',
      stage: 'NEW_LEAD',
    });
    const t2Contact = await Contact.create({
      tenantId: tenant2Id,
      phone: '+919222222222',
      name: 'Tenant 2 Contact',
      stage: 'NEW_LEAD',
    });

    // Tenant 1 tries to delete Tenant 2 contact
    const { req, res, getStatus, getBody } = createMockReqRes(
      {
        action: 'delete',
        contactIds: [String(t1Contact._id), String(t2Contact._id)],
      },
      tenant1Id
    );

    await bulkContactsOperation(req, res);

    assert.equal(getStatus(), 200);
    assert.equal(getBody().modifiedCount, 1); // Only t1 contact deleted

    const t1Check = await Contact.findById(t1Contact._id);
    const t2Check = await Contact.findById(t2Contact._id);
    assert.equal(t1Check, null);
    assert.notEqual(t2Check, null); // Tenant 2 contact is preserved!

    // Also verify selectAllMatching cannot touch Tenant 2
    const { req: rAll, res: sAll, getBody: bAll } = createMockReqRes(
      {
        action: 'delete',
        selectAllMatching: true,
        filter: {},
      },
      tenant1Id
    );
    await bulkContactsOperation(rAll, sAll);
    const t2StillAlive = await Contact.findById(t2Contact._id);
    assert.notEqual(t2StillAlive, null);
  });
});
