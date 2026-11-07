import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Contact,
  Conversation,
  Message,
  Agent,
  WhatsAppNumber,
  WhatsAppAccount,
} from '../src/models';

import { assignmentService } from '../src/services/inbox/assignment.service';
import { inboxService } from '../src/services/inbox/inbox.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { closeRedis } from '../src/config/redis';
import {
  register,
  provisionUser,
} from '../src/controllers/auth.controller';
import {
  assignConversation,
  sendHumanMessage,
  getMyAgentProfile,
  activateMyAgentProfile,
} from '../src/controllers/inbox.controller';

function mockReqRes(options: {
  user?: any;
  tenantId?: Types.ObjectId | string;
  params?: Record<string, string>;
  query?: Record<string, any>;
  body?: Record<string, any>;
  headers?: Record<string, string>;
}) {
  let statusCode = 200;
  let responseBody: any = null;

  const req: any = {
    user: options.user,
    tenantId: options.tenantId,
    params: options.params || {},
    query: options.query || {},
    body: options.body || {},
    headers: options.headers || {},
  };

  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(data: any) {
      responseBody = data;
      return this;
    },
    send(data: any) {
      responseBody = data;
      return this;
    },
    getStatus() {
      return statusCode;
    },
    getBody() {
      return responseBody;
    },
  };

  return { req, res };
}

test('Team Inbox Agent Profile Resolution & Safe Provisioning Suite', async (suite) => {
  let mongod: MongoMemoryServer;

  // Mock outbound WhatsApp API so zero real network requests are made
  const origSendMessage = whatsappCloudApiService.sendMessage;
  const origSendTextMessage = (whatsappCloudApiService as any).sendTextMessage;
  (whatsappCloudApiService as any).sendMessage = async () => {
    return {
      messages: [{ id: `wamid.mock.${Date.now()}` }],
    };
  };
  (whatsappCloudApiService as any).sendTextMessage = async () => {
    return {
      messageId: `wamid.mock.${Date.now()}`,
      status: 'accepted',
    };
  };

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
  });

  suite.after(async () => {
    (whatsappCloudApiService as any).sendMessage = origSendMessage;
    (whatsappCloudApiService as any).sendTextMessage = origSendTextMessage;
    await closeRedis();
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  await suite.test('1. POST /api/auth/register automatically provisions an active ADMIN agent profile', async () => {
    const { req, res } = mockReqRes({
      body: {
        email: 'alex.founding@apexcommerce.io',
        password: 'Password123!',
        displayName: 'Alex Morgan',
        tenantName: 'Apex Commerce Test',
      },
    });

    await register(req, res);

    assert.strictEqual(res.getStatus(), 201);
    const body = res.getBody();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.user.role, 'ADMIN');

    const createdTenantId = body.tenant.id;
    const createdUserId = body.user.id;

    // Verify Agent profile was created in MongoDB
    const agent = await Agent.findOne({ tenantId: createdTenantId, userId: createdUserId });
    assert.ok(agent, 'Agent profile must be created during registration');
    assert.strictEqual(agent.displayName, 'Alex Morgan');
    assert.strictEqual(agent.email, 'alex.founding@apexcommerce.io');
    assert.strictEqual(agent.role, 'ADMIN');
    assert.strictEqual(agent.status, 'ACTIVE');
  });

  await suite.test('2. POST /api/auth/users provisions user and matching agent profile without duplicates', async () => {
    const tenant = await Tenant.create({ name: 'Beta Tenant', slug: 'beta-tenant', status: 'ACTIVE' });
    const adminUser = await User.create({
      tenantId: tenant._id,
      email: 'admin@beta.com',
      displayName: 'Beta Admin',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    const { req, res } = mockReqRes({
      user: { id: adminUser._id.toString(), role: 'ADMIN', email: adminUser.email },
      tenantId: tenant._id,
      body: {
        email: 'agent1@beta.com',
        password: 'Password123!',
        displayName: 'Agent Beta One',
        role: 'AGENT',
      },
    });

    await provisionUser(req, res);

    assert.strictEqual(res.getStatus(), 201);
    const body = res.getBody();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.user.role, 'AGENT');

    const agent = await Agent.findOne({ tenantId: tenant._id, userId: body.user.id });
    assert.ok(agent, 'Agent profile must be provisioned for new user');
    assert.strictEqual(agent.displayName, 'Agent Beta One');
    assert.strictEqual(agent.role, 'AGENT');
    assert.strictEqual(agent.status, 'ACTIVE');

    // Verify ensureAgentProfileForUser does not duplicate if called again
    const secondCall = await assignmentService.ensureAgentProfileForUser({
      tenantId: tenant._id,
      userId: body.user.id,
      displayName: 'Agent Beta One Updated',
      email: 'agent1@beta.com',
      role: 'AGENT',
    });
    assert.strictEqual(String(secondCall._id), String(agent._id));

    const totalAgents = await Agent.countDocuments({ tenantId: tenant._id, email: 'agent1@beta.com' });
    assert.strictEqual(totalAgents, 1, 'Never create duplicate agent profiles for the same user');
  });

  await suite.test('3. Safely heals/repairs genuinely missing profile for active ADMIN user upon resolution', async () => {
    const tenant = await Tenant.create({ name: 'Gamma Tenant', slug: 'gamma-tenant', status: 'ACTIVE' });
    // User created directly (simulating pre-existing account missing an Agent record, like Alex Morgan in Apex Commerce)
    const existingAdmin = await User.create({
      tenantId: tenant._id,
      email: 'alex.existing@apex.io',
      displayName: 'Alex Existing',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    // Verify no agent profile initially exists
    const beforeAgent = await Agent.findOne({ tenantId: tenant._id });
    assert.strictEqual(beforeAgent, null);

    // Resolution should safely auto-heal for active ADMIN
    const resolvedAgent = await assignmentService.resolveAgentForUser(
      tenant._id,
      existingAdmin._id,
      existingAdmin.email
    );

    assert.ok(resolvedAgent, 'Should successfully resolve/auto-heal missing agent profile for active ADMIN');
    assert.strictEqual(resolvedAgent.displayName, 'Alex Existing');
    assert.strictEqual(resolvedAgent.email, 'alex.existing@apex.io');
    assert.strictEqual(resolvedAgent.role, 'ADMIN');
    assert.strictEqual(resolvedAgent.status, 'ACTIVE');
    assert.strictEqual(String(resolvedAgent.tenantId), String(tenant._id));

    // A second resolution should return the exact same document without creating duplicates
    const resolvedAgain = await assignmentService.resolveAgentForUser(
      tenant._id,
      existingAdmin._id,
      existingAdmin.email
    );
    assert.strictEqual(String(resolvedAgain?._id), String(resolvedAgent._id));

    const agentCount = await Agent.countDocuments({ tenantId: tenant._id });
    assert.strictEqual(agentCount, 1, 'Only one agent profile should exist');
  });

  await suite.test('4. POST /api/inbox/agents/me/activate explicit activation endpoint works idempotently', async () => {
    const tenant = await Tenant.create({ name: 'Delta Tenant', slug: 'delta-tenant', status: 'ACTIVE' });
    const user = await User.create({
      tenantId: tenant._id,
      email: 'member@delta.com',
      displayName: 'Delta Member',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    // Check status before activation
    const { req: getReq, res: getRes } = mockReqRes({
      user: { id: user._id.toString(), role: user.role, email: user.email },
      tenantId: tenant._id,
    });
    await getMyAgentProfile(getReq, getRes);
    assert.strictEqual(getRes.getStatus(), 200);

    // Call activation
    const { req: actReq, res: actRes } = mockReqRes({
      user: { id: user._id.toString(), role: user.role, email: user.email },
      tenantId: tenant._id,
    });
    await activateMyAgentProfile(actReq, actRes);
    assert.strictEqual(actRes.getStatus(), 200);
    const body = actRes.getBody();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.agent.displayName, 'Delta Member');

    // Calling activate again returns existing profile without duplicate
    const { req: actReq2, res: actRes2 } = mockReqRes({
      user: { id: user._id.toString(), role: user.role, email: user.email },
      tenantId: tenant._id,
    });
    await activateMyAgentProfile(actReq2, actRes2);
    assert.strictEqual(actRes2.getStatus(), 200);

    const count = await Agent.countDocuments({ tenantId: tenant._id });
    assert.strictEqual(count, 1);
  });

  await suite.test('5. Inactive agent profiles are NOT auto-healed and produce controlled rejection', async () => {
    const tenant = await Tenant.create({ name: 'Epsilon Tenant', slug: 'epsilon-tenant', status: 'ACTIVE' });
    const user = await User.create({
      tenantId: tenant._id,
      email: 'inactive@epsilon.com',
      displayName: 'Deactivated User',
      role: 'AGENT',
      status: 'ACTIVE',
    });

    // Explicitly deactivated agent
    await Agent.create({
      tenantId: tenant._id,
      userId: user._id,
      displayName: user.displayName,
      email: user.email,
      role: 'AGENT',
      status: 'INACTIVE', // Intentionally deactivated by admin
      isOnline: false,
    });

    // Resolution must return null
    const resolved = await assignmentService.resolveAgentForUser(tenant._id, user._id, user.email);
    assert.strictEqual(resolved, null, 'Inactive agent profile must NOT be resolved or auto-activated');

    // Attempting to send human message should fail with 403
    const contact = await Contact.create({
      tenantId: tenant._id,
      phone: '15551234567',
      name: 'Customer 1',
    });
    const conv = await Conversation.create({
      tenantId: tenant._id,
      contactId: contact._id,
      whatsappNumberId: new Types.ObjectId(),
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 86400000),
    });

    const { req, res } = mockReqRes({
      user: { id: user._id.toString(), role: user.role, email: user.email },
      tenantId: tenant._id,
      params: { id: conv._id.toString() },
      body: { message: 'Hello from inactive agent' },
    });

    await sendHumanMessage(req, res);
    assert.strictEqual(res.getStatus(), 403);
    assert.strictEqual(res.getBody().error, 'Authenticated user has no active agent profile in this workspace');
  });

  await suite.test('6. Suspended or cross-tenant users cannot resolve agent profiles or assign conversations', async () => {
    const tenantA = await Tenant.create({ name: 'Tenant A', slug: 'tenant-a', status: 'ACTIVE' });
    const tenantB = await Tenant.create({ name: 'Tenant B', slug: 'tenant-b', status: 'ACTIVE' });

    const suspendedUserA = await User.create({
      tenantId: tenantA._id,
      email: 'suspended@tenant-a.com',
      displayName: 'Suspended User',
      role: 'ADMIN',
      status: 'SUSPENDED',
    });

    // Suspended user should never resolve
    const suspendedResolved = await assignmentService.resolveAgentForUser(
      tenantA._id,
      suspendedUserA._id,
      suspendedUserA.email
    );
    assert.strictEqual(suspendedResolved, null, 'Suspended user must never resolve as active agent');

    // User in Tenant B
    const userB = await User.create({
      tenantId: tenantB._id,
      email: 'user@tenant-b.com',
      displayName: 'Tenant B User',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    // Cross-tenant lookup: userB attempting to resolve in tenantA
    const crossTenantResolved = await assignmentService.resolveAgentForUser(
      tenantA._id,
      userB._id,
      userB.email
    );
    assert.strictEqual(crossTenantResolved, null, 'Cross-tenant user must not resolve in tenant A');

    // Cross-tenant activation rejected
    const { req, res } = mockReqRes({
      user: { id: userB._id.toString(), role: userB.role, email: userB.email },
      tenantId: tenantA._id,
    });
    await activateMyAgentProfile(req, res);
    assert.strictEqual(res.getStatus(), 403);
    assert.strictEqual(res.getBody().error, 'Forbidden: No active workspace membership found for this user and tenant');
  });

  await suite.test('7. "Assign to Me" (agentId: "me") assigns conversation to active agent in correct tenant', async () => {
    const tenant = await Tenant.create({ name: 'Zeta Tenant', slug: 'zeta-tenant', status: 'ACTIVE' });
    const user = await User.create({
      tenantId: tenant._id,
      email: 'alex@zeta.com',
      displayName: 'Alex Zeta',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    const contact = await Contact.create({
      tenantId: tenant._id,
      phone: '15557654321',
      name: 'Zeta Customer',
    });
    const conv = await Conversation.create({
      tenantId: tenant._id,
      contactId: contact._id,
      whatsappNumberId: new Types.ObjectId(),
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      conversationWindowUntil: new Date(Date.now() + 86400000),
    });

    // Call assign with agentId: 'me'
    const { req, res } = mockReqRes({
      user: { id: user._id.toString(), role: user.role, email: user.email },
      tenantId: tenant._id,
      params: { id: conv._id.toString() },
      body: { agentId: 'me' },
    });

    await assignConversation(req, res);

    assert.strictEqual(res.getStatus(), 200);
    const body = res.getBody();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.conversation.assignmentStatus, 'ASSIGNED');
    assert.ok(body.conversation.assignedAgentId);

    // Verify DB state
    const updatedConv = await Conversation.findById(conv._id);
    assert.strictEqual(updatedConv?.assignmentStatus, 'ASSIGNED');

    const agent = await Agent.findOne({ tenantId: tenant._id, userId: user._id });
    assert.ok(agent);
    assert.strictEqual(String(updatedConv?.assignedAgentId), String(agent._id));
  });

  await suite.test('8. Authorized active agent can reply to conversation without warning', async () => {
    const tenant = await Tenant.create({ name: 'Eta Tenant', slug: 'eta-tenant', status: 'ACTIVE' });
    const user = await User.create({
      tenantId: tenant._id,
      email: 'alex@eta.com',
      displayName: 'Alex Eta',
      role: 'ADMIN',
      status: 'ACTIVE',
    });

    // Register active phone number for tenant
    const waba = await WhatsAppAccount.create({
      tenantId: tenant._id,
      wabaId: 'waba_eta_123',
      name: 'Eta Account',
      accessToken: 'EAAG_mock_access_token_eta',
      businessVerificationStatus: 'VERIFIED',
      accountReviewStatus: 'APPROVED',
      status: 'ACTIVE',
    });
    const numberDoc = await WhatsAppNumber.create({
      tenantId: tenant._id,
      whatsappAccountId: waba._id,
      phoneNumberId: 'phone_eta_123',
      displayPhoneNumber: '+15550001111',
      verifiedName: 'Eta Biz',
      qualityRating: 'GREEN',
      status: 'CONNECTED',
    });

    const contact = await Contact.create({
      tenantId: tenant._id,
      phone: '15553334444',
      name: 'Customer Eta',
    });
    const conv = await Conversation.create({
      tenantId: tenant._id,
      contactId: contact._id,
      whatsappNumberId: numberDoc._id,
      status: 'OPEN',
      conversationWindowUntil: new Date(Date.now() + 86400000),
    });

    const { req, res } = mockReqRes({
      user: { id: user._id.toString(), role: user.role, email: user.email },
      tenantId: tenant._id,
      params: { id: conv._id.toString() },
      body: { message: 'Hello customer, Alex here from support.' },
    });

    await sendHumanMessage(req, res);

    assert.strictEqual(res.getStatus(), 200);
    const body = res.getBody();
    assert.strictEqual(body.success, true);
    assert.ok(body.message);
    assert.strictEqual(body.message.body, 'Hello customer, Alex here from support.');

    // Verify Agent profile was cleanly established
    const agent = await Agent.findOne({ tenantId: tenant._id, userId: user._id });
    assert.ok(agent);
    assert.strictEqual(agent.role, 'ADMIN');
    assert.strictEqual(agent.status, 'ACTIVE');
  });
});
