import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Send,
  Bookmark,
  AlertCircle,
  AlertTriangle,
  Loader2,
  FileText,
  Clock,
  Paperclip,
  X,
  Image as ImageIcon,
  Film,
  Music,
  Bold,
  Italic,
  Strikethrough,
  Code,
  List,
  Smile,
  Languages,
  Calendar,
  Mic,
} from 'lucide-react';
import type { Conversation, Template, SendHumanMessagePayload, CannedResponse } from '../../types';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { CannedResponsesModal } from './CannedResponsesModal';
import { SendTemplateModal } from './SendTemplateModal';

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
  const { user } = useAuth();
  const [text, setText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isActivatingProfile, setIsActivatingProfile] = useState(false);
  const [isCannedModalOpen, setIsCannedModalOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const handleActivateProfile = async () => {
    setIsActivatingProfile(true);
    try {
      await api.inbox.activateMyAgentProfile();
      setSendError(null);
    } catch (err: any) {
      setSendError(err.message || 'Failed to activate agent profile');
    } finally {
      setIsActivatingProfile(false);
    }
  };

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

  // Formatting & Emoji state
  const [showEmojiPicker, setShowEmojiPicker] = useState<boolean>(false);

  const applyFormatting = (prefix: string, suffix: string = prefix) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = text.substring(start, end);
    const replacement = `${prefix}${selected || 'text'}${suffix}`;
    const newText = text.substring(0, start) + replacement + text.substring(end);
    setText(newText);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(
        start + prefix.length,
        start + prefix.length + (selected ? selected.length : 4)
      );
    }, 0);
  };

  const applyListFormatting = () => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = text.substring(start, end);
    const lines = selected.split('\n').map((l) => (l.startsWith('• ') ? l : `• ${l}`)).join('\n');
    const newText = text.substring(0, start) + (lines || '• ') + text.substring(end);
    setText(newText);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + (lines ? lines.length : 2), start + (lines ? lines.length : 2));
    }, 0);
  };

  const insertEmoji = (emoji: string) => {
    const el = textareaRef.current;
    if (!el) {
      setText((prev) => prev + emoji);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const newText = text.substring(0, start) + emoji + text.substring(end);
    setText(newText);
    setShowEmojiPicker(false);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + emoji.length, start + emoji.length);
    }, 0);
  };

  // Template state
  const [templates, setTemplates] = useState<Template[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);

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
    const convUntil = conversation?.serviceWindowExpiresAt || conversation?.conversationWindowUntil;
    const convDate = convUntil ? new Date(convUntil) : null;
    const authDate = authoritativeWindow?.windowUntil ? new Date(authoritativeWindow.windowUntil) : null;

    if (convDate && authDate) {
      return convDate.getTime() > authDate.getTime() ? convDate : authDate;
    }
    return authDate || convDate || null;
  }, [
    authoritativeWindow?.windowUntil,
    conversation?.serviceWindowExpiresAt,
    conversation?.conversationWindowUntil,
  ]);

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
      }
    } catch (err: any) {
      // Non-fatal, fallback to conversation properties
      console.warn('Failed to load eligible templates:', err.message);
    } finally {
      setIsLoadingTemplates(false);
    }
  }, [conversation?._id]);

  const convWindowTimestamp =
    conversation?.serviceWindowExpiresAt || conversation?.conversationWindowUntil;

  useEffect(() => {
    fetchEligibleTemplates();
  }, [fetchEligibleTemplates, convWindowTimestamp]);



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
      return `${hours}h ${minutes}m left`;
    }
    return `${minutes}m left`;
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

      {/* 2. Error Feedback */}
      {activeError && !contactOptedOut && !isTemplateModalOpen && (
        <div
          className="compliance-warning-banner"
          role="alert"
          data-testid="composer-error-banner"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flex: 1 }}>
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>
              {activeError.toLowerCase().includes('no active agent profile')
                ? user?.role === 'ADMIN'
                  ? 'Authenticated user has no active agent profile in this workspace. As a workspace administrator, you can activate your workspace agent profile to assign conversations and send replies.'
                  : 'Authenticated user has no active agent profile in this workspace. Please contact your workspace administrator to assign an active agent profile.'
                : activeError}
            </span>
          </div>
          {activeError.toLowerCase().includes('no active agent profile') && user?.role === 'ADMIN' && (
            <button
              type="button"
              className="btn-primary"
              data-testid="activate-agent-profile-btn"
              style={{ fontSize: '0.78rem', padding: '0.25rem 0.6rem', marginLeft: 'auto' }}
              disabled={isActivatingProfile}
              onClick={handleActivateProfile}
            >
              {isActivatingProfile ? <Loader2 size={12} className="animate-spin" /> : null}
              <span>Activate Profile</span>
            </button>
          )}
        </div>
      )}

      {/* 3. Expired Banner ABOVE composer card (Matching Wababa Image 3) */}
      {!contactOptedOut && !isWindowActive && (
        <div
          className="composer-expired-banner expired"
          data-testid="service-window-banner"
        >
          <div className="expired-banner-left">
            <AlertTriangle size={14} className="expired-banner-icon" />
            <span className="expired-banner-text">
              24h window closed · Template required
            </span>
            <span className="sr-only">24h Service Window Expired</span>
          </div>

          <button
            type="button"
            className="btn-use-template-header"
            onClick={() => {
              setIsTemplateModalOpen(true);
              if (templates.length === 0) {
                fetchEligibleTemplates();
              }
            }}
            disabled={disabled}
            data-testid="use-template-modal-btn"
            aria-label="Use Template"
          >
            <FileText size={13} />
            <span>Template</span>
          </button>
        </div>
      )}

      {/* 4. Wababa-Style Unified Composer Card */}
      <div className={`composer-wababa-card ${!isWindowActive ? 'window-expired' : ''}`}>
        {/* Top Header inside card: Countdown Pill + Formatting Tools (ONLY WHEN WINDOW ACTIVE - Image 1) */}
        {!contactOptedOut && isWindowActive && (
          <div className="composer-top-row">
            <div
              className="composer-window-banner open"
              data-testid="service-window-banner"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Clock size={12} style={{ color: '#f59e0b', flexShrink: 0 }} />
                <span style={{ fontSize: '0.74rem', fontWeight: 500, color: '#f59e0b' }}>
                  Reply window: {windowTimeString}
                </span>
                <span className="sr-only">24h Service Window Active</span>
              </div>
            </div>

            {/* Right: Inline Formatting Tools */}
            <div className="composer-formatting-tools" aria-label="Formatting Toolbar">
              <button
                type="button"
                className="composer-format-btn"
                title="Bold (*text*)"
                onClick={() => applyFormatting('*')}
                disabled={disabled || isSending}
              >
                <Bold size={13} />
              </button>
              <button
                type="button"
                className="composer-format-btn"
                title="Italic (_text_)"
                onClick={() => applyFormatting('_')}
                disabled={disabled || isSending}
              >
                <Italic size={13} />
              </button>
              <button
                type="button"
                className="composer-format-btn"
                title="Strikethrough (~text~)"
                onClick={() => applyFormatting('~')}
                disabled={disabled || isSending}
              >
                <Strikethrough size={13} />
              </button>
              <button
                type="button"
                className="composer-format-btn"
                title="Code (`text`)"
                onClick={() => applyFormatting('`')}
                disabled={disabled || isSending}
              >
                <Code size={13} />
              </button>
              <button
                type="button"
                className="composer-format-btn"
                title="Bullet List"
                onClick={applyListFormatting}
                disabled={disabled || isSending}
              >
                <List size={13} />
              </button>
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  className={`composer-format-btn ${showEmojiPicker ? 'active' : ''}`}
                  title="Insert Emoji"
                  onClick={() => setShowEmojiPicker((prev) => !prev)}
                  disabled={disabled || isSending}
                >
                  <Smile size={13} />
                </button>
                {showEmojiPicker && (
                  <div className="quick-emoji-picker-popover">
                    {['👍', '🙏', '😊', '👋', '🎉', '🔥', '✅', '❤️', '💼', '📍', '⭐', '🤝'].map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        className="quick-emoji-item"
                        onClick={() => insertEmoji(emoji)}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

      {/* 5. Main Composer Content */}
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

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            data-testid="composer-textarea"
            placeholder={
              contactOptedOut
                ? 'Messaging disabled (Contact opted out)'
                : !isWindowActive
                ? '24h Service Window Expired — Send a template to continue the conversation'
                : selectedFile
                ? mediaType === 'AUDIO'
                  ? 'Audio attachments do not support captions'
                  : 'Add a caption for this media... (Press Enter to send)'
                : 'Type a message'
            }
            value={text}
            onChange={handleTextChange}
            onKeyUp={handleCursorCheck}
            onClick={(e) => {
              if (!isWindowActive && !contactOptedOut) {
                setIsTemplateModalOpen(true);
                if (templates.length === 0) {
                  fetchEligibleTemplates();
                }
              } else {
                handleCursorCheck(e);
              }
            }}
            onKeyDown={handleKeyDown}
            disabled={
              disabled ||
              isSending ||
              contactOptedOut ||
              !isWindowActive ||
              (Boolean(selectedFile) && mediaType === 'AUDIO')
            }
            rows={2}
          />

          {/* Hidden file input */}
          <input
            type="file"
            ref={fileInputRef}
            style={{ display: 'none' }}
            onChange={handleFileSelect}
            accept="image/jpeg,image/png,image/webp,video/mp4,video/3gpp,audio/aac,audio/mp4,audio/mpeg,audio/amr,audio/ogg,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt"
            data-testid="composer-file-input"
          />

          {/* Bottom Row: Paperclip on left, action icons & Send on right */}
          <div className="composer-bottom-row">
            <div className="composer-bottom-left">
              <button
                type="button"
                className="composer-icon-btn attach-btn"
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
            </div>

            <div className="composer-bottom-right">
              <div className="composer-action-shortcuts">
                <button
                  type="button"
                  className="composer-icon-btn"
                  title="Translate Message"
                  aria-label="Translate"
                  onClick={() => alert('Message translation: Auto-detect language enabled')}
                >
                  <Languages size={15} />
                </button>

                <button
                  type="button"
                  className="composer-icon-btn"
                  data-testid="toggle-template-mode-btn"
                  title="Use Template"
                  aria-label="Use Template"
                  onClick={() => {
                    setIsTemplateModalOpen(true);
                    if (templates.length === 0) {
                      fetchEligibleTemplates();
                    }
                  }}
                  disabled={disabled}
                >
                  <FileText size={15} />
                </button>

                <button
                  type="button"
                  className="composer-icon-btn"
                  title="Schedule Follow-up"
                  aria-label="Schedule"
                  onClick={() => alert('Schedule follow-up reminder')}
                  disabled={disabled || isSending}
                >
                  <Calendar size={15} />
                </button>

                <button
                  type="button"
                  className="composer-icon-btn"
                  title="Quick Canned Responses & Notes (/)"
                  aria-label="Canned"
                  onClick={() => setIsCannedModalOpen(true)}
                  disabled={disabled || contactOptedOut}
                >
                  <Bookmark size={15} />
                </button>
              </div>

              <button
                type="button"
                className="composer-circle-send-btn"
                data-testid="composer-send-btn"
                onClick={isWindowActive ? handleFreeFormSend : () => setIsTemplateModalOpen(true)}
                disabled={
                  (!text.trim() && !selectedFile && isWindowActive) ||
                  isSending ||
                  disabled ||
                  contactOptedOut
                }
                title={
                  !isWindowActive
                    ? 'Window expired: Use Template'
                    : text.trim() || selectedFile
                    ? 'Send message (Enter)'
                    : 'Voice Note'
                }
                aria-label={text.trim() || selectedFile ? 'Send message' : 'Send message / Voice note'}
              >
                {isSending ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : !isWindowActive ? (
                  <Send size={16} />
                ) : text.trim() || selectedFile ? (
                  <Send size={16} />
                ) : (
                  <Mic size={17} />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

      <CannedResponsesModal
        isOpen={isCannedModalOpen}
        onClose={() => {
          setIsCannedModalOpen(false);
          fetchCannedResponses();
        }}
        onSelect={handleSelectCanned}
      />

      <SendTemplateModal
        isOpen={isTemplateModalOpen}
        onClose={() => setIsTemplateModalOpen(false)}
        conversation={conversation}
        templates={templates}
        isLoadingTemplates={isLoadingTemplates}
        onSendTemplate={async (payload) => {
          setIsSending(true);
          setSendError(null);
          try {
            await onSendMessage(payload);
            setIsTemplateModalOpen(false);
          } catch (err: any) {
            setSendError(err.message || 'Failed to send template message');
            throw err;
          } finally {
            setIsSending(false);
          }
        }}
        isSending={isSending}
        error={sendError}
      />
    </div>
  );
};
