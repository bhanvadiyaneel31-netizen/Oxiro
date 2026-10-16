/**
 * ============================================================================
 * ISOLATED INTEGRATION TEST RUNNER HARNESS
 * ============================================================================
 * Spawns an in-memory MongoDB instance (MongoMemoryServer), configures the
 * test environment variables, boots test HTTP server if needed, provides
 * authentic HMAC/JWT credentials for HTTP suites, and executes legacy
 * integration suites deterministically without requiring host MongoDB or Docker.
 * ============================================================================
 */

const fs = require('fs');
try {
  fs.closeSync(0);
} catch (_) {}

const { MongoMemoryServer } = require('mongodb-memory-server');
const path = require('path');
const ts = require('typescript');
const crypto = require('crypto');

const HTTP_SUITES = [
  'test_opt_out_compliance.ts',
  'test_re_opt_in_compliance.ts',
  'test_outbound_eligibility.ts',
  'test_outbound_queue.ts',
  'test_rate_limit_compliance.ts',
];

async function main() {
  const suiteName = process.argv[2];
  if (!suiteName) {
    console.error('Usage: node scripts/run_integration_suite.js <suite_filename>');
    process.exit(1);
  }

  const suitePath = path.resolve(__dirname, '..', suiteName);
  if (!fs.existsSync(suitePath)) {
    console.error(`Suite file not found: ${suitePath}`);
    process.exit(1);
  }

  console.log(`[HARNESS] Starting isolated MongoMemoryServer for ${suiteName}...`);
  const mongod = await MongoMemoryServer.create();
  const mongoUri = mongod.getUri();
  console.log(`[HARNESS] MongoMemoryServer running at: ${mongoUri}`);

  process.env.MONGODB_URI = mongoUri;
  process.env.NODE_ENV = 'test';
  process.env.OXIRO_OUTBOUND_QUEUE_NAME = 'oxiro-outbound-test';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret_phase1_verification_key';
  process.env.META_APP_SECRET = process.env.META_APP_SECRET || 'test_meta_app_secret_phase1_verification_key';
  process.env.WHATSAPP_MOCK_OUTBOUND = 'true';
  process.env.PORT = '5001';

  // Hook TypeScript for suite file; redirects ./src/ to ./dist/
  require.extensions['.ts'] = function (module, filename) {
    const content = fs.readFileSync(filename, 'utf8');
    const redirected = content.replace(/(from\s+['"])\.\/src\//g, (_m, p1) => `${p1}./dist/`);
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

  let httpServer = null;

  // Intercept process.exit to cleanly stop mongod and http server before exiting
  const originalExit = process.exit;
  let isExiting = false;
  process.exit = function (code) {
    if (isExiting) return;
    isExiting = true;
    if (httpServer) {
      try { httpServer.close(); } catch (_) {}
    }
    mongod.stop().then(() => {
      console.log('[HARNESS] MongoMemoryServer stopped cleanly.');
      originalExit.call(process, code);
    }).catch(() => {
      originalExit.call(process, code);
    });
  };

  // Wrap connectDatabase and disconnectDatabase from dist, as well as mongoose.disconnect
  const dbModule = require(path.resolve(__dirname, '../dist/config/database.js'));
  const originalConnect = dbModule.connectDatabase;
  dbModule.connectDatabase = async function () {
    await originalConnect();
    const mongoose = require('mongoose');
    try {
      await mongoose.syncIndexes();
    } catch (_) {}
  };

  const doCleanupAndExit = async (code = 0) => {
    if (isExiting) return;
    isExiting = true;
    console.log('[HARNESS] Teardown triggered. Cleaning up resources...');
    if (httpServer) {
      try { httpServer.close(); } catch (_) {}
    }
    const mongoose = require('mongoose');
    try {
      if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
      }
    } catch (_) {}
    try {
      await mongod.stop();
    } catch (_) {}
    try {
      const { Queue } = require('bullmq');
      const { getBullMQRedisConfig } = require(path.resolve(__dirname, '../dist/config/redis.js'));
      const testQueue = new Queue('oxiro-outbound-test', { connection: getBullMQRedisConfig() });
      await testQueue.obliterate({ force: true });
      await testQueue.close();
    } catch (_) {}
    console.log(`[HARNESS] ✅ Suite ${suiteName} completed cleanly.`);
    originalExit.call(process, code);
  };

  const originalDisconnect = dbModule.disconnectDatabase;
  dbModule.disconnectDatabase = async function () {
    await originalDisconnect();
    await doCleanupAndExit(0);
  };

  const mongoose = require('mongoose');
  const origMongooseDisconnect = mongoose.disconnect.bind(mongoose);
  mongoose.disconnect = async function () {
    try {
      await origMongooseDisconnect();
    } catch (_) {}
    await doCleanupAndExit(0);
  };

  // If this suite interacts with the HTTP API, start Express server & intercept fetch
  const isHttpSuite = HTTP_SUITES.includes(suiteName);
  if (isHttpSuite) {
    console.log(`[HARNESS] Suite ${suiteName} requires HTTP server. Starting Express on port 5001...`);
    const { app } = require(path.resolve(__dirname, '../dist/server.js'));
    const { createJwt } = require(path.resolve(__dirname, '../dist/utils/crypto.js'));

    let testPort = 5001;
    await new Promise((resolve) => {
      httpServer = app.listen(0, () => {
        testPort = httpServer.address().port;
        console.log(`[HARNESS] Test Express HTTP server listening on port ${testPort} (mapped from 5001)`);
        resolve();
      });
    });

    // Provide authentic HMAC signatures and JWT tokens for test requests
    const originalFetch = global.fetch;
    global.fetch = async function (url, options = {}) {
      let urlStr = String(url);
      if (urlStr.startsWith('http://localhost:5001') || urlStr.startsWith('http://127.0.0.1:5001')) {
        urlStr = urlStr
          .replace('http://localhost:5001', `http://localhost:${testPort}`)
          .replace('http://127.0.0.1:5001', `http://localhost:${testPort}`);
        options.headers = options.headers || {};

        // 1. Webhook endpoint: attach authentic Meta HMAC-SHA256 signature
        if (urlStr.includes('/webhooks/whatsapp') && options.body) {
          const bodyPayload = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
          const hmac = crypto
            .createHmac('sha256', process.env.META_APP_SECRET)
            .update(bodyPayload)
            .digest('hex');
          options.headers['x-hub-signature-256'] = `sha256=${hmac}`;
        }

        // 2. Protected API endpoints: attach authentic JWT Bearer token
        if (urlStr.includes('/api/') && !options.headers['authorization'] && !options.headers['Authorization']) {
          let targetTenantId = null;
          if (options.body) {
            try {
              const parsed = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
              if (parsed.tenantId) targetTenantId = parsed.tenantId;
            } catch (_) {}
          }

          const { Tenant } = require(path.resolve(__dirname, '../dist/models/Tenant.js'));
          const { User } = require(path.resolve(__dirname, '../dist/models/User.js'));

          if (!targetTenantId) {
            const t = await Tenant.findOne();
            if (t) targetTenantId = t._id.toString();
          }

          if (targetTenantId) {
            let u = await User.findOne({ tenantId: targetTenantId });
            if (!u) {
              u = await User.create({
                tenantId: targetTenantId,
                email: `test_admin_${targetTenantId}@test.local`,
                displayName: 'Test Admin',
                role: 'ADMIN',
                status: 'ACTIVE',
              });
            }
            const token = createJwt(
              { userId: u._id.toString(), tenantId: targetTenantId.toString(), role: 'ADMIN' },
              process.env.JWT_SECRET,
              86400
            );
            options.headers['authorization'] = `Bearer ${token}`;
          }
        }
      }

      return originalFetch(urlStr, options);
    };
  }

  // Execute suite
  console.log(`[HARNESS] Requiring suite: ${suiteName}...`);
  try {
    require(suitePath);
  } catch (err) {
    console.error('[HARNESS] Error loading suite:', err);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[HARNESS] Fatal startup error:', err);
  process.exit(1);
});
