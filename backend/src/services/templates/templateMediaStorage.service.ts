import crypto from 'crypto';
import mongoose, { Types } from 'mongoose';
import { Readable } from 'stream';
import { TemplateMediaAsset, ITemplateMediaAsset, TemplateMediaHeaderFormat } from '../../models/TemplateMediaAsset';
import { Template } from '../../models/Template';
import { templateMediaValidationService, TemplateMediaValidationError } from './templateMediaValidation.service';
import { logger } from '../../utils/logger';

export interface StoreMediaParams {
  tenantId: string | Types.ObjectId;
  templateId?: string | Types.ObjectId;
  uploaderId?: string | Types.ObjectId;
  headerFormat: TemplateMediaHeaderFormat;
  originalFilename: string;
  buffer: Buffer;
  category?: string;
}

export interface StreamMediaResult {
  stream: mongoose.mongo.GridFSBucketReadStream;
  asset: ITemplateMediaAsset;
}

export class TemplateMediaStorageService {
  private bucket: mongoose.mongo.GridFSBucket | null = null;

  private getBucket(): mongoose.mongo.GridFSBucket {
    if (!mongoose.connection.db) {
      throw new Error('MongoDB connection is not established.');
    }
    if (!this.bucket || (this.bucket as any).s?.db !== mongoose.connection.db) {
      this.bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
        bucketName: 'template_media',
      });
    }
    return this.bucket;
  }

  /**
   * Authoritatively stores a media file in MongoDB GridFS after validating
   * its binary signature, sizes, and compatibility.
   */
  public async storeMedia(params: StoreMediaParams): Promise<ITemplateMediaAsset> {
    const { tenantId, templateId, uploaderId, headerFormat, originalFilename, buffer, category } = params;

    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new TemplateMediaValidationError('Valid tenantId is required for media storage', 400, 'INVALID_TENANT_ID');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));

    // 1. Authoritative byte-level validation
    const { detectedMimeType, sanitizedFilename } = templateMediaValidationService.validateMediaFile({
      headerFormat,
      originalFilename,
      sizeBytes: buffer.length,
      initialBuffer: buffer.subarray(0, 32),
      category,
    });

    // 2. Compute SHA256 checksum
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

    // 3. Stream to MongoDB GridFS
    const bucket = this.getBucket();
    const gridFsFileId = new Types.ObjectId();

    await new Promise<void>((resolve, reject) => {
      const uploadStream = bucket.openUploadStreamWithId(gridFsFileId, sanitizedFilename, {
        metadata: {
          contentType: detectedMimeType,
          tenantId: tenantObjectId.toString(),
          sha256,
          headerFormat,
        },
      });

      const readable = new Readable();
      readable.push(buffer);
      readable.push(null);

      readable
        .pipe(uploadStream)
        .on('finish', () => resolve())
        .on('error', (err) => {
          logger.error(`[TemplateMediaStorage] GridFS upload failed: ${err.message}`);
          reject(err);
        });
    });

    // 4. Create persistent metadata document
    const asset = await TemplateMediaAsset.create({
      tenantId: tenantObjectId,
      templateId: templateId && Types.ObjectId.isValid(String(templateId)) ? new Types.ObjectId(String(templateId)) : undefined,
      gridFsFileId,
      originalFilename: sanitizedFilename,
      detectedMimeType,
      headerFormat,
      sizeBytes: buffer.length,
      sha256,
      storageStatus: 'STORED',
      uploaderId: uploaderId && Types.ObjectId.isValid(String(uploaderId)) ? new Types.ObjectId(String(uploaderId)) : undefined,
    });

    logger.info(
      `[TemplateMediaStorage] Successfully stored ${headerFormat} (${sanitizedFilename}, ${buffer.length} bytes) for tenant: ${tenantId}, assetId: ${asset._id}`
    );

    return asset;
  }

  /**
   * Retrieves an authorized media asset metadata and opens a read stream from GridFS.
   * Strictly enforces tenant isolation: cross-tenant access returns 404 / error.
   */
  public async getMediaStream(
    assetId: string | Types.ObjectId,
    tenantId: string | Types.ObjectId
  ): Promise<StreamMediaResult> {
    if (!assetId || !Types.ObjectId.isValid(String(assetId))) {
      throw new TemplateMediaValidationError('Invalid media asset ID', 400, 'INVALID_ASSET_ID');
    }
    if (!tenantId || !Types.ObjectId.isValid(String(tenantId))) {
      throw new TemplateMediaValidationError('Invalid tenant ID', 400, 'INVALID_TENANT_ID');
    }

    const asset = await TemplateMediaAsset.findOne({
      _id: new Types.ObjectId(String(assetId)),
      tenantId: new Types.ObjectId(String(tenantId)),
      storageStatus: 'STORED',
    });

    if (!asset) {
      throw new TemplateMediaValidationError('Media asset not found for this tenant', 404, 'ASSET_NOT_FOUND');
    }

    const bucket = this.getBucket();
    const stream = bucket.openDownloadStream(asset.gridFsFileId);

    return { stream, asset };
  }

  /**
   * Reads the full binary buffer from GridFS for authorized backend processing (e.g. Meta upload).
   * Strictly enforces tenant isolation.
   */
  public async getMediaBuffer(
    assetId: string | Types.ObjectId,
    tenantId: string | Types.ObjectId
  ): Promise<{ buffer: Buffer; asset: ITemplateMediaAsset }> {
    const { stream, asset } = await this.getMediaStream(assetId, tenantId);

    const chunks: Buffer[] = [];
    return new Promise((resolve, reject) => {
      stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      stream.on('end', () => resolve({ buffer: Buffer.concat(chunks), asset }));
      stream.on('error', (err) => reject(err));
    });
  }

  /**
   * Safely marks a media asset deleted and cleans up its GridFS file only if not
   * actively referenced by an approved or non-draft template.
   */
  public async deleteMediaAsset(
    assetId: string | Types.ObjectId,
    tenantId: string | Types.ObjectId
  ): Promise<void> {
    if (!assetId || !Types.ObjectId.isValid(String(assetId))) {
      throw new TemplateMediaValidationError('Invalid media asset ID', 400, 'INVALID_ASSET_ID');
    }

    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const assetObjectId = new Types.ObjectId(String(assetId));

    const asset = await TemplateMediaAsset.findOne({
      _id: assetObjectId,
      tenantId: tenantObjectId,
    });

    if (!asset) {
      throw new TemplateMediaValidationError('Media asset not found for this tenant', 404, 'ASSET_NOT_FOUND');
    }

    // Lifecycle guard: Check if referenced by active approved or submitted template
    const activeTemplate = await Template.findOne({
      tenantId: tenantObjectId,
      mediaAssetId: assetObjectId,
      status: { $in: ['APPROVED', 'PENDING', 'SUBMISSION_PENDING', 'SUBMITTED'] },
    });

    if (activeTemplate) {
      throw new TemplateMediaValidationError(
        `Cannot delete media asset because it is referenced by template "${activeTemplate.name}" with status ${activeTemplate.status}.`,
        409,
        'ASSET_IN_USE'
      );
    }

    // Remove from GridFS
    try {
      const bucket = this.getBucket();
      await bucket.delete(asset.gridFsFileId);
    } catch (err: any) {
      logger.warn(`[TemplateMediaStorage] GridFS delete warning: ${err.message}`);
    }

    asset.storageStatus = 'DELETED';
    await asset.save();

    logger.info(`[TemplateMediaStorage] Media asset ${assetId} deleted for tenant: ${tenantId}`);
  }
}

export const templateMediaStorageService = new TemplateMediaStorageService();
export default templateMediaStorageService;
