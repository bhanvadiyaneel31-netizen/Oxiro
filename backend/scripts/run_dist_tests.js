/**
 * ============================================================================
 * FAST DIST-BASED SECURITY TEST RUNNER FOR PHASE 1 FOUNDATION
 * ============================================================================
 * Runs security test suites against pre-compiled dist/ code for deterministic,
 * fast, and reliable verification without runtime compilation bottlenecks.
 * ============================================================================
 */

process.env.NODE_ENV = 'test';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const ts = require('typescript');

const distDir = path.resolve(__dirname, '../dist');
if (!fs.existsSync(distDir) || process.env.SKIP_BUILD !== '1') {
  console.log('📦 Ensuring freshly compiled TypeScript dist before running tests...');
  execSync('npm run build', { cwd: path.resolve(__dirname, '..'), stdio: 'inherit' });
}

// Hook TypeScript for test files only; redirects imports to precompiled dist/
require.extensions['.ts'] = function (module, filename) {
  const content = fs.readFileSync(filename, 'utf8');
  const redirected = content.replace(/(from\s+['"])\.\.\/src\//g, (_m, p1) => `${p1}../dist/`);
  const compiled = ts.transpileModule(redirected, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      skipLibCheck: true,
    },
  }).outputText;
  module._compile(compiled, filename);
};

const defaultTestFiles = [
  path.resolve(__dirname, '../test/security_webhook_signature.test.ts'),
  path.resolve(__dirname, '../test/security_tenant_resolver.test.ts'),
  path.resolve(__dirname, '../test/security_auth.test.ts'),
  path.resolve(__dirname, '../test/security_credential_encryption.test.ts'),
  path.resolve(__dirname, '../test/security_env_validation.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_resilience.test.ts'),
  path.resolve(__dirname, '../test/whatsapp_onboarding.test.ts'),
  path.resolve(__dirname, '../test/whatsapp_phone_number_registration.test.ts'),
  path.resolve(__dirname, '../test/whatsapp_template_sync.test.ts'),
  path.resolve(__dirname, '../test/template_index_migration_safety.test.ts'),
  path.resolve(__dirname, '../test/whatsapp_delivery_status.test.ts'),
  path.resolve(__dirname, '../test/campaign_scheduling.test.ts'),
  path.resolve(__dirname, '../test/whatsapp_account_health.test.ts'),
  path.resolve(__dirname, '../test/whatsapp_template_submission.test.ts'),
  path.resolve(__dirname, '../test/security_remediation_phase3f.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3h.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j1.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j2.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j4.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j6.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j8.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j10.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j12.test.ts'),
  path.resolve(__dirname, '../test/security_webhook_concurrency_phase3j14.test.ts'),
  path.resolve(__dirname, '../test/campaign_reconciliation_invariants.test.ts'),
  path.resolve(__dirname, '../test/compliance.test.ts'),
  path.resolve(__dirname, '../test/responses_and_followup.test.ts'),
  path.resolve(__dirname, '../test/auto_reply.test.ts'),
  path.resolve(__dirname, '../test/analytics_reporting.test.ts'),
  path.resolve(__dirname, '../test/billing_subscription.test.ts'),
  path.resolve(__dirname, '../test/inbox.test.ts'),
  path.resolve(__dirname, '../test/inbox_media.test.ts'),
  path.resolve(__dirname, '../test/chats_package10_recovery.test.ts'),
  path.resolve(__dirname, '../test/phase1_security_regression.test.ts'),
  path.resolve(__dirname, '../test/outbound_blocking_and_eligibility.test.ts'),
];

const testFiles = process.argv.slice(2).length > 0
  ? process.argv.slice(2).map((f) => path.resolve(f))
  : defaultTestFiles;

console.log('======================================================================');
console.log('🛡️  OXIRO PHASE 1 — SECURITY FOUNDATION VERIFICATION (PRECOMPILED DIST)');
console.log('======================================================================');

const test = require('node:test');
const mongoose = require('mongoose');

const suiteResults = new Map();
let testsPassed = 0;
let testsFailed = 0;

test.afterEach((t) => {
  if (t.fullName && t.fullName.includes(' > ')) {
    const suiteName = t.fullName.split(' > ')[0];
    if (!suiteResults.has(suiteName)) {
      suiteResults.set(suiteName, { passed: true, total: 0, failed: 0 });
    }
    const s = suiteResults.get(suiteName);
    s.total++;
    if (t.passed) {
      testsPassed++;
    } else {
      testsFailed++;
      s.failed++;
      s.passed = false;
      if (t.error) {
        console.error(`\n❌ [TEST FAILURE] ${t.fullName || t.name}:`, t.error);
      }
    }
  } else {
    const suiteName = t.name;
    if (!suiteResults.has(suiteName)) {
      suiteResults.set(suiteName, { passed: t.passed, total: 0, failed: t.passed ? 0 : 1 });
      if (!t.passed && t.error) {
        console.error(`\n❌ [SUITE FAILURE] ${t.name}:`, t.error);
      }
    }
  }
});

for (const file of testFiles) {
  console.log(`\n▶ Loading test suite: ${path.basename(file)}`);
  try {
    require(file);
  } catch (loadErr) {
    console.error(`❌ Failed to load test file: ${path.basename(file)}:`, loadErr);
    suiteResults.set(path.basename(file), { passed: false, total: 1, failed: 1 });
    testsFailed++;
    process.exitCode = 1;
  }
}

let summaryPrinted = false;
let globalSuitesFailed = 0;
let globalSuitesPassed = 0;

function printSummary() {
  if (summaryPrinted) return;
  summaryPrinted = true;

  globalSuitesPassed = 0;
  globalSuitesFailed = 0;
  for (const [, res] of suiteResults.entries()) {
    if (res.passed && res.failed === 0) {
      globalSuitesPassed++;
    } else {
      globalSuitesFailed++;
    }
  }

  const totalSuites = suiteResults.size || testFiles.length;
  const totalTests = testsPassed + testsFailed;

  console.log('\n======================================================================');
  console.log('📊 OXIRO DIST REGRESSION TEST SUITE SUMMARY');
  console.log('======================================================================');
  console.log(`Test Files / Suites: ${globalSuitesPassed} passed, ${globalSuitesFailed} failed, ${totalSuites} total`);
  console.log(`Individual Tests:    ${testsPassed} passed, ${testsFailed} failed, ${totalTests} total`);
  console.log('======================================================================');

  if (globalSuitesFailed > 0 || testsFailed > 0) {
    process.exitCode = 1;
  }
}

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => {});
  }
  printSummary();
  setTimeout(() => {
    process.exit(process.exitCode || (globalSuitesFailed > 0 || testsFailed > 0 ? 1 : 0));
  }, 500).unref();
});

process.on('beforeExit', () => {
  printSummary();
  setTimeout(() => {
    process.exit(process.exitCode || (globalSuitesFailed > 0 || testsFailed > 0 ? 1 : 0));
  }, 100).unref();
});



