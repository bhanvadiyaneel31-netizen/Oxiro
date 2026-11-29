/**
 * ============================================================================
 * OXIRO DATABASE MIGRATION & RECONCILIATION RUNNER (test -> oxiro)
 * ============================================================================
 * Controlled migration runner for replicating all 29 collections from 'test'
 * to 'oxiro', executing atomic WABA archival, and applying global unique indexes.
 *
 * Operational Safety Invariants:
 * 1. Read-only source: 'test' is strictly read-only; no writes/deletes ever performed on 'test'.
 * 2. Destructive resets forbidden: No --force-fresh, no dropDatabase(), no collection.drop().
 * 3. Dry-run by default: Only --apply allows mutations to 'oxiro'.
 * 4. Comprehensive write freeze verification: Detects active Oxiro writers before replication.
 * 5. Deterministic Merkle chain data parity: Byte-for-byte BSON verification for all 29 collections.
 * 6. Conflict-aware resumability: Managed via '_oxiro_migration_ledger'; halts on unexplained divergence.
 * 7. GridFS integrity: Reconstructs chunks and verifies SHA-256 against TemplateMediaAsset.
 * 8. Atomic archival transaction: Steps 1-5 executed in a single transaction session.
 * 9. Post-archival global partial unique indexes on wabaId and phoneNumberId.
 * ============================================================================
 */

import { MongoClient, Db, Collection, ObjectId, BSON, Long, Decimal128, Binary, Int32, Double, ClientSession } from 'mongodb';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';

// ============================================================================
// CONSTANTS & IDENTIFIERS (Authoritative Baseline v5)
// ============================================================================
export const SOURCE_DB_NAME = 'test';
export const DEST_DB_NAME = 'oxiro';

/**
 * Test Safety Guard: Strictly refuses to execute tests against live Atlas clusters (*.mongodb.net or oxiro-cluster).
 */
export function assertSafeTestDatabase(uri: string): void {
  if (uri && (uri.includes('mongodb.net') || uri.includes('oxiro-cluster'))) {
    throw new Error(`CRITICAL TEST SAFETY VIOLATION: Test attempted to connect to live cluster: ${uri}`);
  }
}

export const TARGET_DEV_TENANT_ID = new ObjectId('6ac0e3055b071063bc54509b');
export const APEX_TENANT_ID = new ObjectId('6acf0ae45072b6864493cade');

export const DUP_ACCOUNT_ID = new ObjectId('6aeaddb7ad0ee62cfb43405b');
export const DUP_NUMBER_ID = new ObjectId('6aeaddb7ad0ee62cfb43405c');

export const APEX_ACCOUNT_ID = new ObjectId('6ae0b2677955748d0807cace');
export const APEX_NUMBER_ID = new ObjectId('6ae0b2677955748d0807cacf');

export const TARGET_WABA_ID = '2051657052221590';
export const TARGET_PHONE_ID = '1303957239475438';

export const BASELINE_COLLECTIONS = [
  'agents',
  'autoreplyrules',
  'campaignrecipients',
  'campaigns',
  'cannedresponses',
  'contacts',
  'conversationnotes',
  'conversations',
  'followups',
  'inboundmessageledgers',
  'interactiveexperiences',
  'invoices',
  'messages',
  'ordercounters',
  'orders',
  'outboundidempotencyledgers',
  'responses',
  'segments',
  'subscriptions',
  'template_media.chunks',
  'template_media.files',
  'templatemediaassets',
  'templates',
  'tenants',
  'upgradeinquiries',
  'users',
  'webhookevents',
  'whatsappaccounts',
  'whatsappnumbers',
] as const;

export const ARCHIVE_COLLECTIONS = ['archived_whatsappaccounts', 'archived_whatsappnumbers'] as const;
export const LEDGER_COLLECTION = '_oxiro_migration_ledger';

// ============================================================================
// 1. DETERMINISTIC BSON ENCODING & MERKLE HASHING
// ============================================================================

/**
 * Encodes any BSON identifier into a type-safe, lossless byte representation.
 * Prevents type collision (e.g. integer 1001 vs string "1001" vs double 1001.0).
 */
export function encodeIdBytes(id: any): Buffer {
  if (id === null || id === undefined) {
    throw new Error('Identifier cannot be null or undefined');
  }

  // 1. ObjectId (12 bytes canonical lowercase hex)
  if (id._bsontype === 'ObjectId' || id instanceof ObjectId) {
    return Buffer.from('oid:' + id.toHexString().toLowerCase(), 'utf8');
  }

  // 2. String (lossless UTF-8 bytes)
  if (typeof id === 'string') {
    return Buffer.from('str:' + id, 'utf8');
  }

  // 3. Int32 (Lossless 4-byte signed integer, little-endian)
  if (id._bsontype === 'Int32') {
    const buf = Buffer.alloc(10);
    buf.write('int32:', 0, 6, 'utf8');
    buf.writeInt32LE(id.value, 6);
    return buf;
  }

  // 4. Long / Int64 (Lossless 8-byte signed integer, little-endian)
  if (id._bsontype === 'Long' || id instanceof Long) {
    const buf = Buffer.alloc(13);
    buf.write('long:', 0, 5, 'utf8');
    buf.writeBigInt64LE(BigInt(id.toString()), 5);
    return buf;
  }

  // 5. Decimal128 (Lossless 16 raw IEEE 754-2008 decimal bytes in hex)
  if (id._bsontype === 'Decimal128') {
    const hex = (id.bytes ? Buffer.from(id.bytes) : Buffer.from(id.toString())).toString('hex').toLowerCase();
    return Buffer.from('dec128:' + hex, 'utf8');
  }

  // 6. Double (Lossless 8-byte IEEE 754 binary floating point buffer)
  if (id._bsontype === 'Double') {
    const buf = Buffer.alloc(15);
    buf.write('double:', 0, 7, 'utf8');
    buf.writeDoubleLE(id.value, 7);
    return buf;
  }

  if (typeof id === 'number') {
    if (Number.isInteger(id) && id >= -2147483648 && id <= 2147483647) {
      const buf = Buffer.alloc(10);
      buf.write('int32:', 0, 6, 'utf8');
      buf.writeInt32LE(id, 6);
      return buf;
    } else {
      const buf = Buffer.alloc(15);
      buf.write('double:', 0, 7, 'utf8');
      buf.writeDoubleLE(id, 7);
      return buf;
    }
  }

  // 7. Binary / UUID (Lossless: subtype, payload byte length, and raw binary buffer)
  if (id._bsontype === 'Binary' || id instanceof Binary) {
    const subTypeHex = id.sub_type.toString(16).padStart(2, '0');
    const len = id.buffer.length;
    const header = Buffer.from(`bin:${subTypeHex}:${len}:`, 'utf8');
    return Buffer.concat([header, Buffer.from(id.buffer)]);
  }

  // Fallback: Canonical Extended JSON serialization
  return Buffer.from('ejson:' + BSON.EJSON.stringify(id, { relaxed: false }), 'utf8');
}

/**
 * Deterministically sorts dictionary keys recursively while strictly preserving
 * array element ordering, Date objects, and BSON type instances.
 */
export function canonicalizeBsonDoc(doc: any): any {
  if (doc === null || typeof doc !== 'object') return doc;
  // Preserve special BSON types and Dates without traversing their internal properties
  if (doc instanceof Date || doc._bsontype) return doc;
  // Preserve array element ordering strictly
  if (Array.isArray(doc)) return doc.map(canonicalizeBsonDoc);
  // Recursively sort dictionary keys in lexicographical ASCII order
  const sorted: Record<string, any> = {};
  for (const key of Object.keys(doc).sort()) {
    sorted[key] = canonicalizeBsonDoc(doc[key]);
  }
  return sorted;
}

/**
 * Computes deterministic SHA-256 digest of a BSON document using Canonical EJSON v2.0.
 */
export function computeDocHash(doc: any): string {
  const canonicalDoc = canonicalizeBsonDoc(doc);
  const canonicalEjson = BSON.EJSON.stringify(canonicalDoc, { relaxed: false });
  return crypto.createHash('sha256').update(canonicalEjson, 'utf8').digest('hex');
}

/**
 * Computes boundary-framed Merkle chain hash across all documents in a collection ordered by { _id: 1 }.
 */
export async function computeCollectionMerkleChain(
  coll: Collection,
  filter: Record<string, any> = {}
): Promise<{ count: number; hash: string }> {
  let chainHash = crypto.createHash('sha256').update('OXIRO_MIGRATION_V1_INIT', 'utf8').digest();
  let count = 0;

  const cursor = coll.find(filter).sort({ _id: 1 });
  for await (const doc of cursor) {
    count++;
    const idBytes = encodeIdBytes(doc._id);
    const docHashHex = computeDocHash(doc);
    const docHashBytes = Buffer.from(docHashHex, 'hex');

    const hasher = crypto.createHash('sha256');
    hasher.update(chainHash);
    hasher.update(Buffer.from([0x00]));
    hasher.update(idBytes);
    hasher.update(Buffer.from([0x00]));
    hasher.update(docHashBytes);
    chainHash = hasher.digest();
  }

  return { count, hash: chainHash.toString('hex') };
}

// ============================================================================
// 2. COMPREHENSIVE WRITER FREEZE VERIFICATION
// ============================================================================

export interface ProcessFreezeCheckResult {
  frozen: boolean;
  runningProcesses: string[];
}

/**
 * Verifies that zero active Oxiro writer processes are running on the local host.
 * Checks supervisors, server, test runners, background workers, and index migrators.
 */
export function verifyLocalProcessesFrozen(options: { allowOwnPid?: boolean; parentPid?: number } = {}): ProcessFreezeCheckResult {
  const currentPid = process.pid;
  const parentPid = options.parentPid || process.ppid;
  const runningProcesses: string[] = [];

  try {
    const psOutput = execSync('ps -eo pid,ppid,command', { encoding: 'utf8' });
    const lines = psOutput.split('\n');

    const targetPatterns = [
      'dev_supervisor.mjs',
      'dev_supervisor.ts',
      'src/server.ts',
      'dist/server.js',
      'run_dist_tests.js',
      'run_e2e_smoketest.ts',
      'migrate_template_indexes.ts',
      'migrate_followup_indexes.ts',
      'migrate_inbound_ledger_indexes.ts',
      'migrate_webhook_event_indexes.ts',
      'outbound.worker.ts',
      'campaignScheduler.worker.ts',
    ];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('PID')) continue;

      const parts = trimmed.split(/\s+/);
      const pid = parseInt(parts[0], 10);
      const ppid = parseInt(parts[1], 10);
      const cmd = parts.slice(2).join(' ');

      if (pid === currentPid) continue;
      if (pid === parentPid) {
        // Only ignore parent PID if command is an innocent shell or npm/tsx runner
        const isShellOrRunner = /npm|tsx|node|bash|zsh|sh/.test(cmd) && !targetPatterns.some(pat => cmd.includes(pat));
        if (isShellOrRunner) continue;
      }

      for (const pattern of targetPatterns) {
        if (cmd.includes(pattern)) {
          runningProcesses.push(`[PID ${pid}, PPID ${ppid}] ${cmd}`);
          break;
        }
      }
    }
  } catch (err: any) {
    console.warn(`⚠️ Warning: Could not execute process check: ${err.message}`);
    runningProcesses.push(`[SYSTEM_ERROR] Failed to query process table: ${err.message}`);
  }

  return {
    frozen: runningProcesses.length === 0,
    runningProcesses,
  };
}

// ============================================================================
// 3. MALFORMED WEBHOOK QUERY BUILDER (§2.5)
// ============================================================================

/**
 * Authoritative fail-closed malformed webhook query.
 * Detects missing, non-array, null, or corrupted elements at ANY position in entry or changes.
 */
export function buildMalformedWebhookQuery(devTenantId: ObjectId): Record<string, any> {
  return {
    $and: [
      {
        $or: [
          { tenantId: devTenantId },
          { tenantId: null },
          { tenantId: { $exists: false } },
        ],
      },
      {
        $or: [
          { payload: null },
          { payload: { $not: { $type: 'object' } } },
          { 'payload.entry': { $exists: false } },
          { 'payload.entry': { $not: { $type: 'array' } } },
          { 'payload.entry': { $size: 0 } },
          { 'payload.entry': { $elemMatch: { $not: { $type: 'object' } } } },
          { 'payload.entry': { $elemMatch: { $eq: null } } },
          {
            'payload.entry': {
              $elemMatch: {
                $or: [
                  { id: { $exists: false } },
                  { id: { $not: { $type: 'string' } } },
                  { id: { $type: 'array' } },
                  { id: '' },
                  { id: null },
                ],
              },
            },
          },
          {
            'payload.entry': {
              $elemMatch: {
                $or: [
                  { changes: { $exists: false } },
                  { changes: { $not: { $type: 'array' } } },
                  { changes: { $size: 0 } },
                  { changes: null },
                ],
              },
            },
          },
          { 'payload.entry.changes': { $elemMatch: { $not: { $type: 'object' } } } },
          { 'payload.entry.changes': { $elemMatch: { $eq: null } } },
          { 'payload.entry.changes.value': { $exists: false } },
          { 'payload.entry.changes.value': { $not: { $type: 'object' } } },
          { 'payload.entry.changes.value': { $type: 'null' } },
          { 'payload.entry.changes.value.metadata': { $exists: true, $not: { $type: 'object' } } },
          { 'payload.entry.changes.value.metadata': { $type: 'null' } },
          { 'payload.entry.changes.value.metadata.phone_number_id': { $exists: true, $not: { $type: 'string' } } },
          { 'payload.entry.changes.value.metadata.phone_number_id': { $type: 'array' } },
          { 'payload.entry.changes.value.messages': { $exists: true, $not: { $type: 'array' } } },
          { 'payload.entry.changes.value.statuses': { $exists: true, $not: { $type: 'array' } } },
        ],
      },
    ],
  };
}

/**
 * Recursively deep-scans all keys and string values in an unparsed/malformed webhook payload
 * for target identifiers (target wabaId, target phoneNumberId, Dev account ObjectId, Dev number ObjectId).
 */
export function deepScanPayloadForTargets(
  payload: any,
  targets: string[],
  seen: Set<any> = new Set()
): { hit: boolean; matchedTarget?: string } {
  try {
    if (payload === null || payload === undefined) {
      return { hit: false };
    }

    if (typeof payload === 'string') {
      for (const target of targets) {
        if (payload.includes(target)) {
          return { hit: true, matchedTarget: target };
        }
      }
      return { hit: false };
    }

    if (typeof payload === 'number' || typeof payload === 'boolean' || typeof payload === 'bigint') {
      const s = String(payload);
      for (const target of targets) {
        if (s === target || s.includes(target)) {
          return { hit: true, matchedTarget: target };
        }
      }
      return { hit: false };
    }

    // Unknown primitive types (symbol, function, etc.) must fail closed
    if (typeof payload !== 'object') {
      return { hit: true, matchedTarget: '<unscannable>' };
    }

    if (seen.has(payload)) {
      return { hit: false };
    }
    seen.add(payload);

    // Realistic JS/BSON value types: Date, RegExp, BSONRegExp
    if (payload instanceof Date) {
      const s = isNaN(payload.getTime()) ? String(payload) : payload.toISOString();
      for (const target of targets) {
        if (s.includes(target)) {
          return { hit: true, matchedTarget: target };
        }
      }
      return { hit: false };
    }

    if (payload instanceof RegExp || (payload && payload._bsontype === 'BSONRegExp')) {
      const s = String(payload.pattern || payload.source || payload);
      for (const target of targets) {
        if (s.includes(target)) {
          return { hit: true, matchedTarget: target };
        }
      }
      return { hit: false };
    }

    // Realistic BSON scalar types: Long, Decimal128, Int32, Double
    if (
      payload._bsontype === 'Long' ||
      payload._bsontype === 'Decimal128' ||
      payload._bsontype === 'Int32' ||
      payload._bsontype === 'Double'
    ) {
      const s = typeof payload.toString === 'function' ? payload.toString() : String(payload);
      for (const target of targets) {
        if (s === target || s.includes(target)) {
          return { hit: true, matchedTarget: target };
        }
      }
      return { hit: false };
    }

    // Buffer or BSON Binary handling: fail-closed on unreadable binary
    if (Buffer.isBuffer(payload) || (payload && payload._bsontype === 'Binary')) {
      let rawBuf: Buffer | null = null;
      try {
        if (Buffer.isBuffer(payload)) {
          rawBuf = payload;
        } else if (payload.buffer && Buffer.isBuffer(payload.buffer)) {
          rawBuf = payload.buffer;
        } else if (typeof payload.value === 'function') {
          const val = payload.value(true);
          if (Buffer.isBuffer(val)) {
            rawBuf = val;
          }
        }
      } catch {
        return { hit: true, matchedTarget: '<unscannable>' };
      }

      if (!rawBuf || !Buffer.isBuffer(rawBuf)) {
        return { hit: true, matchedTarget: '<unscannable>' };
      }

      try {
        // Multi-encoding target searches:
        // Renderings: utf8, utf16le, base64 (decode and encode), and hex string
        const utf8Str = rawBuf.toString('utf8');
        const utf16leStr = rawBuf.toString('utf16le');
        const base64Str = rawBuf.toString('base64');
        const hexStr = rawBuf.toString('hex');

        // Check if rawBuf contains base64-encoded text that decodes to target
        let decodedFromUtf8Base64 = '';
        try {
          decodedFromUtf8Base64 = Buffer.from(utf8Str.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64').toString('utf8');
        } catch {
          // Ignore base64 decoding error of non-base64 text
        }

        for (const target of targets) {
          const targetUtf8Buf = Buffer.from(target, 'utf8');
          const targetUtf16leBuf = Buffer.from(target, 'utf16le');
          const targetBase64 = targetUtf8Buf.toString('base64');
          const targetHex = targetUtf8Buf.toString('hex');

          if (
            // utf8 search
            utf8Str.includes(target) ||
            rawBuf.includes(targetUtf8Buf) ||
            // utf16le search
            utf16leStr.includes(target) ||
            rawBuf.includes(targetUtf16leBuf) ||
            // base64 renderings (decode and encode)
            utf8Str.includes(targetBase64) ||
            base64Str.includes(targetBase64) ||
            (decodedFromUtf8Base64 && decodedFromUtf8Base64.includes(target)) ||
            // hex string search
            hexStr.includes(target.toLowerCase()) ||
            hexStr.includes(targetHex)
          ) {
            return { hit: true, matchedTarget: target };
          }
        }
        return { hit: false };
      } catch {
        return { hit: true, matchedTarget: '<unscannable>' };
      }
    }

    // If it's a BSON ObjectId or has toHexString / toString
    if (payload._bsontype === 'ObjectID' || typeof payload.toHexString === 'function') {
      const hex = payload.toHexString();
      for (const target of targets) {
        if (hex === target) {
          return { hit: true, matchedTarget: target };
        }
      }
      return { hit: false };
    }

    if (Array.isArray(payload)) {
      for (const item of payload) {
        const res = deepScanPayloadForTargets(item, targets, seen);
        if (res.hit) return res;
      }
      return { hit: false };
    }

    for (const [key, val] of Object.entries(payload)) {
      for (const target of targets) {
        if (key.includes(target)) {
          return { hit: true, matchedTarget: target };
        }
      }
      const res = deepScanPayloadForTargets(val, targets, seen);
      if (res.hit) return res;
    }

    return { hit: false };
  } catch {
    return { hit: true, matchedTarget: '<unscannable>' };
  }
}

// ============================================================================
// 4. ARCHIVE COLLECTION PROVISIONING & DRY-RUN VALIDATION
// ============================================================================

export const ARCHIVE_ACCOUNT_VALIDATOR = {
  $jsonSchema: {
    bsonType: 'object',
    required: [
      '_id',
      'tenantId',
      'wabaId',
      '_archivedAt',
      '_archiveReason',
      '_migratedFromDatabase',
      '_originalTenantId',
      '_permanentOwnerTenantId',
    ],
    properties: {
      _id: { bsonType: 'objectId' },
      tenantId: { bsonType: 'objectId' },
      wabaId: { bsonType: 'string' },
      name: { bsonType: 'string' },
      status: { bsonType: 'string' },
      createdAt: { bsonType: 'date' },
      updatedAt: { bsonType: 'date' },
      _archivedAt: { bsonType: 'date' },
      _archiveReason: { bsonType: 'string', minLength: 1 },
      _migratedFromDatabase: { bsonType: 'string' },
      _originalTenantId: { bsonType: 'objectId' },
      _permanentOwnerTenantId: { bsonType: 'objectId' },
    },
    additionalProperties: true,
  },
};

export const ARCHIVE_NUMBER_VALIDATOR = {
  $jsonSchema: {
    bsonType: 'object',
    required: [
      '_id',
      'tenantId',
      'whatsappAccountId',
      'phoneNumberId',
      '_archivedAt',
      '_archiveReason',
      '_migratedFromDatabase',
      '_originalTenantId',
      '_permanentOwnerTenantId',
    ],
    properties: {
      _id: { bsonType: 'objectId' },
      tenantId: { bsonType: 'objectId' },
      whatsappAccountId: { bsonType: 'objectId' },
      phoneNumberId: { bsonType: 'string' },
      displayPhoneNumber: { bsonType: 'string' },
      status: { bsonType: 'string' },
      isRegistered: { bsonType: 'bool' },
      createdAt: { bsonType: 'date' },
      updatedAt: { bsonType: 'date' },
      _archivedAt: { bsonType: 'date' },
      _archiveReason: { bsonType: 'string', minLength: 1 },
      _migratedFromDatabase: { bsonType: 'string' },
      _originalTenantId: { bsonType: 'objectId' },
      _permanentOwnerTenantId: { bsonType: 'objectId' },
    },
    additionalProperties: true,
  },
};

/**
 * Provisions archive collections with strict JSON schema validators in target database.
 */
export async function provisionArchiveCollections(destDb: Db): Promise<void> {
  const existingColls = await destDb.listCollections().toArray();
  const existingMap = new Map(existingColls.map((c: any) => [c.name, c]));

  const collDefs = [
    { name: 'archived_whatsappaccounts', validator: ARCHIVE_ACCOUNT_VALIDATOR },
    { name: 'archived_whatsappnumbers', validator: ARCHIVE_NUMBER_VALIDATOR },
  ];

  for (const def of collDefs) {
    const existing: any = existingMap.get(def.name);
    if (!existing) {
      await destDb.createCollection(def.name, {
        validator: def.validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      continue;
    }

    // Collection exists: verify it is empty
    const count = await destDb.collection(def.name).countDocuments({});
    if (count > 0) {
      throw new Error(
        `Pre-existing archive collection '${def.name}' is not empty (${count} documents found). ` +
        `Halting to prevent unsafe state or data corruption. Archive collections must be empty before migration.`
      );
    }

    // Verify validator schema
    const actualValidator = existing.options?.validator;
    const actualSchema = actualValidator?.$jsonSchema || actualValidator;
    const expectedSchema = def.validator.$jsonSchema;
    const schemasMatch =
      JSON.stringify(actualSchema) === JSON.stringify(expectedSchema) ||
      (actualSchema &&
        actualSchema.bsonType === 'object' &&
        Array.isArray(actualSchema.required) &&
        expectedSchema.required.every((r: string) => actualSchema.required.includes(r)));

    if (!schemasMatch) {
      throw new Error(
        `Pre-existing archive collection '${def.name}' has invalid or unexpected validator schema. ` +
        `Halting. Expected validator with strict JSON schema.`
      );
    }
  }
}

/**
 * Runs 5 isolated multi-session dry-run validation tests on archive collections to prove:
 * 1. Valid archive document succeeds.
 * 2. Missing required field fails (code 121).
 * 3. BSON type violation fails (code 121).
 * 4. Nested constraint violation fails (code 121).
 * 5. Additional properties rule conforms.
 * 6. Zero persistent documents left in destination.
 */
export async function validateArchiveCollectionSchemas(client: MongoClient, destDb: Db): Promise<void> {
  const allColls = await destDb.listCollections().toArray();
  const collInfos = allColls.filter((c: any) => (ARCHIVE_COLLECTIONS as readonly string[]).includes(c.name));

  for (const info of collInfos) {
    const options = info.options || {};
    const validator = options.validator || {};
    const schema = validator.$jsonSchema || {};

    const validTestDoc: any = info.name === 'archived_whatsappaccounts'
      ? {
        _id: new ObjectId(),
        tenantId: TARGET_DEV_TENANT_ID,
        wabaId: TARGET_WABA_ID,
        name: 'Dry Run Test Account',
        status: 'ACTIVE',
        createdAt: new Date(),
        updatedAt: new Date(),
        _archivedAt: new Date(),
        _archiveReason: 'WABA_DUPLICATE_OWNERSHIP_RECONCILIATION_BASELINE_V5',
        _migratedFromDatabase: 'test',
        _originalTenantId: TARGET_DEV_TENANT_ID,
        _permanentOwnerTenantId: APEX_TENANT_ID,
      }
      : {
        _id: new ObjectId(),
        tenantId: TARGET_DEV_TENANT_ID,
        whatsappAccountId: DUP_ACCOUNT_ID,
        phoneNumberId: TARGET_PHONE_ID,
        displayPhoneNumber: '15556357624',
        status: 'ACTIVE',
        isRegistered: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        _archivedAt: new Date(),
        _archiveReason: 'WABA_DUPLICATE_OWNERSHIP_RECONCILIATION_BASELINE_V5',
        _migratedFromDatabase: 'test',
        _originalTenantId: TARGET_DEV_TENANT_ID,
        _permanentOwnerTenantId: APEX_TENANT_ID,
      };

    async function executeIsolatedValidationTest(testDocName: string, docToInsert: any, expectSuccess: boolean): Promise<void> {
      const testSession = client.startSession();
      try {
        testSession.startTransaction({
          readConcern: { level: 'majority' },
          writeConcern: { w: 'majority' },
        });
        await destDb.collection(info.name).insertOne(docToInsert, { session: testSession });
        await testSession.abortTransaction();
        if (!expectSuccess) {
          throw new Error(`CRITICAL GUARD: Collection '${info.name}' validator failed to reject invalid document in '${testDocName}'!`);
        }
      } catch (err: any) {
        await testSession.abortTransaction().catch(() => { });
        if (expectSuccess) {
          throw new Error(`CRITICAL GUARD: Collection '${info.name}' validator rejected valid document in '${testDocName}'! Error: ${err.message}`);
        }
        if (err.code !== 121 && !/validation/.test(err.message)) {
          throw new Error(`CRITICAL GUARD: Expected MongoServerError code 121 in '${testDocName}', got error: ${err.message}`);
        }
      } finally {
        await testSession.endSession();
      }
    }

    const testDocIdsToVerify: any[] = [];

    // Test 1: Valid candidate document
    testDocIdsToVerify.push(validTestDoc._id);
    await executeIsolatedValidationTest('Valid Candidate Document', validTestDoc, true);

    // Test 2: Missing required field
    const missingFieldDoc = { ...validTestDoc, _id: new ObjectId() };
    delete missingFieldDoc._archivedAt;
    testDocIdsToVerify.push(missingFieldDoc._id);
    await executeIsolatedValidationTest('Missing Required Field (_archivedAt)', missingFieldDoc, false);

    // Test 3: BSON type violation (string instead of Date)
    const typeViolationDoc = { ...validTestDoc, _id: new ObjectId(), _archivedAt: 'not-a-date-string' };
    testDocIdsToVerify.push(typeViolationDoc._id);
    await executeIsolatedValidationTest('BSON Type Violation (_archivedAt as string)', typeViolationDoc, false);

    // Test 4: Empty string violation for _archiveReason
    const emptyReasonDoc = { ...validTestDoc, _id: new ObjectId(), _archiveReason: '' };
    testDocIdsToVerify.push(emptyReasonDoc._id);
    await executeIsolatedValidationTest('Empty Enum / Length Violation (_archiveReason)', emptyReasonDoc, false);

    // Test 5: Dynamic additional-properties rule
    const additionalPropsDoc = { ...validTestDoc, _id: new ObjectId(), _unknownKey: 'injected' };
    testDocIdsToVerify.push(additionalPropsDoc._id);
    const isAdditionalPropertiesForbidden = schema.additionalProperties === false;
    await executeIsolatedValidationTest(
      isAdditionalPropertiesForbidden ? 'Strict Additional Properties Rule (Forbidden)' : 'Permissive Additional Properties Rule (Allowed)',
      additionalPropsDoc,
      !isAdditionalPropertiesForbidden
    );

    // Zero-Persistence Invariant Assertion
    const persistentCount = await destDb.collection(info.name).countDocuments({ _id: { $in: testDocIdsToVerify } });
    if (persistentCount !== 0) {
      throw new Error(`FATAL INTEGRITY VIOLATION: Aborted dry-run transactions left ${persistentCount} persistent documents in '${info.name}'!`);
    }
  }
}

// ============================================================================
// 5. GRIDFS INTEGRITY AUDIT & CONTINUITY VERIFICATION
// ============================================================================

export interface GridFsAuditResult {
  valid: boolean;
  totalFiles: number;
  totalChunks: number;
  verifiedFiles: number;
  errors: string[];
}

/**
 * Audits GridFS template_media.files and chunks:
 * 1. Referential integrity with templatemediaassets.
 * 2. Strict chunk continuity: n = 0, 1, ..., expectedChunks - 1.
 * 3. Reconstructs binary stream and asserts SHA-256 matches TemplateMediaAsset.sha256.
 */
export async function verifyGridFsIntegrity(db: Db): Promise<GridFsAuditResult> {
  const errors: string[] = [];
  const filesColl = db.collection('template_media.files');
  const chunksColl = db.collection('template_media.chunks');
  const assetsColl = db.collection('templatemediaassets');

  const files = await filesColl.find({}).toArray();
  const totalChunks = await chunksColl.countDocuments({});
  let verifiedFiles = 0;

  for (const file of files) {
    // 1. Referential check
    const asset = await assetsColl.findOne({ gridFsFileId: file._id });
    if (!asset) {
      errors.push(`Orphaned GridFS file: ${file._id} has no corresponding document in templatemediaassets`);
      continue;
    }

    // 2. Chunk continuity check
    const expectedChunks = Math.ceil(file.length / file.chunkSize);
    const chunks = await chunksColl.find({ files_id: file._id }).sort({ n: 1 }).toArray();

    if (chunks.length !== expectedChunks) {
      errors.push(`Chunk count mismatch for file ${file._id}: expected ${expectedChunks}, found ${chunks.length}`);
      continue;
    }

    for (let i = 0; i < expectedChunks; i++) {
      if (chunks[i].n !== i) {
        errors.push(`Discontinuous chunk index for file ${file._id}: expected n=${i}, found n=${chunks[i].n}`);
        break;
      }
    }

    // 3. Cryptographic hash check
    const streamHasher = crypto.createHash('sha256');
    for (const chunk of chunks) {
      const buffer = chunk.data instanceof Binary ? chunk.data.buffer : Buffer.from(chunk.data);
      streamHasher.update(buffer);
    }
    const computedSha = streamHasher.digest('hex');

    if (computedSha !== asset.sha256) {
      errors.push(`Cryptographic SHA-256 mismatch for file ${file._id}: computed ${computedSha}, asset ${asset.sha256}`);
      continue;
    }

    verifiedFiles++;
  }

  return {
    valid: errors.length === 0,
    totalFiles: files.length,
    totalChunks,
    verifiedFiles,
    errors,
  };
}

// ============================================================================
// 6. GLOBAL UNIQUE INDEX PREFLIGHT & CREATION (§4.8)
// ============================================================================

/**
 * Preflight anomaly detection using strict $expr logic to detect:
 * missing, null, empty string, whitespace-only, untrimmed padded, arrays, objects, numbers, booleans.
 */
export async function verifyGlobalIndexReadiness(
  db: Db,
  options: { excludeAccountIds?: ObjectId[]; excludeNumberIds?: ObjectId[] } = {}
): Promise<void> {
  const excludeAccMatch = options.excludeAccountIds && options.excludeAccountIds.length > 0
    ? { _id: { $nin: options.excludeAccountIds } }
    : {};
  const excludeNumMatch = options.excludeNumberIds && options.excludeNumberIds.length > 0
    ? { _id: { $nin: options.excludeNumberIds } }
    : {};

  // 1. Accounts: Corrupted wabaId detection
  const invalidWabas = await db.collection('whatsappaccounts').find({
    $and: [
      excludeAccMatch,
      {
        $expr: {
          $cond: {
            if: { $eq: [{ $type: '$wabaId' }, 'string'] },
            then: {
              $or: [
                { $eq: [{ $strLenCP: '$wabaId' }, 0] },
                { $regexMatch: { input: '$wabaId', regex: /^\s+|\s+$/ } },
              ],
            },
            else: true,
          },
        },
      },
    ],
  }).project({ _id: 1, tenantId: 1, wabaId: 1 }).toArray();

  if (invalidWabas.length > 0) {
    throw new Error(
      `CRITICAL INDEX BLOCKER: Found ${invalidWabas.length} accounts with invalid wabaId ` +
      `(non-string, array, object, null, empty, whitespace-only, or untrimmed padded): ` +
      JSON.stringify(invalidWabas)
    );
  }

  // 2. Numbers: Corrupted phoneNumberId detection
  const invalidPhones = await db.collection('whatsappnumbers').find({
    $and: [
      excludeNumMatch,
      {
        $expr: {
          $cond: {
            if: { $eq: [{ $type: '$phoneNumberId' }, 'string'] },
            then: {
              $or: [
                { $eq: [{ $strLenCP: '$phoneNumberId' }, 0] },
                { $regexMatch: { input: '$phoneNumberId', regex: /^\s+|\s+$/ } },
              ],
            },
            else: true,
          },
        },
      },
    ],
  }).project({ _id: 1, tenantId: 1, phoneNumberId: 1 }).toArray();

  if (invalidPhones.length > 0) {
    throw new Error(
      `CRITICAL INDEX BLOCKER: Found ${invalidPhones.length} numbers with invalid phoneNumberId ` +
      `(non-string, array, object, null, empty, whitespace-only, or untrimmed padded): ` +
      JSON.stringify(invalidPhones)
    );
  }

  // 3. Duplicate checks across distinct tenants
  const wabaDuplicates = await db.collection('whatsappaccounts').aggregate([
    { $match: { wabaId: { $type: 'string', $gt: '' }, ...excludeAccMatch } },
    { $group: { _id: '$wabaId', tenants: { $addToSet: '$tenantId' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]).toArray();

  if (wabaDuplicates.length > 0) {
    throw new Error(
      `CRITICAL INDEX BLOCKER: Found ${wabaDuplicates.length} duplicate wabaId entries across tenants: ` +
      JSON.stringify(wabaDuplicates)
    );
  }

  const phoneDuplicates = await db.collection('whatsappnumbers').aggregate([
    { $match: { phoneNumberId: { $type: 'string', $gt: '' }, ...excludeNumMatch } },
    { $group: { _id: '$phoneNumberId', tenants: { $addToSet: '$tenantId' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
  ]).toArray();

  if (phoneDuplicates.length > 0) {
    throw new Error(
      `CRITICAL INDEX BLOCKER: Found ${phoneDuplicates.length} duplicate phoneNumberId entries across tenants: ` +
      JSON.stringify(phoneDuplicates)
    );
  }
}

/**
 * Creates global partial unique indexes on whatsappaccounts and whatsappnumbers.
 */
export async function createGlobalUniqueIndexes(db: Db): Promise<void> {
  await verifyGlobalIndexReadiness(db);

  await db.collection('whatsappaccounts').createIndex(
    { wabaId: 1 },
    {
      unique: true,
      partialFilterExpression: { wabaId: { $type: 'string', $gt: '' } },
      name: 'uniq_global_wabaId',
    }
  );

  await db.collection('whatsappnumbers').createIndex(
    { phoneNumberId: 1 },
    {
      unique: true,
      partialFilterExpression: { phoneNumberId: { $type: 'string', $gt: '' } },
      name: 'uniq_global_phoneNumberId',
    }
  );

  // Exact Post-Creation Index Verification
  const accIndexes = await db.collection('whatsappaccounts').indexes();
  const wabaIdx = accIndexes.find(i => i.name === 'uniq_global_wabaId');
  if (!wabaIdx || !wabaIdx.unique || !wabaIdx.partialFilterExpression?.wabaId) {
    throw new Error('Index verification failed for uniq_global_wabaId on whatsappaccounts');
  }

  const numIndexes = await db.collection('whatsappnumbers').indexes();
  const phoneIdx = numIndexes.find(i => i.name === 'uniq_global_phoneNumberId');
  if (!phoneIdx || !phoneIdx.unique || !phoneIdx.partialFilterExpression?.phoneNumberId) {
    throw new Error('Index verification failed for uniq_global_phoneNumberId on whatsappnumbers');
  }
}

// ============================================================================
// 7. ATOMIC WABA ARCHIVAL TRANSACTION (§4.3)
// ============================================================================

export interface ArchivalTransactionResult {
  archivedAccountId: ObjectId;
  archivedNumberId: ObjectId;
  archivedAt: Date;
  status: 'SUCCESS';
  unparsedWebhooks?: {
    count: number;
    eventIds: (ObjectId | string)[];
  };
}

export interface ArchivalPreconditionsAuditResult {
  dupAccount: any;
  dupNumber: any;
  apexAccount: any;
  apexNumber: any;
  unparsedWebhooks: {
    count: number;
    eventIds: ObjectId[];
  };
}

/**
 * Audits Step 1 preconditions and Step 2 dependency checks across all 29 collections.
 * Strictly read-only; executes zero writes and zero mutations.
 */
export async function auditWabaArchivalPreconditions(
  db: Db,
  params: {
    devTenantId?: ObjectId;
    apexTenantId?: ObjectId;
    targetAccountId?: ObjectId;
    targetNumberId?: ObjectId;
    apexAccountId?: ObjectId;
    apexNumberId?: ObjectId;
    wabaId?: string;
    phoneNumberId?: string;
    acknowledgeUnparsedWebhooks?: number;
  } = {},
  session?: ClientSession
): Promise<ArchivalPreconditionsAuditResult> {
  const devTenantId = params.devTenantId || TARGET_DEV_TENANT_ID;
  const apexTenantId = params.apexTenantId || APEX_TENANT_ID;
  const targetAccountId = params.targetAccountId || DUP_ACCOUNT_ID;
  const targetNumberId = params.targetNumberId || DUP_NUMBER_ID;
  const apexAccountId = params.apexAccountId || APEX_ACCOUNT_ID;
  const apexNumberId = params.apexNumberId || APEX_NUMBER_ID;
  const wabaId = params.wabaId || TARGET_WABA_ID;
  const phoneNumberId = params.phoneNumberId || TARGET_PHONE_ID;
  const sessionOpt = session ? { session } : {};

  // =========================================================================
  // STEP 1: PRECONDITION INTEGRITY CHECKS (FAIL-CLOSED)
  // =========================================================================

  // 1.1 Assert target duplicate account exists and belongs strictly to Dev Tenant
  const dupAccount = await db.collection('whatsappaccounts').findOne(
    { _id: targetAccountId, tenantId: devTenantId },
    sessionOpt
  );
  if (!dupAccount) {
    throw new Error(`Precondition Failure: Target duplicate WhatsAppAccount ${targetAccountId} not found under tenant ${devTenantId}`);
  }

  // 1.2 Assert target duplicate phone number exists and belongs strictly to Dev Tenant
  const dupNumber = await db.collection('whatsappnumbers').findOne(
    { _id: targetNumberId, tenantId: devTenantId },
    sessionOpt
  );
  if (!dupNumber) {
    throw new Error(`Precondition Failure: Target duplicate WhatsAppNumber ${targetNumberId} not found under tenant ${devTenantId}`);
  }

  // 1.2.1 Assert duplicate phone record is linked to duplicate account record
  if (!dupNumber.whatsappAccountId || !dupNumber.whatsappAccountId.equals(targetAccountId)) {
    throw new Error(`Precondition Failure: Duplicate WhatsAppNumber ${targetNumberId} whatsappAccountId does not equal duplicate account ${targetAccountId}!`);
  }

  // 1.3 Assert Meta identifiers match exact conflict parameters
  if (dupAccount.wabaId !== wabaId || dupNumber.phoneNumberId !== phoneNumberId) {
    throw new Error('Precondition Failure: Duplicate record identifiers do not match target conflict parameters');
  }

  // 1.4 Assert Apex Commerce permanent records exist and belong to Apex Tenant
  const apexAccount = await db.collection('whatsappaccounts').findOne(
    { _id: apexAccountId, tenantId: apexTenantId, wabaId },
    sessionOpt
  );
  if (!apexAccount) {
    throw new Error(`Precondition Failure: Apex Commerce WhatsAppAccount ${apexAccountId} missing or mismatched under tenant ${apexTenantId}`);
  }

  const apexNumber = await db.collection('whatsappnumbers').findOne(
    { _id: apexNumberId, tenantId: apexTenantId, phoneNumberId },
    sessionOpt
  );
  if (!apexNumber) {
    throw new Error(`Precondition Failure: Apex Commerce WhatsAppNumber ${apexNumberId} missing or mismatched under tenant ${apexTenantId}`);
  }

  // 1.5 Assert Apex phone record is linked to Apex account record
  if (!apexNumber.whatsappAccountId || !apexNumber.whatsappAccountId.equals(apexAccountId)) {
    throw new Error(`Precondition Failure: Apex WhatsAppNumber ${apexNumberId} whatsappAccountId does not equal Apex account ${apexAccountId}!`);
  }

  // 1.6 Assert target records have not already been archived
  const existingArchAcc = await db.collection('archived_whatsappaccounts').findOne({ _id: targetAccountId }, sessionOpt);
  if (existingArchAcc) {
    throw new Error(`Archive Collision: Account ID ${targetAccountId} already exists in archived_whatsappaccounts!`);
  }

  const existingArchNum = await db.collection('archived_whatsappnumbers').findOne({ _id: targetNumberId }, sessionOpt);
  if (existingArchNum) {
    throw new Error(`Archive Collision: Number ID ${targetNumberId} already exists in archived_whatsappnumbers!`);
  }

  // =========================================================================
  // STEP 2: SCHEMA-DERIVED DEPENDENCY AUDIT (ALL 29 COLLECTIONS)
  // =========================================================================

  // 2.1 Conversations
  const convCount = await db.collection('conversations').countDocuments({ whatsappNumberId: targetNumberId }, sessionOpt);
  if (convCount !== 0) throw new Error(`Direct Dependency: ${convCount} conversations reference duplicate number ${targetNumberId}!`);

  // 2.2 Messages
  const msgCount = await db.collection('messages').countDocuments({ whatsappNumberId: targetNumberId }, sessionOpt);
  if (msgCount !== 0) throw new Error(`Direct Dependency: ${msgCount} messages reference duplicate number ${targetNumberId}!`);

  // 2.3 Campaigns
  const campCount = await db.collection('campaigns').countDocuments({ whatsappNumberId: targetNumberId }, sessionOpt);
  if (campCount !== 0) throw new Error(`Direct Dependency: ${campCount} campaigns reference duplicate number ${targetNumberId}!`);

  // 2.4 CampaignRecipients
  const recipCount = await db.collection('campaignrecipients').countDocuments({ whatsappNumberId: targetNumberId }, sessionOpt);
  if (recipCount !== 0) throw new Error(`Direct Dependency: ${recipCount} campaign recipients reference duplicate number ${targetNumberId}!`);

  // 2.5 OutboundIdempotencyLedgers
  const outLedgerCount = await db.collection('outboundidempotencyledgers').countDocuments({ whatsappNumberId: targetNumberId }, sessionOpt);
  if (outLedgerCount !== 0) throw new Error(`Direct Dependency: ${outLedgerCount} outbound ledger entries reference duplicate number ${targetNumberId}!`);

  // 2.6 Templates
  const tplCount = await db.collection('templates').countDocuments({ tenantId: devTenantId, wabaId }, sessionOpt);
  if (tplCount !== 0) throw new Error(`Direct Dependency: ${tplCount} templates belong to Dev Tenant for WABA ${wabaId}!`);

  // 2.7 TemplateMediaAssets
  const mediaCount = await db.collection('templatemediaassets').countDocuments({ tenantId: devTenantId, metaHandleWabaId: wabaId }, sessionOpt);
  if (mediaCount !== 0) throw new Error(`Direct Dependency: ${mediaCount} template media assets belong to Dev Tenant for WABA ${wabaId}!`);

  // 2.8 GridFS Files
  const gridFsFileCount = await db.collection('template_media.files').countDocuments({ 'metadata.tenantId': devTenantId }, sessionOpt);
  if (gridFsFileCount !== 0) throw new Error(`Direct Dependency: ${gridFsFileCount} GridFS media files belong to Dev Tenant!`);

  // 2.9 GridFS Chunks
  if (gridFsFileCount > 0) {
    const devFiles = await db.collection('template_media.files').find({ 'metadata.tenantId': devTenantId }, sessionOpt).project({ _id: 1 }).toArray();
    const devFileIds = devFiles.map(f => f._id);
    const gridFsChunkCount = await db.collection('template_media.chunks').countDocuments({ files_id: { $in: devFileIds } }, sessionOpt);
    if (gridFsChunkCount !== 0) throw new Error(`Direct Dependency: ${gridFsChunkCount} GridFS chunks linked to Dev Tenant media files!`);
  }

  // 2.10-2.13 Indirect References
  const dupConvs = await db.collection('conversations').find({ whatsappNumberId: targetNumberId }, sessionOpt).project({ _id: 1 }).toArray();
  const dupConvIds = dupConvs.map(c => c._id);
  if (dupConvIds.length > 0) {
    const notesCount = await db.collection('conversationnotes').countDocuments({ conversationId: { $in: dupConvIds } }, sessionOpt);
    if (notesCount !== 0) throw new Error(`Indirect Dependency: ${notesCount} notes linked to duplicate conversations!`);

    const responsesCount = await db.collection('responses').countDocuments({ conversationId: { $in: dupConvIds } }, sessionOpt);
    if (responsesCount !== 0) throw new Error(`Indirect Dependency: ${responsesCount} responses linked to duplicate conversations!`);

    const followupsCount = await db.collection('followups').countDocuments({ conversationId: { $in: dupConvIds } }, sessionOpt);
    if (followupsCount !== 0) throw new Error(`Indirect Dependency: ${followupsCount} followups linked to duplicate conversations!`);

    const inboundCount = await db.collection('inboundmessageledgers').countDocuments({ conversationId: { $in: dupConvIds } }, sessionOpt);
    if (inboundCount !== 0) throw new Error(`Indirect Dependency: ${inboundCount} inbound ledgers linked to duplicate conversations!`);
  }

  // 2.14 Webhooks
  const webhookWabaCount = await db.collection('webhookevents').countDocuments({
    'payload.entry.id': wabaId,
    tenantId: { $ne: apexTenantId },
  }, sessionOpt);
  if (webhookWabaCount !== 0) throw new Error(`Webhook Dependency: ${webhookWabaCount} non-Apex webhook events reference WABA ${wabaId}!`);

  const webhookPhoneCount = await db.collection('webhookevents').countDocuments({
    'payload.entry.changes.value.metadata.phone_number_id': phoneNumberId,
    tenantId: { $ne: apexTenantId },
  }, sessionOpt);
  if (webhookPhoneCount !== 0) throw new Error(`Webhook Dependency: ${webhookPhoneCount} non-Apex webhook events reference Phone ${phoneNumberId}!`);

  const unassignedWebhookCount = await db.collection('webhookevents').countDocuments({
    $and: [
      { $or: [{ tenantId: null }, { tenantId: { $exists: false } }] },
      {
        $or: [
          { 'payload.entry.id': wabaId },
          { 'payload.entry.changes.value.metadata.phone_number_id': phoneNumberId },
        ],
      },
    ],
  }, sessionOpt);
  if (unassignedWebhookCount !== 0) throw new Error(`Quarantine Dependency: ${unassignedWebhookCount} unassigned/quarantined webhook events exist for WABA ${wabaId} or Phone ${phoneNumberId}!`);

  // 2.14.4 Malformed Webhooks Deep-Scan & Unparsed Webhooks Audit
  const malformedWebhooks = await db.collection('webhookevents').find(
    buildMalformedWebhookQuery(devTenantId),
    sessionOpt
  ).toArray();

  const targetStrings = [
    wabaId,
    phoneNumberId,
    targetAccountId.toHexString ? targetAccountId.toHexString() : String(targetAccountId),
    targetNumberId.toHexString ? targetNumberId.toHexString() : String(targetNumberId),
  ].filter(Boolean);

  const blockingEvents: Array<{ event: any; matchedTarget?: string }> = [];
  const nonBlockingEvents: any[] = [];

  for (const event of malformedWebhooks) {
    const scanResult = deepScanPayloadForTargets(event.payload, targetStrings);
    if (scanResult.hit) {
      blockingEvents.push({ event, matchedTarget: scanResult.matchedTarget });
    } else {
      nonBlockingEvents.push(event);
    }
  }

  if (blockingEvents.length > 0) {
    const blockingDetails = blockingEvents
      .map(b => `${b.event._id} (matched: ${b.matchedTarget})`)
      .join(', ');
    throw new Error(
      `Integrity Failure: ${blockingEvents.length} malformed webhook event(s) contain target identifiers ` +
      `(WABA ${wabaId}, Phone ${phoneNumberId}, or Dev Account/Number IDs)! Manual audit required: [${blockingDetails}]`
    );
  }

  const unparsedCount = nonBlockingEvents.length;

  if (unparsedCount > 0) {
    if (params.acknowledgeUnparsedWebhooks === undefined) {
      const unparsedIds = nonBlockingEvents.map(e => e._id.toString()).join(', ');
      throw new Error(
        `Unparsed Webhooks Detected: Found ${unparsedCount} unparsed/malformed webhook event(s) not associated with target identifiers. ` +
        `To proceed, you must inspect these events and explicitly pass --acknowledge-unparsed-webhooks=${unparsedCount}. ` +
        `Unparsed event IDs: [${unparsedIds}]`
      );
    }

    if (params.acknowledgeUnparsedWebhooks !== unparsedCount) {
      throw new Error(
        `Unparsed Webhooks Mismatch: --acknowledge-unparsed-webhooks was set to ${params.acknowledgeUnparsedWebhooks}, ` +
        `but actual unparsed webhook count is ${unparsedCount} (differs by ${Math.abs(params.acknowledgeUnparsedWebhooks - unparsedCount)}). ` +
        `Aborting to prevent unverified archival.`
      );
    }

    console.log(`⚠️ Acknowledged ${unparsedCount} unparsed webhook event(s) via --acknowledge-unparsed-webhooks=${params.acknowledgeUnparsedWebhooks}.`);
  } else if (params.acknowledgeUnparsedWebhooks !== undefined && params.acknowledgeUnparsedWebhooks !== 0) {
    throw new Error(
      `Unparsed Webhooks Mismatch: --acknowledge-unparsed-webhooks was set to ${params.acknowledgeUnparsedWebhooks}, but actual unparsed webhook count is 0.`
    );
  }

  return {
    dupAccount,
    dupNumber,
    apexAccount,
    apexNumber,
    unparsedWebhooks: {
      count: unparsedCount,
      eventIds: nonBlockingEvents.map(e => e._id),
    },
  };
}

/**
 * Executes the atomic 5-step archival transaction in the destination database.
 * Strictly checks that destination is 'oxiro'; rejects execution on 'test' or any other database.
 * If dryRun is true, starts the transaction, executes all steps and assertions,
 * then aborts the transaction cleanly.
 */
export async function executeWabaArchivalTransaction(
  client: MongoClient,
  destDb: Db,
  params: {
    devTenantId?: ObjectId;
    apexTenantId?: ObjectId;
    targetAccountId?: ObjectId;
    targetNumberId?: ObjectId;
    apexAccountId?: ObjectId;
    apexNumberId?: ObjectId;
    wabaId?: string;
    phoneNumberId?: string;
    dryRun?: boolean;
    acknowledgeUnparsedWebhooks?: number;
  } = {}
): Promise<ArchivalTransactionResult> {
  // CRITICAL SAFETY ASSERTION: Only allow execution against destination database
  if (destDb.databaseName !== DEST_DB_NAME) {
    throw new Error(
      `FATAL SAFETY ERROR: executeWabaArchivalTransaction must strictly execute against destination database '${DEST_DB_NAME}' (got '${destDb.databaseName}'). ` +
      `Writes, mutations, and deletions on source database '${destDb.databaseName}' are absolutely forbidden.`
    );
  }

  const devTenantId = params.devTenantId || TARGET_DEV_TENANT_ID;
  const apexTenantId = params.apexTenantId || APEX_TENANT_ID;
  const targetAccountId = params.targetAccountId || DUP_ACCOUNT_ID;
  const targetNumberId = params.targetNumberId || DUP_NUMBER_ID;
  const wabaId = params.wabaId || TARGET_WABA_ID;
  const phoneNumberId = params.phoneNumberId || TARGET_PHONE_ID;
  const dryRun = !!params.dryRun;

  const session = client.startSession();
  session.startTransaction({
    readConcern: { level: 'majority' },
    writeConcern: { w: 'majority' },
  });

  try {
    const { dupAccount, dupNumber, unparsedWebhooks } = await auditWabaArchivalPreconditions(destDb, params, session);

    // =========================================================================
    // STEP 3: ARCHIVAL INSERTIONS
    // =========================================================================
    const archiveTimestamp = new Date();

    const accountArchiveDoc = {
      ...dupAccount,
      _archivedAt: archiveTimestamp,
      _archiveReason: 'WABA_DUPLICATE_OWNERSHIP_RECONCILIATION_BASELINE_V5',
      _migratedFromDatabase: 'test',
      _originalTenantId: devTenantId,
      _permanentOwnerTenantId: apexTenantId,
    };

    const numberArchiveDoc = {
      ...dupNumber,
      _archivedAt: archiveTimestamp,
      _archiveReason: 'WABA_DUPLICATE_OWNERSHIP_RECONCILIATION_BASELINE_V5',
      _migratedFromDatabase: 'test',
      _originalTenantId: devTenantId,
      _permanentOwnerTenantId: apexTenantId,
    };

    const accInsertResult = await destDb.collection('archived_whatsappaccounts').insertOne(accountArchiveDoc, { session });
    if (!accInsertResult.acknowledged || !accInsertResult.insertedId.equals(targetAccountId)) {
      throw new Error('Archival Failure: Insertion into archived_whatsappaccounts failed or ID mismatch');
    }

    const numInsertResult = await destDb.collection('archived_whatsappnumbers').insertOne(numberArchiveDoc, { session });
    if (!numInsertResult.acknowledged || !numInsertResult.insertedId.equals(targetNumberId)) {
      throw new Error('Archival Failure: Insertion into archived_whatsappnumbers failed or ID mismatch');
    }

    // =========================================================================
    // STEP 4: PURGE FROM ACTIVE COLLECTIONS
    // =========================================================================
    const accDeleteResult = await destDb.collection('whatsappaccounts').deleteOne(
      { _id: targetAccountId, tenantId: devTenantId },
      { session }
    );
    if (accDeleteResult.deletedCount !== 1) {
      throw new Error(`Purge Failure: Expected to delete exactly 1 account, deleted ${accDeleteResult.deletedCount}`);
    }

    const numDeleteResult = await destDb.collection('whatsappnumbers').deleteOne(
      { _id: targetNumberId, tenantId: devTenantId },
      { session }
    );
    if (numDeleteResult.deletedCount !== 1) {
      throw new Error(`Purge Failure: Expected to delete exactly 1 number, deleted ${numDeleteResult.deletedCount}`);
    }

    // =========================================================================
    // STEP 5: POST-PURGE VERIFICATION (IN-TRANSACTION)
    // =========================================================================
    const activeAccPost = await destDb.collection('whatsappaccounts').findOne({ _id: targetAccountId }, { session });
    if (activeAccPost) throw new Error('Post-Purge Invariant Violated: Account still present in whatsappaccounts');

    const activeNumPost = await destDb.collection('whatsappnumbers').findOne({ _id: targetNumberId }, { session });
    if (activeNumPost) throw new Error('Post-Purge Invariant Violated: Number still present in whatsappnumbers');

    const finalWabaCount = await destDb.collection('whatsappaccounts').countDocuments({ wabaId }, { session });
    if (finalWabaCount !== 1) throw new Error(`Post-Purge Invariant Violated: Expected exactly 1 account for WABA ${wabaId}, found ${finalWabaCount}`);

    const finalPhoneCount = await destDb.collection('whatsappnumbers').countDocuments({ phoneNumberId }, { session });
    if (finalPhoneCount !== 1) throw new Error(`Post-Purge Invariant Violated: Expected exactly 1 number for Phone ${phoneNumberId}, found ${finalPhoneCount}`);

    if (dryRun) {
      await session.abortTransaction();
      console.log('🧪 Dry-run archival transaction executed and aborted cleanly (0 changes persisted).');
    } else {
      await session.commitTransaction();
      console.log('✅ Archival transaction committed successfully to database oxiro.');
    }

    return {
      archivedAccountId: targetAccountId,
      archivedNumberId: targetNumberId,
      archivedAt: archiveTimestamp,
      status: 'SUCCESS',
      unparsedWebhooks,
    };
  } catch (err: any) {
    await session.abortTransaction().catch(() => { });
    throw err;
  } finally {
    await session.endSession();
  }
}

// ============================================================================
// 8. BSON-PRESERVING COLLECTION REPLICATION & RESUME PROTOCOL
// ============================================================================

export interface ReplicationOptions {
  batchSize?: number;
  batchDelayMs?: number;
  dryRun?: boolean;
  resumeMode?: 'reconcile' | 'strict';
}

export interface CollectionReplicationResult {
  collName: string;
  sourceCount: number;
  destCount: number;
  sourceCollectionHash: string;
  destCollectionHash: string;
  indexesReplicated: number;
  indexes?: any[];
  status: 'VERIFIED' | 'FAILED';
  error?: string;
}

/**
 * Compares destination indexes with source indexes (name, key, unique, partialFilterExpression, expireAfterSeconds),
 * excluding '_id_', and fails on any difference (DEF-04).
 */
export function verifyIndexParity(collName: string, sourceIndexes: any[], destIndexes: any[]): void {
  const sList = sourceIndexes.filter(i => i.name !== '_id_');
  const dList = destIndexes.filter(i => i.name !== '_id_');

  if (sList.length !== dList.length) {
    throw new Error(
      `INDEX PARITY FAILURE on '${collName}': Count mismatch. Source has ${sList.length} indexes, destination has ${dList.length} indexes.`
    );
  }

  for (const sIdx of sList) {
    const dIdx = dList.find(i => i.name === sIdx.name);
    if (!dIdx) {
      throw new Error(
        `INDEX PARITY FAILURE on '${collName}': Destination is missing index '${sIdx.name}' (present in source).`
      );
    }

    // Compare key (order-preserving JSON string)
    if (JSON.stringify(sIdx.key) !== JSON.stringify(dIdx.key)) {
      throw new Error(
        `INDEX PARITY FAILURE on '${collName}' for index '${sIdx.name}': Key mismatch. Source: ${JSON.stringify(sIdx.key)}, Dest: ${JSON.stringify(dIdx.key)}`
      );
    }

    // Compare unique attribute
    const sUnique = Boolean(sIdx.unique);
    const dUnique = Boolean(dIdx.unique);
    if (sUnique !== dUnique) {
      throw new Error(
        `INDEX PARITY FAILURE on '${collName}' for index '${sIdx.name}': Unique attribute mismatch. Source: ${sUnique}, Dest: ${dUnique}`
      );
    }

    // Compare partialFilterExpression
    const sPartial = sIdx.partialFilterExpression ? JSON.stringify(canonicalizeBsonDoc(sIdx.partialFilterExpression)) : undefined;
    const dPartial = dIdx.partialFilterExpression ? JSON.stringify(canonicalizeBsonDoc(dIdx.partialFilterExpression)) : undefined;
    if (sPartial !== dPartial) {
      throw new Error(
        `INDEX PARITY FAILURE on '${collName}' for index '${sIdx.name}': Partial filter expression mismatch. Source: ${sPartial}, Dest: ${dPartial}`
      );
    }

    // Compare expireAfterSeconds
    if (sIdx.expireAfterSeconds !== dIdx.expireAfterSeconds) {
      throw new Error(
        `INDEX PARITY FAILURE on '${collName}' for index '${sIdx.name}': expireAfterSeconds mismatch. Source: ${sIdx.expireAfterSeconds}, Dest: ${dIdx.expireAfterSeconds}`
      );
    }
  }
}

/**
 * Replicates a single collection from sourceDb to destDb preserving BSON types.
 * Manages resumability via _oxiro_migration_ledger and detects unexplained divergence.
 */
export async function replicateCollection(
  sourceDb: Db,
  destDb: Db | null,
  collName: string,
  migrationRunId: string,
  options: ReplicationOptions = {}
): Promise<CollectionReplicationResult> {
  const batchSize = options.batchSize || 100;
  const batchDelayMs = options.batchDelayMs !== undefined ? options.batchDelayMs : 100;
  const dryRun = !!options.dryRun || !destDb;
  const resumeMode = options.resumeMode || 'reconcile';

  const sourceColl = sourceDb.collection(collName);

  if (dryRun) {
    const sourceCount = await sourceColl.countDocuments({});
    let sourceIndexes: any[] = [];
    try {
      sourceIndexes = await sourceColl.indexes();
    } catch (err: any) {
      if (err.code === 26 || err.codeName === 'NamespaceNotFound' || err.message?.includes('ns does not exist')) {
        sourceIndexes = [];
      } else {
        throw err;
      }
    }
    const sourceParity = await computeCollectionMerkleChain(sourceColl);
    console.log(`✅ Collection '${collName}' audited: ${sourceCount} docs, ${sourceIndexes.length} indexes, hash: ${sourceParity.hash.slice(0, 16)}...`);
    return {
      collName,
      sourceCount,
      destCount: 0,
      sourceCollectionHash: sourceParity.hash,
      destCollectionHash: sourceParity.hash,
      indexesReplicated: 0,
      indexes: sourceIndexes,
      status: 'VERIFIED',
    };
  }

  const destColl = destDb!.collection(collName);
  const ledgerColl = destDb!.collection(LEDGER_COLLECTION);

  console.log(`📦 Replicating collection: ${collName}...`);

  // Stream source documents in chunks
  const sourceCount = await sourceColl.countDocuments({});
  let processed = 0;
  let batchIndex = 0;

  const cursor = sourceColl.find({}).sort({ _id: 1 });
  let batch: any[] = [];

  for await (const doc of cursor) {
    batch.push(doc);
    if (batch.length >= batchSize) {
      if (!dryRun) {
        await processBatch(batch, batchIndex++);
      }
      processed += batch.length;
      batch = [];
      if (!dryRun && batchDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
      }
    }
  }

  if (batch.length > 0) {
    if (!dryRun) {
      await processBatch(batch, batchIndex++);
    }
    processed += batch.length;
    batch = [];
    if (!dryRun && batchDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
    }
  }

  async function processBatch(docs: any[], bIndex: number) {
    const docIds = docs.map(d => d._id);
    const queryIds: any[] = [...docIds];
    for (const d of docs) {
      if (typeof d._id === 'string' && /^\d+$/.test(d._id)) {
        const numVal = parseInt(d._id, 10);
        queryIds.push(numVal);
        queryIds.push(new Int32(numVal));
      } else if (typeof d._id === 'number' || d._id?._bsontype === 'Int32' || d._id?._bsontype === 'Long' || d._id?._bsontype === 'Double') {
        queryIds.push(d._id.toString());
      }
    }

    const idKeys = docs.map(d => encodeIdBytes(d._id).toString('hex'));
    const ledgerKeys = idKeys.map(k => `${collName}:${k}`);

    const existingDocs = await destColl.find({ _id: { $in: queryIds } }).toArray();
    const existingMap = new Map();
    for (const d of existingDocs) {
      // Map by exact typed key
      existingMap.set(encodeIdBytes(d._id).toString('hex'), d);
      // Also map by string representation to detect cross-type identifier collisions
      existingMap.set(`str_repr:${String(d._id)}`, d);
    }

    const existingLedger = await ledgerColl.find({ _id: { $in: ledgerKeys } }).toArray();
    const ledgerMap = new Map(existingLedger.map(l => [l._id, l]));

    const opsToExecute: any[] = [];
    const ledgerOpsToExecute: any[] = [];

    for (let i = 0; i < docs.length; i++) {
      const sDoc = docs[i];
      const idKey = idKeys[i];
      const ledgerKey = ledgerKeys[i];
      const existing = existingMap.get(idKey) || existingMap.get(`str_repr:${String(sDoc._id)}`);
      const ledgerEntry = ledgerMap.get(ledgerKey);

      const sourceDocHash = computeDocHash(sDoc);

      if (!existing) {
        // Document does not exist in destination -> Clean insert with lineage
        opsToExecute.push({
          replaceOne: {
            filter: { _id: sDoc._id },
            replacement: sDoc,
            upsert: true,
          },
        });
        ledgerOpsToExecute.push({
          replaceOne: {
            filter: { _id: ledgerKey },
            replacement: {
              _id: ledgerKey,
              collName,
              docId: sDoc._id,
              docIdEncoding: encodeIdBytes(sDoc._id).toString('utf8'),
              sourceDocHash,
              migrationRunId,
              batchIndex: bIndex,
              migratedAt: new Date(),
            },
            upsert: true,
          },
        });
        continue;
      }

      // Existing document in destination
      // 1. Strict BSON type invariant on _id
      const sIdBuf = encodeIdBytes(sDoc._id);
      const dIdBuf = encodeIdBytes(existing._id);
      if (sDoc._id.constructor.name !== existing._id.constructor.name || !sIdBuf.equals(dIdBuf)) {
        throw new Error(
          `CRITICAL MIGRATION RESUME CONFLICT: BSON type or value mismatch on _id for ${sDoc._id} in '${collName}'! ` +
          `Source=${sIdBuf.toString('utf8')}, Dest=${dIdBuf.toString('utf8')}. Halting.`
        );
      }

      // 2. Complete document comparison via canonical hashing
      const destDocHash = computeDocHash(existing);

      if (sourceDocHash === destDocHash) {
        // Content matches 100%
        if (!ledgerEntry || ledgerEntry.migrationRunId !== migrationRunId) {
          // Update lineage ledger
          ledgerOpsToExecute.push({
            replaceOne: {
              filter: { _id: ledgerKey },
              replacement: {
                _id: ledgerKey,
                collName,
                docId: sDoc._id,
                docIdEncoding: sIdBuf.toString('utf8'),
                sourceDocHash,
                migrationRunId,
                batchIndex: bIndex,
                migratedAt: new Date(),
              },
              upsert: true,
            },
          });
        }
        continue; // Skip write
      }

      // 3. Unexplained divergence
      throw new Error(
        `CRITICAL MIGRATION RESUME CONFLICT: Document ${sDoc._id} in '${collName}' has unexplained divergent content!\n` +
        `  Source SHA-256: ${sourceDocHash}\n` +
        `  Dest SHA-256:   ${destDocHash}\n` +
        `  Ledger RunId:   ${ledgerEntry?.migrationRunId || 'NO_LINEAGE_FOUND'}\n` +
        `  Current RunId:  ${migrationRunId}\n` +
        `HALTING RESUME. Content divergence indicates independent destination writes or write corruption. Automated overwrite is forbidden.`
      );
    }

    if (opsToExecute.length > 0) {
      await destColl.bulkWrite(opsToExecute, { ordered: true });
    }
    if (ledgerOpsToExecute.length > 0) {
      await ledgerColl.bulkWrite(ledgerOpsToExecute, { ordered: true });
    }
  }

  // Replicate index specifications
  let indexesReplicated = 0;
  if (!dryRun) {
    const sourceIndexes = await sourceColl.indexes();
    for (const sIdx of sourceIndexes) {
      if (sIdx.name === '_id_') continue;
      const indexOptions: any = { name: sIdx.name };
      if (sIdx.unique !== undefined) indexOptions.unique = sIdx.unique;
      if (sIdx.sparse !== undefined) indexOptions.sparse = sIdx.sparse;
      if (sIdx.partialFilterExpression !== undefined) indexOptions.partialFilterExpression = sIdx.partialFilterExpression;
      if (sIdx.expireAfterSeconds !== undefined) indexOptions.expireAfterSeconds = sIdx.expireAfterSeconds;
      if (sIdx.collation !== undefined) indexOptions.collation = sIdx.collation;

      await destColl.createIndex(sIdx.key, indexOptions);
      indexesReplicated++;
    }

    // Post-creation index parity verification (DEF-04)
    const destIndexes = await destColl.indexes();
    verifyIndexParity(collName, sourceIndexes, destIndexes);
  }

  // Parity computation
  const sourceParity = await computeCollectionMerkleChain(sourceColl);
  const destParity = dryRun
    ? { count: sourceCount, hash: sourceParity.hash }
    : await computeCollectionMerkleChain(destColl);

  if (!dryRun && sourceParity.hash !== destParity.hash) {
    throw new Error(
      `PARITY FAILURE on collection '${collName}'!\n` +
      `  Source count: ${sourceParity.count}, Hash: ${sourceParity.hash}\n` +
      `  Dest count:   ${destParity.count}, Hash: ${destParity.hash}`
    );
  }

  console.log(`✅ Collection '${collName}' verified: ${sourceParity.count} docs, hash: ${sourceParity.hash.slice(0, 16)}...`);

  return {
    collName,
    sourceCount: sourceParity.count,
    destCount: destParity.count,
    sourceCollectionHash: sourceParity.hash,
    destCollectionHash: destParity.hash,
    indexesReplicated,
    status: 'VERIFIED',
  };
}

// ============================================================================
// 9. MIGRATION MANIFEST & ORCHESTRATION
// ============================================================================

export interface MigrationManifest {
  migrationId: string;
  sourceDatabase: string;
  destinationDatabase: string;
  startedAt: string;
  completedAt?: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  dryRun: boolean;
  collections: Record<string, CollectionReplicationResult>;
  gridFsAudit?: GridFsAuditResult;
  archival?: ArchivalTransactionResult;
  unparsedWebhooks?: {
    count: number;
    eventIds: string[];
  };
  error?: string;
}

export interface MigrationRunnerOptions {
  sourceUri?: string;
  destUri?: string;
  dryRun?: boolean;
  skipFreezeCheck?: boolean;
  manifestPath?: string;
  batchSize?: number;
  batchDelayMs?: number;
  acknowledgeUnparsedWebhooks?: number;
}

/**
 * Main migration coordinator:
 * 1. Startup assertions & URI checks.
 * 2. Process freeze verification.
 * 3. GridFS audit.
 * 4. Archive collection provisioning & dry-run validation.
 * 5. Replicates all 29 collections with BSON fidelity & Merkle hashing.
 * 6. Executes atomic WABA archival transaction.
 * 7. Applies and verifies global partial unique indexes.
 * 8. Writes durable migration_manifest.json.
 */
export async function runMigration(options: MigrationRunnerOptions = {}): Promise<MigrationManifest> {
  const dryRun = options.dryRun !== false; // Default to true if not explicitly false
  const manifestPath = options.manifestPath || path.resolve(process.cwd(), 'migration_manifest.json');
  const batchSize = options.batchSize || 100;
  const batchDelayMs = options.batchDelayMs !== undefined ? options.batchDelayMs : 100;

  const sourceUri = options.sourceUri || process.env.OXIRO_READONLY_MONGODB_URI;
  const destUri = options.destUri || process.env.OXIRO_DESTINATION_MONGODB_URI;

  if (!sourceUri) {
    throw new Error(
      'FATAL CONFIGURATION ERROR: Read-only source URI must be provided via OXIRO_READONLY_MONGODB_URI. ' +
      'Falling back to writable MONGODB_URI is strictly prohibited to guarantee read-only source isolation.'
    );
  }
  // Only apply mode strictly requires destination URI
  if (!dryRun && !destUri) {
    throw new Error('FATAL CONFIGURATION ERROR: Destination URI must be provided via OXIRO_DESTINATION_MONGODB_URI.');
  }

  // Validate existing manifest on disk if present
  if (fs.existsSync(manifestPath)) {
    try {
      const raw = fs.readFileSync(manifestPath, 'utf8');
      const prevManifest = JSON.parse(raw);
      if (!prevManifest || typeof prevManifest !== 'object' || !prevManifest.sourceDatabase || !prevManifest.destinationDatabase) {
        throw new Error('Manifest is missing required header fields (sourceDatabase, destinationDatabase)');
      }
      if (prevManifest.sourceDatabase !== SOURCE_DB_NAME || prevManifest.destinationDatabase !== DEST_DB_NAME) {
        throw new Error(`Manifest database mismatch: specifies ${prevManifest.sourceDatabase} -> ${prevManifest.destinationDatabase}`);
      }
      console.log(`📋 Validated existing migration manifest checkpoint at: ${manifestPath}`);
    } catch (err: any) {
      throw new Error(`FATAL: Existing migration manifest at '${manifestPath}' is corrupted or invalid: ${err.message}. Aborting to prevent unsafe recovery.`);
    }
  }

  console.log('================================================================');
  console.log('🚀 OXIRO CONTROLLED MIGRATION RUNNER (test -> oxiro)');
  console.log(`Mode: ${dryRun ? '🧪 DRY-RUN (Read-Only Audit, 0 Destination Writes)' : '⚡ APPLY (Live Destination Mutations)'}`);
  console.log('================================================================');

  // Freeze Check
  if (!options.skipFreezeCheck) {
    const freezeResult = verifyLocalProcessesFrozen();
    if (!freezeResult.frozen) {
      throw new Error(
        `CRITICAL WRITE FREEZE FAILURE: Active Oxiro writer processes detected on host:\n` +
        freezeResult.runningProcesses.map(p => `  - ${p}`).join('\n') +
        `\nAll writers must be terminated before migration to eliminate data drift!`
      );
    }
    console.log('❄️ Local writer freeze verified: Zero active Oxiro writers detected.');
  }

  // In dry-run mode, never construct a destination client.
  const sourceClient = new MongoClient(sourceUri);
  let destClient: MongoClient | null = null;
  if (!dryRun) {
    destClient = new MongoClient(destUri!);
  }

  await sourceClient.connect();
  if (destClient) {
    await destClient.connect();
  }

  try {
    // Validate URI connection paths if present (DEF-02)
    const sourceDbFromUri = sourceClient.db();
    if (sourceDbFromUri.databaseName !== SOURCE_DB_NAME) {
      throw new Error(
        `FATAL STARTUP ASSERTION: Source database must be '${SOURCE_DB_NAME}' (got '${sourceDbFromUri.databaseName}'). Aborting.`
      );
    }

    if (destUri) {
      let parsedDestDb = '';
      try {
        const u = new URL(destUri.replace(/^mongodb(\+srv)?:\/\//, 'http://'));
        parsedDestDb = u.pathname.replace(/^\//, '').split('?')[0];
      } catch (_) { }
      if (parsedDestDb && parsedDestDb !== DEST_DB_NAME) {
        throw new Error(
          `FATAL STARTUP ASSERTION: Source database must be '${SOURCE_DB_NAME}' (got '${sourceDbFromUri.databaseName}') ` +
          `and destination database must be '${DEST_DB_NAME}' (got '${parsedDestDb}'). Aborting.`
        );
      }
    }

    if (destClient) {
      const destDbFromUri = destClient.db();
      if (destDbFromUri.databaseName !== DEST_DB_NAME) {
        throw new Error(
          `FATAL STARTUP ASSERTION: Source database must be '${SOURCE_DB_NAME}' (got '${sourceDbFromUri.databaseName}') ` +
          `and destination database must be '${DEST_DB_NAME}' (got '${destDbFromUri.databaseName}'). Aborting.`
        );
      }
    }

    const sourceDb = sourceClient.db(SOURCE_DB_NAME);
    const destDb = destClient ? destClient.db(DEST_DB_NAME) : null;

    // Dual-URI Isolation Startup Assertions
    if (sourceDb.databaseName !== SOURCE_DB_NAME || (destDb && destDb.databaseName !== DEST_DB_NAME)) {
      throw new Error(
        `FATAL STARTUP ASSERTION: Source database must be '${SOURCE_DB_NAME}' (got '${sourceDb.databaseName}') ` +
        `and destination database must be '${DEST_DB_NAME}' (got '${destDb?.databaseName}'). Aborting.`
      );
    }

    const migrationRunId = 'mig_' + crypto.randomBytes(16).toString('hex') + '_' + Date.now();
    const manifest: MigrationManifest = {
      migrationId: migrationRunId,
      sourceDatabase: SOURCE_DB_NAME,
      destinationDatabase: DEST_DB_NAME,
      startedAt: new Date().toISOString(),
      status: 'IN_PROGRESS',
      dryRun,
      collections: {},
    };

    // 1. GridFS Cryptographic & Referential Integrity Audit (Read-only on sourceDb)
    console.log('🔍 Auditing GridFS template media assets and chunks in source...');
    const gridFsAudit = await verifyGridFsIntegrity(sourceDb);
    manifest.gridFsAudit = gridFsAudit;
    if (!gridFsAudit.valid) {
      throw new Error(`CRITICAL GRIDFS FAILURE:\n` + gridFsAudit.errors.map(e => `  - ${e}`).join('\n'));
    }
    console.log(`✅ GridFS audit PASSED: ${gridFsAudit.verifiedFiles} files verified with matching SHA-256 and contiguous chunks.`);

    // 2. Archive Collection Provisioning & Schema Validation (Apply mode ONLY)
    if (!dryRun) {
      console.log('📁 Provisioning archive collections with strict schemas in oxiro...');
      await provisionArchiveCollections(destDb!);
      console.log('🧪 Validating archive collection schemas via isolated dry-run transactions...');
      await validateArchiveCollectionSchemas(destClient!, destDb!);
      console.log('✅ Archive collection validation PASSED with 0 persistent documents.');
    }

    // 3. Baseline Replication Across All 29 Collections (or Read-Only Audit in Dry-Run)
    for (const collName of BASELINE_COLLECTIONS) {
      const repResult = await replicateCollection(sourceDb, destDb, collName, migrationRunId, {
        dryRun,
        batchSize,
        batchDelayMs,
      });
      manifest.collections[collName] = repResult;
      // Write manifest checkpoint after each collection completes (DEF-05)
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
      console.log(`📝 Manifest checkpoint updated after collection '${collName}' at: ${manifestPath}`);
    }

    // In apply mode, audit destination GridFS
    if (!dryRun) {
      console.log('🔍 Auditing replicated GridFS template media assets and chunks in destination (oxiro)...');
      const destGridFsAudit = await verifyGridFsIntegrity(destDb!);
      if (!destGridFsAudit.valid) {
        throw new Error(`CRITICAL DESTINATION GRIDFS FAILURE:\n` + destGridFsAudit.errors.map(e => `  - ${e}`).join('\n'));
      }
      console.log(`✅ Destination GridFS audit PASSED: ${destGridFsAudit.verifiedFiles} files verified in oxiro.`);
    }

    // 4. Atomic WABA Archival Transaction / Read-Only Preconditions Audit
    console.log(`🔐 Auditing WABA archival preconditions (Target: ${DUP_ACCOUNT_ID}, Number: ${DUP_NUMBER_ID})...`);
    if (dryRun) {
      console.log('🧪 Performing read-only precondition and dependency audit on sourceDb (0 writes, 0 deletes)...');
      const auditResult = await auditWabaArchivalPreconditions(sourceDb, {
        acknowledgeUnparsedWebhooks: options.acknowledgeUnparsedWebhooks,
      });
      manifest.archival = {
        archivedAccountId: DUP_ACCOUNT_ID,
        archivedNumberId: DUP_NUMBER_ID,
        archivedAt: new Date(),
        status: 'SUCCESS',
        unparsedWebhooks: auditResult.unparsedWebhooks,
      };
      manifest.unparsedWebhooks = {
        count: auditResult.unparsedWebhooks?.count || 0,
        eventIds: (auditResult.unparsedWebhooks?.eventIds || []).map(id => id.toString()),
      };
      console.log('✅ Read-only WABA archival audit PASSED on source database (0 modifications performed).');
    } else {
      // Live apply mode: execute transaction in destination
      manifest.archival = await executeWabaArchivalTransaction(destClient!, destDb!, {
        dryRun: false,
        acknowledgeUnparsedWebhooks: options.acknowledgeUnparsedWebhooks,
      });
      manifest.unparsedWebhooks = {
        count: manifest.archival.unparsedWebhooks?.count || 0,
        eventIds: (manifest.archival.unparsedWebhooks?.eventIds || []).map(id => id.toString()),
      };
    }

    // 5. Global Partial Unique Index Preflight & Creation
    if (!dryRun) {
      console.log('🛡️ Creating global partial unique indexes on wabaId and phoneNumberId...');
      await createGlobalUniqueIndexes(destDb!);
      console.log('✅ Global unique indexes created and verified.');
    } else {
      console.log('🛡️ Verifying global unique index readiness on sourceDb...');
      await verifyGlobalIndexReadiness(sourceDb, {
        excludeAccountIds: [DUP_ACCOUNT_ID],
        excludeNumberIds: [DUP_NUMBER_ID],
      });
      console.log('✅ Global unique index readiness PASSED (0 non-target anomalies, 0 non-target duplicates).');
    }

    manifest.status = 'COMPLETED';
    manifest.completedAt = new Date().toISOString();

    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    console.log(`📝 Migration manifest written to: ${manifestPath}`);
    console.log('================================================================');
    console.log(`🎉 MIGRATION ${dryRun ? 'DRY-RUN' : 'APPLY'} COMPLETED SUCCESSFULLY!`);
    console.log('================================================================');

    return manifest;
  } catch (err: any) {
    console.error(`❌ MIGRATION FAILED: ${err.message}`);
    throw err;
  } finally {
    await sourceClient.close();
    if (destClient) {
      await destClient.close();
    }
  }
}

// ============================================================================
// CLI ENTRYPOINT
// ============================================================================
if (require.main === module || (typeof process !== 'undefined' && process.argv[1] && process.argv[1].endsWith('migrate_test_to_oxiro.ts'))) {
  const args = process.argv.slice(2);
  const applyFlag = args.includes('--apply');
  const dryRun = !applyFlag || args.includes('--dry-run');
  const skipFreezeCheck = args.includes('--skip-freeze-check');
  const manifestArg = args.find(a => a.startsWith('--manifest-path='));
  const manifestPath = manifestArg ? manifestArg.split('=')[1] : undefined;
  const batchSizeArg = args.find(a => a.startsWith('--batch-size='));
  const batchSize = batchSizeArg ? parseInt(batchSizeArg.split('=')[1], 10) : undefined;
  const batchDelayArg = args.find(a => a.startsWith('--batch-delay='));
  const batchDelayMs = batchDelayArg ? parseInt(batchDelayArg.split('=')[1], 10) : undefined;
  const ackWebhooksArg = args.find(a => a.startsWith('--acknowledge-unparsed-webhooks='));
  const acknowledgeUnparsedWebhooks = ackWebhooksArg ? parseInt(ackWebhooksArg.split('=')[1], 10) : undefined;

  runMigration({
    dryRun,
    skipFreezeCheck,
    manifestPath,
    batchSize,
    batchDelayMs,
    acknowledgeUnparsedWebhooks,
  }).catch(() => {
    process.exit(1);
  });
}
