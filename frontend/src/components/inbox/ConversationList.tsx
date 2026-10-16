import React, { useState, useMemo } from 'react';
import type { Conversation } from '../../types';
import { Search, MessageSquare, AlertOctagon, RefreshCw } from 'lucide-react';
import './ConversationList.css';

interface ConversationListProps {
  conversations: Conversation[];
  selectedId: string | null;
  onSelect: (conversation: Conversation) => void;
  isLoading: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  onRefresh: () => void;
  activeFilter: 'ALL' | 'OPEN' | 'CLOSED' | 'UNREAD';
  onFilterChange: (filter: 'ALL' | 'OPEN' | 'CLOSED' | 'UNREAD') => void;
}

export const ConversationList: React.FC<ConversationListProps> = ({
  conversations,
  selectedId,
  onSelect,
  isLoading,
  hasMore,
  onLoadMore,
  onRefresh,
  activeFilter,
  onFilterChange,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  const formatTimestamp = (dateStr?: string) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m`;
    if (diffHours < 24) {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d`;
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const filteredConversations = useMemo(() => {
    return conversations.filter((c) => {
      const contact = c.contactId;
      const name = contact?.name || '';
      const phone = contact?.phone || '';
      const preview = c.lastMessagePreview || '';
      const q = searchQuery.toLowerCase().trim();

      if (q && !name.toLowerCase().includes(q) && !phone.includes(q) && !preview.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [conversations, searchQuery]);

  return (
    <div className="conversation-list-panel" aria-label="Conversation List">
      <div className="conversation-list-header">
        <div className="panel-header-top">
          <h2 className="panel-title">Inbox</h2>
          <button
            type="button"
            className="btn-ghost"
            onClick={onRefresh}
            title="Refresh conversations"
            aria-label="Refresh conversations"
            disabled={isLoading}
          >
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} />
          </button>
        </div>

        <div className="search-bar">
          <Search size={15} className="search-icon" />
          <input
            type="text"
            className="search-input"
            placeholder="Search by name or number..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="filter-tabs" role="tablist">
          <button
            type="button"
            className={`filter-tab ${activeFilter === 'ALL' ? 'active' : ''}`}
            onClick={() => onFilterChange('ALL')}
          >
            All
          </button>
          <button
            type="button"
            className={`filter-tab ${activeFilter === 'UNREAD' ? 'active' : ''}`}
            onClick={() => onFilterChange('UNREAD')}
          >
            Unread
          </button>
          <button
            type="button"
            className={`filter-tab ${activeFilter === 'OPEN' ? 'active' : ''}`}
            onClick={() => onFilterChange('OPEN')}
          >
            Open
          </button>
          <button
            type="button"
            className={`filter-tab ${activeFilter === 'CLOSED' ? 'active' : ''}`}
            onClick={() => onFilterChange('CLOSED')}
          >
            Closed
          </button>
        </div>
      </div>

      <div className="conversation-items-container">
        {filteredConversations.length === 0 ? (
          <div className="empty-state">
            <MessageSquare size={32} />
            <p>
              {searchQuery
                ? 'No conversations matching search.'
                : isLoading
                ? 'Loading conversations...'
                : 'No conversations in this view.'}
            </p>
          </div>
        ) : (
          filteredConversations.map((conv) => {
            const contact = conv.contactId;
            const contactDisplayName = contact?.name || (contact?.phone ? `+${contact.phone}` : 'Customer');
            const isSelected = conv._id === selectedId;
            const isOptedOut = contact?.optedOut;

            return (
              <button
                key={conv._id}
                type="button"
                className={`conversation-item ${isSelected ? 'selected' : ''}`}
                onClick={() => onSelect(conv)}
              >
                <div className="conversation-avatar">
                  {contactDisplayName.charAt(0).toUpperCase()}
                </div>

                <div className="conversation-meta">
                  <div className="meta-top-row">
                    <span className="contact-name" title={contactDisplayName}>
                      {contactDisplayName}
                    </span>
                    <span className="last-time">
                      {formatTimestamp(conv.lastMessageAt || conv.updatedAt)}
                    </span>
                  </div>

                  <div className="preview-row">
                    <span className="last-preview" title={conv.lastMessagePreview || 'No messages yet'}>
                      {conv.lastMessagePreview || <em>No messages yet</em>}
                    </span>

                    {conv.unreadCount > 0 && (
                      <span className="unread-badge">{conv.unreadCount}</span>
                    )}
                  </div>

                  {isOptedOut && (
                    <div style={{ marginTop: '2px' }}>
                      <span className="optout-indicator">
                        <AlertOctagon size={11} /> Opted Out
                      </span>
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}

        {hasMore && (
          <button
            type="button"
            className="btn-secondary load-more-btn"
            onClick={onLoadMore}
            disabled={isLoading}
          >
            {isLoading ? 'Loading older chats...' : 'Load more conversations'}
          </button>
        )}
      </div>
    </div>
  );
};
