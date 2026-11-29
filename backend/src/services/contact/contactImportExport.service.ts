import { Types } from 'mongoose';
import { Contact, ContactStage, IContact } from '../../models/Contact';
import { logger } from '../../utils/logger';

// Lazy-load xlsx on demand to prevent heavy cold module load and memory bloat during server startup
let _cachedXlsx: any = null;
function getXlsx(): any {
  if (!_cachedXlsx) {
    _cachedXlsx = require('xlsx');
  }
  return _cachedXlsx;
}

export interface IImportRowResult {
  row: number;
  phone?: string;
  name?: string;
  error?: string;
}

export interface IContactImportSummary {
  totalRows: number;
  importedCount: number;
  duplicateCount: number;
  invalidCount: number;
  skippedCount: number;
  errors: IImportRowResult[];
}

const VALID_STAGES: ContactStage[] = [
  'NEW_LEAD',
  'LEAD',
  'CONTACTED',
  'DEMO',
  'CLIENT',
  'NOT_INTERESTED',
];

export class ContactImportExportService {
  /**
   * Normalizes phone string to clean digits.
   */
  public normalizePhoneDigits(phone: any): string {
    if (phone === undefined || phone === null) return '';
    return String(phone).replace(/[^\d]/g, '');
  }

  /**
   * Generates a pre-filled template for Excel or CSV.
   */
  public generateTemplate(format: 'xlsx' | 'csv' = 'xlsx'): {
    buffer: Buffer;
    contentType: string;
    filename: string;
  } {
    const headers = [
      'Name',
      'Phone',
      'Email',
      'Tags',
      'City',
      'Company',
      'Notes',
      'Status',
      'Stage',
      'Expected Business',
    ];

    const sampleRows = [
      [
        'John Doe',
        '+919876543210',
        'john@example.com',
        'VIP, Retail',
        'Mumbai',
        'Acme Corp',
        'Met at trade show conference',
        'Active',
        'New Lead',
        '25000',
      ],
      [
        'Sarah Smith',
        '+12025550143',
        'sarah@example.com',
        'Wholesale',
        'New York',
        'Globex Inc',
        'Inbound product demo request',
        'Active',
        'Contacted',
        '50000',
      ],
    ];

    const XLSX = getXlsx();
    const wsData = [headers, ...sampleRows];
    const ws = XLSX.utils.aoa_to_sheet(wsData);

    // Set column widths for readability in Excel
    ws['!cols'] = [
      { wch: 18 }, // Name
      { wch: 18 }, // Phone
      { wch: 24 }, // Email
      { wch: 18 }, // Tags
      { wch: 15 }, // City
      { wch: 18 }, // Company
      { wch: 30 }, // Notes
      { wch: 12 }, // Status
      { wch: 15 }, // Stage
      { wch: 18 }, // Expected Business
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Contacts_Template');

    if (format === 'csv') {
      const csvOutput = XLSX.utils.sheet_to_csv(ws);
      return {
        buffer: Buffer.from(csvOutput, 'utf-8'),
        contentType: 'text/csv; charset=utf-8',
        filename: 'oxiro_contacts_template.csv',
      };
    }

    const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    return {
      buffer: xlsxBuffer,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: 'oxiro_contacts_template.xlsx',
    };
  }

  /**
   * Normalizes header key to canonical field name.
   */
  private normalizeHeader(header: string): string {
    const clean = header.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (['name', 'fullname', 'contactname', 'leadname', 'customername'].includes(clean)) {
      return 'name';
    }
    if (['phone', 'phonenumber', 'mobile', 'mobilenumber', 'contactnumber', 'cell', 'whatsapp', 'phone1value'].includes(clean)) {
      return 'phone';
    }
    if (['email', 'emailaddress', 'mail', 'email1value'].includes(clean)) {
      return 'email';
    }
    if (['tag', 'tags', 'labels', 'groupmembership'].includes(clean)) {
      return 'tags';
    }
    if (['city', 'location', 'town', 'address1city'].includes(clean)) {
      return 'city';
    }
    if (['company', 'companyname', 'organization', 'organization1name', 'org'].includes(clean)) {
      return 'company';
    }
    if (['notes', 'note', 'remark', 'remarks', 'description'].includes(clean)) {
      return 'notes';
    }
    if (['status', 'leadstatus'].includes(clean)) {
      return 'status';
    }
    if (['stage', 'leadstage', 'pipelinestage'].includes(clean)) {
      return 'stage';
    }
    if (['expectedbusiness', 'dealvalue', 'value', 'amount', 'revenue'].includes(clean)) {
      return 'expectedBusiness';
    }
    return header.trim();
  }

  /**
   * Parses uploaded CSV or Excel binary into structured row objects.
   */
  public parseImportFile(buffer: Buffer, originalname: string): any[] {
    const XLSX = getXlsx();
    const isCsv = originalname.toLowerCase().endsWith('.csv');
    let wb: any;

    if (isCsv) {
      const content = buffer.toString('utf-8');
      wb = XLSX.read(content, { type: 'string' });
    } else {
      wb = XLSX.read(buffer, { type: 'buffer' });
    }

    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) {
      return [];
    }

    const sheet = wb.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet, {
      defval: '',
      raw: false,
    });

    return rawRows.map((row) => {
      const normalizedRow: Record<string, any> = {};
      const customFields: Record<string, any> = {};

      for (const [key, val] of Object.entries(row)) {
        const canonicalKey = this.normalizeHeader(key);
        const stringVal = String(val ?? '').trim();

        if (
          [
            'name',
            'phone',
            'email',
            'tags',
            'city',
            'company',
            'notes',
            'status',
            'stage',
            'expectedBusiness',
          ].includes(canonicalKey)
        ) {
          normalizedRow[canonicalKey] = stringVal;
        } else if (canonicalKey) {
          customFields[canonicalKey] = stringVal;
        }
      }

      normalizedRow._customFields = customFields;
      return normalizedRow;
    });
  }

  /**
   * Parses standard Google Contacts CSV export format.
   * Handles multi-column phone/email fields and Group Membership.
   */
  public parseGoogleContactsCsv(csvContent: string): any[] {
    const XLSX = getXlsx();
    const wb = XLSX.read(csvContent, { type: 'string' });
    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) return [];

    const sheet = wb.Sheets[firstSheetName];
    const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet, {
      defval: '',
      raw: false,
    });

    return rawRows.map((row) => {
      let name = String(row['Name'] || '').trim();
      if (!name) {
        const given = String(row['Given Name'] || '').trim();
        const family = String(row['Family Name'] || '').trim();
        name = `${given} ${family}`.trim();
      }

      // Google Contacts phone columns: Phone 1 - Value, Phone 2 - Value, etc.
      let phone =
        String(row['Phone 1 - Value'] || row['Phone 2 - Value'] || row['Phone'] || '').trim();

      // Email columns: E-mail 1 - Value, E-mail 2 - Value, etc.
      const email =
        String(row['E-mail 1 - Value'] || row['E-mail 2 - Value'] || row['Email'] || '').trim();

      // Group Membership column (maps to tags, e.g. "* myContacts ::: Friends ::: Customers")
      const rawGroups = String(row['Group Membership'] || '').trim();
      const tags: string[] = [];
      if (rawGroups) {
        rawGroups
          .split(':::')
          .map((g) => g.trim().replace(/^\*\s*/, ''))
          .filter((g) => g && g !== 'myContacts')
          .forEach((tag) => {
            if (!tags.includes(tag)) tags.push(tag);
          });
      }

      const city = String(row['Address 1 - City'] || row['City'] || '').trim();
      const company = String(
        row['Organization 1 - Name'] || row['Company'] || row['Organization'] || ''
      ).trim();
      const notes = String(row['Notes'] || '').trim();

      return {
        name,
        phone,
        email,
        tags: tags.join(', '),
        city,
        company,
        notes,
        status: 'Active',
        stage: 'New Lead',
        _customFields: {},
      };
    });
  }

  /**
   * Imports parsed contacts into MongoDB with strict tenant isolation,
   * duplicate detection, consent preservation, and failure auditing.
   */
  public async importContacts(
    tenantId: Types.ObjectId,
    rows: any[],
    options?: { source?: string }
  ): Promise<IContactImportSummary> {
    const summary: IContactImportSummary = {
      totalRows: rows.length,
      importedCount: 0,
      duplicateCount: 0,
      invalidCount: 0,
      skippedCount: 0,
      errors: [],
    };

    if (!rows || rows.length === 0) {
      return summary;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const stageMap: Record<string, ContactStage> = {
      'new lead': 'NEW_LEAD',
      'newlead': 'NEW_LEAD',
      'lead': 'LEAD',
      'contacted': 'CONTACTED',
      'demo': 'DEMO',
      'client': 'CLIENT',
      'not interested': 'NOT_INTERESTED',
      'notinterested': 'NOT_INTERESTED',
    };

    // Load all existing phones for this tenant to check duplicates in memory
    const existingContacts = await Contact.find({ tenantId })
      .select('phone optedOut')
      .lean();

    const existingPhoneMap = new Map<string, boolean>();
    for (const c of existingContacts) {
      if (c.phone) {
        existingPhoneMap.set(c.phone, c.optedOut || false);
      }
    }

    // Track phones imported within the current file to prevent intra-file duplicates
    const processedFilePhones = new Set<string>();
    const contactsToInsert: any[] = [];

    for (let i = 0; i < rows.length; i++) {
      const rowNum = i + 1;
      const raw = rows[i];

      // 1. Phone validation & normalization
      const phoneDigits = this.normalizePhoneDigits(raw.phone);
      if (!phoneDigits) {
        summary.invalidCount++;
        summary.errors.push({
          row: rowNum,
          name: raw.name,
          error: 'Missing phone number.',
        });
        continue;
      }

      if (phoneDigits.length < 7 || phoneDigits.length > 15) {
        summary.invalidCount++;
        summary.errors.push({
          row: rowNum,
          phone: raw.phone,
          name: raw.name,
          error: `Invalid phone number (+${phoneDigits}). Phone must have 7 to 15 digits including country code.`,
        });
        continue;
      }

      // 2. Duplicate check within workspace & current import file
      if (existingPhoneMap.has(phoneDigits) || processedFilePhones.has(phoneDigits)) {
        summary.duplicateCount++;
        summary.errors.push({
          row: rowNum,
          phone: raw.phone,
          name: raw.name,
          error: `Duplicate: Phone number +${phoneDigits} already exists in this workspace. Skipped to prevent overwriting.`,
        });
        continue;
      }

      // 3. Email validation if provided
      let validatedEmail: string | undefined;
      if (raw.email && String(raw.email).trim()) {
        const cleanEmail = String(raw.email).trim().toLowerCase();
        if (!emailRegex.test(cleanEmail)) {
          summary.invalidCount++;
          summary.errors.push({
            row: rowNum,
            phone: raw.phone,
            name: raw.name,
            error: `Invalid email format: "${cleanEmail}".`,
          });
          continue;
        }
        validatedEmail = cleanEmail;
      }

      // 4. Tags processing
      const tags: string[] = [];
      if (raw.tags) {
        const splitTags = Array.isArray(raw.tags)
          ? raw.tags
          : String(raw.tags).split(/[,;]/);
        for (const t of splitTags) {
          const cleanTag = String(t).trim();
          if (cleanTag && !tags.includes(cleanTag)) {
            tags.push(cleanTag);
          }
        }
      }

      // 5. Stage normalization
      let stage: ContactStage = 'NEW_LEAD';
      if (raw.stage && String(raw.stage).trim()) {
        const lowerStage = String(raw.stage).trim().toLowerCase();
        if (stageMap[lowerStage]) {
          stage = stageMap[lowerStage];
        } else {
          const upperStage = String(raw.stage).trim().toUpperCase();
          if (VALID_STAGES.includes(upperStage as ContactStage)) {
            stage = upperStage as ContactStage;
          }
        }
      }

      // 6. Status normalization
      let status = 'ACTIVE';
      if (raw.status && String(raw.status).trim()) {
        status = String(raw.status).trim().toUpperCase();
      }

      // 7. Expected Business parsing
      let expectedBusiness = 0;
      if (raw.expectedBusiness !== undefined && raw.expectedBusiness !== null && raw.expectedBusiness !== '') {
        const num = Number(String(raw.expectedBusiness).replace(/[^0-9.-]/g, ''));
        if (!isNaN(num) && num >= 0) {
          expectedBusiness = num;
        }
      }

      // 8. Custom fields consolidation (city, company, notes + extra columns)
      const customFields: Record<string, any> = { ...(raw._customFields || {}) };
      if (raw.city && String(raw.city).trim()) {
        customFields.city = String(raw.city).trim();
      }
      if (raw.company && String(raw.company).trim()) {
        customFields.company = String(raw.company).trim();
      }
      if (raw.notes && String(raw.notes).trim()) {
        customFields.notes = String(raw.notes).trim();
      }

      const importSource = options?.source || 'IMPORT_CRM';

      // 9. Construct new Contact entity strictly preserving tenant isolation and consent invariants
      contactsToInsert.push({
        tenantId,
        name: raw.name ? String(raw.name).trim() : undefined,
        phone: phoneDigits,
        email: validatedEmail,
        stage,
        status,
        expectedBusiness,
        tags,
        customFields,
        consent: {
          source: importSource,
          timestamp: new Date(),
          proof: `imported_via_${importSource.toLowerCase()}`,
        },
        optedOut: false,
        marketingConsent: false,
        utilityConsent: false,
        authenticationConsent: false,
      });

      processedFilePhones.add(phoneDigits);
    }

    if (contactsToInsert.length > 0) {
      try {
        await Contact.insertMany(contactsToInsert, { ordered: false });
        summary.importedCount = contactsToInsert.length;
        logger.info('👥 [ContactImport] Contacts imported successfully', {
          tenantId: tenantId.toString(),
          imported: summary.importedCount,
          duplicates: summary.duplicateCount,
          invalid: summary.invalidCount,
        });
      } catch (insertErr: any) {
        logger.error('👥 [ContactImport] Error during batch insertion', {
          tenantId: tenantId.toString(),
          error: insertErr?.message,
        });
        // If some succeeded in ordered: false insertMany
        if (insertErr.insertedDocs) {
          summary.importedCount = insertErr.insertedDocs.length;
        }
      }
    }

    return summary;
  }

  /**
   * Sanitizes cell value to prevent CSV Formula Injection (Excel DDE attacks).
   */
  private sanitizeCsvCell(val: any): string {
    if (val === undefined || val === null) return '""';
    let str = String(val);

    // If starts with =, +, -, @, \t, \r, escape with leading single quote
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }

    // Escape double quotes
    return `"${str.replace(/"/g, '""')}"`;
  }

  /**
   * Exports contacts to CSV respecting tenant isolation, active query filters,
   * custom fields, and formula injection mitigations.
   */
  public async exportContactsCsv(
    tenantId: Types.ObjectId,
    filter: any = {},
    selectedIds?: string[]
  ): Promise<{ csv: string; count: number; filename: string }> {
    const finalFilter: any = { ...filter, tenantId };

    if (selectedIds && selectedIds.length > 0) {
      const validIds = selectedIds
        .filter((id) => Types.ObjectId.isValid(id))
        .map((id) => new Types.ObjectId(id));
      if (validIds.length > 0) {
        finalFilter._id = { $in: validIds };
      }
    }

    const contacts = await Contact.find(finalFilter)
      .sort({ createdAt: -1 })
      .lean();

    const headers = [
      'Name',
      'Phone',
      'Email',
      'Stage',
      'Status',
      'Tags',
      'Expected Business',
      'City',
      'Company',
      'Notes',
      'Opted Out',
      'Created At',
    ];

    const rows: string[] = [headers.map((h) => this.sanitizeCsvCell(h)).join(',')];

    for (const c of contacts) {
      const custom = (c.customFields as Record<string, any>) || {};
      const row = [
        this.sanitizeCsvCell(c.name || ''),
        this.sanitizeCsvCell(c.phone ? `+${c.phone}` : ''),
        this.sanitizeCsvCell(c.email || ''),
        this.sanitizeCsvCell(c.stage || 'NEW_LEAD'),
        this.sanitizeCsvCell(c.status || 'ACTIVE'),
        this.sanitizeCsvCell((c.tags || []).join(', ')),
        this.sanitizeCsvCell(c.expectedBusiness ?? 0),
        this.sanitizeCsvCell(custom.city || ''),
        this.sanitizeCsvCell(custom.company || ''),
        this.sanitizeCsvCell(custom.notes || ''),
        this.sanitizeCsvCell(c.optedOut ? 'YES' : 'NO'),
        this.sanitizeCsvCell(c.createdAt ? new Date(c.createdAt).toISOString() : ''),
      ];
      rows.push(row.join(','));
    }

    const today = new Date().toISOString().slice(0, 10);
    const filename = `oxiro-contacts-${today}.csv`;

    return {
      csv: rows.join('\r\n'),
      count: contacts.length,
      filename,
    };
  }
}

export const contactImportExportService = new ContactImportExportService();

