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
];

const testFiles = process.argv.slice(2).length > 0
  ? process.argv.slice(2).map((f) => path.resolve(f))
  : defaultTestFiles;

console.log('======================================================================');
console.log('🛡️  OXIRO PHASE 1 — SECURITY FOUNDATION VERIFICATION (PRECOMPILED DIST)');
console.log('======================================================================');

const test = require('node:test');
const mongoose = require('mongoose');

for (const file of testFiles) {
  console.log(`\n▶ Loading test suite: ${path.basename(file)}`);
  require(file);
}

test.after(async () => {
  if (mongoose.connection && mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  setTimeout(() => {
    process.exit(process.exitCode || 0);
  }, 200).unref();
});

