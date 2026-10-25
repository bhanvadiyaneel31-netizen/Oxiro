import { Types } from 'mongoose';
import { CannedResponse, ICannedResponse } from '../../models/CannedResponse';
import { logger } from '../../utils/logger';

export interface CreateCannedResponseDto {
  name?: string;
  title?: string;
  shortcut: string;
  content: string;
  category?: string;
  createdBy?: string | Types.ObjectId;
}

export interface UpdateCannedResponseDto {
  name?: string;
  title?: string;
  shortcut?: string;
  content?: string;
  category?: string;
  updatedBy?: string | Types.ObjectId;
}

export class CannedResponseService {
  /**
   * Normalizes shortcut string (e.g. "pricing" -> "/pricing") and makes it lowercase.
   */
  private normalizeShortcut(raw: string): string {
    const trimmed = raw.trim().toLowerCase();
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  }

  /**
   * Creates a canned response for agent productivity.
   * Enforces tenant-scoped unique shortcut constraint.
   */
  public async createCannedResponse(
    tenantId: string | Types.ObjectId,
    dto: CreateCannedResponseDto
  ): Promise<ICannedResponse> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));

    const resolvedName = (dto.name !== undefined ? dto.name : dto.title)?.trim();
    if (!resolvedName) {
      throw new Error('Name is required');
    }
    if (!dto.shortcut || !dto.shortcut.trim()) {
      throw new Error('Shortcut is required');
    }
    if (!dto.content || !dto.content.trim()) {
      throw new Error('Content is required');
    }

    const normalizedShortcut = this.normalizeShortcut(dto.shortcut);

    // Check duplicate shortcut within tenant
    const existing = await CannedResponse.findOne({
      tenantId: tenantObjectId,
      shortcut: normalizedShortcut,
    });
    if (existing) {
      throw new Error(`Canned response shortcut "${normalizedShortcut}" already exists for this tenant`);
    }

    const cannedResponse = await CannedResponse.create({
      tenantId: tenantObjectId,
      name: resolvedName,
      shortcut: normalizedShortcut,
      content: dto.content.trim(),
      category: dto.category?.trim() || undefined,
      createdBy: dto.createdBy ? new Types.ObjectId(String(dto.createdBy)) : undefined,
    });

    logger.info('⚡ [CannedResponse] Created canned response', {
      tenantId: String(tenantObjectId),
      id: String(cannedResponse._id),
      shortcut: normalizedShortcut,
    });

    return cannedResponse;
  }

  /**
   * Lists all canned responses for a tenant.
   */
  public async listCannedResponses(
    tenantId: string | Types.ObjectId
  ): Promise<ICannedResponse[]> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    return CannedResponse.find({ tenantId: tenantObjectId }).sort({ shortcut: 1 });
  }

  /**
   * Updates an existing canned response strictly within tenant scope.
   */
  public async updateCannedResponse(
    tenantId: string | Types.ObjectId,
    id: string | Types.ObjectId,
    dto: UpdateCannedResponseDto
  ): Promise<ICannedResponse> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const responseObjectId = new Types.ObjectId(String(id));

    const existing = await CannedResponse.findOne({
      _id: responseObjectId,
      tenantId: tenantObjectId,
    });
    if (!existing) {
      throw new Error('Canned response not found for tenant');
    }

    const updates: any = {};
    const resolvedName = dto.name !== undefined ? dto.name : dto.title;
    if (resolvedName !== undefined) {
      if (!resolvedName.trim()) throw new Error('Name cannot be empty');
      updates.name = resolvedName.trim();
    }
    if (dto.content !== undefined) {
      if (!dto.content.trim()) throw new Error('Content cannot be empty');
      updates.content = dto.content.trim();
    }
    if (dto.category !== undefined) {
      updates.category = dto.category.trim();
    }
    if (dto.shortcut !== undefined) {
      const normalizedShortcut = this.normalizeShortcut(dto.shortcut);
      const duplicate = await CannedResponse.findOne({
        _id: { $ne: responseObjectId },
        tenantId: tenantObjectId,
        shortcut: normalizedShortcut,
      });
      if (duplicate) {
        throw new Error(`Canned response shortcut "${normalizedShortcut}" already in use`);
      }
      updates.shortcut = normalizedShortcut;
    }
    if (dto.updatedBy) {
      updates.updatedBy = new Types.ObjectId(String(dto.updatedBy));
    }

    const updated = await CannedResponse.findOneAndUpdate(
      { _id: responseObjectId, tenantId: tenantObjectId },
      { $set: updates },
      { new: true }
    );

    if (!updated) {
      throw new Error('Failed to update canned response');
    }

    return updated;
  }

  /**
   * Deletes a canned response strictly within tenant scope.
   */
  public async deleteCannedResponse(
    tenantId: string | Types.ObjectId,
    id: string | Types.ObjectId
  ): Promise<boolean> {
    const tenantObjectId = new Types.ObjectId(String(tenantId));
    const responseObjectId = new Types.ObjectId(String(id));

    const result = await CannedResponse.findOneAndDelete({
      _id: responseObjectId,
      tenantId: tenantObjectId,
    });

    return !!result;
  }
}

export const cannedResponseService = new CannedResponseService();
