const ts = require('typescript');
const fs = require('fs');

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

const { Types } = require('mongoose');
const { createJwt } = require('../src/utils/crypto');
const { authenticate } = require('../src/middleware/auth.middleware');
const { User } = require('../src/models/User');
const { Tenant } = require('../src/models/Tenant');

const secret = 'test_secret_for_diagnosis_32_bytes!';
process.env.JWT_SECRET = secret;

const userAId = new Types.ObjectId();
const tenantAId = new Types.ObjectId();

User.findById = async (id) => {
  console.log('STUB User.findById called with:', id);
  return {
    _id: userAId,
    tenantId: tenantAId,
    role: 'AGENT',
    email: 'agent@test.com',
    status: 'ACTIVE',
  };
};

Tenant.findById = async (id) => {
  console.log('STUB Tenant.findById called with:', id);
  return {
    _id: tenantAId,
    name: 'Tenant Test',
    status: 'ACTIVE',
  };
};

const token = createJwt(
  { userId: userAId.toString(), tenantId: tenantAId.toString(), role: 'AGENT' },
  secret,
  3600
);

const req = {
  headers: { authorization: `Bearer ${token}` },
};

const res = {
  status(code) { console.log('res.status:', code); return this; },
  json(body) { console.log('res.json:', body); return this; },
};

console.log('Calling authenticate...');
authenticate(req, res, () => {
  console.log('SUCCESS: next() called! req.user:', req.user, 'req.tenantId:', req.tenantId);
  process.exit(0);
}).catch(err => {
  console.error('authenticate error:', err);
  process.exit(1);
});
