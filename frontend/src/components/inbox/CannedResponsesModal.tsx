import React, { useState, useEffect } from 'react';
import type { CannedResponse } from '../../types';
import { api } from '../../api/client';
import { Bookmark, X, Search } from 'lucide-react';

interface CannedResponsesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (content: string) => void;
}

export const CannedResponsesModal: React.FC<CannedResponsesModalProps> = ({
  isOpen,
  onClose,
  onSelect,
}) => {
  const [responses, setResponses] = useState<CannedResponse[]>([]);
  const [search, setSearch] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setIsLoading(true);
      api.inbox
        .listCannedResponses()
        .then((res) => {
          if (res.success && res.cannedResponses) {
            setResponses(res.cannedResponses);
          }
        })
        .catch((err) => console.error('Failed to load canned responses:', err))
        .finally(() => setIsLoading(false));
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const getDisplayName = (r: CannedResponse) => r.name || r.title || 'Untitled';

  const formatShortcut = (shortcut: string) =>
    shortcut.startsWith('/') ? shortcut : `/${shortcut}`;

  const filtered = responses.filter((r) => {
    const q = search.toLowerCase().trim();
    if (!q) return true;
    const nameMatch = getDisplayName(r).toLowerCase().includes(q);
    const shortcutMatch = r.shortcut?.toLowerCase().includes(q);
    const contentMatch = r.content?.toLowerCase().includes(q);
    const categoryMatch = r.category?.toLowerCase().includes(q);
    return nameMatch || shortcutMatch || contentMatch || categoryMatch;
  });

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '520px',
          backgroundColor: 'var(--bg-modal)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-lg)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '80vh',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '1rem 1.25rem',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
            <Bookmark size={18} style={{ color: 'var(--accent-wa)' }} />
            <span>Canned Responses</span>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '0.75rem 1.25rem', borderBottom: '1px solid var(--border-subtle)' }}>
          <div className="search-bar">
            <Search size={15} className="search-icon" />
            <input
              type="text"
              className="search-input"
              placeholder="Search shortcuts or phrases..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              autoFocus
            />
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '0.75rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {isLoading ? (
            <p style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>
              Loading canned responses...
            </p>
          ) : filtered.length === 0 ? (
            <div style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>
              <p>No canned responses found.</p>
              <p style={{ fontSize: '0.8rem', marginTop: '0.25rem' }}>
                Use quick templates to reply faster to customer inquiries.
              </p>
            </div>
          ) : (
            filtered.map((item) => (
              <div
                key={item._id}
                style={{
                  padding: '0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'var(--bg-tertiary)',
                  border: '1px solid var(--border-subtle)',
                  cursor: 'pointer',
                  transition: 'border-color 0.15s ease',
                }}
                onClick={() => {
                  onSelect(item.content);
                  onClose();
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                  <span style={{ fontWeight: 600, fontSize: '0.88rem', color: 'var(--text-main)' }}>
                    {getDisplayName(item)}
                  </span>
                  <span
                    style={{
                      fontSize: '0.75rem',
                      fontFamily: 'monospace',
                      background: 'rgba(255, 255, 255, 0.08)',
                      padding: '0.1rem 0.4rem',
                      borderRadius: '4px',
                      color: 'var(--accent-wa)',
                    }}
                  >
                    {formatShortcut(item.shortcut)}
                  </span>
                </div>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.4 }}>
                  {item.content}
                </p>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
