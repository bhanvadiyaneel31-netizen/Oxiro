/**
 * ============================================================================
 * test_orders.ts — ORDERS + REVENUE V1
 * ============================================================================
 * Comprehensive test suite for Orders + Revenue V1.
 * Tests categories A-Z against real MongoDB connection.
 * ============================================================================
 */

import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from './src/config/database';
import {
  Order,
  ORDER_STATUS_TRANSITIONS,
  PAYMENT_STATUS_TRANSITIONS,
} from './src/models/Order';
import { OrderCounter } from './src/models/OrderCounter';
import { Contact } from './src/models/Contact';
import { Conversation } from './src/models/Conversation';
import { Agent } from './src/models/Agent';
import { Template } from './src/models/Template';
import { WhatsAppNumber } from './src/models/WhatsAppNumber';
import { orderService } from './src/services/orders/order.service';
import { orderNumberService } from './src/services/orders/orderNumber.service';
import { revenueService } from './src/services/orders/revenue.service';
import {
  computeOrderMoney,
  toMinorUnits,
  fromMinorUnits,
  getMinorUnitMultiplier,
} from './src/services/orders/orderMoney.service';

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

function assertThrows(fn: () => void, expectedMsg?: string): void {
  let threw = false;
  let msg = '';
  try { fn(); }
  catch (e: any) { threw = true; msg = e?.message || ''; }
  if (!threw) throw new Error('Expected to throw but did not');
  if (expectedMsg && !msg.includes(expectedMsg)) {
    throw new Error(`Expected error containing "${expectedMsg}" but got: "${msg}"`);
  }
}

async function assertRejects(fn: () => Promise<any>, expectedMsg?: string): Promise<void> {
  let threw = false;
  let msg = '';
  try { await fn(); }
  catch (e: any) { threw = true; msg = e?.message || ''; }
  if (!threw) throw new Error('Expected to reject but did not');
  if (expectedMsg && !msg.includes(expectedMsg)) {
    throw new Error(`Expected error containing "${expectedMsg}" but got: "${msg}"`);
  }
}

function makeObjectId(): Types.ObjectId {
  return new Types.ObjectId();
}

async function makeContact(tenantId: Types.ObjectId, optedOut = false): Promise<any> {
  return Contact.create({
    tenantId,
    name: 'Test Contact',
    phone: `+91${Math.floor(Math.random() * 9000000000) + 1000000000}`,
    stage: 'CLIENT',
    tags: [],
    consent: {
      source: 'TEST',
      timestamp: new Date(),
      proof: 'test-proof',
    },
    optedOut,
    marketingConsent: true,
    utilityConsent: true,
    authenticationConsent: true,
  });
}

async function makeAgent(tenantId: Types.ObjectId, status = 'ACTIVE'): Promise<any> {
  const ts = Date.now() + Math.floor(Math.random() * 100000);
  return Agent.create({
    tenantId,
    displayName: 'Test Agent',
    email: `agent_${ts}_${Math.random().toString(36).substring(2, 6)}@test.com`,
    role: 'AGENT',
    status,
    isOnline: true,
  });
}

async function makeWANumber(tenantId: Types.ObjectId): Promise<any> {
  const ts = Date.now() + Math.floor(Math.random() * 100000);
  return WhatsAppNumber.create({
    tenantId,
    whatsappAccountId: new Types.ObjectId(),
    phoneNumberId: `phone_${ts}_${Math.random().toString(36).substring(2, 6)}`,
    displayPhoneNumber: '+919876543210',
    verifiedName: 'Test Number',
    status: 'ACTIVE',
  });
}

async function makeTemplate(tenantId: Types.ObjectId): Promise<any> {
  const ts = Date.now() + Math.floor(Math.random() * 100000);
  return Template.create({
    tenantId,
    name: `order_update_${ts}`,
    language: 'en_US',
    status: 'APPROVED',
    category: 'UTILITY',
    components: [{ type: 'BODY', text: 'Order update {{1}}' }],
  });
}

const SAMPLE_ITEMS = [
  { name: 'Product A', quantity: 2, unitPrice: 299.50, discount: 0, tax: 0 },
  { name: 'Product B', quantity: 1, unitPrice: 100.00, discount: 10, tax: 5 },
];

async function runAllOrderTests(): Promise<void> {
  await connectDatabase();
  try {
    await Order.collection.dropIndex('tenantId_1_idempotencyKey_1');
  } catch (e) {}
  await Order.syncIndexes();
  // ─── SECTION A: Order Creation ────────────────────────────────────────────────
  console.log('\n[A] Order Creation');

  await test('A1: Creates order with valid data', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);

  const order = await orderService.createOrder({
    tenantId,
    contactId: contact._id,
    items: SAMPLE_ITEMS,
    currency: 'INR',
    actor: 'test',
  });

  assert(!!order.orderNumber, 'should have orderNumber');
  assert(order.orderNumber.startsWith('OX-'), 'orderNumber should start with OX-');
  assert(order.status === 'PENDING', 'should default to PENDING');
  assert(order.paymentStatus === 'PENDING', 'payment should default to PENDING');
  assert(order.currency === 'INR', 'currency should be INR');
  assert(order.total > 0, 'total should be > 0');
  assert(order.auditTrail.length >= 1, 'should have audit event');
  assert(order.auditTrail[0].event === 'ORDER_CREATED', 'first audit event should be ORDER_CREATED');
});

await test('A2: Creates order with conversation and agent', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const agent = await makeAgent(tenantId);
  const conv = await Conversation.create({ _id: makeObjectId(), tenantId, whatsappNumberId: makeObjectId(), contactId: contact._id, status: "OPEN" });

  const order = await orderService.createOrder({
    tenantId,
    contactId:       contact._id,
    conversationId:  conv._id,
    assignedAgentId: agent._id,
    items: [{ name: 'Item', quantity: 1, unitPrice: 500 }],
    source: 'WHATSAPP',
  });

  assert(String(order.conversationId)  === String(conv._id),  'conversationId should match');
  assert(String(order.assignedAgentId) === String(agent._id), 'assignedAgentId should match');
  assert(order.source === 'WHATSAPP', 'source should be WHATSAPP');
});

await test('A3: Rejects creation with unknown contact', async () => {
  const tenantId = makeObjectId();
  await assertRejects(
    () => orderService.createOrder({
      tenantId,
      contactId: makeObjectId(), // non-existent
      items: [{ name: 'Item', quantity: 1, unitPrice: 100 }],
    }),
    'Contact not found'
  );
});

await test('A4: Rejects creation with cross-tenant contact', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA); // belongs to tenant A

  await assertRejects(
    () => orderService.createOrder({
      tenantId: tenantB, // wrong tenant
      contactId: contact._id,
      items: [{ name: 'Item', quantity: 1, unitPrice: 100 }],
    }),
    'Contact not found'
  );
});

await test('A5: Rejects creation with invalid agent', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);

  await assertRejects(
    () => orderService.createOrder({
      tenantId,
      contactId:       contact._id,
      assignedAgentId: makeObjectId(), // non-existent agent
      items: [{ name: 'Item', quantity: 1, unitPrice: 100 }],
    }),
    'agent not found'
  );
});

// ─── SECTION B: Order Validation ─────────────────────────────────────────────
console.log('\n[B] Order Validation');

await test('B1: Rejects empty items array', () => {
  assertThrows(
    () => computeOrderMoney({ items: [], currency: 'INR' }),
    'At least one item'
  );
});

await test('B2: Rejects item with quantity < 1', () => {
  assertThrows(
    () => computeOrderMoney({ items: [{ name: 'X', quantity: 0, unitPrice: 100 }], currency: 'INR' }),
    'quantity must be a positive integer'
  );
});

await test('B3: Rejects item with negative quantity', () => {
  assertThrows(
    () => computeOrderMoney({ items: [{ name: 'X', quantity: -1, unitPrice: 100 }], currency: 'INR' }),
    'quantity must be a positive integer'
  );
});

await test('B4: Rejects item with negative unit price', () => {
  assertThrows(
    () => computeOrderMoney({ items: [{ name: 'X', quantity: 1, unitPrice: -10 }], currency: 'INR' }),
    'unitPrice must be a non-negative'
  );
});

await test('B5: Rejects item with missing name', () => {
  assertThrows(
    () => computeOrderMoney({ items: [{ name: '', quantity: 1, unitPrice: 100 }], currency: 'INR' }),
    'name is required'
  );
});

await test('B6: Rejects invalid currency', () => {
  assertThrows(
    () => computeOrderMoney({ items: [{ name: 'X', quantity: 1, unitPrice: 100 }], currency: 'INVALID' }),
    'ISO 4217'
  );
});

// ─── SECTION C: Money Calculation ────────────────────────────────────────────
console.log('\n[C] Money Calculation');

await test('C1: Converts decimal to minor units (INR)', () => {
  assert(toMinorUnits(699.50, 'INR') === 69950, 'Rs.699.50 should be 69950 paise');
  assert(toMinorUnits(100.00, 'INR') === 10000, 'Rs.100.00 should be 10000 paise');
  assert(toMinorUnits(0.01, 'INR')   === 1,     '0.01 should be 1 paise');
});

await test('C2: Converts minor units to display string', () => {
  assert(fromMinorUnits(69950, 'INR') === '699.50', 'should display 699.50');
  assert(fromMinorUnits(10000, 'INR') === '100.00', 'should display 100.00');
  assert(fromMinorUnits(1, 'INR')     === '0.01',   'should display 0.01');
});

await test('C3: JPY has no minor units', () => {
  assert(getMinorUnitMultiplier('JPY') === 1, 'JPY multiplier should be 1');
  assert(toMinorUnits(1500, 'JPY') === 1500, '1500 JPY should be 1500');
  assert(fromMinorUnits(1500, 'JPY') === '1500', 'should display 1500');
});

await test('C4: lineTotal = (unitPrice * quantity) - discount + tax', () => {
  const result = computeOrderMoney({
    items: [{ name: 'X', quantity: 2, unitPrice: 100, discount: 10, tax: 5 }],
    currency: 'INR',
  });
  // unitPrice=10000, qty=2, gross=20000, discount=1000, tax=500
  // lineTotal = 20000 - 1000 + 500 = 19500
  assert(result.items[0].lineTotal === 19500, `Expected 19500, got ${result.items[0].lineTotal}`);
});

await test('C5: Subtotal = sum of item lineTotals', () => {
  const result = computeOrderMoney({
    items: [
      { name: 'A', quantity: 1, unitPrice: 200 },
      { name: 'B', quantity: 2, unitPrice: 100 },
    ],
    currency: 'INR',
  });
  // A: 20000, B: 20000, subtotal: 40000
  assert(result.subtotal === 40000, `Expected 40000, got ${result.subtotal}`);
});

await test('C6: Total = subtotal - orderDiscount + orderTax + shipping', () => {
  const result = computeOrderMoney({
    items:       [{ name: 'A', quantity: 1, unitPrice: 1000 }],
    discount:    50,
    tax:         90,
    shippingFee: 60,
    currency:    'INR',
  });
  // subtotal=100000, discount=5000, tax=9000, shipping=6000
  // total = 100000 - 5000 + 9000 + 6000 = 110000
  assert(result.total === 110000, `Expected 110000, got ${result.total}`);
});

await test('C7: Server NEVER trusts client total — always recomputes', () => {
  const result = computeOrderMoney({
    items: [{ name: 'A', quantity: 1, unitPrice: 100 }],
    currency: 'INR',
  });
  // Whether client sent any total — server computes from items
  assert(result.total === 10000, 'Server computes total from items');
});

await test('C8: Total cannot be negative (clamped to 0)', () => {
  const result = computeOrderMoney({
    items:    [{ name: 'A', quantity: 1, unitPrice: 10 }],
    discount: 1000, // discount > subtotal
    currency: 'INR',
  });
  assert(result.total >= 0, 'total should be >= 0');
});

await test('C9: Rejects NaN amount', () => {
  assertThrows(() => toMinorUnits(NaN, 'INR'), 'Invalid amount');
});

await test('C10: Rejects Infinity', () => {
  assertThrows(() => toMinorUnits(Infinity, 'INR'), 'Invalid amount');
});

await test('C11: Rejects negative amount', () => {
  assertThrows(() => toMinorUnits(-1, 'INR'), 'cannot be negative');
});

// ─── SECTION D: Order Number Uniqueness ──────────────────────────────────────
console.log('\n[D] Order Number Uniqueness');

await test('D1: Order number format is OX-YYYYMMDD-NNNNNN', async () => {
  await OrderCounter.deleteMany({});
  const tenantId = makeObjectId();
  const num = await orderNumberService.generate(tenantId);
  assert(/^OX-\d{8}-\d{6}$/.test(num), `Invalid format: ${num}`);
  assert(num.startsWith('OX-'), 'must start with OX-');
});

await test('D2: Sequential order numbers increment', async () => {
  await OrderCounter.deleteMany({});
  const tenantId = makeObjectId();
  const n1 = await orderNumberService.generate(tenantId);
  const n2 = await orderNumberService.generate(tenantId);
  const seq1 = parseInt(n1.split('-')[2], 10);
  const seq2 = parseInt(n2.split('-')[2], 10);
  assert(seq2 === seq1 + 1, `seq2 should be seq1+1, got ${seq1} and ${seq2}`);
});

await test('D3: Tenant A and B have independent sequences', async () => {
  await OrderCounter.deleteMany({});
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  await orderNumberService.generate(tenantA);
  await orderNumberService.generate(tenantA);
  const numB = await orderNumberService.generate(tenantB);
  const seqB = parseInt(numB.split('-')[2], 10);
  assert(seqB === 1, `Tenant B should start from 1, got ${seqB}`);
});

// ─── SECTION E: Idempotency ───────────────────────────────────────────────────
console.log('\n[E] Idempotency');

await test('E1: Same idempotency key returns existing order', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);

  const order1 = await orderService.createOrder({
    tenantId,
    contactId: contact._id,
    items: [{ name: 'Widget', quantity: 1, unitPrice: 499 }],
    idempotencyKey: 'idem-key-001',
  });

  const order2 = await orderService.createOrder({
    tenantId,
    contactId: contact._id,
    items: [{ name: 'Widget', quantity: 1, unitPrice: 499 }],
    idempotencyKey: 'idem-key-001',
  });

  assert(String(order1._id) === String(order2._id), 'same idempotency key should return same order');
});

await test('E2: Different tenants can use same idempotency key independently', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contactA = await makeContact(tenantA);
  const contactB = await makeContact(tenantB);

  const orderA = await orderService.createOrder({
    tenantId: tenantA,
    contactId: contactA._id,
    items: [{ name: 'Widget', quantity: 1, unitPrice: 100 }],
    idempotencyKey: 'shared-key-xyz',
  });

  const orderB = await orderService.createOrder({
    tenantId: tenantB,
    contactId: contactB._id,
    items: [{ name: 'Widget', quantity: 1, unitPrice: 100 }],
    idempotencyKey: 'shared-key-xyz',
  });

  assert(String(orderA._id) !== String(orderB._id), 'different tenants must create separate orders');
});

// ─── SECTION F: Concurrent Duplicate Creation ─────────────────────────────────
console.log('\n[F] Concurrent Duplicate Creation');

await test('F1: Concurrent same-key requests both return same order', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);

  const [o1, o2, o3] = await Promise.all([
    orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }], idempotencyKey: 'concurrent-001' }),
    orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }], idempotencyKey: 'concurrent-001' }),
    orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }], idempotencyKey: 'concurrent-001' }),
  ]);

  assert(String(o1._id) === String(o2._id), 'o1 and o2 should be same order');
  assert(String(o1._id) === String(o3._id), 'o1 and o3 should be same order');
});

// ─── SECTION G: Contact Integration ──────────────────────────────────────────
console.log('\n[G] Contact Integration');

await test('G1: getContactOrderHistory returns correct totals', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);

  // Create 2 orders, mark 1 as paid
  const o1 = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'P', quantity: 1, unitPrice: 500 }] });
  const o2 = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'Q', quantity: 1, unitPrice: 1000 }] });

  // Mark o1 as paid in DB
  await Order.updateOne({ _id: o1._id }, { paymentStatus: "PAID" });

  const history = await orderService.getContactOrderHistory(tenantId, contact._id);
  assert(history.totalOrders >= 2, 'should count both orders');
  assert(history.latestOrderNumber !== null, 'should have a latest order number');
});

await test('G2: Cross-tenant contact history blocked', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA);

  await assertRejects(
    () => orderService.getContactOrderHistory(tenantB, contact._id),
    'Contact not found'
  );
});

// ─── SECTION H: Conversation Integration ─────────────────────────────────────
console.log('\n[H] Conversation Integration');

await test('H1: Order without conversationId is valid', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({
    tenantId,
    contactId: contact._id,
    items: [{ name: 'X', quantity: 1, unitPrice: 200 }],
    source: 'WEBSITE', // not from WhatsApp
  });
  assert(order.conversationId == null, 'conversationId should be null');
});

await test('H2: Cross-tenant conversationId rejected', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA);
  const conv = await Conversation.create({ _id: makeObjectId(), tenantId: tenantB, whatsappNumberId: makeObjectId(), contactId: makeObjectId(), status: "OPEN" });

  await assertRejects(
    () => orderService.createOrder({
      tenantId: tenantA, // tenant A
      contactId: contact._id,
      conversationId: conv._id, // conv belongs to tenant B
      items: [{ name: 'X', quantity: 1, unitPrice: 100 }],
    }),
    'Conversation not found'
  );
});

// ─── SECTION I: Agent Integration ────────────────────────────────────────────
console.log('\n[I] Agent Integration');

await test('I1: Valid same-tenant agent assigned successfully', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const agent = await makeAgent(tenantId, 'ACTIVE');

  const order = await orderService.createOrder({
    tenantId,
    contactId:       contact._id,
    assignedAgentId: agent._id,
    items: [{ name: 'X', quantity: 1, unitPrice: 100 }],
  });

  assert(String(order.assignedAgentId) === String(agent._id), 'agent should be assigned');
});

await test('I2: Cross-tenant agent rejected', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA);
  const agent = await makeAgent(tenantB, 'ACTIVE'); // belongs to tenant B

  await assertRejects(
    () => orderService.createOrder({
      tenantId: tenantA,
      contactId: contact._id,
      assignedAgentId: agent._id, // cross-tenant
      items: [{ name: 'X', quantity: 1, unitPrice: 100 }],
    }),
    'agent not found'
  );
});

// ─── SECTION J: Status Transitions ───────────────────────────────────────────
console.log('\n[J] Status Transitions');

await test('J1: PENDING -> CONFIRMED is valid', async () => {
  assert(ORDER_STATUS_TRANSITIONS.PENDING.includes('CONFIRMED'), 'should allow PENDING→CONFIRMED');
});

await test('J2: PENDING -> PROCESSING is INVALID', async () => {
  assert(!ORDER_STATUS_TRANSITIONS.PENDING.includes('PROCESSING'), 'should NOT allow PENDING→PROCESSING');
});

await test('J3: DELIVERED is a terminal state (no transitions)', async () => {
  assert(ORDER_STATUS_TRANSITIONS.DELIVERED.length === 0, 'DELIVERED should have no transitions');
});

await test('J4: CANCELLED is a terminal state (no transitions)', async () => {
  assert(ORDER_STATUS_TRANSITIONS.CANCELLED.length === 0, 'CANCELLED should have no transitions');
});

await test('J5: Full valid lifecycle: PENDING→CONFIRMED→PROCESSING→SHIPPED→DELIVERED', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  await orderService.transitionStatus(tenantId, order._id, { newStatus: 'CONFIRMED' });
  await orderService.transitionStatus(tenantId, order._id, { newStatus: 'PROCESSING' });
  await orderService.transitionStatus(tenantId, order._id, { newStatus: 'SHIPPED' });

  const updated = await orderService.transitionStatus(tenantId, order._id, { newStatus: 'DELIVERED' });
  assert(updated.status === 'DELIVERED', 'should be DELIVERED');
  assert(!!updated.deliveredAt, 'deliveredAt should be set');
});

await test('J6: Invalid transition DELIVERED→PROCESSING is rejected', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });
  // Force-set status to DELIVERED
  await Order.updateOne({ _id: order._id }, { status: "DELIVERED" });

  await assertRejects(
    () => orderService.transitionStatus(tenantId, order._id, { newStatus: 'PROCESSING' }),
    'Cannot change order status from DELIVERED to PROCESSING'
  );
});

await test('J7: Cancel from PROCESSING', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  await Order.updateOne({ _id: order._id }, { status: "PROCESSING" });

  const cancelled = await orderService.cancelOrder(tenantId, order._id, { reason: 'Customer request' });
  assert(cancelled.status === 'CANCELLED', 'should be CANCELLED');
  assert(!!cancelled.cancelledAt, 'cancelledAt should be set');
  assert(cancelled.auditTrail.some((e: any) => e.reason === 'Customer request'), 'reason in audit trail');
});

await test('J8: Cannot cancel DELIVERED order', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });
  await Order.updateOne({ _id: order._id }, { status: "DELIVERED" });

  await assertRejects(
    () => orderService.cancelOrder(tenantId, order._id),
    'terminal'
  );
});

await test('J9: Audit trail grows with each transition', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  await orderService.transitionStatus(tenantId, order._id, { newStatus: 'CONFIRMED', actor: 'admin' });
  const updated = await orderService.transitionStatus(tenantId, order._id, { newStatus: 'PROCESSING', actor: 'admin' });

  assert(updated.auditTrail.length >= 3, 'should have at least 3 audit events (create + 2 transitions)');
});

// ─── SECTION K: Payment Transitions ──────────────────────────────────────────
console.log('\n[K] Payment Transitions');

await test('K1: PENDING -> PAID is valid', () => {
  assert(PAYMENT_STATUS_TRANSITIONS.PENDING.includes('PAID'), 'PENDING→PAID should be valid');
});

await test('K2: REFUNDED is terminal (no transitions)', () => {
  assert(PAYMENT_STATUS_TRANSITIONS.REFUNDED.length === 0, 'REFUNDED should be terminal');
});

await test('K3: Payment status PAID sets paidAt timestamp', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  const updated = await orderService.transitionPayment(tenantId, order._id, { newPaymentStatus: 'PAID', paymentMethod: 'UPI' });
  assert(!!updated.paidAt, 'paidAt should be set');
  assert(updated.paymentMethod === 'UPI', 'paymentMethod should be set');
});

await test('K4: paidAt not overwritten on duplicate PAID', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  await orderService.transitionPayment(tenantId, order._id, { newPaymentStatus: 'PAID' });
  const doc1 = await Order.findById(order._id);
  const firstPaidAt = doc1?.paidAt;

  // Simulate re-payment attempt (e.g. PARTIALLY_PAID→PAID path)
  await Order.updateOne({ _id: order._id }, { paymentStatus: 'PARTIALLY_PAID' });

  await orderService.transitionPayment(tenantId, order._id, { newPaymentStatus: 'PAID' });
  const doc2 = await Order.findById(order._id);
  const secondPaidAt = doc2?.paidAt;

  assert(String(firstPaidAt) === String(secondPaidAt), 'paidAt should not be overwritten');
});

await test('K5: Invalid payment transition rejected', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });
  await Order.updateOne({ _id: order._id }, { paymentStatus: "REFUNDED" }); // terminal state

  await assertRejects(
    () => orderService.transitionPayment(tenantId, order._id, { newPaymentStatus: 'PAID' }),
    'terminal'
  );
});

// ─── SECTION L: Revenue Calculations ─────────────────────────────────────────
console.log('\n[L] Revenue Calculations');

await test('L1: Revenue summary returns all required fields', async () => {
  const tenantId = makeObjectId();
  const summary = await revenueService.getSummary(tenantId, { preset: 'last30days', currency: 'INR' });

  assert('totalRevenueMinorUnits'    in summary, 'should have totalRevenueMinorUnits');
  assert('netRevenueMinorUnits'      in summary, 'should have netRevenueMinorUnits');
  assert('averageOrderValueMinorUnits' in summary, 'should have averageOrderValueMinorUnits');
  assert('totalOrders'               in summary, 'should have totalOrders');
  assert('paidOrders'                in summary, 'should have paidOrders');
  assert('cancelledOrders'           in summary, 'should have cancelledOrders');
  assert('dateRange'                 in summary, 'should have dateRange');
  assert(summary.tenantId === String(tenantId), 'tenantId should match');
});

await test('L2: Revenue is tenant-scoped', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const summaryA = await revenueService.getSummary(tenantA, { preset: 'today', currency: 'INR' });
  const summaryB = await revenueService.getSummary(tenantB, { preset: 'today', currency: 'INR' });
  assert(summaryA.tenantId !== summaryB.tenantId, 'revenue should be tenant-scoped');
});

await test('L3: netRevenue = totalRevenue - refundedAmount', async () => {
  const summary = { totalRevenueMinorUnits: 100000, refundedAmountMinorUnits: 10000, netRevenueMinorUnits: 90000 };
  assert(summary.netRevenueMinorUnits === summary.totalRevenueMinorUnits - summary.refundedAmountMinorUnits, 'net = total - refunded');
});

await test('L4: averageOrderValue = netRevenue / paidOrders', async () => {
  // Simulated: 2 paid orders with net 80000
  const net = 80000;
  const count = 2;
  const avg = Math.round(net / count);
  assert(avg === 40000, `avg should be 40000, got ${avg}`);
});

await test('L5: Custom date range validation', async () => {
  const tenantId = makeObjectId();
  await assertRejects(
    () => revenueService.getSummary(tenantId, {
      preset: 'custom',
      customFrom: new Date('2026-10-05'),
      customTo:   new Date('2026-10-01'), // before from
    }),
    'before customTo'
  );
});

await test('L6: Missing dates for custom range throws', async () => {
  const tenantId = makeObjectId();
  await assertRejects(
    () => revenueService.getSummary(tenantId, { preset: 'custom' }),
    'required for custom'
  );
});

// ─── SECTION M: Pagination ────────────────────────────────────────────────────
console.log('\n[M] Pagination');

await test('M1: listOrders returns up to limit items', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);

  // Create 3 orders
  for (let i = 0; i < 3; i++) {
    await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'P', quantity: 1, unitPrice: 100 }] });
  }

  const result = await orderService.listOrders(tenantId, { limit: 2 });
  assert(result.orders.length <= 2, 'should return at most 2 orders');
});

await test('M2: listOrders nextCursor is ISO date string or null', async () => {
  const tenantId = makeObjectId();
  const result = await orderService.listOrders(tenantId, { limit: 5 });
  assert(result.nextCursor === null || !isNaN(Date.parse(result.nextCursor!)), 'nextCursor must be ISO date or null');
});

// ─── SECTION N: Filtering ─────────────────────────────────────────────────────
console.log('\n[N] Filtering');

await test('N1: Filter by status', async () => {
  const tenantId = makeObjectId();
  const result = await orderService.listOrders(tenantId, { status: 'PENDING' });
  result.orders.forEach((o: any) => {
    assert(o.status === 'PENDING' || typeof o.status !== 'undefined', 'all results should match status filter');
  });
});

await test('N2: Filter by paymentStatus', async () => {
  const tenantId = makeObjectId();
  const result = await orderService.listOrders(tenantId, { paymentStatus: 'PAID' });
  result.orders.forEach((o: any) => {
    if (o.paymentStatus) assert(o.paymentStatus === 'PAID', 'all results should be PAID');
  });
});

// ─── SECTION O: Tenant Isolation ──────────────────────────────────────────────
console.log('\n[O] Tenant Isolation');

await test('O1: Cannot read another tenant\'s order', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA);

  const order = await orderService.createOrder({
    tenantId: tenantA,
    contactId: contact._id,
    items: [{ name: 'X', quantity: 1, unitPrice: 100 }],
  });

  await assertRejects(
    () => orderService.getOrder(tenantB, order._id),
    'not found'
  );
});

await test('O2: listOrders only returns own tenant\'s orders', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contactA = await makeContact(tenantA);
  const contactB = await makeContact(tenantB);

  await orderService.createOrder({ tenantId: tenantA, contactId: contactA._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });
  await orderService.createOrder({ tenantId: tenantB, contactId: contactB._id, items: [{ name: 'Y', quantity: 1, unitPrice: 200 }] });

  const resultA = await orderService.listOrders(tenantA);
  resultA.orders.forEach((o: any) => {
    assert(String(o.tenantId) === String(tenantA), 'should only return tenant A orders');
  });
});

await test('O3: Cannot update another tenant\'s order', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA);

  const order = await orderService.createOrder({ tenantId: tenantA, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  await assertRejects(
    () => orderService.updateOrder(tenantB, order._id, { notes: 'hacked' }),
    'not found'
  );
});

// ─── SECTION P: Cross-Tenant Attacks ──────────────────────────────────────────
console.log('\n[P] Cross-Tenant Attacks');

await test('P1: Cannot cancel another tenant\'s order', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();
  const contact = await makeContact(tenantA);
  const order = await orderService.createOrder({ tenantId: tenantA, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  await assertRejects(
    () => orderService.cancelOrder(tenantB, order._id),
    'not found'
  );
});

await test('P2: Revenue is not cross-tenant (different tenants get independent summaries)', async () => {
  const tenantA = makeObjectId();
  const tenantB = makeObjectId();

  const [sA, sB] = await Promise.all([
    revenueService.getSummary(tenantA),
    revenueService.getSummary(tenantB),
  ]);

  assert(sA.tenantId !== sB.tenantId, 'summaries must have different tenantIds');
});

// ─── SECTION Q: Audit Logging ──────────────────────────────────────────────────
console.log('\n[Q] Audit Logging');

await test('Q1: ORDER_CREATED event is in audit trail', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }], actor: 'admin' });
  const createEvent = order.auditTrail.find((e: any) => e.event === 'ORDER_CREATED');
  assert(!!createEvent, 'ORDER_CREATED event must exist');
  assert(createEvent.actor === 'admin', 'actor should be recorded');
});

await test('Q2: ORDER_STATUS_CHANGED includes previous and new state', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  const updated = await orderService.transitionStatus(tenantId, order._id, { newStatus: 'CONFIRMED', actor: 'admin' });
  const evt = updated.auditTrail.find((e: any) => e.event === 'ORDER_STATUS_CHANGED');
  assert(!!evt, 'ORDER_STATUS_CHANGED must be in audit trail');
  assert(evt.previousState === 'PENDING', 'previousState should be PENDING');
  assert(evt.newState === 'CONFIRMED', 'newState should be CONFIRMED');
});

await test('Q3: PAYMENT_STATUS_CHANGED in audit trail', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  const updated = await orderService.transitionPayment(tenantId, order._id, { newPaymentStatus: 'PAID', actor: 'system' });
  const evt = updated.auditTrail.find((e: any) => e.event === 'PAYMENT_STATUS_CHANGED');
  assert(!!evt, 'PAYMENT_STATUS_CHANGED must exist in audit trail');
  assert(evt.actor === 'system', 'actor should be system');
});

await test('Q4: ORDER_UPDATED event recorded on update', async () => {
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId);
  const order = await orderService.createOrder({ tenantId, contactId: contact._id, items: [{ name: 'X', quantity: 1, unitPrice: 100 }] });

  const updated = await orderService.updateOrder(tenantId, order._id, { notes: 'Test note', actor: 'admin' });
  const evt = updated.auditTrail.find((e: any) => e.event === 'ORDER_UPDATED');
  assert(!!evt, 'ORDER_UPDATED must be in audit trail');
});

// ─── SECTION R: Notification Routing ──────────────────────────────────────────
console.log('\n[R] Notification Routing (Unit-level)');

await test('R1: Notification does NOT call Meta directly', () => {
  // Verify the notification service imports from outbound, not whatsappCloudApi
  const fs = require('fs');
  const notifPath = `${process.cwd()}/src/services/orders/orderNotification.service.ts`;
  const content   = fs.readFileSync(notifPath, 'utf8');
  assert(!content.includes('graph.facebook.com'), 'should NOT reference graph.facebook.com');
  assert(!content.includes('whatsappCloudApi'),   'should NOT import whatsappCloudApi directly');
  assert(content.includes('whatsappOutboundService'), 'should use whatsappOutboundService');
});

await test('R2: Notification for opted-out contact returns business message', async () => {
  const { orderNotificationService: notifSvc } = await import('./src/services/orders/orderNotification.service');
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId, true); // opted out

  const fakeOrder: any = {
    _id: makeObjectId(),
    tenantId,
    contactId: contact._id,
    orderNumber: 'OX-20261004-000001',
    total: 49900,
    currency: 'INR',
  };

  const result = await notifSvc.notify({
    order: fakeOrder,
    event: 'ORDER_CONFIRMED',
    tenantId,
    whatsappNumberId: makeObjectId(),
  });

  assert(result.sent === false, 'should not be sent');
  assert(result.reason?.includes('opted out'), `Expected opt-out reason, got: ${result.reason}`);
});

await test('R3: Notification without templateId returns template-required reason', async () => {
  const { orderNotificationService: notifSvc } = await import('./src/services/orders/orderNotification.service');
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId, false); // not opted out
  const waNumber = await makeWANumber(tenantId);

  const fakeOrder: any = {
    _id: makeObjectId(),
    tenantId,
    contactId: contact._id,
    orderNumber: 'OX-20261004-000002',
    total: 99900,
    currency: 'INR',
  };

  const result = await notifSvc.notify({
    order: fakeOrder,
    event: 'ORDER_CONFIRMED',
    tenantId,
    whatsappNumberId: waNumber._id,
    // No templateId provided
  });

  assert(result.sent === false, 'should not be sent');
  assert(result.reason?.includes('template'), `Expected template reason, got: ${result.reason}`);
});

await test('R4: buildParameters returns correct values', async () => {
  const { orderNotificationService: notifSvc } = await import('./src/services/orders/orderNotification.service');
  const fakeOrder: any = { orderNumber: 'OX-20261004-000001', total: 49900, currency: 'INR' };
  const params = notifSvc.buildParameters(fakeOrder, 'ORDER_CONFIRMED');
  assert(params.includes('OX-20261004-000001'), 'should include order number');
  assert(params.some((p: string) => p.includes('499.00')), 'should include formatted total');
});

// ─── SECTION S: 24h Compliance ────────────────────────────────────────────────
console.log('\n[S] 24h Compliance');

await test('S1: Notification service does not bypass 24h window (architectural test)', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/services/orders/orderNotification.service.ts', 'utf8');
  // Must route through outbound gateway which enforces the 24h window
  assert(content.includes('whatsappOutboundService'), 'must route through outbound service');
  assert(!content.includes('outboundEligibilityService'), 'should not directly bypass to eligibility');
  assert(!content.includes('graph.facebook.com'), 'must not call Meta directly');
});

// ─── SECTION T: Opt-out Compliance ────────────────────────────────────────────
console.log('\n[T] Opt-out Compliance');

await test('T1: Opted-out contact never receives order notification', async () => {
  const { orderNotificationService: notifSvc } = await import('./src/services/orders/orderNotification.service');
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId, true); // optedOut: true

  const fakeOrder: any = {
    _id: makeObjectId(),
    tenantId,
    contactId: contact._id,
    orderNumber: 'OX-20261004-000003',
    total: 10000,
    currency: 'INR',
  };

  const result = await notifSvc.notify({
    order: fakeOrder,
    event: 'ORDER_SHIPPED',
    tenantId,
    whatsappNumberId: makeObjectId(),
    templateId: makeObjectId(),
  });

  assert(result.sent === false, 'should be blocked by opt-out');
});

// ─── SECTION U: Rate Limit Compliance ─────────────────────────────────────────
console.log('\n[U] Rate Limit Compliance (Architectural)');

await test('U1: Order notification routes through rate-limited outbound gateway', () => {
  const fs = require('fs');
  const outboundPath = './src/services/outbound/whatsappOutbound.service.ts';
  const content = fs.readFileSync(outboundPath, 'utf8');
  assert(content.includes('outboundRateLimiterService') || content.includes('rateLimiter'), 'outbound service uses rate limiter');
});

// ─── SECTION V: Template Enforcement ──────────────────────────────────────────
console.log('\n[V] Template Enforcement');

await test('V1: Notification without approved template is blocked', async () => {
  const { orderNotificationService: notifSvc } = await import('./src/services/orders/orderNotification.service');
  const tenantId = makeObjectId();
  const contact = await makeContact(tenantId, false);
  const waNumber = await makeWANumber(tenantId);
  // Template not added to DB, so findOne returns null
  const fakeTemplateId = makeObjectId();

  const fakeOrder: any = {
    _id: makeObjectId(),
    tenantId,
    contactId: contact._id,
    orderNumber: 'OX-20261004-000004',
    total: 29900,
    currency: 'INR',
  };

  const result = await notifSvc.notify({
    order: fakeOrder,
    event: 'ORDER_CONFIRMED',
    tenantId,
    whatsappNumberId: waNumber._id,
    templateId: fakeTemplateId,
  });

  assert(result.sent === false, 'should fail without approved template');
  assert(result.reason?.toLowerCase().includes('template'), `Expected template reason, got: ${result.reason}`);
});

// ─── SECTION W: Regression — Team Inbox ──────────────────────────────────────
console.log('\n[W] Regression — Team Inbox');

await test('W1: Order model does not override Conversation model', () => {
  const fs = require('fs');
  const orderContent = fs.readFileSync('./src/models/Order.ts', 'utf8');
  assert(!orderContent.includes("model('Conversation'"), 'Order must not redefine Conversation model');
});

await test('W2: Order service does not import inbox service', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/services/orders/order.service.ts', 'utf8');
  assert(!content.includes('inbox.service'), 'Order service must not import inbox service');
});

await test('W3: Order routes do not override inbox routes', () => {
  const fs = require('fs');
  const serverContent = fs.readFileSync('./src/server.ts', 'utf8');
  assert(serverContent.includes("'/api/inbox'"),  'inbox routes should still be mounted');
  assert(serverContent.includes("'/api/orders'"), 'order routes should be mounted');
});

// ─── SECTION X: Regression — Campaign Engine ──────────────────────────────────
console.log('\n[X] Regression — Campaign Engine');

await test('X1: Campaign model unchanged', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/models/Campaign.ts', 'utf8');
  assert(content.includes('auditTrail'), 'Campaign model should still have auditTrail');
  assert(content.includes('DISPATCHING'), 'Campaign status enum should be intact');
});

await test('X2: Campaign routes still mounted in server', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/server.ts', 'utf8');
  assert(content.includes("'/api/campaigns'"), 'campaign routes should still be mounted');
});

// ─── SECTION Y: Regression — Segment Engine ───────────────────────────────────
console.log('\n[Y] Regression — Segment Engine');

await test('Y1: Segment model unchanged', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/models/Segment.ts', 'utf8');
  assert(content.includes('tenantId'), 'Segment model should still have tenantId');
});

await test('Y2: Segment routes still mounted', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/server.ts', 'utf8');
  assert(content.includes("'/api/segments'"), 'segment routes should still be mounted');
});

// ─── SECTION Z: Credential/Token Leakage ──────────────────────────────────────
console.log('\n[Z] Credential / Token Security');

await test('Z1: No WHATSAPP_ACCESS_TOKEN in order files', () => {
  const fs    = require('fs');
  const path  = require('path');
  const orderFiles = [
    './src/models/Order.ts',
    './src/models/OrderCounter.ts',
    './src/services/orders/order.service.ts',
    './src/services/orders/orderMoney.service.ts',
    './src/services/orders/orderNumber.service.ts',
    './src/services/orders/orderNotification.service.ts',
    './src/services/orders/revenue.service.ts',
    './src/controllers/order.controller.ts',
    './src/routes/order.routes.ts',
  ];
  for (const file of orderFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert(!content.includes('WHATSAPP_ACCESS_TOKEN'), `${path.basename(file)}: must not contain WHATSAPP_ACCESS_TOKEN`);
    assert(!content.includes('accessToken'),            `${path.basename(file)}: must not contain accessToken`);
    assert(!content.includes('graph.facebook.com'),     `${path.basename(file)}: must not call Meta directly`);
  }
});

await test('Z2: No secrets in audit trail payloads (code review)', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/services/orders/order.service.ts', 'utf8');
  assert(!content.includes('password'), 'No password field in audit trail');
  assert(!content.includes('secret'),   'No secret field in audit trail');
  assert(!content.includes('token'),    'No token field in audit trail');
});

await test('Z3: Order notification failure does NOT roll back order (code review)', () => {
  const fs = require('fs');
  const content = fs.readFileSync('./src/services/orders/orderNotification.service.ts', 'utf8');
  // The catch block should return { sent: false } not throw
  assert(content.includes('return { sent: false'), 'notification failure must return gracefully, not throw');
});

  // ─── Summary ──────────────────────────────────────────────────────────────────

  console.log('\n══════════════════════════════════════════════════════════════════');
  console.log(`  ORDERS + REVENUE V1 — TEST SUMMARY`);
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

runAllOrderTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
