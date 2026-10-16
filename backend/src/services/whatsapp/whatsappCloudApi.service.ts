import { logger } from '../../utils/logger';

export interface SendTextMessageProviderParams {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
}

export interface SendTextMessageProviderResult {
  messageId: string;
  status: string;
  recipientId?: string;
}

export class WhatsAppCloudApiError extends Error {
  public statusCode?: number;
  public providerCode?: number;
  public fbtraceId?: string;

  constructor(message: string, statusCode?: number, providerCode?: number, fbtraceId?: string) {
    super(message);
    this.name = 'WhatsAppCloudApiError';
    this.statusCode = statusCode;
    this.providerCode = providerCode;
    this.fbtraceId = fbtraceId;
  }
}

/**
 * ============================================================================
 * WHATSAPP CLOUD API PROVIDER ADAPTER
 * ============================================================================
 * Pure provider adapter responsible SOLELY for HTTP communication with
 * Meta's WhatsApp Cloud API.
 * 
 * Boundary Rule:
 * Business logic (tenant isolation, contact management, message persistence)
 * must live in the Outbound Gateway service, NOT here.
 * ============================================================================
 */
export class WhatsAppCloudApiService {
  private callCount: number = 0;

  public getCallCount(): number {
    return this.callCount;
  }

  public resetCallCount(): void {
    this.callCount = 0;
  }

  private getGraphApiVersion(): string {
    return process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0';
  }

  private mockTemplateHandler:
    | ((
        params: GetMessageTemplatesProviderParams,
        url?: string
      ) => Promise<{ data: MetaTemplateData[]; paging?: { next?: string } } | MetaTemplateData[]>)
    | null = null;

  private mockHealthHandler: ((params: CheckWabaHealthParams) => Promise<WabaHealthResult>) | null = null;
  private mockTemplateCreationHandler: ((params: CreateMessageTemplateParams) => Promise<CreateMessageTemplateResult>) | null = null;

  public setMockTemplateHandler(
    handler:
      | ((
          params: GetMessageTemplatesProviderParams,
          url?: string
        ) => Promise<{ data: MetaTemplateData[]; paging?: { next?: string } } | MetaTemplateData[]>)
      | null
  ): void {
    this.mockTemplateHandler = handler;
  }

  public setMockHealthHandler(
    handler: ((params: CheckWabaHealthParams) => Promise<WabaHealthResult>) | null
  ): void {
    this.mockHealthHandler = handler;
  }

  public setMockTemplateCreationHandler(
    handler: ((params: CreateMessageTemplateParams) => Promise<CreateMessageTemplateResult>) | null
  ): void {
    this.mockTemplateCreationHandler = handler;
  }

  /**
   * Sanitizes strings to prevent sensitive credentials from ever appearing in logs or error messages.
   */
  private sanitize(str: string): string {
    return str
      .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer ***')
      .replace(/access_token=[A-Za-z0-9_\-\.]+/gi, 'access_token=***')
      .replace(/appsecret_proof=[A-Za-z0-9_\-\.]+/gi, 'appsecret_proof=***');
  }

  /**
   * Sends a single text message through Meta's WhatsApp Cloud API.
   * Endpoint: POST https://graph.facebook.com/{version}/{phone_number_id}/messages
   */
  public async sendTextMessage(
    params: SendTextMessageProviderParams
  ): Promise<SendTextMessageProviderResult> {
    this.callCount++;
    const { phoneNumberId, accessToken, to, text } = params;

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing phoneNumberId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing WhatsApp accessToken', 400);
    }

    if (!to || typeof to !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing recipient phone number', 400);
    }

    if (!text || typeof text !== 'string') {
      throw new WhatsAppCloudApiError('Message text body cannot be empty', 400);
    }

    // Support simulated mode in dev when using mock token or WHATSAPP_MOCK_OUTBOUND=true
    if (accessToken.startsWith('mock_') || process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
      const mockMessageId = `wamid.outbound_mock_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      logger.info(`[WhatsAppCloudApi] Simulated outbound send for recipient ${to} (Mock ID: ${mockMessageId})`);
      return {
        messageId: mockMessageId,
        status: 'accepted',
        recipientId: to.replace(/[^0-9]/g, ''),
      };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/[^0-9]/g, ''), // Normalize recipient to digits only
      type: 'text',
      text: {
        preview_url: false,
        body: text,
      },
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000), // 15-second timeout
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure connecting to Graph API: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch (parseErr) {
      logger.error(`[WhatsAppCloudApi] Failed to parse Graph API response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
    }

    // Handle Meta Graph API error response
    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    // Extract provider message ID
    const messageId = responseData?.messages?.[0]?.id;
    if (!messageId) {
      logger.error('[WhatsAppCloudApi] Malformed Meta response: missing messages[0].id', responseData);
      throw new WhatsAppCloudApiError('WhatsApp Cloud API response did not contain a messageId', 502);
    }

    const recipientId = responseData?.contacts?.[0]?.wa_id || to;

    return {
      messageId,
      status: 'accepted',
      recipientId,
    };
  }

  /**
   * Sends an outbound media message (image, video, audio, document) through Meta's WhatsApp Cloud API.
   * Endpoint: POST https://graph.facebook.com/{version}/{phone_number_id}/messages
   */
  public async sendMediaMessage(
    params: SendMediaMessageProviderParams
  ): Promise<SendTextMessageProviderResult> {
    this.callCount++;
    const { phoneNumberId, accessToken, to, type, mediaUrl, mediaId, caption, filename } = params;

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing phoneNumberId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing WhatsApp accessToken', 400);
    }

    if (!to || typeof to !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing recipient phone number', 400);
    }

    const validTypes = ['image', 'video', 'audio', 'document'];
    if (!type || !validTypes.includes(type.toLowerCase())) {
      throw new WhatsAppCloudApiError(`Invalid media type: "${type}". Supported types: ${validTypes.join(', ')}`, 400);
    }

    if (!mediaUrl && !mediaId) {
      throw new WhatsAppCloudApiError('Either mediaUrl (link) or mediaId must be provided', 400);
    }

    const normalizedType = type.toLowerCase() as 'image' | 'video' | 'audio' | 'document';

    // Support simulated mode in dev when using mock token or WHATSAPP_MOCK_OUTBOUND=true
    if (accessToken.startsWith('mock_') || process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
      const mockMessageId = `wamid.outbound_mock_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      logger.info(`[WhatsAppCloudApi] Simulated outbound ${normalizedType} send for recipient ${to} (Mock ID: ${mockMessageId})`);
      return {
        messageId: mockMessageId,
        status: 'accepted',
        recipientId: to.replace(/[^0-9]/g, ''),
      };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;

    const mediaObj: Record<string, string> = {};
    if (mediaId) {
      mediaObj.id = mediaId;
    } else if (mediaUrl) {
      mediaObj.link = mediaUrl;
    }

    // Captions supported for image, video, document
    if (['image', 'video', 'document'].includes(normalizedType) && caption) {
      mediaObj.caption = caption;
    }

    // Filename supported for document
    if (normalizedType === 'document' && filename) {
      mediaObj.filename = filename;
    }

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/[^0-9]/g, ''),
      type: normalizedType,
      [normalizedType]: mediaObj,
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000), // 15-second timeout
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure connecting to Graph API for media: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch (parseErr) {
      logger.error(`[WhatsAppCloudApi] Failed to parse Graph API media response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
    }

    // Handle Meta Graph API error response
    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Media Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    // Extract provider message ID
    const messageId = responseData?.messages?.[0]?.id;
    if (!messageId) {
      logger.error('[WhatsAppCloudApi] Malformed Meta media response: missing messages[0].id', responseData);
      throw new WhatsAppCloudApiError('WhatsApp Cloud API response did not contain a messageId', 502);
    }

    const recipientId = responseData?.contacts?.[0]?.wa_id || to;

    return {
      messageId,
      status: 'accepted',
      recipientId,
    };
  }

  /**
   * Retrieves message templates from Meta Graph API for a specific WhatsApp Business Account (WABA).
   * Endpoint: GET https://graph.facebook.com/{version}/{waba_id}/message_templates
   */
  public async getMessageTemplates(
    params: GetMessageTemplatesProviderParams
  ): Promise<MetaTemplateData[]> {
    this.callCount++;
    const { wabaId, accessToken, limit = 100 } = params;

    if (!wabaId || typeof wabaId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing wabaId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }

    // 1. Check custom mock handler for unit and security tests
    if (this.mockTemplateHandler) {
      const allMockTemplates: MetaTemplateData[] = [];
      let currentMockUrl: string | undefined = undefined;
      let pageCount = 0;
      const maxPages = 50;

      while (true) {
        pageCount++;
        if (pageCount > maxPages) {
          throw new WhatsAppCloudApiError(
            `Exceeded maximum template pagination depth (${maxPages} pages)`,
            500
          );
        }

        const res = await this.mockTemplateHandler(params, currentMockUrl);
        if (Array.isArray(res)) {
          allMockTemplates.push(...res);
          break;
        } else if (res && typeof res === 'object') {
          if (Array.isArray(res.data)) {
            allMockTemplates.push(...res.data);
          }
          if (res.paging?.next) {
            currentMockUrl = res.paging.next;
          } else {
            break;
          }
        } else {
          break;
        }
      }
      return allMockTemplates;
    }

    // 2. Support simulated mock mode in dev when using mock token or WHATSAPP_MOCK_OUTBOUND=true
    if (accessToken.startsWith('mock_') || process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
      logger.info(`[WhatsAppCloudApi] Simulated template list retrieval for WABA: ${wabaId}`);
      return [
        {
          id: 'mock_meta_tpl_001',
          name: 'order_update',
          status: 'APPROVED',
          category: 'UTILITY',
          language: 'en_US',
          components: [
            {
              type: 'BODY',
              text: 'Hello {{1}}, your order {{2}} is confirmed.',
            },
          ],
        },
        {
          id: 'mock_meta_tpl_002',
          name: 'seasonal_sale',
          status: 'APPROVED',
          category: 'MARKETING',
          language: 'en_US',
          components: [
            {
              type: 'BODY',
              text: 'Hi {{1}}, our summer sale is live! Use code {{2}}.',
            },
          ],
        },
        {
          id: 'mock_meta_tpl_003',
          name: 'verification_code',
          status: 'APPROVED',
          category: 'AUTHENTICATION',
          language: 'en_US',
          components: [
            {
              type: 'BODY',
              text: 'Your Oxiro verification code is {{1}}.',
            },
          ],
        },
        {
          id: 'mock_meta_tpl_004',
          name: 'account_alert',
          status: 'PENDING',
          category: 'UTILITY',
          language: 'en_US',
          components: [
            {
              type: 'BODY',
              text: 'Important alert regarding your account {{1}}.',
            },
          ],
        },
        {
          id: 'mock_meta_tpl_005',
          name: 'rejected_promotion',
          status: 'REJECTED',
          category: 'MARKETING',
          language: 'en_US',
          rejected_reason: 'TAG_INCORRECT',
          components: [
            {
              type: 'BODY',
              text: 'Win free prize now!',
            },
          ],
        },
      ];
    }

    // 3. Real Meta Graph API call with complete pagination
    const version = this.getGraphApiVersion();
    let currentUrl: string | null = `https://graph.facebook.com/${version}/${wabaId}/message_templates?limit=${limit}&fields=id,name,status,category,language,components,quality_score,rejected_reason`;
    const allTemplates: MetaTemplateData[] = [];
    let pageCount = 0;
    const maxPages = 50;

    while (currentUrl) {
      pageCount++;
      if (pageCount > maxPages) {
        throw new WhatsAppCloudApiError(
          `Exceeded maximum template pagination depth (${maxPages} pages)`,
          500
        );
      }

      let response: Response;
      try {
        response = await fetch(currentUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
          signal: AbortSignal.timeout(15000),
        });
      } catch (networkErr: unknown) {
        const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
        logger.error(`[WhatsAppCloudApi] Network failure fetching templates (page ${pageCount}): ${this.sanitize(errMsg)}`);
        throw new WhatsAppCloudApiError(
          `Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`,
          502
        );
      }

      let responseData: any;
      try {
        responseData = await response.json();
      } catch (parseErr) {
        logger.error(`[WhatsAppCloudApi] Failed to parse template response as JSON: HTTP ${response.status}`);
        throw new WhatsAppCloudApiError(
          `Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`,
          502
        );
      }

      if (!response.ok || responseData?.error) {
        const errorObj = responseData?.error || {};
        const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
        const errorCode = errorObj.code;
        const fbtraceId = errorObj.fbtrace_id;

        logger.error(`[WhatsAppCloudApi] Meta Cloud API Template Fetch Error (HTTP ${response.status})`, {
          code: errorCode,
          message: this.sanitize(errorMessage),
          fbtrace_id: fbtraceId,
        });

        throw new WhatsAppCloudApiError(
          `Meta WhatsApp Cloud API error: ${this.sanitize(errorMessage)}`,
          response.status,
          errorCode,
          fbtraceId
        );
      }

      const pageTemplates = (responseData?.data || []) as MetaTemplateData[];
      allTemplates.push(...pageTemplates);

      // Handle next cursor page if present
      if (responseData?.paging?.next && typeof responseData.paging.next === 'string') {
        currentUrl = responseData.paging.next;
      } else {
        currentUrl = null;
      }
    }

    return allTemplates;
  }

  /**
   * Sends an outbound template message through Meta's WhatsApp Cloud API.
   * Endpoint: POST https://graph.facebook.com/{version}/{phone_number_id}/messages
   */
  public async sendTemplateMessage(
    params: SendTemplateMessageProviderParams
  ): Promise<SendTextMessageProviderResult> {
    this.callCount++;
    const { phoneNumberId, accessToken, to, templateName, languageCode, parameters } = params;

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing phoneNumberId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing WhatsApp accessToken', 400);
    }

    if (!to || typeof to !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing recipient phone number', 400);
    }

    if (!templateName || typeof templateName !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing templateName', 400);
    }

    if (!languageCode || typeof languageCode !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing languageCode', 400);
    }

    // Support simulated mode in dev when using mock token or WHATSAPP_MOCK_OUTBOUND=true
    if (accessToken.startsWith('mock_') || process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
      const mockMessageId = `wamid.outbound_mock_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      logger.info(`[WhatsAppCloudApi] Simulated outbound template "${templateName}" (${languageCode}) send for recipient ${to} (Mock ID: ${mockMessageId})`);
      return {
        messageId: mockMessageId,
        status: 'accepted',
        recipientId: to.replace(/[^0-9]/g, ''),
      };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;

    const components: any[] = [];
    if (Array.isArray(parameters) && parameters.length > 0) {
      components.push({
        type: 'body',
        parameters: parameters.map((param) => ({
          type: 'text',
          text: String(param),
        })),
      });
    }

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/[^0-9]/g, ''),
      type: 'template',
      template: {
        name: templateName,
        language: {
          code: languageCode,
        },
        ...(components.length > 0 ? { components } : {}),
      },
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure connecting to Graph API for template: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch (parseErr) {
      logger.error(`[WhatsAppCloudApi] Failed to parse Graph API template response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Template Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    const messageId = responseData?.messages?.[0]?.id;
    if (!messageId) {
      logger.error('[WhatsAppCloudApi] Malformed Meta template response: missing messages[0].id', responseData);
      throw new WhatsAppCloudApiError('WhatsApp Cloud API response did not contain a messageId', 502);
    }

    const recipientId = responseData?.contacts?.[0]?.wa_id || to;

    return {
      messageId,
      status: 'accepted',
      recipientId,
    };
  }

  /**
   * Verifies the health and validity of a WhatsApp Business Account (WABA) and access token.
   * Endpoint: GET https://graph.facebook.com/{version}/{waba_id}?fields=id,name,currency,timezone_id,account_review_status
   */
  public async checkWabaHealth(params: CheckWabaHealthParams): Promise<WabaHealthResult> {
    this.callCount++;
    const { wabaId, accessToken } = params;

    if (!wabaId || typeof wabaId !== 'string') {
      return {
        valid: false,
        error: {
          code: 400,
          message: 'Invalid or missing wabaId',
          isTransient: false,
          authErrorCode: 'INVALID_WABA_ID',
        },
      };
    }

    if (!accessToken || typeof accessToken !== 'string') {
      return {
        valid: false,
        error: {
          code: 400,
          message: 'Invalid or missing accessToken',
          isTransient: false,
          authErrorCode: 'MISSING_ACCESS_TOKEN',
        },
      };
    }

    // 1. Custom mock health handler check (for deterministic testing)
    if (this.mockHealthHandler) {
      return await this.mockHealthHandler(params);
    }

    // 2. Simulated mock mode in dev/test or when using mock tokens
    if (accessToken.startsWith('mock_') || process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
      if (accessToken.includes('expired')) {
        return {
          valid: false,
          error: {
            code: 190,
            subcode: 463,
            message: 'Error validating access token: Session has expired',
            isTransient: false,
            authErrorCode: 'TOKEN_EXPIRED',
          },
        };
      }
      if (accessToken.includes('revoked')) {
        return {
          valid: false,
          error: {
            code: 190,
            subcode: 458,
            message: 'Error validating access token: App was uninstalled or permissions revoked',
            isTransient: false,
            authErrorCode: 'TOKEN_REVOKED',
          },
        };
      }
      if (accessToken.includes('invalid')) {
        return {
          valid: false,
          error: {
            code: 190,
            subcode: 467,
            message: 'Error validating access token: Invalid OAuth access token',
            isTransient: false,
            authErrorCode: 'TOKEN_INVALID',
          },
        };
      }
      if (accessToken.includes('transient')) {
        return {
          valid: false,
          error: {
            code: 500,
            message: 'Temporary service error from Meta Graph API',
            isTransient: true,
            authErrorCode: 'TRANSIENT_PROVIDER_ERROR',
          },
        };
      }
      if (accessToken.includes('rate_limit')) {
        return {
          valid: false,
          error: {
            code: 80007,
            message: 'Rate limit exceeded',
            isTransient: true,
            authErrorCode: 'RATE_LIMITED',
          },
        };
      }

      return {
        valid: true,
        details: {
          id: wabaId,
          name: 'Verified Business Account',
          accountReviewStatus: 'APPROVED',
          currency: 'USD',
          timezoneId: '1',
        },
      };
    }

    // 3. Real Meta Graph API call
    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${wabaId}?fields=id,name,currency,timezone_id,account_review_status`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(10000), // 10s timeout
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network error checking WABA health: ${this.sanitize(errMsg)}`);
      return {
        valid: false,
        error: {
          message: `Network error connecting to Meta: ${this.sanitize(errMsg)}`,
          isTransient: true,
          authErrorCode: 'TRANSIENT_NETWORK_ERROR',
        },
      };
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch {
      return {
        valid: false,
        error: {
          code: response.status,
          message: `Non-JSON response from Meta (HTTP ${response.status})`,
          isTransient: response.status >= 500,
          authErrorCode: response.status >= 500 ? 'TRANSIENT_PROVIDER_ERROR' : 'PROVIDER_ERROR',
        },
      };
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const code = errorObj.code || response.status;
      const subcode = errorObj.error_subcode;
      const rawMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const sanitizedMessage = this.sanitize(rawMessage);

      // Classify error: Transient vs Auth / Permanent
      const isTransient =
        response.status >= 500 ||
        [4, 17, 32, 613, 80007].includes(code);

      let authErrorCode = 'PROVIDER_ERROR';
      if (isTransient) {
        authErrorCode = 'TRANSIENT_PROVIDER_ERROR';
      } else if (code === 190) {
        if (subcode === 463) {
          authErrorCode = 'TOKEN_EXPIRED';
        } else if ([458, 460, 467, 490].includes(subcode)) {
          authErrorCode = 'TOKEN_REVOKED';
        } else {
          authErrorCode = 'TOKEN_INVALID';
        }
      } else if (response.status === 401) {
        authErrorCode = 'UNAUTHORIZED';
      } else if ([10, 200].includes(code)) {
        authErrorCode = 'PERMISSION_DENIED';
      }

      return {
        valid: false,
        error: {
          code,
          subcode,
          message: sanitizedMessage,
          isTransient,
          authErrorCode,
        },
      };
    }

    return {
      valid: true,
      details: {
        id: responseData.id || wabaId,
        name: responseData.name,
        accountReviewStatus: responseData.account_review_status,
        currency: responseData.currency,
        timezoneId: responseData.timezone_id,
      },
    };
  }

  /**
   * Submits a new WhatsApp message template to Meta WhatsApp Business Platform for review.
   * Endpoint: POST https://graph.facebook.com/{version}/{waba_id}/message_templates
   */
  public async createMessageTemplate(
    params: CreateMessageTemplateParams
  ): Promise<CreateMessageTemplateResult> {
    this.callCount++;
    const { wabaId, accessToken, name, category, language, components } = params;

    if (!wabaId || typeof wabaId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing wabaId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }

    if (!name || typeof name !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing template name', 400);
    }

    // 1. Custom mock handler check (for deterministic testing)
    if (this.mockTemplateCreationHandler) {
      return await this.mockTemplateCreationHandler(params);
    }

    // 2. Simulated mock mode in dev/test or when using mock tokens
    if (accessToken.startsWith('mock_') || process.env.WHATSAPP_MOCK_OUTBOUND === 'true') {
      if (name.includes('err_duplicate') || accessToken.includes('err_duplicate')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Template with this name and language already exists (#100)',
          400,
          100
        );
      }
      if (name.includes('err_rate_limit') || accessToken.includes('err_rate_limit')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Rate limit exceeded (#80007)',
          429,
          80007
        );
      }
      if (name.includes('err_perm') || accessToken.includes('err_perm')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Permission denied (#200)',
          403,
          200
        );
      }
      if (name.includes('err_timeout') || accessToken.includes('err_timeout')) {
        throw new WhatsAppCloudApiError(
          'Network error communicating with WhatsApp Cloud API: Request timed out',
          504
        );
      }
      if (name.includes('err_500') || accessToken.includes('err_500')) {
        throw new WhatsAppCloudApiError(
          'Meta Graph API internal error (#1)',
          500,
          1
        );
      }

      const mockId = `meta_tpl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      logger.info(
        `[WhatsAppCloudApi] Simulated template creation "${name}" (${language}) for WABA: ${wabaId} (Mock ID: ${mockId})`
      );
      return {
        id: mockId,
        status: 'PENDING',
        category,
      };
    }

    // 3. Real Meta Graph API call
    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${wabaId}/message_templates`;

    const payload = {
      name,
      category,
      language,
      components,
    };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000), // 15-second timeout
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      const isTimeout = errMsg.toLowerCase().includes('time') || errMsg.toLowerCase().includes('abort');
      logger.error(`[WhatsAppCloudApi] Network failure creating template: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(
        `Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`,
        isTimeout ? 504 : 502
      );
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch {
      logger.error(`[WhatsAppCloudApi] Failed to parse template creation response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(
        `Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`,
        502
      );
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code || response.status;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Template Creation Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    const templateId = responseData?.id;
    if (!templateId) {
      logger.error('[WhatsAppCloudApi] Malformed Meta template response: missing id', responseData);
      throw new WhatsAppCloudApiError('WhatsApp Cloud API response did not contain a template id', 502);
    }

    return {
      id: templateId,
      status: responseData.status || 'PENDING',
      category: responseData.category || category,
    };
  }
}

export interface SendMediaMessageProviderParams {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  type: 'image' | 'video' | 'audio' | 'document';
  mediaUrl?: string;
  mediaId?: string;
  caption?: string;
  filename?: string;
}

export interface MetaTemplateComponent {
  type: 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS';
  format?: string;
  text?: string;
  buttons?: unknown[];
  example?: unknown;
}

export interface MetaTemplateData {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
  components?: MetaTemplateComponent[];
  rejected_reason?: string;
}

export interface GetMessageTemplatesProviderParams {
  wabaId: string;
  accessToken: string;
  limit?: number;
}

export interface SendTemplateMessageProviderParams {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  templateName: string;
  languageCode: string;
  parameters?: string[];
}

export interface CheckWabaHealthParams {
  wabaId: string;
  accessToken: string;
}

export interface WabaHealthResult {
  valid: boolean;
  details?: {
    id: string;
    name?: string;
    accountReviewStatus?: string;
    currency?: string;
    timezoneId?: string;
  };
  error?: {
    code?: number;
    subcode?: number;
    message: string;
    isTransient: boolean;
    authErrorCode?: string;
  };
}

export interface CreateMessageTemplateParams {
  wabaId: string;
  accessToken: string;
  name: string;
  category: string;
  language: string;
  components: any[];
}

export interface CreateMessageTemplateResult {
  id: string;
  status: string;
  category?: string;
}

export const whatsappCloudApiService = new WhatsAppCloudApiService();


