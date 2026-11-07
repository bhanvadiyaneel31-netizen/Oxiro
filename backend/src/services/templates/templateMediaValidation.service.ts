import path from 'path';
import { TemplateMediaHeaderFormat } from '../../models/TemplateMediaAsset';
import { TemplateCategory } from '../../models/Template';

export interface MediaValidationResult {
  valid: boolean;
  detectedMimeType?: string;
  sanitizedFilename?: string;
  sizeBytes?: number;
  error?: string;
}

export class TemplateMediaValidationError extends Error {
  public statusCode: number;
  public code: string;

  constructor(message: string, statusCode: number = 400, code: string = 'MEDIA_VALIDATION_ERROR') {
    super(message);
    this.name = 'TemplateMediaValidationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Binary size limits interpreted as binary megabytes (MiB) in compliance with
 * Meta Graph API WhatsApp Cloud API template specifications:
 * - IMAGE: 5 MiB = 5,242,880 bytes
 * - VIDEO: 16 MiB = 16,777,216 bytes
 * - DOCUMENT: 100 MiB = 104,857,600 bytes
 */
export const MEDIA_SIZE_LIMITS: Record<TemplateMediaHeaderFormat, number> = {
  IMAGE: 5 * 1024 * 1024,      // 5,242,880 bytes
  VIDEO: 16 * 1024 * 1024,     // 16,777,216 bytes
  DOCUMENT: 100 * 1024 * 1024, // 104,857,600 bytes
};

export const ACCEPTED_EXTENSIONS: Record<TemplateMediaHeaderFormat, string[]> = {
  IMAGE: ['.jpg', '.jpeg', '.png'],
  VIDEO: ['.mp4'],
  DOCUMENT: ['.pdf'],
};

export const ACCEPTED_MIME_TYPES: Record<TemplateMediaHeaderFormat, string[]> = {
  IMAGE: ['image/jpeg', 'image/png'],
  VIDEO: ['video/mp4'],
  DOCUMENT: ['application/pdf'],
};

export class TemplateMediaValidationService {
  /**
   * Sanitizes a user-provided filename by stripping directory separators,
   * null bytes, and non-printable or path-traversal characters.
   */
  public sanitizeFilename(filename: string): string {
    if (!filename || typeof filename !== 'string') {
      return 'attachment';
    }
    // Remove null bytes and directory traversal
    const base = path.basename(filename.replace(/\0/g, ''));
    // Replace risky characters with underscores
    const sanitized = base.replace(/[^\w.\-]/g, '_').replace(/_{2,}/g, '_');
    return sanitized.substring(0, 255) || 'attachment';
  }

  /**
   * Detects the true MIME type from the file's binary signature (magic numbers).
   * Does NOT trust the client-supplied Content-Type or file extension.
   */
  public detectMimeTypeFromMagicNumbers(buffer: Buffer): string | null {
    if (!buffer || buffer.length < 4) {
      return null;
    }

    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return 'image/png';
    }

    // PDF: %PDF- (25 50 44 46 2D)
    if (
      buffer.length >= 5 &&
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46 &&
      buffer[4] === 0x2d
    ) {
      return 'application/pdf';
    }

    // MP4: check for 'ftyp' at offset 4 (bytes 4..7: 0x66 0x74 0x79 0x70)
    if (
      buffer.length >= 8 &&
      buffer[4] === 0x66 &&
      buffer[5] === 0x74 &&
      buffer[6] === 0x79 &&
      buffer[7] === 0x70
    ) {
      return 'video/mp4';
    }

    return null;
  }

  /**
   * Asserts whether a given header format is compatible with the template category.
   * Invariant: AUTHENTICATION templates do not support media headers under Meta specifications.
   */
  public assertCategoryHeaderCompatibility(category: TemplateCategory | string, headerFormat: string): void {
    const normCategory = (category || '').toUpperCase();
    const normFormat = (headerFormat || '').toUpperCase();

    if (normCategory === 'AUTHENTICATION' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(normFormat)) {
      throw new TemplateMediaValidationError(
        `Template category AUTHENTICATION does not allow media header format "${headerFormat}". Only TEXT is permitted.`,
        400,
        'INCOMPATIBLE_CATEGORY_HEADER'
      );
    }
  }

  /**
   * Validates file bytes, magic number signature, size boundaries, extension, and header format compatibility.
   */
  public validateMediaFile(params: {
    headerFormat: TemplateMediaHeaderFormat;
    originalFilename: string;
    sizeBytes: number;
    initialBuffer: Buffer;
    category?: TemplateCategory | string;
  }): { detectedMimeType: string; sanitizedFilename: string } {
    const { headerFormat, originalFilename, sizeBytes, initialBuffer, category } = params;

    const validFormats: TemplateMediaHeaderFormat[] = ['IMAGE', 'VIDEO', 'DOCUMENT'];
    if (!validFormats.includes(headerFormat)) {
      throw new TemplateMediaValidationError(
        `Unsupported media header format "${headerFormat}". Supported formats: ${validFormats.join(', ')}.`,
        400,
        'INVALID_HEADER_FORMAT'
      );
    }

    if (category) {
      this.assertCategoryHeaderCompatibility(category, headerFormat);
    }

    // 1. Check size limits
    if (!sizeBytes || sizeBytes <= 0) {
      throw new TemplateMediaValidationError(
        'Uploaded file is empty (0 bytes). Please upload a valid media file.',
        400,
        'FILE_EMPTY'
      );
    }

    const maxSize = MEDIA_SIZE_LIMITS[headerFormat];
    if (sizeBytes > maxSize) {
      const maxMb = Math.round(maxSize / (1024 * 1024));
      const currentMb = (sizeBytes / (1024 * 1024)).toFixed(2);
      throw new TemplateMediaValidationError(
        `File size (${currentMb} MB) exceeds maximum allowed size of ${maxMb} MB for ${headerFormat} headers.`,
        400,
        'FILE_TOO_LARGE'
      );
    }

    // 2. Sanitize and validate filename extension
    const sanitizedFilename = this.sanitizeFilename(originalFilename);
    const ext = path.extname(sanitizedFilename).toLowerCase();
    const allowedExts = ACCEPTED_EXTENSIONS[headerFormat];

    if (!allowedExts.includes(ext)) {
      throw new TemplateMediaValidationError(
        `File extension "${ext}" is not permitted for ${headerFormat} headers. Accepted extensions: ${allowedExts.join(', ')}.`,
        400,
        'INVALID_FILE_EXTENSION'
      );
    }

    // 3. Inspect binary magic numbers
    const detectedMimeType = this.detectMimeTypeFromMagicNumbers(initialBuffer);
    if (!detectedMimeType) {
      throw new TemplateMediaValidationError(
        `Could not recognize file signature or file is corrupted. Expected valid binary for ${headerFormat} (${allowedExts.join(', ')}).`,
        400,
        'CORRUPTED_OR_UNRECOGNIZED_FILE'
      );
    }

    // 4. Verify detected MIME matches header format
    const allowedMimes = ACCEPTED_MIME_TYPES[headerFormat];
    if (!allowedMimes.includes(detectedMimeType)) {
      throw new TemplateMediaValidationError(
        `File content detected as "${detectedMimeType}", which is incompatible with header format ${headerFormat}. Expected ${allowedMimes.join(', ')}.`,
        400,
        'MIME_HEADER_MISMATCH'
      );
    }

    return {
      detectedMimeType,
      sanitizedFilename,
    };
  }
}

export const templateMediaValidationService = new TemplateMediaValidationService();
export default templateMediaValidationService;
