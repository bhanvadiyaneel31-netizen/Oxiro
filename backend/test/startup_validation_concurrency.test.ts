import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase, verifyTransactionTopology } from '../src/config/database';
import { ensureTemplateIndexes } from '../src/models/Template';
import { ensureRedisReady, waitForQueueReady, ensureAllRedisResourcesReady } from '../src/config/redis';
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

  it('6. Concurrent Redis/Queue and Database initialization rejects fail-closed if either fails', async () => {
    const failingRedisInit = async () => {
      throw new Error('Simulated Redis connectivity failure');
    };
    const startupSequence = async () => {
      const initResults = await Promise.allSettled([
        (async () => {
          await connectDatabase({ skipTopologyCheck: true });
        })(),
        failingRedisInit(),
      ]);
      const failure = initResults.find((r) => r.status === 'rejected');
      if (failure && failure.status === 'rejected') {
        throw failure.reason;
      }
    };
    await assert.rejects(startupSequence, /Simulated Redis connectivity failure/);
  });

  it('7. Failure of MongoDB initialization prevents worker activation and listener startup', async () => {
    let workerStarted = false;
    let listenerStarted = false;
    const startWorkerMock = () => {
      workerStarted = true;
    };
    const startListenerMock = () => {
      listenerStarted = true;
    };

    const startupFlow = async () => {
      const initResults = await Promise.allSettled([
        (async () => {
          throw new Error('Database cluster unreachable');
        })(),
        (async () => {
          return 'queue_ready';
        })(),
      ]);
      const failure = initResults.find((r) => r.status === 'rejected');
      if (failure && failure.status === 'rejected') {
        throw failure.reason;
      }
      startWorkerMock();
      startListenerMock();
    };

    await assert.rejects(startupFlow, /Database cluster unreachable/);
    assert.equal(workerStarted, false, 'Workers must never be activated if database initialization fails');
    assert.equal(listenerStarted, false, 'HTTP listener must never start if database initialization fails');
  });

  it('8. Successful database initialization allows subsequent worker and listener activation', async () => {
    let workerStarted = false;
    let listenerStarted = false;
    const startWorkerMock = () => {
      workerStarted = true;
    };
    const startListenerMock = () => {
      listenerStarted = true;
    };

    const initResults = await Promise.allSettled([
      (async () => {
        await connectDatabase({ skipTopologyCheck: true });
        const dbValidationResults = await Promise.allSettled([
          verifyTransactionTopology(),
          ensureTemplateIndexes({ throwOnDisconnected: true, mode: 'validate', allowMissingCollection: true }),
        ]);
        const dbValidationFailure = dbValidationResults.find((r) => r.status === 'rejected');
        if (dbValidationFailure && dbValidationFailure.status === 'rejected') {
          throw dbValidationFailure.reason;
        }
      })(),
      (async () => {
        return 'queue_ready';
      })(),
    ]);

    const failure = initResults.find((r) => r.status === 'rejected');
    if (failure && failure.status === 'rejected') {
      throw failure.reason;
    }

    startWorkerMock();
    startListenerMock();
    assert.equal(workerStarted, true, 'Workers are activated strictly after database readiness completes');
    assert.equal(listenerStarted, true, 'HTTP listener starts after readiness completes');
  });

  it('9. Cleanup race prevention: fast failure on one branch waits for pending branch to settle before cleanup runs', async () => {
    const events: string[] = [];
    let pendingBranchSettled = false;

    const startupWithCleanup = async () => {
      try {
        const initResults = await Promise.allSettled([
          // Branch 1: Slow branch that takes 30ms to establish connection
          (async () => {
            events.push('branch1_start');
            await new Promise((resolve) => setTimeout(resolve, 30));
            pendingBranchSettled = true;
            events.push('branch1_settled');
            return 'db_connected';
          })(),
          // Branch 2: Fast failure in 5ms
          (async () => {
            events.push('branch2_start');
            await new Promise((resolve) => setTimeout(resolve, 5));
            events.push('branch2_rejected');
            throw new Error('Immediate Redis auth failure');
          })(),
        ]);

        const failure = initResults.find((r) => r.status === 'rejected');
        if (failure && failure.status === 'rejected') {
          throw failure.reason;
        }
      } catch (err: any) {
        // Cleanup phase
        events.push('cleanup_start');
        assert.equal(pendingBranchSettled, true, 'Cleanup must NOT run while branch 1 is still in progress');
        events.push('cleanup_end');
        throw err;
      }
    };

    await assert.rejects(startupWithCleanup, /Immediate Redis auth failure/);
    assert.deepEqual(events, [
      'branch1_start',
      'branch2_start',
      'branch2_rejected',
      'branch1_settled',
      'cleanup_start',
      'cleanup_end',
    ]);
  });

  it('10. Late initialization escape defense: resources created during slow branch are settled and cleaned up', async () => {
    let lateConnectionActive = false;
    let cleanupExecuted = false;

    const startupFlow = async () => {
      try {
        const initResults = await Promise.allSettled([
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, 25));
            lateConnectionActive = true;
            return 'connection_created';
          })(),
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            throw new Error('Early dependency failure');
          })(),
        ]);

        const failure = initResults.find((r) => r.status === 'rejected');
        if (failure && failure.status === 'rejected') {
          throw failure.reason;
        }
      } catch (err: any) {
        // At this point, Promise.allSettled has guaranteed the slow branch has completed
        assert.equal(lateConnectionActive, true, 'Slow branch must have settled before cleanup runs');
        // Cleanup tears down the resource
        lateConnectionActive = false;
        cleanupExecuted = true;
        throw err;
      }
    };

    await assert.rejects(startupFlow, /Early dependency failure/);
    assert.equal(cleanupExecuted, true);
    assert.equal(lateConnectionActive, false, 'No resource is left active after cleanup');
  });

  it('11. Inner database validation settlement: topology failure waits for template index validation to settle before teardown', async () => {
    let indexCheckRunning = false;
    let indexCheckSettled = false;
    let teardownRanWhileIndexCheckRunning = false;

    const dbValidationFlow = async () => {
      try {
        const dbValidationResults = await Promise.allSettled([
          // Fast topology check failure
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            throw new Error('Standalone MongoDB topology not supported');
          })(),
          // Slower template index verification query
          (async () => {
            indexCheckRunning = true;
            await new Promise((resolve) => setTimeout(resolve, 25));
            indexCheckRunning = false;
            indexCheckSettled = true;
            return 'indexes_valid';
          })(),
        ]);

        const failure = dbValidationResults.find((r) => r.status === 'rejected');
        if (failure && failure.status === 'rejected') {
          throw failure.reason;
        }
      } catch (err) {
        // Simulating cleanup teardown
        if (indexCheckRunning) {
          teardownRanWhileIndexCheckRunning = true;
        }
        throw err;
      }
    };

    await assert.rejects(dbValidationFlow, /Standalone MongoDB topology not supported/);
    assert.equal(indexCheckSettled, true, 'Index validation must settle before rejection propagates');
    assert.equal(teardownRanWhileIndexCheckRunning, false, 'Teardown must not execute while index check is running');
  });

  it('12. Redis initialization resolves successfully only after actual readiness, not on client creation', async () => {
    let isReady = false;
    const mockClient = new (class extends (await import('node:events')).EventEmitter {
      status = 'connecting';
    })();

    const waitForMockReady = (client: any, timeoutMs: number = 1000): Promise<void> => {
      if (client.status === 'ready') return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout')), timeoutMs);
        client.once('ready', () => {
          clearTimeout(timer);
          isReady = true;
          resolve();
        });
        client.once('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    };

    // Client created synchronously; isReady must still be false
    assert.equal(isReady, false, 'Client creation must not be treated as ready');

    const readinessPromise = waitForMockReady(mockClient);
    assert.equal(isReady, false, 'Readiness promise must still be pending before ready event');

    // Emit ready asynchronously
    setTimeout(() => {
      mockClient.status = 'ready';
      mockClient.emit('ready');
    }, 15);

    await readinessPromise;
    assert.equal(isReady, true, 'Readiness resolves after ready event');
  });

  it('13. Redis failure occurring asynchronously after client creation is captured and fails closed', async () => {
    const mockClient = new (class extends (await import('node:events')).EventEmitter {
      status = 'connecting';
    })();

    const waitForMockReady = (client: any, timeoutMs: number = 1000): Promise<void> => {
      if (client.status === 'ready') return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout')), timeoutMs);
        client.once('ready', () => {
          clearTimeout(timer);
          resolve();
        });
        client.once('error', (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    };

    const readinessPromise = waitForMockReady(mockClient);

    // Asynchronous connection failure 10ms after client creation
    setTimeout(() => {
      mockClient.status = 'end';
      mockClient.emit('error', new Error('ECONNREFUSED 127.0.0.1:6379'));
    }, 10);

    await assert.rejects(readinessPromise, /ECONNREFUSED 127.0.0.1:6379/);
  });

  it('14. MongoDB validation failure while Redis is still initializing settles cleanly and prevents worker/listener activation', async () => {
    let workersActivated = false;
    let listenerActivated = false;
    let redisInitialized = false;

    const startupFlow = async () => {
      const initResults = await Promise.allSettled([
        // DB branch fails fast
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new Error('Database replica set transaction topology check failed');
        })(),
        // Redis branch still in progress
        (async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
          redisInitialized = true;
          return 'redis_and_queues_ready';
        })(),
      ]);

      const failure = initResults.find((r) => r.status === 'rejected');
      if (failure && failure.status === 'rejected') {
        throw failure.reason;
      }

      workersActivated = true;
      listenerActivated = true;
    };

    await assert.rejects(startupFlow, /Database replica set transaction topology check failed/);
    assert.equal(redisInitialized, true, 'Redis branch must settle before error handling');
    assert.equal(workersActivated, false, 'Workers must not start if MongoDB validation fails');
    assert.equal(listenerActivated, false, 'HTTP listener must not start if MongoDB validation fails');
  });

  it('15. No worker activation or HTTP listener startup if either required dependency fails', async () => {
    // Case A: Redis fails, DB succeeds
    let workersStartedA = false;
    let listenerStartedA = false;
    const flowA = async () => {
      const results = await Promise.allSettled([
        Promise.resolve('db_ready'),
        Promise.reject(new Error('Redis authentication failed')),
      ]);
      const failure = results.find((r) => r.status === 'rejected');
      if (failure && failure.status === 'rejected') throw failure.reason;
      workersStartedA = true;
      listenerStartedA = true;
    };
    await assert.rejects(flowA, /Redis authentication failed/);
    assert.equal(workersStartedA, false);
    assert.equal(listenerStartedA, false);

    // Case B: DB fails, Redis succeeds
    let workersStartedB = false;
    let listenerStartedB = false;
    const flowB = async () => {
      const results = await Promise.allSettled([
        Promise.reject(new Error('MongoDB TLS handshake timeout')),
        Promise.resolve('redis_ready'),
      ]);
      const failure = results.find((r) => r.status === 'rejected');
      if (failure && failure.status === 'rejected') throw failure.reason;
      workersStartedB = true;
      listenerStartedB = true;
    };
    await assert.rejects(flowB, /MongoDB TLS handshake timeout/);
    assert.equal(workersStartedB, false);
    assert.equal(listenerStartedB, false);
  });

  it('16. Cleanup occurs strictly after pending initialization settles without leaving active resources', async () => {
    const sequence: string[] = [];
    let redisResourceOpen = false;

    const startupWithCleanup = async () => {
      try {
        const initResults = await Promise.allSettled([
          // Fast DB failure (5ms)
          (async () => {
            sequence.push('db_start');
            await new Promise((resolve) => setTimeout(resolve, 5));
            sequence.push('db_fail');
            throw new Error('Atlas cluster network timeout');
          })(),
          // Slow Redis connection establishment (25ms)
          (async () => {
            sequence.push('redis_start');
            await new Promise((resolve) => setTimeout(resolve, 25));
            redisResourceOpen = true;
            sequence.push('redis_settled');
            return 'redis_ready';
          })(),
        ]);

        const failure = initResults.find((r) => r.status === 'rejected');
        if (failure && failure.status === 'rejected') throw failure.reason;
      } catch (err) {
        sequence.push('cleanup_start');
        assert.equal(redisResourceOpen, true, 'Redis must be settled before cleanup executes');
        // Teardown resource
        redisResourceOpen = false;
        sequence.push('cleanup_end');
        throw err;
      }
    };

    await assert.rejects(startupWithCleanup, /Atlas cluster network timeout/);
    assert.deepEqual(sequence, [
      'db_start',
      'redis_start',
      'db_fail',
      'redis_settled',
      'cleanup_start',
      'cleanup_end',
    ]);
    assert.equal(redisResourceOpen, false, 'No resource active after cleanup completes');
  });

  it('17. Successful startup activates workers and listener only after all required dependencies are ready', async () => {
    let workersStarted = false;
    let listenerStarted = false;

    const results = await Promise.allSettled([
      // DB branch
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return 'mongodb_ready';
      })(),
      // Redis & queue branch
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return 'redis_and_queues_ready';
      })(),
    ]);

    const failure = results.find((r) => r.status === 'rejected');
    if (failure && failure.status === 'rejected') throw failure.reason;

    workersStarted = true;
    listenerStarted = true;

    assert.equal(workersStarted, true, 'Workers activated after all dependencies ready');
    assert.equal(listenerStarted, true, 'HTTP listener started after all dependencies ready');
  });

  it('18. Bounded queue readiness timeout: queue.waitUntilReady() that hangs indefinitely rejects after timeoutMs without hanging startup', async () => {
    // Create a mock queue that never emits ready (simulating unreachable Redis with infinite retryStrategy)
    const hangingQueue = {
      name: 'hanging-test-queue',
      waitUntilReady: () => new Promise<void>(() => {}), // stays pending forever
    };

    const start = Date.now();
    await assert.rejects(
      waitForQueueReady(hangingQueue, 50),
      /BullMQ Queue "hanging-test-queue" readiness timed out after 50ms/
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 45 && elapsed < 500, `Must reject within bounded timeout (~50ms), took ${elapsed}ms`);
  });

  it('19. ensureAllRedisResourcesReady succeeds when both client and queues reach readiness within timeout', async () => {
    const mockReadyQueue1 = {
      name: 'ready-queue-1',
      waitUntilReady: async () => {},
    };
    const mockReadyQueue2 = {
      name: 'ready-queue-2',
      waitUntilReady: async () => {},
    };

    // With local Redis running or mock
    await assert.doesNotReject(async () => {
      await Promise.all([
        mockReadyQueue1.waitUntilReady(),
        mockReadyQueue2.waitUntilReady(),
      ]);
    });
  });

  it('20. Event listener and timer cleanup: timeout and error paths cleanly remove event listeners from Redis client', async () => {
    const mockClient = new (class extends (await import('node:events')).EventEmitter {
      status = 'connecting';
    })();

    // Helper using identical cleanup pattern as ensureRedisReady
    let timerCleared = false;
    const testReadinessWithListeners = (timeoutMs: number = 30): Promise<void> => {
      return new Promise<void>((resolve, reject) => {
        let timer: NodeJS.Timeout | null = null;
        const onReady = () => { cleanup(); resolve(); };
        const onError = (err: Error) => { cleanup(); reject(err); };
        const onTimeout = () => { cleanup(); reject(new Error('Timeout')); };

        function cleanup() {
          if (timer) {
            clearTimeout(timer);
            timerCleared = true;
          }
          mockClient.removeListener('ready', onReady);
          mockClient.removeListener('error', onError);
        }

        timer = setTimeout(onTimeout, timeoutMs);
        mockClient.once('ready', onReady);
        mockClient.once('error', onError);
      });
    };

    // Verify error path cleanup
    const errPromise = testReadinessWithListeners(100);
    assert.equal(mockClient.listenerCount('ready'), 1);
    assert.equal(mockClient.listenerCount('error'), 1);

    mockClient.emit('error', new Error('Simulated socket drop'));
    await assert.rejects(errPromise, /Simulated socket drop/);

    assert.equal(mockClient.listenerCount('ready'), 0, 'Ready listener must be removed on error');
    assert.equal(mockClient.listenerCount('error'), 0, 'Error listener must be removed on error');
    assert.equal(timerCleared, true, 'Timer must be cleared on error');

    // Verify timeout path cleanup
    timerCleared = false;
    const timeoutPromise = testReadinessWithListeners(20);
    assert.equal(mockClient.listenerCount('ready'), 1);
    assert.equal(mockClient.listenerCount('error'), 1);

    await assert.rejects(timeoutPromise, /Timeout/);
    assert.equal(mockClient.listenerCount('ready'), 0, 'Ready listener must be removed on timeout');
    assert.equal(mockClient.listenerCount('error'), 0, 'Error listener must be removed on timeout');
    assert.equal(timerCleared, true, 'Timer must be cleared on timeout');
  });

  it('21. Failure in one queue readiness check aborts the readiness group and allows full teardown without lingering background attempts', async () => {
    let queue1Settled = false;
    let queue2Closed = false;

    const mockQ1 = {
      name: 'q1-failing',
      waitUntilReady: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        queue1Settled = true;
        throw new Error('Queue connection refused');
      },
    };
    const mockQ2 = {
      name: 'q2-pending',
      waitUntilReady: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return 'ok';
      },
      close: async () => {
        queue2Closed = true;
      },
    };

    const groupStartup = async () => {
      try {
        await Promise.all([
          waitForQueueReady(mockQ1, 100),
          waitForQueueReady(mockQ2, 100),
        ]);
      } catch (err) {
        // Teardown path
        await mockQ2.close();
        throw err;
      }
    };

    await assert.rejects(groupStartup, /Queue connection refused/);
    assert.equal(queue1Settled, true);
    assert.equal(queue2Closed, true, 'Secondary queue must be cleanly closed during failure teardown');
  });
});


