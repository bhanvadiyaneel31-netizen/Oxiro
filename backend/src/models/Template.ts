import mongoose, { Document, Schema, Types } from 'mongoose';

export type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';

export type TemplateStatus = 'DRAFT' | 'SUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED';

export type TemplateComponentType = 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS';

export interface ITemplateComponent {
  type: TemplateComponentType;
  format?: string;
  text?: string;
  buttons?: unknown[];
  example?: unknown;
}

export interface ITemplate extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  name: string;
  language: string;
  category: TemplateCategory;
  requestedCategory?: TemplateCategory;
  providerCategory?: string;
  status: TemplateStatus;
  providerTemplateId?: string;
  components: ITemplateComponent[];
  variableCount: number;
  rejectionReason?: string;
  providerResponse?: Record<string, unknown>;
  submittedAt?: Date;
  approvedAt?: Date;
  rejectedAt?: Date;
  lastSyncedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Computes the total required variable count from template component texts (e.g. {{1}}, {{2}} in BODY).
 */
export function computeTemplateVariableCount(components?: ITemplateComponent[]): number {
  if (!Array.isArray(components) || components.length === 0) return 0;
  let maxVar = 0;
  for (const comp of components) {
    if (comp.text && typeof comp.text === 'string') {
      const matches = comp.text.match(/\{\{(\d+)\}\}/g);
      if (matches) {
        for (const m of matches) {
          const num = parseInt(m.replace(/\D/g, ''), 10);
          if (num > maxVar) maxVar = num;
        }
      }
    }
  }
  return maxVar;
}

const TemplateComponentSchema = new Schema<ITemplateComponent>(
  {
    type: {
      type: String,
      enum: ['HEADER', 'BODY', 'FOOTER', 'BUTTONS'],
      required: true,
    },
    format: { type: String, trim: true },
    text: { type: String },
    buttons: { type: [Schema.Types.Mixed], default: undefined },
    example: { type: Schema.Types.Mixed },
  },
  { _id: false }
);

const TemplateSchema = new Schema<ITemplate>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Template name is required'],
      trim: true,
    },
    language: {
      type: String,
      required: [true, 'Template language is required'],
      default: 'en_US',
      trim: true,
    },
    category: {
      type: String,
      enum: ['MARKETING', 'UTILITY', 'AUTHENTICATION'],
      required: [true, 'Template category is required'],
    },
    requestedCategory: {
      type: String,
      enum: ['MARKETING', 'UTILITY', 'AUTHENTICATION'],
    },
    providerCategory: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['DRAFT', 'SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'DRAFT',
      required: true,
      index: true,
    },
    providerTemplateId: {
      type: String,
      trim: true,
    },
    components: {
      type: [TemplateComponentSchema],
      default: () => [],
    },
    variableCount: {
      type: Number,
      default: 0,
    },
    rejectionReason: {
      type: String,
      trim: true,
    },
    providerResponse: {
      type: Schema.Types.Mixed,
    },
    submittedAt: {
      type: Date,
    },
    approvedAt: {
      type: Date,
    },
    rejectedAt: {
      type: Date,
    },
    lastSyncedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

// Compound index for unique template identity per tenant
TemplateSchema.index({ tenantId: 1, name: 1, language: 1 }, { unique: true });

// Sparse index for querying by provider ID per tenant
TemplateSchema.index({ tenantId: 1, providerTemplateId: 1 }, { sparse: true });

// Pre-save hook to ensure variableCount is accurately calculated
TemplateSchema.pre('save', function () {
  if (this.components && Array.isArray(this.components)) {
    this.variableCount = computeTemplateVariableCount(this.components);
  }
});


export const Template =
  mongoose.models.Template || mongoose.model<ITemplate>('Template', TemplateSchema);
export default Template;
