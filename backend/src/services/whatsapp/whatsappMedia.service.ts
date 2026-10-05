import { logger } from '../../utils/logger';

export interface WhatsAppMediaMetadata {
  id: string;
  mime_type: string;
  sha256?: string;
  file_size?: number;
  url?: string;
}

export interface GetMediaMetadataParams {
  mediaId: string;
  accessToken: string;
}

/**
 * ============================================================================
 * WHATSAPP MEDIA SERVICE ABSTRACTION
 * ============================================================================
 * Handles media retrieval abstractions for Meta WhatsApp Cloud API media.
 *
 * Future Pipeline Responsibility:
 * 1. mediaId -> Meta Graph API GET /{media_id} (retrieves temporary media URL)
 * 2. temporary media URL -> Authenticated streaming download
 * 3. Buffer/Stream -> S3 / Object Storage persistence
 * 4. Stored URL -> Persisted on Message.content.mediaUrl
 *
 * Boundary Rule:
 * In this phase, binary downloading and object storage are NOT executed.
 * Media IDs, MIME types, filenames, captions, and SHA-256 hashes are captured
 * and persisted directly from inbound webhooks.
 * ============================================================================
 */
export class WhatsAppMediaService {
  private getGraphApiVersion(): string {
    return process.env.WHATSAPP_GRAPH_API_VERSION || 'v22.0';
  }

  private sanitize(str: string): string {
    return str.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer ***');
  }

  /**
   * Stub for retrieving media metadata (including temporary download URL) from Meta Graph API.
   * Endpoint: GET https://graph.facebook.com/{version}/{media_id}
   */
  public async getMediaMetadata(params: GetMediaMetadataParams): Promise<WhatsAppMediaMetadata> {
    const { mediaId, accessToken } = params;

    if (!mediaId || typeof mediaId !== 'string') {
      throw new Error('Invalid or missing mediaId');
    }

    if (!accessToken || typeof accessToken !== 'string') {
      throw new Error('Invalid or missing accessToken');
    }

    const version = this.getGraphApiVersion();
    const url = `https://graph.facebook.com/${version}/${mediaId}`;

    logger.debug(`[WhatsAppMediaService] Fetching metadata for mediaId: ${mediaId}`);

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(15000),
      });

      if (!response.ok) {
        throw new Error(`Graph API returned HTTP ${response.status} when fetching media metadata`);
      }

      const data = (await response.json()) as WhatsAppMediaMetadata;
      return data;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error(`[WhatsAppMediaService] Error fetching media metadata: ${this.sanitize(errMsg)}`);
      throw err;
    }
  }
}

export const whatsappMediaService = new WhatsAppMediaService();
