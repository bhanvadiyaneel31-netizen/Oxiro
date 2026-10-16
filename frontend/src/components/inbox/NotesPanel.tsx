import React, { useState, useEffect, useCallback } from 'react';
import type { ConversationNote } from '../../types';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { FileText, Plus, Loader2 } from 'lucide-react';

interface NotesPanelProps {
  conversationId: string;
}

export const NotesPanel: React.FC<NotesPanelProps> = ({ conversationId }) => {
  const { user } = useAuth();
  const [notes, setNotes] = useState<ConversationNote[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [noteBody, setNoteBody] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchNotes = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.inbox.listNotes(conversationId);
      if (res.success && res.notes) {
        setNotes(res.notes);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load notes');
    } finally {
      setIsLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    fetchNotes();
  }, [fetchNotes]);

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = noteBody.trim();
    if (!trimmed || isSubmitting || !user) return;

    setIsSubmitting(true);
    setError(null);
    try {
      const res = await api.inbox.createNote(conversationId, user.id, trimmed);
      if (res.success && res.note) {
        setNotes((prev) => [res.note, ...prev]);
        setNoteBody('');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to add note');
    } finally {
      setIsSubmitting(false);
    }
  };

  const formatNoteTime = (dateStr: string) => {
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  return (
    <div className="details-section">
      <div className="section-title">
        <FileText size={14} />
        <span>Internal Team Notes</span>
      </div>

      {error && (
        <div style={{ fontSize: '0.78rem', color: '#f87171' }}>{error}</div>
      )}

      <form className="add-note-form" onSubmit={handleAddNote}>
        <textarea
          className="note-textarea"
          placeholder="Add an internal note for your team..."
          value={noteBody}
          onChange={(e) => setNoteBody(e.target.value)}
          rows={2}
          disabled={isSubmitting}
        />
        <button
          type="submit"
          className="btn-secondary"
          style={{ alignSelf: 'flex-end', fontSize: '0.78rem', padding: '0.35rem 0.65rem' }}
          disabled={!noteBody.trim() || isSubmitting}
        >
          {isSubmitting ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <Plus size={13} />
          )}
          <span>Add Note</span>
        </button>
      </form>

      <div className="notes-container">
        {isLoading ? (
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Loading notes...</p>
        ) : notes.length === 0 ? (
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            No internal notes recorded yet.
          </p>
        ) : (
          notes.map((note) => {
            const authorName =
              typeof note.authorId === 'object' && note.authorId !== null
                ? note.authorId.displayName
                : 'Agent';
            return (
              <div key={note._id} className="note-item">
                <div className="note-header">
                  <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
                    {authorName}
                  </span>
                  <span>{formatNoteTime(note.createdAt)}</span>
                </div>
                <div className="note-body">{note.body}</div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
