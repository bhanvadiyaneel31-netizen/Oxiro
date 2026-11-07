import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  Search,
  FileText,
  Loader2,
  Send,
  Upload,
  Image as ImageIcon,
  Film,
  Check,
  CheckCheck,
  AlertCircle,
  ExternalLink,
  Phone,
  Copy,
  Sparkles,
  Reply,
} from 'lucide-react';
import type { Conversation, Template, SendHumanMessagePayload } from '../../types';
import { api } from '../../api/client';
import { computeVariableCount } from './MessageComposer';
import './SendTemplateModal.css';

export interface SendTemplateModalProps {
  isOpen: boolean;
  onClose: () => void;
  conversation?: Conversation | null;
  templates: Template[];
  isLoadingTemplates?: boolean;
  onSendTemplate: (payload: SendHumanMessagePayload) => Promise<void>;
  isSending?: boolean;
  error?: string | null;
}

export const SendTemplateModal: React.FC<SendTemplateModalProps> = ({
  isOpen,
  onClose,
  conversation,
  templates = [],
  isLoadingTemplates = false,
  onSendTemplate,
  isSending = false,
  error = null,
}) => {
  // Search & Category Filter
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'UTILITY' | 'MARKETING' | 'AUTHENTICATION' | 'ALL'>('UTILITY');

  // Selected Template
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');

  // Dynamic Parameters
  const [parameters, setParameters] = useState<string[]>([]);
  const [focusedParamIndex, setFocusedParamIndex] = useState<number>(0);
  const [paramErrors, setParamErrors] = useState<Record<number, string>>({});

  // Optional Media Upload & Saved Default Media
  const [uploadedMedia, setUploadedMedia] = useState<{
    file?: File;
    originalFilename?: string;
    sizeBytes?: number;
    detectedMimeType?: string;
    url?: string;
    mediaAssetId?: string;
    previewUrl?: string;
    isDefault?: boolean;
  } | null>(null);
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Template defaults cache for on-demand hydration if template lacks defaults
  const [templateDefaultsMap, setTemplateDefaultsMap] = useState<Record<string, any>>({});

  // Manual URL / Advanced Inputs
  const [templateHeaderImage, setTemplateHeaderImage] = useState<string>('');
  const [templateCouponCode, setTemplateCouponCode] = useState<string>('');
  const [templateOfferHours, setTemplateOfferHours] = useState<number>(48);
  const [templateCarouselCardInputs, setTemplateCarouselCardInputs] = useState<string[]>([]);

  // Submission State
  const [modalError, setModalError] = useState<string | null>(null);
  const [localSending, setLocalSending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Keyboard listener: Escape to close
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Approved sendable templates only
  const approvedTemplates = useMemo(() => {
    return (templates || []).filter((t) => t.status === 'APPROVED');
  }, [templates]);

  // Filter templates by category and search
  const filteredTemplates = useMemo(() => {
    return approvedTemplates.filter((t) => {
      const cat = (t.category || '').toUpperCase();
      const matchCat = activeCategory === 'ALL' || cat === activeCategory;
      if (!matchCat) return false;

      if (!searchQuery.trim()) return true;

      const q = searchQuery.toLowerCase().trim();
      const matchName = t.name.toLowerCase().includes(q);
      const matchLang = t.language.toLowerCase().includes(q);
      const matchCatText = cat.toLowerCase().includes(q);
      const matchComp = (t.components || []).some(
        (c) => c.text && c.text.toLowerCase().includes(q)
      );

      return matchName || matchLang || matchCatText || matchComp;
    });
  }, [approvedTemplates, activeCategory, searchQuery]);

  // Auto-select template on mount or filter change if needed
  const prevFilterRef = useRef({ activeCategory, searchQuery, isOpen });
  useEffect(() => {
    if (!isOpen) return;
    const filterChanged =
      prevFilterRef.current.activeCategory !== activeCategory ||
      prevFilterRef.current.searchQuery !== searchQuery ||
      !prevFilterRef.current.isOpen;
    prevFilterRef.current = { activeCategory, searchQuery, isOpen };

    if (!selectedTemplateId) {
      if (filteredTemplates.length > 0) {
        setSelectedTemplateId(filteredTemplates[0]._id);
      } else if (approvedTemplates.length > 0) {
        setSelectedTemplateId(approvedTemplates[0]._id);
      }
    } else if (filterChanged) {
      if (filteredTemplates.length > 0 && !filteredTemplates.some((t) => t._id === selectedTemplateId)) {
        setSelectedTemplateId(filteredTemplates[0]._id);
      }
    }
  }, [isOpen, activeCategory, searchQuery, filteredTemplates, approvedTemplates, selectedTemplateId]);

  // Selected template object
  const selectedTemplate = useMemo(() => {
    return approvedTemplates.find((t) => t._id === selectedTemplateId) || null;
  }, [approvedTemplates, selectedTemplateId]);

  // Variable count
  const variableCount = useMemo(() => {
    if (!selectedTemplate) return 0;
    return computeVariableCount(selectedTemplate);
  }, [selectedTemplate]);

  // Header component info
  const headerComp = useMemo(
    () => selectedTemplate?.components?.find((c) => c.type === 'HEADER'),
    [selectedTemplate]
  );
  const isImageHeader = headerComp?.format === 'IMAGE';
  const isVideoHeader = headerComp?.format === 'VIDEO';
  const isDocHeader = headerComp?.format === 'DOCUMENT';
  const isMediaHeader = isImageHeader || isVideoHeader || isDocHeader;
  const headerFormat = headerComp?.format;

  // Carousel & Limited Time Offer info
  const carouselComp = useMemo(
    () => selectedTemplate?.components?.find((c) => c.type === 'CAROUSEL'),
    [selectedTemplate]
  );
  const carouselCardsCount = (carouselComp as any)?.cards?.length || 0;

  const offerComp = useMemo(
    () => selectedTemplate?.components?.find((c) => c.type === 'LIMITED_TIME_OFFER'),
    [selectedTemplate]
  );
  const hasCopyCodeButton = useMemo(() => {
    const buttonsComp = selectedTemplate?.components?.find((c) => c.type === 'BUTTONS');
    return (
      Array.isArray(buttonsComp?.buttons) &&
      buttonsComp.buttons.some((b: any) => String(b.type || '').toUpperCase() === 'COPY_CODE')
    );
  }, [selectedTemplate]);

  // Authoritative defaults derived from template or cached from /api/templates/:id/defaults
  const activeDefaults = useMemo(() => {
    if (!selectedTemplate) return null;
    return templateDefaultsMap[selectedTemplate._id] || selectedTemplate.defaults || null;
  }, [selectedTemplate, templateDefaultsMap]);

  // On-demand defaults fetch if selected template lacks defaults
  useEffect(() => {
    if (!selectedTemplate?._id) return;
    if (selectedTemplate.defaults && (selectedTemplate.defaults.variables || selectedTemplate.defaults.headerMedia)) {
      return;
    }
    if (templateDefaultsMap[selectedTemplate._id]) return;

    let isMounted = true;
    api.templates
      .getTemplateDefaults(selectedTemplate._id)
      .then((res) => {
        if (isMounted && res.success && res.defaults) {
          setTemplateDefaultsMap((prev) => ({
            ...prev,
            [selectedTemplate._id]: res.defaults,
          }));
        }
      })
      .catch((err) => {
        console.warn('Failed to fetch template defaults on-demand:', err.message);
      });

    return () => {
      isMounted = false;
    };
  }, [selectedTemplate?._id, selectedTemplate?.defaults, templateDefaultsMap]);

  const prevTemplateIdRef = useRef<string | null>(null);

  // Synchronize template states on template switch or async defaults hydration
  useEffect(() => {
    if (!selectedTemplate) {
      setModalError(null);
      setUploadError(null);
      setParamErrors({});
      setParameters([]);
      setUploadedMedia(null);
      setTemplateHeaderImage('');
      setTemplateCouponCode('');
      setTemplateOfferHours(48);
      setTemplateCarouselCardInputs([]);
      prevTemplateIdRef.current = null;
      return;
    }

    const isTemplateSwitch = prevTemplateIdRef.current !== selectedTemplate._id;
    prevTemplateIdRef.current = selectedTemplate._id;

    const defaultsVars = activeDefaults?.variables || selectedTemplate.defaults?.variables;
    const bodyComp = selectedTemplate.components?.find((c) => c.type === 'BODY');
    const fallbackExamples = Array.isArray(bodyComp?.example?.body_text?.[0])
      ? bodyComp!.example!.body_text![0]
      : [];

    const defaultMedia = activeDefaults?.headerMedia || selectedTemplate.defaults?.headerMedia;
    const mediaAsset = selectedTemplate.mediaAsset;
    const mediaAssetId =
      defaultMedia?.mediaAssetId ||
      selectedTemplate.mediaAssetId ||
      mediaAsset?.mediaAssetId;

    if (isTemplateSwitch) {
      // 1. Template switched: clean reset of errors and inputs
      setModalError(null);
      setUploadError(null);
      setParamErrors({});

      // Parameters
      if (variableCount > 0) {
        const initialParams: string[] = [];
        for (let i = 0; i < variableCount; i++) {
          const key = String(i + 1);
          const defVal =
            defaultsVars?.[key] !== undefined && defaultsVars[key] !== null && String(defaultsVars[key]).trim() !== ''
              ? String(defaultsVars[key])
              : (fallbackExamples[i] || '');
          initialParams.push(defVal);
        }
        setParameters(initialParams);
      } else {
        setParameters([]);
      }

      // Header Media
      if (isMediaHeader && (defaultMedia || mediaAsset || mediaAssetId)) {
        const url =
          defaultMedia?.url ||
          mediaAsset?.url ||
          (mediaAssetId ? `/api/templates/media/${mediaAssetId}` : undefined);
        const filename =
          defaultMedia?.originalFilename ||
          mediaAsset?.originalFilename ||
          `Saved Template ${headerFormat || 'Image'}`;

        setUploadedMedia({
          url,
          previewUrl: url,
          mediaAssetId: mediaAssetId ? String(mediaAssetId) : undefined,
          originalFilename: filename,
          sizeBytes: defaultMedia?.sizeBytes || mediaAsset?.sizeBytes,
          detectedMimeType: defaultMedia?.detectedMimeType || mediaAsset?.detectedMimeType,
          isDefault: true,
        });
        setTemplateHeaderImage(url || '');
      } else {
        setUploadedMedia(null);
        setTemplateHeaderImage('');
      }

      // Offer & Coupon
      if (offerComp) {
        setTemplateOfferHours(activeDefaults?.offerHours || selectedTemplate.defaults?.offerHours || 48);
      } else {
        setTemplateOfferHours(48);
      }
      if (hasCopyCodeButton) {
        setTemplateCouponCode(activeDefaults?.couponCode || selectedTemplate.defaults?.couponCode || '');
      } else {
        setTemplateCouponCode('');
      }

      // Carousel Cards
      if (carouselCardsCount > 0) {
        const defaultCards = activeDefaults?.carouselCards || selectedTemplate.defaults?.carouselCards || [];
        const initialCards: string[] = [];
        for (let i = 0; i < carouselCardsCount; i++) {
          const defCard = defaultCards.find((c: any) => c.cardIndex === i);
          const compCard = (selectedTemplate.components?.find((c: any) => c.type === 'CAROUSEL')?.cards?.[i] as any);
          const cardUrl =
            defCard?.headerMedia?.url ||
            defCard?.mediaUrl ||
            (defCard?.headerMedia?.mediaAssetId ? `/api/templates/media/${defCard.headerMedia.mediaAssetId}` : '') ||
            compCard?.mediaUrl ||
            compCard?.components?.find((c: any) => c.type === 'HEADER')?.mediaUrl ||
            compCard?.components?.find((c: any) => c.type === 'HEADER')?.url ||
            (compCard?.mediaAssetId ? `/api/templates/media/${compCard.mediaAssetId}` : '') ||
            '';
          initialCards.push(cardUrl);
        }
        setTemplateCarouselCardInputs(initialCards);
      } else {
        setTemplateCarouselCardInputs([]);
      }
    } else {
      // 2. Same template: Async defaults arrived. Only fill untouched/empty fields, never overwrite user changes!
      if (defaultsVars && Object.keys(defaultsVars).length > 0 && variableCount > 0) {
        setParameters((prev) => {
          let hasDiff = false;
          const next = [...prev];
          while (next.length < variableCount) {
            next.push('');
            hasDiff = true;
          }
          for (let i = 0; i < variableCount; i++) {
            const key = String(i + 1);
            if (defaultsVars[key] !== undefined && (!next[i] || next[i].trim() === '')) {
              next[i] = String(defaultsVars[key]);
              hasDiff = true;
            }
          }
          return hasDiff ? next : prev;
        });
      }

      if (isMediaHeader && (defaultMedia || mediaAsset || mediaAssetId)) {
        setUploadedMedia((currMedia) => {
          // If user already uploaded an override file, preserve it
          if (currMedia && !currMedia.isDefault) return currMedia;

          const url =
            defaultMedia?.url ||
            mediaAsset?.url ||
            (mediaAssetId ? `/api/templates/media/${mediaAssetId}` : undefined);
          const filename =
            defaultMedia?.originalFilename ||
            mediaAsset?.originalFilename ||
            `Saved Template ${headerFormat || 'Image'}`;

          return {
            url,
            previewUrl: url,
            mediaAssetId: mediaAssetId ? String(mediaAssetId) : undefined,
            originalFilename: filename,
            sizeBytes: defaultMedia?.sizeBytes || mediaAsset?.sizeBytes,
            detectedMimeType: defaultMedia?.detectedMimeType || mediaAsset?.detectedMimeType,
            isDefault: true,
          };
        });
        setTemplateHeaderImage((currImg) => {
          if (currImg && currImg.trim() !== '') return currImg;
          return defaultMedia?.url || mediaAsset?.url || (mediaAssetId ? `/api/templates/media/${mediaAssetId}` : '');
        });
      }

      if (hasCopyCodeButton && activeDefaults?.couponCode) {
        setTemplateCouponCode((curr) => curr || activeDefaults.couponCode);
      }
      if (offerComp && activeDefaults?.offerHours) {
        setTemplateOfferHours((curr) => (curr === 48 ? activeDefaults.offerHours : curr));
      }
      if (carouselCardsCount > 0 && activeDefaults?.carouselCards) {
        setTemplateCarouselCardInputs((prev) => {
          const next = [...prev];
          let changed = false;
          for (let i = 0; i < carouselCardsCount; i++) {
            if (!next[i] || next[i].trim() === '') {
              const defCard = activeDefaults.carouselCards.find((c: any) => c.cardIndex === i);
              const cardUrl = defCard?.headerMedia?.url || (defCard?.headerMedia?.mediaAssetId ? `/api/templates/media/${defCard.headerMedia.mediaAssetId}` : '');
              if (cardUrl) {
                next[i] = cardUrl;
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      }
    }
  }, [
    selectedTemplate,
    selectedTemplateId,
    variableCount,
    isMediaHeader,
    headerFormat,
    offerComp,
    hasCopyCodeButton,
    carouselCardsCount,
    activeDefaults,
  ]);

  // Contact data for quick-fills
  const contact = conversation?.contactId as any;
  const fullName = contact?.name || '';
  const firstName = fullName ? fullName.trim().split(/\s+/)[0] : '';
  const email = contact?.email || '';
  const phone = contact?.phone || '';

  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  const tomorrowStr = useMemo(() => {
    const d = new Date(Date.now() + 86400000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  // Quick-fill action
  const handleQuickFill = (value: string) => {
    if (!value) return;
    const targetIdx =
      focusedParamIndex >= 0 && focusedParamIndex < variableCount
        ? focusedParamIndex
        : parameters.findIndex((p) => !p.trim()) >= 0
        ? parameters.findIndex((p) => !p.trim())
        : 0;

    setParameters((prev) => {
      const next = [...prev];
      next[targetIdx] = value;
      return next;
    });

    setParamErrors((prev) => {
      const next = { ...prev };
      delete next[targetIdx];
      return next;
    });
  };

  // Media file upload handler
  const handleFileUpload = async (file: File) => {
    setUploadError(null);

    const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase();
    const prohibitedExts = [
      '.exe', '.bat', '.cmd', '.sh', '.bin', '.msi', '.dll', '.com',
      '.vbs', '.js', '.ts', '.py', '.scr', '.jar', '.apk'
    ];
    if (prohibitedExts.includes(ext)) {
      setUploadError(`File extension "${ext}" is prohibited for security reasons.`);
      return;
    }

    let maxBytes = 100 * 1024 * 1024; // 100MB
    if (headerFormat === 'IMAGE') maxBytes = 5 * 1024 * 1024;
    else if (headerFormat === 'VIDEO') maxBytes = 16 * 1024 * 1024;

    if (file.size > maxBytes) {
      setUploadError(`File size exceeds maximum permitted (${(maxBytes / (1024 * 1024)).toFixed(0)} MB).`);
      return;
    }

    const previewUrl = URL.createObjectURL(file);

    try {
      setIsUploadingMedia(true);
      const formData = new FormData();
      formData.append('media', file);
      if (headerFormat) {
        formData.append('headerFormat', headerFormat);
      }

      const res = await api.templates.uploadMedia(formData);
      if (res.success && res.asset) {
        setUploadedMedia({
          file,
          previewUrl,
          originalFilename: res.asset.originalFilename || file.name,
          sizeBytes: res.asset.sizeBytes || file.size,
          detectedMimeType: res.asset.detectedMimeType || file.type,
          mediaAssetId: res.asset.mediaAssetId,
          url: res.asset.url,
          isDefault: false,
        });
        if (res.asset.url) {
          setTemplateHeaderImage(res.asset.url);
        }
      } else {
        setUploadedMedia({
          file,
          previewUrl,
          originalFilename: file.name,
          sizeBytes: file.size,
          detectedMimeType: file.type,
          isDefault: false,
        });
      }
    } catch (err: any) {
      console.warn('Backend media upload fallback to local preview:', err.message);
      setUploadedMedia({
        file,
        previewUrl,
        originalFilename: file.name,
        sizeBytes: file.size,
        detectedMimeType: file.type,
        isDefault: false,
      });
    } finally {
      setIsUploadingMedia(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileUpload(file);
  };

  const handleRemoveMedia = () => {
    if (uploadedMedia?.previewUrl && !uploadedMedia.isDefault) {
      URL.revokeObjectURL(uploadedMedia.previewUrl);
    }

    // If removing an override, revert to saved template default if one exists
    const defaultMedia = activeDefaults?.headerMedia || selectedTemplate?.defaults?.headerMedia;
    const mediaAssetId =
      defaultMedia?.mediaAssetId ||
      selectedTemplate?.mediaAssetId ||
      selectedTemplate?.mediaAsset?.mediaAssetId;

    if (!uploadedMedia?.isDefault && (defaultMedia || mediaAssetId)) {
      const url =
        defaultMedia?.url ||
        selectedTemplate?.mediaAsset?.url ||
        (mediaAssetId ? `/api/templates/media/${mediaAssetId}` : undefined);

      setUploadedMedia({
        url,
        previewUrl: url,
        mediaAssetId: mediaAssetId ? String(mediaAssetId) : undefined,
        originalFilename: defaultMedia?.originalFilename || `Saved Template ${headerFormat || 'Image'}`,
        sizeBytes: defaultMedia?.sizeBytes,
        detectedMimeType: defaultMedia?.detectedMimeType,
        isDefault: true,
      });
      if (url) setTemplateHeaderImage(url);
    } else {
      setUploadedMedia(null);
      setTemplateHeaderImage('');
    }
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Preview computation
  const preview = useMemo(() => {
    if (!selectedTemplate) return null;

    let header: string | undefined;
    let body = '';
    let footer: string | undefined;
    const buttons: Array<{ type: string; text: string; phone_number?: string; url?: string }> = [];

    const substitute = (rawText: string) =>
      rawText.replace(/\{\{(\d+)\}\}/g, (_match, digits) => {
        const idx = parseInt(digits, 10) - 1;
        const val = parameters[idx];
        return val && val.trim() !== '' ? val : `{{${digits}}}`;
      });

    if (selectedTemplate.components) {
      for (const comp of selectedTemplate.components) {
        if (comp.type === 'HEADER' && comp.text) {
          header = substitute(comp.text);
        } else if (comp.type === 'BODY' && comp.text) {
          body = substitute(comp.text);
        } else if (comp.type === 'FOOTER' && comp.text) {
          footer = substitute(comp.text);
        } else if (comp.type === 'BUTTONS' && Array.isArray(comp.buttons)) {
          for (const btn of comp.buttons) {
            buttons.push({
              type: btn.type,
              text: btn.text,
              phone_number: btn.phone_number || (btn as any).phoneNumber,
              url: btn.url,
            });
          }
        }
      }
    }

    return { header, body, footer, buttons };
  }, [selectedTemplate, parameters]);

  // Submit action
  const handleSend = async () => {
    if (!selectedTemplate) return;

    // Validate parameters
    const errors: Record<number, string> = {};
    for (let i = 0; i < variableCount; i++) {
      if (!parameters[i] || !parameters[i].trim()) {
        errors[i] = 'Value is required';
      }
    }

    if (Object.keys(errors).length > 0) {
      setParamErrors(errors);
      setModalError('Please fill in all required template parameters.');
      return;
    }

    setParamErrors({});
    setModalError(null);
    setLocalSending(true);

    try {
      const isExternalUrl = (url?: string) =>
        typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));

      const extractMediaAssetId = (val?: string) => {
        if (!val || typeof val !== 'string') return undefined;
        const apiMatch = val.match(/\/api\/templates\/media\/([0-9a-fA-F]{24})/);
        if (apiMatch) return apiMatch[1];
        if (/^[0-9a-fA-F]{24}$/.test(val.trim())) return val.trim();
        return undefined;
      };

      const resolvedHeaderUrl = isExternalUrl(uploadedMedia?.url)
        ? uploadedMedia?.url
        : isExternalUrl(templateHeaderImage)
        ? templateHeaderImage
        : undefined;

      const resolvedMediaAssetId =
        uploadedMedia?.mediaAssetId ||
        extractMediaAssetId(uploadedMedia?.url) ||
        extractMediaAssetId(templateHeaderImage) ||
        activeDefaults?.headerMedia?.mediaAssetId ||
        selectedTemplate.defaults?.headerMedia?.mediaAssetId ||
        selectedTemplate.mediaAssetId ||
        selectedTemplate.mediaAsset?.mediaAssetId ||
        undefined;

      const headerImagePayload = isImageHeader && (resolvedHeaderUrl || resolvedMediaAssetId)
        ? {
            mediaUrl: resolvedHeaderUrl,
            mediaId: resolvedMediaAssetId,
            id: resolvedMediaAssetId,
          }
        : undefined;

      const headerMediaPayload = isMediaHeader && (resolvedHeaderUrl || resolvedMediaAssetId)
        ? {
            type: headerFormat as any,
            mediaUrl: resolvedHeaderUrl,
            mediaId: resolvedMediaAssetId,
            id: resolvedMediaAssetId,
            filename: uploadedMedia?.originalFilename || activeDefaults?.headerMedia?.originalFilename || selectedTemplate.defaults?.headerMedia?.originalFilename || undefined,
          }
        : undefined;

      const payload: SendHumanMessagePayload = {
        type: 'TEMPLATE',
        templateId: selectedTemplate._id,
        templateName: selectedTemplate.name,
        language: selectedTemplate.language,
        parameters: parameters.map((p) => (p || '').trim()),
        headerImage: headerImagePayload,
        headerMedia: headerMediaPayload,
        couponCode: hasCopyCodeButton && templateCouponCode.trim() ? templateCouponCode.trim() : undefined,
        offerHours: offerComp && templateOfferHours ? templateOfferHours : undefined,
        carouselCards:
          carouselCardsCount > 0
            ? templateCarouselCardInputs.map((val, idx) => {
                const defCard = selectedTemplate.defaults?.carouselCards?.find((c) => c.cardIndex === idx);
                const compCard = (selectedTemplate.components?.find((c: any) => c.type === 'CAROUSEL')?.cards?.[idx] as any);
                const effectiveVal =
                  val && val.trim() !== ''
                    ? val.trim()
                    : defCard?.headerMedia?.url ||
                      defCard?.mediaUrl ||
                      (defCard?.headerMedia?.mediaAssetId ? `/api/templates/media/${defCard.headerMedia.mediaAssetId}` : '') ||
                      compCard?.mediaUrl ||
                      (compCard?.mediaAssetId ? `/api/templates/media/${compCard.mediaAssetId}` : '') ||
                      '';
                const extUrl = isExternalUrl(effectiveVal) ? effectiveVal : undefined;
                const assetId =
                  extractMediaAssetId(effectiveVal) ||
                  defCard?.headerMedia?.mediaAssetId ||
                  compCard?.mediaAssetId;
                return {
                  cardIndex: idx,
                  headerImage: {
                    mediaUrl: extUrl,
                    ...(assetId ? { mediaId: assetId, id: assetId } : {}),
                  },
                };
              })
            : undefined,
      };

      await onSendTemplate(payload);
      onClose();
    } catch (err: any) {
      setModalError(err.message || 'Failed to send template message');
    } finally {
      setLocalSending(false);
    }
  };

  if (!isOpen) return null;

  const activeSending = isSending || localSending;
  const activeError = modalError || error;

  return (
    <div
      className="send-template-modal-backdrop"
      onClick={onClose}
      data-testid="send-template-modal-backdrop"
    >
      <div
        className="send-template-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="send-template-modal-title"
        data-testid="send-template-modal"
      >
        {/* Modal Header */}
        <div className="send-template-modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <h3 id="send-template-modal-title" className="send-template-modal-title">
              <FileText size={18} />
              <span>Send a Template</span>
            </h3>
            {selectedTemplate && (
              <span className="modal-header-badge" data-testid="selected-template-badge">
                {selectedTemplate.name}
              </span>
            )}
          </div>
          <button
            type="button"
            className="send-template-modal-close"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <div
          className="send-template-modal-body"
          data-testid="template-composer-flow"
        >
          {/* Active Error Feedback */}
          {activeError && (
            <div
              className="modal-error-banner"
              role="alert"
              data-testid="composer-error-banner"
            >
              <AlertCircle size={16} style={{ flexShrink: 0 }} />
              <span>{activeError}</span>
            </div>
          )}

          {/* Search bar */}
          <div className="template-modal-search">
            <Search size={15} className="template-modal-search-icon" />
            <input
              type="text"
              className="template-modal-search-input"
              placeholder="Search templates by name..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search templates by name"
              data-testid="template-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                className="template-modal-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Category Tabs */}
          <div className="template-modal-categories" role="tablist">
            {(['UTILITY', 'MARKETING', 'AUTHENTICATION', 'ALL'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={activeCategory === cat}
                className={`template-category-tab ${activeCategory === cat ? 'active' : ''}`}
                onClick={() => setActiveCategory(cat)}
                data-testid={`template-tab-${cat.toLowerCase()}`}
              >
                {cat === 'ALL' ? 'All' : cat.charAt(0) + cat.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          {/* Hidden select for test and programmatic compatibility */}
          <select
            id="template-select"
            data-testid="template-select"
            value={selectedTemplateId}
            onChange={(e) => {
              const newId = e.target.value;
              setSelectedTemplateId(newId);
              const found = approvedTemplates.find((t) => t._id === newId);
              if (found && found.category) {
                const cat = found.category.toUpperCase() as any;
                if (activeCategory !== 'ALL' && activeCategory !== cat) {
                  setActiveCategory(cat);
                }
              }
              setModalError(null);
            }}
            style={{ display: 'none' }}
          >
            {approvedTemplates.map((t) => (
              <option key={t._id} value={t._id}>
                {t.name} ({t.language}) — {t.category}
              </option>
            ))}
          </select>

          {/* Template Selection List */}
          <div className="template-modal-list-section">
            <div className="template-modal-list-label">
              Approved Templates ({filteredTemplates.length})
            </div>

            {isLoadingTemplates && approvedTemplates.length === 0 ? (
              <div style={{ padding: '1.25rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                <Loader2 size={16} className="animate-spin" style={{ display: 'inline', marginRight: 6 }} />
                Loading approved WhatsApp templates...
              </div>
            ) : filteredTemplates.length === 0 ? (
              <div className="template-modal-empty" data-testid="empty-templates-state">
                <FileText size={28} />
                <strong>No Approved WhatsApp Templates Available</strong>
                <span>
                  {searchQuery || activeCategory !== 'ALL'
                    ? 'No approved templates match your search or selected category filter.'
                    : 'There are no approved WhatsApp templates registered for this account.'}
                </span>
              </div>
            ) : (
              <div className="template-modal-list" data-testid="template-modal-list">
                {filteredTemplates.map((tpl) => {
                  const isSelected = tpl._id === selectedTemplateId;
                  const vCount = computeVariableCount(tpl);
                  const hComp = tpl.components?.find((c) => c.type === 'HEADER');
                  const headerType = hComp?.format || (hComp?.text ? 'Text' : 'None');

                  return (
                    <div
                      key={tpl._id}
                      className={`template-list-item ${isSelected ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedTemplateId(tpl._id);
                        setModalError(null);
                      }}
                      data-testid={`template-item-${tpl.name}`}
                    >
                      <div className="template-item-main">
                        <span className="template-item-name">{tpl.name}</span>
                        <span className="template-item-meta">
                          {tpl.language} &bull; {tpl.category} &bull; {headerType}
                        </span>
                      </div>
                      <div className="template-item-right">
                        {vCount > 0 && (
                          <span className="template-item-vars-badge">
                            {vCount} {vCount === 1 ? 'var' : 'vars'}
                          </span>
                        )}
                        {isSelected && <Check size={16} className="template-item-selected-check" />}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Dynamic Variable Inputs & Quick-Fill */}
          {selectedTemplate && variableCount > 0 && (
            <div className="template-modal-variables-section" data-testid="template-params-section">
              <div className="variables-header-row">
                <span className="variables-title">
                  Required Parameters ({variableCount}):
                </span>

                {/* Quick-Fill Buttons */}
                <div className="quick-fill-toolbar">
                  <span className="quick-fill-label">
                    <Sparkles size={11} /> Quick-fill:
                  </span>
                  <button
                    type="button"
                    className="quick-fill-chip"
                    onClick={() => handleQuickFill(fullName)}
                    disabled={!fullName}
                    title={fullName ? `Insert: ${fullName}` : 'No contact name recorded'}
                    data-testid="quick-fill-fullname"
                  >
                    Full name
                  </button>
                  <button
                    type="button"
                    className="quick-fill-chip"
                    onClick={() => handleQuickFill(firstName)}
                    disabled={!firstName}
                    title={firstName ? `Insert: ${firstName}` : 'No first name recorded'}
                    data-testid="quick-fill-firstname"
                  >
                    First name
                  </button>
                  <button
                    type="button"
                    className="quick-fill-chip"
                    onClick={() => handleQuickFill(phone)}
                    disabled={!phone}
                    title={phone ? `Insert: ${phone}` : 'No phone recorded'}
                    data-testid="quick-fill-phone"
                  >
                    Phone
                  </button>
                  <button
                    type="button"
                    className="quick-fill-chip"
                    onClick={() => handleQuickFill(email)}
                    disabled={!email}
                    title={email ? `Insert: ${email}` : 'No email recorded for this contact'}
                    data-testid="quick-fill-email"
                  >
                    Email
                  </button>
                  <button
                    type="button"
                    className="quick-fill-chip"
                    onClick={() => handleQuickFill(todayStr)}
                    title={`Insert today's date: ${todayStr}`}
                    data-testid="quick-fill-today"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className="quick-fill-chip"
                    onClick={() => handleQuickFill(tomorrowStr)}
                    title={`Insert tomorrow's date: ${tomorrowStr}`}
                    data-testid="quick-fill-tomorrow"
                  >
                    Tomorrow
                  </button>
                </div>
              </div>

              {/* Dynamic Parameter Inputs */}
              {Array.from({ length: variableCount }).map((_, idx) => (
                <div key={idx} className="variable-input-row">
                  <label
                    htmlFor={`template-param-${idx + 1}`}
                    className="variable-input-label"
                  >
                    <span>Parameter {`{{${idx + 1}}}`} *</span>
                  </label>
                  <input
                    id={`template-param-${idx + 1}`}
                    data-testid={`template-param-input-${idx + 1}`}
                    type="text"
                    className={`variable-input-field ${paramErrors[idx] ? 'has-error' : ''}`}
                    placeholder={`Value for {{${idx + 1}}}`}
                    value={parameters[idx] || ''}
                    onFocus={() => setFocusedParamIndex(idx)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setParameters((prev) => {
                        const copy = [...prev];
                        copy[idx] = val;
                        return copy;
                      });
                      if (paramErrors[idx]) {
                        setParamErrors((prev) => {
                          const copy = { ...prev };
                          delete copy[idx];
                          return copy;
                        });
                      }
                    }}
                    maxLength={1024}
                  />
                  {paramErrors[idx] && (
                    <span className="variable-error-text">{paramErrors[idx]}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Optional Media Attachment */}
          {selectedTemplate && isMediaHeader && (
            <div className="template-modal-media-section">
              <div className="media-section-header">
                <strong>{headerFormat} Attachment</strong>
                <span className="media-section-subtitle">
                  Optional — leave empty to send the template's default media.
                </span>
              </div>

              {uploadError && (
                <div className="modal-error-banner" style={{ padding: '0.4rem 0.6rem' }}>
                  <AlertCircle size={14} />
                  <span>{uploadError}</span>
                </div>
              )}

              {uploadedMedia ? (
                <div
                  className={`uploaded-media-card ${uploadedMedia.isDefault ? 'is-default-media' : 'is-override-media'}`}
                  data-testid="uploaded-media-card"
                >
                  <div className="uploaded-media-left">
                    {uploadedMedia.previewUrl && isImageHeader ? (
                      <img
                        src={uploadedMedia.previewUrl}
                        alt="Uploaded preview"
                        className="uploaded-media-thumb"
                        data-testid="uploaded-media-preview-image"
                      />
                    ) : (
                      <div className="uploaded-media-icon">
                        {isDocHeader ? <FileText size={18} /> : isVideoHeader ? <Film size={18} /> : <ImageIcon size={18} />}
                      </div>
                    )}
                    <div className="uploaded-media-info">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <span className="uploaded-media-filename" title={uploadedMedia.originalFilename}>
                          {uploadedMedia.originalFilename}
                        </span>
                        {uploadedMedia.isDefault && (
                          <span
                            className="saved-media-indicator"
                            data-testid="saved-media-indicator"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              fontSize: '0.72rem',
                              fontWeight: 600,
                              color: '#10b981',
                              backgroundColor: 'rgba(16, 185, 129, 0.12)',
                              border: '1px solid rgba(16, 185, 129, 0.25)',
                              padding: '2px 7px',
                              borderRadius: '4px',
                            }}
                          >
                            <Check size={12} /> Using saved template {headerFormat?.toLowerCase() || 'image'}
                          </span>
                        )}
                        {!uploadedMedia.isDefault && (
                          <span
                            className="override-media-indicator"
                            data-testid="override-media-indicator"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              fontSize: '0.72rem',
                              fontWeight: 600,
                              color: '#38bdf8',
                              backgroundColor: 'rgba(56, 189, 248, 0.12)',
                              border: '1px solid rgba(56, 189, 248, 0.25)',
                              padding: '2px 7px',
                              borderRadius: '4px',
                            }}
                          >
                            Replacement attachment (this message only)
                          </span>
                        )}
                      </div>
                      {uploadedMedia.sizeBytes && (
                        <span className="uploaded-media-size">
                          {(uploadedMedia.sizeBytes / 1024).toFixed(1)} KB
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="uploaded-media-actions">
                    <button
                      type="button"
                      className="btn-media-action"
                      onClick={() => fileInputRef.current?.click()}
                      data-testid="btn-media-replace"
                    >
                      {uploadedMedia.isDefault ? 'Change Image' : 'Replace'}
                    </button>
                    <button
                      type="button"
                      className="btn-media-action remove"
                      onClick={handleRemoveMedia}
                      aria-label={uploadedMedia.isDefault ? 'Remove media' : 'Revert to default'}
                      title={uploadedMedia.isDefault ? 'Remove media' : 'Revert to saved template media'}
                      data-testid="btn-media-remove"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  className="media-dropzone"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={20} className="media-dropzone-icon" />
                  <span className="media-dropzone-prompt">
                    {isUploadingMedia ? (
                      <>
                        <Loader2 size={14} className="animate-spin" style={{ display: 'inline', marginRight: 4 }} />
                        Uploading to secure storage...
                      </>
                    ) : (
                      <>Click or drag & drop to upload {headerFormat?.toLowerCase()}</>
                    )}
                  </span>
                  <span className="media-dropzone-hint">
                    {isImageHeader ? 'JPEG, PNG, WebP up to 5MB' : isVideoHeader ? 'MP4, 3GP up to 16MB' : 'PDF, DOC, XLS up to 100MB'}
                  </span>
                </div>
              )}

              {/* Hidden file input */}
              <input
                type="file"
                ref={fileInputRef}
                style={{ display: 'none' }}
                accept={
                  isImageHeader
                    ? 'image/jpeg,image/png,image/webp'
                    : isVideoHeader
                    ? 'video/mp4,video/3gpp'
                    : 'application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt'
                }
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleFileUpload(file);
                }}
              />

              {/* URL or Media ID Fallback Input */}
              <div style={{ marginTop: '0.2rem' }}>
                <input
                  type="text"
                  className="variable-input-field"
                  placeholder="Or enter public HTTPS URL / Meta Media ID"
                  value={templateHeaderImage}
                  onChange={(e) => setTemplateHeaderImage(e.target.value)}
                  data-testid="composer-header-image-input"
                  style={{ fontSize: '0.75rem' }}
                />
              </div>
            </div>
          )}

          {/* Limited Time Offer & Coupon Code */}
          {selectedTemplate && (offerComp || hasCopyCodeButton) && (
            <div style={{ display: 'flex', gap: '0.5rem', backgroundColor: 'var(--bg-primary, #0f172a)', padding: '0.65rem 0.85rem', borderRadius: '8px', border: '1px solid var(--border-color, #1e293b)' }}>
              {hasCopyCodeButton && (
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted, #94a3b8)', marginBottom: '0.2rem' }}>
                    Coupon Code
                  </label>
                  <input
                    type="text"
                    className="variable-input-field"
                    placeholder="e.g. BERRIES20"
                    value={templateCouponCode}
                    onChange={(e) => setTemplateCouponCode(e.target.value)}
                    data-testid="composer-coupon-code-input"
                  />
                </div>
              )}
              {offerComp && (
                <div style={{ width: hasCopyCodeButton ? '140px' : '100%' }}>
                  <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted, #94a3b8)', marginBottom: '0.2rem' }}>
                    Offer Expiry (Hrs)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    className="variable-input-field"
                    value={templateOfferHours}
                    onChange={(e) => setTemplateOfferHours(parseInt(e.target.value, 10) || 48)}
                    data-testid="composer-offer-hours-input"
                  />
                </div>
              )}
            </div>
          )}

          {/* Carousel Cards Inputs */}
          {selectedTemplate && carouselCardsCount > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', backgroundColor: 'var(--bg-primary, #0f172a)', padding: '0.65rem 0.85rem', borderRadius: '8px', border: '1px solid var(--border-color, #1e293b)' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-primary, #f9fafb)' }}>
                Carousel Card Media ({carouselCardsCount} cards):
              </span>
              {Array.from({ length: carouselCardsCount }).map((_, cIdx) => (
                <div key={cIdx} style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                  <label style={{ fontSize: '0.72rem', color: 'var(--text-muted, #94a3b8)' }}>
                    Card #{cIdx + 1} Image URL
                  </label>
                  <input
                    type="text"
                    className="variable-input-field"
                    placeholder="https://... or Meta Media ID"
                    value={templateCarouselCardInputs[cIdx] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTemplateCarouselCardInputs((prev) => {
                        const copy = [...prev];
                        copy[cIdx] = val;
                        return copy;
                      });
                    }}
                    data-testid={`composer-carousel-card-input-${cIdx}`}
                  />
                </div>
              ))}
            </div>
          )}

          {/* Live WhatsApp Preview */}
          {selectedTemplate && preview && (
            <div className="template-modal-preview-section">
              <span className="preview-section-label">WhatsApp Live Preview</span>
              <div
                className="whatsapp-preview-container"
                data-testid="template-preview-card"
              >
                <div className="whatsapp-bubble">
                  {/* Media Header Preview */}
                  {isImageHeader && (
                    <div className="whatsapp-bubble-media">
                      <img
                        src={uploadedMedia?.previewUrl || templateHeaderImage || 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=400&q=80'}
                        alt="Header preview"
                      />
                    </div>
                  )}

                  {isDocHeader && (
                    <div className="whatsapp-bubble-doc">
                      <FileText size={22} className="whatsapp-bubble-doc-icon" />
                      <span className="whatsapp-bubble-doc-title">
                        {uploadedMedia?.originalFilename || 'Document_Attachment.pdf'}
                      </span>
                    </div>
                  )}

                  {isVideoHeader && (
                    <div className="whatsapp-bubble-video">
                      <Film size={28} />
                    </div>
                  )}

                  <div className="whatsapp-bubble-content">
                    {/* Text Header */}
                    {preview.header && (
                      <div className="whatsapp-bubble-header">{preview.header}</div>
                    )}

                    {/* Body */}
                    <div className="whatsapp-bubble-body">{preview.body}</div>

                    {/* Carousel Cards Preview */}
                    {carouselCardsCount > 0 && carouselComp && (
                      <div
                        className="modal-carousel-preview-slider"
                        data-testid="modal-carousel-preview-slider"
                        style={{
                          display: 'flex',
                          gap: '0.5rem',
                          overflowX: 'auto',
                          padding: '0.4rem 0',
                          margin: '0.4rem 0',
                        }}
                      >
                        {Array.from({ length: carouselCardsCount }).map((_, cIdx) => {
                          const cardComp = (carouselComp as any).cards?.[cIdx];
                          const cardHeader = cardComp?.components?.find((c: any) => c.type === 'HEADER');
                          const cardBody = cardComp?.components?.find((c: any) => c.type === 'BODY');
                          const cardButtons = cardComp?.components?.find((c: any) => c.type === 'BUTTONS');
                          const defCard = selectedTemplate.defaults?.carouselCards?.find((c: any) => c.cardIndex === cIdx);

                          const cardInputUrl = templateCarouselCardInputs[cIdx];
                          const resolvedCardImg =
                            cardInputUrl && cardInputUrl.trim() !== ''
                              ? cardInputUrl.trim()
                              : defCard?.headerMedia?.url ||
                                defCard?.mediaUrl ||
                                (defCard?.headerMedia?.mediaAssetId ? `/api/templates/media/${defCard.headerMedia.mediaAssetId}` : '') ||
                                cardComp?.mediaUrl ||
                                cardHeader?.mediaUrl ||
                                cardHeader?.url ||
                                (cardComp?.mediaAssetId ? `/api/templates/media/${cardComp.mediaAssetId}` : '') ||
                                '';

                          return (
                            <div
                              key={cIdx}
                              className="modal-carousel-preview-card"
                              data-testid={`modal-carousel-card-${cIdx}`}
                              style={{
                                flex: '0 0 160px',
                                width: '160px',
                                background: '#111b21',
                                border: '1px solid rgba(255, 255, 255, 0.08)',
                                borderRadius: '7px',
                                overflow: 'hidden',
                                display: 'flex',
                                flexDirection: 'column',
                                fontSize: '0.74rem',
                              }}
                            >
                              <div
                                style={{
                                  height: '90px',
                                  width: '100%',
                                  background: '#1f2c34',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  overflow: 'hidden',
                                }}
                                data-testid={`modal-carousel-card-${cIdx}-media`}
                              >
                                {resolvedCardImg ? (
                                  <img
                                    src={resolvedCardImg}
                                    alt={`Card ${cIdx + 1}`}
                                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                    onError={(e) => {
                                      (e.currentTarget as HTMLElement).style.display = 'none';
                                      const p = (e.currentTarget as HTMLElement).parentElement;
                                      if (p) {
                                        p.innerHTML = `<span style="color:#94a3b8;font-size:0.68rem;">Card ${cIdx + 1} Image</span>`;
                                      }
                                    }}
                                  />
                                ) : (
                                  <div style={{ color: '#94a3b8', fontSize: '0.68rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                                    <ImageIcon size={18} style={{ color: '#38bdf8' }} />
                                    <span>Card {cIdx + 1}</span>
                                  </div>
                                )}
                              </div>
                              {cardBody?.text && (
                                <div style={{ padding: '0.4rem 0.5rem', color: '#e2e8f0', flex: 1, whiteSpace: 'pre-wrap' }}>
                                  {cardBody.text}
                                </div>
                              )}
                              {cardButtons?.buttons && cardButtons.buttons.length > 0 && (
                                <div style={{ borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
                                  {cardButtons.buttons.map((b: any, bIdx: number) => (
                                    <div
                                      key={bIdx}
                                      style={{
                                        padding: '0.3rem 0.45rem',
                                        textAlign: 'center',
                                        color: '#38bdf8',
                                        fontSize: '0.68rem',
                                        fontWeight: 600,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '0.25rem',
                                        borderBottom: bIdx < cardButtons.buttons.length - 1 ? '1px solid rgba(255, 255, 255, 0.05)' : 'none',
                                      }}
                                    >
                                      {b.type === 'URL' && <ExternalLink size={10} />}
                                      {b.type === 'PHONE_NUMBER' && <Phone size={10} />}
                                      {b.type !== 'URL' && b.type !== 'PHONE_NUMBER' && <Reply size={10} />}
                                      <span>{b.text}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Footer */}
                    {preview.footer && (
                      <div className="whatsapp-bubble-footer">{preview.footer}</div>
                    )}

                    {/* Timestamp & Sent check */}
                    <div className="whatsapp-bubble-meta">
                      <span>{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      <CheckCheck size={14} style={{ color: '#53bdeb' }} />
                    </div>
                  </div>

                  {/* Buttons */}
                  {preview.buttons.length > 0 && (
                    <div className="whatsapp-bubble-buttons">
                      {preview.buttons.map((btn, bIdx) => (
                        <div key={bIdx} className="whatsapp-btn-action">
                          {btn.type === 'PHONE_NUMBER' && <Phone size={13} />}
                          {btn.type === 'URL' && <ExternalLink size={13} />}
                          {btn.type === 'COPY_CODE' && <Copy size={13} />}
                          <span>{btn.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="send-template-modal-footer">
          <span className="modal-footer-notice">
            WhatsApp template messages are logged and delivered in accordance with Meta policies.
          </span>

          <div className="modal-footer-buttons">
            <button
              type="button"
              className="btn-modal-cancel"
              onClick={onClose}
              disabled={activeSending}
              data-testid="modal-cancel-btn"
            >
              Cancel
            </button>

            <button
              type="button"
              className="btn-modal-send"
              onClick={handleSend}
              disabled={!selectedTemplate || activeSending}
              data-testid="send-template-btn"
            >
              {activeSending ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>Sending Template...</span>
                </>
              ) : (
                <>
                  <Send size={16} />
                  <span>Send Template</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
