import React, { useState } from 'react';
import { Send, Bookmark, AlertCircle, Loader2 } from 'lucide-react';
import { CannedResponsesModal } from './CannedResponsesModal';

interface MessageComposerProps {
  onSendMessage: (text: string) => Promise<void>;
  isOptedOut?: boolean;
  disabled?: boolean;
  error?: string | null;
}

export const MessageComposer: React.FC<MessageComposerProps> = ({
  onSendMessage,
  isOptedOut = false,
  disabled = false,
  error = null,
}) => {
  const [text, setText] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isCannedModalOpen, setIsCannedModalOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed || isSending || disabled || isOptedOut) return;

    setIsSending(true);
    setSendError(null);
    try {
      await onSendMessage(trimmed);
      setText('');
    } catch (err: any) {
      setSendError(err.message || 'Failed to send message.');
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleSelectCanned = (content: string) => {
    setText((prev) => (prev ? `${prev} ${content}` : content));
  };

  const activeError = sendError || error;

  return (
    <div className="composer-container">
      {isOptedOut && (
        <div className="compliance-warning-banner" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span>
            <strong>Recipient Opted Out:</strong> Customer sent a STOP keyword. Outbound free-form messages are blocked in compliance with WhatsApp Business messaging policies.
          </span>
        </div>
      )}

      {activeError && !isOptedOut && (
        <div className="compliance-warning-banner" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span>{activeError}</span>
        </div>
      )}

      <div className="composer-toolbar">
        <button
          type="button"
          className="btn-ghost"
          style={{ fontSize: '0.8rem', padding: '0.2rem 0.5rem' }}
          onClick={() => setIsCannedModalOpen(true)}
          disabled={disabled || isOptedOut}
        >
          <Bookmark size={14} />
          <span>Canned Responses</span>
        </button>
      </div>

      <div className="composer-input-row">
        <textarea
          className="composer-textarea"
          placeholder={
            isOptedOut
              ? 'Messaging disabled (Contact opted out)'
              : 'Type a message... (Press Enter to send, Shift+Enter for newline)'
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={disabled || isSending || isOptedOut}
          rows={2}
        />

        <button
          type="button"
          className="btn-primary composer-send-btn"
          onClick={handleSend}
          disabled={!text.trim() || isSending || disabled || isOptedOut}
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

      <CannedResponsesModal
        isOpen={isCannedModalOpen}
        onClose={() => setIsCannedModalOpen(false)}
        onSelect={handleSelectCanned}
      />
    </div>
  );
};
