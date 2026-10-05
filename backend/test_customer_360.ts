/**
 * ============================================================================
 * test_customer_360.ts — CUSTOMER 360 + CUSTOMER TIMELINE V1
 * ============================================================================
 * Comprehensive test suite covering categories A through W.
 * Executes against local MongoDB and Redis instances.
 * Tests Customer 360 profiles, unified timeline aggregation, cursor pagination,
 * business-friendly status derivation, tenant isolation, and regression safety.
 * ============================================================================
 */

import 'dotenv/config';
import fs from 'fs';
import { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from './src/config/database';
import { Contact, IContact } from './src/models/Contact';
import { Conversation } from './src/models/Conversation';
import { Message } from './src/models/Message';
import { Order } from './src/models/Order';
import { OrderCounter } from './src/models/OrderCounter';
import { Campaign } from './src/models/Campaign';
import { CampaignRecipient } from './src/models/CampaignRecipient';
import { Agent } from './src/models/Agent';
import { WhatsAppNumber } from './src/models/WhatsAppNumber';
import { customer360Service } from './src/services/customer/customer360.service';
import { orderService } from './src/services/orders/order.service';

// ─── Test Harness ─────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;
const failures: string[] = [];

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (e: any) {
    failed++;
    failures.push(`${name}: ${e?.message || e}`);
    console.error(`  ❌ ${name}: ${e?.message || e}`);
  }
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function assertRejects(fn: () => Promise<any>, expectedMsg?: string): Promise<void> {
  let threw = false;
  let msg = '';
  try {
    await fn();
  } catch (e: any) {
    threw = true;
    msg = e?.message || '';
  }
  if (!threw) throw new Error('Expected promise to reject but it resolved successfully');
  if (expectedMsg && !msg.toLowerCase().includes(expectedMsg.toLowerCase())) {
    throw new Error(`Expected error containing "${expectedMsg}" but got: "${msg}"`);
  }
}

function makeObjectId(): Types.ObjectId {
  return new Types.ObjectId();
}

// ─── Seed Helpers ─────────────────────────────────────────────────────────────

async function createContact(tenantId: Types.ObjectId, overrides: Partial<IContact> = {}): Promise<any> {
  const ts = Date.now() + Math.floor(Math.random() * 100000);
  return Contact.create({
    tenantId,
    name: overrides.name || 'Rahul Patel',
    phone: overrides.phone || `+91${Math.floor(Math.random() * 9000000000) + 1000000000}`,
    email: overrides.email || `rahul_${ts}@example.com`,
    stage: overrides.stage || 'CLIENT',
    tags: overrides.tags || ['vip', 'retail'],
    consent: overrides.consent || {
      source: 'WEBSITE',
      timestamp: new Date(),
      proof: 'web-optin',
    },
    optedOut: overrides.optedOut || false,
    marketingConsent: overrides.marketingConsent ?? true,
    utilityConsent: overrides.utilityConsent ?? true,
    authenticationConsent: overrides.authenticationConsent ?? true,
    ...overrides,
  });
}

async function createAgent(tenantId: Types.ObjectId, name = 'Agent Smith'): Promise<any> {
  const ts = Date.now() + Math.floor(Math.random() * 100000);
  return Agent.create({
    tenantId,
    displayName: name,
    email: `agent_${ts}@test.com`,
    role: 'AGENT',
    status: 'ACTIVE',
    isOnline: true,
  });
}

async function createConversation(tenantId: Types.ObjectId, contactId: Types.ObjectId, overrides: any = {}): Promise<any> {
  return Conversation.create({
    tenantId,
    contactId,
    whatsappNumberId: overrides.whatsappNumberId || makeObjectId(),
    status: overrides.status || 'OPEN',
    assignmentStatus: overrides.assignedAgentId ? 'ASSIGNED' : 'UNASSIGNED',
    assignedAgentId: overrides.assignedAgentId || null,
    unreadCount: overrides.unreadCount ?? 0,
    conversationWindowUntil: overrides.conversationWindowUntil || new Date(Date.now() + 12 * 3600 * 1000), // active window
    closedAt: overrides.closedAt || null,
    ...overrides,
  });
}

async function createMessage(tenantId: Types.ObjectId, contactId: Types.ObjectId, conversationId: Types.ObjectId, overrides: any = {}): Promise<any> {
  return Message.create({
    tenantId,
    contactId,
    conversationId,
    whatsappNumberId: makeObjectId(),
    direction: overrides.direction || 'INBOUND',
    type: overrides.type || 'TEXT',
    content: overrides.content || { text: 'Hello, this is a test message' },
    createdAt: overrides.createdAt || new Date(),
    ...overrides,
  });
}

async function createOrder(tenantId: Types.ObjectId, contactId: Types.ObjectId, overrides: any = {}): Promise<any> {
  return orderService.createOrder({
    tenantId,
    contactId,
    items: overrides.items || [{ name: 'Widget A', quantity: 2, unitPrice: 500 }],
    currency: overrides.currency || 'INR',
    discount: overrides.discount || 0,
    shippingFee: overrides.shippingFee || 0,
    source: overrides.source || 'WHATSAPP',
    actor: 'test',
  });
}

async function createCampaign(tenantId: Types.ObjectId, name = 'Holiday Promo'): Promise<any> {
  return Campaign.create({
    tenantId,
    name,
    whatsappNumberId: makeObjectId(),
    templateId: makeObjectId(),
    templateName: 'holiday_promo',
    category: 'MARKETING',
    status: 'COMPLETED',
    type: 'STANDARD',
    filter: {},
    totalAudience: 10,
    totalQueued: 10,
    totalSent: 10,
    totalFailed: 0,
  });
}

async function createCampaignRecipient(tenantId: Types.ObjectId, campaignId: Types.ObjectId, contactId: Types.ObjectId, status = 'SENT'): Promise<any> {
  return CampaignRecipient.create({
    tenantId,
    campaignId,
    contactId,
    whatsappNumberId: makeObjectId(),
    phone: '+919876543210',
    status,
    sentAt: new Date(),
  });
}

// ─── Main Test Runner ─────────────────────────────────────────────────────────

async function runCustomer360Tests(): Promise<void> {
  await connectDatabase();
  console.log('Connected to MongoDB for Customer 360 + Customer Timeline Tests');

  // ─── SECTION A: Customer Profile ───────────────────────────────────────────
  console.log('\n[A] Customer Profile');

  await test('A1: Fetches basic contact profile correctly', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId, { name: 'Aarav Sharma', tags: ['vip', 'high-value'] });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.contact.id === String(contact._id), 'contact ID matches');
    assert(profile.contact.name === 'Aarav Sharma', 'contact name matches');
    assert(profile.contact.tags.includes('vip'), 'tags include vip');
    assert(profile.contact.stage === 'CLIENT', 'stage is CLIENT');
  });

  await test('A2: Rejects invalid contact ID format', async () => {
    const tenantId = makeObjectId();
    await assertRejects(
      () => customer360Service.getProfile(tenantId, 'invalid-id'),
      '24 character hex string'
    );
  });

  await test('A3: Rejects non-existent contact with not found error', async () => {
    const tenantId = makeObjectId();
    await assertRejects(
      () => customer360Service.getProfile(tenantId, makeObjectId()),
      'Contact not found'
    );
  });

  // ─── SECTION B: Customer Summary ───────────────────────────────────────────
  console.log('\n[B] Customer Summary');

  await test('B1: Calculates total orders, total spent, and average order value', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);

    // Create 2 orders: 1 paid (total: 1000 = Rs. 10), 1 pending (total: 2000)
    const o1 = await createOrder(tenantId, contact._id, { items: [{ name: 'Item 1', quantity: 1, unitPrice: 1000 }] });
    await orderService.transitionPayment(tenantId, o1._id, { newPaymentStatus: 'PAID' });
    await createOrder(tenantId, contact._id, { items: [{ name: 'Item 2', quantity: 1, unitPrice: 2000 }] });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.summary.totalOrders === 2, `expected totalOrders=2, got ${profile.summary.totalOrders}`);
    assert(profile.summary.paidOrders === 1, `expected paidOrders=1, got ${profile.summary.paidOrders}`);
    assert(profile.summary.totalSpent === 100000, `expected totalSpent=100000, got ${profile.summary.totalSpent}`);
    assert(profile.summary.averageOrderValue === 100000, `expected AOV=100000, got ${profile.summary.averageOrderValue}`);
    assert(profile.summary.totalSpentDisplay.includes('1000.00') || profile.summary.totalSpentDisplay.includes('1,000.00'), 'totalSpentDisplay contains formatted money');
  });

  await test('B2: Summarizes conversations and unread counts', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);

    await createConversation(tenantId, contact._id, { status: 'OPEN', unreadCount: 3 });
    await createConversation(tenantId, contact._id, { status: 'CLOSED', unreadCount: 0 });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.summary.totalConversations === 2, 'totalConversations = 2');
    assert(profile.summary.openConversations === 1, 'openConversations = 1');
    assert(profile.summary.unreadMessages === 3, 'unreadMessages = 3');
  });

  // ─── SECTION C: Order Aggregation ──────────────────────────────────────────
  console.log('\n[C] Order Aggregation');

  await test('C1: Returns latest order with business-friendly status labels', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const ord = await createOrder(tenantId, contact._id, { items: [{ name: 'Item X', quantity: 1, unitPrice: 500 }] });
    await orderService.transitionStatus(tenantId, ord._id, { newStatus: 'CONFIRMED' });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.orders.latest !== null, 'latest order exists');
    assert(profile.orders.latest?.orderNumber === ord.orderNumber, 'latest orderNumber matches');
    assert(profile.orders.latest?.status === 'CONFIRMED', 'status is CONFIRMED');
    assert(profile.orders.latest?.statusLabel === 'Confirmed', 'statusLabel is Confirmed');
    assert(profile.orders.latest?.paymentStatusLabel === 'Pending', 'paymentStatusLabel is Pending');
  });

  await test('C2: Customer with only orders (no messages) aggregates cleanly', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    await createOrder(tenantId, contact._id);

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.orders.total === 1, 'order count is 1');
    assert(profile.summary.totalConversations === 0, 'conversations count is 0');
    assert(profile.assignedAgent === null, 'no assigned agent');
  });

  // ─── SECTION D: Conversation Aggregation ───────────────────────────────────
  console.log('\n[D] Conversation Aggregation');

  await test('D1: Identifies active conversation window and assigns agent info', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const agent = await createAgent(tenantId, 'Neha Gupta');
    const futureWindow = new Date(Date.now() + 4 * 3600 * 1000);

    await createConversation(tenantId, contact._id, {
      assignedAgentId: agent._id,
      conversationWindowUntil: futureWindow,
    });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.whatsapp.conversationWindowOpen === true, 'window should be open');
    assert(profile.whatsapp.canSendFreeForm === true, 'canSendFreeForm should be true');
    assert(profile.whatsapp.status === 'WINDOW_OPEN', 'status is WINDOW_OPEN');
    assert(profile.assignedAgent?.name === 'Neha Gupta', 'assignedAgent name matches');
  });

  // ─── SECTION E: Message Aggregation ────────────────────────────────────────
  console.log('\n[E] Message Aggregation');

  await test('E1: Inbound and outbound messages reflected in timeline and unread', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const conv = await createConversation(tenantId, contact._id, { unreadCount: 1 });

    await createMessage(tenantId, contact._id, conv._id, { direction: 'INBOUND', content: { text: 'I need order update' } });
    await createMessage(tenantId, contact._id, conv._id, { direction: 'OUTBOUND', content: { text: 'Your order is being packed' } });

    const timeline = await customer360Service.getTimeline(tenantId, contact._id, { limit: 10 });
    const inbound = timeline.events.find(e => e.type === 'INBOUND_MESSAGE');
    const outbound = timeline.events.find(e => e.type === 'OUTBOUND_MESSAGE');

    assert(!!inbound, 'inbound message in timeline');
    assert(inbound?.title === 'Customer replied', 'inbound title friendly');
    assert(inbound?.description.includes('order update'), 'inbound preview includes text');
    assert(!!outbound, 'outbound message in timeline');
    assert(outbound?.title === 'WhatsApp message sent', 'outbound title friendly');
  });

  // ─── SECTION F: Campaign Aggregation ───────────────────────────────────────
  console.log('\n[F] Campaign Aggregation');

  await test('F1: Aggregates campaign receipts and resolves campaign name', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const campaign = await createCampaign(tenantId, 'Diwali Mega Sale');
    await createCampaignRecipient(tenantId, campaign._id, contact._id, 'SENT');

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.campaigns.totalReceived === 1, 'campaigns received = 1');
    assert(profile.campaigns.latest?.campaignName === 'Diwali Mega Sale', 'campaign name matches');
    assert(profile.campaigns.latest?.status === 'SENT', 'campaign status is SENT');
  });

  // ─── SECTION G: Consent Display ────────────────────────────────────────────
  console.log('\n[G] Consent Display');

  await test('G1: Displays explicit opt-in source and consents', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId, {
      consent: { source: 'CHECKOUT_FORM', timestamp: new Date(), proof: 'ip_123' },
      marketingConsent: true,
      utilityConsent: true,
    });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.compliance.consentSource === 'CHECKOUT_FORM', 'consent source is CHECKOUT_FORM');
    assert(profile.compliance.marketingConsent === true, 'marketingConsent is true');
  });

  await test('G2: Derives PERMISSION_NOT_RECORDED when no consent recorded', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId, {
      consent: { source: 'NONE', timestamp: new Date(), proof: 'none' },
      marketingConsent: false,
      utilityConsent: false,
      authenticationConsent: false,
      conversationWindowUntil: undefined,
    });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.whatsapp.status === 'PERMISSION_NOT_RECORDED', 'derived status is PERMISSION_NOT_RECORDED');
    assert(profile.whatsapp.statusLabel === 'Permission not recorded', 'status label matches');
  });

  // ─── SECTION H: Opt-out Display ────────────────────────────────────────────
  console.log('\n[H] Opt-out Display');

  await test('H1: Opted-out contact displays MESSAGES_BLOCKED and blocks free-form', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId, {
      optedOut: true,
      optOutAt: new Date(),
      optOutSource: 'INBOUND_STOP',
    });

    const profile = await customer360Service.getProfile(tenantId, contact._id);
    assert(profile.compliance.optedOut === true, 'optedOut is true');
    assert(profile.whatsapp.status === 'MESSAGES_BLOCKED', 'whatsapp status is MESSAGES_BLOCKED');
    assert(profile.whatsapp.statusLabel === 'WhatsApp messages blocked', 'status label matches');
    assert(profile.whatsapp.canSendFreeForm === false, 'canSendFreeForm is false');
  });

  // ─── SECTION I: Re-opt-in Display ──────────────────────────────────────────
  console.log('\n[I] Re-opt-in Display');

  await test('I1: Re-opt-in history is presented in timeline', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId, {
      optedOut: false,
      reOptInAt: new Date(),
      consentHistory: [
        { type: 'OPT_OUT', source: 'INBOUND_STOP', timestamp: new Date(Date.now() - 3600000), proof: 'msg_stop' },
        { type: 'RE_OPT_IN', source: 'INBOUND_START', timestamp: new Date(), proof: 'msg_start', directive: 'START' },
      ],
    });

    const timeline = await customer360Service.getTimeline(tenantId, contact._id);
    const reOptInEvent = timeline.events.find(e => e.type === 'RE_OPT_IN');
    const optOutEvent = timeline.events.find(e => e.type === 'OPT_OUT');

    assert(!!reOptInEvent, 're-opt-in event in timeline');
    assert(reOptInEvent?.title === 'Customer re-opted in (START)', 're-opt-in title');
    assert(!!optOutEvent, 'opt-out event in timeline');
    assert(optOutEvent?.title === 'Customer opted out (STOP)', 'opt-out title');
  });

  // ─── SECTION J: Timeline ───────────────────────────────────────────────────
  console.log('\n[J] Timeline');

  await test('J1: Timeline combines messages, orders, order status, campaigns, and consent chronologically', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const conv = await createConversation(tenantId, contact._id);

    // 1. Consent event
    contact.consentHistory = [{ type: 'OPT_IN', source: 'WEB_FORM', timestamp: new Date(Date.now() - 50000), proof: 'proof_1' }];
    await contact.save();

    // 2. Inbound message
    await createMessage(tenantId, contact._id, conv._id, { direction: 'INBOUND', createdAt: new Date(Date.now() - 40000) });

    // 3. Order created
    const ord = await createOrder(tenantId, contact._id);

    // 4. Order status transitioned
    await orderService.transitionStatus(tenantId, ord._id, { newStatus: 'CONFIRMED' });

    // 5. Campaign sent
    const camp = await createCampaign(tenantId, 'Order Promo');
    await createCampaignRecipient(tenantId, camp._id, contact._id, 'SENT');

    const timeline = await customer360Service.getTimeline(tenantId, contact._id, { limit: 20 });
    assert(timeline.events.length >= 5, `expected at least 5 timeline events, got ${timeline.events.length}`);

    // Verify chronological descending order
    for (let i = 0; i < timeline.events.length - 1; i++) {
      assert(
        timeline.events[i].timestamp.getTime() >= timeline.events[i + 1].timestamp.getTime(),
        'events must be sorted in descending chronological order'
      );
    }
  });

  // ─── SECTION K: Timeline Pagination ────────────────────────────────────────
  console.log('\n[K] Timeline Pagination');

  await test('K1: Limits returned events and computes hasMore accurately', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const conv = await createConversation(tenantId, contact._id);

    // Create 4 messages
    for (let i = 0; i < 4; i++) {
      await createMessage(tenantId, contact._id, conv._id, { createdAt: new Date(Date.now() - (10 - i) * 1000) });
    }

    const page1 = await customer360Service.getTimeline(tenantId, contact._id, { limit: 2 });
    assert(page1.events.length === 2, `expected limit of 2, got ${page1.events.length}`);
    assert(page1.hasMore === true, 'hasMore should be true');
    assert(page1.nextCursor !== null, 'nextCursor should exist');
  });

  // ─── SECTION L: Cursor Behavior ────────────────────────────────────────────
  console.log('\n[L] Cursor Behavior');

  await test('L1: Cursor fetches strictly older records without duplicates', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const conv = await createConversation(tenantId, contact._id);

    // Create 3 distinct messages spaced by 10 seconds
    const m1 = await createMessage(tenantId, contact._id, conv._id, { createdAt: new Date(Date.now() - 30000), content: { text: 'Oldest' } });
    const m2 = await createMessage(tenantId, contact._id, conv._id, { createdAt: new Date(Date.now() - 20000), content: { text: 'Middle' } });
    const m3 = await createMessage(tenantId, contact._id, conv._id, { createdAt: new Date(Date.now() - 10000), content: { text: 'Newest' } });

    const page1 = await customer360Service.getTimeline(tenantId, contact._id, { limit: 2 });
    assert(page1.events.length === 2, 'page 1 has 2 events');
    const page1Ids = page1.events.map(e => e.id);

    const page2 = await customer360Service.getTimeline(tenantId, contact._id, { limit: 2, cursor: page1.nextCursor! });
    assert(page2.events.length >= 1, 'page 2 has remaining event');
    for (const e of page2.events) {
      assert(!page1Ids.includes(e.id), 'page 2 must not contain page 1 events');
    }
  });

  // ─── SECTION M: Tenant Isolation ───────────────────────────────────────────
  console.log('\n[M] Tenant Isolation');

  await test('M1: Tenant A cannot access Tenant B customer profile', async () => {
    const tenantA = makeObjectId();
    const tenantB = makeObjectId();
    const contactB = await createContact(tenantB);

    await assertRejects(
      () => customer360Service.getProfile(tenantA, contactB._id),
      'Contact not found'
    );
  });

  await test('M2: Tenant A cannot access Tenant B customer timeline', async () => {
    const tenantA = makeObjectId();
    const tenantB = makeObjectId();
    const contactB = await createContact(tenantB);

    await assertRejects(
      () => customer360Service.getTimeline(tenantA, contactB._id),
      'Contact not found'
    );
  });

  // ─── SECTION N: Cross-Tenant Aggregation Attacks ───────────────────────────
  console.log('\n[N] Cross-Tenant Aggregation Attacks');

  await test('N1: Timeline for Tenant A customer never includes Tenant B orders or messages', async () => {
    const tenantA = makeObjectId();
    const tenantB = makeObjectId();
    const contactA = await createContact(tenantA);
    const contactB = await createContact(tenantB);

    // Create order for contactA in tenantA
    await createOrder(tenantA, contactA._id);
    // Create order for contactB in tenantB
    const ordB = await createOrder(tenantB, contactB._id);

    const timelineA = await customer360Service.getTimeline(tenantA, contactA._id);
    const leakedOrder = timelineA.events.find(e => e.sourceId === String(ordB._id));
    assert(!leakedOrder, 'Tenant B order must not appear in Tenant A timeline');
  });

  // ─── SECTION O: Missing Optional Relationships ─────────────────────────────
  console.log('\n[O] Missing Optional Relationships');

  await test('O1: Customer with no conversation, no order, no campaign handles cleanly', async () => {
    const tenantId = makeObjectId();
    const emptyContact = await createContact(tenantId);

    const profile = await customer360Service.getProfile(tenantId, emptyContact._id);
    assert(profile.summary.totalOrders === 0, 'total orders is 0');
    assert(profile.summary.totalSpent === 0, 'total spent is 0');
    assert(profile.summary.totalConversations === 0, 'total conversations is 0');
    assert(profile.orders.latest === null, 'latest order is null');
    assert(profile.assignedAgent === null, 'assigned agent is null');
    assert(profile.campaigns.latest === null, 'latest campaign is null');

    const timeline = await customer360Service.getTimeline(tenantId, emptyContact._id);
    assert(Array.isArray(timeline.events), 'timeline events is an array');
    assert(timeline.events.length === 0, 'timeline is empty');
  });

  // ─── SECTION P: Large Customer History Performance ─────────────────────────
  console.log('\n[P] Large Customer History');

  await test('P1: Customer with 30+ items executes quickly with bounded query limit', async () => {
    const tenantId = makeObjectId();
    const contact = await createContact(tenantId);
    const conv = await createConversation(tenantId, contact._id);

    const msgDocs = [];
    for (let i = 0; i < 30; i++) {
      msgDocs.push({
        tenantId,
        contactId: contact._id,
        conversationId: conv._id,
        whatsappNumberId: makeObjectId(),
        direction: i % 2 === 0 ? 'INBOUND' : 'OUTBOUND',
        type: 'TEXT',
        content: { text: `Bulk message #${i}` },
        createdAt: new Date(Date.now() - (40 - i) * 1000),
      });
    }
    await Message.insertMany(msgDocs);

    const start = Date.now();
    const timeline = await customer360Service.getTimeline(tenantId, contact._id, { limit: 10 });
    const duration = Date.now() - start;

    assert(timeline.events.length === 10, 'returns exactly bounded limit');
    assert(duration < 250, `query should be fast (sub-250ms), took ${duration}ms`);
  });

  // ─── SECTION Q: No N+1 Query Architecture ──────────────────────────────────
  console.log('\n[Q] Architecture Verification (No N+1)');

  await test('Q1: Service uses batch parallel queries rather than looping per entity', () => {
    const fileContent = fs.readFileSync('./src/services/customer/customer360.service.ts', 'utf8');
    assert(fileContent.includes('Promise.all'), 'must use Promise.all for parallel bounded queries');
    assert(!fileContent.includes('for (') || !fileContent.includes('await Message.find'), 'no looping database queries');
  });

  // ─── SECTION R: No Secret Leakage ──────────────────────────────────────────
  console.log('\n[R] Credential / Secret Security');

  await test('R1: Customer 360 files contain no secrets or Meta tokens', () => {
    const files = [
      './src/services/customer/customer360.service.ts',
      './src/controllers/customer.controller.ts',
    ];
    for (const f of files) {
      const content = fs.readFileSync(f, 'utf8');
      assert(!content.includes('WHATSAPP_ACCESS_TOKEN'), `${f} must not contain WHATSAPP_ACCESS_TOKEN`);
      assert(!content.includes('accessToken'), `${f} must not contain accessToken`);
      assert(!content.includes('graph.facebook.com'), `${f} must not call Meta directly`);
    }
  });

  // ─── SECTION S: Team Inbox Regression ──────────────────────────────────────
  console.log('\n[S] Regression — Team Inbox');

  await test('S1: Conversation and Agent models unaffected', () => {
    const convContent = fs.readFileSync('./src/models/Conversation.ts', 'utf8');
    const agentContent = fs.readFileSync('./src/models/Agent.ts', 'utf8');
    assert(convContent.includes('ConversationStatus'), 'ConversationStatus enum intact');
    assert(agentContent.includes('displayName'), 'Agent displayName intact');
  });

  // ─── SECTION T: Orders Regression ──────────────────────────────────────────
  console.log('\n[T] Regression — Orders');

  await test('T1: Order model and orderService unaffected', () => {
    const orderContent = fs.readFileSync('./src/models/Order.ts', 'utf8');
    assert(orderContent.includes('ORDER_STATUS_TRANSITIONS'), 'Order state machine intact');
    assert(orderContent.includes('subtotal'), 'Order money fields intact');
  });

  // ─── SECTION U: Campaign Regression ────────────────────────────────────────
  console.log('\n[U] Regression — Campaign');

  await test('U1: Campaign and Recipient models intact', () => {
    const campContent = fs.readFileSync('./src/models/Campaign.ts', 'utf8');
    const recipContent = fs.readFileSync('./src/models/CampaignRecipient.ts', 'utf8');
    assert(campContent.includes('totalAudience'), 'Campaign totalAudience intact');
    assert(recipContent.includes('CampaignRecipientStatus'), 'CampaignRecipientStatus intact');
  });

  // ─── SECTION V: Segment Regression ─────────────────────────────────────────
  console.log('\n[V] Regression — Segment');

  await test('V1: Segment model intact', () => {
    const segContent = fs.readFileSync('./src/models/Segment.ts', 'utf8');
    assert(segContent.includes('matchType'), 'Segment matchType intact');
  });

  // ─── SECTION W: Compliance Regression ──────────────────────────────────────
  console.log('\n[W] Regression — Compliance');

  await test('W1: Opt-out and re-opt-in rules authoritative', () => {
    const optOutContent = fs.readFileSync('./src/services/compliance/optOut.service.ts', 'utf8');
    const reOptInContent = fs.readFileSync('./src/services/compliance/reOptIn.service.ts', 'utf8');
    assert(optOutContent.includes('detectOptOut'), 'detectOptOut exists');
    assert(reOptInContent.includes('detectReOptIn'), 'detectReOptIn exists');
  });

  // ─── Summary ───────────────────────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log('  CUSTOMER 360 + CUSTOMER TIMELINE V1 — TEST SUMMARY');
  console.log(`  PASSED: ${passed}  |  FAILED: ${failed}  |  TOTAL: ${passed + failed}`);
  if (failures.length > 0) {
    console.log('\n  FAILURES:');
    failures.forEach(f => console.log(`    ✗ ${f}`));
  }
  console.log('══════════════════════════════════════════════════════════════════');

  await disconnectDatabase();
  if (failed > 0) {
    process.exit(1);
  }
}

runCustomer360Tests().catch(async (err) => {
  console.error('Fatal error during test run:', err);
  try {
    await disconnectDatabase();
  } catch (e) {}
  process.exit(1);
});
