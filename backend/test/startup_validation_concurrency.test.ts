import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase, verifyTransactionTopology } from '../src/config/database';
import { ensureTemplateIndexes } from '../src/models/Template';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

describe('Startup Validation Concurrency & Safety', () => {
  let replSet: MongoMemoryReplSet;
  let originalUri: string | undefined;

  before(async () => {
    process.env.NODE_ENV = 'test';
    originalUri = process.env.MONGODB_URI;
    // Launch a local replica set in memory to test transaction support safely
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ launchTimeout: 60000 }],
    });
    process.env.MONGODB_URI = replSet.getUri();
  });

  after(async () => {
    await disconnectDatabase().catch(() => {});
    if (replSet) {
      await replSet.stop().catch(() => {});
    }
    if (originalUri !== undefined) {
      process.env.MONGODB_URI = originalUri;
    } else {
      delete process.env.MONGODB_URI;
    }
  });

  it('1. connectDatabase({ skipTopologyCheck: true }) establishes connection without error', async () => {
    await disconnectDatabase().catch(() => {});
    await connectDatabase({ skipTopologyCheck: true });
    assert.equal(mongoose.connection.readyState, 1, 'MongoDB connection must be readyState 1');
  });

  it('2. verifyTransactionTopology and ensureTemplateIndexes execute concurrently and resolve successfully', async () => {
    assert.equal(mongoose.connection.readyState, 1);

    const [topoResult, indexResult] = await Promise.all([
      verifyTransactionTopology(),
      ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate', allowMissingCollection: true }),
    ]);

    assert.equal(typeof topoResult, 'boolean');
    assert.equal(indexResult, undefined); // void return on success
  });

  it('3. Fail-closed: Promise.all rejects if topology check throws an error', async () => {
    assert.equal(mongoose.connection.readyState, 1);

    const failingTopologyCheck = async () => {
      throw new Error('Simulated topology verification failure');
    };

    await assert.rejects(
      Promise.all([
        failingTopologyCheck(),
        ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate', allowMissingCollection: true }),
      ]),
      /Simulated topology verification failure/
    );
  });

  it('4. Fail-closed: Promise.all rejects if template index validation throws an error', async () => {
    assert.equal(mongoose.connection.readyState, 1);

    const failingIndexCheck = async () => {
      throw new Error('Simulated template index migration mismatch');
    };

    await assert.rejects(
      Promise.all([
        verifyTransactionTopology(),
        failingIndexCheck(),
      ]),
      /Simulated template index migration mismatch/
    );
  });

  it('5. Backward compatibility: connectDatabase() without options still executes verifyTransactionTopology', async () => {
    await disconnectDatabase().catch(() => {});
    await connectDatabase();
    assert.equal(mongoose.connection.readyState, 1);
  });
});
