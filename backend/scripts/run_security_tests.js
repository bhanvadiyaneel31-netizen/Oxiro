/**
 * ============================================================================
 * SECURITY TEST RUNNER FOR PHASE 1 FOUNDATION
 * ============================================================================
 * Executes security test suites with in-memory TypeScript compilation and
 * detailed assertion reporting without requiring external services.
 * ============================================================================
 */

const fs = require('fs');
const ts = require('typescript');
const path = require('path');

try {
  fs.closeSync(0);
} catch (_) {}

// Hook TypeScript compiler for fast on-the-fly compilation of test & source files
require.extensions['.ts'] = function (module, filename) {
  const content = fs.readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(content, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      skipLibCheck: true,
    },
  }).outputText;
  module._compile(compiled, filename);
};

const testFiles = [
  path.resolve(__dirname, '../test/security_webhook_signature.test.ts'),
  path.resolve(__dirname, '../test/security_auth.test.ts'),
  path.resolve(__dirname, '../test/security_tenant_resolver.test.ts'),
];

console.log('======================================================================');
console.log('🛡️  OXIRO PHASE 1 — SECURITY FOUNDATION TEST RUNNER');
console.log('======================================================================');

for (const file of testFiles) {
  console.log(`\n▶ Loading test suite: ${path.basename(file)}`);
  require(file);
}
