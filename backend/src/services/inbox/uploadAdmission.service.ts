import fs from 'fs';
import path from 'path';
import { logger } from '../../utils/logger';

export interface AdmissionTicket {
  ticketId: string;
  sizeBytes: number;
  release: () => void;
}

export class UploadAdmissionService {
  private activeUploads = 0;
  private activeBytes = 0;
  private readonly maxConcurrentUploads: number;
  private readonly maxAggregateBytes: number;

  constructor(options: { maxConcurrentUploads?: number; maxAggregateBytes?: number } = {}) {
    this.maxConcurrentUploads = options.maxConcurrentUploads || 10;
    this.maxAggregateBytes = options.maxAggregateBytes || 500 * 1024 * 1024; // 500 MB default
  }

  /**
   * Attempts to acquire an admission ticket for an incoming upload.
   * Enforces concurrent upload limits and aggregate disk buffer caps without external infrastructure.
   */
  public acquire(estimatedBytes = 0): AdmissionTicket {
    if (this.activeUploads >= this.maxConcurrentUploads) {
      const err: any = new Error(
        `Upload concurrency limit reached (${this.maxConcurrentUploads} active uploads). Please retry shortly.`
      );
      err.code = 'UPLOAD_CONCURRENCY_EXCEEDED';
      err.statusCode = 429;
      throw err;
    }

    if (estimatedBytes > 0 && this.activeBytes + estimatedBytes > this.maxAggregateBytes) {
      const err: any = new Error(
        'Upload storage quota temporarily exhausted. Please retry in a few moments.'
      );
      err.code = 'UPLOAD_STORAGE_QUOTA_EXCEEDED';
      err.statusCode = 503;
      throw err;
    }

    this.activeUploads++;
    this.activeBytes += estimatedBytes;
    const ticketId = `ticket_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeUploads = Math.max(0, this.activeUploads - 1);
      this.activeBytes = Math.max(0, this.activeBytes - estimatedBytes);
    };

    return {
      ticketId,
      sizeBytes: estimatedBytes,
      release,
    };
  }

  /**
   * Returns current load metrics.
   */
  public getMetrics(): { activeUploads: number; activeBytes: number; maxConcurrent: number; maxBytes: number } {
    return {
      activeUploads: this.activeUploads,
      activeBytes: this.activeBytes,
      maxConcurrent: this.maxConcurrentUploads,
      maxBytes: this.maxAggregateBytes,
    };
  }

  /**
   * Resets active counters (primarily for test tear-downs).
   */
  public reset(): void {
    this.activeUploads = 0;
    this.activeBytes = 0;
  }

  /**
   * Scavenges stale temporary files left behind by abrupt process restarts or crashes.
   * Only deletes files older than maxAgeMs (default: 30 minutes), strictly protecting active uploads.
   */
  public async cleanupStaleUploads(
    dirPath: string,
    maxAgeMs = 30 * 60 * 1000
  ): Promise<{ scanned: number; cleaned: number; errors: number }> {
    let scanned = 0;
    let cleaned = 0;
    let errors = 0;

    try {
      if (!fs.existsSync(dirPath)) {
        return { scanned, cleaned, errors };
      }

      const files = await fs.promises.readdir(dirPath);
      const now = Date.now();

      for (const file of files) {
        if (!file.startsWith('upload-') || !file.endsWith('.tmp')) {
          continue;
        }

        scanned++;
        const fullPath = path.join(dirPath, file);

        try {
          const stat = await fs.promises.stat(fullPath);
          const ageMs = now - stat.mtimeMs;

          if (ageMs > maxAgeMs) {
            await fs.promises.unlink(fullPath);
            cleaned++;
            logger.info(`🧹 [UploadAdmission] Cleaned up stale upload file: ${file} (age: ${Math.round(ageMs / 1000)}s)`);
          }
        } catch (statErr) {
          errors++;
          logger.warn(`[UploadAdmission] Failed to check or unlink stale file ${file}:`, statErr);
        }
      }
    } catch (readErr) {
      errors++;
      logger.error('[UploadAdmission] Error scanning upload directory for stale files:', readErr);
    }

    return { scanned, cleaned, errors };
  }
}

export const uploadAdmissionService = new UploadAdmissionService();
export default uploadAdmissionService;
