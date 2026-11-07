import fs from 'fs';
import { logger } from '../../utils/logger';

export interface SendTextMessageProviderParams {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
  context?: {
    message_id: string;
  };
}

export interface SendTextMessageProviderResult {
  messageId: string;
  status: string;
  recipientId?: string;
}

export interface SendInteractiveButtonProviderParams {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  bodyText: string;
  headerText?: string;
  footerText?: string;
  buttons: Array<{
    id: string;
    title: string;
  }>;
  context?: {
    message_id: string;
  };
}

export class WhatsAppCloudApiError extends Error {
  public statusCode?: number;
  public providerCode?: number;
  public fbtraceId?: string;
  public subcode?: number;
  public isNotFound?: boolean;
  public errorData?: any;

  constructor(
    message: string,
    statusCode?: number,
    providerCode?: number,
    fbtraceId?: string,
    subcode?: number,
    isNotFound?: boolean,
    errorData?: any
  ) {
    super(message);
    this.name = 'WhatsAppCloudApiError';
    this.statusCode = statusCode;
    this.providerCode = providerCode;
    this.fbtraceId = fbtraceId;
    this.subcode = subcode;
    this.isNotFound = isNotFound;
    this.errorData = errorData;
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
  private mockTemplateDeletionHandler: ((params: DeleteMessageTemplateParams) => Promise<DeleteMessageTemplateResult>) | null = null;
  private mockUploadMediaHandler: ((params: UploadMediaProviderParams) => Promise<UploadMediaProviderResult>) | null = null;
  private mockMediaMetadataHandler: ((params: GetMediaMetadataParams) => Promise<MediaMetadataResult>) | null = null;
  private mockDownloadMediaHandler: ((params: DownloadMediaParams) => Promise<{ buffer: Buffer; contentType: string }>) | null = null;
  private mockTemplateSampleMediaHandler: ((params: UploadTemplateSampleMediaParams) => Promise<UploadTemplateSampleMediaResult>) | null = null;

  /**
   * Deterministically verifies whether mock outbound transport is permitted.
   * INVARIANT: Mock transport is strictly restricted to test mode (NODE_ENV === 'test').
   * Neither a mock_ access token nor WHATSAPP_MOCK_OUTBOUND can independently activate
   * mock behavior in staging, production, or development.
   */
  public isMockTransportActive(accessToken?: string): boolean {
    if (process.env.NODE_ENV !== 'test') {
      return false;
    }
    const isMockToken = Boolean(accessToken && typeof accessToken === 'string' && accessToken.startsWith('mock_'));
    const isMockEnv = process.env.WHATSAPP_MOCK_OUTBOUND === 'true';
    return isMockToken || isMockEnv;
  }

  /**
   * INVARIANT: Injected mock handlers are strictly restricted to test mode (NODE_ENV === 'test').
   */
  public isTestMockInjectionAllowed(): boolean {
    return process.env.NODE_ENV === 'test';
  }

  public setMockTemplateHandler(
    handler:
      | ((
          params: GetMessageTemplatesProviderParams,
          url?: string
        ) => Promise<{ data: MetaTemplateData[]; paging?: { next?: string } } | MetaTemplateData[]>)
      | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockTemplateHandler = handler;
  }

  public setMockHealthHandler(
    handler: ((params: CheckWabaHealthParams) => Promise<WabaHealthResult>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockHealthHandler = handler;
  }

  public setMockTemplateCreationHandler(
    handler: ((params: CreateMessageTemplateParams) => Promise<CreateMessageTemplateResult>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockTemplateCreationHandler = handler;
  }

  public setMockTemplateDeletionHandler(
    handler: ((params: DeleteMessageTemplateParams) => Promise<DeleteMessageTemplateResult>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockTemplateDeletionHandler = handler;
  }

  public setMockUploadMediaHandler(
    handler: ((params: UploadMediaProviderParams) => Promise<UploadMediaProviderResult>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockUploadMediaHandler = handler;
  }

  public setMockMediaMetadataHandler(
    handler: ((params: GetMediaMetadataParams) => Promise<MediaMetadataResult>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockMediaMetadataHandler = handler;
  }

  public setMockDownloadMediaHandler(
    handler: ((params: DownloadMediaParams) => Promise<{ buffer: Buffer; contentType: string }>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockDownloadMediaHandler = handler;
  }

  public setMockTemplateSampleMediaHandler(
    handler: ((params: UploadTemplateSampleMediaParams) => Promise<UploadTemplateSampleMediaResult>) | null
  ): void {
    if (process.env.NODE_ENV !== 'test' && handler !== null) {
      throw new Error('Test mock handler injection is strictly forbidden outside NODE_ENV=test');
    }
    this.mockTemplateSampleMediaHandler = handler;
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

    // Support simulated mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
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

    const payload: any = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/[^0-9]/g, ''), // Normalize recipient to digits only
      type: 'text',
      text: {
        preview_url: false,
        body: text,
      },
    };

    if (params.context?.message_id) {
      payload.context = { message_id: params.context.message_id };
    }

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
   * Sends an outbound interactive quick-reply button message through Meta's WhatsApp Cloud API.
   * Endpoint: POST https://graph.facebook.com/{version}/{phone_number_id}/messages
   * Meta Constraints:
   * - Buttons count: 1 to 3
   * - Button title: <= 20 chars
   * - Button ID: <= 256 chars, unique
   * - Body text: <= 1024 chars
   * - Header/footer: text only, <= 60 chars
   */
  public async sendInteractiveButtonMessage(
    params: SendInteractiveButtonProviderParams
  ): Promise<SendTextMessageProviderResult> {
    this.callCount++;
    const { phoneNumberId, accessToken, to, bodyText, headerText, footerText, buttons } = params;

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing phoneNumberId', 400);
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing WhatsApp accessToken', 400);
    }

    if (!to || typeof to !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing recipient phone number', 400);
    }

    if (!bodyText || typeof bodyText !== 'string' || bodyText.trim() === '') {
      throw new WhatsAppCloudApiError('Interactive message body text cannot be empty', 400);
    }

    if (bodyText.length > 1024) {
      throw new WhatsAppCloudApiError('Interactive message body text exceeds maximum length of 1024 characters', 400);
    }

    if (!Array.isArray(buttons) || buttons.length === 0) {
      throw new WhatsAppCloudApiError('At least one button is required for interactive button message', 400);
    }

    if (buttons.length > 3) {
      throw new WhatsAppCloudApiError('WhatsApp Cloud API allows a maximum of 3 buttons for interactive button messages', 400);
    }

    const buttonIds = new Set<string>();
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i];
      if (!b.id || typeof b.id !== 'string' || b.id.trim() === '') {
        throw new WhatsAppCloudApiError(`Button ID at index ${i} cannot be empty`, 400);
      }
      if (b.id.length > 256) {
        throw new WhatsAppCloudApiError(`Button ID "${b.id}" exceeds 256 characters`, 400);
      }
      if (buttonIds.has(b.id)) {
        throw new WhatsAppCloudApiError(`Duplicate button ID "${b.id}". Button IDs must be unique.`, 400);
      }
      buttonIds.add(b.id);

      if (!b.title || typeof b.title !== 'string' || b.title.trim() === '') {
        throw new WhatsAppCloudApiError(`Button title for button ID "${b.id}" cannot be empty`, 400);
      }
      if (b.title.length > 20) {
        throw new WhatsAppCloudApiError(`Button title "${b.title}" exceeds maximum length of 20 characters`, 400);
      }
    }

    // Support simulated mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
      const mockMessageId = `wamid.outbound_interactive_mock_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      logger.info(`[WhatsAppCloudApi] Simulated outbound interactive button message for recipient ${to} (Mock ID: ${mockMessageId})`);
      return {
        messageId: mockMessageId,
        status: 'accepted',
        recipientId: to.replace(/[^0-9]/g, ''),
      };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;

    const interactivePayload: any = {
      type: 'button',
      body: {
        text: bodyText,
      },
      action: {
        buttons: buttons.map((b) => ({
          type: 'reply',
          reply: {
            id: b.id,
            title: b.title,
          },
        })),
      },
    };

    if (headerText && typeof headerText === 'string' && headerText.trim() !== '') {
      interactivePayload.header = {
        type: 'text',
        text: headerText.trim().substring(0, 60),
      };
    }

    if (footerText && typeof footerText === 'string' && footerText.trim() !== '') {
      interactivePayload.footer = {
        text: footerText.trim().substring(0, 60),
      };
    }

    const payload: any = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/[^0-9]/g, ''),
      type: 'interactive',
      interactive: interactivePayload,
    };

    if (params.context?.message_id) {
      payload.context = { message_id: params.context.message_id };
    }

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
      logger.error(`[WhatsAppCloudApi] Network failure connecting to Graph API for interactive message: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch (parseErr) {
      logger.error(`[WhatsAppCloudApi] Failed to parse Graph API response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Interactive Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `WhatsApp Cloud API Error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    const messageId = responseData?.messages?.[0]?.id;
    if (!messageId) {
      logger.error('[WhatsAppCloudApi] Response missing messages[0].id', responseData);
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

    // Support simulated mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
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

    const payload: any = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/[^0-9]/g, ''),
      type: normalizedType,
      [normalizedType]: mediaObj,
    };

    if (params.context?.message_id) {
      payload.context = { message_id: params.context.message_id };
    }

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
   * Uploads media binary to Meta WhatsApp Cloud API.
   * Endpoint: POST https://graph.facebook.com/{version}/{phoneNumberId}/media
   */
  public async uploadMedia(params: UploadMediaProviderParams): Promise<UploadMediaProviderResult> {
    this.callCount++;
    const { phoneNumberId, accessToken, filename, mimeType } = params;
    let fileBuffer = params.fileBuffer;

    if (!fileBuffer && params.filePath) {
      try {
        fileBuffer = await fs.promises.readFile(params.filePath);
      } catch (readErr: any) {
        throw new WhatsAppCloudApiError(`Failed to read temporary file: ${readErr.message}`, 500);
      }
    }

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing phoneNumberId', 400);
    }
    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }
    if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
      throw new WhatsAppCloudApiError('File buffer cannot be empty', 400);
    }
    if (!mimeType || typeof mimeType !== 'string') {
      throw new WhatsAppCloudApiError('MIME type must be provided for media upload', 400);
    }

    if (this.mockUploadMediaHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockUploadMediaHandler({ ...params, fileBuffer });
    }

    if (this.isMockTransportActive(accessToken)) {
      const mockMediaId = `wamid.media_mock_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      logger.info(`[WhatsAppCloudApi] Simulated media upload (${filename || 'file'}, ${mimeType}) -> Mock ID: ${mockMediaId}`);
      return { mediaId: mockMediaId };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${phoneNumberId}/media`;

    const formData = new FormData();
    const fileBlob = new Blob([fileBuffer], { type: mimeType });
    formData.append('file', fileBlob, filename || 'file');
    formData.append('type', mimeType);
    formData.append('messaging_product', 'whatsapp');

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: formData,
        signal: AbortSignal.timeout(30000), // 30-second timeout for upload
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure uploading media: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch {
      logger.error(`[WhatsAppCloudApi] Failed to parse media upload response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Media Upload Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API media upload error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    const mediaId = responseData?.id;
    if (!mediaId) {
      logger.error('[WhatsAppCloudApi] Malformed Meta media upload response: missing id', responseData);
      throw new WhatsAppCloudApiError('WhatsApp Cloud API media upload response did not contain an id', 502);
    }

    return { mediaId };
  }

  /**
   * Uploads sample media for a message template using Meta's Resumable Upload API.
   * Step 1: POST https://graph.facebook.com/{version}/{appId}/uploads
   * Step 2: POST https://graph.facebook.com/{version}/{uploadSessionId}
   * Returns: { headerHandle: response.h }
   */
  public async uploadTemplateSampleMedia(
    params: UploadTemplateSampleMediaParams
  ): Promise<UploadTemplateSampleMediaResult> {
    this.callCount++;
    const { accessToken, filename, mimeType, fileBuffer } = params;

    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }
    if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
      throw new WhatsAppCloudApiError('File buffer cannot be empty', 400);
    }
    if (!mimeType || typeof mimeType !== 'string') {
      throw new WhatsAppCloudApiError('MIME type must be provided for template sample media upload', 400);
    }

    if (this.mockTemplateSampleMediaHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockTemplateSampleMediaHandler(params);
    }

    if (this.isMockTransportActive(accessToken)) {
      const mockHandle = `4::mock_header_handle_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      logger.info(
        `[WhatsAppCloudApi] Simulated template sample upload (${filename || 'file'}, ${mimeType}) -> Handle: ${mockHandle}`
      );
      return { headerHandle: mockHandle };
    }

    const version = this.getGraphApiVersion();
    const appId = params.appId || process.env.META_APP_ID;
    if (!appId) {
      throw new WhatsAppCloudApiError('META_APP_ID is required to create a resumable upload session with Meta', 400);
    }

    // 1. Create Resumable Upload Session
    const sessionUrl = `https://graph.facebook.com/${version}/${appId}/uploads`;
    let sessionRes: Response;
    try {
      sessionRes = await fetch(sessionUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          file_name: filename || 'attachment',
          file_length: fileBuffer.length,
          file_type: mimeType,
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure creating upload session: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let sessionData: any;
    try {
      sessionData = await sessionRes.json();
    } catch {
      throw new WhatsAppCloudApiError(
        `Invalid JSON response from WhatsApp Cloud API upload session (HTTP ${sessionRes.status})`,
        502
      );
    }

    if (!sessionRes.ok || sessionData?.error) {
      const errorObj = sessionData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${sessionRes.status}`;
      logger.error(`[WhatsAppCloudApi] Meta Cloud API Upload Session Error (HTTP ${sessionRes.status})`, {
        code: errorObj.code,
        message: this.sanitize(errorMessage),
      });
      throw new WhatsAppCloudApiError(
        `Meta upload session error: ${this.sanitize(errorMessage)}`,
        sessionRes.status,
        errorObj.code,
        errorObj.fbtrace_id
      );
    }

    const uploadSessionId = sessionData.id;
    if (!uploadSessionId) {
      throw new WhatsAppCloudApiError('Meta upload session response did not contain an upload session ID', 502);
    }

    // 2. Upload Binary File to the Session
    const uploadUrl = `https://graph.facebook.com/${version}/${uploadSessionId}`;
    let uploadRes: Response;
    try {
      uploadRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          Authorization: `OAuth ${accessToken}`,
          file_offset: '0',
          'Content-Type': mimeType,
        },
        body: fileBuffer,
        signal: AbortSignal.timeout(60000),
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network failure uploading binary to session: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error uploading file to Meta: ${this.sanitize(errMsg)}`, 502);
    }

    let uploadData: any;
    try {
      uploadData = await uploadRes.json();
    } catch {
      throw new WhatsAppCloudApiError(`Invalid JSON response from Meta file upload (HTTP ${uploadRes.status})`, 502);
    }

    if (!uploadRes.ok || uploadData?.error) {
      const errorObj = uploadData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${uploadRes.status}`;
      logger.error(`[WhatsAppCloudApi] Meta Cloud API Binary Upload Error (HTTP ${uploadRes.status})`, {
        code: errorObj.code,
        message: this.sanitize(errorMessage),
      });
      throw new WhatsAppCloudApiError(
        `Meta binary upload error: ${this.sanitize(errorMessage)}`,
        uploadRes.status,
        errorObj.code,
        errorObj.fbtrace_id
      );
    }

    const headerHandle = uploadData.h;
    if (!headerHandle) {
      throw new WhatsAppCloudApiError('Meta upload response did not contain a header_handle ("h")', 502);
    }

    return { headerHandle };
  }

  /**
   * Retrieves media metadata (temporary download URL) from Meta Graph API.
   * Endpoint: GET https://graph.facebook.com/{version}/{media_id}
   */
  public async getMediaMetadata(params: GetMediaMetadataParams): Promise<MediaMetadataResult> {
    this.callCount++;
    const { mediaId, accessToken, phoneNumberId } = params;

    if (!mediaId || typeof mediaId !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing mediaId', 400);
    }
    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }

    if (this.mockMediaMetadataHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockMediaMetadataHandler(params);
    }

    if (this.isMockTransportActive(accessToken)) {
      if (mediaId.includes('expired') || mediaId.includes('not_found') || mediaId.includes('unverified_media')) {
        throw new WhatsAppCloudApiError('Media ID has expired or does not exist on WhatsApp Cloud API', 404);
      }
      logger.info(`[WhatsAppCloudApi] Simulated getMediaMetadata for mediaId: ${mediaId}`);
      return {
        id: mediaId,
        url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/mock_${mediaId}`,
        mimeType: 'image/jpeg',
        fileSize: 1024,
      };
    }

    const version = this.getGraphApiVersion();
    const queryParam = phoneNumberId ? `?phone_number_id=${encodeURIComponent(phoneNumberId)}` : '';
    const url = `https://graph.facebook.com/${version}/${mediaId}${queryParam}`;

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
      logger.error(`[WhatsAppCloudApi] Network failure fetching media metadata: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(`Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch {
      logger.error(`[WhatsAppCloudApi] Failed to parse media metadata response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(`Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`, 502);
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code;
      const fbtraceId = errorObj.fbtrace_id;

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Media Metadata Error (HTTP ${response.status})`, {
        code: errorCode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API media metadata error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId
      );
    }

    return {
      id: responseData.id || mediaId,
      url: responseData.url,
      mimeType: responseData.mime_type,
      fileSize: responseData.file_size,
      sha256: responseData.sha256,
    };
  }

  /**
   * Strictly validates that a media download URL uses HTTPS, has no embedded credentials,
   * standard port, and resolves to an allowed Meta CDN domain.
   */
  public validateMediaDownloadUrl(rawUrl: string): URL {
    if (!rawUrl || typeof rawUrl !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing media download URL', 400);
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new WhatsAppCloudApiError('Invalid media download URL structure', 400);
    }

    // 1. Enforce HTTPS only (reject http:, file:, gopher:, etc.)
    if (parsed.protocol !== 'https:') {
      throw new WhatsAppCloudApiError('Media download URL must use HTTPS protocol', 403);
    }

    // 2. Reject credentials in URL
    if (parsed.username || parsed.password) {
      throw new WhatsAppCloudApiError('Media download URL must not contain credentials', 403);
    }

    // 3. Reject non-standard ports
    if (parsed.port && parsed.port !== '443') {
      throw new WhatsAppCloudApiError('Media download URL must use standard HTTPS port 443', 403);
    }

    // 4. Normalize and validate hostname against explicit Meta lookaside/CDN endpoints
    const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.startsWith('[') || hostname.includes(':')) {
      throw new WhatsAppCloudApiError('Direct IP addresses are not permitted for media download', 403);
    }

    const ALLOWED_HOST_PATTERNS = [
      /^lookaside\.fbsbx\.com$/,
      /^[a-z0-9-]+\.fbsbx\.com$/,
      /^([a-z0-9-]+\.)+fbcdn\.net$/,
      /^fbcdn\.net$/,
      /^([a-z0-9-]+\.)+whatsapp\.net$/,
      /^whatsapp\.net$/,
      /^graph\.facebook\.com$/,
    ];

    const isAllowed = ALLOWED_HOST_PATTERNS.some((pattern) => pattern.test(hostname));

    if (!isAllowed) {
      logger.warn(`[WhatsAppCloudApi] Blocked untrusted download URL host: ${hostname}`);
      throw new WhatsAppCloudApiError('Untrusted media download host', 403);
    }

    return parsed;
  }

  /**
   * Downloads media binary directly from Meta's authorized lookaside CDN.
   * Strictly validates host domain, prevents redirect-based SSRF, and enforces size bounds.
   */
  public async downloadMedia(params: DownloadMediaParams): Promise<{ buffer: Buffer; contentType: string }> {
    this.callCount++;
    const { url, accessToken } = params;

    if (!url || typeof url !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing media download URL', 400);
    }
    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }

    // SSRF Guard: strictly validate initial download URL
    this.validateMediaDownloadUrl(url);

    if (this.mockDownloadMediaHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockDownloadMediaHandler(params);
    }

    if (this.isMockTransportActive(accessToken)) {
      logger.info(`[WhatsAppCloudApi] Simulated downloadMedia for URL: ${url}`);
      return {
        buffer: Buffer.from('MOCK_MEDIA_BINARY_PAYLOAD'),
        contentType: 'image/jpeg',
      };
    }

    const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024; // 100 MB max bound
    let currentUrl = url;
    let redirectCount = 0;
    const maxRedirects = 3;
    let response: Response;

    while (true) {
      // Validate every target URL before fetching
      this.validateMediaDownloadUrl(currentUrl);

      // Only send Bearer token to Meta Graph/Lookaside domains, not to downstream CDNs
      const currentHost = new URL(currentUrl).hostname.toLowerCase();
      const headers: Record<string, string> = {};
      if (
        currentHost === 'graph.facebook.com' ||
        currentHost === 'lookaside.fbsbx.com' ||
        currentHost.endsWith('.fbsbx.com')
      ) {
        headers['Authorization'] = `Bearer ${accessToken}`;
      }

      try {
        response = await fetch(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual', // Strictly manual redirect handling to prevent token leakage and SSRF bypass!
          signal: AbortSignal.timeout(30000), // 30-second timeout for binary download
        });
      } catch (networkErr: unknown) {
        const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
        logger.error(`[WhatsAppCloudApi] Network failure downloading media: ${this.sanitize(errMsg)}`);
        throw new WhatsAppCloudApiError(`Network error downloading media from WhatsApp Cloud API: ${this.sanitize(errMsg)}`, 502);
      }

      // Check for redirect status codes (301, 302, 303, 307, 308)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        redirectCount++;
        if (redirectCount > maxRedirects) {
          throw new WhatsAppCloudApiError('Too many redirects encountered while downloading media', 502);
        }

        const location = response.headers.get('location');
        if (!location) {
          throw new WhatsAppCloudApiError('Redirect response missing Location header', 502);
        }

        const resolvedRedirect = new URL(location, currentUrl);
        // Validates target host, protocol, and scheme against allowlist
        this.validateMediaDownloadUrl(resolvedRedirect.toString());
        currentUrl = resolvedRedirect.toString();
        continue;
      }

      break;
    }

    if (!response.ok) {
      throw new WhatsAppCloudApiError(
        `Meta WhatsApp CDN returned HTTP ${response.status}`,
        response.status
      );
    }

    // Verify declared Content-Length where available
    const declaredLength = response.headers.get('content-length');
    if (declaredLength) {
      const parsedLen = parseInt(declaredLength, 10);
      if (!isNaN(parsedLen) && parsedLen > MAX_DOWNLOAD_BYTES) {
        throw new WhatsAppCloudApiError('Declared file size exceeds maximum limit (100 MB)', 413);
      }
    }

    // Stream response body with enforced active streaming byte bound (protects heap memory against unbounded chunked bodies)
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    if (response.body && typeof (response.body as any).getReader === 'function') {
      const reader = (response.body as any).getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > MAX_DOWNLOAD_BYTES) {
            await reader.cancel();
            throw new WhatsAppCloudApiError('Downloaded media payload exceeds maximum limit of 100 MB', 413);
          }
          chunks.push(Buffer.from(value));
        }
      } catch (streamErr) {
        try {
          await reader.cancel();
        } catch {}
        throw streamErr;
      }
    } else {
      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength > MAX_DOWNLOAD_BYTES) {
        throw new WhatsAppCloudApiError('Downloaded media payload exceeds maximum limit of 100 MB', 413);
      }
      chunks.push(Buffer.from(arrayBuf));
      totalBytes = arrayBuf.byteLength;
    }

    if (totalBytes === 0) {
      throw new WhatsAppCloudApiError('Downloaded media payload was empty', 502);
    }

    const contentType = response.headers.get('content-type') || 'application/octet-stream';

    return {
      buffer: Buffer.concat(chunks),
      contentType,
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
    if (this.mockTemplateHandler && this.isTestMockInjectionAllowed()) {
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

    // 2. Support simulated mock mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
      logger.info(`[WhatsAppCloudApi] Simulated template list retrieval for WABA: ${wabaId}`);
      let mockList: MetaTemplateData[] = [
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

      if (params.name) {
        mockList = mockList.filter((t) => t.name.toLowerCase() === params.name!.toLowerCase());
      }

      return mockList;
    }

    // 3. Real Meta Graph API call with complete pagination
    const version = this.getGraphApiVersion();
    let currentUrl: string | null = `https://graph.facebook.com/${version}/${wabaId}/message_templates?limit=${limit}&fields=id,name,status,category,language,components,quality_score,rejected_reason`;
    if (params.name) {
      currentUrl += `&name=${encodeURIComponent(params.name)}`;
    }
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

    // Support simulated mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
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
    if (params.headerImage && (params.headerImage.id || params.headerImage.link)) {
      const imageParam: Record<string, string> = {};
      if (params.headerImage.id) {
        imageParam.id = params.headerImage.id;
      } else if (params.headerImage.link) {
        imageParam.link = params.headerImage.link;
      }
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'image',
            image: imageParam,
          },
        ],
      });
    } else if (params.headerVideo && (params.headerVideo.id || params.headerVideo.link)) {
      const videoParam: Record<string, string> = {};
      if (params.headerVideo.id) {
        videoParam.id = params.headerVideo.id;
      } else if (params.headerVideo.link) {
        videoParam.link = params.headerVideo.link;
      }
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'video',
            video: videoParam,
          },
        ],
      });
    } else if (params.headerDocument && (params.headerDocument.id || params.headerDocument.link)) {
      const docParam: Record<string, string> = {};
      if (params.headerDocument.id) {
        docParam.id = params.headerDocument.id;
      } else if (params.headerDocument.link) {
        docParam.link = params.headerDocument.link;
      }
      if (params.headerDocument.filename) {
        docParam.filename = params.headerDocument.filename;
      }
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'document',
            document: docParam,
          },
        ],
      });
    }

    if (Array.isArray(parameters) && parameters.length > 0) {
      components.push({
        type: 'body',
        parameters: parameters.map((param) => ({
          type: 'text',
          text: String(param),
        })),
      });
    }

    if (params.limitedTimeOffer && typeof params.limitedTimeOffer.expirationTimeMs === 'number') {
      components.push({
        type: 'limited_time_offer',
        parameters: [
          {
            type: 'limited_time_offer',
            limited_time_offer: {
              expiration_time_ms: params.limitedTimeOffer.expirationTimeMs,
            },
          },
        ],
      });
    }

    if (Array.isArray(params.buttons) && params.buttons.length > 0) {
      params.buttons.forEach((btn, btnIdx) => {
        const subType = (btn.subType || btn.type || '').toLowerCase();
        const indexStr = String(btn.index !== undefined ? btn.index : btnIdx);
        if (subType === 'copy_code') {
          components.push({
            type: 'button',
            sub_type: 'copy_code',
            index: indexStr,
            parameters: [
              {
                type: 'coupon_code',
                coupon_code: btn.couponCode || '',
              },
            ],
          });
        } else if (subType === 'quick_reply') {
          components.push({
            type: 'button',
            sub_type: 'quick_reply',
            index: indexStr,
            parameters: [
              {
                type: 'payload',
                payload: btn.payload || '',
              },
            ],
          });
        } else if (subType === 'url') {
          components.push({
            type: 'button',
            sub_type: 'url',
            index: indexStr,
            parameters: [
              {
                type: 'text',
                text: btn.text || btn.payload || '',
              },
            ],
          });
        }
      });
    }

    if (Array.isArray(params.carouselCards) && params.carouselCards.length > 0) {
      const cards = params.carouselCards.map((card, idx) => {
        const cardIndex = typeof card.cardIndex === 'number' ? card.cardIndex : idx;
        const cardComponents: any[] = [];

        if (card.headerImage && (card.headerImage.id || card.headerImage.link)) {
          const imageParam: Record<string, string> = {};
          if (card.headerImage.id) {
            imageParam.id = card.headerImage.id;
          } else if (card.headerImage.link) {
            imageParam.link = card.headerImage.link;
          }
          cardComponents.push({
            type: 'header',
            parameters: [
              {
                type: 'image',
                image: imageParam,
              },
            ],
          });
        } else if (card.headerVideo && (card.headerVideo.id || card.headerVideo.link)) {
          const videoParam: Record<string, string> = {};
          if (card.headerVideo.id) {
            videoParam.id = card.headerVideo.id;
          } else if (card.headerVideo.link) {
            videoParam.link = card.headerVideo.link;
          }
          cardComponents.push({
            type: 'header',
            parameters: [
              {
                type: 'video',
                video: videoParam,
              },
            ],
          });
        }

        if (Array.isArray(card.parameters) && card.parameters.length > 0) {
          cardComponents.push({
            type: 'body',
            parameters: card.parameters.map((param) => ({
              type: 'text',
              text: String(param),
            })),
          });
        }

        if (Array.isArray(card.buttons) && card.buttons.length > 0) {
          card.buttons.forEach((btn, btnIdx) => {
            const subType = (btn.subType || btn.type || 'quick_reply').toLowerCase();
            const indexStr = String(btn.index !== undefined ? btn.index : btnIdx);
            if (subType === 'quick_reply') {
              cardComponents.push({
                type: 'button',
                sub_type: 'quick_reply',
                index: indexStr,
                parameters: [
                  {
                    type: 'payload',
                    payload: btn.payload || '',
                  },
                ],
              });
            } else if (subType === 'url') {
              cardComponents.push({
                type: 'button',
                sub_type: 'url',
                index: indexStr,
                parameters: [
                  {
                    type: 'text',
                    text: btn.text || btn.payload || '',
                  },
                ],
              });
            }
          });
        }

        return {
          card_index: cardIndex,
          components: cardComponents,
        };
      });

      components.push({
        type: 'carousel',
        cards,
      });
    }

    const payload: any = {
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

    if (params.context?.message_id) {
      payload.context = { message_id: params.context.message_id };
    }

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
    if (this.mockHealthHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockHealthHandler(params);
    }

    // 2. Simulated mock mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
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
   * Verifies accessibility and quality of a WhatsApp Business Phone Number ID.
   * Endpoint: GET https://graph.facebook.com/{version}/{phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating,code_verification_status
   */
  public async checkPhoneNumberHealth(params: CheckPhoneNumberHealthParams): Promise<PhoneNumberHealthResult> {
    this.callCount++;
    const { phoneNumberId, accessToken } = params;

    if (!phoneNumberId || typeof phoneNumberId !== 'string') {
      return {
        valid: false,
        error: {
          code: 400,
          message: 'Invalid or missing phoneNumberId',
          isTransient: false,
          authErrorCode: 'INVALID_PHONE_NUMBER_ID',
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

    if (this.isMockTransportActive(accessToken)) {
      if (accessToken.includes('expired') || accessToken.includes('revoked') || accessToken.includes('invalid')) {
        return {
          valid: false,
          error: {
            code: 190,
            message: 'Error validating access token: Invalid or expired token',
            isTransient: false,
            authErrorCode: 'TOKEN_INVALID',
          },
        };
      }
      return {
        valid: true,
        details: {
          id: phoneNumberId,
          displayPhoneNumber: '+1 555-0199',
          verifiedName: 'Test Verified Business',
          qualityRating: 'GREEN',
          codeVerificationStatus: 'VERIFIED',
        },
      };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating,code_verification_status`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(10000),
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      logger.error(`[WhatsAppCloudApi] Network error checking phone number health: ${this.sanitize(errMsg)}`);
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
      const rawMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      return {
        valid: false,
        error: {
          code,
          message: this.sanitize(rawMessage),
          isTransient: response.status >= 500 || [4, 17, 32, 613, 80007].includes(code),
          authErrorCode: code === 190 ? 'TOKEN_INVALID' : 'PROVIDER_ERROR',
        },
      };
    }

    return {
      valid: true,
      details: {
        id: responseData.id || phoneNumberId,
        displayPhoneNumber: responseData.display_phone_number,
        verifiedName: responseData.verified_name,
        qualityRating: responseData.quality_rating,
        codeVerificationStatus: responseData.code_verification_status,
      },
    };
  }

  /**
   * Verifies webhook subscription state for a WhatsApp Business Account.
   * Endpoint: GET https://graph.facebook.com/{version}/{waba_id}/subscribed_apps
   */
  public async checkWebhookSubscription(params: CheckWebhookSubscriptionParams): Promise<WebhookSubscriptionResult> {
    this.callCount++;
    const { wabaId, accessToken } = params;

    if (!wabaId || !accessToken) {
      return { valid: false, error: { message: 'Missing parameters', isTransient: false } };
    }

    if (this.isMockTransportActive(accessToken)) {
      return { valid: true, isSubscribed: true };
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${wabaId}/subscribed_apps`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(10000),
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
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
      return { valid: false, error: { message: 'Non-JSON response from Meta', isTransient: response.status >= 500 } };
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      return {
        valid: false,
        error: {
          code: errorObj.code || response.status,
          message: this.sanitize(errorObj.message || `Graph API returned HTTP ${response.status}`),
          isTransient: response.status >= 500,
        },
      };
    }

    const apps = Array.isArray(responseData?.data) ? responseData.data : [];
    return {
      valid: true,
      isSubscribed: apps.length > 0,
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
    if (this.mockTemplateCreationHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockTemplateCreationHandler(params);
    }

    // 2. Simulated mock mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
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

  /**
   * Deletes a WhatsApp message template from Meta WhatsApp Business Platform.
   * Endpoint: DELETE https://graph.facebook.com/{version}/{waba_id}/message_templates?name={name}&hsm_id={hsm_id}
   */
  public async deleteMessageTemplate(
    params: DeleteMessageTemplateParams
  ): Promise<DeleteMessageTemplateResult> {
    this.callCount++;
    const { wabaId, accessToken, name, templateId } = params;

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
    if (this.mockTemplateDeletionHandler && this.isTestMockInjectionAllowed()) {
      return await this.mockTemplateDeletionHandler(params);
    }

    // 2. Simulated mock mode strictly restricted to test mode (NODE_ENV === 'test')
    if (this.isMockTransportActive(accessToken)) {
      if (name.includes('err_not_found') || accessToken.includes('err_not_found')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Template not found (#100)',
          404,
          100,
          undefined,
          33,
          true
        );
      }
      if (name.includes('err_waba_perm') || accessToken.includes('err_waba_perm')) {
        throw new WhatsAppCloudApiError(
          'Meta WhatsApp Cloud API error: (#100) Need permission on either WhatsApp Business Account or owner/shared business.',
          403,
          100
        );
      }
      if (name.includes('err_perm') || accessToken.includes('err_perm')) {
        throw new WhatsAppCloudApiError(
          'Meta API error: Permission denied (#200)',
          403,
          200
        );
      }
      if (name.includes('err_expired') || accessToken.includes('err_expired')) {
        throw new WhatsAppCloudApiError(
          'Meta WhatsApp Cloud API error: (#190) Error validating access token: Session has expired.',
          401,
          190,
          undefined,
          463
        );
      }
      if (name.includes('err_timeout') || accessToken.includes('err_timeout')) {
        throw new WhatsAppCloudApiError(
          'Network error communicating with WhatsApp Cloud API: Request timed out',
          504
        );
      }

      logger.info(
        `[WhatsAppCloudApi] Simulated template deletion "${name}" (hsm_id: ${templateId || 'all'}) for WABA: ${wabaId}`
      );
      return { success: true };
    }

    // 3. Real Meta Graph API call
    const version = this.getGraphApiVersion();
    const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(wabaId)}/message_templates`);
    url.searchParams.set('name', name);
    if (templateId) {
      url.searchParams.set('hsm_id', templateId);
    }

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(15000), // 15-second timeout
      });
    } catch (networkErr: unknown) {
      const errMsg = networkErr instanceof Error ? networkErr.message : String(networkErr);
      const isTimeout = errMsg.toLowerCase().includes('time') || errMsg.toLowerCase().includes('abort');
      logger.error(`[WhatsAppCloudApi] Network failure deleting template: ${this.sanitize(errMsg)}`);
      throw new WhatsAppCloudApiError(
        `Network error communicating with WhatsApp Cloud API: ${this.sanitize(errMsg)}`,
        isTimeout ? 504 : 502
      );
    }

    let responseData: any;
    try {
      responseData = await response.json();
    } catch {
      logger.error(`[WhatsAppCloudApi] Failed to parse template deletion response as JSON: HTTP ${response.status}`);
      throw new WhatsAppCloudApiError(
        `Invalid JSON response from WhatsApp Cloud API (HTTP ${response.status})`,
        502
      );
    }

    if (!response.ok || responseData?.error) {
      const errorObj = responseData?.error || {};
      const errorMessage = errorObj.message || `Graph API returned HTTP ${response.status}`;
      const errorCode = errorObj.code || response.status;
      const errorSubcode = errorObj.error_subcode;
      const fbtraceId = errorObj.fbtrace_id;

      const isNotFound =
        response.status === 404 ||
        errorSubcode === 33 ||
        errorMessage.toLowerCase().includes('not found') ||
        errorMessage.toLowerCase().includes('does not exist') ||
        errorMessage.toLowerCase().includes('unsupported delete request');

      logger.error(`[WhatsAppCloudApi] Meta Cloud API Template Deletion Error (HTTP ${response.status})`, {
        code: errorCode,
        subcode: errorSubcode,
        message: this.sanitize(errorMessage),
        fbtrace_id: fbtraceId,
      });

      throw new WhatsAppCloudApiError(
        `Meta WhatsApp Cloud API error: ${this.sanitize(errorMessage)}`,
        response.status,
        errorCode,
        fbtraceId,
        errorSubcode,
        isNotFound,
        errorObj
      );
    }

    return {
      success: responseData?.success === true || response.status === 200,
    };
  }

  /**
   * Retrieves effective granted OAuth permissions for a Meta access token.
   * Endpoint: GET https://graph.facebook.com/{version}/me/permissions
   */
  public async getTokenPermissions(accessToken: string): Promise<string[]> {
    this.callCount++;
    if (!accessToken || typeof accessToken !== 'string') {
      throw new WhatsAppCloudApiError('Invalid or missing accessToken', 400);
    }

    if (this.isMockTransportActive(accessToken)) {
      if (accessToken.includes('missing_perm')) {
        return ['whatsapp_business_messaging'];
      }
      return ['whatsapp_business_management', 'whatsapp_business_messaging'];
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/me/permissions`;

    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) {
        throw new WhatsAppCloudApiError(`Failed to fetch permissions: HTTP ${response.status}`, response.status);
      }

      const data: any = await response.json();
      if (!Array.isArray(data?.data)) {
        return [];
      }

      return data.data
        .filter((p: any) => p.status === 'granted')
        .map((p: any) => String(p.permission));
    } catch (err: any) {
      if (err instanceof WhatsAppCloudApiError) throw err;
      throw new WhatsAppCloudApiError(`Error checking permissions: ${this.sanitize(err.message)}`, 502);
    }
  }

  /**
   * Verifies access to a specific WhatsApp Business Account (WABA).
   * Checks whether the access token can read the WABA's details.
   */
  public async verifyWabaAccess(
    wabaId: string,
    accessToken: string
  ): Promise<{ hasAccess: boolean; details?: any; error?: string }> {
    try {
      const health = await this.checkWabaHealth({ wabaId, accessToken });
      return {
        hasAccess: health.valid,
        details: health.details,
        error: health.error?.message,
      };
    } catch (err: any) {
      return {
        hasAccess: false,
        error: err.message,
      };
    }
  }
}

export interface DeleteMessageTemplateParams {
  wabaId: string;
  accessToken: string;
  name: string;
  templateId?: string;
}

export interface DeleteMessageTemplateResult {
  success: boolean;
}

export interface UploadMediaProviderParams {
  phoneNumberId: string;
  accessToken: string;
  fileBuffer?: Buffer;
  filePath?: string;
  filename: string;
  mimeType: string;
}

export interface UploadMediaProviderResult {
  mediaId: string;
}

export interface GetMediaMetadataParams {
  mediaId: string;
  accessToken: string;
  phoneNumberId?: string;
}

export interface MediaMetadataResult {
  id: string;
  url: string;
  mimeType?: string;
  fileSize?: number;
  sha256?: string;
}

export interface DownloadMediaParams {
  url: string;
  accessToken: string;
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
  context?: {
    message_id: string;
  };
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
  name?: string;
}

export interface CarouselCardProviderParam {
  cardIndex: number;
  headerImage?: {
    link?: string;
    id?: string;
  };
  headerVideo?: {
    link?: string;
    id?: string;
  };
  parameters?: string[];
  buttons?: Array<{
    type?: string;
    subType?: string;
    index?: number | string;
    payload?: string;
    text?: string;
  }>;
}

export interface SendTemplateMessageProviderParams {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  templateName: string;
  languageCode: string;
  parameters?: string[];
  headerImage?: {
    link?: string;
    id?: string;
  };
  headerVideo?: {
    link?: string;
    id?: string;
  };
  headerDocument?: {
    link?: string;
    id?: string;
    filename?: string;
  };
  carouselCards?: CarouselCardProviderParam[];
  limitedTimeOffer?: {
    expirationTimeMs?: number;
  };
  buttons?: Array<{
    type?: string;
    subType?: string;
    index?: number | string;
    couponCode?: string;
    payload?: string;
    text?: string;
  }>;
  context?: {
    message_id: string;
  };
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

export interface CheckPhoneNumberHealthParams {
  phoneNumberId: string;
  accessToken: string;
}

export interface PhoneNumberHealthResult {
  valid: boolean;
  details?: {
    id: string;
    displayPhoneNumber?: string;
    verifiedName?: string;
    qualityRating?: string;
    codeVerificationStatus?: string;
  };
  error?: {
    code?: number;
    subcode?: number;
    message: string;
    isTransient: boolean;
    authErrorCode?: string;
  };
}

export interface CheckWebhookSubscriptionParams {
  wabaId: string;
  accessToken: string;
}

export interface WebhookSubscriptionResult {
  valid: boolean;
  isSubscribed?: boolean;
  subscribed?: boolean;
  subscribedAppsCount?: number;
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

export interface UploadTemplateSampleMediaParams {
  wabaId?: string;
  appId?: string;
  accessToken: string;
  filename: string;
  mimeType: string;
  fileBuffer: Buffer;
}

export interface UploadTemplateSampleMediaResult {
  headerHandle: string;
}

export const whatsappCloudApiService = new WhatsAppCloudApiService();


