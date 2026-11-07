import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import {
  Tenant,
  User,
  Template,
  TemplateMediaAsset,
  WhatsAppAccount,
  canonicalizeTemplateComponents,
} from '../src/models';

import { templateValidationService } from '../src/services/templates/templateValidation.service';
import { templateSubmissionService } from '../src/services/templates/templateSubmission.service';
import { whatsappCloudApiService } from '../src/services/whatsapp/whatsappCloudApi.service';
import { createTemplate, updateTemplate } from '../src/controllers/template.controller';
import { closeRedis } from '../src/config/redis';

function createMockContext(options: {
  tenantId?: string;
  role?: string;
  userId?: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: any;
}) {
  const req: any = {
    tenantId: options.tenantId,
    user: {
      _id: options.userId ? new Types.ObjectId(options.userId) : new Types.ObjectId(),
      role: options.role || 'ADMIN',
    },
    params: options.params || {},
    query: options.query || {},
    body: options.body || {},
  };

  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      return this;
    },
  };

  return { req, res };
}

test('▶ PHONE_NUMBER Template Button Validation & Meta Payload Suite', async (suite) => {
  let mongod: MongoMemoryServer;
  let tenantAId: Types.ObjectId;
  let tenantBId: Types.ObjectId;
  let adminUserAId: Types.ObjectId;
  let wabaAId: string;
  let waAccountA: any;

  const mockMetaCreations: any[] = [];
  const origCreateTemplate = whatsappCloudApiService.createMessageTemplate;

  suite.before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());

    whatsappCloudApiService.createMessageTemplate = async (params: any) => {
      mockMetaCreations.push(params);
      return {
        id: `meta_tpl_${Date.now()}`,
        status: 'PENDING',
        category: params.category,
      };
    };

    tenantAId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantAId,
      name: 'Tenant A',
      slug: 'tenant-a',
    });

    tenantBId = new Types.ObjectId();
    await Tenant.create({
      _id: tenantBId,
      name: 'Tenant B',
      slug: 'tenant-b',
    });

    adminUserAId = new Types.ObjectId();
    await User.create({
      _id: adminUserAId,
      email: 'admin@tenant-a.com',
      passwordHash: 'hashed123',
      name: 'Admin A',
      displayName: 'Admin A',
      role: 'ADMIN',
      tenantId: tenantAId,
    });

    wabaAId = 'waba_phone_test_123';
    waAccountA = await WhatsAppAccount.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'Phone Test WABA',
      phoneNumberId: 'phone_id_phone_test_123',
      displayPhoneNumber: '+15550001234',
      accessToken: 'EAAG_mock_token_phone_test',
      status: 'CONNECTED',
    });
  });

  suite.after(async () => {
    whatsappCloudApiService.createMessageTemplate = origCreateTemplate;
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
    await closeRedis();
  });

  await suite.test('1. Valid E.164 numbers (India +91, US +1, UK +44) pass backend validation', () => {
    const testCases = [
      { phone: '+919426722427', label: 'India' },
      { phone: '+15551234567', label: 'US' },
      { phone: '+447911123456', label: 'UK' },
    ];

    for (const tc of testCases) {
      const res = templateValidationService.validateTemplatePayload({
        name: 'test_phone_valid',
        category: 'UTILITY',
        language: 'en_US',
        components: [
          { type: 'BODY', text: 'Hello there' },
          {
            type: 'BUTTONS',
            buttons: [
              {
                type: 'PHONE_NUMBER',
                text: 'Call Us',
                phone_number: tc.phone,
              },
            ],
          },
        ],
      });

      assert.strictEqual(res.valid, true, `Expected ${tc.label} (${tc.phone}) to be valid: ${res.errors.join('; ')}`);
      assert.strictEqual(res.errors.length, 0);
    }
  });

  await suite.test('2. Missing country calling code produces actionable field-level validation message', () => {
    const res = templateValidationService.validateTemplatePayload({
      name: 'test_phone_missing_code',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Hello there' },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'PHONE_NUMBER',
              text: 'contact',
              phone_number: '9426722427',
            },
          ],
        },
      ],
    });

    assert.strictEqual(res.valid, false);
    assert.strictEqual(res.errors.length, 1);
    assert.match(
      res.errors[0],
      /missing an international country calling code.*Enter the full phone number with country code starting with '\+', such as \+919426722427/i
    );
  });

  await suite.test('3. Malformed numbers, characters, and invalid lengths are rejected', () => {
    const invalidNumbers = [
      { num: '', errPattern: /requires a phone number/i },
      { num: '+0123456789', errPattern: /invalid country code starting with 0/i },
      { num: '+91abc123456', errPattern: /contains invalid characters/i },
      { num: '+91', errPattern: /invalid length/i }, // < 7 digits
      { num: '+123456789012345678', errPattern: /invalid length/i }, // > 15 digits
    ];

    for (const item of invalidNumbers) {
      const res = templateValidationService.validateTemplatePayload({
        name: 'test_phone_invalid',
        category: 'UTILITY',
        language: 'en_US',
        components: [
          { type: 'BODY', text: 'Hello there' },
          {
            type: 'BUTTONS',
            buttons: [
              {
                type: 'PHONE_NUMBER',
                text: 'Call',
                phone_number: item.num,
              },
            ],
          },
        ],
      });

      assert.strictEqual(res.valid, false, `Expected ${item.num} to fail validation`);
      assert.ok(
        res.errors.some((e) => item.errPattern.test(e)),
        `Expected error matching ${item.errPattern}, got: ${res.errors.join('; ')}`
      );
    }
  });

  await suite.test('4. Safe formatting normalization strips spaces, dashes, parentheses, and dots', () => {
    const components: any = [
      {
        type: 'BUTTONS',
        buttons: [
          {
            type: 'PHONE_NUMBER',
            text: 'Call Us',
            phone_number: '+91 (942) 672-2427',
          },
        ],
      },
    ];

    const canonicalized = canonicalizeTemplateComponents(components);
    assert.strictEqual(canonicalized[0].buttons[0].phone_number, '+919426722427');

    const res = templateValidationService.validateTemplatePayload({
      name: 'test_normalization',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Hello' },
        ...canonicalized,
      ],
    });

    assert.strictEqual(res.valid, true);
  });

  await suite.test('5. Backward compatibility: accepts legacy phoneNumber property and normalizes to phone_number', () => {
    const components: any = [
      {
        type: 'BUTTONS',
        buttons: [
          {
            type: 'PHONE_NUMBER',
            text: 'contact',
            phoneNumber: '+91 94267 22427',
          },
        ],
      },
    ];

    const canonicalized = canonicalizeTemplateComponents(components);
    assert.strictEqual(canonicalized[0].buttons[0].phone_number, '+919426722427');
    assert.strictEqual(canonicalized[0].buttons[0].phoneNumber, undefined);

    const res = templateValidationService.validateTemplatePayload({
      name: 'test_legacy_prop',
      category: 'UTILITY',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Hello' },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'PHONE_NUMBER',
              text: 'contact',
              phoneNumber: '+919426722427',
            },
          ],
        },
      ],
    });

    assert.strictEqual(res.valid, true);
  });

  await suite.test('6. Save and reopen draft preserves phone_number via controller', async () => {
    const { req: createReq, res: createRes } = createMockContext({
      tenantId: tenantAId.toString(),
      role: 'ADMIN',
      body: {
        name: 'draft_with_phone',
        category: 'UTILITY',
        language: 'en_US',
        components: [
          { type: 'BODY', text: 'Welcome to our store' },
          {
            type: 'BUTTONS',
            buttons: [
              {
                type: 'PHONE_NUMBER',
                text: 'Call Helpdesk',
                phone_number: '+919426722427',
              },
            ],
          },
        ],
      },
    });

    await createTemplate(createReq, createRes);
    assert.strictEqual(createRes.statusCode, 201);
    const savedTemplateId = createRes.body.template._id;

    // Verify stored representation in DB
    const stored = await Template.findById(savedTemplateId);
    assert.ok(stored);
    const buttonsComp = stored.components.find((c) => c.type === 'BUTTONS');
    assert.ok(buttonsComp);
    assert.strictEqual(buttonsComp.buttons[0].phone_number, '+919426722427');
    assert.strictEqual(buttonsComp.buttons[0].phoneNumber, undefined);

    // Update draft with formatted phone
    const { req: updateReq, res: updateRes } = createMockContext({
      tenantId: tenantAId.toString(),
      params: { id: savedTemplateId.toString() },
      body: {
        components: [
          { type: 'BODY', text: 'Updated welcome message' },
          {
            type: 'BUTTONS',
            buttons: [
              {
                type: 'PHONE_NUMBER',
                text: 'Call Sales',
                phone_number: '+1 555-123-4567',
              },
            ],
          },
        ],
      },
    });

    await updateTemplate(updateReq, updateRes);
    assert.strictEqual(updateRes.statusCode, 200);

    const reloaded = await Template.findById(savedTemplateId);
    assert.ok(reloaded);
    const updatedButtonsComp = reloaded.components.find((c) => c.type === 'BUTTONS');
    assert.strictEqual(updatedButtonsComp.buttons[0].text, 'Call Sales');
    assert.strictEqual(updatedButtonsComp.buttons[0].phone_number, '+15551234567');
  });

  await suite.test('7. Meta payload generation emits BUTTONS with phone_number, preserving BODY variables & IMAGE header', async () => {
    mockMetaCreations.length = 0;

    const template = await Template.create({
      tenantId: tenantAId,
      name: 'full_featured_welcome',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      wabaId: wabaAId,
      components: [
        {
          type: 'HEADER',
          format: 'IMAGE',
          example: {
            header_handle: ['https://example.com/header.jpg'],
          },
        },
        {
          type: 'BODY',
          text: 'Hello {{1}}, your order {{2}} is confirmed.',
          example: {
            body_text: [['John Doe', 'ORD-999']],
          },
        },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'PHONE_NUMBER',
              text: 'contact',
              phone_number: '+919426722427',
            },
            {
              type: 'URL',
              text: 'Track Order',
              url: 'https://example.com/orders',
            },
          ],
        },
      ],
      variableCount: 2,
    });

    const submitRes = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId.toString(),
      templateId: template._id.toString(),
      wabaId: wabaAId,
    });

    assert.strictEqual(submitRes.success, true);
    assert.strictEqual(mockMetaCreations.length, 1);

    const metaPayload = mockMetaCreations[0];
    assert.strictEqual(metaPayload.name, 'full_featured_welcome');
    assert.strictEqual(metaPayload.category, 'UTILITY');

    // Header component preserved
    const headerComp = metaPayload.components.find((c: any) => c.type === 'HEADER');
    assert.ok(headerComp);
    assert.strictEqual(headerComp.format, 'IMAGE');
    assert.deepStrictEqual(headerComp.example.header_handle, ['https://example.com/header.jpg']);

    // Body component preserved with example.body_text
    const bodyComp = metaPayload.components.find((c: any) => c.type === 'BODY');
    assert.ok(bodyComp);
    assert.deepStrictEqual(bodyComp.example.body_text, [['John Doe', 'ORD-999']]);

    // Buttons component contains phone_number, not phoneNumber
    const buttonsComp = metaPayload.components.find((c: any) => c.type === 'BUTTONS');
    assert.ok(buttonsComp);
    assert.strictEqual(buttonsComp.buttons.length, 2);

    const phoneBtn = buttonsComp.buttons[0];
    assert.strictEqual(phoneBtn.type, 'PHONE_NUMBER');
    assert.strictEqual(phoneBtn.text, 'contact');
    assert.strictEqual(phoneBtn.phone_number, '+919426722427');
    assert.strictEqual(phoneBtn.phoneNumber, undefined);

    const urlBtn = buttonsComp.buttons[1];
    assert.strictEqual(urlBtn.type, 'URL');
    assert.strictEqual(urlBtn.text, 'Track Order');
    assert.strictEqual(urlBtn.url, 'https://example.com/orders');
  });

  await suite.test('8. Regression check: URL and QUICK_REPLY buttons do not trigger phone validation', () => {
    const res = templateValidationService.validateTemplatePayload({
      name: 'url_and_quick_reply_test',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Check out our deals!' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Interested' },
            { type: 'URL', text: 'Visit Website', url: 'https://oxiro.example.com' },
          ],
        },
      ],
    });

    assert.strictEqual(res.valid, true);
    assert.strictEqual(res.errors.length, 0);
  });

  await suite.test('9. Invalid payload is rejected before any Meta API request', async () => {
    mockMetaCreations.length = 0;

    const invalidTemplate = await Template.create({
      tenantId: tenantAId,
      name: 'invalid_phone_template',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      wabaId: wabaAId,
      components: [
        { type: 'BODY', text: 'Hello' },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'PHONE_NUMBER',
              text: 'Call',
              phone_number: '9426722427', // missing country code
            },
          ],
        },
      ],
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: invalidTemplate._id.toString(),
          wabaId: wabaAId,
        });
      },
      (err: any) => {
        assert.match(err.message, /Template validation failed.*missing an international country calling code/i);
        return true;
      }
    );

    // Ensure Meta API was NEVER called
    assert.strictEqual(mockMetaCreations.length, 0);
  });

  await suite.test('10. Multi-tenancy isolation: Tenant B cannot submit or update Tenant A template', async () => {
    const templateA = await Template.create({
      tenantId: tenantAId,
      name: 'tenant_a_secure_tpl',
      language: 'en_US',
      category: 'UTILITY',
      status: 'DRAFT',
      components: [{ type: 'BODY', text: 'Secret message' }],
    });

    // Tenant B tries to update Template A
    const { req: updateReq, res: updateRes } = createMockContext({
      tenantId: tenantBId.toString(),
      params: { id: templateA._id.toString() },
      body: { name: 'hacked_name' },
    });

    await updateTemplate(updateReq, updateRes);
    assert.strictEqual(updateRes.statusCode, 404);

    // Tenant B tries to submit Template A
    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantBId.toString(),
          templateId: templateA._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.code, 'TEMPLATE_NOT_FOUND');
        return true;
      }
    );
  });
});
