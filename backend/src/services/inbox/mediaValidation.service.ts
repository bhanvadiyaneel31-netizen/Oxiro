import path from 'path';

export type SupportedMediaType = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';

export interface MediaTypeRule {
  type: SupportedMediaType;
  maxSizeBytes: number;
  allowedMimeTypes: string[];
}

export const MEDIA_TYPE_RULES: Record<SupportedMediaType, MediaTypeRule> = {
  IMAGE: {
    type: 'IMAGE',
    maxSizeBytes: 5 * 1024 * 1024, // 5 MB
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
  },
  DOCUMENT: {
    type: 'DOCUMENT',
    maxSizeBytes: 100 * 1024 * 1024, // 100 MB
    allowedMimeTypes: [
      'application/pdf',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'text/plain',
    ],
  },
  AUDIO: {
    type: 'AUDIO',
    maxSizeBytes: 16 * 1024 * 1024, // 16 MB
    allowedMimeTypes: [
      'audio/aac',
      'audio/mp4',
      'audio/mpeg',
      'audio/amr',
      'audio/ogg',
      'audio/ogg; codecs=opus',
    ],
  },
  VIDEO: {
    type: 'VIDEO',
    maxSizeBytes: 16 * 1024 * 1024, // 16 MB
    allowedMimeTypes: ['video/mp4', 'video/3gpp'],
  },
};

const PROHIBITED_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.sh',
  '.bin',
  '.msi',
  '.dll',
  '.com',
  '.vbs',
  '.js',
  '.ts',
  '.py',
  '.elf',
  '.scr',
  '.jar',
  '.apk',
  '.dmg',
  '.iso',
]);

export interface ValidationSuccessResult {
  isValid: true;
  mediaType: SupportedMediaType;
  normalizedMimeType: string;
  sanitizedFilename: string;
  fileSize: number;
  caption?: string;
}

export interface ValidationFailureResult {
  isValid: false;
  error: string;
  code: string;
}

export type MediaValidationResult = ValidationSuccessResult | ValidationFailureResult;

export class MediaValidationService {
  /**
   * Sanitizes a user-supplied filename to prevent path traversal, control character injection,
   * and unsafe characters.
   */
  public sanitizeFilename(rawFilename?: string, fallbackExt: string = 'bin'): string {
    if (!rawFilename || typeof rawFilename !== 'string') {
      return `attachment_${Date.now()}.${fallbackExt}`;
    }

    // Strip directory traversal
    let base = path.basename(rawFilename.trim());

    // Remove null bytes, control characters, and unsafe characters
    base = base.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_');

    // Remove leading dots or hyphens
    base = base.replace(/^[.\-_]+/, '');

    if (!base || base.length === 0) {
      return `attachment_${Date.now()}.${fallbackExt}`;
    }

    // Limit length to 255 characters while preserving extension
    if (base.length > 255) {
      const ext = path.extname(base);
      const nameWithoutExt = base.substring(0, 255 - ext.length);
      base = `${nameWithoutExt}${ext}`;
    }

    return base;
  }

  /**
   * Checks whether the buffer matches known executable binary signatures.
   */
  public isExecutableBinary(buffer: Buffer): boolean {
    if (!buffer || buffer.length < 4) return false;

    // DOS / Windows PE: 'MZ' (0x4D, 0x5A)
    if (buffer[0] === 0x4d && buffer[1] === 0x5a) {
      return true;
    }

    // Linux ELF: 0x7F, 'E', 'L', 'F' (0x7F, 0x45, 0x4C, 0x46)
    if (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
      return true;
    }

    // Mach-O binaries:
    // 0xFEEDFACE, 0xFEEDFACF, 0xCEFAEDFE, 0xCFFAEDFE, 0xCAFEBABE
    const sig32Be = buffer.readUInt32BE(0);
    const sig32Le = buffer.readUInt32LE(0);
    if (
      sig32Be === 0xfeedface ||
      sig32Be === 0xfeedfacf ||
      sig32Be === 0xcafebabe ||
      sig32Le === 0xfeedface ||
      sig32Le === 0xfeedfacf ||
      sig32Le === 0xcafebabe
    ) {
      return true;
    }

    // Shell script '#!' unless AMR audio header ('#!AMR')
    if (buffer[0] === 0x23 && buffer[1] === 0x21) {
      // Check if it's AMR audio
      const isAmr = buffer.length >= 6 && buffer.toString('ascii', 0, 5) === '#!AMR';
      if (!isAmr) {
        return true;
      }
    }

    return false;
  }

  /**
   * Validates that the buffer content matches the expected magic bytes for the declared MIME type.
   */
  public matchesDeclaredMimeType(buffer: Buffer, mimeType: string): boolean {
    if (!buffer || buffer.length === 0) return false;
    const lowerMime = mimeType.toLowerCase().split(';')[0].trim();

    switch (lowerMime) {
      case 'image/jpeg':
        return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

      case 'image/png':
        return (
          buffer.length >= 8 &&
          buffer[0] === 0x89 &&
          buffer[1] === 0x50 &&
          buffer[2] === 0x4e &&
          buffer[3] === 0x47 &&
          buffer[4] === 0x0d &&
          buffer[5] === 0x0a &&
          buffer[6] === 0x1a &&
          buffer[7] === 0x0a
        );

      case 'image/webp':
        return (
          buffer.length >= 12 &&
          buffer.toString('ascii', 0, 4) === 'RIFF' &&
          buffer.toString('ascii', 8, 12) === 'WEBP'
        );

      case 'application/pdf':
        return buffer.length >= 4 && buffer.toString('ascii', 0, 4) === '%PDF';

      case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
        // Modern MS Office documents are ZIP containers starting with PK\x03\x04
        return (
          buffer.length >= 4 &&
          buffer[0] === 0x50 &&
          buffer[1] === 0x4b &&
          buffer[2] === 0x03 &&
          buffer[3] === 0x04
        );

      case 'application/msword':
      case 'application/vnd.ms-excel':
      case 'application/vnd.ms-powerpoint':
        // Legacy Office (Compound File Binary Format: 0xD0CF11E0A1B11AE1) or ZIP
        if (
          buffer.length >= 8 &&
          buffer[0] === 0xd0 &&
          buffer[1] === 0xcf &&
          buffer[2] === 0x11 &&
          buffer[3] === 0xe0
        ) {
          return true;
        }
        return (
          buffer.length >= 4 &&
          buffer[0] === 0x50 &&
          buffer[1] === 0x4b &&
          buffer[2] === 0x03 &&
          buffer[3] === 0x04
        );

      case 'text/plain': {
        // Must not contain binary null characters in the initial chunk (up to 512 bytes)
        const checkLength = Math.min(buffer.length, 512);
        for (let i = 0; i < checkLength; i++) {
          if (buffer[i] === 0) return false;
        }
        return true;
      }

      case 'audio/mpeg':
        // ID3 container or MP3 frame sync (0xFF 0xFB/F3/F2/FA/E0)
        if (buffer.length >= 3 && buffer.toString('ascii', 0, 3) === 'ID3') {
          return true;
        }
        return buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;

      case 'audio/aac':
        if (buffer.length >= 3 && buffer.toString('ascii', 0, 3) === 'ID3') {
          return true;
        }
        return buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xf0) === 0xf0;

      case 'audio/amr':
        return buffer.length >= 6 && buffer.toString('ascii', 0, 5) === '#!AMR';

      case 'audio/ogg':
        return buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'OggS';

      case 'video/mp4':
      case 'audio/mp4':
      case 'video/3gpp':
        // MP4 / M4A / 3GP container: bytes 4-8 are 'ftyp'
        return buffer.length >= 8 && buffer.toString('ascii', 4, 8) === 'ftyp';

      default:
        return true;
    }
  }

  /**
   * Resolves the canonical WhatsApp SupportedMediaType ('IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT')
   * from the verified MIME type.
   */
  public resolveMediaType(mimeType: string): SupportedMediaType | null {
    const cleanMime = mimeType.toLowerCase().split(';')[0].trim();

    if (MEDIA_TYPE_RULES.IMAGE.allowedMimeTypes.includes(cleanMime)) {
      return 'IMAGE';
    }
    if (MEDIA_TYPE_RULES.DOCUMENT.allowedMimeTypes.includes(cleanMime)) {
      return 'DOCUMENT';
    }
    if (MEDIA_TYPE_RULES.AUDIO.allowedMimeTypes.includes(cleanMime)) {
      return 'AUDIO';
    }
    if (MEDIA_TYPE_RULES.VIDEO.allowedMimeTypes.includes(cleanMime)) {
      return 'VIDEO';
    }

    return null;
  }

  /**
   * Performs end-to-end media upload validation against provider constraints, MIME allowlists,
   * file content signatures, executable protections, and caption rules.
   */
  public validateMediaUpload(params: {
    fileBuffer?: Buffer;
    declaredMimeType?: string;
    originalFilename?: string;
    caption?: string;
    requestedType?: string;
    fileSize?: number;
  }): MediaValidationResult {
    const { fileBuffer, declaredMimeType, originalFilename, caption, requestedType, fileSize: explicitFileSize } = params;
    const effectiveFileSize = explicitFileSize !== undefined ? explicitFileSize : (fileBuffer ? fileBuffer.length : 0);

    // 1. File presence check
    if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || effectiveFileSize === 0) {
      return {
        isValid: false,
        error: 'Missing or empty media file',
        code: 'MISSING_FILE',
      };
    }

    // 2. MIME type presence check
    if (!declaredMimeType || typeof declaredMimeType !== 'string') {
      return {
        isValid: false,
        error: 'Declared MIME type is required',
        code: 'MISSING_MIME_TYPE',
      };
    }

    const cleanMime = declaredMimeType.toLowerCase().split(';')[0].trim();

    // 3. Resolve supported media type
    const mediaType = this.resolveMediaType(cleanMime);
    if (!mediaType) {
      return {
        isValid: false,
        error: `Unsupported MIME type: "${cleanMime}". Allowed: JPEG, PNG, WebP, PDF, MS Office, TXT, MP3, AAC, AMR, OGG, MP4, 3GPP.`,
        code: 'UNSUPPORTED_MIME_TYPE',
      };
    }

    // If caller specified an explicit requestedType, ensure it matches
    if (requestedType && requestedType.toUpperCase() !== mediaType) {
      return {
        isValid: false,
        error: `Requested media type "${requestedType}" does not match file MIME type category "${mediaType}"`,
        code: 'MEDIA_TYPE_MISMATCH',
      };
    }

    // 4. File extension and prohibited executable checks
    const sanitizedFilename = this.sanitizeFilename(
      originalFilename,
      cleanMime.split('/')[1] || 'bin'
    );
    const ext = path.extname(sanitizedFilename).toLowerCase();
    if (PROHIBITED_EXTENSIONS.has(ext)) {
      return {
        isValid: false,
        error: `File extension "${ext}" is prohibited for security reasons`,
        code: 'PROHIBITED_FILE_TYPE',
      };
    }

    // Check executable magic bytes
    if (this.isExecutableBinary(fileBuffer)) {
      return {
        isValid: false,
        error: 'Executable and script binary uploads are strictly prohibited',
        code: 'EXECUTABLE_CONTENT_DETECTED',
      };
    }

    // 5. File size limits based on WhatsApp Cloud API provider contract
    const rule = MEDIA_TYPE_RULES[mediaType];
    if (effectiveFileSize > rule.maxSizeBytes) {
      const maxMb = Math.round(rule.maxSizeBytes / (1024 * 1024));
      const fileMb = (effectiveFileSize / (1024 * 1024)).toFixed(2);
      return {
        isValid: false,
        error: `File size (${fileMb} MB) exceeds maximum allowed limit of ${maxMb} MB for ${mediaType} messages`,
        code: 'FILE_SIZE_EXCEEDED',
      };
    }

    // 6. Content signature check
    if (!this.matchesDeclaredMimeType(fileBuffer, cleanMime)) {
      return {
        isValid: false,
        error: `File content signature does not match declared MIME type "${cleanMime}"`,
        code: 'CONTENT_MIME_MISMATCH',
      };
    }

    // 7. Caption validation
    let sanitizedCaption: string | undefined = undefined;
    if (caption && typeof caption === 'string' && caption.trim().length > 0) {
      // Audio does not support captions in WhatsApp Cloud API
      if (mediaType === 'AUDIO') {
        return {
          isValid: false,
          error: 'Audio messages do not support captions in WhatsApp Cloud API',
          code: 'CAPTION_NOT_SUPPORTED',
        };
      }

      if (caption.length > 1024) {
        return {
          isValid: false,
          error: 'Caption exceeds maximum length of 1024 characters',
          code: 'CAPTION_TOO_LONG',
        };
      }

      sanitizedCaption = caption.trim();
    }

    return {
      isValid: true,
      mediaType,
      normalizedMimeType: cleanMime,
      sanitizedFilename,
      fileSize: effectiveFileSize,
      caption: sanitizedCaption,
    };
  }
}

export const mediaValidationService = new MediaValidationService();
