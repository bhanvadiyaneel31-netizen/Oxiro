/**
 * ============================================================================
 * READ-ONLY PREFLIGHT CHECK: DUPLICATE PROVIDER MESSAGE IDS
 * ============================================================================
 * Safety preflight script for staging / production readiness.
 * Scans the Message collection in a strictly read-only fashion:
 * 1. Detects any duplicate non-empty provider.messageId records across tenants.
 * 2. Detects explicit null or empty-string provider.messageId records.
 * 3. Does NOT modify, rewrite, or delete any records.
 * ============================================================================
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;

export interface DuplicateReportItem {
  providerMessageId: string;
  count: number;
  occurrences: Array<{
    _id: string;
    tenantId: string;
    direction: string;
    createdAt: Date;
  }>;
}

export async function inspectProviderMessageIds(): Promise<{
  duplicates: DuplicateReportItem[];
  explicitNullCount: number;
  emptyStringCount: number;
}> {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database connection not established');
  }

  const collection = db.collection('messages');

  // 1. Detect duplicate non-empty provider.messageId
  const duplicatesCursor = collection.aggregate<DuplicateReportItem>([
    {
      $match: {
        'provider.messageId': {
          $exists: true,
          $ne: null,
          $nin: ['', ' '],
        },
      },
    },
    {
      $group: {
        _id: '$provider.messageId',
        count: { $sum: 1 },
        occurrences: {
          $push: {
            _id: '$_id',
            tenantId: '$tenantId',
            direction: '$direction',
            createdAt: '$createdAt',
          },
        },
      },
    },
    {
      $match: {
        count: { $gt: 1 },
      },
    },
    {
      $project: {
        _id: 0,
        providerMessageId: '$_id',
        count: 1,
        occurrences: 1,
      },
    },
  ]);

  const duplicates = await duplicatesCursor.toArray();

  // 2. Detect explicit null values
  const explicitNullCount = await collection.countDocuments({
    'provider.messageId': null,
  });

  // 3. Detect empty string values
  const emptyStringCount = await collection.countDocuments({
    'provider.messageId': '',
  });

  return {
    duplicates,
    explicitNullCount,
    emptyStringCount,
  };
}

async function main() {
  if (!MONGO_URI) {
    console.error('❌ MONGO_URI environment variable is not defined.');
    process.exit(1);
  }

  console.log('🔍 Connecting to MongoDB in READ-ONLY mode...');
  await mongoose.connect(MONGO_URI, { readPreference: 'secondaryPreferred' });
  console.log('✅ Connected.');

  try {
    const report = await inspectProviderMessageIds();

    console.log('\n======================================================');
    console.log('📊 PROVIDER MESSAGE ID SAFETY INSPECTION REPORT');
    console.log('======================================================');
    console.log(`Explicit null count:         ${report.explicitNullCount}`);
    console.log(`Empty string count:          ${report.emptyStringCount}`);
    console.log(`Duplicate non-empty ID sets: ${report.duplicates.length}`);

    if (report.duplicates.length > 0) {
      console.warn('\n⚠️ DUPLICATES DETECTED:');
      console.table(
        report.duplicates.map((d) => ({
          providerMessageId: d.providerMessageId,
          count: d.count,
        }))
      );
    } else {
      console.log('\n✅ Zero duplicate non-empty provider.messageId values found.');
    }
    console.log('======================================================\n');
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal error during inspection:', err);
    process.exit(1);
  });
}
