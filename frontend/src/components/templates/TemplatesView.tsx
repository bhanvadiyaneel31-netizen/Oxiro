import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  FileText,
  Plus,
  RefreshCw,
  Search,
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  Smartphone,
  ExternalLink,
  ShieldAlert,
  Send,
  Layers,
  Sparkles,
  Info,
  Check,
  X,
  Trash2,
  Upload,
  Image,
  Video,
  Play,
  Phone,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Pencil,
  Signal,
  Wifi,
  Battery,
  MoreVertical,
  CheckCheck,
  ArrowLeft,
  Reply,
  Key,
  Terminal,
  AlertTriangle,
  Megaphone,
  ShoppingBag,
  ShieldCheck,
  MapPin,
  Bold,
  Italic,
  Strikethrough,
  ChevronDown,
  Tag,
  ArrowUp,
  ArrowDown,
  Lock as LockIcon,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type {
  Template,
  TemplateCategory,
  TemplateStatus,
  ApiKeyItem,
  PublicMessageResponse,
  TemplateSentLog,
  PublicMessagePayload,
} from '../../types';
import './TemplatesView.css';

// Helper
const formatBytes = (bytes?: number): string => {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
};

// Curated Meta WhatsApp Cloud API Supported Languages
const META_LANGUAGES: Array<{ code: string; name: string }> = [
  { code: 'en_US', name: 'English (US)' },
  { code: 'en_GB', name: 'English (UK)' },
  { code: 'en_IN', name: 'English (India)' },
  { code: 'hi', name: 'Hindi' },
  { code: 'gu', name: 'Gujarati' },
  { code: 'bn', name: 'Bengali' },
  { code: 'mr', name: 'Marathi' },
  { code: 'ta', name: 'Tamil' },
  { code: 'te', name: 'Telugu' },
  { code: 'kn', name: 'Kannada' },
  { code: 'pa', name: 'Punjabi' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt_BR', name: 'Portuguese (Brazil)' },
  { code: 'ar', name: 'Arabic' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'id', name: 'Indonesian' },
  { code: 'ru', name: 'Russian' },
  { code: 'tr', name: 'Turkish' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh_CN', name: 'Chinese (Simplified)' },
];

/**
 * Validates a phone number for PHONE_NUMBER template buttons.
 * Returns null if valid, or a descriptive field-level error string if invalid.
 */
export const validateButtonPhoneNumber = (raw: string, btnIndex: number): string | null => {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return `Button ${btnIndex + 1} (Call Phone): Enter the full phone number with country code, such as +919876543210.`;
  }
  if (!trimmed.startsWith('+')) {
    const suggested = trimmed.replace(/^0+/, '');
    return `Button ${btnIndex + 1} (Call Phone): Phone number "${trimmed}" is missing an international country calling code. Enter the full phone number with country code starting with '+', such as +91${suggested || '9876543210'} or +15551234567.`;
  }
  const normalized = '+' + trimmed.slice(1).replace(/[\s\-\(\)\.]/g, '');
  if (!/^\+[0-9]+$/.test(normalized)) {
    return `Button ${btnIndex + 1} (Call Phone): Phone number "${trimmed}" contains invalid characters. Phone numbers must contain only digits with a leading '+' country code.`;
  }
  const digits = normalized.slice(1);
  if (digits.startsWith('0')) {
    return `Button ${btnIndex + 1} (Call Phone): Phone number "${trimmed}" has an invalid country code starting with 0. Country calling codes must begin with 1-9.`;
  }
  if (digits.length < 7 || digits.length > 15) {
    return `Button ${btnIndex + 1} (Call Phone): Phone number "${trimmed}" has an invalid length (${digits.length} digits). Full international phone numbers must be between 7 and 15 digits including country code (e.g. +919876543210).`;
  }
  return null;
};

/**
 * Canonicalizes template components into Meta Graph API creation payload specification (Section 8).
 * Strips database-only fields (_id, tenantId, mediaAssetId) and formats button phone numbers as E.164.
 */
export function buildMetaCreationPayload(template: Template): Record<string, any> {
  const components = (template.components || []).map((comp) => {
    const c: any = { type: comp.type };
    if (comp.format) c.format = comp.format;
    if (comp.text) c.text = comp.text;

    // Header Media or Text Example
    if (comp.type === 'HEADER') {
      const format = String(comp.format || '').toUpperCase();
      if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(format)) {
        if (comp.example?.header_handle && Array.isArray(comp.example.header_handle)) {
          c.example = { header_handle: comp.example.header_handle };
        } else {
          c.example = { header_handle: ['4:dGVzdF9tZWRpYV9oYW5kbGVfZXhhbXBsZQ=='] };
        }
      } else if (format === 'TEXT' && /\{\{\d+\}\}/.test(comp.text || '')) {
        c.example = comp.example?.header_text ? comp.example : { header_text: ['Customer Notice'] };
      }
    }

    // Body with numbered variable examples
    if (comp.type === 'BODY') {
      const varMatches = (comp.text || '').match(/\{\{\d+\}\}/g);
      if (varMatches && varMatches.length > 0) {
        const uniqueVars = Array.from(new Set(varMatches));
        if (
          comp.example?.body_text &&
          Array.isArray(comp.example.body_text) &&
          Array.isArray(comp.example.body_text[0]) &&
          comp.example.body_text[0].length > 0
        ) {
          c.example = { body_text: comp.example.body_text };
        } else {
          const samplePool = ['Customer', 'ORDER-1042', '20% OFF', 'Ahmedabad', 'Express'];
          const sampleValues = uniqueVars.map((_, i) => samplePool[i] || `Sample ${i + 1}`);
          c.example = { body_text: [sampleValues] };
        }
      }
    }

    // Buttons
    if (comp.type === 'BUTTONS' && Array.isArray(comp.buttons)) {
      c.buttons = comp.buttons.map((btn) => {
        const bType = String(btn.type || '').toUpperCase();
        if (bType === 'PHONE_NUMBER') {
          const rawPhone = (btn.phone_number || (btn as any).phoneNumber || '').toString().trim();
          const cleanPhone = rawPhone.startsWith('+')
            ? '+' + rawPhone.slice(1).replace(/[\s\-\(\)\.]/g, '')
            : rawPhone;
          return {
            type: 'PHONE_NUMBER',
            text: btn.text,
            phone_number: cleanPhone || '+15551234567',
          };
        }
        if (bType === 'URL') {
          return {
            type: 'URL',
            text: btn.text,
            url: btn.url,
            ...((btn as any).example ? { example: (btn as any).example } : {}),
          };
        }
        if (bType === 'QUICK_REPLY') {
          return {
            type: 'QUICK_REPLY',
            text: btn.text,
          };
        }
        if (bType === 'COPY_CODE') {
          return {
            type: 'COPY_CODE',
            example: (btn as any).example || btn.coupon_code || 'PROMO20',
          };
        }
        return {
          type: btn.type,
          text: btn.text,
          ...(btn.url ? { url: btn.url } : {}),
          ...(btn.phone_number ? { phone_number: btn.phone_number } : {}),
        };
      });
    }

    // Carousel
    if (comp.type === 'CAROUSEL' && Array.isArray(comp.cards)) {
      c.cards = comp.cards.map((card) => ({
        components: (card.components || []).map((cardComp: any) => {
          const cc: any = { type: cardComp.type };
          if (cardComp.format) cc.format = cardComp.format;
          if (cardComp.text) cc.text = cardComp.text;
          if (cardComp.type === 'HEADER' && cardComp.format === 'IMAGE') {
            cc.example = cardComp.example || { header_handle: ['4:dGVzdF9jYXJvdXNlbF9oYW5kbGVfZXhhbXBsZQ=='] };
          }
          if (cardComp.type === 'BODY' && /\{\{\d+\}\}/.test(cardComp.text || '')) {
            cc.example = cardComp.example || { body_text: [['Card Value']] };
          }
          if (cardComp.type === 'BUTTONS' && Array.isArray(cardComp.buttons)) {
            cc.buttons = cardComp.buttons.map((b: any) => {
              if (String(b.type).toUpperCase() === 'QUICK_REPLY') {
                return { type: 'QUICK_REPLY', text: b.text };
              }
              if (String(b.type).toUpperCase() === 'URL') {
                return { type: 'URL', text: b.text, url: b.url };
              }
              return { ...b };
            });
          }
          return cc;
        }),
      }));
    }

    return c;
  });

  return {
    name: template.name,
    category: template.category,
    language: template.language,
    components,
  };
}

/**
 * Builds illustrative runtime outbound message payload dispatched to WhatsApp Cloud API POST /messages.
 */
export function buildMetaSendingPayload(template: Template): Record<string, any> {
  const components: any[] = [];

  const headerComp = template.components?.find((c) => c.type === 'HEADER');
  if (headerComp) {
    const fmt = String(headerComp.format || '').toUpperCase();
    if (fmt === 'IMAGE') {
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'image',
            image: {
              link: template.mediaAsset?.url || 'https://assets.oxiro.io/templates/header-banner.jpg',
            },
          },
        ],
      });
    } else if (fmt === 'VIDEO') {
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'video',
            video: {
              link: template.mediaAsset?.url || 'https://assets.oxiro.io/templates/header-video.mp4',
            },
          },
        ],
      });
    } else if (fmt === 'DOCUMENT') {
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'document',
            document: {
              link: template.mediaAsset?.url || 'https://assets.oxiro.io/templates/invoice.pdf',
              filename: template.mediaAsset?.originalFilename || 'Document.pdf',
            },
          },
        ],
      });
    } else if (fmt === 'TEXT' && /\{\{\d+\}\}/.test(headerComp.text || '')) {
      const sampleText = headerComp.example?.header_text?.[0] || 'Customer Notice';
      components.push({
        type: 'header',
        parameters: [
          {
            type: 'text',
            text: sampleText,
          },
        ],
      });
    }
  }

  const bodyComp = template.components?.find((c) => c.type === 'BODY');
  if (bodyComp && bodyComp.text) {
    const varMatches = bodyComp.text.match(/\{\{\d+\}\}/g);
    if (varMatches && varMatches.length > 0) {
      const uniqueVars = Array.from(new Set(varMatches));
      const samplePool = ['Customer', 'ORDER-1042', '20% OFF', 'Ahmedabad', 'Express'];
      const sampleValues =
        (bodyComp.example?.body_text && bodyComp.example.body_text[0]) ||
        uniqueVars.map((_, i) => samplePool[i] || `Sample ${i + 1}`);

      components.push({
        type: 'body',
        parameters: sampleValues.map((val: string) => ({
          type: 'text',
          text: String(val),
        })),
      });
    }
  }

  const buttonsComp = template.components?.find((c) => c.type === 'BUTTONS');
  if (buttonsComp && Array.isArray(buttonsComp.buttons)) {
    buttonsComp.buttons.forEach((btn, idx) => {
      const bType = String(btn.type || '').toUpperCase();
      if (bType === 'QUICK_REPLY') {
        components.push({
          type: 'button',
          sub_type: 'quick_reply',
          index: String(idx),
          parameters: [
            {
              type: 'payload',
              payload: `PAYLOAD_BTN_${idx + 1}`,
            },
          ],
        });
      } else if (bType === 'URL' && btn.url && btn.url.includes('{{1}}')) {
        components.push({
          type: 'button',
          sub_type: 'url',
          index: String(idx),
          parameters: [
            {
              type: 'text',
              text: 'track-12345',
            },
          ],
        });
      } else if (bType === 'COPY_CODE') {
        components.push({
          type: 'button',
          sub_type: 'copy_code',
          index: String(idx),
          parameters: [
            {
              type: 'coupon_code',
              coupon_code: btn.coupon_code || (btn as any).example || 'PROMO20',
            },
          ],
        });
      }
    });
  }

  const carouselComp = template.components?.find((c) => c.type === 'CAROUSEL');
  if (carouselComp && Array.isArray(carouselComp.cards)) {
    const cards = carouselComp.cards.map((card, idx) => {
      const cardComponents: any[] = [];
      const cHeader = card.components?.find((c) => c.type === 'HEADER');
      if (cHeader) {
        const fmt = String(cHeader.format || '').toUpperCase();
        if (fmt === 'IMAGE') {
          cardComponents.push({
            type: 'header',
            parameters: [
              {
                type: 'image',
                image: {
                  link: 'https://assets.oxiro.io/templates/carousel-sample.jpg',
                },
              },
            ],
          });
        } else if (fmt === 'VIDEO') {
          cardComponents.push({
            type: 'header',
            parameters: [
              {
                type: 'video',
                video: {
                  link: 'https://assets.oxiro.io/templates/carousel-sample.mp4',
                },
              },
            ],
          });
        }
      }
      const cBody = card.components?.find((c) => c.type === 'BODY');
      if (cBody && /\{\{\d+\}\}/.test(cBody.text || '')) {
        cardComponents.push({
          type: 'body',
          parameters: [
            {
              type: 'text',
              text: 'Item Sample',
            },
          ],
        });
      }
      const cButtons = card.components?.find((c) => c.type === 'BUTTONS');
      if (cButtons && Array.isArray(cButtons.buttons)) {
        cButtons.buttons.forEach((btn: any, bIdx: number) => {
          const bType = String(btn.type || '').toUpperCase();
          if (bType === 'QUICK_REPLY') {
            cardComponents.push({
              type: 'button',
              sub_type: 'quick_reply',
              index: String(bIdx),
              parameters: [
                {
                  type: 'payload',
                  payload: `CARD_${idx}_BTN_${bIdx + 1}`,
                },
              ],
            });
          } else if (bType === 'URL') {
            cardComponents.push({
              type: 'button',
              sub_type: 'url',
              index: String(bIdx),
              parameters: [
                {
                  type: 'text',
                  text: 'item-ref-123',
                },
              ],
            });
          }
        });
      }
      return {
        card_index: idx,
        components: cardComponents,
      };
    });

    components.push({
      type: 'carousel',
      cards,
    });
  }

  return {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: '{{RECIPIENT_PHONE_NUMBER}}',
    type: 'template',
    template: {
      name: template.name,
      language: {
        code: template.language,
      },
      ...(components.length > 0 ? { components } : {}),
    },
  };
}

interface AuthenticatedMediaPreviewProps {
  assetId?: string | null;
  format: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  fallbackUrl?: string | null;
  alt?: string;
  className?: string;
  docFilename?: string;
  docSizeBytes?: number;
  testId?: string;
}

export const AuthenticatedMediaPreview: React.FC<AuthenticatedMediaPreviewProps> = ({
  assetId,
  format,
  fallbackUrl,
  alt = 'Header media',
  className,
  docFilename,
  docSizeBytes,
  testId,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState<boolean>(false);
  const [retryTrigger, setRetryTrigger] = useState<number>(0);

  useEffect(() => {
    setImgError(false);
    // 1. Direct blob URL
    if (fallbackUrl && fallbackUrl.startsWith('blob:')) {
      setObjectUrl(fallbackUrl);
      setLoading(false);
      setError(null);
      return;
    }

    // 2. Resolve effective assetId (strip /api/templates/media/ if needed)
    let effectiveAssetId: string | undefined = undefined;
    if (assetId) {
      const match = assetId.match(/\/api\/templates\/media\/([0-9a-fA-F]{24})/);
      effectiveAssetId = match ? match[1] : assetId;
    } else if (fallbackUrl) {
      const match = fallbackUrl.match(/\/api\/templates\/media\/([0-9a-fA-F]{24})/);
      if (match) effectiveAssetId = match[1];
    }

    // Direct web URL fallback
    const directUrl =
      (fallbackUrl && (fallbackUrl.startsWith('http://') || fallbackUrl.startsWith('https://') || fallbackUrl.startsWith('data:')))
        ? fallbackUrl
        : (assetId && (assetId.startsWith('http://') || assetId.startsWith('https://') || assetId.startsWith('data:')))
        ? assetId
        : null;

    if (!effectiveAssetId) {
      if (directUrl) {
        setObjectUrl(directUrl);
        setLoading(false);
        setError(null);
      } else {
        setObjectUrl(null);
        setLoading(false);
        setError(null);
      }
      return;
    }

    let active = true;
    let localCreatedUrl: string | null = null;

    setLoading(true);
    setError(null);

    const forceFresh = retryTrigger > 0;

    api.templates
      .getMediaBlob(effectiveAssetId, forceFresh)
      .then((blob) => {
        if (!active) return;
        localCreatedUrl = URL.createObjectURL(blob);
        setObjectUrl(localCreatedUrl);
        setLoading(false);
      })
      .catch((err: any) => {
        if (!active) return;
        if (directUrl) {
          setObjectUrl(directUrl);
          setLoading(false);
          setError(null);
        } else {
          setError(err.message || 'Failed to load media preview');
          setLoading(false);
        }
      });

    return () => {
      active = false;
      if (localCreatedUrl) {
        URL.revokeObjectURL(localCreatedUrl);
      }
    };
  }, [assetId, fallbackUrl, retryTrigger]);

  if (loading) {
    return (
      <div className="wa-preview-loading" data-testid={testId ? `${testId}-loading` : 'wa-preview-loading'}>
        <div className="wa-preview-loading-spinner" />
        <span>Loading {format.toLowerCase()} preview...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="wa-preview-error" data-testid={testId ? `${testId}-error` : 'wa-preview-error'}>
        <AlertCircle size={20} className="wa-preview-error-icon" />
        <span className="wa-preview-error-title">Unable to render {format.toLowerCase()}</span>
        <span className="wa-preview-error-msg" title={error}>{error}</span>
        <button
          type="button"
          className="wa-preview-retry-btn"
          onClick={() => setRetryTrigger((prev) => prev + 1)}
        >
          <RefreshCw size={12} />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  if (format === 'DOCUMENT') {
    return (
      <div className="wa-preview-document-box" data-testid={testId || 'wa-preview-document'}>
        <FileText size={22} className="doc-icon" />
        <div className="doc-meta">
          <span className="doc-name">{docFilename || 'Document.pdf'}</span>
          <span className="doc-size">
            {docSizeBytes !== undefined && docSizeBytes > 0 ? formatBytes(docSizeBytes) : 'PDF'}
          </span>
        </div>
      </div>
    );
  }

  if (format === 'VIDEO') {
    return (
      <div className="wa-preview-video-box" data-testid={testId || 'wa-preview-video'}>
        {objectUrl ? (
          <video
            src={objectUrl}
            controls
            className={`wa-preview-video ${className || ''}`}
          />
        ) : (
          <div className="wa-media-header">
            <Video size={18} />
            <span>[VIDEO Attachment]</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="wa-preview-image-box" data-testid={testId || 'wa-preview-image'}>
      {objectUrl && !imgError ? (
        <img
          src={objectUrl}
          alt={alt}
          className={`wa-preview-image ${className || ''}`}
          onError={() => setImgError(true)}
        />
      ) : (
        <div
          className="wa-media-header wa-image-header"
          style={{
            borderRadius: '6px',
            overflow: 'hidden',
            marginBottom: '0.4rem',
            background: '#1e293b',
            minHeight: '80px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#94a3b8',
          }}
          data-testid="preview-image-header"
        >
          <Image size={22} style={{ color: '#38bdf8', marginBottom: 4 }} />
          <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#94a3b8' }}>
            {imgError ? 'Image unavailable' : alt || '[Image Header]'}
          </span>
        </div>
      )}
    </div>
  );
};

export const TemplatesView: React.FC = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  // State
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [componentFilter, setComponentFilter] = useState<string>('ALL');

  // Selected for detail view / preview modal
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusDetails, setStatusDetails] = useState<any | null>(null);

  // Simulator State for Wababa Preview Modal
  const [simulatorDevice, setSimulatorDevice] = useState<'android' | 'ios'>('android');
  const [simulatorMode, setSimulatorMode] = useState<'sample' | 'raw'>('sample');
  const [copiedPreviewJson, setCopiedPreviewJson] = useState(false);

  // Template Defaults Management State (for Preview Modal)
  const [editingDefaults, setEditingDefaults] = useState<{
    variables: Record<string, string>;
    headerMedia?: {
      type: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      mediaAssetId?: string;
      url?: string;
      originalFilename?: string;
      detectedMimeType?: string;
      sizeBytes?: number;
    };
    carouselCards?: Array<{
      cardIndex: number;
      variables?: Record<string, string>;
      headerMedia?: {
        type: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
        mediaAssetId?: string;
        url?: string;
        originalFilename?: string;
        detectedMimeType?: string;
        sizeBytes?: number;
      };
    }>;
  }>({ variables: {} });
  const [savingDefaults, setSavingDefaults] = useState<boolean>(false);
  const [defaultsSuccess, setDefaultsSuccess] = useState<string | null>(null);
  const [defaultsError, setDefaultsError] = useState<string | null>(null);
  const [uploadingDefaultsMedia, setUploadingDefaultsMedia] = useState<boolean>(false);

  useEffect(() => {
    if (selectedTemplate) {
      setDefaultsSuccess(null);
      setDefaultsError(null);
      const curDefaults = selectedTemplate.defaults || {};
      const initialVars: Record<string, string> = { ...(curDefaults.variables || {}) };

      const bodyComp = selectedTemplate.components?.find((c) => c.type === 'BODY');
      const fallbackExamples = bodyComp?.example?.body_text?.[0] || [];
      const varCount = selectedTemplate.variableCount || 0;
      for (let i = 0; i < varCount; i++) {
        const k = String(i + 1);
        if (!initialVars[k] && fallbackExamples[i]) {
          initialVars[k] = fallbackExamples[i];
        }
      }

      setEditingDefaults({
        variables: initialVars,
        headerMedia: curDefaults.headerMedia || (selectedTemplate.mediaAsset ? {
          type: selectedTemplate.mediaAsset.headerFormat,
          mediaAssetId: selectedTemplate.mediaAsset.mediaAssetId,
          url: selectedTemplate.mediaAsset.url || `/api/templates/media/${selectedTemplate.mediaAsset.mediaAssetId}`,
          originalFilename: selectedTemplate.mediaAsset.originalFilename,
          sizeBytes: selectedTemplate.mediaAsset.sizeBytes,
        } : undefined),
        carouselCards: curDefaults.carouselCards || [],
      });
    }
  }, [selectedTemplate]);

  const handleSaveDefaults = async () => {
    if (!selectedTemplate) return;
    try {
      setSavingDefaults(true);
      setDefaultsError(null);
      setDefaultsSuccess(null);
      const res = await api.templates.updateTemplateDefaults(selectedTemplate._id, editingDefaults);
      if (res.success) {
        setDefaultsSuccess('Template defaults updated successfully! Future sends will automatically use these values.');
        setSelectedTemplate({
          ...selectedTemplate,
          defaults: res.defaults,
        });
        setTemplates((prev) =>
          prev.map((t) => (t._id === selectedTemplate._id ? { ...t, defaults: res.defaults } : t))
        );
      }
    } catch (err: any) {
      setDefaultsError(err.message || 'Failed to update template defaults');
    } finally {
      setSavingDefaults(false);
    }
  };

  const handleDefaultsMediaUpload = async (file: File) => {
    try {
      setUploadingDefaultsMedia(true);
      setDefaultsError(null);
      const formData = new FormData();
      formData.append('media', file);
      const hComp = selectedTemplate?.components?.find((c) => c.type === 'HEADER');
      if (hComp?.format) {
        formData.append('headerFormat', hComp.format);
      }
      const res = await api.templates.uploadMedia(formData);
      if (res.success && res.asset) {
        setEditingDefaults((prev) => ({
          ...prev,
          headerMedia: {
            type: res.asset.headerFormat,
            mediaAssetId: res.asset.mediaAssetId,
            url: res.asset.url,
            originalFilename: res.asset.originalFilename,
            detectedMimeType: res.asset.detectedMimeType,
            sizeBytes: res.asset.sizeBytes,
          },
        }));
      }
    } catch (err: any) {
      setDefaultsError(err.message || 'Failed to upload header media');
    } finally {
      setUploadingDefaultsMedia(false);
    }
  };

  const handleCardDefaultsMediaUpload = async (cardIndex: number, file: File) => {
    try {
      setUploadingDefaultsMedia(true);
      setDefaultsError(null);
      const formData = new FormData();
      formData.append('media', file);
      formData.append('headerFormat', 'IMAGE');
      const res = await api.templates.uploadMedia(formData);
      if (res.success && res.asset) {
        setEditingDefaults((prev) => {
          const currentCards = [...(prev.carouselCards || [])];
          const foundIdx = currentCards.findIndex((c) => c.cardIndex === cardIndex);
          const updatedCard = {
            cardIndex,
            headerMedia: {
              type: 'IMAGE' as const,
              mediaAssetId: res.asset.mediaAssetId,
              url: res.asset.url,
              originalFilename: res.asset.originalFilename,
              detectedMimeType: res.asset.detectedMimeType,
              sizeBytes: res.asset.sizeBytes,
            },
          };
          if (foundIdx >= 0) {
            currentCards[foundIdx] = { ...currentCards[foundIdx], ...updatedCard };
          } else {
            currentCards.push(updatedCard);
          }
          return { ...prev, carouselCards: currentCards };
        });
      }
    } catch (err: any) {
      setDefaultsError(err.message || 'Failed to upload card media');
    } finally {
      setUploadingDefaultsMedia(false);
    }
  };

  // Lock background scroll and listen for Escape key when preview modal is open
  useEffect(() => {
    if (selectedTemplate) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setSelectedTemplate(null);
        }
      };

      window.addEventListener('keydown', handleKeyDown);
      return () => {
        document.body.style.overflow = originalOverflow;
        window.removeEventListener('keydown', handleKeyDown);
      };
    }
  }, [selectedTemplate]);

  // Modals
  const [jsonViewingTemplate, setJsonViewingTemplate] = useState<Template | null>(null);
  const [jsonPayloadTab, setJsonPayloadTab] = useState<'creation' | 'sending'>('creation');
  const [copiedJson, setCopiedJson] = useState(false);

  const [connectModalTemplate, setConnectModalTemplate] = useState<Template | null>(null);
  const [connectMainTab, setConnectMainTab] = useState<'snippets' | 'testSender' | 'sentLogs'>('snippets');
  const [connectCodeLang, setConnectCodeLang] = useState<'curl' | 'woocommerce' | 'node' | 'python'>('curl');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // API Key State inside Connect Modal
  const [apiKeyList, setApiKeyList] = useState<ApiKeyItem[]>([]);
  const [revealedApiKey, setRevealedApiKey] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [copiedApiKey, setCopiedApiKey] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
  const [showRotateConfirm, setShowRotateConfirm] = useState(false);
  const [isRotatingKey, setIsRotatingKey] = useState(false);
  const [keyRotationNotice, setKeyRotationNotice] = useState<string | null>(null);

  // Test Sender State
  const [testRecipientPhone, setTestRecipientPhone] = useState('');
  const [testVariables, setTestVariables] = useState<Record<number, string>>({});
  const [testMediaUrl, setTestMediaUrl] = useState('');
  const [testDocumentFilename, setTestDocumentFilename] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [showTestConfirm, setShowTestConfirm] = useState(false);
  const [testSendResult, setTestSendResult] = useState<PublicMessageResponse | null>(null);
  const [testSendError, setTestSendError] = useState<string | null>(null);

  // Sent Logs State
  const [templateSentLogs, setTemplateSentLogs] = useState<TemplateSentLog[]>([]);
  const [loadingSentLogs, setLoadingSentLogs] = useState(false);
  const [sentLogsError, setSentLogsError] = useState<string | null>(null);

  const [showBulkSubmit, setShowBulkSubmit] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<string[]>([]);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkSubmitLogs, setBulkSubmitLogs] = useState<string[]>([]);

  const [duplicating, setDuplicating] = useState(false);

  // Sync state
  const [syncing, setSyncing] = useState(false);

  // Builder Workspace State
  const [showBuilder, setShowBuilder] = useState(false);
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [builderName, setBuilderName] = useState('');
  const [builderCategory, setBuilderCategory] = useState<TemplateCategory>('MARKETING');
  const [builderLanguage, setBuilderLanguage] = useState('en_US');
  const [builderSubtype, setBuilderSubtype] = useState<
    'DEFAULT' | 'CATALOGUE' | 'FLOWS' | 'RECEIPT' | 'CALL_CONSENT'
  >('DEFAULT');
  const [messageFormat, setMessageFormat] = useState<'STANDARD' | 'CAROUSEL'>('STANDARD');

  // Format Switch Modal State
  const [showFormatModal, setShowFormatModal] = useState(false);
  const [pendingFormat, setPendingFormat] = useState<'STANDARD' | 'CAROUSEL' | null>(null);

  // Authentication Category State
  const [authOtpType, setAuthOtpType] = useState<'COPY_CODE' | 'ONE_TAP'>('COPY_CODE');
  const [authButtonText, setAuthButtonText] = useState('Copy Code');
  const [authCodeExpirationMinutes, setAuthCodeExpirationMinutes] = useState<number | null>(10);
  const [authAddSecurityRecommendation, setAuthAddSecurityRecommendation] = useState(true);
  const [authCodeSample, setAuthCodeSample] = useState('104928');

  // Media Source State (Upload vs Public URL)
  const [mediaSourceType, setMediaSourceType] = useState<'UPLOAD' | 'URL'>('UPLOAD');
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');

  // Builder Components
  const [hasHeader, setHasHeader] = useState(false);
  const [headerFormat, setHeaderFormat] = useState<
    'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION'
  >('NONE');
  const [headerText, setHeaderText] = useState('');
  const [headerLocation, setHeaderLocation] = useState({
    name: '',
    address: '',
    latitude: '',
    longitude: '',
  });

  // Media Attachment State (MongoDB GridFS)
  const [mediaAssetId, setMediaAssetId] = useState<string | null>(null);
  const [mediaPreviewUrl, setMediaPreviewUrl] = useState<string | null>(null);
  const [uploadedFileMeta, setUploadedFileMeta] = useState<{
    mediaAssetId: string;
    filename: string;
    originalFilename?: string;
    sizeBytes: number;
    detectedMimeType?: string;
    storageStatus?: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [lastSelectedFile, setLastSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceFileInputRef = useRef<HTMLInputElement | null>(null);

  const [bodyText, setBodyText] = useState('Hello {{1}}, welcome to Oxiro! Your account is ready.');
  const [bodyExamples, setBodyExamples] = useState<Record<number, string>>({ 1: 'Customer' });
  const [hasFooter, setHasFooter] = useState(false);
  const [footerText, setFooterText] = useState('Reply STOP to unsubscribe');

  // Buttons State
  const [buttons, setButtons] = useState<
    Array<{
      type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE';
      text: string;
      url?: string;
      phone_number?: string;
      phoneNumber?: string;
      coupon_code?: string;
      urlSample?: string;
    }>
  >([]);
  const [buttonMode, setButtonMode] = useState<'NONE' | 'QUICK_REPLY' | 'CTA'>('NONE');
  const [marketingOptOut, setMarketingOptOut] = useState(false);

  // Carousel Cards State
  const [carouselCards, setCarouselCards] = useState<
    Array<{
      id: string;
      bodyText: string;
      headerFormat?: 'IMAGE' | 'VIDEO';
      mediaUrl?: string;
      mediaPreviewUrl?: string;
      mediaAssetId?: string;
      exampleHandle?: string;
      buttons: Array<{ type: 'QUICK_REPLY' | 'URL'; text: string; url?: string }>;
    }>
  >([
    {
      id: 'card-1',
      bodyText: 'Special Card Offer 1',
      headerFormat: 'IMAGE',
      buttons: [{ type: 'QUICK_REPLY', text: 'View Item' }],
    },
    {
      id: 'card-2',
      bodyText: 'Special Card Offer 2',
      headerFormat: 'IMAGE',
      buttons: [{ type: 'QUICK_REPLY', text: 'View Item' }],
    },
  ]);
  const [activeCardIndex, setActiveCardIndex] = useState(0);
  const [carouselUploadingIndex, setCarouselUploadingIndex] = useState<number | null>(null);

  // Simulator & Preflight State
  const [previewDevice, setPreviewDevice] = useState<'ANDROID' | 'IOS'>('ANDROID');
  const [previewRenderMode, setPreviewRenderMode] = useState<'SAMPLE' | 'RAW'>('SAMPLE');
  const [previewActiveTab, setPreviewActiveTab] = useState<'PREVIEW' | 'CHECK'>('PREVIEW');

  // Workspace Dialogs & Unsaved changes tracking
  const [isDirty, setIsDirty] = useState(false);
  const [showAiModal, setShowAiModal] = useState(false);
  const [showManagerModal, setShowManagerModal] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
  const [showLangDropdown, setShowLangDropdown] = useState(false);
  const [langSearch, setLangSearch] = useState('');
  const [aiPrompt, setAiPrompt] = useState('');

  const [validating, setValidating] = useState(false);
  const [validationErrors, setValidationErrors] = useState<string[] | null>(null);
  const [validationPassed, setValidationPassed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cardUploadErrors, setCardUploadErrors] = useState<Record<number, string>>({});

  // Template Deletion State
  const [deletingTemplate, setDeletingTemplate] = useState<Template | null>(null);
  const [confirmMetaDeletion, setConfirmMetaDeletion] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteDiagnostic, setDeleteDiagnostic] = useState<{
    code?: string;
    resolutionSteps?: string[];
    activeCampaigns?: Array<{ id: string; name: string; status: string }>;
  } | null>(null);
  const [forceDelete, setForceDelete] = useState(false);

  // Cleanup object URLs on unmount to prevent browser memory leaks
  useEffect(() => {
    return () => {
      if (mediaPreviewUrl && mediaPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(mediaPreviewUrl);
      }
    };
  }, [mediaPreviewUrl]);

  // Helper to replace {{1}}, {{2}} with realistic sample values in Sample mode
  const renderSampleBodyText = useCallback((template: Template, text?: string) => {
    if (!text) return null;
    const bodyComp = template.components?.find((c) => c.type === 'BODY');
    const examples = (bodyComp as any)?.example?.body_text?.[0] as string[] | undefined;
    const defaultExamples: Record<number, string> = {
      1: 'Customer',
      2: 'ORDER-1042',
      3: '₹499',
      4: '28 Oct 2026',
    };

    return text.split(/(\{\{\d+\}\})/).map((part, pIdx) => {
      const match = part.match(/^\{\{(\d+)\}\}$/);
      if (match) {
        const vIdx = parseInt(match[1], 10);
        const sampleVal = (examples && examples[vIdx - 1]) || defaultExamples[vIdx] || `[Sample ${vIdx}]`;
        return (
          <span key={pIdx} className="var-sample-value" title={`Sample value for {{${vIdx}}}`}>
            {sampleVal}
          </span>
        );
      }
      return part;
    });
  }, []);

  // Helper to render raw text with highlighted {{1}}, {{2}} chips in Raw mode
  const renderRawBodyText = useCallback((text?: string) => {
    if (!text) return null;
    return text.split(/(\{\{\d+\}\})/).map((part, pIdx) => {
      const match = part.match(/^\{\{(\d+)\}\}$/);
      if (match) {
        return (
          <span key={pIdx} className="var-raw-chip" title={`Variable {{${match[1]}}}`}>
            {part}
          </span>
        );
      }
      return part;
    });
  }, []);

  // Load Templates
  const loadTemplates = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.templates.listTemplates();
      if (res.success) {
        setTemplates(res.templates || []);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch templates');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  // Derived Metric Counts (Accurate tenant catalog summary)
  const metrics = useMemo(() => {
    const total = templates.length;
    const approved = templates.filter((t) => t.status === 'APPROVED').length;
    const underReview = templates.filter((t) => t.status === 'PENDING' || t.status === 'SUBMITTED').length;
    const rejected = templates.filter((t) => t.status === 'REJECTED' || t.status === 'SUBMISSION_PENDING').length;
    return { total, approved, underReview, rejected };
  }, [templates]);

  // Sync templates from Meta
  const handleSyncMeta = async () => {
    if (!isAdmin) return;
    try {
      setSyncing(true);
      setError(null);
      const res = await api.templates.syncTemplates();
      setActionSuccess(`Successfully synchronized ${res.synced ?? 0} templates with Meta Cloud API.`);
      await loadTemplates();
    } catch (err: any) {
      setError(err.message || 'Meta template synchronization failed');
    } finally {
      setSyncing(false);
    }
  };

  // Inspect submission state
  const handleCheckStatus = async (templateId: string) => {
    try {
      setCheckingStatus(true);
      const res = await api.templates.getSubmissionStatus(templateId);
      if (res.success) {
        const stateData = res.state || (res as any).submissionState || res;
        setStatusDetails(stateData);
        setActionSuccess(`Live status retrieved: ${res.status || stateData?.status || 'Synced'}`);
        await loadTemplates();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to check template status');
    } finally {
      setCheckingStatus(false);
    }
  };

  // Submit draft for review
  const handleSubmitDraft = async (templateId: string) => {
    if (!isAdmin) return;
    try {
      setSubmitting(true);
      setError(null);
      const res = await api.templates.submitForReview(templateId);
      if (res.success) {
        setActionSuccess('Template submitted to Meta for review!');
        setSelectedTemplate(res.template);
        await loadTemplates();
      }
    } catch (err: any) {
      setError(err.message || 'Template submission to Meta failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Duplicate a template locally as DRAFT
  const handleDuplicateTemplate = async (template: Template) => {
    if (!isAdmin) return;
    try {
      setDuplicating(true);
      setError(null);
      const randSuffix = Math.floor(1000 + Math.random() * 9000);
      const baseName = template.name.replace(/_copy(_\d+)?$/, '');
      const newName = `${baseName}_copy_${randSuffix}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');

      const res = await api.templates.createTemplate({
        name: newName,
        language: template.language || 'en_US',
        category: template.category || 'UTILITY',
        components: template.components || [],
        mediaAssetId: template.mediaAssetId || undefined,
        submit: false,
      });

      if (res.success) {
        setActionSuccess(`Template "${template.name}" duplicated as draft "${newName}".`);
        await loadTemplates();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to duplicate template');
    } finally {
      setDuplicating(false);
    }
  };

  // Helper for generating harmless fictional variable examples
  const getDefaultExample = (idx: number): string => {
    switch (idx) {
      case 1:
        return 'Customer';
      case 2:
        return 'ORD-1001';
      case 3:
        return '10% OFF';
      case 4:
        return '24 hours';
      default:
        return `Sample ${idx}`;
    }
  };

  // Parse numeric variable indices in body in ascending order
  const variableIndices = useMemo(() => {
    const matches = Array.from(bodyText.matchAll(/\{\{(\d+)\}\}/g));
    if (!matches || matches.length === 0) return [];
    const unique = Array.from(new Set(matches.map((m) => parseInt(m[1], 10))));
    return unique.sort((a, b) => a - b);
  }, [bodyText]);

  // Check for malformed or non-sequential variables in BODY
  const invalidVariableSyntax = useMemo(() => {
    const invalidMatches = bodyText.match(/\{\{([^0-9\}]+|\s*)\}\}/g);
    if (invalidMatches && invalidMatches.length > 0) {
      return `Invalid variable format in BODY: "${invalidMatches.join(', ')}". Meta variables must be numeric like {{1}}, {{2}}.`;
    }
    for (let i = 0; i < variableIndices.length; i++) {
      const expected = i + 1;
      if (variableIndices[i] !== expected) {
        return `BODY variables must be sequential without gaps. Expected {{${expected}}}, but found {{${variableIndices[i]}}}.`;
      }
    }
    return null;
  }, [bodyText, variableIndices]);

  // Synchronize default examples for newly detected variables while preserving existing edits
  useEffect(() => {
    if (variableIndices.length > 0) {
      setBodyExamples((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const idx of variableIndices) {
          if (next[idx] === undefined) {
            next[idx] = getDefaultExample(idx);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [variableIndices]);

  // Invalidate validation status when body text or variable examples change
  const handleBodyTextChange = (text: string) => {
    setBodyText(text);
    setValidationPassed(false);
    setValidationErrors(null);
  };

  const handleExampleChange = (idx: number, val: string) => {
    setBodyExamples((prev) => ({
      ...prev,
      [idx]: val,
    }));
    setValidationPassed(false);
    setValidationErrors(null);
  };

  // Handle confirmed template deletion (local draft or Meta template)
  const handleConfirmDelete = async (forceOverride = false) => {
    if (!deletingTemplate) return;
    const isMeta = Boolean(deletingTemplate.providerTemplateId || deletingTemplate.status !== 'DRAFT');
    try {
      setIsDeleting(true);
      setDeleteError(null);
      setDeleteDiagnostic(null);

      const deleteOptions: { deleteFromMeta: boolean; force?: boolean } = {
        deleteFromMeta: isMeta,
      };
      if (forceOverride || forceDelete) {
        deleteOptions.force = true;
      }

      const res = await api.templates.deleteTemplate(deletingTemplate._id, deleteOptions);

      if (res.success) {
        setActionSuccess(res.message || 'Template deleted successfully');
        if (selectedTemplate?._id === deletingTemplate._id) {
          setSelectedTemplate(null);
        }
        if (editingTemplateId === deletingTemplate._id) {
          setShowBuilder(false);
          resetBuilder();
        }
        setDeletingTemplate(null);
        setForceDelete(false);
        await loadTemplates();
      } else {
        setDeleteError(res.message || res.error || 'Failed to delete template');
        if (res.resolutionSteps || res.activeCampaigns || res.code) {
          setDeleteDiagnostic({
            code: res.code,
            resolutionSteps: res.resolutionSteps,
            activeCampaigns: res.activeCampaigns,
          });
        }
      }
    } catch (err: any) {
      setDeleteError(err.message || 'Error occurred while deleting template');
      if (err.resolutionSteps || err.activeCampaigns || err.code) {
        setDeleteDiagnostic({
          code: err.code,
          resolutionSteps: err.resolutionSteps,
          activeCampaigns: err.activeCampaigns,
        });
      }
    } finally {
      setIsDeleting(false);
    }
  };

  // Header format change handler: Wababa 6-option segmented selector (None, Text, Image, Video, Document, Location)
  const handleHeaderFormatChange = (
    newFormat: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION'
  ) => {
    if (newFormat === 'NONE') {
      if (mediaPreviewUrl && mediaPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(mediaPreviewUrl);
      }
      setHasHeader(false);
      setHeaderFormat('NONE');
      setHeaderText('');
      setMediaAssetId(null);
      setUploadedFileMeta(null);
      setMediaPreviewUrl(null);
      setUploadError(null);
      setUploadSuccess(null);
      setLastSelectedFile(null);
      setHeaderMediaUrl('');
      setIsDirty(true);
      return;
    }

    if (newFormat !== headerFormat || !hasHeader) {
      if (mediaPreviewUrl && mediaPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(mediaPreviewUrl);
      }
      if (
        !['IMAGE', 'VIDEO', 'DOCUMENT'].includes(newFormat) ||
        (headerFormat && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerFormat) && headerFormat !== newFormat)
      ) {
        setMediaAssetId(null);
        setUploadedFileMeta(null);
        setMediaPreviewUrl(null);
        setHeaderMediaUrl('');
      }
      setUploadError(null);
      setUploadSuccess(null);
      setLastSelectedFile(null);
      setHasHeader(true);
      setHeaderFormat(newFormat);
      setIsDirty(true);
    }
  };

  // Handle file selection and immediate GridFS persistence
  const handleFileSelect = async (file: File) => {
    if (!file) return;
    setUploadError(null);
    setUploadSuccess(null);
    setLastSelectedFile(file);

    const ext = '.' + file.name.split('.').pop()?.toLowerCase();
    const allowedExts: Record<string, string[]> = {
      IMAGE: ['.jpg', '.jpeg', '.png'],
      VIDEO: ['.mp4'],
      DOCUMENT: ['.pdf'],
    };
    const maxSizes: Record<string, number> = {
      IMAGE: 5 * 1024 * 1024,
      VIDEO: 16 * 1024 * 1024,
      DOCUMENT: 100 * 1024 * 1024,
    };

    if (!allowedExts[headerFormat]?.includes(ext)) {
      setUploadError(
        `Invalid file extension "${ext}" for ${headerFormat}. Accepted: ${allowedExts[headerFormat]?.join(', ') || 'supported formats'}`
      );
      return;
    }

    if (file.size > maxSizes[headerFormat]) {
      const maxMb = Math.round(maxSizes[headerFormat] / (1024 * 1024));
      setUploadError(`File exceeds maximum allowed size of ${maxMb} MB for ${headerFormat} headers.`);
      return;
    }

    if (mediaPreviewUrl && mediaPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(mediaPreviewUrl);
    }
    const localUrl = URL.createObjectURL(file);
    setMediaPreviewUrl(localUrl);
    setIsDirty(true);

    try {
      setUploading(true);
      const formData = new FormData();
      formData.append('file', file);
      formData.append('headerFormat', headerFormat);
      formData.append('category', builderCategory);
      if (editingTemplateId) {
        formData.append('templateId', editingTemplateId);
      }

      const res = await api.templates.uploadMedia(formData);
      if (res.success && res.asset) {
        setMediaAssetId(res.asset.mediaAssetId);
        setUploadedFileMeta({
          mediaAssetId: res.asset.mediaAssetId,
          filename: res.asset.originalFilename,
          originalFilename: res.asset.originalFilename,
          sizeBytes: res.asset.sizeBytes,
          detectedMimeType: res.asset.detectedMimeType,
          storageStatus: 'STORED',
        });
        setUploadSuccess(`Uploaded "${res.asset.originalFilename}" successfully (${formatBytes(res.asset.sizeBytes)}). Stored securely in MongoDB GridFS.`);
      }
    } catch (err: any) {
      setUploadError(err.message || 'Failed to upload media attachment to server');
      setMediaAssetId(null);
    } finally {
      setUploading(false);
    }
  };

  // Remove attached media
  const handleRemoveMedia = async () => {
    if (mediaPreviewUrl && mediaPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(mediaPreviewUrl);
    }
    const assetIdToDelete = mediaAssetId;
    setMediaAssetId(null);
    setUploadedFileMeta(null);
    setMediaPreviewUrl(null);
    setUploadError(null);
    setUploadSuccess(null);
    setLastSelectedFile(null);
    setHeaderMediaUrl('');
    setIsDirty(true);

    if (assetIdToDelete && !editingTemplateId) {
      try {
        await api.templates.deleteMedia(assetIdToDelete);
      } catch {
        // Ignore deletion errors for unpersisted draft files
      }
    }
  };

  // Category Change Handler with State Synchronization
  const handleCategoryChange = (newCat: TemplateCategory) => {
    if (newCat === builderCategory) return;
    setIsDirty(true);
    setValidationPassed(false);
    setValidationErrors(null);
    setBuilderCategory(newCat);

    if (newCat === 'MARKETING') {
      if (builderCategory === 'AUTHENTICATION') {
        if (bodyText.includes('verification code')) {
          setBodyText('Hello {{1}}, welcome to Oxiro! Your account is ready.');
          setBodyExamples({ 1: 'Customer' });
        }
        setButtons([]);
        setButtonMode('NONE');
      }
    } else if (newCat === 'UTILITY') {
      if (builderSubtype === 'CATALOGUE') {
        setBuilderSubtype('DEFAULT');
      }
      if (messageFormat === 'CAROUSEL') {
        setMessageFormat('STANDARD');
      }
      if (builderCategory === 'AUTHENTICATION') {
        if (bodyText.includes('verification code')) {
          setBodyText('Hello {{1}}, your order {{2}} has been confirmed.');
          setBodyExamples({ 1: 'Customer', 2: 'ORD-9821' });
        }
        setButtons([]);
        setButtonMode('NONE');
      }
    } else if (newCat === 'AUTHENTICATION') {
      if (messageFormat === 'CAROUSEL') {
        setMessageFormat('STANDARD');
      }
      setHasHeader(false);
      setHeaderFormat('NONE');
      setHeaderText('');
      setMediaAssetId(null);
      setUploadedFileMeta(null);
      setMediaPreviewUrl(null);
      setHeaderMediaUrl('');
      setHasFooter(false);
      const expiryNote = authCodeExpirationMinutes ? ` This code expires in ${authCodeExpirationMinutes} minutes.` : '';
      const recommendation = authAddSecurityRecommendation ? ' For your security, do not share this code with anyone.' : '';
      setBodyText(`{{1}} is your verification code.${expiryNote}${recommendation}`);
      setBodyExamples({ 1: authCodeSample || '104928' });
      setButtons([
        {
          type: 'COPY_CODE',
          text: authButtonText || 'Copy Code',
          coupon_code: authCodeSample || '104928',
        },
      ]);
      setButtonMode('CTA');
    }
  };

  // Auth Configuration Handlers
  const handleUpdateAuthSecurity = (includeRecommendation: boolean) => {
    setAuthAddSecurityRecommendation(includeRecommendation);
    setIsDirty(true);
    const expiryNote = authCodeExpirationMinutes ? ` This code expires in ${authCodeExpirationMinutes} minutes.` : '';
    const recommendation = includeRecommendation ? ' For your security, do not share this code with anyone.' : '';
    setBodyText(`{{1}} is your verification code.${expiryNote}${recommendation}`);
  };

  const handleUpdateAuthExpiry = (mins: number | null) => {
    setAuthCodeExpirationMinutes(mins);
    setIsDirty(true);
    const expiryNote = mins ? ` This code expires in ${mins} minutes.` : '';
    const recommendation = authAddSecurityRecommendation ? ' For your security, do not share this code with anyone.' : '';
    setBodyText(`{{1}} is your verification code.${expiryNote}${recommendation}`);
  };

  const handleUpdateAuthCodeSample = (code: string) => {
    setAuthCodeSample(code);
    setBodyExamples((prev) => ({ ...prev, 1: code }));
    setButtons((prev) =>
      prev.map((b) => (b.type === 'COPY_CODE' ? { ...b, coupon_code: code } : b))
    );
    setIsDirty(true);
  };

  const handleUpdateAuthButtonText = (btnText: string) => {
    setAuthButtonText(btnText);
    setButtons((prev) =>
      prev.map((b) => (b.type === 'COPY_CODE' ? { ...b, text: btnText } : b))
    );
    setIsDirty(true);
  };

  // Carousel Per-Card Button & Media Handlers
  const handleAddCardButton = (cardIdx: number, type: 'QUICK_REPLY' | 'URL') => {
    setCarouselCards((prev) =>
      prev.map((card, idx) => {
        if (idx !== cardIdx) return card;
        const currentButtons = card.buttons || [];
        if (currentButtons.length >= 2) return card;
        return {
          ...card,
          buttons: [
            ...currentButtons,
            { type, text: type === 'URL' ? 'Learn More' : 'View Item', ...(type === 'URL' ? { url: 'https://example.com' } : {}) },
          ],
        };
      })
    );
    setIsDirty(true);
  };

  const handleUpdateCardButton = (cardIdx: number, btnIdx: number, field: string, value: string) => {
    setCarouselCards((prev) =>
      prev.map((card, idx) => {
        if (idx !== cardIdx) return card;
        const newButtons = [...(card.buttons || [])];
        if (newButtons[btnIdx]) {
          newButtons[btnIdx] = { ...newButtons[btnIdx], [field]: value };
        }
        return { ...card, buttons: newButtons };
      })
    );
    setIsDirty(true);
  };

  const handleRemoveCardButton = (cardIdx: number, btnIdx: number) => {
    setCarouselCards((prev) =>
      prev.map((card, idx) => {
        if (idx !== cardIdx) return card;
        const newButtons = (card.buttons || []).filter((_, bIdx) => bIdx !== btnIdx);
        return { ...card, buttons: newButtons };
      })
    );
    setIsDirty(true);
  };

  const handleSyncCarouselButtonsAcrossCards = () => {
    const sourceButtons = carouselCards[activeCardIndex]?.buttons || [];
    setCarouselCards((prev) =>
      prev.map((card) => ({
        ...card,
        buttons: sourceButtons.map((b) => ({ ...b })),
      }))
    );
    setIsDirty(true);
    setActionSuccess('Card button structure synchronized across all carousel cards for Meta compliance!');
  };

  const handleMoveButton = (idx: number, direction: 'UP' | 'DOWN') => {
    const targetIdx = direction === 'UP' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= buttons.length) return;
    const newButtons = [...buttons];
    const temp = newButtons[idx];
    newButtons[idx] = newButtons[targetIdx];
    newButtons[targetIdx] = temp;
    setButtons(newButtons);
    setIsDirty(true);
  };

  // Reset Builder
  const resetBuilder = () => {
    setEditingTemplateId(null);
    setBuilderName('');
    setBuilderCategory('MARKETING');
    setBuilderLanguage('en_US');
    setBuilderSubtype('DEFAULT');
    setMessageFormat('STANDARD');
    setHasHeader(false);
    setHeaderFormat('NONE');
    setHeaderText('');
    setHeaderLocation({ name: '', address: '', latitude: '', longitude: '' });
    setMediaAssetId(null);
    setUploadedFileMeta(null);
    setHeaderMediaUrl('');
    setMediaSourceType('UPLOAD');
    if (mediaPreviewUrl && mediaPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(mediaPreviewUrl);
    }
    setMediaPreviewUrl(null);
    setUploadError(null);
    setUploadSuccess(null);
    setLastSelectedFile(null);
    setDragOver(false);
    setBodyText('Hello {{1}}, welcome to Oxiro! Your account is ready.');
    setBodyExamples({ 1: 'Customer' });
    setHasFooter(false);
    setFooterText('Reply STOP to unsubscribe');
    setButtons([]);
    setButtonMode('NONE');
    setMarketingOptOut(false);
    setMediaSourceType('UPLOAD');
    setHeaderMediaUrl('');
    setAuthOtpType('COPY_CODE');
    setAuthButtonText('Copy Code');
    setAuthCodeExpirationMinutes(10);
    setAuthAddSecurityRecommendation(true);
    setAuthCodeSample('104928');
    setCarouselCards([
      {
        id: 'card-1',
        bodyText: 'Special Card Offer 1',
        headerFormat: 'IMAGE',
        buttons: [{ type: 'QUICK_REPLY', text: 'View Item' }],
      },
      {
        id: 'card-2',
        bodyText: 'Special Card Offer 2',
        headerFormat: 'IMAGE',
        buttons: [{ type: 'QUICK_REPLY', text: 'View Item' }],
      },
    ]);
    setActiveCardIndex(0);
    setValidationErrors(null);
    setValidationPassed(false);
    setIsDirty(false);
    setPreviewActiveTab('PREVIEW');
  };

  // Open an existing draft for editing / resuming
  const openEditDraft = (template: Template) => {
    resetBuilder();
    setEditingTemplateId(template._id);
    setBuilderName(template.name);
    setBuilderCategory(template.category);
    setBuilderLanguage(template.language);

    const header = (template.components || []).find((c) => c.type === 'HEADER');
    if (header) {
      setHasHeader(true);
      const fmt = (header.format || 'TEXT').toUpperCase() as any;
      setHeaderFormat(fmt);
      if (fmt === 'TEXT') {
        setHeaderText(header.text || '');
      } else if (fmt === 'LOCATION') {
        // Location header
      } else {
        if (header.example?.header_handle?.[0] && header.example.header_handle[0].startsWith('http')) {
          setHeaderMediaUrl(header.example.header_handle[0]);
          setMediaSourceType('URL');
        }
        const ma = (template as any).mediaAsset;
        const defMedia = template.defaults?.headerMedia;
        const assetId = template.mediaAssetId || ma?.mediaAssetId || defMedia?.mediaAssetId;
        if (assetId) {
          setMediaAssetId(assetId);
          setUploadedFileMeta({
            mediaAssetId: assetId,
            filename: ma?.originalFilename || defMedia?.originalFilename || `${fmt} Attachment`,
            originalFilename: ma?.originalFilename || defMedia?.originalFilename || `${fmt} Attachment`,
            sizeBytes: ma?.sizeBytes || defMedia?.sizeBytes || 0,
            detectedMimeType: ma?.detectedMimeType || defMedia?.detectedMimeType || '',
            storageStatus: 'STORED',
          });
          setMediaPreviewUrl(null);
        }
      }
    }

    const carouselComp = (template.components || []).find((c) => c.type === 'CAROUSEL');
    if (carouselComp && Array.isArray((carouselComp as any).cards) && (carouselComp as any).cards.length >= 2) {
      setMessageFormat('CAROUSEL');
      setCarouselCards(
        (carouselComp as any).cards.map((c: any, i: number) => {
          const cHeader = c.components?.find((cp: any) => cp.type === 'HEADER');
          const cBody = c.components?.find((cp: any) => cp.type === 'BODY');
          const cBtns = c.components?.find((cp: any) => cp.type === 'BUTTONS');
          const cardAssetId = c.mediaAssetId || cHeader?.mediaAssetId || undefined;
          const rawHandle = cHeader?.example?.header_handle?.[0];
          const cardHandle =
            rawHandle &&
            typeof rawHandle === 'string' &&
            !rawHandle.startsWith('/api/') &&
            !rawHandle.startsWith('http') &&
            !rawHandle.startsWith('blob:') &&
            !rawHandle.startsWith('data:')
              ? rawHandle
              : undefined;
          const cardMediaUrl =
            c.mediaUrl && !c.mediaUrl.startsWith('blob:')
              ? c.mediaUrl
              : cHeader?.mediaUrl && !cHeader.mediaUrl.startsWith('blob:')
              ? cHeader.mediaUrl
              : (cardAssetId ? `/api/templates/media/${cardAssetId}` : undefined);
          const cardPreviewUrl = cardAssetId ? `/api/templates/media/${cardAssetId}` : cardMediaUrl;

          return {
            id: `card-${i + 1}`,
            bodyText: cBody?.text || '',
            headerFormat: (cHeader?.format || 'IMAGE').toUpperCase() as 'IMAGE' | 'VIDEO',
            mediaAssetId: cardAssetId,
            mediaUrl: cardMediaUrl,
            mediaPreviewUrl: cardPreviewUrl,
            exampleHandle: cardHandle,
            buttons: (cBtns?.buttons || []).map((b: any) => ({
              type: b.type || 'QUICK_REPLY',
              text: b.text || '',
              url: b.url || '',
            })),
          };
        })
      );
    } else {
      setMessageFormat('STANDARD');
    }

    const body = (template.components || []).find((c) => c.type === 'BODY');
    if (body) {
      const bText = body.text || '';
      setBodyText(bText);
      const matches = Array.from(bText.matchAll(/\{\{(\d+)\}\}/g));
      const uniqueIndices = Array.from(new Set(matches.map((m) => parseInt(m[1], 10)))).sort((a, b) => a - b);
      const restoredExamples: Record<number, string> = {};
      const sampleRow = (body.example as any)?.body_text?.[0];
      uniqueIndices.forEach((idx, i) => {
        if (sampleRow && sampleRow[i] !== undefined && typeof sampleRow[i] === 'string' && sampleRow[i].trim() !== '') {
          restoredExamples[idx] = sampleRow[i];
        } else {
          restoredExamples[idx] = getDefaultExample(idx);
        }
      });
      setBodyExamples(restoredExamples);
    }

    const footer = (template.components || []).find((c) => c.type === 'FOOTER');
    if (footer) {
      setHasFooter(true);
      setFooterText(footer.text || '');
    }

    const btnsComp = (template.components || []).find((c) => c.type === 'BUTTONS');
    if (btnsComp && btnsComp.buttons && btnsComp.buttons.length > 0) {
      setButtons(
        btnsComp.buttons.map((b) => ({
          type: b.type as any,
          text: b.text,
          url: b.url,
          phone_number: (b as any).phone_number || (b as any).phoneNumber,
          phoneNumber: (b as any).phone_number || (b as any).phoneNumber,
          coupon_code: (b as any).coupon_code || (b as any).example || '',
          urlSample: Array.isArray((b as any).example) ? (b as any).example[0] : undefined,
        }))
      );
      const hasCta = btnsComp.buttons.some((b) => ['URL', 'PHONE_NUMBER', 'COPY_CODE'].includes(b.type));
      setButtonMode(hasCta ? 'CTA' : 'QUICK_REPLY');
    }

    setSelectedTemplate(null);
    setShowBuilder(true);
    setIsDirty(false);
  };

  // Add Button
  const handleAddButton = (type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE') => {
    if (buttons.length >= 3) return;
    setValidationPassed(false);
    setValidationErrors(null);
    setIsDirty(true);
    if (type === 'QUICK_REPLY') {
      setButtons([...buttons, { type, text: 'Confirm' }]);
    } else if (type === 'URL') {
      setButtons([...buttons, { type, text: 'Visit Website', url: 'https://example.com' }]);
    } else if (type === 'PHONE_NUMBER') {
      setButtons([...buttons, { type, text: 'Call Us', phone_number: '+15551234567', phoneNumber: '+15551234567' }]);
    } else if (type === 'COPY_CODE') {
      setButtons([...buttons, { type, text: 'Copy Code', coupon_code: 'CODE20' }]);
    }
  };

  // Remove Button
  const handleRemoveButton = (index: number) => {
    setValidationPassed(false);
    setValidationErrors(null);
    setIsDirty(true);
    setButtons(buttons.filter((_, i) => i !== index));
  };

  // Update Button
  const handleUpdateButton = (
    index: number,
    field: 'text' | 'url' | 'phone_number' | 'coupon_code' | 'urlSample',
    value: string
  ) => {
    setValidationPassed(false);
    setValidationErrors(null);
    setIsDirty(true);
    const updated = [...buttons];
    if (field === 'phone_number') {
      updated[index] = {
        ...updated[index],
        phone_number: value,
        phoneNumber: value,
      };
    } else {
      updated[index] = { ...updated[index], [field]: value };
    }
    setButtons(updated);
  };

  // Insert Variable at cursor position
  const handleInsertVariable = () => {
    const textarea = document.getElementById('builder-body-textarea') as HTMLTextAreaElement | null;
    const nextIdx = variableIndices.length > 0 ? Math.max(...variableIndices) + 1 : 1;
    const placeholder = `{{${nextIdx}}}`;
    setIsDirty(true);
    if (textarea) {
      const start = textarea.selectionStart || 0;
      const end = textarea.selectionEnd || 0;
      const newText = bodyText.substring(0, start) + placeholder + bodyText.substring(end);
      handleBodyTextChange(newText);
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(start + placeholder.length, start + placeholder.length);
      }, 0);
    } else {
      handleBodyTextChange(`${bodyText} ${placeholder}`);
    }
  };

  // Formatting Toolbar: Bold, Italic, Strikethrough
  const handleApplyFormatting = (wrapper: '*' | '_' | '~') => {
    const textarea = document.getElementById('builder-body-textarea') as HTMLTextAreaElement | null;
    if (!textarea) return;
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const selected = bodyText.substring(start, end);
    const wrapped = selected ? `${wrapper}${selected}${wrapper}` : `${wrapper}text${wrapper}`;
    const newText = bodyText.substring(0, start) + wrapped + bodyText.substring(end);
    setIsDirty(true);
    handleBodyTextChange(newText);
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + 1, start + 1 + (selected.length || 4));
    }, 0);
  };

  // Carousel Cards operations
  const handleAddCarouselCard = () => {
    if (carouselCards.length >= 10) return;
    const newIdx = carouselCards.length + 1;
    setCarouselCards([
      ...carouselCards,
      {
        id: `card-${Date.now()}-${newIdx}`,
        bodyText: `Special Card Offer ${newIdx}`,
        headerFormat: 'IMAGE',
        buttons: [{ type: 'QUICK_REPLY', text: 'View Item' }],
      },
    ]);
    setActiveCardIndex(carouselCards.length);
    setIsDirty(true);
  };

  const handleRemoveCarouselCard = (idx: number) => {
    if (carouselCards.length <= 2) return;
    const updated = carouselCards.filter((_, i) => i !== idx);
    setCarouselCards(updated);
    if (activeCardIndex >= updated.length) {
      setActiveCardIndex(Math.max(0, updated.length - 1));
    }
    setIsDirty(true);
  };

  const handleUpdateCarouselCard = (
    idx: number,
    field: 'bodyText' | 'mediaUrl' | 'headerFormat' | 'mediaPreviewUrl',
    val: any
  ) => {
    const updated = [...carouselCards];
    updated[idx] = { ...updated[idx], [field]: val };
    if (field === 'mediaUrl' && typeof val === 'string' && !val.includes('/api/templates/media/')) {
      updated[idx].mediaAssetId = undefined;
    }
    setCarouselCards(updated);
    setIsDirty(true);
    setValidationErrors(null);
    setValidationPassed(false);
  };

  const handleCarouselCardFileUpload = async (cardIdx: number, file: File) => {
    const card = carouselCards[cardIdx];
    if (!card) return;
    const format = card.headerFormat || 'IMAGE';
    const localUrl = URL.createObjectURL(file);

    // Set local preview immediately, but do NOT store ephemeral blob URL as mediaUrl
    setCarouselCards((prev) =>
      prev.map((c, i) =>
        i === cardIdx
          ? {
              ...c,
              mediaPreviewUrl: localUrl,
              mediaUrl: '',
              exampleHandle: undefined,
              mediaAssetId: undefined,
            }
          : c
      )
    );
    setCardUploadErrors((prev) => {
      const next = { ...prev };
      delete next[cardIdx];
      return next;
    });
    setIsDirty(true);
    setValidationErrors(null);
    setValidationPassed(false);
    setActionSuccess(null);

    try {
      setCarouselUploadingIndex(cardIdx);
      const formData = new FormData();
      formData.append('file', file);
      formData.append('headerFormat', format);
      formData.append('category', builderCategory);
      if (editingTemplateId) {
        formData.append('templateId', editingTemplateId);
      }

      const res = await api.templates.uploadMedia(formData);
      if (res.success && res.asset) {
        const assetId = res.asset.mediaAssetId;
        const storedUrl = res.asset.url || `/api/templates/media/${assetId}`;

        setCarouselCards((prev) =>
          prev.map((c, i) =>
            i === cardIdx
              ? {
                  ...c,
                  mediaAssetId: assetId,
                  mediaUrl: storedUrl,
                  mediaPreviewUrl: localUrl,
                  exampleHandle: undefined,
                }
              : c
          )
        );

        // Automatically request genuine Meta sample handle
        try {
          const handleRes = await api.templates.getMetaSampleHandle(assetId);
          if (handleRes.success && handleRes.handle) {
            setCarouselCards((prev) =>
              prev.map((c, i) =>
                i === cardIdx
                  ? {
                      ...c,
                      exampleHandle: handleRes.handle,
                    }
                  : c
              )
            );
            setActionSuccess(`Card ${cardIdx + 1} sample media uploaded and verified with Meta.`);
          }
        } catch (metaErr: any) {
          setCardUploadErrors((prev) => ({
            ...prev,
            [cardIdx]: metaErr.message || 'Meta sample handle request failed',
          }));
        }
      }
    } catch (err: any) {
      setCardUploadErrors((prev) => ({
        ...prev,
        [cardIdx]: err.message || 'Server upload error',
      }));
      setValidationErrors([`Card ${cardIdx + 1} media upload failed: ${err.message || 'Server upload error'}`]);
      setValidationPassed(false);
    } finally {
      setCarouselUploadingIndex(null);
    }
  };

  const handleRetryCardMetaUpload = async (cardIdx: number) => {
    const card = carouselCards[cardIdx];
    if (!card || !card.mediaAssetId) return;

    try {
      setCarouselUploadingIndex(cardIdx);
      setCardUploadErrors((prev) => {
        const next = { ...prev };
        delete next[cardIdx];
        return next;
      });
      const handleRes = await api.templates.getMetaSampleHandle(card.mediaAssetId);
      if (handleRes.success && handleRes.handle) {
        setCarouselCards((prev) =>
          prev.map((c, i) =>
            i === cardIdx
              ? {
                  ...c,
                  exampleHandle: handleRes.handle,
                }
              : c
          )
        );
        setActionSuccess(`Card ${cardIdx + 1} sample media handle verified with Meta.`);
      }
    } catch (err: any) {
      setCardUploadErrors((prev) => ({
        ...prev,
        [cardIdx]: err.message || 'Meta sample upload failed',
      }));
    } finally {
      setCarouselUploadingIndex(null);
    }
  };

  const handleRemoveCarouselCardMedia = (cardIdx: number) => {
    setCarouselCards((prev) =>
      prev.map((c, i) => {
        if (i !== cardIdx) return c;
        if (c.mediaPreviewUrl && c.mediaPreviewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(c.mediaPreviewUrl);
        }
        return {
          ...c,
          mediaAssetId: undefined,
          mediaUrl: '',
          mediaPreviewUrl: undefined,
          exampleHandle: undefined,
        };
      })
    );
    setIsDirty(true);
    setValidationErrors(null);
    setValidationPassed(false);
  };

  // AI Assistant generator
  const handleAiGenerate = (starterType?: 'marketing' | 'utility' | 'auth') => {
    if (starterType === 'marketing') {
      setBuilderCategory('MARKETING');
      setBuilderName('festive_special_offer');
      setBodyText('Hello {{1}}, enjoy our special festive discount! Use code {{2}} to get {{3}} off your next purchase.');
      setBodyExamples({ 1: 'Priya', 2: 'FESTIVE40', 3: '40%' });
      setHasFooter(true);
      setFooterText('Reply STOP to unsubscribe');
      setButtons([
        { type: 'URL', text: 'Shop Now', url: 'https://oxiro.example.com/shop' },
        { type: 'COPY_CODE', text: 'Copy Code', coupon_code: 'FESTIVE40' },
      ]);
    } else if (starterType === 'utility') {
      setBuilderCategory('UTILITY');
      setBuilderName('order_shipping_update');
      setBodyText('Hi {{1}}, your order {{2}} has been shipped via {{3}}! Estimated delivery is {{4}}.');
      setBodyExamples({ 1: 'Alexander', 2: 'ORD-84920', 3: 'Express Courier', 4: 'Friday, 3 PM' });
      setHasFooter(true);
      setFooterText('Thank you for shopping with us');
      setButtons([
        { type: 'URL', text: 'Track Order', url: 'https://oxiro.example.com/track/{{1}}', urlSample: 'https://oxiro.example.com/track/84920' },
      ]);
    } else if (starterType === 'auth') {
      setBuilderCategory('AUTHENTICATION');
      setBuilderName('otp_login_verification');
      setHasHeader(false);
      setBodyText('{{1}} is your Oxiro verification code. For your security, do not share this code with anyone.');
      setBodyExamples({ 1: '492018' });
      setHasFooter(false);
      setButtons([
        { type: 'COPY_CODE', text: 'Copy Code', coupon_code: '492018' },
      ]);
    } else if (aiPrompt) {
      setBodyText(`Hello {{1}}, ${aiPrompt.trim()} Check out your account updates {{2}}.`);
      setBodyExamples({ 1: 'Customer', 2: 'today' });
    }
    setIsDirty(true);
    setShowAiModal(false);
    setActionSuccess('Template draft generated! Review and customize the content before submitting.');
  };

  // Build Payload
  const constructPayload = () => {
    const components: any[] = [];

    // Header (Standard Message and Non-Auth only)
    if (messageFormat === 'STANDARD' && hasHeader && builderCategory !== 'AUTHENTICATION') {
      if (headerFormat === 'TEXT') {
        components.push({
          type: 'HEADER',
          format: 'TEXT',
          text: headerText,
        });
      } else if (headerFormat === 'LOCATION') {
        components.push({
          type: 'HEADER',
          format: 'LOCATION',
        });
      } else {
        const headerCompObj: any = {
          type: 'HEADER',
          format: headerFormat,
        };
        if (mediaSourceType === 'URL' && headerMediaUrl.trim()) {
          headerCompObj.example = {
            header_handle: [headerMediaUrl.trim()],
          };
        }
        components.push(headerCompObj);
      }
    }

    // Body
    const bodyComp: any = {
      type: 'BODY',
      text: bodyText,
    };

    if (builderCategory === 'AUTHENTICATION') {
      const codeSample = authCodeSample || '104928';
      bodyComp.example = {
        body_text: [[codeSample]],
      };
      if (authCodeExpirationMinutes) {
        bodyComp.code_expiration_minutes = authCodeExpirationMinutes;
      }
      bodyComp.add_security_recommendation = authAddSecurityRecommendation;
    } else if (variableIndices.length > 0) {
      const sampleRow = variableIndices.map((idx) => bodyExamples[idx] || `Sample ${idx}`);
      bodyComp.example = {
        body_text: [sampleRow],
      };
    }

    components.push(bodyComp);

    // Carousel Cards
    if (messageFormat === 'CAROUSEL' && builderCategory !== 'AUTHENTICATION') {
      components.push({
        type: 'CAROUSEL',
        cards: carouselCards.map((card) => {
          // Meta requires a Resumable Upload handle for header_handle (e.g. 4:..., h:...).
          // Raw HTTP URLs, local API paths, and blob URLs must NEVER be passed as header_handle.
          const handle =
            card.exampleHandle &&
            typeof card.exampleHandle === 'string' &&
            !card.exampleHandle.startsWith('http') &&
            !card.exampleHandle.startsWith('blob:') &&
            !card.exampleHandle.startsWith('data:') &&
            !card.exampleHandle.startsWith('/api/')
              ? card.exampleHandle
              : undefined;

          const cardComponents: any[] = [
            {
              type: 'HEADER',
              format: card.headerFormat || 'IMAGE',
              ...(card.mediaAssetId ? { mediaAssetId: card.mediaAssetId } : {}),
              ...(card.mediaUrl && !card.mediaUrl.startsWith('blob:') ? { mediaUrl: card.mediaUrl } : {}),
              ...(handle ? { example: { header_handle: [handle] } } : {}),
            },
            {
              type: 'BODY',
              text: card.bodyText,
              ...((card.bodyText.match(/\{\{(\d+)\}\}/g) || []).length > 0
                ? {
                    example: {
                      body_text: [
                        (card.bodyText.match(/\{\{(\d+)\}\}/g) || []).map((_, i) => `Sample ${i + 1}`),
                      ],
                    },
                  }
                : {}),
            },
          ];
          if (card.buttons && card.buttons.length > 0) {
            cardComponents.push({
              type: 'BUTTONS',
              buttons: card.buttons.map((b) => {
                const isUrl = b.type === 'URL';
                const hasUrlVar = isUrl && /\{\{(\d+)\}\}/.test(b.url || '');
                return {
                  type: b.type,
                  text: b.text,
                  ...(isUrl ? { url: b.url || 'https://example.com' } : {}),
                  ...(hasUrlVar ? { example: ['sample_param'] } : {}),
                };
              }),
            });
          }
          return {
            components: cardComponents,
            ...(card.mediaAssetId ? { mediaAssetId: card.mediaAssetId } : {}),
            ...(card.mediaUrl && !card.mediaUrl.startsWith('blob:') ? { mediaUrl: card.mediaUrl } : {}),
          };
        }),
      });
    }

    // Footer (Standard Message and Non-Auth only)
    if (messageFormat === 'STANDARD' && hasFooter && footerText.trim() && builderCategory !== 'AUTHENTICATION') {
      components.push({
        type: 'FOOTER',
        text: footerText.trim(),
      });
    }

    // Buttons
    if (builderCategory === 'AUTHENTICATION') {
      components.push({
        type: 'BUTTONS',
        buttons: [
          {
            type: 'COPY_CODE',
            text: authButtonText || 'Copy Code',
            coupon_code: authCodeSample || '104928',
            example: authCodeSample || '104928',
          },
        ],
      });
    } else if (messageFormat === 'STANDARD' && buttons.length > 0) {
      components.push({
        type: 'BUTTONS',
        buttons: buttons.map((b) => {
          const btnObj: any = { type: b.type, text: b.text };
          if (b.type === 'URL') {
            btnObj.url = b.url || 'https://example.com';
            if (b.urlSample && b.url?.includes('{{1}}')) {
              btnObj.example = [b.urlSample];
            }
          }
          if (b.type === 'PHONE_NUMBER') {
            const rawPhone = b.phone_number || b.phoneNumber || '';
            const normalized = rawPhone.trim().startsWith('+')
              ? '+' + rawPhone.trim().slice(1).replace(/[\s\-\(\)\.]/g, '')
              : rawPhone.trim();
            btnObj.phone_number = normalized;
            btnObj.phoneNumber = normalized;
          }
          if (b.type === 'COPY_CODE') {
            btnObj.coupon_code = b.coupon_code || 'CODE20';
            btnObj.example = b.coupon_code || 'CODE20';
          }
          return btnObj;
        }),
      });
    }

    const defaultsObj: any = {};
    if (variableIndices.length > 0) {
      defaultsObj.variables = {};
      variableIndices.forEach((idx) => {
        if (bodyExamples[idx]) {
          defaultsObj.variables[String(idx)] = bodyExamples[idx];
        }
      });
    }
    if (messageFormat === 'STANDARD' && hasHeader && headerFormat !== 'TEXT' && headerFormat !== 'LOCATION') {
      if (mediaAssetId) {
        defaultsObj.headerMedia = {
          type: headerFormat,
          mediaAssetId,
          url: `/api/templates/media/${mediaAssetId}`,
          originalFilename: uploadedFileMeta?.originalFilename || uploadedFileMeta?.filename || undefined,
        };
      } else if (mediaSourceType === 'URL' && headerMediaUrl.trim()) {
        defaultsObj.headerMedia = {
          type: headerFormat,
          url: headerMediaUrl.trim(),
        };
      }
    }
    if (messageFormat === 'CAROUSEL' && carouselCards.length > 0) {
      defaultsObj.carouselCards = carouselCards.map((c, i) => ({
        cardIndex: i,
        headerMedia: c.mediaAssetId ? {
          type: c.headerFormat || 'IMAGE',
          mediaAssetId: c.mediaAssetId,
          url: c.mediaUrl || `/api/templates/media/${c.mediaAssetId}`,
        } : (c.mediaUrl ? {
          type: c.headerFormat || 'IMAGE',
          url: c.mediaUrl,
        } : undefined),
      }));
    }

    return {
      name: builderName,
      category: builderCategory,
      language: builderLanguage,
      components,
      mediaAssetId:
        messageFormat === 'STANDARD' && hasHeader && headerFormat !== 'TEXT' && headerFormat !== 'LOCATION'
          ? mediaAssetId
          : undefined,
      defaults: defaultsObj,
    };
  };

  // Pre-validate locally
  const validateFormLocally = (): string[] => {
    const errors: string[] = [];
    if (!builderName || !/^[a-z0-9_]{1,512}$/.test(builderName)) {
      errors.push('Template name must contain only lowercase letters, numbers, and underscores (max 512 chars).');
    }
    if (messageFormat === 'STANDARD' && hasHeader && headerFormat === 'TEXT' && (!headerText || headerText.length > 60)) {
      errors.push('Header text is required and must not exceed 60 characters.');
    }
    if (builderCategory === 'AUTHENTICATION') {
      if (hasHeader) {
        errors.push('Authentication templates cannot include headers in Meta Cloud API.');
      }
      if (hasFooter) {
        errors.push('Authentication templates cannot include footers in Meta Cloud API.');
      }
      if (messageFormat === 'CAROUSEL') {
        errors.push('Authentication templates cannot use Carousel format.');
      }
      if (!bodyText.includes('{{1}}')) {
        errors.push('Authentication templates require {{1}} verification passcode placeholder in the body text.');
      }
    }
    if (builderCategory === 'UTILITY') {
      if (builderSubtype === 'CATALOGUE') {
        errors.push('Catalogue subtype is only permitted for Marketing templates.');
      }
      if (messageFormat === 'CAROUSEL') {
        errors.push('Carousel format is only permitted for Marketing templates in Meta Cloud API.');
      }
    }
    if (messageFormat === 'STANDARD' && hasHeader && !['TEXT', 'LOCATION'].includes(headerFormat)) {
      if (mediaSourceType === 'UPLOAD' && !mediaAssetId) {
        errors.push(`Header requires an attached ${headerFormat} file before saving or submitting.`);
      } else if (mediaSourceType === 'URL' && (!headerMediaUrl || !headerMediaUrl.trim() || !headerMediaUrl.startsWith('http'))) {
        errors.push(`Header requires a valid public ${headerFormat} URL (starting with http:// or https://).`);
      }
    }
    if (!bodyText || bodyText.length > 1024) {
      errors.push('Body text is required and must not exceed 1024 characters.');
    }
    if (invalidVariableSyntax) {
      errors.push(invalidVariableSyntax);
    }
    for (const idx of variableIndices) {
      const sample = bodyExamples[idx];
      if (!sample || sample.trim() === '') {
        errors.push(`Sample value is required for variable {{${idx}}}.`);
      }
    }
    if (messageFormat === 'STANDARD') {
      buttons.forEach((btn, idx) => {
        if (!btn.text || btn.text.length > 25) {
          errors.push(`Button ${idx + 1} text is required and cannot exceed 25 characters.`);
        }
        if (btn.type === 'URL' && (!btn.url || !btn.url.startsWith('https://'))) {
          errors.push(`Button ${idx + 1} URL must be a valid HTTPS URL (starting with https://).`);
        }
        if (btn.type === 'PHONE_NUMBER') {
          const phoneErr = validateButtonPhoneNumber(btn.phone_number || btn.phoneNumber || '', idx);
          if (phoneErr) errors.push(phoneErr);
        }
      });
    }
    if (messageFormat === 'CAROUSEL') {
      if (builderCategory !== 'MARKETING') {
        errors.push('Carousel templates are only supported for the MARKETING category in Meta Cloud API.');
      }
      if (carouselCards.length < 2 || carouselCards.length > 10) {
        errors.push(`Carousel templates must contain between 2 and 10 cards (found ${carouselCards.length}).`);
      }
      const firstCardButtons = carouselCards[0]?.buttons || [];
      const firstCardButtonCount = firstCardButtons.length;

      carouselCards.forEach((c, idx) => {
        const hasHandle = Boolean(
          c.exampleHandle &&
          typeof c.exampleHandle === 'string' &&
          !c.exampleHandle.startsWith('blob:') &&
          !c.exampleHandle.startsWith('/api/') &&
          !c.exampleHandle.startsWith('http')
        );
        const hasAsset = Boolean(c.mediaAssetId);
        const hasExtUrl = Boolean(
          c.mediaUrl &&
          !c.mediaUrl.startsWith('blob:') &&
          (c.mediaUrl.startsWith('http://') || c.mediaUrl.startsWith('https://'))
        );

        if (!hasHandle && !hasAsset && !hasExtUrl) {
          errors.push(
            `Carousel card ${idx + 1} with ${c.headerFormat || 'IMAGE'} header requires an uploaded media attachment sample handle before submission to Meta.`
          );
        }

        if (!c.bodyText || c.bodyText.trim() === '') {
          errors.push(`Carousel Card ${idx + 1} body text is required.`);
        } else if (c.bodyText.length > 160) {
          errors.push(`Carousel Card ${idx + 1} body text exceeds maximum length of 160 characters (current: ${c.bodyText.length}).`);
        }

        const cardButtons = c.buttons || [];
        if (cardButtons.length > 2) {
          errors.push(`Carousel Card ${idx + 1} cannot have more than 2 buttons (found: ${cardButtons.length}).`);
        }
        if (cardButtons.length !== firstCardButtonCount) {
          errors.push(
            `Inconsistent card structures: Card ${idx + 1} has ${cardButtons.length} button(s), but Card 1 has ${firstCardButtonCount}. All cards must have the same button configuration.`
          );
        }

        cardButtons.forEach((btn, bIdx) => {
          if (!btn.text || btn.text.trim() === '') {
            errors.push(`Carousel Card ${idx + 1} button ${bIdx + 1} text is required.`);
          } else if (btn.text.length > 25) {
            errors.push(`Carousel Card ${idx + 1} button ${bIdx + 1} text exceeds maximum length of 25 characters (found: ${btn.text.length}).`);
          }

          if (idx > 0 && firstCardButtons[bIdx]) {
            if (btn.type !== firstCardButtons[bIdx].type) {
              errors.push(
                `Carousel Card ${idx + 1} button ${bIdx + 1} type (${btn.type}) must match Card 1 button ${bIdx + 1} type (${firstCardButtons[bIdx].type}).`
              );
            }
          }

          if (btn.type === 'URL' && (!btn.url || (!btn.url.startsWith('https://') && !btn.url.startsWith('http://')))) {
            errors.push(`Carousel Card ${idx + 1} button ${bIdx + 1} URL must be a valid URL starting with https:// or http://.`);
          }
        });
      });
    }
    return errors;
  };

  // Validate Draft against Server Validator
  const handleValidateDraft = async () => {
    const localErrors = validateFormLocally();
    if (localErrors.length > 0) {
      setActionSuccess(null);
      setValidationErrors(localErrors);
      setValidationPassed(false);
      return;
    }

    try {
      setValidating(true);
      setValidationErrors(null);
      const payload = constructPayload();
      const res = await api.templates.validateDraft(payload);
      if (res.valid) {
        setValidationPassed(true);
        setActionSuccess('Template validation passed! Ready for Meta submission.');
      } else {
        setActionSuccess(null);
        setValidationPassed(false);
        setValidationErrors(res.errors || ['Template validation failed on Meta rules']);
      }
    } catch (err: any) {
      setActionSuccess(null);
      setValidationPassed(false);
      setValidationErrors([err.message || 'Validation request failed']);
    } finally {
      setValidating(false);
    }
  };

  // Save as Local Draft
  const handleSaveDraft = async () => {
    const localErrors = validateFormLocally();
    if (localErrors.length > 0) {
      setValidationErrors(localErrors);
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      const payload = constructPayload();

      if (editingTemplateId) {
        await api.templates.updateTemplate(editingTemplateId, {
          ...payload,
          submit: false,
        });
        setActionSuccess(`Template draft saved locally: "${builderName}" updated successfully.`);
      } else {
        await api.templates.createTemplate({
          ...payload,
          mediaAssetId: payload.mediaAssetId || undefined,
          submit: false,
        });
        setActionSuccess(`Template draft saved locally: "${builderName}" created successfully.`);
      }

      setShowBuilder(false);
      resetBuilder();
      await loadTemplates();
    } catch (err: any) {
      setValidationErrors([err.message || 'Failed to save template draft']);
    } finally {
      setSubmitting(false);
    }
  };

  // Submit Draft to Meta for Review
  const handleSubmitForReview = async () => {
    const localErrors = validateFormLocally();
    if (localErrors.length > 0) {
      setActionSuccess(null);
      setValidationErrors(localErrors);
      setValidationPassed(false);
      return;
    }

    try {
      setSubmitting(true);
      setError(null);
      setActionSuccess(null);
      setValidationErrors(null);
      const payload = constructPayload();

      let targetId = editingTemplateId;

      if (editingTemplateId) {
        await api.templates.updateTemplate(editingTemplateId, {
          ...payload,
          submit: false,
        });
      } else {
        const createRes = await api.templates.createTemplate({
          ...payload,
          mediaAssetId: payload.mediaAssetId || undefined,
          submit: false,
        });
        targetId = createRes.template._id;
      }

      if (!targetId) {
        throw new Error('Unable to resolve template ID for Meta submission');
      }

      const submitRes = await api.templates.submitForReview(targetId);
      if (submitRes.success) {
        setActionSuccess(`Template "${builderName}" submitted to Meta for review!`);
        setShowBuilder(false);
        resetBuilder();
        await loadTemplates();
      }
    } catch (err: any) {
      setActionSuccess(null);
      setValidationPassed(false);
      setValidationErrors([err.message || 'Meta template submission failed']);
    } finally {
      setSubmitting(false);
    }
  };

  // Filtered Templates
  const filteredTemplates = useMemo(() => {
    return templates.filter((t) => {
      // 1. Search Query (name, copy in body/header/footer, buttons, variables, carousel cards)
      const q = searchQuery.toLowerCase().trim();
      if (q) {
        const nameMatch = t.name.toLowerCase().includes(q);
        const bodyComp = t.components?.find((c) => c.type === 'BODY');
        const bodyMatch = bodyComp?.text ? bodyComp.text.toLowerCase().includes(q) : false;
        const headerComp = t.components?.find((c) => c.type === 'HEADER');
        const headerMatch = headerComp?.text ? headerComp.text.toLowerCase().includes(q) : false;
        const footerComp = t.components?.find((c) => c.type === 'FOOTER');
        const footerMatch = footerComp?.text ? footerComp.text.toLowerCase().includes(q) : false;
        const buttonsMatch = t.components?.some(
          (c) =>
            c.type === 'BUTTONS' &&
            c.buttons?.some((b: any) => (b.text && b.text.toLowerCase().includes(q)) || (b.url && b.url.toLowerCase().includes(q)))
        );
        const carouselMatch = t.components?.some(
          (c: any) =>
            c.type === 'CAROUSEL' &&
            c.cards?.some((card: any) =>
              card.components?.some(
                (cc: any) =>
                  (cc.text && cc.text.toLowerCase().includes(q)) ||
                  cc.buttons?.some((b: any) => b.text && b.text.toLowerCase().includes(q))
              )
            )
        );
        const variableMatch =
          bodyComp?.example?.body_text?.some((arr: any) =>
            arr.some((val: any) => String(val).toLowerCase().includes(q))
          ) || false;

        if (!nameMatch && !bodyMatch && !headerMatch && !footerMatch && !buttonsMatch && !carouselMatch && !variableMatch) {
          return false;
        }
      }

      // 2. Category Filter
      if (categoryFilter !== 'ALL' && t.category !== categoryFilter) {
        return false;
      }

      // 3. Status Filter (Strict distinction between provider review vs local drafts)
      if (statusFilter !== 'ALL') {
        if (statusFilter === 'APPROVED') {
          if (t.status !== 'APPROVED') return false;
        } else if (statusFilter === 'IN_REVIEW' || statusFilter === 'PENDING') {
          const isUnderReview = t.status === 'PENDING' || t.status === 'SUBMITTED' || (t.status as string) === 'IN_REVIEW';
          if (!isUnderReview) return false;
        } else if (statusFilter === 'REJECTED') {
          if (t.status !== 'REJECTED') return false;
        } else if (statusFilter === 'PAUSED') {
          if (t.status !== 'PAUSED') return false;
        } else if (statusFilter === 'DRAFT') {
          if (t.status !== 'DRAFT') return false;
        } else if (statusFilter === 'SUBMISSION_PENDING') {
          if (t.status !== 'SUBMISSION_PENDING') return false;
        } else if (t.status !== statusFilter) {
          return false;
        }
      }

      // 4. Component Filter
      if (componentFilter !== 'ALL') {
        if (componentFilter === 'BUTTONS') {
          const hasButtons = t.components?.some(
            (c) =>
              (c.type === 'BUTTONS' && c.buttons && c.buttons.length > 0) ||
              ((c as any).cards?.some((card: any) => card.components?.some((cc: any) => cc.type === 'BUTTONS')))
          );
          if (!hasButtons) return false;
        } else if (componentFilter === 'MEDIA') {
          const hasMedia =
            t.components?.some(
              (c) => c.type === 'HEADER' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(c.format || '').toUpperCase())
            ) || Boolean(t.mediaAssetId) || Boolean((t as any).mediaAsset);
          if (!hasMedia) return false;
        } else if (componentFilter === 'CAROUSEL') {
          const hasCarousel = t.components?.some((c) => c.type === 'CAROUSEL');
          if (!hasCarousel) return false;
        } else if (componentFilter === 'FLOWS') {
          const hasFlows = t.components?.some(
            (c: any) =>
              c.type === 'FLOW' ||
              c.buttons?.some((b: any) => b.type === 'FLOW') ||
              c.cards?.some((card: any) => card.components?.some((cc: any) => cc.buttons?.some((b: any) => b.type === 'FLOW')))
          );
          if (!hasFlows) return false;
        } else if (componentFilter === 'TEXT') {
          const isText = !t.components?.some(
            (c) =>
              c.type === 'CAROUSEL' ||
              (c.type === 'HEADER' && ['IMAGE', 'VIDEO', 'DOCUMENT', 'LOCATION'].includes(String(c.format || '').toUpperCase()))
          );
          if (!isText) return false;
        }
      }

      return true;
    });
  }, [templates, searchQuery, categoryFilter, statusFilter, componentFilter]);

  // Helper for status badge
  const renderStatusBadge = (status: TemplateStatus) => {
    switch (status) {
      case 'APPROVED':
        return (
          <span className="badge badge-success" title="Approved by Meta and eligible for messaging">
            <CheckCircle2 size={13} /> Approved
          </span>
        );
      case 'PENDING':
      case 'SUBMITTED':
      case 'SUBMITTED_TO_META':
      case 'IN_REVIEW':
        return (
          <span className="badge badge-warning" title="Submitted to Meta and actively under review">
            <Clock size={13} /> Pending Meta Review
          </span>
        );
      case 'SUBMISSION_PENDING':
        return (
          <span className="badge badge-warning" title="Submission in-flight or timed out before Meta confirmation">
            <Clock size={13} /> Submission Pending (Unconfirmed)
          </span>
        );
      case 'SUBMISSION_FAILED':
        return (
          <span className="badge badge-danger" title="Submission to Meta failed. Check parameters and retry.">
            <AlertCircle size={13} /> Submission Failed
          </span>
        );
      case 'LOCAL_VALIDATION_PASSED':
        return (
          <span className="badge badge-info" title="Draft passed local preflight validation. Ready for submission.">
            <CheckCircle2 size={13} /> Validation Passed
          </span>
        );
      case 'REJECTED':
        return (
          <span className="badge badge-danger" title="Rejected by Meta. See rejection reason.">
            <XCircle size={13} /> Rejected
          </span>
        );
      case 'DRAFT':
      default:
        return (
          <span className="badge badge-neutral" title="Local draft. Not submitted to Meta.">
            <FileText size={13} /> Draft
          </span>
        );
    }
  };

  // Copy active payload JSON handler
  const handleCopyJson = () => {
    if (!jsonViewingTemplate) return;
    const payload =
      jsonPayloadTab === 'creation'
        ? buildMetaCreationPayload(jsonViewingTemplate)
        : buildMetaSendingPayload(jsonViewingTemplate);
    const jsonStr = JSON.stringify(payload, null, 2);
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(jsonStr)
        .then(() => {
          setCopiedJson(true);
          setTimeout(() => setCopiedJson(false), 2000);
        })
        .catch(() => {
          setCopiedJson(true);
          setTimeout(() => setCopiedJson(false), 2000);
        });
    } else {
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 2000);
    }
  };

  // Copy API snippet handler
  const handleCopySnippet = (snippet: string) => {
    navigator.clipboard.writeText(snippet);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 2000);
  };

  // Utility templates for bulk submit
  const utilityDrafts = useMemo(() => {
    return templates.filter((t) => t.category === 'UTILITY' && (t.status === 'DRAFT' || t.status === 'REJECTED'));
  }, [templates]);

  // Execute Bulk Utility Submit
  const handleExecuteBulkSubmit = async () => {
    if (bulkSelectedIds.length === 0 || !bulkConfirm) return;
    try {
      setBulkSubmitting(true);
      const logs: string[] = [];
      let successCount = 0;

      for (const id of bulkSelectedIds) {
        const t = templates.find((item) => item._id === id);
        const tName = t?.name || id;
        try {
          logs.push(`Submitting ${tName}...`);
          setBulkSubmitLogs([...logs]);
          const res = await api.templates.submitForReview(id);
          if (res.success) {
            successCount++;
            logs.push(`✓ ${tName}: Successfully submitted to Meta (ID: ${res.template?.providerTemplateId || 'Pending'})`);
          } else {
            logs.push(`✗ ${tName}: Submission returned unsuccessful`);
          }
        } catch (err: any) {
          logs.push(`✗ ${tName}: ${err.message || 'Submission error'}`);
        }
        setBulkSubmitLogs([...logs]);
      }

      setActionSuccess(`Bulk submission complete: ${successCount} of ${bulkSelectedIds.length} utility templates submitted.`);
      await loadTemplates();
    } catch (err: any) {
      setError(err.message || 'Bulk submission process failed');
    } finally {
      setBulkSubmitting(false);
    }
  };

  // Helper to extract body positional variables
  const getTemplateBodyVariables = (template: Template | null): Array<{ position: number; raw: string; sample?: string }> => {
    if (!template) return [];
    const bodyComp = template.components?.find((c) => c.type === 'BODY');
    if (!bodyComp || !bodyComp.text) return [];
    const matches = bodyComp.text.match(/\{\{(\d+)\}\}/g) || [];
    const seen = new Set<number>();
    const vars: Array<{ position: number; raw: string; sample?: string }> = [];
    const sampleArr = (bodyComp as any)?.example?.body_text?.[0] || [];

    matches.forEach((m) => {
      const num = parseInt(m.replace(/\D/g, ''), 10);
      if (!isNaN(num) && !seen.has(num)) {
        seen.add(num);
        vars.push({
          position: num,
          raw: m,
          sample: sampleArr[num - 1] || `Sample Value ${num}`,
        });
      }
    });

    return vars.sort((a, b) => a.position - b.position);
  };

  // Helper to detect header media format
  const getTemplateHeaderInfo = (template: Template | null) => {
    if (!template) return { format: 'NONE' as const, hasMedia: false, isText: false, text: '' };
    const headerComp = template.components?.find((c) => c.type === 'HEADER');
    if (!headerComp) return { format: 'NONE' as const, hasMedia: false, isText: false, text: '' };
    const format = (headerComp as any).format || (headerComp.text ? 'TEXT' : 'NONE');
    const hasMedia = ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(format);
    return {
      format: format as 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'NONE',
      hasMedia,
      isText: format === 'TEXT',
      text: headerComp.text || '',
    };
  };

  const publicEndpointUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/api/public/v1/messages`
    : 'https://api.oxiro.io/api/public/v1/messages';

  // Load sent logs for a template
  const loadSentLogs = useCallback(async (template: Template | null) => {
    if (!template) return;
    setLoadingSentLogs(true);
    setSentLogsError(null);
    try {
      const res = await api.templates.getLogs({
        templateId: template._id,
        templateName: template.name,
        limit: 50,
      });
      if (res.success) {
        setTemplateSentLogs(res.logs || []);
      } else {
        setSentLogsError('Failed to retrieve delivery logs');
      }
    } catch (err: any) {
      setSentLogsError(err?.message || 'Failed to retrieve delivery logs');
    } finally {
      setLoadingSentLogs(false);
    }
  }, []);

  // When Connect modal opens or template changes, fetch keys and initialize inputs
  useEffect(() => {
    if (connectModalTemplate) {
      api.auth.listApiKeys().then((res) => {
        if (res.success && res.apiKeys) {
          setApiKeyList(res.apiKeys);
        }
      }).catch(() => {});

      const vars = getTemplateBodyVariables(connectModalTemplate);
      const initialVars: Record<number, string> = {};
      vars.forEach((v) => {
        initialVars[v.position] = v.sample || '';
      });
      setTestVariables(initialVars);
      setTestSendResult(null);
      setTestSendError(null);
      setShowTestConfirm(false);
      setShowRotateConfirm(false);
      setKeyRotationNotice(null);

      if (connectMainTab === 'sentLogs') {
        loadSentLogs(connectModalTemplate);
      }
    }
  }, [connectModalTemplate]);

  // Handle rotate API Key
  const handleRotateApiKey = async () => {
    setIsRotatingKey(true);
    setKeyRotationNotice(null);
    try {
      const res = await api.auth.rotateApiKey('Production API Key');
      if (res.success && res.apiKey) {
        setRevealedApiKey(res.apiKey);
        setShowApiKey(true);
        setShowRotateConfirm(false);
        setApiKeyList([{ name: res.name, preview: res.preview, createdAt: res.createdAt }]);
        setKeyRotationNotice('API Key rotated successfully! Please store it securely; it will not be displayed again.');
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to rotate API key');
    } finally {
      setIsRotatingKey(false);
    }
  };

  const handleCopyApiKey = () => {
    const keyToCopy = revealedApiKey || apiKeyList[0]?.preview;
    if (!keyToCopy) return;
    navigator.clipboard.writeText(keyToCopy);
    setCopiedApiKey(true);
    setTimeout(() => setCopiedApiKey(false), 2000);
  };

  const handleCopyEndpoint = (url: string) => {
    navigator.clipboard.writeText(url);
    setCopiedEndpoint(true);
    setTimeout(() => setCopiedEndpoint(false), 2000);
  };

  // Handle live test dispatch
  const handleSendTestMessage = async () => {
    if (!connectModalTemplate) return;
    if (connectModalTemplate.status !== 'APPROVED') {
      setTestSendError(`Cannot send message: Template "${connectModalTemplate.name}" is currently ${connectModalTemplate.status}. Only APPROVED templates can be sent via WhatsApp.`);
      return;
    }
    if (!testRecipientPhone.trim()) {
      setTestSendError('Please enter a recipient phone number in international format (e.g. +14155552671).');
      return;
    }

    const vars = getTemplateBodyVariables(connectModalTemplate);
    const normalizedVars = vars.map((v) => testVariables[v.position] || v.sample || '');

    const headerInfo = getTemplateHeaderInfo(connectModalTemplate);
    if (headerInfo.hasMedia && !testMediaUrl.trim()) {
      setTestSendError(`Header media URL is required for ${headerInfo.format} header templates.`);
      return;
    }

    setIsSendingTest(true);
    setTestSendError(null);
    setTestSendResult(null);

    try {
      const payload: PublicMessagePayload = {
        to: testRecipientPhone.trim(),
        templateId: connectModalTemplate._id,
        templateName: connectModalTemplate.name,
        language: connectModalTemplate.language,
        variables: normalizedVars,
        mediaUrl: headerInfo.hasMedia ? testMediaUrl.trim() : undefined,
        filename: headerInfo.format === 'DOCUMENT' && testDocumentFilename.trim() ? testDocumentFilename.trim() : undefined,
      };

      const res = await api.public.sendMessage(payload);
      if (res.success) {
        setTestSendResult(res);
        setShowTestConfirm(false);
        loadSentLogs(connectModalTemplate);
      } else {
        setTestSendError(res.error || 'Failed to dispatch test message.');
      }
    } catch (err: any) {
      setTestSendError(err?.message || 'Failed to dispatch test message to WhatsApp.');
    } finally {
      setIsSendingTest(false);
    }
  };

  // Generate code snippet for Connect modal
  const generateApiSnippet = (
    t: Template,
    lang: 'curl' | 'woocommerce' | 'node' | 'python',
    userKeyPreview?: string
  ) => {
    const templateName = t.name;
    const templateLang = t.language || 'en_US';
    const vars = getTemplateBodyVariables(t);
    const sampleValues = vars.length > 0 ? vars.map((v) => v.sample || `Value ${v.position}`) : [];
    const headerInfo = getTemplateHeaderInfo(t);
    const authKeyPlaceholder = userKeyPreview || 'YOUR_OXIRO_API_KEY';

    let mediaFieldCurl = '';
    let mediaFieldNode = '';
    let mediaFieldPy = '';
    let mediaFieldPhp = '';

    if (headerInfo.format === 'IMAGE') {
      mediaFieldCurl = `,\n    "mediaUrl": "https://example.com/assets/banner.jpg"`;
      mediaFieldNode = `,\n    mediaUrl: "https://example.com/assets/banner.jpg"`;
      mediaFieldPy = `,\n    "mediaUrl": "https://example.com/assets/banner.jpg"`;
      mediaFieldPhp = `,\n        'mediaUrl'     => 'https://example.com/assets/banner.jpg'`;
    } else if (headerInfo.format === 'VIDEO') {
      mediaFieldCurl = `,\n    "mediaUrl": "https://example.com/assets/demo.mp4"`;
      mediaFieldNode = `,\n    mediaUrl: "https://example.com/assets/demo.mp4"`;
      mediaFieldPy = `,\n    "mediaUrl": "https://example.com/assets/demo.mp4"`;
      mediaFieldPhp = `,\n        'mediaUrl'     => 'https://example.com/assets/demo.mp4'`;
    } else if (headerInfo.format === 'DOCUMENT') {
      mediaFieldCurl = `,\n    "mediaUrl": "https://example.com/invoices/inv-001.pdf",\n    "filename": "invoice_inv-001.pdf"`;
      mediaFieldNode = `,\n    mediaUrl: "https://example.com/invoices/inv-001.pdf",\n    filename: "invoice_inv-001.pdf"`;
      mediaFieldPy = `,\n    "mediaUrl": "https://example.com/invoices/inv-001.pdf",\n    "filename": "invoice_inv-001.pdf"`;
      mediaFieldPhp = `,\n        'mediaUrl'     => 'https://example.com/invoices/inv-001.pdf',\n        'filename'     => 'invoice_inv-001.pdf'`;
    }

    if (lang === 'curl') {
      return `curl -X POST https://api.oxiro.io/api/public/v1/messages \\
  -H "Authorization: Bearer ${authKeyPlaceholder}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "to": "+14155552671",
    "templateName": "${templateName}",
    "language": "${templateLang}",
    "variables": ${JSON.stringify(sampleValues)}${mediaFieldCurl}
  }'`;
    }

    if (lang === 'node') {
      return `// Node.js (Fetch API / Node 18+)
const response = await fetch('https://api.oxiro.io/api/public/v1/messages', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer ${authKeyPlaceholder}',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    to: '+14155552671',
    templateName: '${templateName}',
    language: '${templateLang}',
    variables: ${JSON.stringify(sampleValues, null, 4)}${mediaFieldNode}
  })
});

const data = await response.json();
if (!response.ok) {
  console.error('WhatsApp dispatch failed:', data.error);
} else {
  console.log('Dispatched successfully! Message ID:', data.messageId, 'Status:', data.status);
}`;
    }

    if (lang === 'python') {
      return `# Python 3 with requests
import requests

url = "https://api.oxiro.io/api/public/v1/messages"
headers = {
    "Authorization": "Bearer ${authKeyPlaceholder}",
    "Content-Type": "application/json"
}
payload = {
    "to": "+14155552671",
    "templateName": "${templateName}",
    "language": "${templateLang}",
    "variables": ${JSON.stringify(sampleValues)}${mediaFieldPy}
}

response = requests.post(url, json=payload, headers=headers)
if response.status_code == 200:
    print("Success:", response.json())
else:
    print(f"Error {response.status_code}:", response.json())`;
    }

    if (lang === 'woocommerce') {
      const phpVars = sampleValues.length > 0
        ? `[\n            $order->get_billing_first_name(),\n            $order->get_order_number(),\n        ]`
        : `[]`;

      return `<?php
/**
 * Oxiro WhatsApp Automation for WooCommerce
 * Add to your theme's functions.php or a custom must-use plugin.
 * Triggered automatically when an order reaches "Completed" status.
 */
add_action('woocommerce_order_status_completed', 'oxiro_send_order_whatsapp_notification', 10, 1);

function oxiro_send_order_whatsapp_notification($order_id) {
    $order = wc_get_order($order_id);
    if (!$order) {
        return;
    }

    $billing_phone = $order->get_billing_phone();
    if (empty($billing_phone)) {
        return;
    }

    // Normalizes phone number to E.164 international format
    $phone = preg_replace('/[^0-9+]/', '', $billing_phone);
    if (strpos($phone, '+') !== 0) {
        $phone = '+' . $phone;
    }

    $api_url = 'https://api.oxiro.io/api/public/v1/messages';
    $api_key = '${authKeyPlaceholder}';

    $payload = [
        'to'           => $phone,
        'templateName' => '${templateName}',
        'language'     => '${templateLang}',
        'variables'    => ${phpVars}${mediaFieldPhp}
    ];

    $response = wp_remote_post($api_url, [
        'headers' => [
            'Authorization' => 'Bearer ' . $api_key,
            'Content-Type'  => 'application/json',
        ],
        'body'    => wp_json_encode($payload),
        'timeout' => 15,
    ]);

    if (is_wp_error($response)) {
        error_log('Oxiro WhatsApp notification error: ' . $response->get_error_message());
    }
}`;
    }

    return '';
  };

  return (
    <div className="templates-container">
      {/* Top Notifications */}
      {actionSuccess && (
        <div className="alert-banner alert-success">
          <CheckCircle2 size={16} />
          <span>{actionSuccess}</span>
          <button className="alert-close" onClick={() => setActionSuccess(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="alert-banner alert-error">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button className="alert-close" onClick={() => setError(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* 1. Page Header & Actions */}
      <div className="templates-header">
        <div className="header-left">
          <div className="title-row">
            <h1 className="templates-title">WhatsApp Message Templates</h1>
            <span className="spec-badge">
              <Sparkles size={11} />
              OFFICIAL SPEC
            </span>
          </div>
          <p className="templates-subtitle">
            Create, manage, and synchronize message templates with the WhatsApp Business Platform.
          </p>
        </div>
        <div className="templates-actions">
          <button
            className="btn btn-secondary"
            onClick={handleSyncMeta}
            disabled={syncing || !isAdmin}
            aria-label={syncing ? 'Syncing...' : 'Sync with WhatsApp / Sync from Meta'}
            title={!isAdmin ? 'Admin role required to sync templates' : 'Sync with Meta WhatsApp Cloud API'}
          >
            <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
            <span>{syncing ? 'Syncing...' : 'Sync with WhatsApp'}</span>
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => {
              setBulkSelectedIds(utilityDrafts.map((d) => d._id));
              setBulkConfirm(false);
              setBulkSubmitLogs([]);
              setShowBulkSubmit(true);
            }}
            disabled={!isAdmin}
            title="Batch submit utility drafts to Meta for review"
          >
            <Layers size={14} />
            <span>Bulk Submit Utility</span>
          </button>
          <button
            className="btn btn-secondary"
            onClick={() => setConnectModalTemplate(templates[0] || null)}
            title="View API trigger examples and integration payload"
          >
            <Globe size={14} />
            <span>Connect Website / API</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              resetBuilder();
              setShowBuilder(true);
            }}
            disabled={!isAdmin}
          >
            <Plus size={16} />
            <span>+ Create Template</span>
          </button>
        </div>
      </div>

      {/* 2. Summary Metric Cards */}
      <div className="summary-metrics-grid">
        <div
          className={`metric-card ${statusFilter === 'ALL' ? 'active-metric' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter('ALL')}
          title="Filter by: All Templates"
        >
          <div className="metric-header">
            <span className="metric-label">TOTAL TEMPLATES</span>
            <span className="metric-icon-wrap icon-neutral">
              <FileText size={16} />
            </span>
          </div>
          <div className="metric-count">{metrics.total}</div>
        </div>

        <div
          className={`metric-card ${statusFilter === 'APPROVED' ? 'active-metric' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(statusFilter === 'APPROVED' ? 'ALL' : 'APPROVED')}
          title="Filter by: Approved & Active"
        >
          <div className="metric-header">
            <span className="metric-label">APPROVED & ACTIVE</span>
            <span className="metric-icon-wrap icon-success">
              <CheckCircle2 size={16} />
            </span>
          </div>
          <div className="metric-count text-emerald">{metrics.approved}</div>
        </div>

        <div
          className={`metric-card ${statusFilter === 'IN_REVIEW' || statusFilter === 'PENDING' ? 'active-metric active-metric-pending' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(statusFilter === 'IN_REVIEW' || statusFilter === 'PENDING' ? 'ALL' : 'IN_REVIEW')}
          title="Filter by: Under Review"
        >
          <div className="metric-header">
            <span className="metric-label">UNDER REVIEW</span>
            <span className="metric-icon-wrap icon-warning">
              <Clock size={16} />
            </span>
          </div>
          <div className="metric-count text-amber">{metrics.underReview}</div>
        </div>

        <div
          className={`metric-card ${statusFilter === 'REJECTED' ? 'active-metric' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter(statusFilter === 'REJECTED' ? 'ALL' : 'REJECTED')}
          title="Filter by: Rejected / Issues"
        >
          <div className="metric-header">
            <span className="metric-label">REJECTED / ISSUES</span>
            <span className="metric-icon-wrap icon-danger">
              <AlertCircle size={16} />
            </span>
          </div>
          <div className="metric-count text-red">{metrics.rejected}</div>
        </div>
      </div>

      {/* 3. Search and Filtering Toolbar (Wababa-Matched Two-Row Structure) */}
      <div className="templates-filters" role="region" aria-label="Template filters">
        {/* ROW 1: Search (Left) + Category (Right) */}
        <div className="filter-row-top" data-testid="filter-row-1">
          <div className="search-box">
            <Search size={16} className="search-icon" />
            <input
              type="text"
              placeholder="Search templates by name, copy, or variable..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search templates"
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          <div className="filter-group filter-group-category" role="group" aria-label="Category Filters">
            <span className="pills-label">Category:</span>
            <div className="filter-pills-list">
              {[
                { key: 'ALL', label: 'All Categories' },
                { key: 'MARKETING', label: 'Marketing' },
                { key: 'UTILITY', label: 'Utility' },
                { key: 'AUTHENTICATION', label: 'Authentication' },
              ].map((cat) => (
                <button
                  key={cat.key}
                  type="button"
                  className={`filter-toggle-pill ${categoryFilter === cat.key ? 'active' : ''}`}
                  onClick={() => setCategoryFilter(cat.key)}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Separator between Row 1 and Row 2 */}
        <div className="toolbar-row-divider" />

        {/* ROW 2: Status (Left) + Components (Right) */}
        <div className="filter-row-bottom" data-testid="filter-row-2">
          <div className="filter-group filter-group-status" role="group" aria-label="Status Filters">
            <span className="pills-label">Status:</span>
            <div className="filter-pills-list">
              {[
                { key: 'ALL', label: 'All' },
                { key: 'APPROVED', label: 'Approved' },
                { key: 'IN_REVIEW', label: 'In Review' },
                { key: 'REJECTED', label: 'Rejected' },
                { key: 'PAUSED', label: 'Paused' },
                { key: 'DRAFT', label: 'Draft' },
              ].map((st) => {
                const isActive =
                  st.key === 'IN_REVIEW'
                    ? statusFilter === 'IN_REVIEW' || statusFilter === 'PENDING'
                    : statusFilter === st.key;
                return (
                  <button
                    key={st.key}
                    type="button"
                    className={`filter-toggle-pill ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      if (st.key === 'IN_REVIEW') {
                        setStatusFilter(statusFilter === 'IN_REVIEW' || statusFilter === 'PENDING' ? 'ALL' : 'IN_REVIEW');
                      } else {
                        setStatusFilter(statusFilter === st.key ? 'ALL' : st.key);
                      }
                    }}
                  >
                    {st.label}
                  </button>
                );
              })}
              {statusFilter === 'SUBMISSION_PENDING' && (
                <button
                  type="button"
                  className="filter-toggle-pill active"
                  onClick={() => setStatusFilter('ALL')}
                >
                  Submission Pending ✕
                </button>
              )}
            </div>
          </div>

          <div className="filter-group filter-group-components" role="group" aria-label="Component Filters">
            <span className="pills-label">Components:</span>
            <div className="filter-pills-list">
              {[
                { key: 'ALL', label: 'All' },
                { key: 'BUTTONS', label: 'Buttons' },
                { key: 'MEDIA', label: 'Media' },
                { key: 'CAROUSEL', label: 'Carousel' },
                { key: 'FLOWS', label: 'Flows' },
                { key: 'TEXT', label: 'Text' },
              ].map((comp) => (
                <button
                  key={comp.key}
                  type="button"
                  className={`filter-toggle-pill ${componentFilter === comp.key ? 'active' : ''}`}
                  onClick={() => setComponentFilter(comp.key)}
                >
                  {comp.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Results Count & Clear Active Filters (Placed below the filter toolbar) */}
      <div className="filter-stats-bar">
        <span className="results-count-text">
          Showing <strong>{filteredTemplates.length}</strong> of {templates.length} templates
        </span>
        {(searchQuery || categoryFilter !== 'ALL' || statusFilter !== 'ALL' || componentFilter !== 'ALL') && (
          <button
            type="button"
            className="clear-filters-link"
            onClick={() => {
              setSearchQuery('');
              setCategoryFilter('ALL');
              setStatusFilter('ALL');
              setComponentFilter('ALL');
            }}
          >
            Clear all filters
          </button>
        )}
      </div>

      {/* 4. Template Catalog Grid */}
      {loading ? (
        <div className="templates-loading">
          <RefreshCw size={24} className="animate-spin text-emerald" />
          <p>Loading WhatsApp templates...</p>
        </div>
      ) : filteredTemplates.length === 0 ? (
        <div className="templates-empty">
          <FileText size={48} className="empty-icon" />
          <h3>No Templates Found</h3>
          <p>
            {templates.length === 0
              ? 'No WhatsApp templates have been created or synchronized yet.'
              : 'No templates match your current filters.'}
          </p>
          <div className="empty-actions">
            {templates.length === 0 ? (
              <button className="btn btn-primary" onClick={() => setShowBuilder(true)} disabled={!isAdmin}>
                <Plus size={16} /> Create First Template
              </button>
            ) : (
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setSearchQuery('');
                  setCategoryFilter('ALL');
                  setStatusFilter('ALL');
                  setComponentFilter('ALL');
                }}
              >
                Reset Filters
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="templates-grid">
          {filteredTemplates.map((template) => {
            const bodyComp = template.components?.find((c) => c.type === 'BODY');
            const headerComp = template.components?.find((c) => c.type === 'HEADER');
            const buttonsComp = template.components?.find((c) => c.type === 'BUTTONS');
            const footerComp = template.components?.find((c) => c.type === 'FOOTER');

            return (
              <div
                key={template._id}
                className={`template-card ${selectedTemplate?._id === template._id ? 'selected' : ''}`}
                onClick={() => setSelectedTemplate(template)}
              >
                {/* Card Header */}
                <div className="template-card-header">
                  <div className="template-card-top-row">
                    <h3 className="template-name">{template.name}</h3>
                    <div className="template-status-slot">
                      {renderStatusBadge(template.status)}
                    </div>
                  </div>

                  {/* Metadata Row: Category & Language */}
                  <div className="template-meta-row">
                    <span className="pill pill-category">{template.category}</span>
                    <span className="pill pill-lang">{template.language}</span>
                  </div>

                  {/* Component Indicators Row */}
                  <div className="template-components-row">
                    {template.components?.some((c) => c.type === 'CAROUSEL') && (
                      <span className="pill pill-comp pill-carousel">Carousel</span>
                    )}
                    {headerComp && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(headerComp.format || '').toUpperCase()) && (
                      <span className="pill pill-comp pill-media">
                        {String(headerComp.format).charAt(0).toUpperCase() + String(headerComp.format).slice(1).toLowerCase()} Header
                      </span>
                    )}
                    {buttonsComp && buttonsComp.buttons && buttonsComp.buttons.length > 0 && (
                      <span className="pill pill-comp pill-buttons">Buttons ({buttonsComp.buttons.length})</span>
                    )}
                    {template.components?.some((c) => c.type === 'LIMITED_TIME_OFFER') && (
                      <span className="pill pill-comp pill-offer">Offer</span>
                    )}
                  </div>
                </div>

                {template.rejectionReason && (
                  <div className="template-rejection-warning">
                    <ShieldAlert size={14} />
                    <span>Meta Reason: {template.rejectionReason}</span>
                  </div>
                )}

                {/* WhatsApp Chat Bubble Mockup */}
                <div className="template-chat-surface">
                  <div className="template-chat-bubble">
                    {/* Header */}
                    {headerComp && (
                      <div className="bubble-header-section">
                        {headerComp.format === 'TEXT' && headerComp.text ? (
                          <strong>{headerComp.text}</strong>
                        ) : (
                          <div className="bubble-media-placeholder">
                            {headerComp.format === 'IMAGE' && <Image size={15} />}
                            {headerComp.format === 'VIDEO' && <Video size={15} />}
                            {headerComp.format === 'DOCUMENT' && <FileText size={15} />}
                            <span>[{headerComp.format} Attachment]</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Body with highlighted variables */}
                    <div className="bubble-body-section">
                      {bodyComp?.text ? (
                        <span>
                          {bodyComp.text.split(/(\{\{\d+\}\})/).map((part, pIdx) => {
                            if (/^\{\{\d+\}\}$/.test(part)) {
                              return (
                                <span key={pIdx} className="var-chip-highlight">
                                  {part}
                                </span>
                              );
                            }
                            return part;
                          })}
                        </span>
                      ) : (
                        <span className="text-muted">No body content</span>
                      )}
                    </div>

                    {/* Footer */}
                    {footerComp?.text && (
                      <div className="bubble-footer-section">{footerComp.text}</div>
                    )}

                    {/* Buttons inside bubble */}
                    {buttonsComp?.buttons && buttonsComp.buttons.length > 0 && (
                      <div className="bubble-buttons-section">
                        {buttonsComp.buttons.map((btn: any, bIdx: number) => (
                          <div key={bIdx} className="bubble-action-btn">
                            {btn.type === 'PHONE_NUMBER' && <Phone size={11} />}
                            {btn.type === 'URL' && <ExternalLink size={11} />}
                            <span>{btn.type === 'PHONE_NUMBER' ? `Call: ${btn.text}` : btn.type === 'URL' ? `Visit: ${btn.text}` : `Reply: ${btn.text}`}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Card Meta Row */}
                <div className="template-card-mid-meta">
                  <span className="var-count">
                    <Sparkles size={13} /> {template.variableCount || 0} {template.variableCount === 1 ? 'variable' : 'variables'}
                  </span>
                </div>

                {/* Card Footer Actions (Wababa Action Toolbar) */}
                <div className="template-card-footer">
                  <div className="card-actions-toolbar">
                    <button
                      type="button"
                      className="card-toolbar-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedTemplate(template);
                        setSimulatorMode('sample');
                      }}
                      title="Open full template preview simulator"
                      aria-label="Preview template"
                    >
                      <Eye size={13} />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      className="card-toolbar-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setJsonPayloadTab('creation');
                        setJsonViewingTemplate(template);
                      }}
                      title="View Meta Graph API Payloads"
                      aria-label="View JSON payloads"
                    >
                      <Code2 size={13} />
                      <span>JSON</span>
                    </button>
                    <button
                      type="button"
                      className="card-toolbar-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConnectModalTemplate(template);
                      }}
                      title="Connect template via API"
                      aria-label="Connect template via API"
                    >
                      <Globe size={13} />
                      <span>Connect</span>
                    </button>
                    <button
                      type="button"
                      className="card-toolbar-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDuplicateTemplate(template);
                      }}
                      disabled={duplicating || !isAdmin}
                      title="Duplicate as editable local draft"
                      aria-label="Duplicate template"
                    >
                      <Copy size={13} />
                      <span>Duplicate</span>
                    </button>
                    {(template.status === 'DRAFT' || template.status === 'REJECTED') && isAdmin && (
                      <button
                        type="button"
                        className="card-toolbar-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditDraft(template);
                        }}
                        title="Edit draft template"
                      >
                        <Pencil size={13} />
                        <span>Edit</span>
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        className="card-toolbar-btn btn-card-delete text-danger"
                        title={template.providerTemplateId || template.status !== 'DRAFT' ? 'Delete from Meta' : 'Delete Local Draft'}
                        aria-label="Delete template"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeletingTemplate(template);
                          setConfirmMetaDeletion(false);
                          setDeleteError(null);
                        }}
                      >
                        <Trash2 size={13} />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 5. Dedicated Meta Graph API Payloads Modal (Section 8) */}
      {jsonViewingTemplate && (
        <div className="modal-overlay" onClick={() => setJsonViewingTemplate(null)}>
          <div
            className="wababa-modal meta-payloads-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="payloads-modal-title"
          >
            {/* Header */}
            <div className="payloads-modal-header">
              <div className="payloads-modal-title-row">
                <div className="payloads-icon-wrap">
                  <Code2 size={20} className="text-emerald" />
                </div>
                <div>
                  <h3 id="payloads-modal-title" className="payloads-title">
                    Meta Graph API Payloads (Section 8)
                  </h3>
                  <p className="payloads-subtitle">
                    Inspect the raw JSON payloads dispatched to WhatsApp Cloud API for creation vs runtime sending.
                  </p>
                </div>
              </div>
              <button
                className="modal-close-btn"
                onClick={() => setJsonViewingTemplate(null)}
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            {/* Tabbed Toolbar */}
            <div className="payloads-toolbar">
              <div className="payloads-tabs">
                <button
                  type="button"
                  className={`payload-tab-btn ${jsonPayloadTab === 'creation' ? 'active' : ''}`}
                  onClick={() => setJsonPayloadTab('creation')}
                >
                  1. Creation Payload (POST /message_templates)
                </button>
                <button
                  type="button"
                  className={`payload-tab-btn ${jsonPayloadTab === 'sending' ? 'active' : ''}`}
                  onClick={() => setJsonPayloadTab('sending')}
                >
                  2. Sending Payload (POST /messages)
                </button>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm copy-payload-btn"
                onClick={handleCopyJson}
                title="Copy active payload JSON to clipboard"
              >
                {copiedJson ? <Check size={14} className="text-emerald" /> : <Copy size={14} />}
                <span>{copiedJson ? 'Copied to Clipboard!' : 'Copy JSON'}</span>
              </button>
            </div>

            {/* Modal Body */}
            <div className="payloads-modal-body">
              {/* Endpoint bar */}
              <div className="payload-endpoint-bar">
                <div className="endpoint-method-path">
                  <span className="http-method-badge">POST</span>
                  <span className="http-endpoint-url">
                    {jsonPayloadTab === 'creation'
                      ? `https://graph.facebook.com/v22.0/${jsonViewingTemplate.wabaId || 'YOUR_WABA_ID'}/message_templates`
                      : `https://graph.facebook.com/v22.0/YOUR_PHONE_NUMBER_ID/messages`}
                  </span>
                </div>
                <span className="content-type-badge">application/json</span>
              </div>

              {/* Status Warning for Sending tab */}
              {jsonPayloadTab === 'sending' && jsonViewingTemplate.status !== 'APPROVED' && (
                <div className="payload-status-warning">
                  <AlertCircle size={15} className="text-amber" />
                  <span>
                    <strong>Status: {jsonViewingTemplate.status}</strong> — This template is currently{' '}
                    {jsonViewingTemplate.status === 'DRAFT'
                      ? 'a local draft'
                      : jsonViewingTemplate.status === 'PENDING'
                      ? 'under review by Meta'
                      : jsonViewingTemplate.status === 'SUBMISSION_PENDING'
                      ? 'pending provider confirmation'
                      : 'not approved'}
                    . Runtime outbound dispatch requires Meta approval before messages can be delivered. This payload is for preview and documentation only.
                  </span>
                </div>
              )}

              {/* Code viewer */}
              <div className="payload-code-container">
                <pre className="payload-code-block" data-testid="payload-json-code">
                  <code>
                    {JSON.stringify(
                      jsonPayloadTab === 'creation'
                        ? buildMetaCreationPayload(jsonViewingTemplate)
                        : buildMetaSendingPayload(jsonViewingTemplate),
                      null,
                      2
                    )}
                  </code>
                </pre>
              </div>
            </div>

            {/* Footer */}
            <div className="payloads-modal-footer">
              <div className="payload-footer-note">
                <Sparkles size={14} className="text-emerald" />
                <span>
                  {jsonPayloadTab === 'creation'
                    ? 'Dispatched once during template provisioning. Meta reviews component structure, text, and example values before approving for messaging.'
                    : 'Dispatched at runtime per outbound conversation. Dynamic variables are resolved to customer data and verified against Meta template policies.'}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setJsonViewingTemplate(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 6. Connect Website / API Modal */}
      {connectModalTemplate && (() => {
        const bodyVars = getTemplateBodyVariables(connectModalTemplate);
        const headerInfo = getTemplateHeaderInfo(connectModalTemplate);
        const isApproved = connectModalTemplate.status === 'APPROVED';

        return (
          <div className="modal-overlay" onClick={() => setConnectModalTemplate(null)}>
            <div className="wababa-modal connect-modal" onClick={(e) => e.stopPropagation()}>
              {/* Modal Header */}
              <div className="modal-header">
                <div className="modal-title-wrap">
                  <div className="connect-title-badge-row">
                    <h3>Connect Template with Your Website / Store</h3>
                    <span className="badge badge-public-api">PUBLIC API</span>
                  </div>
                  <span className="modal-subtitle">
                    Trigger this WhatsApp template from your website, e-commerce store, or custom application.
                  </span>
                </div>
                <button
                  className="modal-close-btn"
                  onClick={() => setConnectModalTemplate(null)}
                  aria-label="Close modal"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Scrollable Content */}
              <div className="modal-content connect-modal-content">
                {/* 1. API Credentials & Public Endpoint Panel */}
                <div className="connect-credentials-card">
                  <div className="credential-field-group">
                    <div className="credential-label-row">
                      <label className="credential-main-label">
                        <Key size={14} className="text-emerald" />
                        <span>Your API Key</span>
                      </label>
                      <span className="credential-hint">
                        Headers: <code>Authorization: Bearer &lt;KEY&gt;</code> or <code>X-API-Key: &lt;KEY&gt;</code>
                      </span>
                    </div>

                    <div className="credential-input-wrap">
                      <input
                        type={showApiKey ? 'text' : 'password'}
                        readOnly
                        value={
                          revealedApiKey ||
                          (apiKeyList[0]?.preview
                            ? `${apiKeyList[0].preview.slice(0, 8)}••••••••••••••••••••••••••••${apiKeyList[0].preview.slice(-4)}`
                            : '••••••••••••••••••••••••••••••••••••••••')
                        }
                        className="credential-input font-mono"
                        aria-label="API Key"
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setShowApiKey(!showApiKey)}
                        title={showApiKey ? 'Hide Key' : 'Show Key'}
                      >
                        {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
                        <span>{showApiKey ? 'Hide' : 'Show'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleCopyApiKey}
                        title="Copy API key to clipboard"
                      >
                        {copiedApiKey ? <Check size={13} className="text-emerald" /> : <Copy size={13} />}
                        <span>{copiedApiKey ? 'Copied!' : 'Copy Key'}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm text-amber"
                        onClick={() => setShowRotateConfirm(!showRotateConfirm)}
                        title="Rotate API Key"
                      >
                        <RefreshCw size={13} />
                        <span>Rotate Key</span>
                      </button>
                    </div>

                    {keyRotationNotice && (
                      <div className="key-rotation-banner">
                        <CheckCircle2 size={14} className="text-emerald" />
                        <span>{keyRotationNotice}</span>
                      </div>
                    )}

                    {showRotateConfirm && (
                      <div className="rotate-warning-box">
                        <div className="warning-text">
                          <AlertTriangle size={18} className="text-amber flex-shrink-0" />
                          <div>
                            <strong>Warning: Rotating your API key will immediately invalidate your active key.</strong>
                            <p>
                              Any websites, WooCommerce stores, or automated integrations configured with the current key
                              will stop dispatching messages until updated with the new key.
                            </p>
                          </div>
                        </div>
                        <div className="warning-actions">
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={isRotatingKey}
                            onClick={handleRotateApiKey}
                          >
                            {isRotatingKey ? <RefreshCw size={13} className="spin" /> : <RefreshCw size={13} />}
                            <span>Confirm & Rotate Key</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setShowRotateConfirm(false)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Public Endpoint Details */}
                  <div className="endpoint-group">
                    <div className="endpoint-label-row">
                      <label className="credential-main-label">
                        <Terminal size={14} className="text-emerald" />
                        <span>Public Message Endpoint</span>
                      </label>
                      <span className="badge badge-post">POST</span>
                    </div>
                    <div className="endpoint-box">
                      <code className="endpoint-code">{publicEndpointUrl}</code>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleCopyEndpoint(publicEndpointUrl)}
                        title="Copy endpoint URL"
                      >
                        {copiedEndpoint ? <Check size={13} className="text-emerald" /> : <Copy size={13} />}
                        <span>{copiedEndpoint ? 'Copied!' : 'Copy URL'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. Template Selection & Required Variables */}
                <div className="connect-template-section">
                  <div className="section-header-row">
                    <h4>Select Template to Connect</h4>
                    <div className="template-dropdown-wrap">
                      <select
                        className="form-select template-picker-select"
                        value={connectModalTemplate._id}
                        onChange={(e) => {
                          const found = templates.find((t) => t._id === e.target.value);
                          if (found) {
                            setConnectModalTemplate(found);
                            setTestSendResult(null);
                            setTestSendError(null);
                            if (connectMainTab === 'sentLogs') {
                              loadSentLogs(found);
                            }
                          }
                        }}
                      >
                        {templates.map((tpl) => (
                          <option key={tpl._id} value={tpl._id}>
                            {tpl.name} ({tpl.language}) — {tpl.status}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Metadata Chips */}
                  <div className="template-meta-chips">
                    <span className="meta-chip name-chip">
                      <code>{connectModalTemplate.name}</code>
                    </span>
                    <span className="meta-chip category-chip">{connectModalTemplate.category}</span>
                    <span className="meta-chip lang-chip">{connectModalTemplate.language}</span>
                    <span className={`meta-chip status-chip status-${connectModalTemplate.status.toLowerCase()}`}>
                      {connectModalTemplate.status}
                    </span>
                    <span className="meta-chip header-chip">Header: {headerInfo.format}</span>
                  </div>

                  {/* Non-Approved Eligibility Warning */}
                  {!isApproved && (
                    <div className="eligibility-warning-banner">
                      <AlertTriangle size={16} className="text-amber flex-shrink-0" />
                      <div>
                        <strong>Template status is {connectModalTemplate.status}.</strong>
                        <p>
                          Only APPROVED templates can be sent via WhatsApp Cloud API. You can review code snippets and
                          integration examples below, but live message sending is disabled until approved by Meta.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Positional BODY Variables Mapping */}
                  <div className="variables-mapping-card">
                    <div className="variables-header-row">
                      <h5>Required Positional Variables ({bodyVars.length})</h5>
                      <span className="variables-subtitle">
                        The Public API maps array elements positionally to <code>{"{{1}}"}</code>, <code>{"{{2}}"}</code>, etc.
                      </span>
                    </div>

                    {bodyVars.length > 0 ? (
                      <div className="variables-list">
                        {bodyVars.map((v, idx) => (
                          <div key={v.position} className="variable-item-row">
                            <div className="var-pos-badge">Position {"{{"}{v.position}{"}}"}</div>
                            <div className="var-mapping-info">
                              <span className="var-index-code">
                                Array Index: <code>variables[{idx}]</code>
                              </span>
                              <span className="var-sample-val">
                                Sample Value: <em>"{v.sample}"</em>
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="no-vars-notice">
                        This template contains no dynamic BODY variables. Pass an empty array <code>"variables": []</code> or omit the field.
                      </p>
                    )}
                  </div>

                  {/* Header Media Requirement Notice */}
                  {headerInfo.hasMedia && (
                    <div className="connect-media-card">
                      <div className="media-alert-header">
                        <AlertTriangle size={16} className="text-amber" />
                        <strong>Header Media Required ({headerInfo.format})</strong>
                      </div>
                      <p className="media-alert-desc">
                        This template includes a <strong>{headerInfo.format}</strong> header. At runtime, your integration must provide <code>mediaUrl</code> (a publicly accessible HTTPS URL) or <code>mediaId</code> (Meta media handle).
                        {headerInfo.format === 'DOCUMENT' && ' You can also optionally provide a "filename" string (e.g. "invoice.pdf").'}
                      </p>
                    </div>
                  )}
                </div>

                {/* 3. Main Integration Tabs */}
                <div className="connect-tabs-nav">
                  <button
                    type="button"
                    className={`connect-nav-btn ${connectMainTab === 'snippets' ? 'active' : ''}`}
                    onClick={() => setConnectMainTab('snippets')}
                  >
                    <Code2 size={15} />
                    <span>Code Snippets & WooCommerce</span>
                  </button>
                  <button
                    type="button"
                    className={`connect-nav-btn ${connectMainTab === 'testSender' ? 'active' : ''}`}
                    onClick={() => setConnectMainTab('testSender')}
                  >
                    <Send size={15} />
                    <span>Test Sender (Send Live to WhatsApp)</span>
                  </button>
                  <button
                    type="button"
                    className={`connect-nav-btn ${connectMainTab === 'sentLogs' ? 'active' : ''}`}
                    onClick={() => {
                      setConnectMainTab('sentLogs');
                      loadSentLogs(connectModalTemplate);
                    }}
                  >
                    <Clock size={15} />
                    <span>Sent Log (Delivery Status)</span>
                  </button>
                </div>

                {/* TAB 1: Code Snippets & WooCommerce */}
                {connectMainTab === 'snippets' && (
                  <div className="connect-tab-content">
                    <div className="connect-sub-tabs">
                      <button
                        type="button"
                        className={`tab-btn ${connectCodeLang === 'curl' ? 'active' : ''}`}
                        onClick={() => setConnectCodeLang('curl')}
                      >
                        cURL
                      </button>
                      <button
                        type="button"
                        className={`tab-btn ${connectCodeLang === 'woocommerce' ? 'active' : ''}`}
                        onClick={() => setConnectCodeLang('woocommerce')}
                      >
                        PHP / WooCommerce
                      </button>
                      <button
                        type="button"
                        className={`tab-btn ${connectCodeLang === 'node' ? 'active' : ''}`}
                        onClick={() => setConnectCodeLang('node')}
                      >
                        Node.js / Fetch
                      </button>
                      <button
                        type="button"
                        className={`tab-btn ${connectCodeLang === 'python' ? 'active' : ''}`}
                        onClick={() => setConnectCodeLang('python')}
                      >
                        Python
                      </button>
                    </div>

                    <div className="code-snippet-box">
                      <pre className="font-mono">
                        <code>{generateApiSnippet(connectModalTemplate, connectCodeLang, revealedApiKey || apiKeyList[0]?.preview)}</code>
                      </pre>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm copy-snippet-btn"
                        onClick={() => handleCopySnippet(generateApiSnippet(connectModalTemplate, connectCodeLang, revealedApiKey || apiKeyList[0]?.preview))}
                      >
                        {copiedSnippet ? <Check size={13} className="text-emerald" /> : <Copy size={13} />}
                        <span>{copiedSnippet ? 'Copied!' : 'Copy Code'}</span>
                      </button>
                    </div>

                    <div className="connect-doc-note">
                      <strong>Integration Guidance:</strong>
                      <p>
                        {connectCodeLang === 'woocommerce'
                          ? 'Paste the WooCommerce hook above into your WordPress child theme functions.php or custom plugin. It triggers automatically whenever an order is marked Completed.'
                          : 'Ensure all positional variables match your runtime customer data. Pass variables in exact positional sequence.'}
                      </p>
                    </div>
                  </div>
                )}

                {/* TAB 2: Test Sender (Send Live to WhatsApp) */}
                {connectMainTab === 'testSender' && (
                  <div className="connect-tab-content test-sender-content">
                    <div className="test-sender-header">
                      <h5>Send Live WhatsApp Test Message</h5>
                      <p className="test-sender-subtitle">
                        Verify your variable mapping and connection by sending a live message to your mobile device.
                      </p>
                    </div>

                    {!isApproved && (
                      <div className="alert-banner alert-warning">
                        <AlertTriangle size={15} />
                        <span>Sending disabled: Only APPROVED templates can be sent via WhatsApp.</span>
                      </div>
                    )}

                    <div className="test-form-card">
                      <div className="form-group">
                        <label>Recipient Phone Number (International E.164 Format) *</label>
                        <input
                          type="text"
                          className="form-control font-mono"
                          placeholder="+14155552671"
                          value={testRecipientPhone}
                          onChange={(e) => setTestRecipientPhone(e.target.value)}
                        />
                        <span className="field-hint">Must include country code (e.g. +1 for US/Canada, +91 for India, +44 for UK).</span>
                      </div>

                      {bodyVars.length > 0 && (
                        <div className="test-vars-section">
                          <label className="section-label">Template Variable Inputs ({bodyVars.length})</label>
                          <div className="test-vars-grid">
                            {bodyVars.map((v) => (
                              <div key={v.position} className="form-group">
                                <label>
                                  Position {"{{"}{v.position}{"}}"}: <span className="sample-hint">({v.sample})</span>
                                </label>
                                <input
                                  type="text"
                                  className="form-control"
                                  placeholder={v.sample || `Value for {{${v.position}}}`}
                                  value={testVariables[v.position] ?? ''}
                                  onChange={(e) =>
                                    setTestVariables((prev) => ({
                                      ...prev,
                                      [v.position]: e.target.value,
                                    }))
                                  }
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {headerInfo.hasMedia && (
                        <div className="test-media-section">
                          <label className="section-label">Header Media Attachment ({headerInfo.format}) *</label>
                          <div className="form-group">
                            <label>Media URL (Public HTTPS link) *</label>
                            <input
                              type="text"
                              className="form-control font-mono"
                              placeholder="https://example.com/assets/sample.jpg"
                              value={testMediaUrl}
                              onChange={(e) => setTestMediaUrl(e.target.value)}
                            />
                          </div>
                          {headerInfo.format === 'DOCUMENT' && (
                            <div className="form-group">
                              <label>Document Filename (optional)</label>
                              <input
                                type="text"
                                className="form-control"
                                placeholder="receipt.pdf"
                                value={testDocumentFilename}
                                onChange={(e) => setTestDocumentFilename(e.target.value)}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {testSendError && (
                        <div className="alert-banner alert-danger">
                          <XCircle size={15} />
                          <span>{testSendError}</span>
                        </div>
                      )}

                      {testSendResult && (
                        <div className="alert-banner alert-success test-result-box">
                          <CheckCircle2 size={16} className="text-emerald" />
                          <div>
                            <strong>Message Dispatched Successfully!</strong>
                            <div className="result-details font-mono">
                              <span>Status: <strong>{testSendResult.status}</strong></span>
                              <span>Message ID: <code>{testSendResult.messageId}</code></span>
                              <span>Recipient: <code>{testSendResult.recipient}</code></span>
                            </div>
                          </div>
                        </div>
                      )}

                      {showTestConfirm ? (
                        <div className="test-confirm-box">
                          <div className="confirm-text">
                            <AlertCircle size={16} className="text-amber" />
                            <span>
                              Are you sure you want to send a live WhatsApp message to <strong>{testRecipientPhone}</strong>?
                            </span>
                          </div>
                          <div className="confirm-buttons">
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={isSendingTest}
                              onClick={handleSendTestMessage}
                            >
                              {isSendingTest ? <RefreshCw size={13} className="spin" /> : <Send size={13} />}
                              <span>{isSendingTest ? 'Sending...' : 'Confirm & Send Live'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setShowTestConfirm(false)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="test-actions-row">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={!isApproved || !testRecipientPhone.trim() || isSendingTest}
                            onClick={() => setShowTestConfirm(true)}
                          >
                            <Send size={14} />
                            <span>Send Test Message</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* TAB 3: Sent Log (Delivery Status) */}
                {connectMainTab === 'sentLogs' && (
                  <div className="connect-tab-content sent-logs-content">
                    <div className="sent-logs-header">
                      <div>
                        <h5>Recent Dispatches for {connectModalTemplate.name}</h5>
                        <p className="sent-logs-subtitle">
                          Authoritative message delivery records from Oxiro outbound gateway and Meta status webhooks.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={loadingSentLogs}
                        onClick={() => loadSentLogs(connectModalTemplate)}
                      >
                        <RefreshCw size={13} className={loadingSentLogs ? 'spin' : ''} />
                        <span>Refresh Logs</span>
                      </button>
                    </div>

                    {sentLogsError && (
                      <div className="alert-banner alert-danger">
                        <XCircle size={15} />
                        <span>{sentLogsError}</span>
                      </div>
                    )}

                    {loadingSentLogs ? (
                      <div className="logs-loading-state">
                        <RefreshCw size={20} className="spin text-emerald" />
                        <span>Fetching delivery status records...</span>
                      </div>
                    ) : templateSentLogs.length === 0 ? (
                      <div className="logs-empty-state">
                        <Clock size={32} className="text-muted" />
                        <h6>No Dispatches Found</h6>
                        <p>No messages have been sent for template <code>{connectModalTemplate.name}</code> yet.</p>
                      </div>
                    ) : (
                      <div className="logs-table-wrap">
                        <table className="logs-table">
                          <thead>
                            <tr>
                              <th>Sent At</th>
                              <th>Recipient</th>
                              <th>Message ID</th>
                              <th>Delivery Status</th>
                              <th>Diagnostics</th>
                            </tr>
                          </thead>
                          <tbody>
                            {templateSentLogs.map((log) => (
                              <tr key={log._id}>
                                <td className="log-time-cell">
                                  {new Date(log.timestamp).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    second: '2-digit',
                                  })}{' '}
                                  <span className="log-date">
                                    {new Date(log.timestamp).toLocaleDateString([], {
                                      month: 'short',
                                      day: 'numeric',
                                    })}
                                  </span>
                                </td>
                                <td className="log-recipient-cell font-mono">
                                  {log.recipient}
                                </td>
                                <td className="log-msgid-cell font-mono">
                                  <code>{log.providerMessageId ? log.providerMessageId.slice(0, 20) + '...' : log.messageId.slice(0, 12) + '...'}</code>
                                </td>
                                <td className="log-status-cell">
                                  <span className={`badge status-pill status-${(log.status || 'accepted').toLowerCase()}`}>
                                    {log.status || 'ACCEPTED'}
                                  </span>
                                </td>
                                <td className="log-error-cell">
                                  {log.error ? (
                                    <span className="text-danger" title={log.error}>
                                      {log.error.slice(0, 30)}...
                                    </span>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* 4. Developer Checklist & Guidance */}
                <div className="developer-checklist-card">
                  <div className="checklist-title-row">
                    <CheckCircle2 size={16} className="text-emerald" />
                    <h5>Developer Checklist & Integration Invariants</h5>
                  </div>
                  <div className="checklist-grid">
                    <div className="checklist-item">
                      <div className="check-number">1</div>
                      <div className="check-info">
                        <strong>International Phone Format</strong>
                        <span>Ensure recipients include country code without dashes (e.g. <code>+14155552671</code>).</span>
                      </div>
                    </div>
                    <div className="checklist-item">
                      <div className="check-number">2</div>
                      <div className="check-info">
                        <strong>Positional Variable Mapping</strong>
                        <span>Supply variables in exact order: <code>variables[0]</code> maps to <code>{"{{1}}"}</code>, <code>[1]</code> to <code>{"{{2}}"}</code>.</span>
                      </div>
                    </div>
                    <div className="checklist-item">
                      <div className="check-number">3</div>
                      <div className="check-info">
                        <strong>Validate Non-Empty Values</strong>
                        <span>Meta rejects templates if any required body variable placeholder is empty or null.</span>
                      </div>
                    </div>
                    <div className="checklist-item">
                      <div className="check-number">4</div>
                      <div className="check-info">
                        <strong>Header Media Requirements</strong>
                        <span>Provide a public HTTPS <code>mediaUrl</code> or pre-uploaded <code>mediaId</code> for media templates.</span>
                      </div>
                    </div>
                    <div className="checklist-item">
                      <div className="check-number">5</div>
                      <div className="check-info">
                        <strong>Template Approval Invariant</strong>
                        <span>Templates must be in APPROVED status with Meta before dispatching via the Outbound API.</span>
                      </div>
                    </div>
                    <div className="checklist-item">
                      <div className="check-number">6</div>
                      <div className="check-info">
                        <strong>Consent & STOP Opt-Out</strong>
                        <span>Respect customer opt-in consent; Oxiro automatically enforces opt-out on STOP keywords.</span>
                      </div>
                    </div>
                    <div className="checklist-item">
                      <div className="check-number">7</div>
                      <div className="check-info">
                        <strong>Webhook Status Reconciliation</strong>
                        <span>API acceptance returns HTTP 200/202; final delivery status is reconciled via incoming webhooks.</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setConnectModalTemplate(null)}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 7. Bulk Submit Utility Modal */}
      {showBulkSubmit && (
        <div className="modal-overlay" onClick={() => !bulkSubmitting && setShowBulkSubmit(false)}>
          <div className="wababa-modal bulk-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="modal-title-wrap">
                <h3>Bulk Submit Utility Templates</h3>
                <span className="modal-subtitle">
                  Select eligible utility drafts to submit to Meta WhatsApp Platform for review.
                </span>
              </div>
              <button
                className="modal-close-btn"
                onClick={() => !bulkSubmitting && setShowBulkSubmit(false)}
                disabled={bulkSubmitting}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-content">
              {utilityDrafts.length === 0 ? (
                <div className="empty-bulk-state">
                  <FileText size={36} className="text-muted" />
                  <p>No eligible utility drafts found in your workspace.</p>
                  <small>Only templates with category <strong>UTILITY</strong> in <strong>DRAFT</strong> status can be submitted.</small>
                </div>
              ) : (
                <div>
                  <div className="bulk-selection-header">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={bulkSelectedIds.length === utilityDrafts.length && utilityDrafts.length > 0}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setBulkSelectedIds(utilityDrafts.map((d) => d._id));
                          } else {
                            setBulkSelectedIds([]);
                          }
                        }}
                        disabled={bulkSubmitting}
                      />
                      <span>Select All ({utilityDrafts.length} utility drafts)</span>
                    </label>
                    <span className="selection-count">
                      {bulkSelectedIds.length} of {utilityDrafts.length} selected
                    </span>
                  </div>

                  <div className="bulk-template-list">
                    {utilityDrafts.map((d) => {
                      const isSelected = bulkSelectedIds.includes(d._id);
                      return (
                        <div key={d._id} className={`bulk-item ${isSelected ? 'selected' : ''}`}>
                          <label className="checkbox-label">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setBulkSelectedIds([...bulkSelectedIds, d._id]);
                                } else {
                                  setBulkSelectedIds(bulkSelectedIds.filter((id) => id !== d._id));
                                }
                              }}
                              disabled={bulkSubmitting}
                            />
                            <div className="bulk-item-info">
                              <strong className="bulk-item-name">{d.name}</strong>
                              <span className="bulk-item-meta">
                                {d.language} • {d.variableCount} variables
                              </span>
                            </div>
                          </label>
                        </div>
                      );
                    })}
                  </div>

                  <div className="bulk-confirm-guard">
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={bulkConfirm}
                        onChange={(e) => setBulkConfirm(e.target.checked)}
                        disabled={bulkSubmitting || bulkSelectedIds.length === 0}
                      />
                      <span>
                        I understand that submitting these templates will dispatch them to Meta WhatsApp Platform
                        for official review and review cannot be canceled once initiated.
                      </span>
                    </label>
                  </div>

                  {bulkSubmitLogs.length > 0 && (
                    <div className="bulk-logs-card">
                      <div className="logs-title">Submission Logs:</div>
                      {bulkSubmitLogs.map((log, lIdx) => (
                        <div key={lIdx} className="log-line">{log}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                onClick={() => setShowBulkSubmit(false)}
                disabled={bulkSubmitting}
              >
                Close
              </button>
              {utilityDrafts.length > 0 && (
                <button
                  className="btn btn-primary"
                  onClick={handleExecuteBulkSubmit}
                  disabled={bulkSubmitting || bulkSelectedIds.length === 0 || !bulkConfirm}
                >
                  <Send size={14} className={bulkSubmitting ? 'animate-spin' : ''} />
                  <span>
                    {bulkSubmitting
                      ? 'Submitting to Meta...'
                      : `Submit ${bulkSelectedIds.length} Utility Templates`}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 8. Wababa-Style Preview Simulator Modal (Centered, Dimmed/Blurred Backdrop) */}
      {selectedTemplate && (
        <div
          className="modal-overlay preview-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="preview-modal-title"
          onClick={() => setSelectedTemplate(null)}
        >
          <div className="wababa-modal preview-modal" onClick={(e) => e.stopPropagation()}>
            {/* Modal Header */}
            <div className="modal-header preview-modal-header">
              <div className="modal-title-wrap">
                <h3 id="preview-modal-title" className="preview-title">{selectedTemplate.name}</h3>
                <div className="preview-meta-row">
                  <span className="pill pill-category">{selectedTemplate.category}</span>
                  <span className="meta-sep">•</span>
                  <span className="pill pill-lang">{selectedTemplate.language}</span>
                  <span className="meta-sep">•</span>
                  {renderStatusBadge(selectedTemplate.status)}
                </div>
              </div>
              <button
                type="button"
                className="modal-close-btn"
                aria-label="Close preview modal"
                onClick={() => setSelectedTemplate(null)}
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body: Scrollable */}
            <div className="modal-content preview-modal-content">
              {/* Simulator Control Toolbar */}
              <div className="simulator-toolbar">
                <div className="simulator-label">
                  <Smartphone size={16} className="text-emerald" />
                  <span>Simulator</span>
                </div>
                <div className="simulator-controls-right">
                  {/* Device Selector */}
                  <div className="segmented-control" role="group" aria-label="Device selection">
                    <button
                      type="button"
                      className={`segment-btn ${simulatorDevice === 'android' ? 'active' : ''}`}
                      onClick={() => setSimulatorDevice('android')}
                    >
                      Android
                    </button>
                    <button
                      type="button"
                      className={`segment-btn ${simulatorDevice === 'ios' ? 'active' : ''}`}
                      onClick={() => setSimulatorDevice('ios')}
                    >
                      iOS
                    </button>
                  </div>

                  {/* Content Mode Selector */}
                  <div className="segmented-control" role="group" aria-label="Content mode">
                    <button
                      type="button"
                      className={`segment-btn ${simulatorMode === 'sample' ? 'active' : ''}`}
                      onClick={() => setSimulatorMode('sample')}
                    >
                      Sample
                    </button>
                    <button
                      type="button"
                      className={`segment-btn ${simulatorMode === 'raw' ? 'active' : ''}`}
                      onClick={() => setSimulatorMode('raw')}
                    >
                      Raw
                    </button>
                  </div>

                  {/* Copy JSON Button */}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    title="Copy full template component JSON specification"
                    onClick={() => {
                      const rawPayload = {
                        name: selectedTemplate.name,
                        category: selectedTemplate.category,
                        language: selectedTemplate.language,
                        status: selectedTemplate.status,
                        providerTemplateId: selectedTemplate.providerTemplateId || undefined,
                        wabaId: selectedTemplate.wabaId || undefined,
                        components: selectedTemplate.components,
                      };
                      navigator.clipboard.writeText(JSON.stringify(rawPayload, null, 2));
                      setCopiedPreviewJson(true);
                      setTimeout(() => setCopiedPreviewJson(false), 2000);
                    }}
                  >
                    {copiedPreviewJson ? <Check size={13} className="text-emerald" /> : <Copy size={13} />}
                    <span>{copiedPreviewJson ? 'Copied to Clipboard!' : 'Copy JSON'}</span>
                  </button>
                </div>
              </div>

              {/* WhatsApp Phone Simulator Viewport (rendered in both Sample and Raw modes) */}
              <div className="phone-simulator-viewport">
                <div className={`phone-simulator-device frame-${simulatorDevice}`}>
                    {/* Device Status Bar */}
                    {simulatorDevice === 'ios' ? (
                      <div className="phone-status-bar ios-status-bar">
                        <span className="phone-time">9:41</span>
                        <div className="ios-notch-pill" />
                        <div className="phone-status-icons">
                          <Signal size={12} />
                          <Wifi size={12} />
                          <Battery size={14} />
                        </div>
                      </div>
                    ) : (
                      <div className="phone-status-bar android-status-bar">
                        <span className="phone-time">9:41</span>
                        <div className="android-camera-dot" />
                        <div className="phone-status-icons">
                          <Wifi size={12} />
                          <Signal size={12} />
                          <Battery size={13} />
                        </div>
                      </div>
                    )}

                    {/* WhatsApp Conversation Header */}
                    <div className="wa-phone-header">
                      <div className="wa-header-left">
                        <ArrowLeft size={17} className="wa-back-icon" />
                        <div className="wa-avatar-circle">
                          <span>O</span>
                        </div>
                        <div className="wa-contact-details">
                          <div className="wa-contact-name-row">
                            <span className="wa-business-title">Oxiro Business</span>
                            <CheckCircle2 size={12} className="wa-verified-tick" />
                          </div>
                          <span className="wa-business-status">Official Business Account</span>
                        </div>
                      </div>
                      <div className="wa-header-right">
                        <Video size={16} />
                        <Phone size={15} />
                        <MoreVertical size={16} />
                      </div>
                    </div>

                    {/* WhatsApp Chat Canvas */}
                    <div className="wa-chat-canvas">
                      <div className="preview-label" style={{ display: 'none' }}>
                        <Smartphone size={15} />
                        <span>WhatsApp Message Preview</span>
                      </div>
                      <div className="wa-chat-date-pill">
                        <span>TODAY</span>
                      </div>

                      {/* WhatsApp Outgoing Message Bubble */}
                      <div className="wa-bubble">
                        {selectedTemplate.components?.map((comp, idx) => {
                          if (comp.type === 'HEADER') {
                            return (
                              <div key={idx} className="wa-header">
                                {comp.format === 'TEXT' ? (
                                  <strong>
                                    {simulatorMode === 'sample'
                                      ? renderSampleBodyText(selectedTemplate, comp.text)
                                      : renderRawBodyText(comp.text)}
                                  </strong>
                                ) : comp.format === 'IMAGE' ? (
                                  selectedTemplate.mediaAssetId ? (
                                    <AuthenticatedMediaPreview
                                      assetId={selectedTemplate.mediaAssetId}
                                      format="IMAGE"
                                      alt="Header attachment"
                                      testId="drawer-image-preview"
                                    />
                                  ) : (
                                    <div
                                      className="wa-media-header wa-image-header"
                                      style={{
                                        borderRadius: '6px',
                                        overflow: 'hidden',
                                        marginBottom: '0.4rem',
                                        background: '#334155',
                                        minHeight: '100px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        color: '#cbd5e1',
                                      }}
                                      data-testid="preview-image-header"
                                    >
                                      <Layers size={22} style={{ color: '#10b981', marginBottom: 4 }} />
                                      <span style={{ fontSize: '0.75rem', fontWeight: 600 }}>[Image Header]</span>
                                    </div>
                                  )
                                ) : comp.format === 'VIDEO' ? (
                                  selectedTemplate.mediaAssetId ? (
                                    <AuthenticatedMediaPreview
                                      assetId={selectedTemplate.mediaAssetId}
                                      format="VIDEO"
                                      alt="Header attachment"
                                      testId="drawer-video-preview"
                                    />
                                  ) : (
                                    <div className="wa-media-header">
                                      <Video size={18} />
                                      <span>[VIDEO Attachment]</span>
                                    </div>
                                  )
                                ) : comp.format === 'DOCUMENT' ? (
                                  <AuthenticatedMediaPreview
                                    assetId={selectedTemplate.mediaAssetId}
                                    format="DOCUMENT"
                                    docFilename={selectedTemplate.mediaAsset?.originalFilename}
                                    docSizeBytes={selectedTemplate.mediaAsset?.sizeBytes}
                                    testId="drawer-document-preview"
                                  />
                                ) : (
                                  <div className="wa-media-header">
                                    <Layers size={18} />
                                    <span>[{comp.format} Attachment]</span>
                                  </div>
                                )}
                              </div>
                            );
                          }
                          if (comp.type === 'BODY') {
                            return (
                              <div key={idx} className="wa-body">
                                {simulatorMode === 'sample'
                                  ? renderSampleBodyText(selectedTemplate, comp.text)
                                  : renderRawBodyText(comp.text)}
                              </div>
                            );
                          }
                          if (comp.type === 'LIMITED_TIME_OFFER') {
                            return (
                              <div
                                key={idx}
                                className="wa-limited-time-offer"
                                data-testid="preview-limited-offer"
                                style={{
                                  margin: '0.4rem 0',
                                  padding: '0.5rem 0.6rem',
                                  borderRadius: '6px',
                                  background: 'rgba(245, 158, 11, 0.15)',
                                  border: '1px solid rgba(245, 158, 11, 0.4)',
                                  color: '#fbbf24',
                                  fontSize: '0.78rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '0.35rem',
                                }}
                              >
                                <Sparkles size={14} />
                                <span>{comp.limited_time_offer?.text || 'Limited Time Offer'}</span>
                              </div>
                            );
                          }
                          if (comp.type === 'CAROUSEL' && comp.cards) {
                            return (
                              <div
                                key={idx}
                                className="wa-carousel-container"
                                data-testid="preview-carousel-container"
                                style={{
                                  display: 'flex',
                                  gap: '0.5rem',
                                  overflowX: 'auto',
                                  padding: '0.5rem 0',
                                }}
                              >
                                {comp.cards.map((card, cIdx) => {
                                  const cardHeader = card.components?.find((c: any) => c.type === 'HEADER');
                                  const cardBody = card.components?.find((c: any) => c.type === 'BODY');
                                  const cardButtons = card.components?.find((c: any) => c.type === 'BUTTONS');
                                  const defCard = selectedTemplate.defaults?.carouselCards?.find((c: any) => c.cardIndex === cIdx);

                                  // 1. Resolve media asset ID across card, header component, and defaults
                                  let cardAssetId: string | undefined =
                                    (card as any).mediaAssetId ||
                                    (cardHeader as any)?.mediaAssetId ||
                                    defCard?.headerMedia?.mediaAssetId ||
                                    undefined;

                                  // 2. Resolve media URL across card, header component, examples, and defaults
                                  let cardMediaUrl: string | undefined =
                                    (card as any).mediaUrl ||
                                    (cardHeader as any)?.mediaUrl ||
                                    (cardHeader as any)?.url ||
                                    (cardHeader as any)?.link ||
                                    (card as any)?.headerImage?.link ||
                                    (card as any)?.headerImage?.url ||
                                    defCard?.headerMedia?.url ||
                                    defCard?.mediaUrl ||
                                    (cardHeader as any)?.example?.header_handle?.[0] ||
                                    (cardHeader as any)?.example?.header_url ||
                                    undefined;

                                  // 3. Extract GridFS assetId if present in URL
                                  if (!cardAssetId && cardMediaUrl) {
                                    const match = cardMediaUrl.match(/\/api\/templates\/media\/([0-9a-fA-F]{24})/);
                                    if (match) cardAssetId = match[1];
                                  }

                                  // 4. If cardAssetId is actually a web URL, treat as URL
                                  if (
                                    cardAssetId &&
                                    (cardAssetId.startsWith('http://') ||
                                      cardAssetId.startsWith('https://') ||
                                      cardAssetId.startsWith('blob:') ||
                                      cardAssetId.startsWith('data:'))
                                  ) {
                                    if (!cardMediaUrl) cardMediaUrl = cardAssetId;
                                    cardAssetId = undefined;
                                  }

                                  const cardHeaderFormat: 'IMAGE' | 'VIDEO' | 'DOCUMENT' =
                                    (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(
                                      String(cardHeader?.format || '').toUpperCase()
                                    )
                                      ? String(cardHeader?.format).toUpperCase()
                                      : 'IMAGE') as 'IMAGE' | 'VIDEO' | 'DOCUMENT';
                                  return (
                                    <div
                                      key={cIdx}
                                      className="wa-carousel-card"
                                      data-testid={`preview-carousel-card-${cIdx}`}
                                      style={{
                                        minWidth: '150px',
                                        maxWidth: '160px',
                                        borderRadius: '8px',
                                        border: '1px solid #334155',
                                        background: '#0f172a',
                                        overflow: 'hidden',
                                        fontSize: '0.75rem',
                                        display: 'flex',
                                        flexDirection: 'column',
                                      }}
                                    >
                                      {/* Card header image area: render real image when assetId or mediaUrl is available */}
                                      <div
                                        style={{
                                          height: '80px',
                                          background: '#1e293b',
                                          overflow: 'hidden',
                                          borderBottom: '1px solid #334155',
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'center',
                                          flexShrink: 0,
                                        }}
                                        data-testid={`preview-carousel-card-${cIdx}-media`}
                                      >
                                        {cardAssetId || cardMediaUrl ? (
                                          <AuthenticatedMediaPreview
                                            assetId={cardAssetId}
                                            fallbackUrl={cardMediaUrl}
                                            format={cardHeaderFormat}
                                            alt={`Card ${cIdx + 1} media`}
                                            testId={`carousel-card-${cIdx}-media`}
                                            className="carousel-sim-card-img"
                                          />
                                        ) : (
                                          /* No stored asset or URL — show placeholder */
                                          <div
                                            style={{
                                              display: 'flex',
                                              flexDirection: 'column',
                                              alignItems: 'center',
                                              justifyContent: 'center',
                                              color: '#94a3b8',
                                              width: '100%',
                                              height: '100%',
                                            }}
                                          >
                                            <Layers size={16} style={{ color: '#3b82f6', marginBottom: 2 }} />
                                            <span style={{ fontSize: '0.65rem' }}>Card #{cIdx + 1} {cardHeader?.format || 'IMAGE'}</span>
                                          </div>
                                        )}
                                      </div>
                                      {cardBody && (
                                        <div style={{ padding: '0.35rem 0.45rem', color: '#e2e8f0', flex: 1 }}>
                                          {simulatorMode === 'sample'
                                            ? renderSampleBodyText(selectedTemplate, cardBody.text)
                                            : renderRawBodyText(cardBody.text)}
                                        </div>
                                      )}
                                      {cardButtons?.buttons && (
                                        <div style={{ borderTop: '1px solid #334155' }}>
                                          {cardButtons.buttons.map((cBtn: any, cbIdx: number) => {
                                            const cPhone = cBtn.phone_number || cBtn.phoneNumber;
                                            return (
                                              <div
                                                key={cbIdx}
                                                style={{
                                                  padding: '0.3rem 0.45rem',
                                                  textAlign: 'center',
                                                  color: '#38bdf8',
                                                  fontWeight: 600,
                                                  fontSize: '0.7rem',
                                                  display: 'flex',
                                                  alignItems: 'center',
                                                  justifyContent: 'center',
                                                  gap: '0.25rem',
                                                  borderBottom: cbIdx < ((cardButtons.buttons?.length ?? 0) - 1) ? '1px solid #334155' : 'none',
                                                }}
                                              >
                                                {cBtn.type === 'URL' && <ExternalLink size={11} />}
                                                {cBtn.type === 'PHONE_NUMBER' && <Phone size={11} />}
                                                {cBtn.type === 'QUICK_REPLY' && <Reply size={11} />}
                                                <span>{cBtn.text}</span>
                                                {cBtn.type === 'PHONE_NUMBER' && cPhone && (
                                                  <span className="wa-btn-meta">({cPhone})</span>
                                                )}
                                              </div>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          }
                          if (comp.type === 'FOOTER') {
                            return (
                              <div key={idx} className="wa-footer">
                                {comp.text}
                              </div>
                            );
                          }
                          if (comp.type === 'BUTTONS' && comp.buttons) {
                            return (
                              <div key={idx} className="wa-buttons-container">
                                {comp.buttons.map((btn, bIdx) => {
                                  const phone = (btn as any).phone_number || (btn as any).phoneNumber;
                                  return (
                                    <div key={bIdx} className="wa-button-pill">
                                      {btn.type === 'URL' && <ExternalLink size={12} />}
                                      {btn.type === 'PHONE_NUMBER' && <Phone size={12} />}
                                      {btn.type === 'QUICK_REPLY' && <Reply size={12} />}
                                      <span>{btn.text}</span>
                                      {btn.type === 'PHONE_NUMBER' && phone && (
                                        <span className="wa-btn-meta">({phone})</span>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          }
                          return null;
                        })}
                        <div className="wa-time-meta">
                          <span>12:00 PM</span>
                          <CheckCheck size={14} className="wa-read-icon" />
                        </div>
                      </div>
                    </div>

                    {/* Device Bottom Home Indicator */}
                    {simulatorDevice === 'ios' ? (
                      <div className="ios-bottom-bar">
                        <div className="ios-home-pill" />
                      </div>
                    ) : (
                      <div className="android-bottom-bar">
                        <div className="android-nav-line" />
                      </div>
                    )}
                  </div>
                </div>

              {/* Status and Diagnostics */}
              <div className="template-diagnostics-card">
                <h4>Meta Cloud API Details</h4>
                <div className="diag-grid">
                  <div className="diag-item">
                    <span className="diag-label">Connected WABA ID:</span>
                    <span className="diag-value">
                      {selectedTemplate.wabaId ? (
                        <code>{selectedTemplate.wabaId}</code>
                      ) : (
                        'Not assigned'
                      )}
                    </span>
                  </div>
                  <div className="diag-item">
                    <span className="diag-label">Provider Template ID:</span>
                    <span className="diag-value">
                      {selectedTemplate.providerTemplateId ? (
                        <code>{selectedTemplate.providerTemplateId}</code>
                      ) : (
                        'Not registered with Meta (Local Draft)'
                      )}
                    </span>
                  </div>
                  <div className="diag-item">
                    <span className="diag-label">Category (Meta / Local):</span>
                    <span className="diag-value">
                      {selectedTemplate.providerCategory && selectedTemplate.providerCategory !== selectedTemplate.category
                        ? `${selectedTemplate.providerCategory} (Meta) / ${selectedTemplate.category} (Local)`
                        : selectedTemplate.category}
                    </span>
                  </div>
                  <div className="diag-item">
                    <span className="diag-label">Variables:</span>
                    <span className="diag-value">{selectedTemplate.variableCount || 0}</span>
                  </div>
                  <div className="diag-item">
                    <span className="diag-label">Created At:</span>
                    <span className="diag-value">
                      {new Date(selectedTemplate.createdAt).toLocaleString()}
                    </span>
                  </div>
                  {selectedTemplate.lastSyncedAt && (
                    <div className="diag-item">
                      <span className="diag-label">Last Synced:</span>
                      <span className="diag-value">
                        {new Date(selectedTemplate.lastSyncedAt).toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>

                {selectedTemplate.wabaId && (
                  <div
                    className="meta-waba-association-hint"
                    style={{
                      marginTop: '0.75rem',
                      padding: '0.6rem 0.8rem',
                      background: 'var(--bg-tertiary, #182032)',
                      borderRadius: '6px',
                      fontSize: '0.75rem',
                      color: 'var(--text-secondary, #94a3b8)',
                      borderLeft: '3px solid #10b981',
                      lineHeight: '1.4',
                    }}
                  >
                    <strong style={{ color: '#34d399' }}>Meta WhatsApp Manager Verification:</strong>
                    <div style={{ marginTop: '0.2rem' }}>
                      This template is managed under WhatsApp Business Account (WABA) <code>{selectedTemplate.wabaId}</code>.
                      To see it in Meta WhatsApp Manager, ensure account <strong>{selectedTemplate.wabaId}</strong> is selected and clear the Status filter (or select <em>"In Review" / "Pending"</em>).
                    </div>
                  </div>
                )}

                {/* Collapsible Components JSON Specification */}
                <details className="meta-json-details" style={{ marginTop: '0.75rem' }}>
                  <summary className="meta-json-summary" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.4rem', color: '#0284c7', fontSize: '0.8rem', fontWeight: 600 }}>
                    <Code2 size={13} />
                    <span>Components JSON Specification</span>
                  </summary>
                  <pre className="json-code-block" style={{ marginTop: '0.5rem', maxHeight: '200px' }}>
                    {JSON.stringify(
                      {
                        name: selectedTemplate.name,
                        category: selectedTemplate.category,
                        language: selectedTemplate.language,
                        status: selectedTemplate.status,
                        providerTemplateId: selectedTemplate.providerTemplateId || undefined,
                        wabaId: selectedTemplate.wabaId || undefined,
                        components: selectedTemplate.components,
                      },
                      null,
                      2
                    )}
                  </pre>
                </details>

                {/* Template Sending Defaults & Variables Manager */}
                <div
                  className="template-defaults-manager-panel"
                  style={{
                    marginTop: '1rem',
                    padding: '0.85rem',
                    background: 'var(--bg-tertiary, #182032)',
                    borderRadius: '8px',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                  data-testid="template-defaults-panel"
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.6rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <FileText size={15} style={{ color: 'var(--accent-emerald, #10b981)' }} />
                      <strong style={{ fontSize: '0.85rem', color: '#f8fafc' }}>Sending Defaults &amp; Media</strong>
                    </div>
                    {selectedTemplate.defaults?.updatedAt && (
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted, #64748b)' }}>
                        Last saved: {new Date(selectedTemplate.defaults.updatedAt).toLocaleDateString()}
                      </span>
                    )}
                  </div>

                  <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary, #94a3b8)', margin: '0 0 0.75rem 0', lineHeight: 1.4 }}>
                    Configure the default values and header media automatically used in Team Inbox, Campaigns, and APIs.
                  </p>

                  {defaultsSuccess && (
                    <div style={{ padding: '0.4rem 0.6rem', marginBottom: '0.75rem', borderRadius: 4, background: 'rgba(16, 185, 129, 0.1)', border: '1px solid #10b981', color: '#34d399', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <Check size={14} />
                      <span>{defaultsSuccess}</span>
                    </div>
                  )}

                  {defaultsError && (
                    <div style={{ padding: '0.4rem 0.6rem', marginBottom: '0.75rem', borderRadius: 4, background: 'rgba(239, 68, 68, 0.1)', border: '1px solid #ef4444', color: '#f87171', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <AlertCircle size={14} />
                      <span>{defaultsError}</span>
                    </div>
                  )}

                  {/* Header Media Default */}
                  {(() => {
                    const hComp = selectedTemplate.components?.find((c) => c.type === 'HEADER');
                    const hFormat = hComp?.format ? String(hComp.format).toUpperCase() : null;
                    const isMedia = hFormat === 'IMAGE' || hFormat === 'VIDEO' || hFormat === 'DOCUMENT';
                    if (!isMedia) return null;

                    const curMedia = editingDefaults.headerMedia;
                    return (
                      <div style={{ marginBottom: '0.85rem', padding: '0.6rem', background: 'rgba(0,0,0,0.2)', borderRadius: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                          <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0' }}>
                            Default {hFormat} Header
                          </span>
                          {curMedia && (
                            <button
                              type="button"
                              onClick={() => setEditingDefaults((prev) => ({ ...prev, headerMedia: undefined }))}
                              style={{ background: 'transparent', border: 'none', color: '#f87171', fontSize: '0.7rem', cursor: 'pointer' }}
                            >
                              Remove
                            </button>
                          )}
                        </div>

                        {curMedia ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                            {hFormat === 'IMAGE' && (curMedia.url || curMedia.mediaAssetId) && (
                              <img
                                src={curMedia.url || `/api/templates/media/${curMedia.mediaAssetId}`}
                                alt="Default Media"
                                style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 4, border: '1px solid rgba(255,255,255,0.1)' }}
                              />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: '0.75rem', color: '#f1f5f9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {curMedia.originalFilename || 'Saved default media'}
                              </div>
                              {curMedia.sizeBytes && (
                                <div style={{ fontSize: '0.65rem', color: '#64748b' }}>
                                  {(curMedia.sizeBytes / 1024).toFixed(1)} KB
                                </div>
                              )}
                            </div>
                            <label
                              style={{
                                fontSize: '0.7rem',
                                padding: '0.25rem 0.5rem',
                                borderRadius: 4,
                                background: 'rgba(255,255,255,0.06)',
                                border: '1px solid rgba(255,255,255,0.12)',
                                color: '#e2e8f0',
                                cursor: uploadingDefaultsMedia ? 'not-allowed' : 'pointer',
                              }}
                            >
                              {uploadingDefaultsMedia ? 'Uploading...' : 'Replace'}
                              <input
                                type="file"
                                style={{ display: 'none' }}
                                disabled={uploadingDefaultsMedia}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) handleDefaultsMediaUpload(file);
                                }}
                              />
                            </label>
                          </div>
                        ) : (
                          <div>
                            <label
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.35rem',
                                fontSize: '0.75rem',
                                padding: '0.3rem 0.6rem',
                                borderRadius: 4,
                                background: 'rgba(16, 185, 129, 0.1)',
                                border: '1px solid rgba(16, 185, 129, 0.3)',
                                color: '#34d399',
                                cursor: uploadingDefaultsMedia ? 'not-allowed' : 'pointer',
                              }}
                            >
                              <Upload size={13} />
                              <span>{uploadingDefaultsMedia ? 'Uploading...' : `Upload Default ${hFormat}`}</span>
                              <input
                                type="file"
                                style={{ display: 'none' }}
                                disabled={uploadingDefaultsMedia}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (file) handleDefaultsMediaUpload(file);
                                }}
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Carousel Card Defaults */}
                  {(() => {
                    const cComp = selectedTemplate.components?.find((c) => c.type === 'CAROUSEL');
                    const cards = (cComp as any)?.cards || [];
                    if (cards.length === 0) return null;

                    return (
                      <div style={{ marginBottom: '0.85rem' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0', display: 'block', marginBottom: '0.4rem' }}>
                          Carousel Card Default Media ({cards.length} cards):
                        </span>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                          {cards.map((_card: any, cIdx: number) => {
                            const defCard = editingDefaults.carouselCards?.find((c) => c.cardIndex === cIdx);
                            const cardMedia = defCard?.headerMedia;
                            return (
                              <div
                                key={cIdx}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '0.5rem',
                                  padding: '0.4rem 0.5rem',
                                  background: 'rgba(0,0,0,0.2)',
                                  borderRadius: 4,
                                }}
                              >
                                <span style={{ fontSize: '0.7rem', color: '#94a3b8', minWidth: 45 }}>Card #{cIdx + 1}:</span>
                                {cardMedia?.url || cardMedia?.mediaAssetId ? (
                                  <img
                                    src={cardMedia.url || `/api/templates/media/${cardMedia.mediaAssetId}`}
                                    alt={`Card ${cIdx + 1}`}
                                    style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 3 }}
                                  />
                                ) : (
                                  <span style={{ fontSize: '0.7rem', color: '#64748b' }}>No image set</span>
                                )}
                                <label
                                  style={{
                                    marginLeft: 'auto',
                                    fontSize: '0.65rem',
                                    padding: '0.2rem 0.4rem',
                                    borderRadius: 3,
                                    background: 'rgba(255,255,255,0.06)',
                                    border: '1px solid rgba(255,255,255,0.12)',
                                    color: '#e2e8f0',
                                    cursor: uploadingDefaultsMedia ? 'not-allowed' : 'pointer',
                                  }}
                                >
                                  {cardMedia ? 'Replace' : 'Upload'}
                                  <input
                                    type="file"
                                    accept="image/*"
                                    style={{ display: 'none' }}
                                    disabled={uploadingDefaultsMedia}
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      if (file) handleCardDefaultsMediaUpload(cIdx, file);
                                    }}
                                  />
                                </label>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Body Variable Defaults */}
                  {(selectedTemplate.variableCount || 0) > 0 && (
                    <div style={{ marginBottom: '0.75rem' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#e2e8f0', display: 'block', marginBottom: '0.4rem' }}>
                        Default Variable Values ({selectedTemplate.variableCount}):
                      </span>
                      {Array.from({ length: selectedTemplate.variableCount || 0 }).map((_, idx) => {
                        const key = String(idx + 1);
                        return (
                          <div key={key} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.35rem' }}>
                            <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--accent-emerald, #10b981)', minWidth: 40 }}>
                              &#123;&#123;{key}&#125;&#125;:
                            </span>
                            <input
                              type="text"
                              style={{
                                flex: 1,
                                fontSize: '0.8rem',
                                padding: '0.3rem 0.5rem',
                                background: 'rgba(0,0,0,0.3)',
                                border: '1px solid rgba(255,255,255,0.12)',
                                borderRadius: 4,
                                color: '#f8fafc',
                              }}
                              placeholder={`Default value for {{${key}}}`}
                              value={editingDefaults.variables[key] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setEditingDefaults((prev) => ({
                                  ...prev,
                                  variables: { ...prev.variables, [key]: val },
                                }));
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.75rem' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleSaveDefaults}
                      disabled={savingDefaults}
                      style={{ fontSize: '0.75rem', padding: '0.35rem 0.75rem' }}
                    >
                      {savingDefaults ? 'Saving...' : 'Save Sending Defaults'}
                    </button>
                  </div>
                </div>

                {statusDetails && (
                  <div className="live-status-box">
                    <div className="status-box-header">
                      <Info size={14} /> Live Status from Meta:
                    </div>
                    <pre>{JSON.stringify(statusDetails, null, 2)}</pre>
                  </div>
                )}

                <div className="diag-actions">
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleCheckStatus(selectedTemplate._id)}
                    disabled={checkingStatus}
                  >
                    <RefreshCw size={14} className={checkingStatus ? 'animate-spin' : ''} />
                    <span>Check Live Status</span>
                  </button>

                  {(selectedTemplate.status === 'DRAFT' || selectedTemplate.status === 'REJECTED') && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => openEditDraft(selectedTemplate)}
                      title="Resume editing draft"
                    >
                      <Pencil size={14} />
                      <span>Edit Draft</span>
                    </button>
                  )}

                  {selectedTemplate.status === 'DRAFT' && (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => handleSubmitDraft(selectedTemplate._id)}
                      disabled={submitting || !isAdmin}
                      title={!isAdmin ? 'Admin role required to submit templates to Meta' : 'Submit template for Meta review'}
                    >
                      <Send size={14} />
                      <span>{submitting ? 'Submitting...' : 'Submit to Meta for Review'}</span>
                    </button>
                  )}

                  {isAdmin && (
                    <button
                      className="btn btn-danger-outline btn-sm"
                      onClick={() => {
                        setDeletingTemplate(selectedTemplate);
                        setConfirmMetaDeletion(false);
                        setDeleteError(null);
                      }}
                      title={
                        selectedTemplate.providerTemplateId || selectedTemplate.status !== 'DRAFT'
                          ? 'Delete from Meta'
                          : 'Delete Local Draft'
                      }
                    >
                      <Trash2 size={14} />
                      <span>Delete Template</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 9. Dedicated Wababa-Inspired WhatsApp Template Creation Workspace */}
      {showBuilder && (
        <div
          className="wababa-creation-workspace"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1050,
            overflowY: 'auto',
            background: 'var(--wababa-bg, #0a0d14)',
          }}
        >
          {/* Top Sticky Toolbar */}
          <div className="workspace-top-toolbar">
            <div className="toolbar-left-group">
              <button
                type="button"
                className="btn-workspace-back"
                onClick={() => {
                  if (isDirty) {
                    setShowDiscardConfirm(true);
                  } else {
                    setShowBuilder(false);
                    resetBuilder();
                  }
                }}
                title="Back to Templates catalog"
              >
                <ArrowLeft size={15} />
                <span>Back to Templates</span>
              </button>
              <div className="toolbar-divider" />
              <div className="toolbar-title-wrap">
                <h2 className="toolbar-title">
                  {editingTemplateId ? 'Edit WhatsApp Template Draft' : 'Create WhatsApp Template'}
                </h2>
                <span className="toolbar-badge badge-draft">
                  {editingTemplateId ? 'DRAFT' : 'DRAFT'}
                </span>
                <span className="toolbar-meta-pill" title={builderName || 'untitled_template'}>
                  {builderName || 'untitled_template'}
                </span>
                <span className="toolbar-lang-tag">{builderLanguage}</span>
              </div>
            </div>

            <div className="toolbar-center-group">
              <button
                type="button"
                className="btn-ai-sparkle"
                onClick={() => setShowAiModal(true)}
                title="Generate template with AI Assistant"
              >
                <Sparkles size={14} />
                <span>AI Generate</span>
              </button>
              <button
                type="button"
                className="btn-meta-manager"
                onClick={() => setShowManagerModal(true)}
                title="View in Meta WhatsApp Manager and Review Guidelines"
              >
                <ExternalLink size={14} />
                <span>WhatsApp Manager View</span>
              </button>
            </div>

            <div className="toolbar-right-group">
              <div
                className={`workspace-save-indicator ${isDirty ? 'dirty' : 'saved'}`}
                title={isDirty ? 'Unsaved edits detected' : 'All changes saved locally'}
              >
                <span className="save-dot" />
                <span>{isDirty ? 'Unsaved changes' : 'Draft saved'}</span>
              </div>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  if (isDirty) {
                    setShowDiscardConfirm(true);
                  } else {
                    setShowBuilder(false);
                    resetBuilder();
                  }
                }}
                disabled={submitting}
              >
                Discard
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleSaveDraft}
                disabled={submitting}
              >
                <FileText size={14} />
                <span>Save as Draft</span>
              </button>

              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowSubmitConfirm(true)}
                disabled={submitting || !isAdmin}
                title={!isAdmin ? 'Admin role required to submit templates to Meta' : 'Submit template for Meta review'}
              >
                <Send size={14} className={submitting ? 'animate-spin' : ''} />
                <span>{submitting ? 'Submitting to Meta...' : 'Submit for Meta Review'}</span>
              </button>
            </div>
          </div>

          {/* Two-Column Creation Workspace Body */}
          <div className="workspace-body-container">
            {/* Left Column: Scrollable Editor (63% width) */}
            <div className="workspace-editor-column">
              {/* Section 1: Template Details */}
              <div className="builder-section-card">
                <div className="builder-section-title">
                  <Tag size={16} color="#10b981" />
                  <span>Template Details</span>
                </div>

                {/* Category Selection Cards */}
                <div className="form-group">
                  <label className="form-label">Category *</label>
                  <div className="category-cards-grid">
                    <div
                      className={`category-select-card ${builderCategory === 'MARKETING' ? 'active' : ''}`}
                      onClick={() => handleCategoryChange('MARKETING')}
                    >
                      <div className="category-card-top">
                        <div className="category-card-icon">
                          <Megaphone size={18} />
                        </div>
                        {builderCategory === 'MARKETING' && (
                          <div className="category-card-check">
                            <Check size={12} />
                          </div>
                        )}
                      </div>
                      <h4 className="category-card-title">Marketing</h4>
                      <p className="category-card-desc">
                        Promotions, discounts, product launches, announcements and other permitted marketing use cases.
                      </p>
                    </div>

                    <div
                      className={`category-select-card ${builderCategory === 'UTILITY' ? 'active' : ''}`}
                      onClick={() => handleCategoryChange('UTILITY')}
                    >
                      <div className="category-card-top">
                        <div className="category-card-icon">
                          <ShoppingBag size={18} />
                        </div>
                        {builderCategory === 'UTILITY' && (
                          <div className="category-card-check">
                            <Check size={12} />
                          </div>
                        )}
                      </div>
                      <h4 className="category-card-title">Utility</h4>
                      <p className="category-card-desc">
                        Transactional updates related to user activity, orders, deliveries and account events.
                      </p>
                    </div>

                    <div
                      className={`category-select-card ${builderCategory === 'AUTHENTICATION' ? 'active' : ''}`}
                      onClick={() => handleCategoryChange('AUTHENTICATION')}
                    >
                      <div className="category-card-top">
                        <div className="category-card-icon">
                          <ShieldCheck size={18} />
                        </div>
                        {builderCategory === 'AUTHENTICATION' && (
                          <div className="category-card-check">
                            <Check size={12} />
                          </div>
                        )}
                      </div>
                      <h4 className="category-card-title">Authentication</h4>
                      <p className="category-card-desc">
                        Verification codes and authentication use cases supported by Meta.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Template Subtype (Marketing & Utility only) */}
                {builderCategory !== 'AUTHENTICATION' && (
                  <div className="form-group">
                    <label className="form-label">Template Subtype</label>
                    <div className="subtype-pills-row">
                      {(builderCategory === 'MARKETING'
                        ? (['DEFAULT', 'CATALOGUE', 'FLOWS', 'RECEIPT', 'CALL_CONSENT'] as const)
                        : (['DEFAULT', 'FLOWS', 'RECEIPT', 'CALL_CONSENT'] as const)
                      ).map((st) => (
                        <button
                          key={st}
                          type="button"
                          className={`subtype-pill ${builderSubtype === st ? 'active' : ''}`}
                          onClick={() => {
                            setBuilderSubtype(st);
                            setIsDirty(true);
                          }}
                        >
                          {st === 'DEFAULT' && 'Default'}
                          {st === 'CATALOGUE' && 'Catalogue'}
                          {st === 'FLOWS' && 'Flows'}
                          {st === 'RECEIPT' && 'Receipt'}
                          {st === 'CALL_CONSENT' && 'Call Consent'}
                        </button>
                      ))}
                    </div>

                    {builderSubtype === 'CATALOGUE' && (
                      <div className="subtype-info-banner">
                        <Info size={14} />
                        <span>
                          Catalogue templates connect to your Meta Commerce Manager catalog. Ensure your catalog is linked in WhatsApp Settings.
                        </span>
                      </div>
                    )}
                    {builderSubtype === 'FLOWS' && (
                      <div className="subtype-info-banner">
                        <Info size={14} />
                        <span>
                          WhatsApp Flows templates require registered Meta Flow IDs configured under Interactive Experiences.
                        </span>
                      </div>
                    )}
                    {builderSubtype === 'RECEIPT' && (
                      <div className="subtype-info-banner">
                        <Info size={14} />
                        <span>
                          Receipt templates format order summary parameters, tax, and total values for utility notifications.
                        </span>
                      </div>
                    )}
                    {builderSubtype === 'CALL_CONSENT' && (
                      <div className="subtype-info-banner">
                        <Info size={14} />
                        <span>
                          Call Consent templates require WhatsApp Cloud Calling API authorization enabled on your Meta account.
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Authentication Configuration (Authentication Category only) */}
                {builderCategory === 'AUTHENTICATION' && (
                  <div className="form-group auth-config-container" style={{ marginTop: '0.75rem' }}>
                    <div className="auth-badge-notice">
                      <ShieldCheck size={16} />
                      <span>
                        Authentication templates deliver one-time verification passcodes (OTP). Headers and footers are omitted, and content is strictly evaluated by Meta.
                      </span>
                    </div>

                    {/* OTP Delivery Type */}
                    <div className="form-group">
                      <label className="form-label">Code Delivery Method</label>
                      <div className="subtype-pills-row">
                        <button
                          type="button"
                          className={`subtype-pill ${authOtpType === 'COPY_CODE' ? 'active' : ''}`}
                          onClick={() => {
                            setAuthOtpType('COPY_CODE');
                            setIsDirty(true);
                          }}
                        >
                          Copy Code Button
                        </button>
                        <button
                          type="button"
                          className={`subtype-pill ${authOtpType === 'ONE_TAP' ? 'active' : ''}`}
                          onClick={() => {
                            setAuthOtpType('ONE_TAP');
                            setIsDirty(true);
                          }}
                        >
                          One-Tap Autofill
                        </button>
                      </div>
                    </div>

                    {/* Expiration Minutes */}
                    <div className="form-group">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <label className="form-label">Code Expiration Time (Minutes)</label>
                        <span style={{ fontSize: '0.74rem', color: '#10b981' }}>
                          {authCodeExpirationMinutes ? `${authCodeExpirationMinutes} minutes` : 'No expiration set'}
                        </span>
                      </div>
                      <div className="auth-expiry-pills">
                        {[5, 10, 15, 30, 60].map((mins) => (
                          <button
                            key={mins}
                            type="button"
                            className={`auth-expiry-pill ${authCodeExpirationMinutes === mins ? 'active' : ''}`}
                            onClick={() => handleUpdateAuthExpiry(mins)}
                          >
                            {mins} min
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Security Recommendation Checkbox */}
                    <div className="form-group">
                      <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem', cursor: 'pointer', color: '#e2e8f0' }}>
                        <input
                          type="checkbox"
                          checked={authAddSecurityRecommendation}
                          onChange={(e) => handleUpdateAuthSecurity(e.target.checked)}
                        />
                        <span>Add security recommendation ("For your security, do not share this code.")</span>
                      </label>
                    </div>

                    {/* Sample Code & Button Text Row */}
                    <div className="form-row">
                      <div className="form-group flex-1">
                        <label className="form-label">Verification Code Sample *</label>
                        <input
                          type="text"
                          maxLength={10}
                          value={authCodeSample}
                          onChange={(e) => handleUpdateAuthCodeSample(e.target.value)}
                          placeholder="e.g. 104928"
                          className="text-input"
                        />
                        <small className="form-hint">Used for review preview and verification parameter testing.</small>
                      </div>
                      <div className="form-group flex-1">
                        <label className="form-label">Button Label *</label>
                        <input
                          type="text"
                          maxLength={25}
                          value={authButtonText}
                          onChange={(e) => handleUpdateAuthButtonText(e.target.value)}
                          placeholder="Copy Code"
                          className="text-input"
                        />
                        <small className="form-hint">Text displayed on the recipient's tap button (max 25 chars).</small>
                      </div>
                    </div>
                  </div>
                )}

                {/* Template Name & Language Row */}
                <div className="form-row">
                  <div className="form-group flex-1">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <label className="form-label">Template Name *</label>
                      <span className="char-count">{builderName.length} / 512</span>
                    </div>
                    <input
                      type="text"
                      placeholder="e.g. order_confirmation_v1"
                      value={builderName}
                      onChange={(e) => {
                        setBuilderName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'));
                        setIsDirty(true);
                        setValidationPassed(false);
                      }}
                      className="text-input"
                    />
                    <small className="form-hint">
                      Lowercase alphanumeric characters and underscores only. Immutably registered once approved by Meta.
                    </small>
                  </div>

                  <div className="form-group flex-1">
                    <label className="form-label">Language *</label>
                    <div className="lang-selector-wrap">
                      <button
                        type="button"
                        className="lang-trigger-btn"
                        onClick={() => setShowLangDropdown(!showLangDropdown)}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Globe size={14} color="#38bdf8" />
                          <span>
                            {META_LANGUAGES.find((l) => l.code === builderLanguage)?.name || builderLanguage} ({builderLanguage})
                          </span>
                        </span>
                        <ChevronDown size={14} />
                      </button>

                      {showLangDropdown && (
                        <div className="lang-popover-dropdown">
                          <input
                            type="text"
                            placeholder="Search language or code (e.g. Hindi, hi, en_US)..."
                            value={langSearch}
                            onChange={(e) => setLangSearch(e.target.value)}
                            className="lang-search-input"
                            autoFocus
                          />
                          <div className="lang-options-list">
                            {META_LANGUAGES.filter(
                              (l) =>
                                l.name.toLowerCase().includes(langSearch.toLowerCase()) ||
                                l.code.toLowerCase().includes(langSearch.toLowerCase())
                            ).map((lang) => (
                              <button
                                key={lang.code}
                                type="button"
                                className={`lang-option-item ${builderLanguage === lang.code ? 'selected' : ''}`}
                                onClick={() => {
                                  setBuilderLanguage(lang.code);
                                  setShowLangDropdown(false);
                                  setLangSearch('');
                                  setIsDirty(true);
                                }}
                              >
                                <span>{lang.name}</span>
                                <code style={{ fontSize: '0.72rem' }}>{lang.code}</code>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Section 2: Message Format (Marketing & Utility only) */}
              {builderCategory !== 'AUTHENTICATION' && (
                <div className="builder-section-card">
                  <div className="builder-section-title">
                    <Layers size={16} color="#10b981" />
                    <span>Message Format</span>
                  </div>

                  <div className="format-toggle-cards">
                    <div
                      className={`format-card ${messageFormat === 'STANDARD' ? 'active' : ''}`}
                      onClick={() => {
                        if (messageFormat === 'CAROUSEL') {
                          if (carouselCards.some((c) => c.bodyText && !c.bodyText.startsWith('Special Card Offer'))) {
                            setPendingFormat('STANDARD');
                            setShowFormatModal(true);
                          } else {
                            setMessageFormat('STANDARD');
                            setIsDirty(true);
                          }
                        }
                      }}
                    >
                      <div className="format-card-icon">
                        <FileText size={18} />
                      </div>
                      <div>
                        <h4 style={{ margin: 0, fontSize: '0.85rem', color: '#f8fafc', fontWeight: 600 }}>
                          Standard Message
                        </h4>
                        <p style={{ margin: '2px 0 0', fontSize: '0.74rem', color: '#94a3b8' }}>
                          Single WhatsApp template message with header, body, footer, and action buttons.
                        </p>
                      </div>
                    </div>

                    <div
                      className={`format-card ${messageFormat === 'CAROUSEL' ? 'active' : ''}`}
                      onClick={() => {
                        if (builderCategory !== 'MARKETING') {
                          setBuilderCategory('MARKETING');
                        }
                        if (messageFormat === 'STANDARD') {
                          if (hasHeader || hasFooter) {
                            setPendingFormat('CAROUSEL');
                            setShowFormatModal(true);
                          } else {
                            setMessageFormat('CAROUSEL');
                            setIsDirty(true);
                          }
                        }
                      }}
                    >
                      <div className="format-card-icon">
                        <Layers size={18} />
                      </div>
                      <div>
                        <h4 style={{ margin: 0, fontSize: '0.85rem', color: '#f8fafc', fontWeight: 600 }}>
                          Carousel Cards
                        </h4>
                        <p style={{ margin: '2px 0 0', fontSize: '0.74rem', color: '#94a3b8' }}>
                          Multi-card interactive horizontal carousel (2 to 10 cards) for products or recipes.
                        </p>
                      </div>
                    </div>
                  </div>

                  {messageFormat === 'CAROUSEL' && (
                    <div className="carousel-builder-container" style={{ marginTop: '1rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#f8fafc' }}>
                          Configure Carousel Cards ({carouselCards.length} / 10)
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={handleAddCarouselCard}
                          disabled={carouselCards.length >= 10}
                        >
                          <Plus size={12} />
                          <span>Add Card</span>
                        </button>
                      </div>

                      <div className="carousel-card-tabs">
                        {carouselCards.map((card, cIdx) => {
                          const isCardUploading = carouselUploadingIndex === cIdx;
                          const hasCardHandle = Boolean(
                            card.exampleHandle &&
                            !card.exampleHandle.startsWith('/api/') &&
                            !card.exampleHandle.startsWith('http') &&
                            !card.exampleHandle.startsWith('blob:')
                          );
                          const hasCardAsset = Boolean(card.mediaAssetId);
                          const hasCardError = Boolean(cardUploadErrors[cIdx]);

                          return (
                            <button
                              key={card.id}
                              type="button"
                              className={`carousel-tab-btn ${activeCardIndex === cIdx ? 'active' : ''}`}
                              onClick={() => setActiveCardIndex(cIdx)}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                            >
                              <span>Card {cIdx + 1}</span>
                              {isCardUploading ? (
                                <span className="spinner-border spinner-border-sm" style={{ width: 10, height: 10 }} />
                              ) : hasCardHandle ? (
                                <span title="Meta Sample Handle Ready"><CheckCircle2 size={12} color="#10b981" /></span>
                              ) : hasCardError ? (
                                <span title={`Card ${cIdx + 1} upload failed`}><AlertCircle size={12} color="#ef4444" /></span>
                              ) : hasCardAsset ? (
                                <span title="Asset Stored in MongoDB"><CheckCircle2 size={12} color="#38bdf8" /></span>
                              ) : (
                                <span title="Sample Image Missing"><AlertCircle size={12} color="#f59e0b" /></span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {carouselCards[activeCardIndex] && (
                        <div
                          style={{
                            background: 'var(--bg-tertiary, #182032)',
                            border: '1px solid rgba(255, 255, 255, 0.08)',
                            borderRadius: '8px',
                            padding: '1rem',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '0.85rem',
                            marginTop: '0.5rem',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#38bdf8' }}>
                              Card {activeCardIndex + 1} Settings
                            </span>
                            {carouselCards.length > 2 && (
                              <button
                                type="button"
                                className="btn btn-danger-outline btn-xs"
                                onClick={() => handleRemoveCarouselCard(activeCardIndex)}
                              >
                                <Trash2 size={12} />
                                <span>Remove Card</span>
                              </button>
                            )}
                          </div>

                          {/* Card Header Media */}
                          <div className="form-group">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '4px' }}>
                              <label className="form-label" style={{ marginBottom: 0 }}>
                                Card {activeCardIndex + 1} Header Media ({carouselCards[activeCardIndex].headerFormat || 'IMAGE'} Required)
                              </label>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                {carouselUploadingIndex === activeCardIndex ? (
                                  <span className="badge badge-warning" style={{ fontSize: '0.7rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <span className="spinner-border spinner-border-sm" style={{ width: 10, height: 10 }} /> Uploading...
                                  </span>
                                ) : carouselCards[activeCardIndex].exampleHandle && !carouselCards[activeCardIndex].exampleHandle?.startsWith('/api/') ? (
                                  <span className="badge badge-success" style={{ fontSize: '0.7rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <CheckCircle2 size={11} /> Meta Handle Ready
                                  </span>
                                ) : carouselCards[activeCardIndex].mediaAssetId ? (
                                  <span className="badge badge-info" style={{ fontSize: '0.7rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <CheckCircle2 size={11} /> Stored in MongoDB
                                  </span>
                                ) : (
                                  <span className="badge badge-secondary" style={{ fontSize: '0.7rem' }}>
                                    Sample Required
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="carousel-card-media-box">
                              {carouselCards[activeCardIndex].mediaPreviewUrl || carouselCards[activeCardIndex].mediaUrl ? (
                                <div className="carousel-card-thumb-container" style={{ textAlign: 'center', marginBottom: '0.5rem' }}>
                                  <div className="carousel-card-thumb-preview">
                                    <img
                                      src={carouselCards[activeCardIndex].mediaPreviewUrl || carouselCards[activeCardIndex].mediaUrl}
                                      alt={`Card ${activeCardIndex + 1}`}
                                      onError={(e) => {
                                        (e.target as HTMLElement).style.display = 'none';
                                      }}
                                    />
                                  </div>
                                  <div style={{ display: 'flex', justifyContent: 'center', gap: '6px', marginTop: '0.4rem' }}>
                                    {carouselCards[activeCardIndex].mediaAssetId && !carouselCards[activeCardIndex].exampleHandle && (
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-xs"
                                        style={{ fontSize: '0.75rem' }}
                                        onClick={() => handleRetryCardMetaUpload(activeCardIndex)}
                                        disabled={carouselUploadingIndex === activeCardIndex}
                                      >
                                        <RefreshCw size={11} style={{ marginRight: '4px' }} /> Upload to Meta
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-xs"
                                      onClick={() => handleRemoveCarouselCardMedia(activeCardIndex)}
                                      style={{ fontSize: '0.75rem' }}
                                    >
                                      <X size={12} style={{ marginRight: '4px' }} /> Remove Media
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div style={{ fontSize: '0.75rem', color: '#94a3b8', textAlign: 'center', padding: '0.5rem' }}>
                                  Upload a sample image or provide an image URL for this card:
                                </div>
                              )}

                              {cardUploadErrors[activeCardIndex] && (
                                <div style={{ background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.3)', padding: '6px 10px', borderRadius: '4px', margin: '4px 0', fontSize: '0.75rem', color: '#f87171', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                  <span>{cardUploadErrors[activeCardIndex]}</span>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-xs"
                                    onClick={() => handleRetryCardMetaUpload(activeCardIndex)}
                                  >
                                    <RefreshCw size={11} style={{ marginRight: '4px' }} /> Retry
                                  </button>
                                </div>
                              )}

                              <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.4rem', alignItems: 'center' }}>
                                <label
                                  className={`btn btn-secondary btn-sm ${carouselUploadingIndex === activeCardIndex ? 'disabled' : ''}`}
                                  style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem' }}
                                >
                                  {carouselUploadingIndex === activeCardIndex ? (
                                    <>
                                      <span className="spinner-border spinner-border-sm" role="status" aria-hidden="true" /> Uploading...
                                    </>
                                  ) : (
                                    <>
                                      <Upload size={13} /> {carouselCards[activeCardIndex].mediaAssetId || carouselCards[activeCardIndex].mediaUrl ? 'Replace Image' : 'Upload Image'}
                                    </>
                                  )}
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    style={{ display: 'none' }}
                                    disabled={carouselUploadingIndex === activeCardIndex}
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      if (file) {
                                        handleCarouselCardFileUpload(activeCardIndex, file);
                                      }
                                      e.target.value = '';
                                    }}
                                  />
                                </label>
                                <span style={{ fontSize: '0.75rem', color: '#64748b' }}>or enter URL:</span>
                              </div>

                              <input
                                type="url"
                                placeholder="https://example.com/images/card.jpg"
                                value={
                                  carouselCards[activeCardIndex].mediaUrl?.startsWith('blob:')
                                    ? ''
                                    : carouselCards[activeCardIndex].mediaUrl || ''
                                }
                                onChange={(e) =>
                                  handleUpdateCarouselCard(activeCardIndex, 'mediaUrl', e.target.value)
                                }
                                className="text-input"
                                style={{ fontSize: '0.78rem', marginTop: '0.4rem' }}
                              />
                            </div>
                          </div>

                          <div className="form-group">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <label className="form-label">Card Body Text *</label>
                              <span className="char-count">
                                {carouselCards[activeCardIndex].bodyText.length} / 160
                              </span>
                            </div>
                            <input
                              type="text"
                              maxLength={160}
                              placeholder="e.g. Fresh Seasonal Veggies & Roast Chicken"
                              value={carouselCards[activeCardIndex].bodyText}
                              onChange={(e) =>
                                handleUpdateCarouselCard(activeCardIndex, 'bodyText', e.target.value)
                              }
                              className="text-input"
                            />
                          </div>

                          {/* Card Action Buttons */}
                          <div className="form-group">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                              <label className="form-label">Card Buttons (Max 2)</label>
                              <div style={{ display: 'flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => handleAddCardButton(activeCardIndex, 'QUICK_REPLY')}
                                  disabled={(carouselCards[activeCardIndex].buttons?.length || 0) >= 2}
                                >
                                  + Quick Reply
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  onClick={() => handleAddCardButton(activeCardIndex, 'URL')}
                                  disabled={(carouselCards[activeCardIndex].buttons?.length || 0) >= 2}
                                >
                                  + URL
                                </button>
                              </div>
                            </div>

                            {(carouselCards[activeCardIndex].buttons || []).map((cBtn, cbIdx) => (
                              <div key={cbIdx} className="button-item-row" style={{ marginTop: 4 }}>
                                <div className="btn-type-tag">{cBtn.type}</div>
                                <input
                                  type="text"
                                  maxLength={25}
                                  placeholder="Button Label"
                                  value={cBtn.text}
                                  onChange={(e) => handleUpdateCardButton(activeCardIndex, cbIdx, 'text', e.target.value)}
                                  className="text-input btn-text-input"
                                />
                                {cBtn.type === 'URL' && (
                                  <input
                                    type="url"
                                    placeholder="https://example.com/item"
                                    value={cBtn.url || ''}
                                    onChange={(e) => handleUpdateCardButton(activeCardIndex, cbIdx, 'url', e.target.value)}
                                    className="text-input btn-target-input"
                                  />
                                )}
                                <button
                                  type="button"
                                  className="btn-remove-icon"
                                  onClick={() => handleRemoveCardButton(activeCardIndex, cbIdx)}
                                  title="Remove button"
                                >
                                  <X size={14} />
                                </button>
                              </div>
                            ))}

                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={handleSyncCarouselButtonsAcrossCards}
                              style={{ marginTop: 6 }}
                              title="Apply this card's button configuration to all carousel cards to guarantee Meta compliance"
                            >
                              <span>Sync Buttons to All Cards</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Section 3: Header Configuration (Standard Message, Non-Auth) */}
              {messageFormat === 'STANDARD' && builderCategory !== 'AUTHENTICATION' && (
                <div className="builder-section-card header-config-section">
                  <div className="section-header">
                    <div className="builder-section-title">
                      <Image size={16} color="#10b981" />
                      <span>Header (Optional)</span>
                    </div>
                    <p className="builder-section-desc">
                      Add a title or choose which type of media you'll use for this header.
                    </p>
                  </div>

                  {/* Wababa 6-Option Full-Width Segmented Control */}
                  <div
                    className="header-segmented-selector"
                    role="group"
                    aria-label="Header Type Selector"
                  >
                    {([
                      { key: 'NONE', label: 'None' },
                      { key: 'TEXT', label: 'Text' },
                      { key: 'IMAGE', label: 'Image' },
                      { key: 'VIDEO', label: 'Video' },
                      { key: 'DOCUMENT', label: 'Document' },
                      { key: 'LOCATION', label: 'Location' },
                    ] as const).map(({ key, label }) => {
                      const isSelected = (!hasHeader && key === 'NONE') || (hasHeader && headerFormat === key);
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={isSelected}
                          aria-label={label}
                          className={`header-segment-btn ${isSelected ? 'active' : ''}`}
                          onClick={() => handleHeaderFormatChange(key)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Conditional Header Configuration Fields */}
                  {hasHeader && headerFormat !== 'NONE' && (
                    <div className="header-conditional-content">
                      {/* B. Text Header */}
                      {headerFormat === 'TEXT' && (
                        <div className="form-group">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label className="form-label">Header Text</label>
                            <span className="char-count">{headerText.length} / 60</span>
                          </div>
                          <input
                            type="text"
                            maxLength={60}
                            placeholder="e.g. Summer Kickoff Sale!"
                            value={headerText}
                            onChange={(e) => {
                              setHeaderText(e.target.value);
                              setIsDirty(true);
                            }}
                            className="text-input"
                          />
                          <small className="form-hint">
                            Max 60 characters. Strictly 1 variable ({'{{1}}'}) permitted. No markdown allowed.
                          </small>
                        </div>
                      )}

                      {/* C, D, E. Image, Video, Document Media Headers */}
                      {['IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerFormat) && (
                        <div className="form-group">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                            <label className="form-label">
                              {headerFormat === 'IMAGE' ? 'Image' : headerFormat === 'VIDEO' ? 'Video' : 'Document'} Header Attachment
                            </label>
                            <div className="media-source-tabs" style={{ marginBottom: 0 }}>
                              <button
                                type="button"
                                className={`media-source-tab ${mediaSourceType === 'UPLOAD' ? 'active' : ''}`}
                                onClick={() => setMediaSourceType('UPLOAD')}
                              >
                                Upload File
                              </button>
                              <button
                                type="button"
                                className={`media-source-tab ${mediaSourceType === 'URL' ? 'active' : ''}`}
                                onClick={() => setMediaSourceType('URL')}
                              >
                                Public Media URL
                              </button>
                            </div>
                          </div>

                          {mediaSourceType === 'URL' ? (
                            <div className="media-url-input-wrap">
                              <input
                                type="url"
                                placeholder={`https://example.com/assets/sample.${headerFormat === 'IMAGE' ? 'jpg' : headerFormat === 'VIDEO' ? 'mp4' : 'pdf'}`}
                                value={headerMediaUrl}
                                onChange={(e) => {
                                  setHeaderMediaUrl(e.target.value);
                                  setIsDirty(true);
                                }}
                                className="text-input"
                              />
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                                <small className="form-hint">
                                  Must be a publicly accessible, secure HTTPS direct link to the {headerFormat.toLowerCase()} asset.
                                </small>
                                <button
                                  type="button"
                                  className="dropzone-secondary-link"
                                  onClick={() => setMediaSourceType('UPLOAD')}
                                >
                                  Or upload a file instead
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              {uploadError && (
                                <div className="media-upload-error-box" role="alert">
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    <AlertCircle size={15} color="#ef4444" style={{ flexShrink: 0 }} />
                                    <span style={{ fontSize: '0.8rem', color: '#fca5a5' }}>{uploadError}</span>
                                  </div>
                                  {lastSelectedFile && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-xs retry-upload-btn"
                                      onClick={() => handleFileSelect(lastSelectedFile)}
                                    >
                                      <RefreshCw size={12} />
                                      <span>Retry Upload</span>
                                    </button>
                                  )}
                                </div>
                              )}

                              {uploadSuccess && !uploadError && (
                                <div className="media-upload-success-badge" role="status">
                                  <CheckCircle2 size={14} color="#10b981" />
                                  <span>{uploadSuccess}</span>
                                </div>
                              )}

                              {uploadedFileMeta ? (
                                <div className="media-attached-card">
                                  <div className="media-card-info">
                                    {headerFormat === 'IMAGE' && <Image size={22} className="media-card-icon" />}
                                    {headerFormat === 'VIDEO' && <Video size={22} className="media-card-icon" />}
                                    {headerFormat === 'DOCUMENT' && <FileText size={22} className="media-card-icon" />}
                                    <div className="media-card-details">
                                      <div className="media-card-name" title={uploadedFileMeta.originalFilename || uploadedFileMeta.filename}>
                                        {uploadedFileMeta.originalFilename || uploadedFileMeta.filename}
                                      </div>
                                      <div className="media-card-meta">
                                        {formatBytes(uploadedFileMeta.sizeBytes)} • {uploadedFileMeta.detectedMimeType}
                                        <span className="media-badge">Stored in MongoDB</span>
                                      </div>
                                    </div>
                                  </div>
                                  <div className="media-attached-actions">
                                    <input
                                      ref={replaceFileInputRef}
                                      type="file"
                                      data-testid="replace-media-file-input"
                                      style={{ display: 'none' }}
                                      accept={
                                        headerFormat === 'IMAGE'
                                          ? 'image/jpeg,image/png'
                                          : headerFormat === 'VIDEO'
                                          ? 'video/mp4'
                                          : 'application/pdf'
                                      }
                                      onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (file) handleFileSelect(file);
                                        e.target.value = '';
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-xs file-replace-btn"
                                      onClick={() => replaceFileInputRef.current?.click()}
                                    >
                                      <RefreshCw size={12} />
                                      <span>Replace</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-danger-outline btn-xs"
                                      onClick={handleRemoveMedia}
                                    >
                                      <X size={12} />
                                      <span>Remove</span>
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div
                                  className={`media-dropzone ${dragOver ? 'drag-over' : ''} ${uploading ? 'uploading' : ''}`}
                                  onDragOver={(e) => {
                                    e.preventDefault();
                                    setDragOver(true);
                                  }}
                                  onDragLeave={() => setDragOver(false)}
                                  onDrop={(e) => {
                                    e.preventDefault();
                                    setDragOver(false);
                                    const file = e.dataTransfer.files?.[0];
                                    if (file) handleFileSelect(file);
                                  }}
                                  onClick={() => {
                                    if (!uploading) fileInputRef.current?.click();
                                  }}
                                >
                                  <input
                                    ref={fileInputRef}
                                    type="file"
                                    data-testid="local-media-file-input"
                                    style={{ display: 'none' }}
                                    accept={
                                      headerFormat === 'IMAGE'
                                        ? 'image/jpeg,image/png'
                                        : headerFormat === 'VIDEO'
                                        ? 'video/mp4'
                                        : 'application/pdf'
                                    }
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      if (file) handleFileSelect(file);
                                      e.target.value = '';
                                    }}
                                  />
                                  {uploading ? (
                                    <div className="dropzone-loading">
                                      <RefreshCw size={24} className="animate-spin" />
                                      <span>Uploading {headerFormat.toLowerCase()} to MongoDB GridFS...</span>
                                    </div>
                                  ) : (
                                    <div className="dropzone-label">
                                      <Upload size={28} className="dropzone-icon" />
                                      <span className="dropzone-prompt">
                                        {headerFormat === 'IMAGE' && 'Click to choose or drag & drop image file'}
                                        {headerFormat === 'VIDEO' && 'Click to choose or drag & drop video file'}
                                        {headerFormat === 'DOCUMENT' && 'Click to choose or drag & drop document file'}
                                      </span>
                                      <span className="dropzone-limits">
                                        {headerFormat === 'IMAGE' && 'JPEG or PNG (max 5 MB)'}
                                        {headerFormat === 'VIDEO' && 'MP4 (max 16 MB). H.264 video and AAC audio recommended.'}
                                        {headerFormat === 'DOCUMENT' && 'PDF (max 100 MB)'}
                                      </span>
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm dropzone-browse-btn"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          fileInputRef.current?.click();
                                        }}
                                      >
                                        <Upload size={14} />
                                        <span>Browse Files</span>
                                      </button>
                                      <button
                                        type="button"
                                        className="dropzone-secondary-link"
                                        aria-label="Use URL link"
                                        onClick={(e) => {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          setMediaSourceType('URL');
                                        }}
                                      >
                                        Or enter a public media URL instead
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      {/* F. Location Header */}
                      {headerFormat === 'LOCATION' && (
                        <div className="header-location-box" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                          <div style={{ background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.2)', padding: '0.65rem 0.85rem', borderRadius: 6, fontSize: '0.75rem', color: '#7dd3fc', lineHeight: 1.4 }}>
                            Location headers display a map pin in WhatsApp messages. Coordinates and location details are registered with the template specification and can be populated dynamically when dispatching.
                          </div>
                          <div className="form-row" style={{ display: 'flex', gap: '0.75rem' }}>
                            <div className="form-group flex-1">
                              <label className="form-label">Location Name</label>
                              <input
                                type="text"
                                placeholder="e.g. Oxiro Headquarters"
                                value={headerLocation.name}
                                onChange={(e) => {
                                  setHeaderLocation({ ...headerLocation, name: e.target.value });
                                  setIsDirty(true);
                                }}
                                className="text-input"
                              />
                            </div>
                            <div className="form-group flex-1">
                              <label className="form-label">Address</label>
                              <input
                                type="text"
                                placeholder="e.g. 100 Market St, Suite 400"
                                value={headerLocation.address}
                                onChange={(e) => {
                                  setHeaderLocation({ ...headerLocation, address: e.target.value });
                                  setIsDirty(true);
                                }}
                                className="text-input"
                              />
                            </div>
                          </div>
                          <div className="form-row" style={{ display: 'flex', gap: '0.75rem' }}>
                            <div className="form-group flex-1">
                              <label className="form-label">Latitude (-90 to 90)</label>
                              <input
                                type="text"
                                placeholder="e.g. 37.7749"
                                value={headerLocation.latitude}
                                onChange={(e) => {
                                  setHeaderLocation({ ...headerLocation, latitude: e.target.value });
                                  setIsDirty(true);
                                }}
                                className="text-input"
                              />
                            </div>
                            <div className="form-group flex-1">
                              <label className="form-label">Longitude (-180 to 180)</label>
                              <input
                                type="text"
                                placeholder="e.g. -122.4194"
                                value={headerLocation.longitude}
                                onChange={(e) => {
                                  setHeaderLocation({ ...headerLocation, longitude: e.target.value });
                                  setIsDirty(true);
                                }}
                                className="text-input"
                              />
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section Divider */}
                  <div className="section-divider" />
                </div>
              )}

              {/* Section 4: Body Editor */}
              {builderCategory !== 'AUTHENTICATION' ? (
                <div className="builder-section-card">
                  <div className="builder-section-title">
                    <FileText size={16} color="#10b981" />
                    <span>Body Text *</span>
                  </div>

                  {/* Formatting Toolbar */}
                  <div className="body-formatting-toolbar">
                    <div className="toolbar-buttons-left">
                      <button
                        type="button"
                        className="fmt-tool-btn"
                        onClick={() => handleApplyFormatting('*')}
                        title="Bold (*text*)"
                      >
                        <Bold size={13} />
                      </button>
                      <button
                        type="button"
                        className="fmt-tool-btn"
                        onClick={() => handleApplyFormatting('_')}
                        title="Italic (_text_)"
                      >
                        <Italic size={13} />
                      </button>
                      <button
                        type="button"
                        className="fmt-tool-btn"
                        onClick={() => handleApplyFormatting('~')}
                        title="Strikethrough (~text~)"
                      >
                        <Strikethrough size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={handleInsertVariable}
                        style={{ marginLeft: 6 }}
                      >
                        + Add Variable
                      </button>
                    </div>
                    <span className="char-count">{bodyText.length} / 1024</span>
                  </div>

                  <textarea
                    id="builder-body-textarea"
                    rows={5}
                    placeholder="e.g. Hello {{1}}, welcome to Oxiro! Your account is ready."
                    value={bodyText}
                    onChange={(e) => {
                      handleBodyTextChange(e.target.value);
                      setIsDirty(true);
                    }}
                    className="textarea-input"
                    style={{ borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
                  />

                  <div className="var-helper-toolbar">
                    <span className="var-tip">
                      Insert variables using <code>{`{{1}}`}</code>, <code>{`{{2}}`}</code> syntax:
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={handleInsertVariable}
                    >
                      + Add Next Variable
                    </button>
                  </div>

                  {invalidVariableSyntax && (
                    <div className="syntax-warning-box">
                      <AlertCircle size={14} />
                      <span>{invalidVariableSyntax}</span>
                    </div>
                  )}

                  {/* Dynamic Variable Samples Table (Meta Requirement) */}
                  {variableIndices.length > 0 && (
                    <div className="examples-section">
                      <div className="examples-header">
                        <label>Body Variable Sample Values (Meta Requirement) *</label>
                        <span className="var-count-chip">{variableIndices.length} variable(s) detected</span>
                        <small>Meta requires harmless sample text for review validation.</small>
                      </div>
                      <div className="examples-grid">
                        {variableIndices.map((idx) => (
                          <div key={idx} className="example-row">
                            <span className="var-label">{`{{${idx}}}`}</span>
                            <input
                              type="text"
                              placeholder={`Customer (sample for {{${idx}}})`}
                              value={bodyExamples[idx] || ''}
                              onChange={(e) => {
                                handleExampleChange(idx, e.target.value);
                                setIsDirty(true);
                              }}
                              className="example-input"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="builder-section-card">
                  <div className="builder-section-title">
                    <LockIcon size={16} color="#10b981" />
                    <span>Authentication Body Copy (Standardized by Meta)</span>
                  </div>
                  <div style={{ background: 'var(--bg-tertiary, #182032)', padding: '0.85rem 1rem', borderRadius: 8, border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                    <p style={{ margin: 0, fontSize: '0.85rem', color: '#f8fafc', lineHeight: 1.5 }}>
                      {bodyText}
                    </p>
                  </div>
                  <small className="form-hint" style={{ marginTop: 6, display: 'block' }}>
                    Meta automatically standardizes and renders authentication copy. The code placeholder <code>{`{{1}}`}</code> is replaced by the generated verification token when sent.
                  </small>
                </div>
              )}

              {/* Section 5: Footer (Standard Message, Non-Auth) */}
              {messageFormat === 'STANDARD' && builderCategory !== 'AUTHENTICATION' && (
                <div className="builder-section-card">
                  <div className="section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div className="builder-section-title">
                      <FileText size={16} color="#10b981" />
                      <span>Footer (Optional)</span>
                    </div>
                    <label className="checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.8rem', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={hasFooter}
                        onChange={(e) => {
                          setHasFooter(e.target.checked);
                          setIsDirty(true);
                        }}
                      />
                      <span>Include Footer</span>
                    </label>
                  </div>

                  {hasFooter && (
                    <div className="section-body" style={{ marginTop: '0.5rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span className="form-hint" style={{ margin: 0 }}>Plain text footer message (no variables permitted)</span>
                        <span className="char-count">{footerText.length} / 60</span>
                      </div>
                      <input
                        type="text"
                        maxLength={60}
                        placeholder="e.g. Reply STOP to unsubscribe"
                        value={footerText}
                        onChange={(e) => {
                          setFooterText(e.target.value);
                          setIsDirty(true);
                        }}
                        className="text-input"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Section 6: Button Builder (Standard Message, Non-Auth) */}
              {messageFormat === 'STANDARD' && builderCategory !== 'AUTHENTICATION' && (
                <div className="builder-section-card">
                  <div className="section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div className="builder-section-title">
                      <Smartphone size={16} color="#10b981" />
                      <span>Interactive Buttons (Max 3)</span>
                    </div>

                    <div className="add-btn-group">
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => handleAddButton('QUICK_REPLY')}
                        disabled={buttons.length >= 3}
                      >
                        + Quick Reply
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => handleAddButton('URL')}
                        disabled={buttons.length >= 3}
                      >
                        + URL
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => handleAddButton('PHONE_NUMBER')}
                        disabled={buttons.length >= 3}
                      >
                        + Call Phone
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => handleAddButton('COPY_CODE')}
                        disabled={buttons.length >= 3}
                      >
                        + Copy Code
                      </button>
                    </div>
                  </div>

                  {/* Button Mode Selector Pills */}
                  <div className="btn-mode-pills-row" style={{ marginTop: '0.5rem' }}>
                    <button
                      type="button"
                      className={`btn-mode-pill ${buttonMode === 'NONE' || buttons.length === 0 ? 'active' : ''}`}
                      onClick={() => {
                        setButtonMode('NONE');
                        setButtons([]);
                        setIsDirty(true);
                      }}
                    >
                      None
                    </button>
                    <button
                      type="button"
                      className={`btn-mode-pill ${buttonMode === 'QUICK_REPLY' || (buttons.length > 0 && buttons.every((b) => b.type === 'QUICK_REPLY')) ? 'active' : ''}`}
                      onClick={() => {
                        setButtonMode('QUICK_REPLY');
                        if (buttons.some((b) => b.type !== 'QUICK_REPLY')) {
                          setButtons([{ type: 'QUICK_REPLY', text: 'Confirm' }]);
                        } else if (buttons.length === 0) {
                          setButtons([{ type: 'QUICK_REPLY', text: 'Confirm' }]);
                        }
                        setIsDirty(true);
                      }}
                    >
                      Quick Reply
                    </button>
                    <button
                      type="button"
                      className={`btn-mode-pill ${buttonMode === 'CTA' || (buttons.length > 0 && buttons.some((b) => b.type !== 'QUICK_REPLY')) ? 'active' : ''}`}
                      onClick={() => {
                        setButtonMode('CTA');
                        if (buttons.every((b) => b.type === 'QUICK_REPLY')) {
                          setButtons([{ type: 'URL', text: 'Visit Website', url: 'https://example.com' }]);
                        } else if (buttons.length === 0) {
                          setButtons([{ type: 'URL', text: 'Visit Website', url: 'https://example.com' }]);
                        }
                        setIsDirty(true);
                      }}
                    >
                      Call to Action
                    </button>
                  </div>

                  {builderCategory === 'MARKETING' && (
                    <div style={{ marginTop: '0.4rem', padding: '0.5rem 0.75rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                        Include Marketing Opt-Out quick reply button (e.g. Stop promotions) {marketingOptOut ? '(Active)' : ''}
                      </span>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          if (!buttons.some((b) => b.text.toLowerCase().includes('stop'))) {
                            if (buttons.length < 3) {
                              setButtons([...buttons, { type: 'QUICK_REPLY', text: 'Stop promotions' }]);
                              setMarketingOptOut(true);
                              setIsDirty(true);
                            }
                          }
                        }}
                        disabled={buttons.length >= 3 || marketingOptOut}
                      >
                        {marketingOptOut ? 'Opt-Out Added' : 'Add Opt-Out'}
                      </button>
                    </div>
                  )}

                  {buttons.length > 0 && (
                    <div className="buttons-list" style={{ marginTop: '0.75rem' }}>
                      {buttons.map((btn, idx) => {
                        const phoneVal = btn.phone_number || btn.phoneNumber || '';
                        const phoneError = btn.type === 'PHONE_NUMBER' ? validateButtonPhoneNumber(phoneVal, idx) : null;

                        return (
                          <div key={idx} className={`button-item-row ${phoneError ? 'row-has-error' : ''}`}>
                            <div className="btn-reorder-group">
                              <button
                                type="button"
                                className="btn-reorder-btn"
                                title="Move button up"
                                onClick={() => handleMoveButton(idx, 'UP')}
                                disabled={idx === 0}
                              >
                                <ArrowUp size={11} />
                              </button>
                              <button
                                type="button"
                                className="btn-reorder-btn"
                                title="Move button down"
                                onClick={() => handleMoveButton(idx, 'DOWN')}
                                disabled={idx === buttons.length - 1}
                              >
                                <ArrowDown size={11} />
                              </button>
                            </div>
                            <div className="btn-type-tag">{btn.type}</div>
                            <input
                              type="text"
                              maxLength={25}
                              placeholder="Button Text"
                              value={btn.text}
                              onChange={(e) => handleUpdateButton(idx, 'text', e.target.value)}
                              className="text-input btn-text-input"
                            />
                            {btn.type === 'URL' && (
                              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <input
                                  type="url"
                                  placeholder="https://example.com"
                                  value={btn.url || ''}
                                  onChange={(e) => handleUpdateButton(idx, 'url', e.target.value)}
                                  className="text-input btn-target-input"
                                />
                                {btn.url?.includes('{{1}}') && (
                                  <input
                                    type="text"
                                    placeholder="Dynamic URL sample (e.g. 1042)"
                                    value={btn.urlSample || ''}
                                    onChange={(e) => handleUpdateButton(idx, 'urlSample', e.target.value)}
                                    className="text-input"
                                    style={{ fontSize: '0.75rem', padding: '0.35rem 0.6rem' }}
                                  />
                                )}
                              </div>
                            )}
                            {btn.type === 'PHONE_NUMBER' && (
                              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <input
                                  type="tel"
                                  placeholder="+919426722427"
                                  value={phoneVal}
                                  onChange={(e) => handleUpdateButton(idx, 'phone_number', e.target.value)}
                                  className={`text-input btn-target-input ${phoneError ? 'input-error' : ''}`}
                                />
                                {phoneError && (
                                  <div className="phone-validation-hint" style={{ color: '#ef4444', fontSize: '0.72rem', lineHeight: '1.3' }}>
                                    Invalid international phone format
                                  </div>
                                )}
                              </div>
                            )}
                            {btn.type === 'COPY_CODE' && (
                              <input
                                type="text"
                                maxLength={25}
                                placeholder="Coupon Code (e.g. CODE20)"
                                value={btn.coupon_code || ''}
                                onChange={(e) => handleUpdateButton(idx, 'coupon_code', e.target.value)}
                                className="text-input btn-target-input"
                              />
                            )}
                            <button
                              type="button"
                              className="btn-remove-icon"
                              onClick={() => handleRemoveButton(idx)}
                              title="Remove button"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Section 7: Preflight Validation Summary */}
              <div className="builder-section-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div className="builder-section-title">
                    <CheckCircle2 size={16} color="#10b981" />
                    <span>Preflight Validation & Status</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleValidateDraft}
                    disabled={validating || submitting}
                  >
                    <Check size={14} className={validating ? 'animate-spin' : ''} />
                    <span>{validating ? 'Validating...' : 'Validate Draft'}</span>
                  </button>
                </div>

                {/* Authoritative Single-State Validation Feedback: strictly Error OR Success */}
                {validationErrors && validationErrors.length > 0 ? (
                  <div className="validation-box validation-error" role="alert">
                    <div className="val-title">
                      <AlertCircle size={15} /> Validation Errors:
                    </div>
                    <ul>
                      {validationErrors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </div>
                ) : validationPassed ? (
                  <div className="validation-box validation-success" role="status">
                    <CheckCircle2 size={15} />
                    <span>
                      Draft passed all WhatsApp Meta template validation rules! Template draft conforms to Meta Cloud API constraints!
                    </span>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Right Column: Sticky Live WhatsApp Phone Simulator (37% width) */}
            <div className="workspace-preview-column">
              <div className="preview-control-bar">
                <div className="preview-bar-left">
                  <button
                    type="button"
                    className={`btn-preview-toggle ${previewActiveTab === 'PREVIEW' ? 'active' : ''}`}
                    onClick={() => setPreviewActiveTab('PREVIEW')}
                  >
                    Preview
                  </button>
                  <button
                    type="button"
                    className={`btn-preview-toggle ${previewActiveTab === 'CHECK' ? 'active' : ''}`}
                    onClick={() => {
                      setPreviewActiveTab('CHECK');
                      handleValidateDraft();
                    }}
                  >
                    Check
                  </button>
                </div>

                <div className="preview-bar-right">
                  <button
                    type="button"
                    className={`btn-preview-toggle ${previewDevice === 'ANDROID' ? 'active' : ''}`}
                    onClick={() => setPreviewDevice('ANDROID')}
                    title="Switch to Android presentation"
                  >
                    Android
                  </button>
                  <button
                    type="button"
                    className={`btn-preview-toggle ${previewDevice === 'IOS' ? 'active' : ''}`}
                    onClick={() => setPreviewDevice('IOS')}
                    title="Switch to iOS presentation"
                  >
                    iOS
                  </button>
                  <button
                    type="button"
                    className={`btn-preview-toggle ${previewRenderMode === 'SAMPLE' ? 'active' : ''}`}
                    onClick={() =>
                      setPreviewRenderMode(previewRenderMode === 'SAMPLE' ? 'RAW' : 'SAMPLE')
                    }
                    title="Toggle between Sample and Raw modes"
                  >
                    {previewRenderMode === 'SAMPLE' ? 'Sample' : 'Raw'}
                  </button>
                </div>
              </div>

              {/* Realistic Phone Bezel Simulator */}
              <div className="sim-phone-bezel">
                <div className="sim-phone-notch">
                  <div className="sim-notch-speaker" />
                </div>

                <div className={`wa-app-bar ${previewDevice === 'ANDROID' ? 'wa-android' : 'wa-ios'}`}>
                  <div className="wa-app-contact">
                    <div className="wa-app-avatar">O</div>
                    <div className="wa-app-names">
                      <div className="wa-app-business-name">
                        <span>Oxiro Verified Business</span>
                        <CheckCheck size={12} color="#10b981" />
                      </div>
                      <div className="wa-app-subtext">Official WhatsApp Business Account</div>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'rgba(255,255,255,0.85)' }}>
                    <Video size={14} />
                    <Phone size={14} />
                    <MoreVertical size={14} />
                  </div>
                </div>

                <div className="wa-sim-screen">
                  {/* WhatsApp Speech Bubble */}
                  <div className={`wa-bubble-sim ${previewDevice === 'IOS' ? 'wa-ios-bubble' : ''}`}>
                    {/* Authentication Bubble Presentation */}
                    {builderCategory === 'AUTHENTICATION' ? (
                      <div className="wa-auth-bubble">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#38bdf8', fontSize: '0.75rem', fontWeight: 600 }}>
                          <LockIcon size={13} />
                          <span>WhatsApp One-Time Verification Code</span>
                        </div>
                        <div className="wa-auth-code-box">
                          <span className="wa-auth-code-value">
                            {previewRenderMode === 'SAMPLE' ? (authCodeSample || '104928') : '{{1}}'}
                          </span>
                          {authCodeExpirationMinutes && (
                            <span className="wa-auth-expiry-label">
                              Expires in {authCodeExpirationMinutes} minutes
                            </span>
                          )}
                        </div>
                        {authAddSecurityRecommendation && (
                          <div style={{ fontSize: '0.74rem', color: '#94a3b8', lineHeight: 1.35 }}>
                            For your security, do not share this code with anyone.
                          </div>
                        )}
                        <div className="wa-bubble-time-row" style={{ marginTop: 4 }}>
                          <span>12:45 PM</span>
                          <CheckCheck size={12} color="#53bdeb" />
                        </div>
                        <div className="wa-bubble-actions">
                          <div className={`wa-btn-chip ${previewDevice === 'IOS' ? 'ios-btn' : ''}`} style={{ justifyContent: 'center' }}>
                            <Copy size={12} />
                            <span>{authButtonText || 'Copy Code'}</span>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                        {/* Header */}
                        {messageFormat === 'STANDARD' && hasHeader && headerFormat !== 'NONE' && (
                          <div className="wa-bubble-header-media">
                            {headerFormat === 'TEXT' ? (
                              <strong className="wa-preview-header-text" style={{ fontSize: '0.875rem', color: '#f8fafc', fontWeight: 700 }}>
                                {headerText ? (
                                  previewRenderMode === 'SAMPLE' ? (
                                    headerText.split(/(\{\{\d+\}\})/).map((part, pIdx) => {
                                      const match = part.match(/^\{\{(\d+)\}\}$/);
                                      if (match) {
                                        const idx = parseInt(match[1], 10);
                                        const sampleVal = bodyExamples[idx] || `Sample ${idx}`;
                                        return (
                                          <span key={pIdx} className="var-sample-chip" title={`Sample: "${sampleVal}"`}>
                                            {sampleVal}
                                          </span>
                                        );
                                      }
                                      return part;
                                    })
                                  ) : (
                                    headerText
                                  )
                                ) : (
                                  'Header text preview'
                                )}
                              </strong>
                            ) : mediaSourceType === 'URL' && headerMediaUrl ? (
                              <div className="preview-local-media">
                                {headerFormat === 'IMAGE' && (
                                  <img src={headerMediaUrl} alt="Preview" className="wa-preview-image" data-testid="preview-image-header" />
                                )}
                                {headerFormat === 'VIDEO' && (
                                  <div className="wa-preview-video-container" data-testid="preview-video-header">
                                    <video src={headerMediaUrl} controls className="wa-preview-video" />
                                    <div className="wa-preview-video-play-overlay">
                                      <Play size={18} fill="#ffffff" color="#ffffff" />
                                    </div>
                                  </div>
                                )}
                                {headerFormat === 'DOCUMENT' && (
                                  <div className="wa-preview-document-box" data-testid="preview-document-header">
                                    <FileText size={20} color="#ef4444" />
                                    <div className="wa-doc-meta">
                                      <span className="wa-doc-filename">
                                        {headerMediaUrl.split('/').pop() || 'Document.pdf'}
                                      </span>
                                      <span className="wa-doc-type">PDF Document</span>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : mediaPreviewUrl ? (
                              <div className="preview-local-media">
                                {headerFormat === 'IMAGE' && (
                                  <img src={mediaPreviewUrl} alt="Preview" className="wa-preview-image" data-testid="preview-image-header" />
                                )}
                                {headerFormat === 'VIDEO' && (
                                  <div className="wa-preview-video-container" data-testid="preview-video-header">
                                    <video src={mediaPreviewUrl} controls className="wa-preview-video" />
                                    <div className="wa-preview-video-play-overlay">
                                      <Play size={18} fill="#ffffff" color="#ffffff" />
                                    </div>
                                  </div>
                                )}
                                {headerFormat === 'DOCUMENT' && (
                                  <div className="wa-preview-document-box" data-testid="preview-document-header">
                                    <FileText size={20} color="#ef4444" />
                                    <div className="wa-doc-meta">
                                      <span className="wa-doc-filename">
                                        {uploadedFileMeta?.originalFilename || 'Document.pdf'}
                                      </span>
                                      <span className="wa-doc-type">PDF Document</span>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ) : mediaAssetId ? (
                              <AuthenticatedMediaPreview
                                assetId={mediaAssetId}
                                format={headerFormat as 'IMAGE' | 'VIDEO' | 'DOCUMENT'}
                                alt="Header preview"
                                testId="builder-media-preview"
                                docFilename={uploadedFileMeta?.originalFilename}
                                docSizeBytes={uploadedFileMeta?.sizeBytes}
                              />
                            ) : headerFormat === 'LOCATION' ? (
                              <div className="wa-preview-location-card" data-testid="preview-location-header">
                                <div className="wa-location-icon-box">
                                  <MapPin size={18} />
                                </div>
                                <div className="wa-location-info">
                                  <strong className="wa-location-name">
                                    {headerLocation.name || 'Location Name'}
                                  </strong>
                                  <span className="wa-location-addr">
                                    {headerLocation.address || 'Address location coordinates'}
                                  </span>
                                </div>
                              </div>
                            ) : headerFormat === 'IMAGE' ? (
                              <div className="wa-media-placeholder wa-image-placeholder" data-testid="preview-image-header">
                                <Image size={32} className="wa-placeholder-icon" />
                                <span className="wa-placeholder-text">Image Header Preview</span>
                              </div>
                            ) : headerFormat === 'VIDEO' ? (
                              <div className="wa-media-placeholder wa-video-placeholder" data-testid="preview-video-header">
                                <Video size={30} className="wa-placeholder-icon" />
                                <div className="wa-placeholder-play-pill">
                                  <Play size={14} fill="#ffffff" color="#ffffff" />
                                  <span>Video Preview</span>
                                </div>
                              </div>
                            ) : headerFormat === 'DOCUMENT' ? (
                              <div className="wa-preview-document-box wa-preview-doc-placeholder" data-testid="preview-document-header">
                                <FileText size={24} color="#ef4444" />
                                <div className="wa-doc-meta">
                                  <span className="wa-doc-filename">{uploadedFileMeta?.originalFilename || 'Sample Document.pdf'}</span>
                                  <span className="wa-doc-type">PDF • Document Header</span>
                                </div>
                              </div>
                            ) : null}
                          </div>
                        )}

                        {/* Body */}
                        <div className="wa-bubble-body">
                          {bodyText ? (
                            <span>
                              {previewRenderMode === 'SAMPLE'
                                ? bodyText.split(/(\{\{\d+\}\})/).map((part, pIdx) => {
                                    const match = part.match(/^\{\{(\d+)\}\}$/);
                                    if (match) {
                                      const idx = parseInt(match[1], 10);
                                      const sampleVal = bodyExamples[idx];
                                      return (
                                        <span
                                          key={pIdx}
                                          className="var-sample-chip"
                                          title={`Sample: "${sampleVal || 'Sample'}"`}
                                        >
                                          {sampleVal || part}
                                        </span>
                                      );
                                    }
                                    return part;
                                  })
                                : bodyText.split(/(\{\{\d+\}\})/).map((part, pIdx) => {
                                    const match = part.match(/^\{\{(\d+)\}\}$/);
                                    if (match) {
                                      return (
                                        <span key={pIdx} className="var-highlight-chip">
                                          {part}
                                        </span>
                                      );
                                    }
                                    return part;
                                  })}
                            </span>
                          ) : (
                            <span style={{ color: '#8696a0' }}>Enter message body text...</span>
                          )}
                        </div>

                        {/* Footer */}
                        {messageFormat === 'STANDARD' && hasFooter && footerText && (
                          <div className="wa-bubble-footer">{footerText}</div>
                        )}

                        {/* Time & Read Receipts */}
                        <div className="wa-bubble-time-row">
                          <span>12:45 PM</span>
                          <CheckCheck size={12} color="#53bdeb" />
                        </div>

                        {/* Buttons (Standard Message) */}
                        {messageFormat === 'STANDARD' && buttons.length > 0 && (
                          <div className="wa-bubble-actions">
                            {buttons.map((btn, bIdx) => (
                              <div
                                key={bIdx}
                                className={`wa-btn-chip ${previewDevice === 'IOS' ? 'ios-btn' : ''}`}
                              >
                                {btn.type === 'URL' && <ExternalLink size={12} />}
                                {btn.type === 'PHONE_NUMBER' && <Phone size={12} />}
                                {btn.type === 'COPY_CODE' && <Copy size={12} />}
                                {btn.type === 'QUICK_REPLY' && <Reply size={12} />}
                                <span>{btn.text || 'Button'}</span>
                                {btn.type === 'PHONE_NUMBER' && (btn.phone_number || btn.phoneNumber) && (
                                  <span className="wa-btn-meta">({btn.phone_number || btn.phoneNumber})</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Carousel Cards Slider (Carousel Format) */}
                  {messageFormat === 'CAROUSEL' && builderCategory !== 'AUTHENTICATION' && (
                    <div className="wa-carousel-slider">
                      {carouselCards.map((card, cIdx) => (
                        <div
                          key={card.id}
                          className={`wa-carousel-card-sim ${activeCardIndex === cIdx ? 'active-card-sim' : ''}`}
                          onClick={() => setActiveCardIndex(cIdx)}
                          style={{ cursor: 'pointer' }}
                        >
                          <div className="wa-card-image-box">
                            {card.mediaPreviewUrl || card.mediaUrl ? (
                              <img src={card.mediaPreviewUrl || card.mediaUrl} alt={`Card ${cIdx + 1}`} />
                            ) : (
                              <Image size={24} />
                            )}
                          </div>
                          <div className="wa-card-body-sim">{card.bodyText || `Card ${cIdx + 1}`}</div>
                          {card.buttons && card.buttons.length > 0 && (
                            <div className="wa-card-buttons-sim">
                              {card.buttons.map((btn, bIdx) => (
                                <div key={bIdx} className="wa-btn-chip" style={{ fontSize: '0.72rem', padding: '3px 6px', justifyContent: 'center' }}>
                                  {btn.type === 'URL' ? <ExternalLink size={10} /> : <Reply size={10} />}
                                  <span>{btn.text || 'Action'}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* AI Template Generation Modal */}
          {showAiModal && (
            <div className="modal-overlay" style={{ zIndex: 1200 }}>
              <div className="wababa-modal" style={{ maxWidth: 540 }}>
                <div className="modal-header">
                  <div className="modal-title-wrap">
                    <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Sparkles size={18} color="#10b981" />
                      <span>AI Template Assistant</span>
                    </h3>
                    <span className="modal-subtitle">
                      Generate Meta-compliant WhatsApp templates using AI or start with pre-validated blueprints.
                    </span>
                  </div>
                  <button className="modal-close-btn" onClick={() => setShowAiModal(false)}>
                    <X size={16} />
                  </button>
                </div>
                <div className="modal-content" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.25rem' }}>
                  <div className="form-group">
                    <label className="form-label">Describe your template goal</label>
                    <textarea
                      rows={3}
                      placeholder="e.g. Create a holiday promotional offer for 30% off shoes with coupon code SUMMER30 and urgency countdown"
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      className="textarea-input"
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">Or choose a pre-validated blueprint:</label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                        onClick={() => handleAiGenerate('marketing')}
                      >
                        <Megaphone size={14} color="#10b981" />
                        <div>
                          <strong>Festive Marketing Offer</strong>
                          <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                            Promotional copy, 20% discount coupon code, and URL CTA
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                        onClick={() => handleAiGenerate('utility')}
                      >
                        <ShoppingBag size={14} color="#38bdf8" />
                        <div>
                          <strong>Order Shipment & Tracking</strong>
                          <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                            Order ID, courier partner, delivery date, and tracking link
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                        onClick={() => handleAiGenerate('auth')}
                      >
                        <ShieldCheck size={14} color="#f59e0b" />
                        <div>
                          <strong>2FA One-Time Passcode (OTP)</strong>
                          <div style={{ fontSize: '0.72rem', color: '#94a3b8' }}>
                            Secure 6-digit verification code with copy button
                          </div>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>
                <div className="modal-footer" style={{ padding: '0.85rem 1.25rem' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowAiModal(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleAiGenerate()}
                    disabled={!aiPrompt.trim()}
                  >
                    Generate from Prompt
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* WhatsApp Manager Information Modal */}
          {showManagerModal && (
            <div className="modal-overlay" style={{ zIndex: 1200 }}>
              <div className="wababa-modal" style={{ maxWidth: 560 }}>
                <div className="modal-header">
                  <div className="modal-title-wrap">
                    <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <ExternalLink size={18} color="#38bdf8" />
                      <span>Meta WhatsApp Manager View</span>
                    </h3>
                    <span className="modal-subtitle">
                      Direct access to Meta Business Suite template console and review guidelines.
                    </span>
                  </div>
                  <button className="modal-close-btn" onClick={() => setShowManagerModal(false)}>
                    <X size={16} />
                  </button>
                </div>
                <div className="modal-content" style={{ display: 'flex', flexDirection: 'column', gap: '1rem', padding: '1.25rem' }}>
                  <div style={{ background: 'var(--bg-tertiary, #182032)', padding: '1rem', borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: '0.825rem', fontWeight: 600, color: '#f8fafc', marginBottom: 4 }}>
                      Meta Business Suite Templates Console
                    </div>
                    <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: 0, lineHeight: 1.4 }}>
                      Approved templates in Oxiro synchronize directly with your connected Meta WhatsApp Business Account (WABA).
                    </p>
                    <a
                      href="https://business.facebook.com/wa/manage/message-templates/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-secondary btn-sm"
                      style={{ display: 'inline-flex', marginTop: '0.75rem', gap: 6 }}
                    >
                      <ExternalLink size={14} />
                      <span>Open Meta WhatsApp Manager</span>
                    </a>
                  </div>

                  <div style={{ fontSize: '0.78rem', color: '#94a3b8', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <strong style={{ color: '#f8fafc' }}>Meta Approval Guidelines:</strong>
                    <div>• Automated review evaluates content against Meta WhatsApp Commerce and Business Messaging policies.</div>
                    <div>• UTILITY templates cannot contain promotional phrasing or sales pitch language.</div>
                    <div>• Variables must have surrounding context explaining their purpose.</div>
                    <div>• Carousel templates require consistent button structure across all cards.</div>
                  </div>
                </div>
                <div className="modal-footer" style={{ padding: '0.85rem 1.25rem' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowManagerModal(false)}>
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Discard Confirmation Modal */}
          {showDiscardConfirm && (
            <div className="modal-overlay" style={{ zIndex: 1200 }}>
              <div className="wababa-modal" style={{ maxWidth: 440 }}>
                <div className="modal-header">
                  <div className="modal-title-wrap">
                    <h3 style={{ color: '#f59e0b' }}>Discard Unsaved Changes?</h3>
                  </div>
                  <button className="modal-close-btn" onClick={() => setShowDiscardConfirm(false)}>
                    <X size={16} />
                  </button>
                </div>
                <div className="modal-content" style={{ padding: '1.25rem', fontSize: '0.825rem', color: '#94a3b8' }}>
                  You have unsaved changes in this template. Discarding will close the builder and revert to the saved state.
                </div>
                <div className="modal-footer" style={{ padding: '0.85rem 1.25rem' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowDiscardConfirm(false)}>
                    Keep Editing
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => {
                      setShowDiscardConfirm(false);
                      setShowBuilder(false);
                      resetBuilder();
                    }}
                  >
                    Discard Changes
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Submit Confirmation Modal */}
          {showSubmitConfirm && (
            <div className="modal-overlay" style={{ zIndex: 1200 }}>
              <div className="wababa-modal" style={{ maxWidth: 480 }}>
                <div className="modal-header">
                  <div className="modal-title-wrap">
                    <h3 style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#10b981' }}>
                      <Send size={18} />
                      <span>Submit Template to Meta</span>
                    </h3>
                    <span className="modal-subtitle">
                      Please confirm template details before sending to Meta Cloud API for review.
                    </span>
                  </div>
                  <button className="modal-close-btn" onClick={() => setShowSubmitConfirm(false)}>
                    <X size={16} />
                  </button>
                </div>
                <div className="modal-content" style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  <div style={{ background: 'var(--bg-tertiary, #182032)', padding: '0.85rem', borderRadius: 6, fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div><strong>Name:</strong> <code>{builderName}</code></div>
                    <div><strong>Category:</strong> {builderCategory}</div>
                    <div><strong>Language:</strong> {builderLanguage}</div>
                    <div><strong>Format:</strong> {messageFormat}</div>
                  </div>
                  <p style={{ fontSize: '0.75rem', color: '#f59e0b', margin: 0 }}>
                    Notice: Once submitted, the template name and category cannot be modified in Meta.
                  </p>
                </div>
                <div className="modal-footer" style={{ padding: '0.85rem 1.25rem' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowSubmitConfirm(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setShowSubmitConfirm(false);
                      handleSubmitForReview();
                    }}
                    disabled={submitting}
                  >
                    {submitting ? 'Submitting...' : 'Confirm & Submit to Meta'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Format Switch Confirmation Modal */}
          {showFormatModal && (
            <div className="modal-overlay" style={{ zIndex: 1200 }}>
              <div className="wababa-modal" style={{ maxWidth: 460 }}>
                <div className="modal-header">
                  <div className="modal-title-wrap">
                    <h3 style={{ color: '#f59e0b' }}>Switch Message Format?</h3>
                  </div>
                  <button className="modal-close-btn" onClick={() => setShowFormatModal(false)}>
                    <X size={16} />
                  </button>
                </div>
                <div className="modal-content" style={{ padding: '1.25rem', fontSize: '0.825rem', color: '#94a3b8' }}>
                  Switching between Standard Message and Carousel Cards will adjust your component layout. All card content will be preserved in draft state.
                </div>
                <div className="modal-footer" style={{ padding: '0.85rem 1.25rem' }}>
                  <button type="button" className="btn btn-secondary" onClick={() => setShowFormatModal(false)}>
                    Keep Current Format
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      if (pendingFormat) {
                        if (pendingFormat === 'CAROUSEL' && builderCategory !== 'MARKETING') {
                          setBuilderCategory('MARKETING');
                        }
                        setMessageFormat(pendingFormat);
                        setIsDirty(true);
                      }
                      setShowFormatModal(false);
                    }}
                  >
                    Confirm Switch
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 10. Delete Confirmation Modal */}
      {deletingTemplate && (
        <div className="modal-overlay" style={{ zIndex: 1100 }}>
          <div className="wababa-modal delete-modal" style={{ maxWidth: 520, border: '1px solid rgba(239, 68, 68, 0.4)' }}>
            <div className="modal-header" style={{ borderBottomColor: 'rgba(255, 255, 255, 0.08)' }}>
              <div className="modal-title-wrap">
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#ef4444' }}>
                  <Trash2 size={20} />
                  <span>
                    {deletingTemplate.providerTemplateId || deletingTemplate.status !== 'DRAFT'
                      ? 'Delete Template from Meta'
                      : 'Delete Local Template Draft'}
                  </span>
                </h2>
              </div>
              <button
                className="modal-close-btn"
                onClick={() => {
                  if (!isDeleting) {
                    setDeletingTemplate(null);
                    setDeleteError(null);
                  }
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="modal-content">
              {deleteError && (
                <div className="validation-box validation-error" style={{ marginBottom: 16 }}>
                  <div className="val-title">
                    <AlertCircle size={15} /> Deletion Failed:
                  </div>
                  <div>{deleteError}</div>
                </div>
              )}

              {deleteDiagnostic?.resolutionSteps && deleteDiagnostic.resolutionSteps.length > 0 && (
                <div
                  style={{
                    background: 'rgba(15, 23, 42, 0.75)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    borderRadius: 8,
                    padding: '12px 14px',
                    marginBottom: 16,
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: '#e2e8f0',
                  }}
                >
                  <strong style={{ color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <Info size={14} /> Resolution Guidance:
                  </strong>
                  <ol style={{ margin: 0, paddingLeft: 18 }}>
                    {deleteDiagnostic.resolutionSteps.map((step, idx) => (
                      <li key={idx} style={{ marginBottom: 4 }}>
                        {step}
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {deleteDiagnostic?.activeCampaigns && deleteDiagnostic.activeCampaigns.length > 0 && (
                <div
                  style={{
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    borderRadius: 8,
                    padding: '12px 14px',
                    marginBottom: 16,
                    fontSize: 12,
                    lineHeight: 1.5,
                    color: '#fef3c7',
                  }}
                >
                  <strong style={{ color: '#fbbf24', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <AlertTriangle size={14} /> Active Campaigns Dependency Conflict:
                  </strong>
                  <p style={{ margin: '0 0 8px 0' }}>
                    This template is actively referenced by {deleteDiagnostic.activeCampaigns.length} campaign(s):
                  </p>
                  <ul style={{ margin: '0 0 10px 0', paddingLeft: 18 }}>
                    {deleteDiagnostic.activeCampaigns.map((camp) => (
                      <li key={camp.id}>
                        <strong>{camp.name}</strong> ({camp.status})
                      </li>
                    ))}
                  </ul>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: '#fef3c7', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={forceDelete}
                      onChange={(e) => setForceDelete(e.target.checked)}
                    />
                    <span>Force delete anyway (proceed despite active campaigns)</span>
                  </label>
                </div>
              )}

              {deletingTemplate.providerTemplateId || deletingTemplate.status !== 'DRAFT' ? (
                <div>
                  <div
                    style={{
                      background: 'rgba(239, 68, 68, 0.12)',
                      border: '1px solid rgba(239, 68, 68, 0.35)',
                      borderRadius: 8,
                      padding: '12px 14px',
                      marginBottom: 16,
                      fontSize: 13,
                      lineHeight: 1.5,
                      color: '#fca5a5',
                    }}
                  >
                    <strong>Warning:</strong> This template is registered with Meta WhatsApp Cloud API.
                    Deleting it from Meta will permanently remove it from the WhatsApp Business Platform
                    and invalidate sending messages using this template across all campaigns and automations.
                  </div>

                  <div style={{ background: 'var(--bg-tertiary, #182032)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 8, padding: '12px 16px', marginBottom: 18, fontSize: 13 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ color: 'var(--text-secondary, #94a3b8)' }}>Template Name:</span>
                      <strong style={{ color: 'var(--text-main, #f8fafc)' }}>{deletingTemplate.name}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ color: 'var(--text-secondary, #94a3b8)' }}>Language:</span>
                      <span style={{ color: 'var(--text-main, #f8fafc)' }}>{deletingTemplate.language}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ color: 'var(--text-secondary, #94a3b8)' }}>Meta Provider ID:</span>
                      <span style={{ fontFamily: 'monospace', color: '#38bdf8' }}>
                        {deletingTemplate.providerTemplateId || 'Auto-resolves from Meta during deletion'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--text-secondary, #94a3b8)' }}>WABA Account:</span>
                      <span style={{ fontFamily: 'monospace', color: 'var(--text-muted, #64748b)' }}>
                        {deletingTemplate.wabaId || 'Tenant Connected Account (Auto-resolved)'}
                      </span>
                    </div>
                  </div>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      cursor: 'pointer',
                      fontSize: 13,
                      color: 'var(--text-main, #f8fafc)',
                      userSelect: 'none',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={confirmMetaDeletion}
                      onChange={(e) => setConfirmMetaDeletion(e.target.checked)}
                      style={{ marginTop: 2 }}
                    />
                    <span>
                      I understand this action will call Meta WhatsApp Cloud API to permanently delete{' '}
                      <strong>{deletingTemplate.name}</strong> and cannot be undone.
                    </span>
                  </label>
                </div>
              ) : (
                <div>
                  <p style={{ fontSize: 14, color: 'var(--text-main, #f8fafc)', lineHeight: 1.6, marginBottom: 16 }}>
                    Are you sure you want to delete the local draft{' '}
                    <strong style={{ color: 'var(--text-main, #f8fafc)' }}>"{deletingTemplate.name}"</strong>?
                  </p>
                  <p style={{ fontSize: 13, color: 'var(--text-secondary, #94a3b8)', lineHeight: 1.5, marginBottom: 0 }}>
                    This draft has never been registered with Meta. Deleting will permanently remove this
                    record and its unshared media attachments from MongoDB. This action cannot be undone.
                  </p>
                </div>
              )}
            </div>

            <div className="modal-footer" style={{ borderTopColor: 'rgba(255, 255, 255, 0.08)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isDeleting}
                onClick={() => {
                  setDeletingTemplate(null);
                  setDeleteError(null);
                  setDeleteDiagnostic(null);
                  setForceDelete(false);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={
                  Boolean(
                    isDeleting ||
                    ((deletingTemplate.providerTemplateId || deletingTemplate.status !== 'DRAFT') && !confirmMetaDeletion)
                  )
                }
                onClick={() => handleConfirmDelete()}
                style={{
                  background: '#dc2626',
                  borderColor: '#dc2626',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Trash2 size={14} className={isDeleting ? 'animate-spin' : ''} />
                <span>
                  {isDeleting
                    ? 'Deleting...'
                    : deletingTemplate.providerTemplateId || deletingTemplate.status !== 'DRAFT'
                    ? 'Permanently Delete from Meta'
                    : 'Delete Draft'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
