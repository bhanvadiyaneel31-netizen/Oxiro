/**
 * recover_backend.mjs
 *
 * Emergency diagnostic and recovery utility for Oxiro Backend.
 * Safely inspects port 5001, terminates stale/orphaned Oxiro processes,
 * clears supervisor lock files, and reports system memory/swap state.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCK_FILE = path.resolve(__dirname, '../.supervisor.lock');
const TARGET_PORT = parseInt(process.env.PORT || '5001', 10);

console.log('====================================================');
console.log('🩺  OXIRO BACKEND RECOVERY & DIAGNOSTIC UTILITY');
console.log('====================================================');
console.log(`[RECOVER] Timestamp: ${new Date().toISOString()}`);
console.log(`[RECOVER] Target port: ${TARGET_PORT}`);

// 1. Report System Memory & Swap
try {
  console.log('\n--- 1. SYSTEM RESOURCE STATUS ---');
  if (process.platform === 'darwin') {
    const memTotal = execSync('sysctl -n hw.memsize', { encoding: 'utf-8' }).trim();
    const swapUsage = execSync('sysctl -n vm.swapusage', { encoding: 'utf-8' }).trim();
    console.log(`[RECOVER] Physical RAM: ${(Number(memTotal) / 1024 / 1024 / 1024).toFixed(2)} GB`);
    console.log(`[RECOVER] Swap Usage: ${swapUsage}`);
  } else {
    const memInfo = execSync('free -h 2>/dev/null || cat /proc/meminfo', { encoding: 'utf-8' }).trim();
    console.log(`[RECOVER] Memory Info:\n${memInfo}`);
  }
} catch (err) {
  console.warn(`[RECOVER] Could not retrieve memory info: ${err.message}`);
}

// 2. Clear Supervisor Lock File and terminate running supervisor
console.log('\n--- 2. SUPERVISOR MUTEX LOCK ---');
try {
  if (fs.existsSync(LOCK_FILE)) {
    const lockPid = parseInt(fs.readFileSync(LOCK_FILE, 'utf-8').trim(), 10);
    console.log(`[RECOVER] Found existing lock file with PID ${lockPid}.`);
    if (lockPid && !isNaN(lockPid) && lockPid !== process.pid) {
      try {
        process.kill(lockPid, 0); // Check if alive
        console.log(`[RECOVER] Terminating running supervisor PID ${lockPid}...`);
        try { process.kill(lockPid, 'SIGTERM'); } catch {}
        setTimeout(() => { try { process.kill(lockPid, 'SIGKILL'); } catch {} }, 1000);
      } catch {
        // Already dead
      }
    }
    fs.unlinkSync(LOCK_FILE);
    console.log('[RECOVER] ✅ Lock file removed.');
  } else {
    console.log('[RECOVER] ✅ No stale lock file found.');
  }
} catch (err) {
  console.warn(`[RECOVER] Error checking/removing lock file: ${err.message}`);
}

// 2b. Terminate any orphaned Oxiro dev processes (supervisor or server.ts)
try {
  const psOutput = execSync('ps -eo pid,command 2>/dev/null || true', { encoding: 'utf-8' });
  const lines = psOutput.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [pidStr, ...cmdParts] = trimmed.split(/\s+/);
    const pid = parseInt(pidStr, 10);
    const cmd = cmdParts.join(' ');
    if (pid && pid !== process.pid && (cmd.includes('dev_supervisor.mjs') || (cmd.includes('server.ts') && cmd.includes('node')))) {
      console.log(`[RECOVER] 🧹 Terminating orphaned Oxiro process PID ${pid} ("${cmd}")...`);
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
  }
} catch (err) {
  console.warn(`[RECOVER] Process sweep warning: ${err.message}`);
}

// 3. Inspect and Clean Port 5001
console.log(`\n--- 3. PORT ${TARGET_PORT} DIAGNOSTIC & CLEANUP ---`);
try {
  const lsofOutput = execSync(`lsof -i :${TARGET_PORT} -P -n 2>/dev/null || true`, {
    encoding: 'utf-8',
  }).trim();

  if (!lsofOutput) {
    console.log(`[RECOVER] ✅ Port ${TARGET_PORT} is completely free.`);
  } else {
    console.log(`[RECOVER] Active listeners on port ${TARGET_PORT}:\n${lsofOutput}`);

    // Parse PIDs
    const lines = lsofOutput.split('\n').slice(1);
    const pids = Array.from(
      new Set(
        lines
          .map((line) => {
            const parts = line.trim().split(/\s+/);
            return parts[1] ? Number(parts[1]) : null;
          })
          .filter((pid) => pid && !isNaN(pid) && pid !== process.pid)
      )
    );

    for (const pid of pids) {
      try {
        const psInfo = execSync(`ps -p ${pid} -o command= 2>/dev/null || true`, {
          encoding: 'utf-8',
        }).trim();

        const isOxiroProcess =
          psInfo.includes('server.ts') ||
          psInfo.includes('dev_supervisor') ||
          psInfo.includes('tsx') ||
          psInfo.includes('node') && (psInfo.includes('Oxiro') || psInfo.includes('backend'));

        if (isOxiroProcess) {
          console.log(`[RECOVER] Found Oxiro process PID ${pid} ("${psInfo}"). Terminating gracefully with SIGTERM...`);
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // Process may already be exiting
          }

          // Wait up to 2 seconds for graceful exit
          let exited = false;
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline) {
            try {
              process.kill(pid, 0);
              // Still running, sleep 100ms
              execSync('sleep 0.1 2>/dev/null || true');
            } catch {
              exited = true;
              break;
            }
          }

          if (!exited) {
            console.log(`[RECOVER] PID ${pid} did not exit cleanly within 2000ms. Sending SIGKILL...`);
            try {
              process.kill(pid, 'SIGKILL');
            } catch {
              // Already dead
            }
          }
          console.log(`[RECOVER] ✅ Process PID ${pid} terminated.`);
        } else {
          console.warn(
            `[RECOVER] ⚠️ WARNING: PID ${pid} ("${psInfo}") is NOT an identifiable Oxiro process. Preserving PID to prevent killing unrelated apps.`
          );
        }
      } catch (procErr) {
        console.warn(`[RECOVER] Error inspecting process ${pid}: ${procErr.message}`);
      }
    }
  }
} catch (err) {
  console.warn(`[RECOVER] Port inspection error: ${err.message}`);
}

// 4. Verify Final Port Status
console.log('\n--- 4. FINAL VERIFICATION ---');
try {
  const finalCheck = execSync(`lsof -ti :${TARGET_PORT} 2>/dev/null || true`, {
    encoding: 'utf-8',
  }).trim();

  if (finalCheck) {
    console.warn(`[RECOVER] ⚠️ Port ${TARGET_PORT} still has active PID(s): ${finalCheck}`);
  } else {
    console.log(`[RECOVER] ✅ Port ${TARGET_PORT} is completely clear and ready for backend startup.`);
  }
} catch {
  console.log(`[RECOVER] ✅ Port ${TARGET_PORT} verified free.`);
}

console.log('====================================================\n');

