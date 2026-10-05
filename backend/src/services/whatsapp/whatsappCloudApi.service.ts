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

  /**
   * Sanitizes strings to prevent sensitive credentials from ever appearing in logs or error messages.
   */
  private sanitize(str: string): string {
    return str.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer ***');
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
    const { wabaId, accessToken, limit = 100 } = params;

    if (!wabaId || typeof wabaId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing wabaId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }

    // Support simulated mock mode in dev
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

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${wabaId}/message_templates?limit=${limit}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure fetching templates: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch (parseErr) {
      logger.error(`[WhatsAppCloudApi] Failed to parse template response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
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

    return (responseData?.data || []) as MetaTemplateData[];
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

export const whatsappCloudApiService = new WhatsAppCloudApiService();


