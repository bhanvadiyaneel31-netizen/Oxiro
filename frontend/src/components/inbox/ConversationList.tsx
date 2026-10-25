import React, { useState, useEffect } from 'react';
import type { Conversation, OperationalStatus, InboxFilterOptions } from '../../types';
import { Search, MessageSquare, AlertOctagon, RefreshCw, X } from 'lucide-react';
import './ConversationList.css';

export interface ConversationListProps {
  conversations: Conversation[];
  selectedId: string | null;
  onSelect: (conversation: Conversation) => void;
  isLoading: boolean;
  isLoadingMore?: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  onRefresh: () => void;
  activeFilter: 'ALL' | 'OPEN' | 'CLOSED' | 'UNREAD';
  onFilterChange: (filter: 'ALL' | 'OPEN' | 'CLOSED' | 'UNREAD') => void;
  searchQuery?: string;
  onSearchChange?: (search: string) => void;
  operationalStatus?: OperationalStatus;
  onOperationalStatusChange?: (status: OperationalStatus) => void;
  selectedAgent?: string;
  onAgentChange?: (agent: string) => void;
  selectedStage?: string;
  onStageChange?: (stage: string) => void;
  selectedTag?: string;
  onTagChange?: (tag: string) => void;
  selectedCampaign?: string;
  onCampaignChange?: (campaignId: string) => void;
  filterOptions?: InboxFilterOptions | null;
  onClearFilters?: () => void;
  filterError?: string | null;
}

export const ConversationList: React.FC<ConversationListProps> = ({
  conversations,
  selectedId,
  onSelect,
  isLoading,
  isLoadingMore = false,
  hasMore,
  onLoadMore,
  onRefresh,
  activeFilter,
  onFilterChange,
  searchQuery = '',
  onSearchChange,
  operationalStatus = 'ALL',
  onOperationalStatusChange,
  selectedAgent = 'ALL',
  onAgentChange,
  selectedStage = 'ALL',
  onStageChange,
  selectedTag = 'ALL',
  onTagChange,
  selectedCampaign = 'ALL',
  onCampaignChange,
  filterOptions = null,
  onClearFilters,
  filterError = null,
}) => {
  const [localSearch, setLocalSearch] = useState(searchQuery);

  // Sync internal search state when external query is cleared/changed
  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  // Debounce search input to avoid spamming the backend during typing
  useEffect(() => {
    const timer = setTimeout(() => {
      if (localSearch !== searchQuery && onSearchChange) {
        onSearchChange(localSearch);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [localSearch, searchQuery, onSearchChange]);

  const handleClearSearch = () => {
    setLocalSearch('');
    if (onSearchChange) {
      onSearchChange('');
    }
  };

  const hasActiveFilters =
    localSearch.trim() !== '' ||
    activeFilter !== 'ALL' ||
    operationalStatus !== 'ALL' ||
    selectedAgent !== 'ALL' ||
    selectedStage !== 'ALL' ||
    selectedTag !== 'ALL' ||
    selectedCampaign !== 'ALL';

  // If onSearchChange is provided, backend handles server-side filtering.
  // If not provided (e.g. isolated component unit tests), fallback to filtering locally.
  const displayedConversations = React.useMemo(() => {
    let list = conversations;
    if (!onSearchChange) {
      if (activeFilter === 'UNREAD') {
        list = list.filter((c) => (c.unreadCount && c.unreadCount > 0) || c.isMarkedUnread);
      } else if (activeFilter === 'OPEN') {
        list = list.filter((c) => c.status === 'OPEN');
      } else if (activeFilter === 'CLOSED') {
        list = list.filter((c) => c.status === 'CLOSED');
      }
    }

    if (onSearchChange) {
      return list;
    }
    const q = localSearch.toLowerCase().trim();
    if (!q) return list;
    return list.filter((c) => {
      const contact = c.contactId;
      const name = contact?.name || '';
      const phone = contact?.phone || '';
      const preview = c.lastMessagePreview || '';
      return (
        name.toLowerCase().includes(q) ||
        phone.includes(q) ||
        preview.toLowerCase().includes(q)
      );
    });
  }, [conversations, onSearchChange, localSearch, activeFilter]);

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

        {/* Server-Side Debounced Search Input */}
        <div className="search-bar">
          <Search size={15} className="search-icon" />
          <input
            type="text"
            className="search-input"
            placeholder="Search by name or number..."
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            aria-label="Search conversations"
            maxLength={100}
          />
          {localSearch.length > 0 && (
            <button
              type="button"
              className="search-clear-btn"
              onClick={handleClearSearch}
              aria-label="Clear search text"
              title="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Filter Tabs */}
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

        {/* Multi-Filter Dropdowns Bar */}
        <div className="filter-dropdowns-bar" aria-label="Inbox Filters">
          {/* Operational Status */}
          <div className="filter-control">
            <select
              id="status-filter-select"
              aria-label="Filter by operational status"
              className="filter-select"
              value={operationalStatus}
              onChange={(e) =>
                onOperationalStatusChange &&
                onOperationalStatusChange(e.target.value as OperationalStatus)
              }
            >
              <option value="ALL">All Status</option>
              <option value="NEEDS_REPLY">Needs Reply</option>
              <option value="WAITING">Waiting</option>
              <option value="DUE_TODAY">Due Today</option>
              <option value="OVERDUE">Overdue</option>
              <option value="CLOSING_SOON">Closing Soon</option>
            </select>
          </div>

          {/* Assigned Agent */}
          <div className="filter-control">
            <select
              id="agent-filter-select"
              aria-label="Filter by assigned agent"
              className="filter-select"
              value={selectedAgent}
              onChange={(e) => onAgentChange && onAgentChange(e.target.value)}
            >
              <option value="ALL">All Agents</option>
              <option value="ME">Assigned to Me</option>
              <option value="UNASSIGNED">Unassigned</option>
              {filterOptions?.agents?.map((ag) => (
                <option key={ag._id} value={ag._id}>
                  {ag.displayName || ag.name || ag.email}
                </option>
              ))}
            </select>
          </div>

          {/* Sales Stage */}
          <div className="filter-control">
            <select
              id="stage-filter-select"
              aria-label="Filter by sales stage"
              className="filter-select"
              value={selectedStage}
              onChange={(e) => onStageChange && onStageChange(e.target.value)}
            >
              <option value="ALL">All Stages</option>
              {filterOptions?.stages?.map((st) => (
                <option key={st} value={st}>
                  {st.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </div>

          {/* Contact Tag */}
          <div className="filter-control">
            <select
              id="tag-filter-select"
              aria-label="Filter by contact tag"
              className="filter-select"
              value={selectedTag}
              onChange={(e) => onTagChange && onTagChange(e.target.value)}
            >
              <option value="ALL">All Tags</option>
              {filterOptions?.tags?.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </select>
          </div>

          {/* Campaign */}
          <div className="filter-control">
            <select
              id="campaign-filter-select"
              aria-label="Filter by campaign"
              className="filter-select"
              value={selectedCampaign}
              onChange={(e) => onCampaignChange && onCampaignChange(e.target.value)}
            >
              <option value="ALL">All Campaigns</option>
              {filterOptions?.campaigns?.map((camp) => (
                <option key={camp._id} value={camp._id}>
                  {camp.name}
                </option>
              ))}
            </select>
          </div>

          {/* Clear Filters Action */}
          {hasActiveFilters && onClearFilters && (
            <button
              type="button"
              className="clear-filters-btn"
              onClick={onClearFilters}
              aria-label="Clear all filters"
              title="Reset all search & filter controls"
            >
              <X size={12} />
              <span>Clear</span>
            </button>
          )}
        </div>

        {/* Filter Error Banner if backend fails */}
        {filterError && (
          <div className="filter-error-banner" role="alert">
            <span>{filterError}</span>
            <button
              type="button"
              className="btn-ghost"
              onClick={onRefresh}
              aria-label="Retry filter query"
            >
              <RefreshCw size={12} />
            </button>
          </div>
        )}
      </div>

      <div className="conversation-items-container">
        {displayedConversations.length === 0 ? (
          <div className="empty-state">
            <MessageSquare size={32} />
            <p>
              {localSearch || hasActiveFilters
                ? 'No conversations matching current filters.'
                : isLoading
                ? 'Loading conversations...'
                : 'No conversations in this view.'}
            </p>
            {hasActiveFilters && onClearFilters && (
              <button
                type="button"
                className="btn-secondary"
                style={{ fontSize: '0.78rem', padding: '0.3rem 0.75rem', marginTop: '0.25rem' }}
                onClick={onClearFilters}
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          displayedConversations.map((conv) => {
            const contact = conv.contactId;
            const contactDisplayName =
              contact?.name || (contact?.phone ? `+${contact.phone}` : 'Customer');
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
                    <span
                      className="last-preview"
                      title={conv.lastMessagePreview || 'No messages yet'}
                    >
                      {conv.lastMessagePreview || <em>No messages yet</em>}
                    </span>

                    {(conv.unreadCount > 0 || conv.isMarkedUnread) && (
                      <span className="unread-badge" data-testid="unread-badge">
                        {conv.unreadCount > 0 ? conv.unreadCount : 1}
                      </span>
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
          <div className="load-more-container" style={{ padding: '0.75rem', textAlign: 'center' }}>
            <button
              type="button"
              className="btn-secondary load-more-btn"
              onClick={onLoadMore}
              disabled={isLoading || isLoadingMore}
              style={{ width: '100%', fontSize: '0.82rem', padding: '0.5rem' }}
            >
              {isLoadingMore ? 'Loading older chats...' : 'Load more conversations'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
