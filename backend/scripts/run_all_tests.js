/**
 * ============================================================================
 * CONSOLIDATED TEST RUNNER FOR OXIRO PHASE 1 VERIFICATION
 * ============================================================================
 * Executes:
 * 1. Security Unit Test Suite (45 assertions)
 * 2. All 10 Legacy Business Integration Suites (isolated via MongoMemoryServer)
 * Exits with status 0 if all suites succeed, or status 1 if any fails.
 * ============================================================================
 */

const { spawnSync } = require('child_process');
const path = require('path');

const INTEGRATION_SUITES = [
  'test_orders.ts',
  'test_segment_engine.ts',
  'test_customer_360.ts',
  'test_team_inbox.ts',
  'test_campaign_engine.ts',
  'test_opt_out_compliance.ts',
  'test_re_opt_in_compliance.ts',
  'test_outbound_eligibility.ts',
  'test_outbound_queue.ts',
  'test_rate_limit_compliance.ts',
];

console.log('======================================================================');
console.log('🧪 OXIRO CONSOLIDATED VERIFICATION TEST RUNNER');
console.log('======================================================================\n');

// 1. Run Security Tests
console.log('▶ [1/2] Running Security Foundation Unit Tests...');
const securityResult = spawnSync(process.execPath, [path.resolve(__dirname, 'run_dist_tests.js')], {
  stdio: 'inherit',
  cwd: path.resolve(__dirname, '..'),
});

if (securityResult.status !== 0) {
  console.error('\n❌ Security tests failed.');
  process.exit(1);
}
console.log('✅ Security Foundation Unit Tests Passed.\n');

// 2. Run Integration Suites
console.log('▶ [2/2] Running 10 Business Integration Suites...');
const summary = [];
let allPassed = true;

for (let i = 0; i < INTEGRATION_SUITES.length; i++) {
  const suite = INTEGRATION_SUITES[i];
  console.log(`\n----------------------------------------------------------------------`);
  console.log(`[${i + 1}/${INTEGRATION_SUITES.length}] Running Suite: ${suite}`);
  console.log(`----------------------------------------------------------------------`);

  const start = Date.now();
  const runResult = spawnSync(
    process.execPath,
    [path.resolve(__dirname, 'run_integration_suite.js'), suite],
    {
      stdio: 'inherit',
      cwd: path.resolve(__dirname, '..'),
    }
  );
  const duration = ((Date.now() - start) / 1000).toFixed(1);

  if (runResult.status === 0) {
    summary.push({ suite, status: 'PASS', duration: `${duration}s` });
  } else {
    allPassed = false;
    summary.push({ suite, status: 'FAIL', duration: `${duration}s` });
  }
}

console.log('\n======================================================================');
console.log('📊 CONSOLIDATED TEST SUMMARY');
console.log('======================================================================');
console.table(summary);

if (!allPassed) {
  console.error('\n❌ One or more integration suites failed.');
  process.exit(1);
}

console.log('\n🎉 ALL SECURITY AND INTEGRATION TEST SUITES PASSED SUCCESSFULLY!');
process.exit(0);
