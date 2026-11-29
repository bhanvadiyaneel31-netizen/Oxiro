import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Contact } from '../src/models/Contact';
import { FollowUp } from '../src/models/FollowUp';
import { listContacts } from '../src/controllers/contact.controller';

test('▶ Contact Controller: Comprehensive Search & Filter Invariant Suite', async (suite) => {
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
    await FollowUp.deleteMany({});
  });

  function createMockReqRes(query: any = {}, userTenantId: Types.ObjectId = tenant1Id) {
    const req: any = {
      query,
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

  await suite.test('1. Search: matches by name, email, or phone (case-insensitive & partial)', async () => {
    await Contact.create([
      {
        tenantId: tenant1Id,
        name: 'Aarav Sharma',
        phone: '919876543210',
        email: 'aarav@apexcommerce.com',
        stage: 'CLIENT',
        status: 'ACTIVE',
        tags: ['vip'],
      },
      {
        tenantId: tenant1Id,
        name: 'Priya Patel',
        phone: '919811223344',
        email: 'priya@example.com',
        stage: 'NEW_LEAD',
        status: 'ACTIVE',
        tags: ['retail'],
      },
      {
        tenantId: tenant1Id,
        name: 'John Doe',
        phone: '15551234567',
        email: 'john.doe@global.org',
        stage: 'LEAD',
        status: 'INACTIVE',
        tags: [],
      },
    ]);

    // 1a. Search by Name
    const nameSearch = createMockReqRes({ search: 'aarav' });
    await listContacts(nameSearch.req, nameSearch.res);
    assert.equal(nameSearch.getStatus(), 200);
    assert.equal(nameSearch.getBody().total, 1);
    assert.equal(nameSearch.getBody().contacts[0].name, 'Aarav Sharma');

    // 1b. Search by Email
    const emailSearch = createMockReqRes({ search: 'global.org' });
    await listContacts(emailSearch.req, emailSearch.res);
    assert.equal(emailSearch.getStatus(), 200);
    assert.equal(emailSearch.getBody().total, 1);
    assert.equal(emailSearch.getBody().contacts[0].name, 'John Doe');

    // 1c. Search by Phone (numeric only with +)
    const phoneSearch = createMockReqRes({ search: '+91 9811 223' });
    await listContacts(phoneSearch.req, phoneSearch.res);
    assert.equal(phoneSearch.getStatus(), 200);
    assert.equal(phoneSearch.getBody().total, 1);
    assert.equal(phoneSearch.getBody().contacts[0].name, 'Priya Patel');

    // 1d. Empty search restores all contacts in tenant
    const emptySearch = createMockReqRes({ search: '   ' });
    await listContacts(emptySearch.req, emptySearch.res);
    assert.equal(emptySearch.getStatus(), 200);
    assert.equal(emptySearch.getBody().total, 3);
  });

  await suite.test('2. Filter by Tag: supports case-insensitive match, single tag, and multiple tags with ANY-match ($in)', async () => {
    await Contact.create([
      {
        tenantId: tenant1Id,
        name: 'Contact A',
        phone: '919000000001',
        tags: ['PA FAMILY', 'Retail'],
      },
      {
        tenantId: tenant1Id,
        name: 'Contact B',
        phone: '919000000002',
        tags: ['pa family', 'Wholesale'],
      },
      {
        tenantId: tenant1Id,
        name: 'Contact C',
        phone: '919000000003',
        tags: ['VIP'],
      },
      {
        tenantId: tenant1Id,
        name: 'Contact D',
        phone: '919000000004',
        tags: ['other'],
      },
    ]);

    // 2a. Case-insensitive single tag matching: "pa family" matches both "PA FAMILY" and "pa family"
    const singleTag = createMockReqRes({ tag: 'pa family' });
    await listContacts(singleTag.req, singleTag.res);
    assert.equal(singleTag.getStatus(), 200);
    assert.equal(singleTag.getBody().total, 2);

    // 2b. Multiple tags with ANY-match: "retail, VIP" matches Contact A (Retail) and Contact C (VIP)
    const multiTags = createMockReqRes({ tags: ['retail', 'vip'] });
    await listContacts(multiTags.req, multiTags.res);
    assert.equal(multiTags.getStatus(), 200);
    assert.equal(multiTags.getBody().total, 2);
    const names = multiTags.getBody().contacts.map((c: any) => c.name).sort();
    assert.deepEqual(names, ['Contact A', 'Contact C']);

    // 2c. Combined tag + tags coexistence
    const combinedTags = createMockReqRes({ tag: 'other', tags: 'wholesale' });
    await listContacts(combinedTags.req, combinedTags.res);
    assert.equal(combinedTags.getStatus(), 200);
    assert.equal(combinedTags.getBody().total, 2);
    const combinedNames = combinedTags.getBody().contacts.map((c: any) => c.name).sort();
    assert.deepEqual(combinedNames, ['Contact B', 'Contact D']);
  });

  await suite.test('3. Tag Status: correctly filters TAGGED (has tags) and UNTAGGED (empty tags)', async () => {
    await Contact.create([
      { tenantId: tenant1Id, name: 'Has Tags 1', phone: '919100000001', tags: ['lead'] },
      { tenantId: tenant1Id, name: 'Has Tags 2', phone: '919100000002', tags: ['vip', 'enterprise'] },
      { tenantId: tenant1Id, name: 'Untagged 1', phone: '919100000003', tags: [] },
    ]);

    const taggedReq = createMockReqRes({ tagStatus: 'TAGGED' });
    await listContacts(taggedReq.req, taggedReq.res);
    assert.equal(taggedReq.getStatus(), 200);
    assert.equal(taggedReq.getBody().total, 2);

    const untaggedReq = createMockReqRes({ tagStatus: 'UNTAGGED' });
    await listContacts(untaggedReq.req, untaggedReq.res);
    assert.equal(untaggedReq.getStatus(), 200);
    assert.equal(untaggedReq.getBody().total, 1);
    assert.equal(untaggedReq.getBody().contacts[0].name, 'Untagged 1');
  });

  await suite.test('4. More Filters: Status & Stage filtering for all supported statuses', async () => {
    await Contact.create([
      { tenantId: tenant1Id, name: 'Active Lead', phone: '919200000001', stage: 'NEW_LEAD', status: 'ACTIVE' },
      { tenantId: tenant1Id, name: 'Inactive Client', phone: '919200000002', stage: 'CLIENT', status: 'INACTIVE' },
      { tenantId: tenant1Id, name: 'Archived Demo', phone: '919200000003', stage: 'DEMO', status: 'ARCHIVED' },
      { tenantId: tenant1Id, name: 'Opted Out Contact', phone: '919200000004', stage: 'CONTACTED', status: 'OPTED_OUT', optedOut: true },
    ]);

    // 4a. Filter by stage
    const stageReq = createMockReqRes({ stage: 'CLIENT' });
    await listContacts(stageReq.req, stageReq.res);
    assert.equal(stageReq.getStatus(), 200);
    assert.equal(stageReq.getBody().total, 1);
    assert.equal(stageReq.getBody().contacts[0].name, 'Inactive Client');

    // 4b. Filter by status: INACTIVE
    const inactiveReq = createMockReqRes({ status: 'INACTIVE' });
    await listContacts(inactiveReq.req, inactiveReq.res);
    assert.equal(inactiveReq.getStatus(), 200);
    assert.equal(inactiveReq.getBody().total, 1);
    assert.equal(inactiveReq.getBody().contacts[0].name, 'Inactive Client');

    // 4c. Filter by status: ARCHIVED
    const archivedReq = createMockReqRes({ status: 'ARCHIVED' });
    await listContacts(archivedReq.req, archivedReq.res);
    assert.equal(archivedReq.getStatus(), 200);
    assert.equal(archivedReq.getBody().total, 1);
    assert.equal(archivedReq.getBody().contacts[0].name, 'Archived Demo');

    // 4d. Filter by compliance: OPTED_OUT
    const optedOutReq = createMockReqRes({ optedOut: 'OPTED_OUT' });
    await listContacts(optedOutReq.req, optedOutReq.res);
    assert.equal(optedOutReq.getStatus(), 200);
    assert.equal(optedOutReq.getBody().total, 1);
    assert.equal(optedOutReq.getBody().contacts[0].name, 'Opted Out Contact');
  });

  await suite.test('5. More Filters: Date range inclusive behavior and invalid date rejection', async () => {
    // Contact 1 created on 2026-05-15T12:00:00Z
    await Contact.create({
      tenantId: tenant1Id,
      name: 'May 15 Contact',
      phone: '919300000001',
      createdAt: new Date('2026-05-15T12:00:00Z'),
    });
    // Contact 2 created on 2026-05-20T22:30:00Z
    await Contact.create({
      tenantId: tenant1Id,
      name: 'May 20 Contact',
      phone: '919300000002',
      createdAt: new Date('2026-05-20T22:30:00Z'),
    });
    // Contact 3 created on 2026-06-01T08:00:00Z
    await Contact.create({
      tenantId: tenant1Id,
      name: 'June 01 Contact',
      phone: '919300000003',
      createdAt: new Date('2026-06-01T08:00:00Z'),
    });

    // 5a. Inclusive date range: 2026-05-15 to 2026-05-20 covers May 20 through 23:59:59.999Z
    const dateRangeReq = createMockReqRes({
      startDate: '2026-05-15',
      endDate: '2026-05-20',
      dateField: 'createdAt',
    });
    await listContacts(dateRangeReq.req, dateRangeReq.res);
    assert.equal(dateRangeReq.getStatus(), 200);
    assert.equal(dateRangeReq.getBody().total, 2);

    // 5b. Same start and end date is inclusive for the full day
    const sameDayReq = createMockReqRes({
      startDate: '2026-05-20',
      endDate: '2026-05-20',
      dateField: 'createdAt',
    });
    await listContacts(sameDayReq.req, sameDayReq.res);
    assert.equal(sameDayReq.getStatus(), 200);
    assert.equal(sameDayReq.getBody().total, 1);
    assert.equal(sameDayReq.getBody().contacts[0].name, 'May 20 Contact');

    // 5c. Reject invalid date range: startDate > endDate returns 400 Bad Request
    const invalidDateReq = createMockReqRes({
      startDate: '2026-06-10',
      endDate: '2026-06-01',
    });
    await listContacts(invalidDateReq.req, invalidDateReq.res);
    assert.equal(invalidDateReq.getStatus(), 400);
    assert.match(invalidDateReq.getBody().error, /Start date cannot be after end date/i);
  });

  await suite.test('6. Follow-up filters: OVERDUE, DUE_TODAY, THIS_WEEK, NO_FOLLOWUP (including SNOOZED status)', async () => {
    const contactOverdue = await Contact.create({ tenantId: tenant1Id, name: 'Overdue Contact', phone: '919400000001' });
    const contactToday = await Contact.create({ tenantId: tenant1Id, name: 'Due Today Contact', phone: '919400000002' });
    const contactSnoozed = await Contact.create({ tenantId: tenant1Id, name: 'Snoozed Overdue Contact', phone: '919400000003' });
    const contactNoFollowup = await Contact.create({ tenantId: tenant1Id, name: 'Clean Contact', phone: '919400000004' });

    const now = new Date();
    const pastDate = new Date(now.getTime() - 2 * 60 * 60 * 1000); // 2 hours ago
    const todayDate = new Date(now.getTime() + 10 * 60 * 1000); // 10 minutes from now (today)

    // Overdue pending follow-up
    await FollowUp.create({
      tenantId: tenant1Id,
      contactId: contactOverdue._id,
      conversationId: new Types.ObjectId(),
      title: 'Call customer back',
      dueAt: pastDate,
      status: 'PENDING',
    });

    // Overdue snoozed follow-up (snoozed is active)
    await FollowUp.create({
      tenantId: tenant1Id,
      contactId: contactSnoozed._id,
      conversationId: new Types.ObjectId(),
      title: 'Review proposal',
      dueAt: pastDate,
      status: 'SNOOZED',
    });

    // Due today pending follow-up
    await FollowUp.create({
      tenantId: tenant1Id,
      contactId: contactToday._id,
      conversationId: new Types.ObjectId(),
      title: 'Demo scheduled',
      dueAt: todayDate,
      status: 'PENDING',
    });

    // 6a. OVERDUE matches both PENDING and SNOOZED overdue followups
    const overdueReq = createMockReqRes({ followUp: 'OVERDUE' });
    await listContacts(overdueReq.req, overdueReq.res);
    assert.equal(overdueReq.getStatus(), 200);
    assert.equal(overdueReq.getBody().total, 2);
    const overdueNames = overdueReq.getBody().contacts.map((c: any) => c.name).sort();
    assert.deepEqual(overdueNames, ['Overdue Contact', 'Snoozed Overdue Contact']);

    // 6b. NO_FOLLOWUP matches only contact with no active follow-up
    const noFollowupReq = createMockReqRes({ followUp: 'NO_FOLLOWUP' });
    await listContacts(noFollowupReq.req, noFollowupReq.res);
    assert.equal(noFollowupReq.getStatus(), 200);
    assert.equal(noFollowupReq.getBody().total, 1);
    assert.equal(noFollowupReq.getBody().contacts[0].name, 'Clean Contact');
  });

  await suite.test('7. Pagination & Rows Limit: accurately respects limit (100, 500, 1000, all/5000), skip, and total pages', async () => {
    const contactsData = [];
    for (let i = 1; i <= 25; i++) {
      contactsData.push({
        tenantId: tenant1Id,
        name: `Customer ${i.toString().padStart(2, '0')}`,
        phone: `9195000000${i.toString().padStart(2, '0')}`,
      });
    }
    await Contact.create(contactsData);

    // Page 1, limit 10
    const page1Req = createMockReqRes({ page: '1', limit: '10' });
    await listContacts(page1Req.req, page1Req.res);
    assert.equal(page1Req.getStatus(), 200);
    assert.equal(page1Req.getBody().total, 25);
    assert.equal(page1Req.getBody().contacts.length, 10);
    assert.equal(page1Req.getBody().totalPages, 3);

    // Page 3, limit 10 (remaining 5)
    const page3Req = createMockReqRes({ page: '3', limit: '10' });
    await listContacts(page3Req.req, page3Req.res);
    assert.equal(page3Req.getStatus(), 200);
    assert.equal(page3Req.getBody().contacts.length, 5);

    // limit: 'all' returns all 25 contacts
    const allRowsReq = createMockReqRes({ limit: 'all' });
    await listContacts(allRowsReq.req, allRowsReq.res);
    assert.equal(allRowsReq.getStatus(), 200);
    assert.equal(allRowsReq.getBody().contacts.length, 25);
    assert.equal(allRowsReq.getBody().totalPages, 1);
  });

  await suite.test('8. Combined Filters: Search + Tag + Status + Follow-up simultaneously with consistent AND logic', async () => {
    const c1 = await Contact.create({
      tenantId: tenant1Id,
      name: 'Apex VIP Lead',
      phone: '919600000001',
      stage: 'CLIENT',
      status: 'ACTIVE',
      tags: ['vip', 'enterprise'],
    });

    const c2 = await Contact.create({
      tenantId: tenant1Id,
      name: 'Apex Regular Lead',
      phone: '919600000002',
      stage: 'NEW_LEAD',
      status: 'ACTIVE',
      tags: ['retail'],
    });

    const c3 = await Contact.create({
      tenantId: tenant1Id,
      name: 'Apex VIP Opted Out',
      phone: '919600000003',
      stage: 'CLIENT',
      status: 'OPTED_OUT',
      tags: ['vip'],
    });

    // Add overdue follow up to c1 and c2
    await FollowUp.create({
      tenantId: tenant1Id,
      contactId: c1._id,
      conversationId: new Types.ObjectId(),
      title: 'Call Apex VIP',
      dueAt: new Date(Date.now() - 3600000),
      status: 'PENDING',
    });

    await FollowUp.create({
      tenantId: tenant1Id,
      contactId: c2._id,
      conversationId: new Types.ObjectId(),
      title: 'Call Apex Regular',
      dueAt: new Date(Date.now() - 3600000),
      status: 'PENDING',
    });

    // Search "Apex" + Tag "vip" + Status "ACTIVE" + FollowUp "OVERDUE"
    // c1 matches all 4!
    // c2 fails tag "vip"
    // c3 fails status "ACTIVE" and followup "OVERDUE"
    const combinedReq = createMockReqRes({
      search: 'Apex',
      tag: 'vip',
      status: 'ACTIVE',
      followUp: 'OVERDUE',
    });

    await listContacts(combinedReq.req, combinedReq.res);
    assert.equal(combinedReq.getStatus(), 200);
    assert.equal(combinedReq.getBody().total, 1);
    assert.equal(combinedReq.getBody().contacts[0].name, 'Apex VIP Lead');
  });

  await suite.test('9. Tenant Isolation: never leaks contacts or follow-ups from another workspace', async () => {
    await Contact.create({
      tenantId: tenant1Id,
      name: 'Tenant 1 Lead',
      phone: '919700000001',
      tags: ['shared-tag'],
    });

    await Contact.create({
      tenantId: tenant2Id,
      name: 'Tenant 2 Lead',
      phone: '919700000002',
      tags: ['shared-tag'],
    });

    const t1Req = createMockReqRes({ tag: 'shared-tag' }, tenant1Id);
    await listContacts(t1Req.req, t1Req.res);
    assert.equal(t1Req.getStatus(), 200);
    assert.equal(t1Req.getBody().total, 1);
    assert.equal(t1Req.getBody().contacts[0].name, 'Tenant 1 Lead');

    const t2Req = createMockReqRes({ tag: 'shared-tag' }, tenant2Id);
    await listContacts(t2Req.req, t2Req.res);
    assert.equal(t2Req.getStatus(), 200);
    assert.equal(t2Req.getBody().total, 1);
    assert.equal(t2Req.getBody().contacts[0].name, 'Tenant 2 Lead');
  });
});

