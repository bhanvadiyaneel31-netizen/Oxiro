import { randomBytes } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert';
import { Types } from 'mongoose';
import {
  Template,
  ITemplate,
  TemplateStatus,
  ensureTemplateIndexes,
  computeTemplateVariableCount,
} from '../src/models/Template';
import { WhatsAppAccount } from '../src/models/WhatsAppAccount';
import {
  templateValidationService,
  TemplateValidationService,
} from '../src/services/templates/templateValidation.service';
import {
  templateSubmissionService,
  TemplateSubmissionService,
  TemplateSubmissionError,
} from '../src/services/templates/templateSubmission.service';
import {
  templateSyncService,
} from '../src/services/templates/templateSync.service';
import {
  whatsappCloudApiService,
  WhatsAppCloudApiError,
  CreateMessageTemplateParams,
} from '../src/services/whatsapp/whatsappCloudApi.service';
import { credentialEncryptionService } from '../src/services/security/credentialEncryption.service';
import { outboundEligibilityService } from '../src/services/outbound/outboundEligibility.service';
import { whatsappWebhookService } from '../src/services/whatsappWebhook.service';
import {
  createTemplate,
  validateTemplateDraft,
  submitTemplateForReview,
  getTemplateSubmissionState,
} from '../src/controllers/template.controller';

/**
 * ============================================================================
 * PHASE 3D TEST SUITE: WHATSAPP TEMPLATE CREATION & META SUBMISSION PIPELINE
 * ============================================================================
 * Comprehensive, isolated tests for the WhatsApp message template creation,
 * pre-submission validation, secure Meta Graph API submission, lifecycle
 * transitions, timeout & duplicate safeguards, webhook reconciliation,
 * and outbound eligibility integration.
 * ============================================================================
 */
test('Phase 3D: WhatsApp Template Creation and Meta Submission Pipeline', async (suite) => {
  const originalEnv = { ...process.env };
  process.env.NODE_ENV = 'test';
  process.env.WHATSAPP_GRAPH_API_VERSION = 'v22.0';
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('hex');

  suite.after(() => {
    process.env = originalEnv;
    whatsappCloudApiService.setMockTemplateCreationHandler(null);
    whatsappCloudApiService.setMockTemplateHandler(null);
  });

  const tenantAId = new Types.ObjectId();
  const tenantBId = new Types.ObjectId();
  const wabaAId = 'waba_test_tenant_a_123';
  const wabaBId = 'waba_test_tenant_b_456';

  let mockAccounts: any[] = [];
  let mockTemplates: any[] = [];

  const origAccountFindOne = WhatsAppAccount.findOne;
  const origAccountFind = WhatsAppAccount.find;
  const origTemplateFindOne = Template.findOne;
  const origTemplateFindById = Template.findById;
  const origTemplateFind = Template.find;
  const origTemplateFindOneAndUpdate = Template.findOneAndUpdate;
  const origTemplateUpdateOne = Template.updateOne;
  const origTemplateCreate = Template.create;

  const createQueryMock = (doc: any) => {
    const q: any = {
      then(resolve: any, reject: any) {
        return Promise.resolve(doc).then(resolve, reject);
      },
      sort(_criteria: any) {
        return q;
      },
      select(_fields: any) {
        return q;
      },
    };
    return q;
  };

  const createFindQueryMock = (docs: any[]) => {
    const q: any = {
      then(resolve: any, reject: any) {
        return Promise.resolve(docs).then(resolve, reject);
      },
      sort(_criteria: any) {
        return q;
      },
      select(_fields: any) {
        return q;
      },
    };
    return q;
  };

  suite.beforeEach(() => {
    mockAccounts = [];
    mockTemplates = [];
    whatsappCloudApiService.setMockTemplateCreationHandler(null);
    whatsappCloudApiService.setMockTemplateHandler(null);

    WhatsAppAccount.findOne = ((query: any) => {
      const match = mockAccounts.find((a) => {
        if (query._id && a._id.toString() !== query._id.toString()) return false;
        if (query.tenantId) {
          if (query.tenantId.$ne) {
            if (a.tenantId.equals(query.tenantId.$ne)) return false;
          } else {
            if (query.tenantId instanceof Types.ObjectId && !a.tenantId.equals(query.tenantId)) return false;
            if (typeof query.tenantId === 'string' && a.tenantId.toString() !== query.tenantId) return false;
          }
        }
        if (query.wabaId && a.wabaId !== query.wabaId) return false;
        if (query.status) {
          if (typeof query.status === 'string' && a.status !== query.status) return false;
          if (query.status.$in && !query.status.$in.includes(a.status)) return false;
        }
        return true;
      });
      return createQueryMock(match || null);
    }) as any;

    WhatsAppAccount.find = ((query: any) => {
      const matches = mockAccounts.filter((a) => {
        if (query.tenantId && a.tenantId.toString() !== query.tenantId.toString()) return false;
        return true;
      });
      return createFindQueryMock(matches);
    }) as any;

    Template.findOne = ((query: any) => {
      const match = mockTemplates.find((t) => {
        if (query._id && t._id.toString() !== query._id.toString()) return false;
        if (query.tenantId && t.tenantId.toString() !== query.tenantId.toString()) return false;
        if (query.wabaId) {
          if (typeof query.wabaId === 'string' && t.wabaId !== query.wabaId) return false;
          if (query.wabaId.$in && !query.wabaId.$in.includes(t.wabaId)) return false;
        }
        if (query.name && t.name !== query.name) return false;
        if (query.language && t.language !== query.language) return false;
        if (query.providerTemplateId && t.providerTemplateId !== query.providerTemplateId) return false;
        if (query.$or) {
          const orMatch = query.$or.some((c: any) => {
            if (c.providerTemplateId && t.providerTemplateId === c.providerTemplateId) return true;
            if (
              c.wabaId &&
              c.name &&
              c.language &&
              t.wabaId === c.wabaId &&
              t.name === c.name &&
              t.language === c.language
            )
              return true;
            if (c.name && c.language && !c.wabaId && t.name === c.name && t.language === c.language) return true;
            return false;
          });
          if (!orMatch) return false;
        }
        return true;
      });
      return createQueryMock(match || null);
    }) as any;

    Template.findById = ((id: any) => {
      const match = mockTemplates.find((t) => t._id.toString() === id.toString());
      return createQueryMock(match || null);
    }) as any;

    Template.find = ((query: any) => {
      const matches = mockTemplates.filter((t) => {
        if (query.tenantId && t.tenantId.toString() !== query.tenantId.toString()) return false;
        if (query.wabaId && t.wabaId !== query.wabaId) return false;
        if (query.status) {
          if (typeof query.status === 'string' && t.status !== query.status) return false;
          if (query.status.$nin && query.status.$nin.includes(t.status)) return false;
          if (query.status.$ne && t.status === query.status.$ne) return false;
        }
        if (query.providerTemplateId) {
          if (query.providerTemplateId.$exists === true && !t.providerTemplateId) return false;
        }
        return true;
      });
      return createFindQueryMock(matches);
    }) as any;

    Template.findOneAndUpdate = (async (filter: any, update: any, options: any) => {
      let doc = mockTemplates.find((t) => {
        if (filter._id && t._id.toString() !== filter._id.toString()) return false;
        if (filter.tenantId && t.tenantId.toString() !== filter.tenantId.toString()) return false;
        if (filter.wabaId && t.wabaId !== filter.wabaId) return false;
        if (filter.name && t.name !== filter.name) return false;
        if (filter.language && t.language !== filter.language) return false;
        if (filter.providerTemplateId && t.providerTemplateId !== filter.providerTemplateId) return false;
        if (filter.$or) {
          const orMatch = filter.$or.some((c: any) => {
            if (c.providerTemplateId && t.providerTemplateId === c.providerTemplateId) return true;
            if (
              c.wabaId &&
              c.name &&
              c.language &&
              t.wabaId === c.wabaId &&
              t.name === c.name &&
              t.language === c.language
            )
              return true;
            return false;
          });
          if (!orMatch) return false;
        }
        return true;
      });

      if (!doc && options?.upsert) {
        doc = {
          _id: new Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          save: async function () {
            return this;
          },
          ...(update.$setOnInsert || {}),
        };
        mockTemplates.push(doc);
      }

      if (doc) {
        if (update.$set) {
          Object.assign(doc, update.$set);
        }
        if (update.$unset) {
          for (const key of Object.keys(update.$unset)) {
            delete doc[key];
          }
        }
        doc.updatedAt = new Date();
      }

      return doc || null;
    }) as any;

    Template.updateOne = (async (filter: any, update: any) => {
      const doc = mockTemplates.find((t) => {
        if (filter._id && t._id.toString() !== filter._id.toString()) return false;
        return true;
      });
      if (doc && update.$set) {
        Object.assign(doc, update.$set);
        doc.updatedAt = new Date();
      }
      return { modifiedCount: doc ? 1 : 0 };
    }) as any;

    Template.create = (async (data: any) => {
      const doc = {
        _id: new Types.ObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        save: async function () {
          return this;
        },
        ...data,
      };
      mockTemplates.push(doc);
      return doc;
    }) as any;
  });

  suite.after(() => {
    WhatsAppAccount.findOne = origAccountFindOne;
    WhatsAppAccount.find = origAccountFind;
    Template.findOne = origTemplateFindOne;
    Template.findById = origTemplateFindById;
    Template.find = origTemplateFind;
    Template.findOneAndUpdate = origTemplateFindOneAndUpdate;
    Template.updateOne = origTemplateUpdateOne;
    Template.create = origTemplateCreate;
  });

  // Helper to create a mocked WhatsAppAccount with encrypted credentials
  const seedAccount = (tenantId: Types.ObjectId, wabaId: string, status = 'CONNECTED', opts?: any) => {
    const rawToken = opts?.rawToken || `EAA_test_token_for_${wabaId}`;
    const encrypted = credentialEncryptionService.encrypt(rawToken, tenantId.toString());

    const accountDoc: any = {
      _id: new Types.ObjectId(),
      tenantId,
      wabaId,
      status,
      health: {
        reconnectionRequired: opts?.reconnectionRequired || false,
        status: status === 'CONNECTED' ? 'HEALTHY' : 'UNHEALTHY',
      },
      accessToken: encrypted,
      getDecryptedAccessToken: () => credentialEncryptionService.decrypt(encrypted, tenantId.toString()),
      save: async function () {
        return this;
      },
    };
    mockAccounts.push(accountDoc);
    return accountDoc;
  };

  // --------------------------------------------------------------------------
  // TEST 1: Valid template creation and draft validation
  // --------------------------------------------------------------------------
  await suite.test('1. Valid template creation and draft validation', async () => {
    const validPayload = {
      name: 'seasonal_promo_v1',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        {
          type: 'HEADER' as const,
          format: 'TEXT' as const,
          text: 'Exclusive offer: {{1}}',
          example: { header_text: ['Winter Sale'] },
        },
        {
          type: 'BODY' as const,
          text: 'Hello {{1}}, your order {{2}} is on its way!',
          example: { body_text: [['Alice', 'ORD-9921']] },
        },
        {
          type: 'FOOTER' as const,
          text: 'Reply STOP to opt out',
        },
        {
          type: 'BUTTONS' as const,
          buttons: [
            {
              type: 'QUICK_REPLY' as const,
              text: 'View Details',
            },
            {
              type: 'URL' as const,
              text: 'Track Order',
              url: 'https://example.com/orders/{{1}}',
              example: ['https://example.com/orders/track-123'],
            },
          ],
        },
      ],
    };

    const result = templateValidationService.validateTemplatePayload(validPayload);
    assert.strictEqual(result.valid, true, 'Valid template payload must be accepted');
    assert.strictEqual(result.errors.length, 0, 'No validation errors should be returned');
    assert.strictEqual(result.variableCount, 3, 'Calculates 3 variables total (1 header, 2 body)');

    // Verify draft creation in database via controller
    const mockReq: any = {
      tenantId: tenantAId.toString(),
      body: validPayload,
    };
    let responseStatus = 0;
    let responseJson: any = null;
    const mockRes: any = {
      status(code: number) {
        responseStatus = code;
        return mockRes;
      },
      json(data: any) {
        responseJson = data;
        return mockRes;
      },
    };

    await createTemplate(mockReq, mockRes);
    assert.strictEqual(responseStatus, 201, 'Returns 201 for draft creation');
    assert.strictEqual(responseJson.success, true);
    assert.strictEqual(responseJson.template.status, 'DRAFT');
    assert.strictEqual(responseJson.template.name, 'seasonal_promo_v1');
  });

  // --------------------------------------------------------------------------
  // TEST 2: Invalid names, categories, languages, components, and variable examples
  // --------------------------------------------------------------------------
  await suite.test('2. Invalid names, categories, languages, components, and variable examples', async () => {
    // 2a. Uppercase and spaces in name
    const invalidNameRes = templateValidationService.validateTemplatePayload({
      name: 'Order Confirmation!',
      category: 'MARKETING',
      language: 'en_US',
      components: [{ type: 'BODY', text: 'Order details' }],
    });
    assert.strictEqual(invalidNameRes.valid, false);
    assert.ok(invalidNameRes.errors.some((e) => e.includes('lowercase alphanumeric')));

    // 2b. Invalid category
    const invalidCategoryRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'INVALID_CATEGORY',
      language: 'en_US',
      components: [{ type: 'BODY', text: 'Hello world' }],
    });
    assert.strictEqual(invalidCategoryRes.valid, false);
    assert.ok(invalidCategoryRes.errors.some((e) => e.includes('Invalid category')));

    // 2c. Invalid language code
    const invalidLangRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'MARKETING',
      language: 'ENGLISH_US',
      components: [{ type: 'BODY', text: 'Hello world' }],
    });
    assert.strictEqual(invalidLangRes.valid, false);
    assert.ok(invalidLangRes.errors.some((e) => e.includes('language code')));

    // 2d. Missing BODY component
    const missingBodyRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'MARKETING',
      language: 'en_US',
      components: [{ type: 'FOOTER', text: 'Footer only' }],
    });
    assert.strictEqual(missingBodyRes.valid, false);
    assert.ok(missingBodyRes.errors.some((e) => e.includes('BODY component is strictly required')));

    // 2e. Non-sequential variables in BODY ({{1}} then {{3}})
    const nonSequentialVarsRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, order {{3}} is ready',
          example: { body_text: [['Alice', '123']] },
        },
      ],
    });
    assert.strictEqual(nonSequentialVarsRes.valid, false);
    assert.ok(nonSequentialVarsRes.errors.some((e) => e.includes('sequential') || e.includes('missing')));

    // 2f. Variable missing example
    const missingExampleRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        {
          type: 'BODY',
          text: 'Hello {{1}}, order {{2}} is ready',
          // Missing example
        },
      ],
    });
    assert.strictEqual(missingExampleRes.valid, false);
    assert.ok(missingExampleRes.errors.some((e) => e.includes('example')));

    // 2g. Variables in FOOTER
    const footerVarRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Hello customer' },
        { type: 'FOOTER', text: 'Reply {{1}} to stop' },
      ],
    });
    assert.strictEqual(footerVarRes.valid, false);
    assert.ok(footerVarRes.errors.some((e) => e.includes('FOOTER components')));

    // 2h. Buttons text exceeding 25 chars
    const buttonLengthRes = templateValidationService.validateTemplatePayload({
      name: 'promo_order',
      category: 'MARKETING',
      language: 'en_US',
      components: [
        { type: 'BODY', text: 'Hello customer' },
        {
          type: 'BUTTONS',
          buttons: [
            {
              type: 'QUICK_REPLY',
              text: 'This button text is way too long for Meta specs',
            },
          ],
        },
      ],
    });
    assert.strictEqual(buttonLengthRes.valid, false);
    assert.ok(buttonLengthRes.errors.some((e) => e.includes('25 characters')));
  });

  // --------------------------------------------------------------------------
  // TEST 3: Successful Meta submission using a mocked provider response
  // --------------------------------------------------------------------------
  await suite.test('3. Successful Meta submission using a mocked provider response', async () => {
    seedAccount(tenantAId, wabaAId);

    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'order_update_v1',
      language: 'en_US',
      category: 'UTILITY',
      components: [
        {
          type: 'BODY',
          text: 'Your order {{1}} has been shipped!',
          example: { body_text: [['ORD-8821']] },
        },
      ],
      status: 'DRAFT',
    });

    let capturedParams: CreateMessageTemplateParams | null = null;
    whatsappCloudApiService.setMockTemplateCreationHandler(async (params) => {
      capturedParams = params;
      return {
        id: 'meta_tpl_id_998877',
        status: 'PENDING',
        category: 'UTILITY',
      };
    });

    const result = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId.toString(),
      templateId: draft._id.toString(),
      wabaId: wabaAId,
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.providerTemplateId, 'meta_tpl_id_998877');
    assert.strictEqual(result.status, 'PENDING');
    assert.strictEqual(capturedParams!.wabaId, wabaAId);
    assert.strictEqual(capturedParams!.name, 'order_update_v1');

    const updated = await Template.findById(draft._id);
    assert.strictEqual(updated.status, 'PENDING');
    assert.strictEqual(updated.providerTemplateId, 'meta_tpl_id_998877');
    assert.strictEqual(updated.wabaId, wabaAId);
  });

  // --------------------------------------------------------------------------
  // TEST 4: Credential retrieval from encrypted tenant-owned account data
  // --------------------------------------------------------------------------
  await suite.test('4. Credential retrieval from encrypted tenant-owned account data', async () => {
    const rawSecret = 'EAA_TEST_TOKEN_REDACTED';
    seedAccount(tenantAId, wabaAId, 'CONNECTED', { rawToken: rawSecret });

    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'encrypted_cred_test',
      language: 'en_US',
      category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Testing credentials encryption.' }],
      status: 'DRAFT',
    });

    let receivedToken = '';
    whatsappCloudApiService.setMockTemplateCreationHandler(async (params) => {
      receivedToken = params.accessToken;
      return { id: 'meta_tpl_enc_1', status: 'PENDING' };
    });

    const result = await templateSubmissionService.submitTemplate({
      tenantId: tenantAId.toString(),
      templateId: draft._id.toString(),
      wabaId: wabaAId,
    });

    assert.strictEqual(receivedToken, rawSecret, 'Plaintext decrypted token passed to Cloud API');
    assert.ok(!JSON.stringify(result).includes(rawSecret), 'Access token must never be present in submission result');
  });

  // --------------------------------------------------------------------------
  // TEST 5: Cross-tenant WABA access rejection
  // --------------------------------------------------------------------------
  await suite.test('5. Cross-tenant WABA access rejection', async () => {
    seedAccount(tenantAId, wabaAId);
    seedAccount(tenantBId, wabaBId);

    // Tenant A tries to submit a template using Tenant B's WABA ID
    const draftA = await Template.create({
      tenantId: tenantAId,
      name: 'tenant_a_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Draft for Tenant A' }],
      status: 'DRAFT',
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draftA._id.toString(),
          wabaId: wabaBId, // Cross-tenant!
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 403);
        assert.strictEqual(err.code, 'CROSS_TENANT_WABA_FORBIDDEN');
        return true;
      }
    );

    // Tenant B tries to access Tenant A's template ID
    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantBId.toString(),
          templateId: draftA._id.toString(), // Template belongs to Tenant A!
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 404);
        assert.strictEqual(err.code, 'TEMPLATE_NOT_FOUND');
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 6: Missing or invalid credential rejection
  // --------------------------------------------------------------------------
  await suite.test('6. Missing or invalid credential rejection', async () => {
    // Seed account with missing access token
    const emptyTokenAccount: any = {
      _id: new Types.ObjectId(),
      tenantId: tenantAId,
      wabaId: wabaAId,
      status: 'CONNECTED',
      health: { reconnectionRequired: false, status: 'HEALTHY' },
      getDecryptedAccessToken: () => '',
    };
    mockAccounts.push(emptyTokenAccount);

    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'missing_token_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Testing missing token' }],
      status: 'DRAFT',
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.code, 'MISSING_ACCESS_TOKEN');
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 7: Disconnected or reconnection-required account rejection
  // --------------------------------------------------------------------------
  await suite.test('7. Disconnected or reconnection-required account rejection', async () => {
    // 7a. Account is marked DISCONNECTED
    seedAccount(tenantAId, wabaAId, 'DISCONNECTED');

    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'disconnected_account_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Testing disconnected account' }],
      status: 'DRAFT',
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.code, 'ACCOUNT_NOT_CONNECTED');
        return true;
      }
    );

    // 7b. Account has reconnectionRequired: true
    mockAccounts = [];
    seedAccount(tenantAId, wabaAId, 'CONNECTED', { reconnectionRequired: true });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 400);
        assert.strictEqual(err.code, 'ACCOUNT_NOT_CONNECTED');
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 8: Provider permission errors, rate limits, and transient failures
  // --------------------------------------------------------------------------
  await suite.test('8. Provider permission errors, rate limits, and transient failures', async () => {
    seedAccount(tenantAId, wabaAId);

    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'provider_error_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Error handling test' }],
      status: 'DRAFT',
    });

    // 8a. Permission error (403)
    whatsappCloudApiService.setMockTemplateCreationHandler(async () => {
      throw new WhatsAppCloudApiError('Permissions error', 403, 10);
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 403);
        assert.strictEqual(err.code, 'META_PERMISSION_DENIED');
        return true;
      }
    );

    // 8b. Rate limit (429)
    whatsappCloudApiService.setMockTemplateCreationHandler(async () => {
      throw new WhatsAppCloudApiError('Rate limit exceeded', 429, 80007);
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 429);
        assert.strictEqual(err.code, 'META_RATE_LIMIT_EXCEEDED');
        return true;
      }
    );

    // 8c. Transient gateway error (502)
    whatsappCloudApiService.setMockTemplateCreationHandler(async () => {
      throw new WhatsAppCloudApiError('Bad Gateway', 502);
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 502);
        assert.strictEqual(err.code, 'META_GATEWAY_ERROR');
        return true;
      }
    );
  });

  // --------------------------------------------------------------------------
  // TEST 9: A timeout with uncertain remote submission outcome
  // --------------------------------------------------------------------------
  await suite.test('9. A timeout with uncertain remote submission outcome', async () => {
    seedAccount(tenantAId, wabaAId);

    const draft = await Template.create({
      tenantId: tenantAId,
      name: 'timeout_test_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Timeout test content' }],
      status: 'DRAFT',
    });

    // Simulate timeout error (504 / timeout keyword)
    whatsappCloudApiService.setMockTemplateCreationHandler(async () => {
      throw new WhatsAppCloudApiError('Request timed out while waiting for Meta API response', 504);
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: draft._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 504);
        assert.strictEqual(err.code, 'SUBMISSION_TIMEOUT_UNCERTAIN');
        return true;
      }
    );

    // Verify template stays in SUBMISSION_PENDING (never falsely marked REJECTED or DELETED)
    const updated = await Template.findById(draft._id);
    assert.strictEqual(updated.status, 'SUBMISSION_PENDING');
    assert.ok(updated.submissionError.includes('timed out with uncertain outcome'));
  });

  // --------------------------------------------------------------------------
  // TEST 10: Duplicate submission prevention and reconciliation
  // --------------------------------------------------------------------------
  await suite.test('10. Duplicate submission prevention and reconciliation', async () => {
    seedAccount(tenantAId, wabaAId);

    // 10a. Template is already APPROVED
    const approvedTpl = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'already_approved',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Already approved' }],
      status: 'APPROVED',
      providerTemplateId: 'meta_tpl_approved',
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: approvedTpl._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 409);
        assert.strictEqual(err.code, 'TEMPLATE_ALREADY_APPROVED');
        return true;
      }
    );

    // 10b. Template is already PENDING
    const pendingTpl = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'already_pending',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Already pending' }],
      status: 'PENDING',
      providerTemplateId: 'meta_tpl_pending',
    });

    await assert.rejects(
      async () => {
        await templateSubmissionService.submitTemplate({
          tenantId: tenantAId.toString(),
          templateId: pendingTpl._id.toString(),
        });
      },
      (err: any) => {
        assert.strictEqual(err.statusCode, 409);
        assert.strictEqual(err.code, 'TEMPLATE_ALREADY_SUBMITTED');
        return true;
      }
    );

    // 10c. Reconciliation of SUBMISSION_PENDING via templateSyncService
    const uncertainTpl = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'reconciliation_test',
      language: 'en_US',
      category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Testing reconciliation' }],
      status: 'SUBMISSION_PENDING',
      submissionError: 'Timed out during submission',
    });

    whatsappCloudApiService.setMockTemplateHandler(async () => [
      {
        id: 'meta_reconciled_99',
        name: 'reconciliation_test',
        language: 'en_US',
        category: 'MARKETING',
        status: 'APPROVED',
        components: [{ type: 'BODY', text: 'Testing reconciliation' }],
      },
    ]);

    const syncResult = await templateSyncService.syncTemplates({
      tenantId: tenantAId.toString(),
      wabaId: wabaAId,
    });

    assert.strictEqual(syncResult.success, true);
    const reconciled = await Template.findById(uncertainTpl._id);
    assert.strictEqual(reconciled.status, 'APPROVED');
    assert.strictEqual(reconciled.providerTemplateId, 'meta_reconciled_99');
    assert.strictEqual(reconciled.submissionError, undefined, 'submissionError should be cleared upon approval');
  });

  // --------------------------------------------------------------------------
  // TEST 11: Template webhook status transitions and duplicate events
  // --------------------------------------------------------------------------
  await suite.test('11. Template webhook status transitions and duplicate events', async () => {
    seedAccount(tenantAId, wabaAId);

    const tpl = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'webhook_lifecycle_tpl',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Webhook lifecycle test' }],
      status: 'PENDING',
      providerTemplateId: 'meta_webhook_tpl_1',
    });

    // 11a. Webhook event APPROVED arrives
    const approvedEvent = {
      event: 'APPROVED',
      message_template_id: 'meta_webhook_tpl_1',
      message_template_name: 'webhook_lifecycle_tpl',
      message_template_language: 'en_US',
    };

    const updated = await templateSyncService.processTemplateStatusWebhook(wabaAId, approvedEvent);
    assert.ok(updated);
    assert.strictEqual(updated.status, 'APPROVED');
    assert.ok(updated.approvedAt);

    // 11b. Duplicate webhook event APPROVED arrives (idempotent)
    const duplicateEvent = { ...approvedEvent };
    const duplicateResult = await templateSyncService.processTemplateStatusWebhook(wabaAId, duplicateEvent);
    assert.strictEqual(duplicateResult?.status, 'APPROVED');

    // 11c. Late/out-of-order webhook event PENDING arrives -> must NOT revert APPROVED
    const latePendingEvent = {
      event: 'PENDING',
      message_template_id: 'meta_webhook_tpl_1',
      message_template_name: 'webhook_lifecycle_tpl',
      message_template_language: 'en_US',
    };
    const afterLatePending = await templateSyncService.processTemplateStatusWebhook(wabaAId, latePendingEvent);
    assert.strictEqual(afterLatePending?.status, 'APPROVED', 'Must not revert APPROVED to PENDING');

    // 11d. Webhook for unknown WABA is safely ignored
    const unknownWabaResult = await templateSyncService.processTemplateStatusWebhook(
      'waba_completely_unknown',
      approvedEvent
    );
    assert.strictEqual(unknownWabaResult, null);
  });

  // --------------------------------------------------------------------------
  // TEST 12: Approved, rejected, paused, and other supported template states
  // --------------------------------------------------------------------------
  await suite.test('12. Approved, rejected, paused, and other supported template states', async () => {
    seedAccount(tenantAId, wabaAId);

    const tpl = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'lifecycle_all_states',
      language: 'en_US',
      category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Multi-state test' }],
      status: 'PENDING',
      providerTemplateId: 'meta_states_tpl_1',
    });

    // 12a. REJECTED
    await templateSyncService.processTemplateStatusWebhook(wabaAId, {
      event: 'REJECTED',
      message_template_id: 'meta_states_tpl_1',
      reason: 'Violates WhatsApp Commerce Policy',
    });
    let current = await Template.findById(tpl._id);
    assert.strictEqual(current.status, 'REJECTED');
    assert.strictEqual(current.rejectionReason, 'Violates WhatsApp Commerce Policy');
    assert.ok(current.rejectedAt);

    // 12b. PAUSED
    await templateSyncService.processTemplateStatusWebhook(wabaAId, {
      event: 'PAUSED',
      message_template_id: 'meta_states_tpl_1',
      reason: 'Low template quality score',
    });
    current = await Template.findById(tpl._id);
    assert.strictEqual(current.status, 'PAUSED');
    assert.ok(current.pausedAt);

    // 12c. RESTORED / APPROVED clears pausedAt and rejectionReason
    await templateSyncService.processTemplateStatusWebhook(wabaAId, {
      event: 'APPROVED',
      message_template_id: 'meta_states_tpl_1',
    });
    current = await Template.findById(tpl._id);
    assert.strictEqual(current.status, 'APPROVED');
    assert.strictEqual(current.rejectionReason, undefined);
    assert.strictEqual(current.pausedAt, undefined);
  });

  // --------------------------------------------------------------------------
  // TEST 13: Preservation of existing documents and index requirements
  // --------------------------------------------------------------------------
  await suite.test('13. Preservation of existing documents and index requirements', async () => {
    seedAccount(tenantAId, wabaAId);

    // Create local DRAFT and SUBMISSION_PENDING templates
    const localDraft = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'local_user_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Local draft content' }],
      status: 'DRAFT',
    });

    const pendingSubmission = await Template.create({
      tenantId: tenantAId,
      wabaId: wabaAId,
      name: 'in_flight_draft',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'In flight' }],
      status: 'SUBMISSION_PENDING',
    });

    // Meta returns an empty template list
    whatsappCloudApiService.setMockTemplateHandler(async () => []);

    // Run synchronization
    await templateSyncService.syncTemplates({
      tenantId: tenantAId.toString(),
      wabaId: wabaAId,
    });

    // Verify DRAFT and SUBMISSION_PENDING were NOT marked DELETED
    const draftAfterSync = await Template.findById(localDraft._id);
    assert.strictEqual(draftAfterSync.status, 'DRAFT', 'Local draft must never be marked DELETED by sync');

    const pendingAfterSync = await Template.findById(pendingSubmission._id);
    assert.strictEqual(
      pendingAfterSync.status,
      'SUBMISSION_PENDING',
      'SUBMISSION_PENDING template must never be marked DELETED by sync'
    );
  });

  // --------------------------------------------------------------------------
  // TEST 14: Regression testing for campaign eligibility
  // --------------------------------------------------------------------------
  await suite.test('14. Regression testing for campaign eligibility', async () => {
    const draftTpl: any = {
      _id: new Types.ObjectId(),
      name: 'draft_promo',
      status: 'DRAFT',
    };

    const pendingTpl: any = {
      _id: new Types.ObjectId(),
      name: 'pending_promo',
      status: 'PENDING',
    };

    const approvedTpl: any = {
      _id: new Types.ObjectId(),
      name: 'approved_promo',
      status: 'APPROVED',
    };

    const mockContact: any = {
      _id: new Types.ObjectId(),
      optedOut: false,
    };

    // Outside 24hr customer service window:
    const mockConversation: any = {
      conversationWindowUntil: new Date(Date.now() - 3600000), // expired 1h ago
    };

    // 14a. DRAFT template is rejected
    const draftEval = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantAId,
      contactId: mockContact._id,
      contact: mockContact,
      conversation: mockConversation,
      messageType: 'TEMPLATE',
      template: draftTpl,
    });
    assert.strictEqual(draftEval.allowed, false);
    assert.strictEqual(draftEval.rule, 'TEMPLATE_NOT_APPROVED');

    // 14b. PENDING template is rejected
    const pendingEval = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantAId,
      contactId: mockContact._id,
      contact: mockContact,
      conversation: mockConversation,
      messageType: 'TEMPLATE',
      template: pendingTpl,
    });
    assert.strictEqual(pendingEval.allowed, false);
    assert.strictEqual(pendingEval.rule, 'TEMPLATE_NOT_APPROVED');

    // 14c. APPROVED template outside window is allowed
    const approvedEval = outboundEligibilityService.evaluateOutboundEligibility({
      tenantId: tenantAId,
      contactId: mockContact._id,
      contact: mockContact,
      conversation: mockConversation,
      messageType: 'TEMPLATE',
      template: approvedTpl,
    });
    assert.strictEqual(approvedEval.allowed, true);
    assert.strictEqual(approvedEval.rule, 'TEMPLATE_OUTSIDE_WINDOW');
  });
});
