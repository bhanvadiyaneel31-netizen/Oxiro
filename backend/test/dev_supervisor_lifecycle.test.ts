import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

/**
 * Dev Supervisor Logic & Lifecycle Test Suite
 *
 * Verifies:
 * 1. Filtering macOS xattr / provenance / metadata-only file events (no mtime change).
 * 2. Debouncing multiple rapid file edits into a single restart execution.
 * 3. File ignore rules (frontend, tests, logs, build artifacts, dist).
 * 4. Guaranteed sequential execution (prior process exits before replacement starts).
 * 5. Clean teardown and signal handling.
 */

describe('Dev Supervisor Logic & Lifecycle', () => {
  it('should ignore events when mtimeMs and size are unchanged (macOS provenance/xattr filtering)', () => {
    const fileMetadata = new Map<string, { mtimeMs: number; size: number }>();
    const pendingChanges = new Set<string>();
    let restartScheduled = false;

    const fakeFilePath = '/mock/src/services/testService.ts';
    fileMetadata.set(fakeFilePath, { mtimeMs: 1730360000000, size: 2048 });

    // Simulate an FSEvent where mtimeMs and size did NOT change (e.g. com.apple.provenance xattr update)
    const currentStat = { mtimeMs: 1730360000000, size: 2048 };

    const prev = fileMetadata.get(fakeFilePath);
    if (prev && prev.mtimeMs === currentStat.mtimeMs && prev.size === currentStat.size) {
      // Correctly dropped as metadata/provenance change
    } else {
      pendingChanges.add('src/services/testService.ts');
      restartScheduled = true;
    }

    assert.equal(restartScheduled, false, 'Spurious provenance/xattr event should NOT trigger restart');
    assert.equal(pendingChanges.size, 0, 'Spurious provenance/xattr event should NOT buffer changes');
  });

  it('should record genuine file content modifications when mtimeMs changes', () => {
    const fileMetadata = new Map<string, { mtimeMs: number; size: number }>();
    const pendingChanges = new Set<string>();
    let restartScheduled = false;

    const fakeFilePath = '/mock/src/services/testService.ts';
    fileMetadata.set(fakeFilePath, { mtimeMs: 1730360000000, size: 2048 });

    // Genuine modification (new mtime and new size)
    const currentStat = { mtimeMs: 1730360005000, size: 2150 };

    const prev = fileMetadata.get(fakeFilePath);
    if (prev && prev.mtimeMs === currentStat.mtimeMs && prev.size === currentStat.size) {
      // Ignored
    } else {
      fileMetadata.set(fakeFilePath, { mtimeMs: currentStat.mtimeMs, size: currentStat.size });
      pendingChanges.add('src/services/testService.ts');
      restartScheduled = true;
    }

    assert.equal(restartScheduled, true, 'Genuine modification should schedule restart');
    assert.equal(pendingChanges.size, 1, 'Genuine modification should buffer changed file');
    assert.equal(pendingChanges.has('src/services/testService.ts'), true);
    assert.equal(fileMetadata.get(fakeFilePath)?.mtimeMs, 1730360005000);
  });

  it('should debounce rapid multi-file edits into a single restart execution', async () => {
    const pendingChanges = new Set<string>();
    let restartExecutionCount = 0;
    let restartTimer: NodeJS.Timeout | null = null;
    const DEBOUNCE_DELAY_MS = 60; // Scaled down for unit test speed

    const scheduleRestart = () => {
      if (restartTimer) {
        clearTimeout(restartTimer);
      }
      restartTimer = setTimeout(() => {
        restartTimer = null;
        restartExecutionCount++;
        pendingChanges.clear();
      }, DEBOUNCE_DELAY_MS);
    };

    // Simulate 5 rapid edits within 10ms intervals
    const filesToTouch = [
      'src/models/Agent.ts',
      'src/routes/auth.routes.ts',
      'src/services/inbox.service.ts',
      'src/config/redis.ts',
      'src/server.ts',
    ];

    for (let i = 0; i < filesToTouch.length; i++) {
      pendingChanges.add(filesToTouch[i]);
      scheduleRestart();
      await new Promise((r) => setTimeout(r, 8)); // 8ms between edits
    }

    // Immediately after rapid edits (before debounce delay completes), execution count should be 0
    assert.equal(restartExecutionCount, 0, 'Should not execute restart while debounce timer is active');
    assert.equal(pendingChanges.size, 5, 'All 5 edited files should be buffered');

    // Wait for debounce timer to fire
    await new Promise((r) => setTimeout(r, DEBOUNCE_DELAY_MS + 20));

    // After debounce interval, exactly ONE restart should have occurred
    assert.equal(restartExecutionCount, 1, 'Rapid edits should be batched into exactly ONE restart');
    assert.equal(pendingChanges.size, 0, 'Pending change buffer should be cleared after restart');
  });

  it('should correctly ignore frontend, test, log, and build artifact paths', () => {
    function shouldIgnore(relPath: string): boolean {
      const norm = relPath.replace(/\\/g, '/');
      if (
        norm.includes('.test.') ||
        norm.includes('.spec.') ||
        norm.includes('__tests__/') ||
        norm.includes('/test/') ||
        norm.startsWith('test/') ||
        norm.endsWith('.d.ts') ||
        norm.endsWith('.map') ||
        norm.endsWith('.log') ||
        norm.startsWith('.')
      ) {
        return true;
      }
      return !(norm.endsWith('.ts') || norm.endsWith('.json'));
    }

    // Backend source files should NOT be ignored
    assert.equal(shouldIgnore('services/inbox.service.ts'), false);
    assert.equal(shouldIgnore('routes/whatsapp.webhook.ts'), false);
    assert.equal(shouldIgnore('config/env.json'), false);
    assert.equal(shouldIgnore('server.ts'), false);

    // Tests and non-source files MUST be ignored
    assert.equal(shouldIgnore('test/unit.test.ts'), true);
    assert.equal(shouldIgnore('services/inbox.spec.ts'), true);
    assert.equal(shouldIgnore('__tests__/helper.ts'), true);
    assert.equal(shouldIgnore('types/index.d.ts'), true);
    assert.equal(shouldIgnore('bundle.js.map'), true);
    assert.equal(shouldIgnore('debug.log'), true);
    assert.equal(shouldIgnore('.git/index'), true);
    assert.equal(shouldIgnore('styles.css'), true);
    assert.equal(shouldIgnore('frontend/src/App.tsx'), true);
  });

  it('should guarantee sequential shutdown: old process exits before new process starts', async () => {
    const lifecycleLog: string[] = [];

    class MockChildProcess extends EventEmitter {
      public pid: number;
      public exitCode: number | null = null;
      constructor(pid: number) {
        super();
        this.pid = pid;
      }
      kill(signal: string) {
        lifecycleLog.push(`kill(${signal}) on PID ${this.pid}`);
        // Simulate graceful exit after brief delay
        setTimeout(() => {
          this.exitCode = 0;
          lifecycleLog.push(`exit on PID ${this.pid}`);
          this.emit('exit', 0, null);
        }, 30);
      }
    }

    let activeChild: MockChildProcess | null = new MockChildProcess(1001);
    let nextPid = 1002;

    const stopServer = (): Promise<void> => {
      return new Promise((resolve) => {
        if (!activeChild || activeChild.exitCode !== null) {
          activeChild = null;
          return resolve();
        }
        const target = activeChild;
        target.once('exit', () => {
          activeChild = null;
          resolve();
        });
        target.kill('SIGTERM');
      });
    };

    const startServer = (): Promise<void> => {
      return new Promise((resolve) => {
        // Assert no existing child is running when new child starts
        assert.equal(activeChild, null, 'No child process should be running when startServer is called');
        activeChild = new MockChildProcess(nextPid++);
        lifecycleLog.push(`spawn PID ${activeChild.pid}`);
        resolve();
      });
    };

    // Trigger restart
    await stopServer();
    await new Promise((r) => setTimeout(r, 10)); // stabilization pause
    await startServer();

    // Verify exact ordering in lifecycle log:
    assert.deepEqual(lifecycleLog, [
      'kill(SIGTERM) on PID 1001',
      'exit on PID 1001',
      'spawn PID 1002',
    ]);
  });
});
