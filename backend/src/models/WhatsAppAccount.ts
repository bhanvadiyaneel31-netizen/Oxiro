import mongoose, { Document, Schema, Types } from 'mongoose';
import { credentialEncryptionService } from '../services/security/credentialEncryption.service';

export type WhatsAppAccountStatus = 'ACTIVE' | 'INACTIVE' | 'CONNECTED' | 'DISCONNECTED';
export type WhatsAppCredentialSource = 'EMBEDDED_SIGNUP' | 'SYSTEM_USER' | 'MANUAL';
export type WhatsAppHealthStatus = 'HEALTHY' | 'DEGRADED' | 'EXPIRED' | 'REVOKED' | 'INVALID' | 'UNKNOWN';

export interface IWhatsAppCredentialMetadata {
  tokenType?: string;
  credentialSource?: WhatsAppCredentialSource;
  acquiredAt?: Date;
  expiresAt?: Date;
  isNonExpiring?: boolean;
}

export interface IWhatsAppAccountHealth {
  healthStatus: WhatsAppHealthStatus;
  lastCheckedAt?: Date;
  lastVerifiedAt?: Date;
  lastSuccessAt?: Date;
  consecutiveFailures: number;
  lastAuthErrorCode?: string | number;
  lastAuthErrorMessage?: string;
  lastAuthErrorAt?: Date;
  reconnectionRequired: boolean;
  reconnectionReason?: string;
  reconnectionRequiredAt?: Date;
}

export interface IWhatsAppAccount extends Document {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  wabaId: string;
  businessId?: string;
  name?: string;
  status: WhatsAppAccountStatus;
  accessToken?: string;
  credentialMetadata?: IWhatsAppCredentialMetadata;
  health?: IWhatsAppAccountHealth;
  createdAt: Date;
  updatedAt: Date;
  getDecryptedAccessToken(): string;
}

const WhatsAppAccountSchema = new Schema<IWhatsAppAccount>(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: 'Tenant',
      required: [true, 'tenantId is required'],
      index: true,
    },
    wabaId: {
      type: String,
      required: [true, 'wabaId is required'],
      trim: true,
    },
    businessId: {
      type: String,
      trim: true,
    },
    name: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE', 'CONNECTED', 'DISCONNECTED'],
      default: 'ACTIVE',
      required: true,
    },
    accessToken: {
      type: String,
      select: false, // Security: do not expose or return in queries by default
    },
    credentialMetadata: {
      tokenType: {
        type: String,
        default: 'BEARER',
        trim: true,
      },
      credentialSource: {
        type: String,
        enum: ['EMBEDDED_SIGNUP', 'SYSTEM_USER', 'MANUAL'],
        default: 'EMBEDDED_SIGNUP',
      },
      acquiredAt: {
        type: Date,
        default: Date.now,
      },
      expiresAt: {
        type: Date,
      },
      isNonExpiring: {
        type: Boolean,
        default: false,
      },
    },
    health: {
      healthStatus: {
        type: String,
        enum: ['HEALTHY', 'DEGRADED', 'EXPIRED', 'REVOKED', 'INVALID', 'UNKNOWN'],
        default: 'HEALTHY',
      },
      lastCheckedAt: {
        type: Date,
      },
      lastVerifiedAt: {
        type: Date,
      },
      lastSuccessAt: {
        type: Date,
      },
      consecutiveFailures: {
        type: Number,
        default: 0,
      },
      lastAuthErrorCode: {
        type: String,
      },
      lastAuthErrorMessage: {
        type: String,
      },
      lastAuthErrorAt: {
        type: Date,
      },
      reconnectionRequired: {
        type: Boolean,
        default: false,
      },
      reconnectionReason: {
        type: String,
      },
      reconnectionRequiredAt: {
        type: Date,
      },
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as any).accessToken;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete (ret as any).accessToken;
        return ret;
      },
    },
  }
);

// Automatic authenticated encryption at rest on save
WhatsAppAccountSchema.pre('save', function () {
  if (this.isModified('accessToken') && this.accessToken) {
    if (!credentialEncryptionService.isEncrypted(this.accessToken)) {
      const aadContext = this.tenantId ? this.tenantId.toString() : undefined;
      this.accessToken = credentialEncryptionService.encrypt(this.accessToken, aadContext);
    }
  }
});

// Decrypt helper bound to tenant AAD
WhatsAppAccountSchema.methods.getDecryptedAccessToken = function (): string {
  if (!this.accessToken) return '';
  const aadContext = this.tenantId ? this.tenantId.toString() : undefined;
  return credentialEncryptionService.decrypt(this.accessToken, aadContext);
};

// Compound unique index for querying and preventing duplicate accounts inside a tenant
WhatsAppAccountSchema.index({ tenantId: 1, wabaId: 1 }, { unique: true });
WhatsAppAccountSchema.index({ tenantId: 1, 'health.healthStatus': 1 });
WhatsAppAccountSchema.index({ 'health.reconnectionRequired': 1 });

export const WhatsAppAccount =
  mongoose.models.WhatsAppAccount ||
  mongoose.model<IWhatsAppAccount>('WhatsAppAccount', WhatsAppAccountSchema);
export default WhatsAppAccount;


