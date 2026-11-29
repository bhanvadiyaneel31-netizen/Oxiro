import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as XLSX from 'xlsx';
import { Contact } from '../src/models/Contact';
import { GoogleSyncIntegration } from '../src/models/GoogleSyncIntegration';
import { contactImportExportService } from '../src/services/contact/contactImportExport.service';
import { googleContactsSyncService } from '../src/services/contact/googleContactsSync.service';
import {
  importContacts,
  downloadImportTemplate,
  exportContactsCsv,
  importGoogleContactsCsv,
  getGoogleSyncStatus,
  getGoogleAuthUrl,
  disconnectGoogleSync,
} from '../src/controllers/contact.controller';

test('▶ Contact Import, Export & Google Sync Suite', async (suite) => {
  let mongoServer: MongoMemoryServer;
  let tenant1Id: Types.ObjectId;
  let tenant2Id: Types.ObjectId;

  suite.before(async () => {
    process.env.NODE_ENV = 'test';
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    tenant1Id = new Types.ObjectId();
    tenant2Id = new Types.ObjectId();
  });

  suite.after(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  suite.beforeEach(async () => {
    await Contact.deleteMany({});
    await GoogleSyncIntegration.deleteMany({});
  });

  function createMockReqRes(params: {
    query?: any;
    body?: any;
    file?: any;
    tenantId?: Types.ObjectId;
  }) {
    const activeTenant = params.tenantId || tenant1Id;
    const req: any = {
      query: params.query || {},
      body: params.body || {},
      file: params.file,
      tenantId: activeTenant,
      user: {
        tenantId: activeTenant,
        id: new Types.ObjectId(),
      },
    };

    let statusCode = 200;
    let jsonBody: any = null;
    let sentData: any = null;
    const headers: Record<string, string> = {};

    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: any) {
        jsonBody = data;
        return this;
      },
      setHeader(name: string, value: any) {
        headers[name.toLowerCase()] = String(value);
        return this;
      },
      send(data: any) {
        sentData = data;
        return this;
      },
    };

    return {
      req,
      res,
      getStatus: () => statusCode,
      getBody: () => jsonBody,
      getSentData: () => sentData,
      getHeaders: () => headers,
    };
  }

  await suite.test('1. generateTemplate: generates prefilled XLSX and CSV templates', async () => {
    const xlsxTemplate = contactImportExportService.generateTemplate('xlsx');
    assert.ok(xlsxTemplate.buffer.length > 0);
    assert.strictEqual(xlsxTemplate.filename, 'oxiro_contacts_template.xlsx');
    assert.ok(xlsxTemplate.contentType.includes('spreadsheetml'));

    // Parse generated xlsx buffer to verify columns
    const wb = XLSX.read(xlsxTemplate.buffer, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<any>(sheet);
    assert.strictEqual(rows.length, 2);
    assert.ok('Name' in rows[0]);
    assert.ok('Phone' in rows[0]);
    assert.ok('Email' in rows[0]);
    assert.ok('City' in rows[0]);
    assert.ok('Company' in rows[0]);
    assert.ok('Notes' in rows[0]);

    // CSV format
    const csvTemplate = contactImportExportService.generateTemplate('csv');
    assert.ok(csvTemplate.buffer.length > 0);
    assert.strictEqual(csvTemplate.filename, 'oxiro_contacts_template.csv');
    const csvStr = csvTemplate.buffer.toString('utf-8');
    assert.ok(csvStr.includes('Name,Phone,Email,Tags,City,Company,Notes'));
  });

  await suite.test('2. parseImportFile: parses CSV and Excel files with header mapping', async () => {
    const csvData = `Full Name,Mobile Number,Email Address,Labels,City,Organization,Notes,Stage
Alice Wonderland,+91 99887 76655,alice@example.com,"VIP, HighPriority",Bangalore,Wonder Corp,Follow up soon,Demo`;

    const parsed = contactImportExportService.parseImportFile(
      Buffer.from(csvData, 'utf-8'),
      'leads.csv'
    );
    assert.strictEqual(parsed.length, 1);
    assert.strictEqual(parsed[0].name, 'Alice Wonderland');
    assert.strictEqual(parsed[0].phone, '+91 99887 76655');
    assert.strictEqual(parsed[0].email, 'alice@example.com');
    assert.strictEqual(parsed[0].tags, 'VIP, HighPriority');
    assert.strictEqual(parsed[0].city, 'Bangalore');
    assert.strictEqual(parsed[0].company, 'Wonder Corp');
    assert.strictEqual(parsed[0].notes, 'Follow up soon');
    assert.strictEqual(parsed[0].stage, 'Demo');
  });

  await suite.test('3. importContacts: imports valid records, normalizes phone, and prevents intra-file duplicates', async () => {
    const testRows = [
      {
        name: 'Contact One',
        phone: '+91 91234 56789',
        email: 'one@example.com',
        tags: 'VIP, Retail',
        city: 'Mumbai',
        company: 'Retail Corp',
        notes: 'Good prospect',
        stage: 'Client',
      },
      {
        name: 'Contact Two',
        phone: '12025550199',
        email: 'two@example.com',
        tags: ['Wholesale'],
      },
      {
        name: 'Contact Duplicate in File',
        phone: '919123456789', // Same normalized phone as Contact One
      },
      {
        name: 'Invalid Phone Contact',
        phone: '123', // Too short
      },
      {
        name: 'Invalid Email Contact',
        phone: '+91 98888 77777',
        email: 'not-an-email',
      },
    ];

    const summary = await contactImportExportService.importContacts(tenant1Id, testRows, {
      source: 'IMPORT_CRM',
    });

    assert.strictEqual(summary.totalRows, 5);
    assert.strictEqual(summary.importedCount, 2);
    assert.strictEqual(summary.duplicateCount, 1);
    assert.strictEqual(summary.invalidCount, 2);
    assert.strictEqual(summary.errors.length, 3);

    // Verify Contact One was saved with normalized phone and custom fields
    const c1 = await Contact.findOne({ tenantId: tenant1Id, phone: '919123456789' });
    assert.ok(c1);
    assert.strictEqual(c1.name, 'Contact One');
    assert.strictEqual(c1.stage, 'CLIENT');
    assert.deepStrictEqual(c1.tags, ['VIP', 'Retail']);
    assert.strictEqual(c1.customFields?.city, 'Mumbai');
    assert.strictEqual(c1.customFields?.company, 'Retail Corp');
    assert.strictEqual(c1.customFields?.notes, 'Good prospect');
    assert.strictEqual(c1.consent?.source, 'IMPORT_CRM');
    assert.strictEqual(c1.marketingConsent, false);
    assert.strictEqual(c1.optedOut, false);
  });

  await suite.test('4. importContacts: detects workspace duplicates without overwriting or failing batch', async () => {
    // Seed existing contact in tenant1
    await Contact.create({
      tenantId: tenant1Id,
      name: 'Existing Lead',
      phone: '919876543210',
      optedOut: true,
      stage: 'CONTACTED',
    });

    const newRows = [
      {
        name: 'Attempt Overwrite',
        phone: '+91 (98765) 43210', // duplicate
      },
      {
        name: 'Fresh New Lead',
        phone: '+91 98765 00000',
      },
    ];

    const summary = await contactImportExportService.importContacts(tenant1Id, newRows);
    assert.strictEqual(summary.importedCount, 1);
    assert.strictEqual(summary.duplicateCount, 1);

    // Verify existing contact was untouched and optedOut preserved
    const existing = await Contact.findOne({ tenantId: tenant1Id, phone: '919876543210' });
    assert.ok(existing);
    assert.strictEqual(existing.name, 'Existing Lead');
    assert.strictEqual(existing.optedOut, true);
  });

  await suite.test('5. tenant isolation: contacts imported in tenant1 are isolated from tenant2', async () => {
    // Import same phone number in both tenant1 and tenant2
    const row = [{ name: 'Shared Phone User', phone: '+91 95555 44444' }];

    const summary1 = await contactImportExportService.importContacts(tenant1Id, row);
    assert.strictEqual(summary1.importedCount, 1);

    const summary2 = await contactImportExportService.importContacts(tenant2Id, row);
    assert.strictEqual(summary2.importedCount, 1);

    const count1 = await Contact.countDocuments({ tenantId: tenant1Id });
    const count2 = await Contact.countDocuments({ tenantId: tenant2Id });
    assert.strictEqual(count1, 1);
    assert.strictEqual(count2, 1);
  });

  await suite.test('6. exportContactsCsv: filters, sanitizes formula injection, and respects selection', async () => {
    await Contact.create([
      {
        tenantId: tenant1Id,
        name: '=cmd|’ /C calc’!A0', // Potential DDE formula injection
        phone: '919111122222',
        email: 'calc@example.com',
        stage: 'NEW_LEAD',
        tags: ['TagA'],
        customFields: { city: 'Pune' },
      },
      {
        tenantId: tenant1Id,
        name: 'Bob Safe',
        phone: '919222233333',
        stage: 'CLIENT',
        tags: ['TagB'],
      },
      {
        tenantId: tenant2Id, // Should not be in tenant1 export!
        name: 'Tenant 2 Person',
        phone: '919999999999',
      },
    ]);

    // Export all tenant1 contacts
    const exportAll = await contactImportExportService.exportContactsCsv(tenant1Id, {});
    assert.strictEqual(exportAll.count, 2);
    assert.ok(!exportAll.csv.includes('Tenant 2 Person'));
    // Verify formula injection sanitized with leading quote
    assert.ok(exportAll.csv.includes(`"'=cmd|’ /C calc’!A0"`));

    // Export with filter (stage: CLIENT)
    const exportFiltered = await contactImportExportService.exportContactsCsv(tenant1Id, {
      stage: 'CLIENT',
    });
    assert.strictEqual(exportFiltered.count, 1);
    assert.ok(exportFiltered.csv.includes('Bob Safe'));
    assert.ok(!exportFiltered.csv.includes('calc@example.com'));
  });

  await suite.test('7. Google Contacts CSV: parses and imports Google export format', async () => {
    const googleCsv = `Name,Given Name,Family Name,Group Membership,Phone 1 - Type,Phone 1 - Value,E-mail 1 - Type,E-mail 1 - Value,Address 1 - City,Organization 1 - Name,Notes
Dr. Gregory House,Gregory,House,* myContacts ::: Doctors ::: VIP,Mobile,+1 (212) 555-0199,Work,house@princeton.edu,Princeton,Princeton Plainsboro,Diagnostic department head`;

    const summary = await googleContactsSyncService.importGoogleContactsCsv(
      tenant1Id,
      googleCsv
    );
    assert.strictEqual(summary.importedCount, 1);

    const c = await Contact.findOne({ tenantId: tenant1Id, phone: '12125550199' });
    assert.ok(c);
    assert.strictEqual(c.name, 'Dr. Gregory House');
    assert.strictEqual(c.email, 'house@princeton.edu');
    assert.deepStrictEqual(c.tags, ['Doctors', 'VIP']);
    assert.strictEqual(c.customFields?.city, 'Princeton');
    assert.strictEqual(c.customFields?.company, 'Princeton Plainsboro');
    assert.strictEqual(c.customFields?.notes, 'Diagnostic department head');

    // Integration status updated
    const status = await googleContactsSyncService.getStatus(tenant1Id);
    assert.strictEqual(status.connected, true);
    assert.strictEqual(status.syncedContactsCount, 1);
  });

  await suite.test('8. HTTP Controllers: import, template, export, google status, disconnect endpoints work', async () => {
    // A. Download Template
    const tplMock = createMockReqRes({ query: { format: 'xlsx' } });
    await downloadImportTemplate(tplMock.req, tplMock.res);
    assert.strictEqual(tplMock.getStatus(), 200);
    assert.ok(tplMock.getHeaders()['content-type'].includes('spreadsheetml'));
    assert.ok(tplMock.getSentData() instanceof Buffer);

    // B. Import CSV via controller
    const csvContent = 'Name,Phone,Email\nCharlie Brown,+919444455555,charlie@peanuts.com\n';
    const importMock = createMockReqRes({
      file: {
        originalname: 'peanuts.csv',
        buffer: Buffer.from(csvContent, 'utf-8'),
      },
    });
    await importContacts(importMock.req, importMock.res);
    assert.strictEqual(importMock.getStatus(), 200);
    const importRes = importMock.getBody();
    assert.strictEqual(importRes.success, true);
    assert.strictEqual(importRes.summary.importedCount, 1);

    // C. Export CSV via controller
    const exportMock = createMockReqRes({ query: { search: 'Charlie' } });
    await exportContactsCsv(exportMock.req, exportMock.res);
    assert.strictEqual(exportMock.getStatus(), 200);
    assert.ok(exportMock.getHeaders()['content-type'].includes('text/csv'));
    assert.ok(exportMock.getSentData().includes('Charlie Brown'));

    // D. Google Status & Auth URL
    const statusMock = createMockReqRes({});
    await getGoogleSyncStatus(statusMock.req, statusMock.res);
    assert.strictEqual(statusMock.getStatus(), 200);

    const authMock = createMockReqRes({});
    await getGoogleAuthUrl(authMock.req, authMock.res);
    assert.strictEqual(authMock.getStatus(), 200);

    // E. Disconnect Google
    const dcMock = createMockReqRes({});
    await disconnectGoogleSync(dcMock.req, dcMock.res);
    assert.strictEqual(dcMock.getStatus(), 200);
    assert.strictEqual(dcMock.getBody().success, true);
  });
});
