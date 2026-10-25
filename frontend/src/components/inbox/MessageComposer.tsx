import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Send,
  Bookmark,
  AlertCircle,
  Loader2,
  FileText,
  Clock,
  RotateCw,
  MessageCircle,
  Paperclip,
  X,
  Image as ImageIcon,
  Film,
  Music,
} from 'lucide-react';
import type { Conversation, Template, SendHumanMessagePayload, CannedResponse } from '../../types';
import { api } from '../../api/client';
import { CannedResponsesModal } from './CannedResponsesModal';

export interface MessageComposerProps {
  conversation?: Conversation | null;
  onSendMessage: (payload: string | SendHumanMessagePayload) => Promise<void>;
  onSendMedia?: (formData: FormData) => Promise<void>;
  isOptedOut?: boolean;
  disabled?: boolean;
  error?: string | null;
  replyingToMessage?: import('../../types').Message | null;
  onCancelReply?: () => void;
}

export function computeVariableCount(template: Template): number {
  if (typeof template.variableCount === 'number' && template.variableCount >= 0) {
    return template.variableCount;
  }
  let maxVar = 0;
  if (template.components) {
    for (const comp of template.components) {
      if (comp.text && typeof comp.text === 'string') {
        const matches = comp.text.matchAll(/\{\{(\d+)\}\}/g);
        for (const match of matches) {
          const num = parseInt(match[1], 10);
          if (num > maxVar) maxVar = num;
        }
      }
    }
  }
  return maxVar;
}

export const MessageComposer: React.FC<MessageComposerProps> = ({
  conversation,
  onSendMessage,
  onSendMedia,
  isOptedOut = false,
  disabled = false,
  error = null,
  replyingToMessage = null,
  onCancelReply,
}) => {
  // Free-form state
  const [text, setText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isCannedModalOpen, setIsCannedModalOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  // Slash commands and canned responses state (Package 8)
  const [cannedResponses, setCannedResponses] = useState<CannedResponse[]>([]);
  const [isLoadingCanned, setIsLoadingCanned] = useState(false);
  const [cannedError, setCannedError] = useState<string | null>(null);
  const [slashState, setSlashState] = useState<{ query: string; startIndex: number; endIndex: number } | null>(null);
  const [selectedSlashIndex, setSelectedSlashIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Attachment state (Package 5)
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreviewUrl, setFilePreviewUrl] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT'>('DOCUMENT');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Template state
  const [templates, setTemplates] = useState<Template[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [parameters, setParameters] = useState<string[]>([]);
  const [isTemplateMode, setIsTemplateMode] = useState(false);

  // Authoritative window state from backend
  const [authoritativeWindow, setAuthoritativeWindow] = useState<{
    isWindowOpen: boolean;
    windowUntil: Date | null;
    canSendFreeForm: boolean;
    optedOut: boolean;
  } | null>(null);

  // Clock tick for local expiration countdown
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  // Compute live window status combining authoritative response and conversation timestamp
  const effectiveWindowUntil = useMemo(() => {
    if (authoritativeWindow?.windowUntil) {
      return authoritativeWindow.windowUntil;
    }
    if (conversation?.conversationWindowUntil) {
      return new Date(conversation.conversationWindowUntil);
    }
    return null;
  }, [authoritativeWindow?.windowUntil, conversation?.conversationWindowUntil]);

  const isWindowActive = useMemo(() => {
    // If no conversation was passed (e.g. standalone test/usage), default to active window
    if (!conversation) return true;
    if (!effectiveWindowUntil) return false;
    return effectiveWindowUntil.getTime() > now.getTime();
  }, [conversation, effectiveWindowUntil, now]);

  const contactOptedOut = Boolean(
    isOptedOut || authoritativeWindow?.optedOut || conversation?.contactId?.optedOut
  );

  // Fetch eligible templates and authoritative window state from backend
  const fetchEligibleTemplates = useCallback(async () => {
    if (!conversation?._id) return;

    setIsLoadingTemplates(true);
    try {
      const res = await api.inbox.getEligibleTemplates(conversation._id);
      if (res.success) {
        setTemplates(res.templates || []);
        setAuthoritativeWindow({
          isWindowOpen: Boolean(res.isWindowOpen),
          windowUntil: res.windowUntil ? new Date(res.windowUntil) : null,
          canSendFreeForm: Boolean(res.canSendFreeForm),
          optedOut: Boolean(res.optedOut),
        });

        // Automatically set first template as selected if none is selected
        if (res.templates && res.templates.length > 0 && !selectedTemplateId) {
          setSelectedTemplateId(res.templates[0]._id);
        }
      }
    } catch (err: any) {
      // Non-fatal, fallback to conversation properties
      console.warn('Failed to load eligible templates:', err.message);
    } finally {
      setIsLoadingTemplates(false);
    }
  }, [conversation?._id, selectedTemplateId]);

  useEffect(() => {
    fetchEligibleTemplates();
  }, [fetchEligibleTemplates]);

  // If contact opted out, show the disabled input row with opt-out alert.
  // Otherwise, if window is expired, force template mode.
  const effectiveTemplateMode = !contactOptedOut && (!isWindowActive || isTemplateMode);

  // Selected template object
  const selectedTemplate = useMemo(() => {
    return templates.find((t) => t._id === selectedTemplateId) || null;
  }, [templates, selectedTemplateId]);

  // Required parameter count for selected template
  const variableCount = useMemo(() => {
    if (!selectedTemplate) return 0;
    return computeVariableCount(selectedTemplate);
  }, [selectedTemplate]);

  // Ensure parameters array matches variableCount
  useEffect(() => {
    if (variableCount > 0) {
      setParameters((prev) => {
        const next = [...prev];
        if (next.length < variableCount) {
          while (next.length < variableCount) {
            next.push('');
          }
        } else if (next.length > variableCount) {
          next.length = variableCount;
        }
        return next;
      });
    } else {
      setParameters([]);
    }
  }, [variableCount]);

  const handleParamChange = (index: number, value: string) => {
    setParameters((prev) => {
      const copy = [...prev];
      copy[index] = value;
      return copy;
    });
  };

  // Preview renderer
  const preview = useMemo(() => {
    if (!selectedTemplate) return null;

    let header: string | undefined;
    let body = '';
    let footer: string | undefined;
    const buttons: Array<{ type: string; text: string }> = [];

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
            buttons.push({ type: btn.type, text: btn.text });
          }
        }
      }
    }

    return { header, body, footer, buttons };
  }, [selectedTemplate, parameters]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!isWindowActive) {
      setSendError('24-hour service window has expired. WhatsApp requires approved templates to contact customer.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    const mime = file.type.toLowerCase();
    const name = file.name.toLowerCase();
    const ext = name.substring(name.lastIndexOf('.'));

    const prohibitedExts = [
      '.exe',
      '.bat',
      '.cmd',
      '.sh',
      '.bin',
      '.msi',
      '.dll',
      '.com',
      '.vbs',
      '.js',
      '.ts',
      '.py',
      '.elf',
      '.scr',
      '.jar',
      '.apk',
      '.iso',
    ];
    if (prohibitedExts.includes(ext)) {
      setSendError(`File extension "${ext}" is prohibited for security reasons.`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    let type: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' = 'DOCUMENT';
    let maxBytes = 100 * 1024 * 1024; // 100 MB for documents

    if (mime.startsWith('image/')) {
      type = 'IMAGE';
      maxBytes = 5 * 1024 * 1024; // 5 MB
    } else if (mime.startsWith('video/') || ext === '.mp4' || ext === '.3gp') {
      type = 'VIDEO';
      maxBytes = 16 * 1024 * 1024; // 16 MB
    } else if (
      mime.startsWith('audio/') ||
      ext === '.mp3' ||
      ext === '.aac' ||
      ext === '.ogg' ||
      ext === '.amr'
    ) {
      type = 'AUDIO';
      maxBytes = 16 * 1024 * 1024; // 16 MB
    }

    if (file.size > maxBytes) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      const currentMb = (file.size / (1024 * 1024)).toFixed(1);
      setSendError(
        `Selected file (${currentMb} MB) exceeds maximum allowed limit of ${maxMb} MB for ${type} attachments.`
      );
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    setMediaType(type);
    setSelectedFile(file);
    setSendError(null);

    if (type === 'IMAGE') {
      const objUrl = URL.createObjectURL(file);
      setFilePreviewUrl(objUrl);
    } else {
      setFilePreviewUrl(null);
    }
  };

  const handleRemoveFile = () => {
    if (filePreviewUrl) {
      URL.revokeObjectURL(filePreviewUrl);
    }
    setSelectedFile(null);
    setFilePreviewUrl(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // Free-form send (handles both text and media)
  const handleFreeFormSend = async () => {
    if (isSending || disabled || contactOptedOut) return;

    if (!isWindowActive) {
      setSendError('24-hour service window has expired. An approved WhatsApp template is required.');
      return;
    }

    // Media attachment dispatch
    if (selectedFile) {
      setIsSending(true);
      setSendError(null);
      try {
        const formData = new FormData();
        formData.append('file', selectedFile);
        if (text.trim() && mediaType !== 'AUDIO') {
          formData.append('caption', text.trim());
        }
        formData.append('type', mediaType);
        if (replyingToMessage) {
          formData.append('replyToMessageId', replyingToMessage._id);
        }
        formData.append(
          'idempotencyKey',
          `inbox_media_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`
        );

        if (onSendMedia) {
          await onSendMedia(formData);
        } else if (conversation?._id) {
          await api.inbox.sendMedia(conversation._id, formData);
        }
        handleRemoveFile();
        setText('');
        if (onCancelReply) {
          onCancelReply();
        }
      } catch (err: any) {
        setSendError(err.message || 'Failed to send media attachment.');
      } finally {
        setIsSending(false);
      }
      return;
    }

    // Regular text dispatch
    const trimmed = text.trim();
    if (!trimmed) return;

    setIsSending(true);
    setSendError(null);
    try {
      if (replyingToMessage) {
        await onSendMessage({
          type: 'TEXT',
          message: trimmed,
          replyToMessageId: replyingToMessage._id,
        });
      } else {
        await onSendMessage(trimmed);
      }
      setText('');
      if (onCancelReply) {
        onCancelReply();
      }
    } catch (err: any) {
      setSendError(err.message || 'Failed to send message.');
    } finally {
      setIsSending(false);
    }
  };

  // Template send
  const handleTemplateSend = async () => {
    if (!selectedTemplate || isSending || disabled || contactOptedOut) return;

    // Validate parameters
    for (let i = 0; i < variableCount; i++) {
      const val = (parameters[i] || '').trim();
      if (!val) {
        setSendError(`Please provide a value for parameter {{${i + 1}}}`);
        return;
      }
      if (val.length > 1024) {
        setSendError(`Parameter {{${i + 1}}} exceeds maximum length of 1024 characters`);
        return;
      }
    }

    setIsSending(true);
    setSendError(null);
    try {
      const payload: SendHumanMessagePayload = {
        type: 'TEMPLATE',
        templateId: selectedTemplate._id,
        templateName: selectedTemplate.name,
        language: selectedTemplate.language,
        parameters: parameters.map((p) => p.trim()),
        idempotencyKey: `inbox_tpl_${selectedTemplate._id}_${Date.now()}`,
        ...(replyingToMessage ? { replyToMessageId: replyingToMessage._id } : {}),
      };
      await onSendMessage(payload);
      // Reset parameters
      setParameters(new Array(variableCount).fill(''));
      if (onCancelReply) {
        onCancelReply();
      }
    } catch (err: any) {
      setSendError(err.message || 'Failed to send template message.');
    } finally {
      setIsSending(false);
    }
  };

  // Fetch canned responses for slash commands
  const fetchCannedResponses = useCallback(async () => {
    setIsLoadingCanned(true);
    setCannedError(null);
    try {
      const res = await api.inbox.listCannedResponses();
      if (res && res.success && Array.isArray(res.cannedResponses)) {
        setCannedResponses(res.cannedResponses);
      }
    } catch (err: any) {
      setCannedError(err.message || 'Failed to load canned responses.');
    } finally {
      setIsLoadingCanned(false);
    }
  }, []);

  useEffect(() => {
    fetchCannedResponses();
  }, [fetchCannedResponses]);

  // Detect whether the cursor is right after a word-boundary slash shortcut
  const detectSlashTrigger = (val: string, pos: number) => {
    const textBefore = val.slice(0, pos);
    const match = /(?:^|\s)\/([a-zA-Z0-9_-]*)$/.exec(textBefore);
    if (match) {
      const triggerOffset = match[0].startsWith('/') ? 0 : 1;
      return {
        query: match[1],
        startIndex: match.index + triggerOffset,
        endIndex: pos,
      };
    }
    return null;
  };

  // Filter matching canned responses based on slash query
  const matchingCanned = useMemo(() => {
    if (!slashState) return [];
    const q = slashState.query.toLowerCase().trim();
    if (!q) return cannedResponses;
    return cannedResponses
      .filter((c) => {
        const shortcut = (c.shortcut || '').toLowerCase().replace(/^\//, '');
        const name = (c.name || c.title || '').toLowerCase();
        const content = (c.content || '').toLowerCase();
        return shortcut.includes(q) || name.includes(q) || content.includes(q);
      })
      .sort((a, b) => {
        const aShort = (a.shortcut || '').toLowerCase().replace(/^\//, '');
        const bShort = (b.shortcut || '').toLowerCase().replace(/^\//, '');
        const aStarts = aShort.startsWith(q);
        const bStarts = bShort.startsWith(q);
        if (aStarts && !bStarts) return -1;
        if (!aStarts && bStarts) return 1;
        return 0;
      });
  }, [slashState, cannedResponses]);

  // Replace shortcut with canned response content and preserve surrounding text
  const applySlashSuggestion = (suggestion: CannedResponse) => {
    if (!slashState) return;
    const before = text.slice(0, slashState.startIndex);
    const after = text.slice(slashState.endIndex);
    const newText = `${before}${suggestion.content}${after}`;
    setText(newText);
    setSlashState(null);
    setSelectedSlashIndex(0);

    setTimeout(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        const newPos = before.length + suggestion.content.length;
        textareaRef.current.setSelectionRange(newPos, newPos);
      }
    }, 0);
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setText(val);
    const cursorPos = e.target.selectionStart;
    const trigger = detectSlashTrigger(val, cursorPos);
    setSlashState(trigger);
    setSelectedSlashIndex(0);
  };

  const handleCursorCheck = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const target = e.currentTarget;
    const cursorPos = target.selectionStart;
    const trigger = detectSlashTrigger(target.value, cursorPos);
    setSlashState(trigger);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashState !== null) {
      if (e.key === 'ArrowDown') {
        if (matchingCanned.length > 0) {
          e.preventDefault();
          setSelectedSlashIndex((prev) => (prev + 1) % matchingCanned.length);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        if (matchingCanned.length > 0) {
          e.preventDefault();
          setSelectedSlashIndex((prev) => (prev - 1 + matchingCanned.length) % matchingCanned.length);
        }
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (matchingCanned.length > 0 && matchingCanned[selectedSlashIndex]) {
          e.preventDefault();
          applySlashSuggestion(matchingCanned[selectedSlashIndex]);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashState(null);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleFreeFormSend();
    }
  };

  const handleSelectCanned = (content: string) => {
    setText((prev) => (prev ? `${prev} ${content}` : content));
  };

  // Window remaining time string
  const windowTimeString = useMemo(() => {
    if (!effectiveWindowUntil) return null;
    const diffMs = effectiveWindowUntil.getTime() - now.getTime();
    if (diffMs <= 0) return 'Expired';
    const totalMinutes = Math.floor(diffMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0) {
      return `${hours}h ${minutes}m remaining`;
    }
    return `${minutes}m remaining`;
  }, [effectiveWindowUntil, now]);

  const activeError = sendError || error;

  return (
    <div className="composer-container" data-testid="inbox-message-composer">
      {/* 1. Opt-out Compliance Banner (Highest Precedence) */}
      {contactOptedOut && (
        <div className="compliance-warning-banner" role="alert" data-testid="compliance-optout-banner">
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span>
            <strong>Recipient Opted Out:</strong> Customer sent a STOP keyword. Outbound messages are strictly blocked in compliance with WhatsApp Business messaging policies.
          </span>
        </div>
      )}

      {/* 2. Service Window Status Banner */}
      {!contactOptedOut && (
        <div
          className={`composer-window-banner ${isWindowActive ? 'open' : 'expired'}`}
          data-testid="service-window-banner"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <Clock size={14} />
            {isWindowActive ? (
              <span>
                <strong>24h Service Window Active:</strong> Free-form messaging permitted ({windowTimeString}).
              </span>
            ) : (
              <span>
                <strong>24h Service Window Expired:</strong> WhatsApp policy requires sending an approved template to continue contact.
              </span>
            )}
          </div>

          <button
            type="button"
            className="btn-ghost"
            style={{ fontSize: '0.72rem', padding: '0.15rem 0.4rem', height: 'auto' }}
            onClick={fetchEligibleTemplates}
            title="Refresh window eligibility from server"
            disabled={isLoadingTemplates}
          >
            <RotateCw size={12} className={isLoadingTemplates ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      )}

      {/* 3. Error Feedback */}
      {activeError && !contactOptedOut && (
        <div className="compliance-warning-banner" role="alert" data-testid="composer-error-banner">
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span>{activeError}</span>
        </div>
      )}

      {/* 4. Mode Switcher (Visible only when window is active and contact not opted out) */}
      {isWindowActive && !contactOptedOut && (
        <div className="composer-toolbar" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button
              type="button"
              className={`btn-ghost ${!isTemplateMode ? 'active' : ''}`}
              style={{
                fontSize: '0.78rem',
                padding: '0.2rem 0.5rem',
                fontWeight: !isTemplateMode ? 600 : 400,
                color: !isTemplateMode ? 'var(--accent-wa)' : undefined,
              }}
              onClick={() => {
                setIsTemplateMode(false);
                setSendError(null);
              }}
              disabled={disabled}
            >
              <MessageCircle size={14} />
              <span>Free-form</span>
            </button>

            <button
              type="button"
              className={`btn-ghost ${isTemplateMode ? 'active' : ''}`}
              style={{
                fontSize: '0.78rem',
                padding: '0.2rem 0.5rem',
                fontWeight: isTemplateMode ? 600 : 400,
                color: isTemplateMode ? 'var(--accent-wa)' : undefined,
              }}
              onClick={() => {
                setIsTemplateMode(true);
                setSendError(null);
                if (templates.length === 0) {
                  fetchEligibleTemplates();
                }
              }}
              disabled={disabled}
              data-testid="toggle-template-mode-btn"
            >
              <FileText size={14} />
              <span>Use Template</span>
            </button>
          </div>

          {!effectiveTemplateMode && (
            <button
              type="button"
              className="btn-ghost"
              style={{ fontSize: '0.78rem', padding: '0.2rem 0.5rem' }}
              onClick={() => setIsCannedModalOpen(true)}
              disabled={disabled || contactOptedOut}
            >
              <Bookmark size={14} />
              <span>Canned Responses</span>
            </button>
          )}
        </div>
      )}

      {/* 5. Main Composer Content */}
      {effectiveTemplateMode ? (
        /* TEMPLATE COMPOSER FLOW */
        <div className="template-flow-container" data-testid="template-composer-flow">
          {isLoadingTemplates && templates.length === 0 ? (
            <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
              <Loader2 size={16} className="animate-spin" style={{ display: 'inline', marginRight: 6 }} />
              Loading approved WhatsApp templates...
            </div>
          ) : templates.length === 0 ? (
            <div className="template-empty-state" data-testid="empty-templates-state">
              <FileText size={28} />
              <div>
                <strong>No Approved WhatsApp Templates Available</strong>
                <p style={{ marginTop: '0.25rem', fontSize: '0.78rem' }}>
                  There are no approved WhatsApp templates registered for this account. Outside the 24-hour service window, WhatsApp requires pre-approved templates. Please create and submit a template in Template Management.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Template Selector */}
              <div>
                <label
                  htmlFor="template-select"
                  className="template-select-header"
                  style={{ marginBottom: '0.35rem', display: 'flex', justifyContent: 'space-between' }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <FileText size={14} /> Select Approved Template
                  </span>
                  {selectedTemplate && (
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      Category: {selectedTemplate.category} | Lang: {selectedTemplate.language}
                    </span>
                  )}
                </label>
                <select
                  id="template-select"
                  data-testid="template-select"
                  className="template-select"
                  value={selectedTemplateId}
                  onChange={(e) => {
                    setSelectedTemplateId(e.target.value);
                    setSendError(null);
                  }}
                  disabled={disabled || isSending || contactOptedOut}
                >
                  {templates.map((tpl) => (
                    <option key={tpl._id} value={tpl._id}>
                      {tpl.name} ({tpl.language}) — {tpl.category}
                      {tpl.variableCount ? ` [${tpl.variableCount} vars]` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Dynamic Parameter Inputs */}
              {variableCount > 0 && (
                <div className="template-params-section" data-testid="template-params-section">
                  <div style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-main)' }}>
                    Required Parameters ({variableCount}):
                  </div>
                  {Array.from({ length: variableCount }).map((_, idx) => (
                    <div key={idx} className="template-param-row">
                      <label className="template-param-label" htmlFor={`template-param-${idx + 1}`}>
                        Parameter {`{{${idx + 1}}}`} *
                      </label>
                      <input
                        id={`template-param-${idx + 1}`}
                        data-testid={`template-param-input-${idx + 1}`}
                        type="text"
                        className="template-param-input"
                        placeholder={`Value for {{${idx + 1}}}`}
                        value={parameters[idx] || ''}
                        onChange={(e) => handleParamChange(idx, e.target.value)}
                        disabled={disabled || isSending || contactOptedOut}
                        maxLength={1024}
                      />
                    </div>
                  ))}
                </div>
              )}

              {/* Live Rendered Message Preview */}
              {preview && (
                <div className="template-preview-card" data-testid="template-preview-card">
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600, marginBottom: '0.2rem' }}>
                    TEMPLATE PREVIEW (WHATSAPP RENDER)
                  </div>
                  {preview.header && <div className="template-preview-header">{preview.header}</div>}
                  <div className="template-preview-body">{preview.body}</div>
                  {preview.footer && <div className="template-preview-footer">{preview.footer}</div>}
                  {preview.buttons.length > 0 && (
                    <div className="template-preview-buttons">
                      {preview.buttons.map((btn, bIdx) => (
                        <div key={bIdx} className="template-preview-btn-tag">
                          {btn.text}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Template Action Row */}
              <div className="template-action-row">
                <button
                  type="button"
                  data-testid="send-template-btn"
                  className="btn-primary"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.5rem 1rem',
                    fontSize: '0.85rem',
                  }}
                  onClick={handleTemplateSend}
                  disabled={
                    !selectedTemplate ||
                    isSending ||
                    disabled ||
                    contactOptedOut ||
                    (variableCount > 0 &&
                      (parameters.length < variableCount ||
                        parameters.some((p) => !p || !p.trim())))
                  }
                >
                  {isSending ? (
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
            </>
          )}
        </div>
      ) : (
        /* FREE-FORM TEXT & MEDIA COMPOSER */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {replyingToMessage && (
            <div className="composer-reply-preview" data-testid="composer-reply-preview">
              <div className="reply-preview-border" />
              <div className="reply-preview-body">
                <div className="reply-preview-header">
                  <span className="reply-preview-sender">
                    Replying to {replyingToMessage.direction === 'OUTBOUND' ? 'You' : (conversation?.contactId?.name || 'Customer')}
                  </span>
                  {onCancelReply && (
                    <button
                      type="button"
                      className="reply-preview-close-btn"
                      data-testid="composer-cancel-reply-btn"
                      aria-label="Cancel reply"
                      title="Cancel reply"
                      onClick={onCancelReply}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
                <div className="reply-preview-text">
                  {replyingToMessage.body ||
                    replyingToMessage.caption ||
                    (replyingToMessage.type ? `[${replyingToMessage.type}]` : 'Message')}
                </div>
              </div>
            </div>
          )}

          {selectedFile && (
            <div className="composer-attachment-preview" data-testid="composer-attachment-preview">
              <div className="attachment-preview-left">
                {filePreviewUrl ? (
                  <img
                    src={filePreviewUrl}
                    alt="Preview"
                    className="attachment-thumbnail"
                    data-testid="attachment-thumbnail-preview"
                  />
                ) : (
                  <div className="attachment-icon-pill" data-testid="attachment-icon-pill">
                    {mediaType === 'IMAGE' ? (
                      <ImageIcon size={18} />
                    ) : mediaType === 'VIDEO' ? (
                      <Film size={18} />
                    ) : mediaType === 'AUDIO' ? (
                      <Music size={18} />
                    ) : (
                      <FileText size={18} />
                    )}
                  </div>
                )}
                <div className="attachment-meta-info">
                  <span
                    className="attachment-filename"
                    title={selectedFile.name}
                    data-testid="attachment-preview-filename"
                  >
                    {selectedFile.name}
                  </span>
                  <span className="attachment-filesize">
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB &bull; {mediaType}
                    {mediaType === 'AUDIO' && ' (Captions unsupported)'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="attachment-remove-btn"
                data-testid="remove-attachment-btn"
                onClick={handleRemoveFile}
                disabled={isSending}
                title="Remove attachment"
                aria-label="Remove attachment"
              >
                <X size={16} />
              </button>
            </div>
          )}

          <div className="composer-input-row" data-testid="freeform-composer-row">
            {/* Slash suggestions popover */}
            {slashState !== null && (
              <div
                className="slash-suggestions-popover"
                data-testid="slash-suggestions-popover"
                role="listbox"
                aria-label="Canned responses suggestions"
              >
                <div className="slash-suggestions-header">
                  <span>CANNED RESPONSES</span>
                  <span style={{ fontSize: '0.65rem' }}>↑↓ navigate &bull; Enter select &bull; Esc dismiss</span>
                </div>
                {isLoadingCanned && (
                  <div style={{ padding: '0.75rem', textAlign: 'center', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                    <Loader2 size={14} className="animate-spin" style={{ display: 'inline', marginRight: 6 }} />
                    Loading canned responses...
                  </div>
                )}
                {cannedError && !isLoadingCanned && (
                  <div style={{ padding: '0.75rem', fontSize: '0.78rem', color: '#ef4444' }} data-testid="slash-error-state">
                    {cannedError}
                  </div>
                )}
                {!isLoadingCanned && !cannedError && matchingCanned.length === 0 && (
                  <div
                    style={{ padding: '0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'center' }}
                    data-testid="slash-no-results"
                  >
                    No matching canned responses for "/{slashState.query}"
                  </div>
                )}
                {!isLoadingCanned && !cannedError && matchingCanned.length > 0 && (
                  <div className="slash-suggestions-list" data-testid="slash-suggestions-list">
                    {matchingCanned.map((item, index) => {
                      const isSelected = index === selectedSlashIndex;
                      const shortcutClean = (item.shortcut || '').replace(/^\//, '');
                      const shortcutDisplay = `/${shortcutClean}`;
                      const nameDisplay = item.name || item.title || 'Untitled';
                      return (
                        <div
                          key={item._id || item.shortcut + index}
                          role="option"
                          aria-selected={isSelected}
                          className={`slash-suggestion-item ${isSelected ? 'selected' : ''}`}
                          data-testid={`slash-suggestion-item-${shortcutClean}`}
                          onClick={() => applySlashSuggestion(item)}
                          onMouseEnter={() => setSelectedSlashIndex(index)}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                            <span className="slash-shortcut-pill">{shortcutDisplay}</span>
                            <span className="slash-name-text" title={nameDisplay}>{nameDisplay}</span>
                          </div>
                          <span className="slash-content-preview" title={item.content}>{item.content}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Hidden file input */}
            <input
              type="file"
              ref={fileInputRef}
              style={{ display: 'none' }}
              onChange={handleFileSelect}
              accept="image/jpeg,image/png,image/webp,video/mp4,video/3gpp,audio/aac,audio/mp4,audio/mpeg,audio/amr,audio/ogg,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt"
              data-testid="composer-file-input"
            />

            {/* Paperclip attachment button */}
            <button
              type="button"
              className="composer-attach-btn"
              data-testid="composer-attach-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled || isSending || contactOptedOut || !isWindowActive}
              title={
                !isWindowActive
                  ? 'Attachments unavailable outside 24h window (Template required)'
                  : 'Attach media (Image, Video, Audio, Document)'
              }
              aria-label="Attach file"
            >
              <Paperclip size={18} />
            </button>

            <textarea
              ref={textareaRef}
              className="composer-textarea"
              data-testid="composer-textarea"
              placeholder={
                contactOptedOut
                  ? 'Messaging disabled (Contact opted out)'
                  : selectedFile
                  ? mediaType === 'AUDIO'
                    ? 'Audio attachments do not support captions'
                    : 'Add a caption for this media... (Press Enter to send)'
                  : 'Type a message... (Press Enter to send, Shift+Enter for newline)'
              }
              value={text}
              onChange={handleTextChange}
              onKeyUp={handleCursorCheck}
              onClick={handleCursorCheck}
              onKeyDown={handleKeyDown}
              disabled={
                disabled ||
                isSending ||
                contactOptedOut ||
                (Boolean(selectedFile) && mediaType === 'AUDIO')
              }
              rows={2}
            />

            <button
              type="button"
              className="btn-primary composer-send-btn"
              data-testid="composer-send-btn"
              onClick={handleFreeFormSend}
              disabled={(!text.trim() && !selectedFile) || isSending || disabled || contactOptedOut}
              title="Send message (Enter)"
              aria-label="Send message"
            >
              {isSending ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <Send size={18} />
              )}
            </button>
          </div>
        </div>
      )}

      <CannedResponsesModal
        isOpen={isCannedModalOpen}
        onClose={() => {
          setIsCannedModalOpen(false);
          fetchCannedResponses();
        }}
        onSelect={handleSelectCanned}
      />
    </div>
  );
};
