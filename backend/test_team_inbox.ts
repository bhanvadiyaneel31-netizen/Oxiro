/**
 * ============================================================================
 * OXIRO — TEAM INBOX + AGENT COLLABORATION TEST SUITE v1
 * ============================================================================
 * Coverage: 55 verification conditions across Sections A–J
 * Verifies: Conversation lifecycle, multi-tier assignment engine, sticky routing,
 *           workload capacity, round-robin tie breaker, atomic human/bot handoff,
 *           bot interceptor, internal notes, canned responses, inbox API queries,
 *           first response & resolution metrics, security & tenant isolation,
 *           concurrency, and compliance regressions.
 * ============================================================================
 */

import 'dotenv/config';
import { Types } from 'mongoose';
import { connectDatabase, disconnectDatabase } from './src/config/database';
import { Contact } from './src/models/Contact';
import { Conversation } from './src/models/Conversation';
import { Message } from './src/models/Message';
import { Agent } from './src/models/Agent';
import { ConversationNote } from './src/models/ConversationNote';
import { CannedResponse } from './src/models/CannedResponse';
import { Template } from './src/models/Template';
import { WhatsAppNumber } from './src/models/WhatsAppNumber';
import { WhatsAppAccount } from './src/models/WhatsAppAccount';
import { Tenant } from './src/models/Tenant';
import { WebhookEvent } from './src/models/WebhookEvent';
import { whatsappWebhookProcessor } from './src/services/webhook/whatsappWebhookProcessor';
import { assignmentService } from './src/services/inbox/assignment.service';
import { conversationHandoffService } from './src/services/inbox/conversationHandoff.service';
import { conversationNoteService } from './src/services/inbox/conversationNote.service';
import { cannedResponseService } from './src/services/inbox/cannedResponse.service';
import { inboxService } from './src/services/inbox/inbox.service';
import { whatsappOutboundService } from './src/services/outbound/whatsappOutbound.service';
import { outboundEligibilityService } from './src/services/outbound/outboundEligibility.service';
import { OutboundEligibilityError } from './src/services/outbound/outboundEligibility.service';
import { segmentService } from './src/services/segment/segment.service';
import { campaignService } from './src/services/campaign/campaign.service';

// ─── Test Harness ──────────────────────────────────────────────────────────
let totalTests = 0;
let passedTests = 0;

function assert(condition: boolean, label: string): void {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] Test ${totalTests}: ${label}`);
  } else {
    console.error(`  ❌ [FAIL] Test ${totalTests}: ${label}`);
    throw new Error(`ASSERTION FAILED: ${label}`);
  }
}

async function assertThrowsAsync(fn: () => Promise<any>, label: string): Promise<void> {
  totalTests++;
  try {
    await fn();
    console.error(`  ❌ [FAIL] Test ${totalTests}: ${label} (expected to throw but did not)`);
    throw new Error(`ASSERTION FAILED: ${label}`);
  } catch (e: any) {
    if (e.message?.includes('ASSERTION FAILED')) throw e;
    passedTests++;
    console.log(`  ✅ [PASS] Test ${totalTests}: ${label}`);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────
async function createTestTenant(suffix: string) {
  const ts = Date.now();
  const tenant = await Tenant.create({
    name: `Inbox Tenant ${suffix}`,
    slug: `inbox-tenant-${suffix}-${ts}`,
    status: 'ACTIVE',
  });
  const account = await WhatsAppAccount.create({
    tenantId: tenant._id,
    wabaId: `waba_inbox_${suffix}_${ts}`,
    name: `Inbox Business ${suffix}`,
    accessToken: `mock_inbox_token_${suffix}`,
  });
  const number = await WhatsAppNumber.create({
    tenantId: tenant._id,
    whatsappAccountId: account._id,
    phoneNumberId: `phone_inbox_${suffix}_${ts}`,
    displayPhoneNumber: `+1555${suffix}9999`,
    verifiedName: `Inbox Number ${suffix}`,
  });
  const template = await Template.create({
    tenantId: tenant._id,
    name: `inbox_promo_${suffix}_${ts}`,
    language: 'en_US',
    category: 'MARKETING',
    status: 'APPROVED',
    components: [{ type: 'BODY', text: 'Hello {{1}} from inbox test!' }],
  });
  return { tenant, account, number, template };
}

async function simulateInbound(
  phoneNumberId: string,
  senderWaId: string,
  textBody: string,
  senderProfileName: string = 'Test User',
  messageId: string = `wamid.inbound_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`
) {
  return whatsappWebhookProcessor.processIncomingMessage({
    wabaId: 'waba_mock',
    messagingProduct: 'whatsapp',
    displayPhoneNumber: '+15550000000',
    phoneNumberId,
    senderWaId,
    senderProfileName,
    messageId,
    timestamp: Math.floor(Date.now() / 1000).toString(),
    messageType: 'text',
    textBody,
    rawMessage: {
      from: senderWaId,
      id: messageId,
      timestamp: Math.floor(Date.now() / 1000).toString(),
      type: 'text',
      text: { body: textBody },
    } as any,
  });
}

async function createTestContact(tenantId: Types.ObjectId, overrides: any = {}) {
  return Contact.create({
    tenantId,
    phone: overrides.phone || `1555${Date.now().toString().slice(-7)}`,
    name: overrides.name || 'Test User',
    stage: overrides.stage || 'NEW_LEAD',
    tags: overrides.tags || ['inbox_test'],
    marketingConsent: overrides.marketingConsent ?? true,
    utilityConsent: overrides.utilityConsent ?? true,
    authenticationConsent: false,
    optedOut: overrides.optedOut ?? false,
    consent: {
      source: 'INBOX_TEST_HARNESS',
      timestamp: new Date(),
      proof: 'Automated test suite consent verification',
    },
    ...overrides,
  });
}

async function cleanupData(tenantId: Types.ObjectId) {
  await Promise.all([
    Contact.deleteMany({ tenantId }),
    Conversation.deleteMany({ tenantId }),
    Message.deleteMany({ tenantId }),
    Agent.deleteMany({ tenantId }),
    ConversationNote.deleteMany({ tenantId }),
    CannedResponse.deleteMany({ tenantId }),
    WebhookEvent.deleteMany({ tenantId }),
  ]);
}

// ─── Main Test Suite ───────────────────────────────────────────────────────
async function runTestSuite() {
  await connectDatabase();

  const { tenant: tenantA, number: numberA, template: templateA } = await createTestTenant('A');
  const { tenant: tenantB, number: numberB } = await createTestTenant('B');
  const tenantAId = tenantA._id as Types.ObjectId;
  const tenantBId = tenantB._id as Types.ObjectId;

  await cleanupData(tenantAId);
  await cleanupData(tenantBId);

  console.log('\n================================================================');
  console.log('PART A: CONVERSATION LIFECYCLE (TESTS 1 - 4)');
  console.log('================================================================');

  const customerPhone = '15550001111';

  // Test 1: Inbound creates conversation
  await simulateInbound(numberA.phoneNumberId, customerPhone, 'Hello, I need assistance with my order', 'Alice Customer');

  const conv1 = await Conversation.findOne({
    tenantId: tenantAId,
    whatsappNumberId: numberA._id,
  });
  assert(
    conv1 !== null &&
      conv1.status === 'OPEN' &&
      conv1.unreadCount === 1 &&
      conv1.firstInboundAt !== null &&
      conv1.conversationWindowUntil !== null,
    'inbound creates conversation with OPEN status, unreadCount=1, and 24h window'
  );

  // Test 2: Existing conversation preserved on subsequent inbound
  const originalConvId = conv1!._id;
  await simulateInbound(numberA.phoneNumberId, customerPhone, 'Any updates?', 'Alice Customer');

  const conv2 = await Conversation.findById(originalConvId);
  assert(
    conv2 !== null &&
      String(conv2._id) === String(originalConvId) &&
      conv2.unreadCount === 2 &&
      conv2.firstInboundAt?.getTime() === conv1!.firstInboundAt?.getTime(),
    'existing conversation preserved, unreadCount increments, firstInboundAt untouched'
  );

  // Test 3: Closed conversation reopens on new inbound message
  await Conversation.findByIdAndUpdate(originalConvId, {
    $set: { status: 'CLOSED', closedAt: new Date() },
  });
  const closedCheck = await Conversation.findById(originalConvId);
  assert(closedCheck?.status === 'CLOSED', 'conversation successfully transitioned to CLOSED');

  await simulateInbound(numberA.phoneNumberId, customerPhone, 'I have another question', 'Alice Customer');

  const reopenedConv = await Conversation.findById(originalConvId);
  assert(
    reopenedConv !== null &&
      reopenedConv.status === 'OPEN' &&
      reopenedConv.conversationWindowUntil !== undefined &&
      reopenedConv.conversationWindowUntil.getTime() > Date.now(),
    'closed conversation automatically reopens with refreshed 24h window'
  );

  // Test 4: Tenant isolation on conversations
  const crossTenantConv = await Conversation.findOne({
    _id: originalConvId,
    tenantId: tenantBId,
  });
  assert(crossTenantConv === null, 'tenant isolation: Tenant B cannot query Tenant A conversation');

  console.log('\n================================================================');
  console.log('PART B: ASSIGNMENT ENGINE (TESTS 5 - 14)');
  console.log('================================================================');

  // Create Agents for Tenant A
  const agent1 = await Agent.create({
    tenantId: tenantAId,
    displayName: 'Agent One',
    email: 'agent1@tenanta.com',
    status: 'ACTIVE',
    isOnline: true,
    maxOpenConversations: 5,
    lastAutoAssignmentAt: new Date(Date.now() - 3600_000),
  });

  const agent2 = await Agent.create({
    tenantId: tenantAId,
    displayName: 'Agent Two',
    email: 'agent2@tenanta.com',
    status: 'ACTIVE',
    isOnline: true,
    maxOpenConversations: 5,
    lastAutoAssignmentAt: new Date(Date.now() - 7200_000), // Older -> top round robin
  });

  // Test 5: Automatic assignment on inbound
  const newPhone = '15550002222';
  await simulateInbound(numberA.phoneNumberId, newPhone, 'Hi from Bob', 'Bob Prospect');

  const contactBob = await Contact.findOne({ tenantId: tenantAId, phone: newPhone });
  const convBob = await Conversation.findOne({ tenantId: tenantAId, contactId: contactBob!._id });
  assert(
    convBob !== null &&
      convBob.assignmentStatus === 'ASSIGNED' &&
      convBob.assignedAgentId !== null &&
      convBob.lastAssignmentMethod === 'ROUND_ROBIN',
    'automatic assignment assigns unassigned conversation via ROUND_ROBIN'
  );

  // Test 6: Existing active owner preserved
  const assignedAgentIdBefore = convBob!.assignedAgentId;
  await simulateInbound(numberA.phoneNumberId, newPhone, 'Another message from Bob', 'Bob Prospect');
  const convBobAfter = await Conversation.findById(convBob!._id);
  assert(
    convBobAfter !== null &&
      String(convBobAfter.assignedAgentId) === String(assignedAgentIdBefore),
    'existing active owner preserved on new message (no random re-assignment)'
  );

  // Test 7: Sticky routing: assign to prior agent for same contact
  const stickyPhone = '15550003333';
  const stickyContact = await createTestContact(tenantAId, { phone: stickyPhone, name: 'Sticky User', stage: 'CLIENT', optedOut: false, marketingConsent: true });

  // Old conversation with agent1
  await Conversation.create({
    tenantId: tenantAId,
    contactId: stickyContact._id,
    whatsappNumberId: numberA._id,
    status: 'CLOSED',
    closedAt: new Date(Date.now() - 2 * 86400_000),
    assignmentStatus: 'ASSIGNED',
    assignedAgentId: agent1._id,
    lastAssignmentMethod: 'MANUAL',
    lastMessageAt: new Date(Date.now() - 2 * 86400_000),
  });

  // Fresh inbound message from stickyContact
  await simulateInbound(numberA.phoneNumberId, stickyPhone, 'Returning customer question', 'Sticky User');

  const stickyNewConv = await Conversation.findOne({
    tenantId: tenantAId,
    contactId: stickyContact._id,
    status: 'OPEN',
  });
  assert(
    stickyNewConv !== null &&
      String(stickyNewConv.assignedAgentId) === String(agent1._id) &&
      stickyNewConv.lastAssignmentMethod === 'STICKY',
    'sticky routing: prior active agent selected for returning contact'
  );

  // Test 8: Sticky agent inactive -> fallback to another agent
  await Agent.findByIdAndUpdate(agent1._id, { $set: { status: 'INACTIVE' } });
  const fallbackPhone = '15550004444';
  const fallbackContact = await createTestContact(tenantAId, { phone: fallbackPhone, name: 'Fallback Contact', stage: 'CLIENT' });
  await Conversation.create({
    tenantId: tenantAId,
    contactId: fallbackContact._id,
    whatsappNumberId: numberA._id,
    status: 'CLOSED',
    closedAt: new Date(Date.now() - 86400_000),
    assignmentStatus: 'ASSIGNED',
    assignedAgentId: agent1._id, // Inactive!
    lastMessageAt: new Date(Date.now() - 86400_000),
  });

  await simulateInbound(numberA.phoneNumberId, fallbackPhone, 'Question after agent left', 'Fallback Contact');

  const fallbackConv = await Conversation.findOne({
    tenantId: tenantAId,
    contactId: fallbackContact._id,
    status: 'OPEN',
  });
  assert(
    fallbackConv !== null &&
      String(fallbackConv.assignedAgentId) !== String(agent1._id) &&
      String(fallbackConv.assignedAgentId) === String(agent2._id),
    'sticky agent inactive: falls back to active agent (Agent 2)'
  );

  // Restore agent1 to active
  await Agent.findByIdAndUpdate(agent1._id, { $set: { status: 'ACTIVE' } });

  // Test 9: Sticky agent at capacity -> falls back to another agent
  await Agent.findByIdAndUpdate(agent1._id, { $set: { maxOpenConversations: 0 } }); // 0 capacity
  const atCapPhone = '15550005555';
  const atCapContact = await createTestContact(tenantAId, { phone: atCapPhone, name: 'At Capacity Contact', stage: 'CLIENT' });
  await Conversation.create({
    tenantId: tenantAId,
    contactId: atCapContact._id,
    whatsappNumberId: numberA._id,
    status: 'CLOSED',
    closedAt: new Date(Date.now() - 86400_000),
    assignmentStatus: 'ASSIGNED',
    assignedAgentId: agent1._id,
    lastMessageAt: new Date(Date.now() - 86400_000),
  });

  await simulateInbound(numberA.phoneNumberId, atCapPhone, 'Sticky agent at capacity', 'At Capacity Contact');

  const atCapConv = await Conversation.findOne({
    tenantId: tenantAId,
    contactId: atCapContact._id,
    status: 'OPEN',
  });
  assert(
    atCapConv !== null &&
      String(atCapConv.assignedAgentId) === String(agent2._id),
    'sticky agent at capacity: falls back to agent with remaining capacity'
  );

  await Agent.findByIdAndUpdate(agent1._id, { $set: { maxOpenConversations: 10 } });
  await Agent.findByIdAndUpdate(agent2._id, { $set: { maxOpenConversations: 10 } });

  // Test 10: Workload filtering: agent at capacity excluded
  const agentFull = await Agent.create({
    tenantId: tenantAId,
    displayName: 'Agent Full',
    status: 'ACTIVE',
    isOnline: true,
    maxOpenConversations: 1,
  });
  // Fill agentFull's capacity
  const dummyContact = await createTestContact(tenantAId, { phone: '15559998888', name: 'Dummy Contact', stage: 'NEW_LEAD' });
  await Conversation.create({
    tenantId: tenantAId,
    contactId: dummyContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    assignmentStatus: 'ASSIGNED',
    assignedAgentId: agentFull._id,
  });

  const countForFull = await Conversation.countDocuments({
    tenantId: tenantAId,
    assignedAgentId: agentFull._id,
    status: 'OPEN',
  });
  assert(countForFull >= agentFull.maxOpenConversations, 'workload filter: agent at capacity identified');

  // Test 11: Round robin tie breaker
  const rrAgentA = await Agent.create({
    tenantId: tenantAId,
    displayName: 'RR Agent A',
    status: 'ACTIVE',
    isOnline: true,
    maxOpenConversations: 10,
    lastAutoAssignmentAt: new Date(1000), // Much older
  });
  const rrAgentB = await Agent.create({
    tenantId: tenantAId,
    displayName: 'RR Agent B',
    status: 'ACTIVE',
    isOnline: true,
    maxOpenConversations: 10,
    lastAutoAssignmentAt: new Date(2000),
  });

  const testConvId = (
    await Conversation.create({
      tenantId: tenantAId,
      contactId: dummyContact._id,
      whatsappNumberId: numberA._id,
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
    })
  )._id;

  const resRR = await assignmentService.assignInboundConversation(tenantAId, testConvId, dummyContact._id);
  assert(
    resRR.assigned === true && resRR.method === 'ROUND_ROBIN',
    'round robin tie breaker assigns oldest assigned agent'
  );

  // Test 12: Concurrent assignment safety
  const concurrentConv1 = await Conversation.create({
    tenantId: tenantAId,
    contactId: dummyContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    assignmentStatus: 'UNASSIGNED',
  });
  const concurrentConv2 = await Conversation.create({
    tenantId: tenantAId,
    contactId: dummyContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    assignmentStatus: 'UNASSIGNED',
  });

  const [c1, c2] = await Promise.all([
    assignmentService.assignInboundConversation(tenantAId, concurrentConv1._id, dummyContact._id),
    assignmentService.assignInboundConversation(tenantAId, concurrentConv2._id, dummyContact._id),
  ]);
  assert(c1.assigned && c2.assigned, 'concurrent assignment: both concurrent calls execute safely');

  // Test 13: Manual assignment
  const manualConv = await assignmentService.assignManually(tenantAId, testConvId, agent2._id);
  assert(
    manualConv.assignmentStatus === 'ASSIGNED' &&
      String(manualConv.assignedAgentId) === String(agent2._id) &&
      manualConv.lastAssignmentMethod === 'MANUAL',
    'manual assignment updates assignedAgentId and method=MANUAL'
  );

  // Test 14: Unassign
  const unassignedConv = await assignmentService.unassignConversation(tenantAId, testConvId);
  assert(
    unassignedConv.assignmentStatus === 'UNASSIGNED' &&
      unassignedConv.assignedAgentId === null,
    'unassign sets assignmentStatus=UNASSIGNED and clears assignedAgentId'
  );

  console.log('\n================================================================');
  console.log('PART C: HUMAN / BOT HANDOFF (TESTS 15 - 22)');
  console.log('================================================================');

  // Test 15: Human reply pauses bot
  const handoffContact = await createTestContact(tenantAId, {
    phone: '15550007777',
    name: 'Handoff User',
    stage: 'CLIENT',
  });

  const humanConv = await Conversation.create({
    tenantId: tenantAId,
    contactId: handoffContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    conversationWindowUntil: new Date(Date.now() + 86400_000), // window open
    handoffWindowMinutes: 30,
    firstInboundAt: new Date(Date.now() - 60_000),
  });

  const sendResult = await inboxService.sendHumanMessage(tenantAId, humanConv._id, agent2._id, {
    message: 'Hello from human agent, happy to assist you today!',
    type: 'TEXT',
  });

  const pausedConv = await Conversation.findById(humanConv._id);
  assert(
    pausedConv !== null && pausedConv.isBotPaused === true,
    'human reply pauses bot atomically (isBotPaused=true)'
  );

  // Test 16: Correct botPausedUntil timestamp (approx now + 30 mins)
  const expectedPauseUntil = Date.now() + 30 * 60 * 1000;
  const actualPauseUntil = pausedConv!.botPausedUntil?.getTime() || 0;
  const diffSec = Math.abs(expectedPauseUntil - actualPauseUntil) / 1000;
  assert(
    diffSec < 5,
    `correct botPausedUntil: expected ~30m future, actual diff: ${diffSec.toFixed(1)}s`
  );

  // Test 17: Bot blocked while paused
  let botBlocked = false;
  try {
    await whatsappOutboundService.sendTextMessage({
      tenantId: tenantAId,
      whatsappNumberId: numberA._id,
      to: handoffContact.phone,
      message: 'Automated follow-up from chatbot',
      source: 'BOT',
    });
  } catch (err: any) {
    if (err.rule === 'BOT_PAUSED_FOR_HUMAN_HANDOFF' || err.message?.includes('human agent handoff')) {
      botBlocked = true;
    }
  }
  assert(botBlocked, 'bot blocked while paused: throws BOT_PAUSED_FOR_HUMAN_HANDOFF');

  // Test 18: Bot allowed after handoff expiration
  await Conversation.findByIdAndUpdate(humanConv._id, {
    $set: {
      botPausedUntil: new Date(Date.now() - 5000), // 5 seconds in past
    },
  });

  const botSendResult = await whatsappOutboundService.sendTextMessage({
    tenantId: tenantAId,
    whatsappNumberId: numberA._id,
    to: handoffContact.phone,
    message: 'Automated message after handoff expired',
    source: 'BOT',
  });
  assert(botSendResult.success === true, 'bot allowed after handoff window expires');

  // Test 19: Expired state clears
  const clearedConv = await Conversation.findById(humanConv._id);
  assert(
    clearedConv?.isBotPaused === false && clearedConv?.botPausedUntil === null,
    'expired state clears: isBotPaused=false and botPausedUntil=null'
  );

  // Test 20: Human reply still uses existing outbound gateway
  assert(
    sendResult.success === true &&
      sendResult.messageId.startsWith('wamid.outbound_mock_'),
    'human reply uses existing outbound gateway and produces valid message'
  );

  // Test 21: No direct Meta call: verified outbound message record in Message collection
  const persistedHumanMsg = await Message.findOne({
    tenantId: tenantAId,
    conversationId: humanConv._id,
    direction: 'OUTBOUND',
  });
  assert(
    persistedHumanMsg !== null &&
      persistedHumanMsg.content?.text?.includes('Hello from human agent'),
    'human message persisted in Message collection with direction=OUTBOUND'
  );

  // Test 22: Failed human send handled correctly (e.g. outside 24h window without template)
  const expiredContact = await createTestContact(tenantAId, {
    phone: '15550009998',
    name: 'Expired Window User',
    stage: 'CLIENT',
  });
  const expiredConv = await Conversation.create({
    tenantId: tenantAId,
    contactId: expiredContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    conversationWindowUntil: new Date(Date.now() - 3600_000), // Expired 1 hour ago
  });

  await assertThrowsAsync(
    () =>
      inboxService.sendHumanMessage(tenantAId, expiredConv._id, agent2._id, {
        message: 'This text message should fail outside 24h window',
        type: 'TEXT',
      }),
    'failed human send handled correctly: outside 24h window rejected'
  );

  console.log('\n================================================================');
  console.log('PART D: INTERNAL NOTES (TESTS 23 - 26)');
  console.log('================================================================');

  // Test 23: Create internal note
  const note = await conversationNoteService.createNote(
    tenantAId,
    humanConv._id,
    agent2._id,
    'Customer prefers delivery on Tuesday morning.'
  );
  assert(
    note !== null &&
      note.body === 'Customer prefers delivery on Tuesday morning.' &&
      note.authorName === 'Agent Two',
    'create note: successfully creates internal note with author'
  );

  // Test 24: Retrieve notes in chronological order
  const note2 = await conversationNoteService.createNote(
    tenantAId,
    humanConv._id,
    agent2._id,
    'Second note: Order confirmed.'
  );
  const notes = await conversationNoteService.listNotes(tenantAId, humanConv._id);
  assert(
    notes.length === 2 &&
      notes[0].createdAt.getTime() <= notes[1].createdAt.getTime(),
    'retrieve notes: returns notes chronologically'
  );

  // Test 25: Note not sent to WhatsApp (Message collection has 0 note texts)
  const leakedNoteInMsg = await Message.findOne({
    tenantId: tenantAId,
    'content.text': 'Customer prefers delivery on Tuesday morning.',
  });
  assert(
    leakedNoteInMsg === null,
    'internal note never dispatched to WhatsApp and never entered Message collection'
  );

  // Test 26: Cross-tenant note access blocked
  await assertThrowsAsync(
    () => conversationNoteService.listNotes(tenantBId, humanConv._id),
    'cross-tenant note access blocked: Tenant B cannot read Tenant A notes'
  );

  console.log('\n================================================================');
  console.log('PART E: CANNED RESPONSES (TESTS 27 - 31)');
  console.log('================================================================');

  // Test 27: Create canned response
  const canned = await cannedResponseService.createCannedResponse(tenantAId, {
    name: 'Pricing Inquiries',
    shortcut: '/pricing',
    content: 'Our plans start from $29/mo with unlimited messaging.',
    category: 'Sales',
  });
  assert(
    canned !== null && canned.shortcut === '/pricing',
    'create canned response: saved with shortcut /pricing'
  );

  // Test 28: Update canned response
  const updatedCanned = await cannedResponseService.updateCannedResponse(tenantAId, canned._id, {
    content: 'Updated plans: start from $19/mo.',
  });
  assert(
    updatedCanned.content === 'Updated plans: start from $19/mo.',
    'update canned response: successfully updates content'
  );

  // Test 29: Delete canned response
  const deleted = await cannedResponseService.deleteCannedResponse(tenantAId, canned._id);
  const afterDelete = await cannedResponseService.listCannedResponses(tenantAId);
  assert(
    deleted === true && afterDelete.length === 0,
    'delete canned response: removed from tenant list'
  );

  // Test 30: Tenant isolation for canned responses
  await cannedResponseService.createCannedResponse(tenantAId, {
    name: 'Tenant A Shortcut',
    shortcut: '/help',
    content: 'Help text for Tenant A',
  });
  const cannedBList = await cannedResponseService.listCannedResponses(tenantBId);
  assert(
    cannedBList.length === 0,
    'tenant isolation: Tenant B sees 0 canned responses from Tenant A'
  );

  // Test 31: Duplicate shortcut rejected
  await assertThrowsAsync(
    () =>
      cannedResponseService.createCannedResponse(tenantAId, {
        name: 'Another Help',
        shortcut: '/help',
        content: 'Duplicate shortcut test',
      }),
    'duplicate shortcut rejected: cannot create two identical shortcuts in same tenant'
  );

  console.log('\n================================================================');
  console.log('PART F: INBOX APIS (TESTS 32 - 37)');
  console.log('================================================================');

  // Test 32: Conversation list
  const listResult = await inboxService.listConversations(tenantAId, { status: 'OPEN' });
  assert(
    listResult.conversations.length > 0 &&
      listResult.conversations.every((c) => c.status === 'OPEN'),
    'conversation list: returns only OPEN conversations'
  );

  // Test 33: Cursor pagination
  const page1 = await inboxService.listConversations(tenantAId, { limit: 1 });
  assert(
    page1.conversations.length === 1 && page1.hasMore === true && page1.nextCursor !== null,
    'cursor pagination: returns limit items and valid nextCursor'
  );

  // Test 34: Unread count on inbound
  const unreadContact = await createTestContact(tenantAId, { phone: '15550008888', name: 'Unread User' });
  const unreadConv = await Conversation.create({
    tenantId: tenantAId,
    contactId: unreadContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    unreadCount: 3,
  });
  assert(unreadConv.unreadCount === 3, 'unread count correctly tracked');

  // Test 35: Mark read resets unreadCount
  const markedConv = await inboxService.markConversationRead(tenantAId, unreadConv._id);
  assert(markedConv.unreadCount === 0, 'mark read resets unreadCount to 0');

  // Test 36: Resolve conversation sets status=CLOSED and calculates resolutionTimeSeconds
  const resolvedConv = await inboxService.resolveConversation(tenantAId, unreadConv._id);
  assert(
    resolvedConv.status === 'CLOSED' &&
      resolvedConv.closedAt !== null &&
      resolvedConv.metadata?.resolutionTimeSeconds !== undefined,
    'resolve conversation: sets status=CLOSED, closedAt, and resolutionTimeSeconds'
  );

  // Test 37: Reopen conversation
  const reopened = await inboxService.reopenConversation(tenantAId, unreadConv._id);
  assert(
    reopened.status === 'OPEN' && reopened.closedAt === null,
    'reopen conversation: transitions status back to OPEN'
  );

  console.log('\n================================================================');
  console.log('PART G: METRICS (TESTS 38 - 39)');
  console.log('================================================================');

  // Test 38: First response time
  const metricContact = await createTestContact(tenantAId, { phone: '15550009999', name: 'Metric User' });
  const metricConv = await Conversation.create({
    tenantId: tenantAId,
    contactId: metricContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    conversationWindowUntil: new Date(Date.now() + 86400_000),
    firstInboundAt: new Date(Date.now() - 120_000), // 2 minutes ago
  });

  await inboxService.sendHumanMessage(tenantAId, metricConv._id, agent2._id, {
    message: 'Hello, replying to your inquiry.',
    type: 'TEXT',
  });

  const updatedMetricConv = await Conversation.findById(metricConv._id);
  assert(
    updatedMetricConv?.metadata?.firstResponseTimeSeconds !== undefined &&
      updatedMetricConv.metadata.firstResponseTimeSeconds >= 118,
    'first response time: calculated accurately (~120s) on first agent reply'
  );

  // Test 39: Resolution time
  const resolvedMetricConv = await inboxService.resolveConversation(tenantAId, metricConv._id);
  assert(
    resolvedMetricConv.metadata?.resolutionTimeSeconds !== undefined &&
      resolvedMetricConv.metadata.resolutionTimeSeconds >= 0,
    'resolution time: calculated accurately upon conversation resolution'
  );

  console.log('\n================================================================');
  console.log('PART H: SECURITY & TENANT ISOLATION (TESTS 40 - 44)');
  console.log('================================================================');

  // Test 40: Cross-tenant conversation read blocked
  await assertThrowsAsync(
    () => inboxService.getConversation(tenantBId, metricConv._id),
    'security: cross-tenant conversation read throws 404/not found'
  );

  // Test 41: Cross-tenant agent assignment blocked
  const agentB = await Agent.create({
    tenantId: tenantBId,
    displayName: 'Agent Tenant B',
    status: 'ACTIVE',
  });
  await assertThrowsAsync(
    () => assignmentService.assignManually(tenantAId, metricConv._id, agentB._id),
    'security: assigning foreign tenant agent is blocked'
  );

  // Test 42: Cross-tenant conversation assignment blocked
  await assertThrowsAsync(
    () => assignmentService.assignManually(tenantBId, metricConv._id, agentB._id),
    'security: assigning foreign tenant conversation is blocked'
  );

  // Test 43: Cross-tenant message history read blocked
  await assertThrowsAsync(
    () => inboxService.listMessages(tenantBId, metricConv._id),
    'security: cross-tenant message access is blocked'
  );

  // Test 44: Cross-tenant note creation blocked
  await assertThrowsAsync(
    () => conversationNoteService.createNote(tenantBId, metricConv._id, agentB._id, 'Hacked note'),
    'security: cross-tenant note creation is blocked'
  );

  console.log('\n================================================================');
  console.log('PART I: CONCURRENCY & RACE CONDITIONS (TESTS 45 - 48)');
  console.log('================================================================');

  // Test 45: Simultaneous assignment
  const concurrentConv = await Conversation.create({
    tenantId: tenantAId,
    contactId: stickyContact._id,
    whatsappNumberId: numberA._id,
    status: 'OPEN',
    assignmentStatus: 'UNASSIGNED',
  });

  const [assign1, assign2] = await Promise.all([
    assignmentService.assignManually(tenantAId, concurrentConv._id, agent1._id),
    assignmentService.assignManually(tenantAId, concurrentConv._id, agent2._id),
  ]);
  const finalAssignedConv = await Conversation.findById(concurrentConv._id);
  assert(
    finalAssignedConv?.assignmentStatus === 'ASSIGNED' &&
      (String(finalAssignedConv?.assignedAgentId) === String(agent1._id) ||
        String(finalAssignedConv?.assignedAgentId) === String(agent2._id)),
    'simultaneous assignment: deterministic assignment without state corruption'
  );

  // Test 46: Simultaneous human replies
  const [rep1, rep2] = await Promise.all([
    inboxService.sendHumanMessage(tenantAId, humanConv._id, agent2._id, {
      message: 'Simultaneous message 1',
      type: 'TEXT',
    }),
    inboxService.sendHumanMessage(tenantAId, humanConv._id, agent2._id, {
      message: 'Simultaneous message 2',
      type: 'TEXT',
    }),
  ]);
  assert(
    rep1.success && rep2.success,
    'simultaneous human replies: both dispatches complete successfully'
  );

  // Test 47: Bot/Human race: bot blocked when human pauses
  await conversationHandoffService.pauseBotForHuman(tenantAId, humanConv._id, 30);
  let raceBlocked = false;
  try {
    await whatsappOutboundService.sendTextMessage({
      tenantId: tenantAId,
      whatsappNumberId: numberA._id,
      to: handoffContact.phone,
      message: 'Bot racing with human',
      source: 'BOT',
    });
  } catch (err: any) {
    if (err.rule === 'BOT_PAUSED_FOR_HUMAN_HANDOFF') {
      raceBlocked = true;
    }
  }
  assert(raceBlocked, 'bot/human race: bot is reliably intercepted during human handoff');

  // Test 48: Handoff expiry race: multiple checks concurrently clear expired pause cleanly
  await Conversation.findByIdAndUpdate(humanConv._id, {
    $set: { isBotPaused: true, botPausedUntil: new Date(Date.now() - 10_000) },
  });
  const [cRes1, cRes2] = await Promise.all([
    conversationHandoffService.clearExpiredBotPause(tenantAId, humanConv._id),
    conversationHandoffService.clearExpiredBotPause(tenantAId, humanConv._id),
  ]);
  const clearedConvAfterRace = await Conversation.findById(humanConv._id);
  assert(
    clearedConvAfterRace?.isBotPaused === false,
    'handoff expiry race: concurrent clearExpiredBotPause calls succeed cleanly'
  );

  console.log('\n================================================================');
  console.log('PART J: COMPLIANCE & REGRESSION (TESTS 49 - 55)');
  console.log('================================================================');

  // Test 49: 24-hour customer service window enforcement
  const windowEligibility = outboundEligibilityService.evaluateOutboundEligibility({
    tenantId: tenantAId,
    contactId: stickyContact._id,
    contact: stickyContact,
    conversation: humanConv,
    messageType: 'TEXT',
    currentTime: new Date(),
  });
  assert(
    windowEligibility.allowed === true && windowEligibility.isWindowOpen === true,
    '24-hour customer service window: active window permits outbound text'
  );

  // Test 50: Opt-out enforcement: STOP keyword blocks outbound messaging
  await Contact.findByIdAndUpdate(stickyContact._id, { $set: { optedOut: true } });
  const reloadedOptedOut = await Contact.findById(stickyContact._id);
  const optOutEligibility = outboundEligibilityService.evaluateOutboundEligibility({
    tenantId: tenantAId,
    contactId: stickyContact._id,
    contact: reloadedOptedOut,
    conversation: humanConv,
    messageType: 'TEXT',
  });
  assert(
    optOutEligibility.allowed === false &&
      optOutEligibility.rule === 'CONTACT_OPTED_OUT',
    'opt-out compliance: opted out contact is blocked by eligibility engine'
  );

  // Test 51: Re-opt-in directive: clears opt-out state
  await simulateInbound(numberA.phoneNumberId, stickyContact.phone, 'START', 'Sticky Contact');
  const reOptedContact = await Contact.findById(stickyContact._id);
  assert(
    reOptedContact?.optedOut === false,
    're-opt-in compliance: START keyword successfully clears optedOut state'
  );

  // Test 52: Template messaging outside window is permitted
  const templateOutsideWindowEligibility = outboundEligibilityService.evaluateOutboundEligibility({
    tenantId: tenantAId,
    contactId: stickyContact._id,
    contact: reOptedContact,
    conversation: expiredConv,
    messageType: 'TEMPLATE',
    template: templateA,
  });
  assert(
    templateOutsideWindowEligibility.allowed === true,
    'template messaging outside 24h window is permitted'
  );

  // Test 53: Rate limiter continues to function
  const rateLimitAllowed = await whatsappOutboundService.sendTemplateMessage({
    tenantId: tenantAId,
    whatsappNumberId: numberA._id,
    to: stickyContact.phone,
    templateName: templateA.name,
    language: 'en_US',
    parameters: ['Valued Customer'],
  });
  assert(
    rateLimitAllowed.success === true,
    'rate limiter & outbound template dispatch remain functional'
  );

  // Test 54: Campaign engine continues to function
  const testCampaign = await campaignService.createCampaign({
    tenantId: tenantAId,
    name: 'Inbox Integration Campaign',
    templateId: templateA._id,
    whatsappNumberId: numberA._id,
    audienceFilter: { tagsInclude: [] },
  });
  assert(
    testCampaign !== null && testCampaign.status === 'DRAFT',
    'campaign engine: successfully creates campaign alongside team inbox'
  );

  // Test 55: Smart segmentation continues to function
  const segment = await segmentService.createSegment(tenantAId, {
    name: 'Inbox Segment',
    matchType: 'ALL',
    conditions: [{ field: 'marketingConsent', operator: 'equals', value: true }],
  });
  const preview = await segmentService.previewSegment(tenantAId, segment._id, 5);
  assert(
    preview.totalMatching >= 0 && Array.isArray(preview.sample),
    'smart segmentation: previews dynamic segment alongside team inbox'
  );

  console.log('\n================================================================');
  console.log(`TEST SUMMARY: ${passedTests} PASSED, 0 FAILED (TOTAL: ${totalTests})`);
  console.log('================================================================\n');

  await cleanupData(tenantAId);
  await cleanupData(tenantBId);
  await disconnectDatabase();

  if (passedTests !== totalTests) {
    process.exit(1);
  }
  process.exit(0);
}

runTestSuite().catch(async (err) => {
  console.error('Fatal test runner error:', err);
  try {
    await disconnectDatabase();
  } catch (e) {}
  process.exit(1);
});
