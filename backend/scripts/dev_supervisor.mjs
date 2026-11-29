/**
 * dev_supervisor.mjs
 *
 * Robust, debounced development supervisor for Oxiro Backend.
 * Runs directly with native Node.js (zero TypeScript compiler overhead for the supervisor).
 *
 * Key Capabilities:
 * 1. Single-instance mutex lock (.supervisor.lock) to prevent duplicate supervisors
 *    and port collisions.
 * 2. Tracks file modification times (mtimeMs) to strictly filter out macOS
 *    xattr/com.apple.provenance/access metadata events that cause restart storms.
 * 3. True debouncing (default 2500ms) that batches multiple rapid file edits into
 *    a single controlled restart.
 * 4. Guaranteed sequential process execution: waits for the old process to fully exit
 *    and release port 5001 before spawning the replacement.
 * 5. Safe port management: verifies PID belongs to Oxiro before sending signals;
 *    never blindly terminates unrelated applications.
 * 6. Exponential backoff on repeated child crashes with automatic reset after 30s uptime.
 * 7. Graceful termination forwarding (SIGINT/SIGTERM) to eliminate orphaned processes.
 * 8. Watches only backend source files (src/**), ignoring tests, logs, dist, and frontend.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const WATCH_DIR = path.resolve(__dirname, '../src');
const LOCK_FILE = path.resolve(__dirname, '../.supervisor.lock');
const DEBOUNCE_DELAY_MS = parseInt(process.env.DEBOUNCE_MS || '2500', 10);
const KILL_TIMEOUT_MS = 8000;
const MAX_CONSECUTIVE_CRASHES = 5;

const fileMetadata = new Map();
let childProcess = null;
let isStopping = false;
let isRestarting = false;
let restartTimer = null;
let crashBackoffTimer = null;
let uptimeTimer = null;
let consecutiveCrashes = 0;
const pendingChangedFiles = new Set();

/**
 * Acquires a single-instance lock file to prevent duplicate supervisors.
 */
function acquireSupervisorLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const lockContent = fs.readFileSync(LOCK_FILE, 'utf-8').trim();
      const existingPid = parseInt(lockContent, 10);
      if (existingPid && !isNaN(existingPid) && existingPid !== process.pid) {
        try {
          process.kill(existingPid, 0);
          console.warn(`[supervisor] ⚠️ Another dev_supervisor instance is already running (PID: ${existingPid}).`);
          console.warn('[supervisor] To avoid conflicting processes and port collisions, this instance will exit.');
          console.warn('[supervisor] Run "npm run dev:recover" if you believe this is a stale lock.');
          process.exit(0);
        } catch {
          // PID is dead, safe to clean up stale lock file
          console.log(`[supervisor] 🧹 Removing stale supervisor lock file (PID: ${existingPid})...`);
          try {
            fs.unlinkSync(LOCK_FILE);
          } catch {}
        }
      }
    }
    fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf-8');
  } catch (err) {
    console.warn(`[supervisor] Warning: Could not manage lock file: ${err.message}`);
  }
}

/**
 * Releases the single-instance lock file.
 */
function releaseSupervisorLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const lockPid = parseInt(fs.readFileSync(LOCK_FILE, 'utf-8').trim(), 10);
      if (lockPid === process.pid) {
        fs.unlinkSync(LOCK_FILE);
      }
    }
  } catch {
    // Ignore cleanup error
  }
}

/**
 * Checks whether a relative path or filename should be ignored.
 */
function shouldIgnore(relPath) {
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
function scanDirectory(dir) {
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
 * Ensures port 5001 is free by verifying PID ownership before termination.
 */
function ensurePortFree(port = 5001) {
  try {
    const output = execSync(`lsof -ti :${port}`, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (output) {
      const pids = output.split('\n').map((p) => Number(p.trim())).filter((p) => p && !isNaN(p) && p !== process.pid);
      for (const numPid of pids) {
        try {
          const psInfo = execSync(`ps -p ${numPid} -o command= 2>/dev/null || true`, { encoding: 'utf-8' }).trim();
          const isOxiro =
            psInfo.includes('server.ts') ||
            psInfo.includes('dev_supervisor') ||
            psInfo.includes('tsx') ||
            psInfo.includes('dist/server.js') ||
            (psInfo.includes('node') && (psInfo.includes('Oxiro') || psInfo.includes('backend')));

          if (isOxiro) {
            console.log(`[supervisor] 🧹 Gracefully freeing port ${port} from stale Oxiro PID ${numPid}...`);
            try {
              process.kill(numPid, 'SIGTERM');
            } catch {}

            // Allow up to 1 second for socket drain before SIGKILL
            setTimeout(() => {
              try {
                process.kill(numPid, 'SIGKILL');
              } catch {}
            }, 1000);
          } else {
            console.warn(
              `[supervisor] ⚠️ WARNING: PID ${numPid} on port ${port} is NOT an Oxiro process ("${psInfo}"). Preserving to prevent killing external software.`
            );
          }
        } catch {
          // Already dead
        }
      }
    }
  } catch {
    // Port is already free
  }
}

/**
 * Safely terminates a child process.
 * Prevents orphaned grandchild Node processes from holding port 5001.
 */
function killProcessGroup(child, signal = 'SIGTERM') {
  if (!child || !child.pid) return;
  const pid = child.pid;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
    } else {
      try {
        child.kill(signal);
      } catch {
        // Child already exited
      }
      try {
        process.kill(pid, signal);
      } catch {
        // Child already dead
      }
    }
  } catch (err) {
    // Process already terminated
  }
}

/**
 * Spawns the backend server process.
 */
function startServer() {
  return new Promise((resolve) => {
    if (isStopping) return resolve();

    ensurePortFree(5001);

    const timestamp = new Date().toLocaleTimeString();
    console.log(`\n[supervisor ${timestamp}] 🚀 Starting backend server (node --import tsx src/server.ts)...`);

    childProcess = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: path.resolve(__dirname, '..'),
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env },
      detached: false,
    });

    const currentChild = childProcess;

    currentChild.on('spawn', () => {
      console.log(`[supervisor] ✅ Child process spawned with PID ${currentChild.pid}`);

      // Track healthy uptime: reset crash counter after 30 seconds of stability
      if (uptimeTimer) clearTimeout(uptimeTimer);
      uptimeTimer = setTimeout(() => {
        if (consecutiveCrashes > 0) {
          console.log(`[supervisor] ✅ Backend has been running stably for 30s. Resetting crash counter.`);
          consecutiveCrashes = 0;
        }
      }, 30000);
      uptimeTimer.unref();

      resolve();
    });

    currentChild.on('exit', (code, signal) => {
      const exitMsg = signal ? `signal ${signal}` : `code ${code}`;
      console.log(`[supervisor] 🛑 Process PID ${currentChild.pid} exited with ${exitMsg}`);

      if (uptimeTimer) {
        clearTimeout(uptimeTimer);
        uptimeTimer = null;
      }

      if (childProcess === currentChild) {
        childProcess = null;
      }

      if (!isRestarting && !isStopping && code !== 0 && code !== null) {
        consecutiveCrashes++;
        if (consecutiveCrashes >= MAX_CONSECUTIVE_CRASHES) {
          console.error(
            `\n[supervisor] 🛑 Backend crashed ${consecutiveCrashes} consecutive times (${exitMsg}).`
          );
          console.error('[supervisor] Pausing automatic restarts. Please fix the error and save any file in src/ to restart.');
        } else {
          const backoffMs = Math.min(1000 * Math.pow(2, consecutiveCrashes - 1), 15000);
          console.warn(
            `[supervisor] ⚠️ Backend exited unexpectedly (${exitMsg}). Consecutive crashes: ${consecutiveCrashes}.`
          );
          console.warn(`[supervisor] ⏱️ Backoff delay: auto-restarting in ${backoffMs / 1000}s...`);

          crashBackoffTimer = setTimeout(() => {
            crashBackoffTimer = null;
            if (!isStopping && !isRestarting) {
              startServer();
            }
          }, backoffMs);
        }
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
function stopServer() {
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

    // Send graceful SIGTERM to backend server
    try {
      console.log(`[supervisor] 🛑 Sending SIGTERM to backend server (PID: ${pid})...`);
      killProcessGroup(targetChild, 'SIGTERM');
    } catch {
      cleanupAndResolve();
      return;
    }

    // Force kill safety timeout
    const forceTimer = setTimeout(() => {
      if (!resolved) {
        console.warn(`[supervisor] ⚠️ PID ${pid} did not exit within ${KILL_TIMEOUT_MS}ms. Sending SIGKILL.`);
        try {
          killProcessGroup(targetChild, 'SIGKILL');
        } catch {
          // Process already dead
        }
        ensurePortFree(5001);
        setTimeout(cleanupAndResolve, 300);
      }
    }, KILL_TIMEOUT_MS);

    forceTimer.unref();
  });
}

/**
 * Triggers a controlled, sequential restart of the backend.
 */
async function performRestart() {
  if (isRestarting || isStopping) return;
  isRestarting = true;

  if (crashBackoffTimer) {
    clearTimeout(crashBackoffTimer);
    crashBackoffTimer = null;
  }
  consecutiveCrashes = 0;

  const changedList = Array.from(pendingChangedFiles);
  pendingChangedFiles.clear();

  const timestamp = new Date().toLocaleTimeString();
  console.log(`\n[supervisor ${timestamp}] 🔄 Executing debounced restart for ${changedList.length} changed file(s):`);
  changedList.slice(0, 5).forEach((f) => console.log(`  • ${f}`));
  if (changedList.length > 5) {
    console.log(`  • ... and ${changedList.length - 5} more`);
  }

  await stopServer();
  ensurePortFree(5001);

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
function scheduleRestart() {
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
function handleFileChange(fullPath) {
  const relPath = path.relative(WATCH_DIR, fullPath);
  if (shouldIgnore(relPath)) return;

  let currentStat = null;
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
    // Pure metadata/access event - ignore completely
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
function setupWatcher() {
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
async function main() {
  acquireSupervisorLock();

  console.log(`[supervisor] Initializing Oxiro development supervisor (PID: ${process.pid})...`);
  console.log(`[supervisor] Watching directory: ${WATCH_DIR}`);
  console.log(`[supervisor] Debounce interval: ${DEBOUNCE_DELAY_MS}ms`);

  scanDirectory(WATCH_DIR);
  console.log(`[supervisor] Cached baseline mtime for ${fileMetadata.size} source files.`);

  const watcher = setupWatcher();

  const handleTermination = async (signal) => {
    if (isStopping) return;
    isStopping = true;
    console.log(`\n[supervisor] Received ${signal}. Shutting down development supervisor...`);
    if (restartTimer) {
      clearTimeout(restartTimer);
    }
    if (crashBackoffTimer) {
      clearTimeout(crashBackoffTimer);
    }
    if (uptimeTimer) {
      clearTimeout(uptimeTimer);
    }
    if (watcher) {
      try {
        watcher.close();
      } catch {
        // Ignore close errors
      }
    }
    await stopServer();
    releaseSupervisorLock();
    console.log('[supervisor] 👋 Development supervisor finished. Exiting.');
    process.exit(0);
  };

  process.on('SIGINT', () => handleTermination('SIGINT'));
  process.on('SIGTERM', () => handleTermination('SIGTERM'));
  process.on('exit', () => releaseSupervisorLock());

  await startServer();
}

main().catch((err) => {
  console.error('[supervisor] Fatal error in main:', err);
  releaseSupervisorLock();
  process.exit(1);
});
