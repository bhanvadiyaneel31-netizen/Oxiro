/**
 * dev_supervisor.ts
 *
 * Robust, debounced development supervisor for Oxiro Backend.
 *
 * Key Capabilities:
 * 1. Tracks file modification times (mtimeMs) to strictly filter out macOS
 *    xattr/com.apple.provenance/access metadata events that cause restart storms.
 * 2. True debouncing (default 2500ms) that batches multiple rapid file edits into
 *    a single controlled restart.
 * 3. Guaranteed sequential process execution: waits for the old process to fully exit
 *    and release port 5001 before spawning the replacement.
 * 4. Graceful termination forwarding (SIGINT/SIGTERM) to eliminate orphaned processes.
 * 5. Watches only backend source files (src/**), ignoring tests, logs, dist, and frontend.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';

const WATCH_DIR = path.resolve(__dirname, '../src');
const DEBOUNCE_DELAY_MS = parseInt(process.env.DEBOUNCE_MS || '2500', 10);
const KILL_TIMEOUT_MS = 6000;

interface FileMeta {
  mtimeMs: number;
  size: number;
}

const fileMetadata = new Map<string, FileMeta>();
let childProcess: ChildProcess | null = null;
let isStopping = false;
let isRestarting = false;
let restartTimer: NodeJS.Timeout | null = null;
const pendingChangedFiles = new Set<string>();

/**
 * Checks whether a relative path or filename should be ignored.
 */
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

/**
 * Recursively scans directory to populate initial mtime and size cache.
 */
function scanDirectory(dir: string): void {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(WATCH_DIR, fullPath);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && entry.name !== 'node_modules') {
          scanDirectory(fullPath);
        }
      } else if (entry.isFile() && !shouldIgnore(relPath)) {
        try {
          const stat = fs.statSync(fullPath);
          fileMetadata.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size });
        } catch {
          // Ignore transient stat errors
        }
      }
    }
  } catch (err) {
    console.warn(`[supervisor] Warning: Failed to scan directory ${dir}:`, err);
  }
}

/**
 * Spawns the backend server process.
 */
function startServer(): Promise<void> {
  return new Promise((resolve) => {
    if (isStopping) return resolve();

    const timestamp = new Date().toLocaleTimeString();
    console.log(`\n[supervisor ${timestamp}] 🚀 Starting backend server (tsx src/server.ts)...`);

    const tsxPath = path.resolve(__dirname, '../node_modules/.bin/tsx');
    childProcess = spawn(process.execPath, [tsxPath, 'src/server.ts'], {
      cwd: path.resolve(__dirname, '..'),
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env },
    });

    const currentChild = childProcess;

    currentChild.on('spawn', () => {
      console.log(`[supervisor] ✅ Child process spawned with PID ${currentChild.pid}`);
      resolve();
    });

    currentChild.on('exit', (code, signal) => {
      const exitMsg = signal ? `signal ${signal}` : `code ${code}`;
      console.log(`[supervisor] 🛑 Process PID ${currentChild.pid} exited with ${exitMsg}`);
      if (childProcess === currentChild) {
        childProcess = null;
      }
      if (!isRestarting && !isStopping && code !== 0 && code !== null) {
        console.warn(`[supervisor] ⚠️ Backend exited unexpectedly (${exitMsg}). Supervisor idle. Save any file to restart.`);
      }
    });

    currentChild.on('error', (err) => {
      console.error(`[supervisor] 💥 Failed to start backend child process:`, err);
      if (childProcess === currentChild) {
        childProcess = null;
      }
      resolve();
    });
  });
}

/**
 * Gracefully terminates the running child process and waits for clean exit.
 */
function stopServer(): Promise<void> {
  return new Promise((resolve) => {
    if (!childProcess || childProcess.exitCode !== null) {
      childProcess = null;
      return resolve();
    }

    const targetChild = childProcess;
    const pid = targetChild.pid;
    let resolved = false;

    const cleanupAndResolve = () => {
      if (!resolved) {
        resolved = true;
        if (childProcess === targetChild) {
          childProcess = null;
        }
        resolve();
      }
    };

    targetChild.once('exit', () => {
      cleanupAndResolve();
    });

    // Send graceful SIGTERM first
    try {
      console.log(`[supervisor] 🛑 Sending SIGTERM to backend PID ${pid}...`);
      targetChild.kill('SIGTERM');
    } catch {
      cleanupAndResolve();
      return;
    }

    // Force kill safety timeout
    const forceTimer = setTimeout(() => {
      if (!resolved) {
        console.warn(`[supervisor] ⚠️ PID ${pid} did not exit within ${KILL_TIMEOUT_MS}ms. Sending SIGKILL.`);
        try {
          targetChild.kill('SIGKILL');
        } catch {
          // Process already dead
        }
        setTimeout(cleanupAndResolve, 500);
      }
    }, KILL_TIMEOUT_MS);

    forceTimer.unref();
  });
}

/**
 * Triggers a controlled, sequential restart of the backend.
 */
async function performRestart(): Promise<void> {
  if (isRestarting || isStopping) return;
  isRestarting = true;

  const changedList = Array.from(pendingChangedFiles);
  pendingChangedFiles.clear();

  const timestamp = new Date().toLocaleTimeString();
  console.log(`\n[supervisor ${timestamp}] 🔄 Executing debounced restart for ${changedList.length} changed file(s):`);
  changedList.slice(0, 5).forEach((f) => console.log(`  • ${f}`));
  if (changedList.length > 5) {
    console.log(`  • ... and ${changedList.length - 5} more`);
  }

  await stopServer();

  // Brief stabilization pause to ensure kernel socket teardown
  await new Promise((r) => setTimeout(r, 200));

  await startServer();
  isRestarting = false;

  // If new modifications arrived during restart, trigger another debounced cycle
  if (pendingChangedFiles.size > 0 && !isStopping) {
    scheduleRestart();
  }
}

/**
 * Schedules a debounced restart.
 */
function scheduleRestart(): void {
  if (isStopping) return;
  if (restartTimer) {
    clearTimeout(restartTimer);
  }
  const timestamp = new Date().toLocaleTimeString();
  console.log(`[supervisor ${timestamp}] ⏱️ Debouncing restart for ${DEBOUNCE_DELAY_MS}ms (${pendingChangedFiles.size} change(s) buffered)...`);

  restartTimer = setTimeout(() => {
    restartTimer = null;
    performRestart().catch((err) => {
      console.error('[supervisor] Restart error:', err);
      isRestarting = false;
    });
  }, DEBOUNCE_DELAY_MS);
}

/**
 * Evaluates a filesystem change event and checks whether mtime actually changed.
 */
function handleFileChange(fullPath: string): void {
  const relPath = path.relative(WATCH_DIR, fullPath);
  if (shouldIgnore(relPath)) return;

  let currentStat: fs.Stats | null = null;
  try {
    currentStat = fs.statSync(fullPath);
  } catch {
    // File was deleted
  }

  const prev = fileMetadata.get(fullPath);

  if (!currentStat) {
    if (prev) {
      fileMetadata.delete(fullPath);
      console.log(`[supervisor] 🗑️ File deleted: src/${relPath}`);
      pendingChangedFiles.add(`src/${relPath}`);
      scheduleRestart();
    }
    return;
  }

  // Filter out metadata/xattr/provenance changes where mtime and size are identical
  if (prev && prev.mtimeMs === currentStat.mtimeMs && prev.size === currentStat.size) {
    // Pure metadata/access event - ignore
    return;
  }

  // Genuine modification
  fileMetadata.set(fullPath, { mtimeMs: currentStat.mtimeMs, size: currentStat.size });
  console.log(`[supervisor] 📝 File modified: src/${relPath}`);
  pendingChangedFiles.add(`src/${relPath}`);
  scheduleRestart();
}

/**
 * Starts directory watcher on src/.
 */
function setupWatcher(): fs.FSWatcher | null {
  try {
    const watcher = fs.watch(WATCH_DIR, { recursive: true }, (eventType, filename) => {
      if (!filename) return;
      const fullPath = path.join(WATCH_DIR, filename);
      handleFileChange(fullPath);
    });

    watcher.on('error', (err) => {
      console.error('[supervisor] Watcher error:', err);
    });

    return watcher;
  } catch (err) {
    console.error(`[supervisor] Failed to initialize fs.watch on ${WATCH_DIR}:`, err);
    return null;
  }
}

/**
 * Main supervisor initialization.
 */
async function main(): Promise<void> {
  console.log(`[supervisor] Initializing Oxiro development supervisor...`);
  console.log(`[supervisor] Watching directory: ${WATCH_DIR}`);
  console.log(`[supervisor] Debounce interval: ${DEBOUNCE_DELAY_MS}ms`);

  scanDirectory(WATCH_DIR);
  console.log(`[supervisor] Cached baseline mtime for ${fileMetadata.size} source files.`);

  const watcher = setupWatcher();

  const handleTermination = async (signal: string) => {
    if (isStopping) return;
    isStopping = true;
    console.log(`\n[supervisor] Received ${signal}. Shutting down development supervisor...`);
    if (restartTimer) {
      clearTimeout(restartTimer);
    }
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // Ignore close errors
      }
    }
    await stopServer();
    console.log('[supervisor] 👋 Development supervisor finished. Exiting.');
    process.exit(0);
  };

  process.on('SIGINT', () => handleTermination('SIGINT'));
  process.on('SIGTERM', () => handleTermination('SIGTERM'));

  await startServer();
}

main().catch((err) => {
  console.error('[supervisor] Fatal error in main:', err);
  process.exit(1);
});
