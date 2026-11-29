import { Types } from 'mongoose';
import { GoogleSyncIntegration, IGoogleSyncIntegration } from '../../models/GoogleSyncIntegration';
import { contactImportExportService, IContactImportSummary } from './contactImportExport.service';
import { logger } from '../../utils/logger';

export class GoogleContactsSyncService {
  /**
   * Checks whether Google OAuth is configured in the environment.
   */
  public isGoogleOAuthConfigured(): boolean {
    return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  }

  /**
   * Retrieves or initializes the sync integration state for a workspace.
   */
  public async getStatus(tenantId: Types.ObjectId): Promise<{
    connected: boolean;
    googleEmail?: string;
    lastSyncedAt?: Date;
    syncedContactsCount: number;
    status: string;
    lastError?: string;
    isGoogleConfigured: boolean;
  }> {
    const record = await GoogleSyncIntegration.findOne({ tenantId });
    const isConfigured = this.isGoogleOAuthConfigured();

    if (!record) {
      return {
        connected: false,
        syncedContactsCount: 0,
        status: 'DISCONNECTED',
        isGoogleConfigured: isConfigured,
      };
    }

    return {
      connected: record.connected,
      googleEmail: record.googleEmail,
      lastSyncedAt: record.lastSyncedAt,
      syncedContactsCount: record.syncedContactsCount || 0,
      status: record.status,
      lastError: record.lastError,
      isGoogleConfigured: isConfigured,
    };
  }

  /**
   * Returns Google OAuth URL or informative configuration notice.
   */
  public getAuthUrl(tenantId: Types.ObjectId): {
    configured: boolean;
    authUrl?: string;
    message?: string;
  } {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri =
      process.env.GOOGLE_REDIRECT_URI ||
      'http://localhost:3000/api/contacts/sync/google/callback';

    if (!clientId) {
      return {
        configured: false,
        message:
          'Google OAuth is not configured on this server (GOOGLE_CLIENT_ID missing). Use the "Import Google Contacts CSV File" feature below for instant contact import without setup.',
      };
    }

    const scope = encodeURIComponent('https://www.googleapis.com/auth/contacts.readonly email');
    const state = encodeURIComponent(tenantId.toString());
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=${encodeURIComponent(
      clientId
    )}&redirect_uri=${encodeURIComponent(
      redirectUri
    )}&scope=${scope}&state=${state}&access_type=offline&prompt=consent`;

    return {
      configured: true,
      authUrl,
    };
  }

  /**
   * Disconnects Google Sync for the workspace.
   */
  public async disconnect(tenantId: Types.ObjectId): Promise<{ success: boolean }> {
    await GoogleSyncIntegration.findOneAndUpdate(
      { tenantId },
      {
        $set: {
          connected: false,
          accessToken: undefined,
          refreshToken: undefined,
          status: 'DISCONNECTED',
          lastError: undefined,
        },
      },
      { upsert: true }
    );

    logger.info('👥 [GoogleSync] Disconnected Google account', { tenantId: tenantId.toString() });
    return { success: true };
  }

  /**
   * Imports contacts from a Google Contacts CSV export file.
   * Completely independent of Google OAuth credentials.
   */
  public async importGoogleContactsCsv(
    tenantId: Types.ObjectId,
    csvContent: string
  ): Promise<IContactImportSummary> {
    const rows = contactImportExportService.parseGoogleContactsCsv(csvContent);
    const summary = await contactImportExportService.importContacts(tenantId, rows, {
      source: 'GOOGLE_CONTACTS_CSV',
    });

    // Update synced count in integration model if present
    await GoogleSyncIntegration.findOneAndUpdate(
      { tenantId },
      {
        $inc: { syncedContactsCount: summary.importedCount },
        $set: { lastSyncedAt: new Date(), status: 'CONNECTED', connected: true },
      },
      { upsert: true }
    );

    return summary;
  }
}

export const googleContactsSyncService = new GoogleContactsSyncService();
