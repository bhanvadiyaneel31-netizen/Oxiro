import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ConversationList } from '../components/inbox/ConversationList';
import { TeamInbox } from '../components/inbox/TeamInbox';
import { api } from '../api/client';
import type { Conversation, InboxFilterOptions } from '../types';

// Mock AuthContext
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'user_123',
      displayName: 'Alice Agent',
      role: 'AGENT',
      tenantId: 'tenant_123',
    },
  }),
}));

// Mock SSE
vi.mock('../api/sse', () => ({
  inboxSSE: {
    subscribe: () => () => {},
  },
}));

describe('Chats Package 3 — Server-Side Search and Multi-Filter Dropdowns', () => {
  const mockFilterOptions: InboxFilterOptions = {
    stages: ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'],
    tags: ['vip', 'enterprise', 'retail', 'priority'],
    agents: [
      { _id: 'agent_1', displayName: 'Agent Bob', email: 'bob@example.com', isOnline: true },
      { _id: 'agent_2', displayName: 'Agent Charlie', email: 'charlie@example.com', isOnline: false },
    ],
    campaigns: [
      { _id: 'camp_1', name: 'Spring Promo 2026', status: 'COMPLETED', createdAt: '2026-03-01' },
      { _id: 'camp_2', name: 'Diwali Mega Sale', status: 'COMPLETED', createdAt: '2026-10-01' },
    ],
    operationalStatuses: [
      { id: 'ALL', label: 'All Status' },
      { id: 'NEEDS_REPLY', label: 'Needs Reply' },
      { id: 'WAITING', label: 'Waiting' },
      { id: 'DUE_TODAY', label: 'Due Today' },
      { id: 'OVERDUE', label: 'Overdue' },
      { id: 'CLOSING_SOON', label: 'Closing Soon' },
    ],
  };

  const mockConversations: Conversation[] = [
    {
      _id: 'conv_1',
      tenantId: 'tenant_123',
      contactId: {
        _id: 'contact_1',
        name: 'Suresh Patel',
        phone: '919876543210',
        stage: 'DEMO',
        tags: ['vip', 'enterprise'],
      },
      status: 'OPEN',
      assignmentStatus: 'ASSIGNED',
      assignedAgentId: {
        _id: 'agent_1',
        displayName: 'Agent Bob',
        email: 'bob@example.com',
      },
      unreadCount: 2,
      lastMessagePreview: 'Inquiring about enterprise demo package',
      lastMessageAt: '2026-10-21T10:00:00Z',
      createdAt: '2026-10-20T10:00:00Z',
      updatedAt: '2026-10-21T10:00:00Z',
    },
    {
      _id: 'conv_2',
      tenantId: 'tenant_123',
      contactId: {
        _id: 'contact_2',
        name: 'Neha Sharma',
        phone: '919876543211',
        stage: 'CLIENT',
        tags: ['retail'],
      },
      status: 'OPEN',
      assignmentStatus: 'UNASSIGNED',
      unreadCount: 0,
      lastMessagePreview: 'Thank you for your service',
      lastMessageAt: '2026-10-21T09:00:00Z',
      createdAt: '2026-10-20T09:00:00Z',
      updatedAt: '2026-10-21T09:00:00Z',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('1. Renders all 5 multi-filter dropdowns and the server-side search input', () => {
    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        searchQuery=""
        onSearchChange={vi.fn()}
        operationalStatus="ALL"
        onOperationalStatusChange={vi.fn()}
        selectedAgent="ALL"
        onAgentChange={vi.fn()}
        selectedStage="ALL"
        onStageChange={vi.fn()}
        selectedTag="ALL"
        onTagChange={vi.fn()}
        selectedCampaign="ALL"
        onCampaignChange={vi.fn()}
        filterOptions={mockFilterOptions}
        onClearFilters={vi.fn()}
      />
    );

    expect(screen.getByPlaceholderText(/search by name or number/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/filter by operational status/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/filter by assigned agent/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/filter by sales stage/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/filter by contact tag/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/filter by campaign/i)).toBeInTheDocument();
  });

  it('2. Populates dropdown options accurately from filterOptions prop', () => {
    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        filterOptions={mockFilterOptions}
      />
    );

    // Check status options
    const statusSelect = screen.getByLabelText(/filter by operational status/i);
    expect(statusSelect).toHaveTextContent('All Status');
    expect(statusSelect).toHaveTextContent('Needs Reply');
    expect(statusSelect).toHaveTextContent('Due Today');
    expect(statusSelect).toHaveTextContent('Closing Soon');

    // Check agent options
    const agentSelect = screen.getByLabelText(/filter by assigned agent/i);
    expect(agentSelect).toHaveTextContent('All Agents');
    expect(agentSelect).toHaveTextContent('Assigned to Me');
    expect(agentSelect).toHaveTextContent('Unassigned');
    expect(agentSelect).toHaveTextContent('Agent Bob');
    expect(agentSelect).toHaveTextContent('Agent Charlie');

    // Check stage options
    const stageSelect = screen.getByLabelText(/filter by sales stage/i);
    expect(stageSelect).toHaveTextContent('All Stages');
    expect(stageSelect).toHaveTextContent('NEW LEAD');
    expect(stageSelect).toHaveTextContent('DEMO');
    expect(stageSelect).toHaveTextContent('CLIENT');

    // Check tag options
    const tagSelect = screen.getByLabelText(/filter by contact tag/i);
    expect(tagSelect).toHaveTextContent('All Tags');
    expect(tagSelect).toHaveTextContent('#vip');
    expect(tagSelect).toHaveTextContent('#enterprise');

    // Check campaign options
    const campaignSelect = screen.getByLabelText(/filter by campaign/i);
    expect(campaignSelect).toHaveTextContent('All Campaigns');
    expect(campaignSelect).toHaveTextContent('Spring Promo 2026');
    expect(campaignSelect).toHaveTextContent('Diwali Mega Sale');
  });

  it('3. Debounces search input and calls onSearchChange after 300ms', () => {
    const onSearchChange = vi.fn();
    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        searchQuery=""
        onSearchChange={onSearchChange}
        filterOptions={mockFilterOptions}
      />
    );

    const input = screen.getByPlaceholderText(/search by name or number/i);
    fireEvent.change(input, { target: { value: 'Suresh' } });

    // Should not fire immediately
    expect(onSearchChange).not.toHaveBeenCalled();

    // Fast-forward 290ms
    act(() => {
      vi.advanceTimersByTime(290);
    });
    expect(onSearchChange).not.toHaveBeenCalled();

    // Advance remaining 20ms (total > 300ms)
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(onSearchChange).toHaveBeenCalledWith('Suresh');
  });

  it('4. Clicking search clear (X) button immediately resets search and notifies parent', () => {
    const onSearchChange = vi.fn();
    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        searchQuery="active_search"
        onSearchChange={onSearchChange}
        filterOptions={mockFilterOptions}
      />
    );

    const clearBtn = screen.getByLabelText(/clear search text/i);
    expect(clearBtn).toBeInTheDocument();

    fireEvent.click(clearBtn);
    expect(onSearchChange).toHaveBeenCalledWith('');
  });

  it('5. Changing dropdown filters fires respective callbacks with selected values', () => {
    const onOperationalStatusChange = vi.fn();
    const onAgentChange = vi.fn();
    const onStageChange = vi.fn();
    const onTagChange = vi.fn();
    const onCampaignChange = vi.fn();

    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        operationalStatus="ALL"
        onOperationalStatusChange={onOperationalStatusChange}
        selectedAgent="ALL"
        onAgentChange={onAgentChange}
        selectedStage="ALL"
        onStageChange={onStageChange}
        selectedTag="ALL"
        onTagChange={onTagChange}
        selectedCampaign="ALL"
        onCampaignChange={onCampaignChange}
        filterOptions={mockFilterOptions}
      />
    );

    fireEvent.change(screen.getByLabelText(/filter by operational status/i), {
      target: { value: 'DUE_TODAY' },
    });
    expect(onOperationalStatusChange).toHaveBeenCalledWith('DUE_TODAY');

    fireEvent.change(screen.getByLabelText(/filter by assigned agent/i), {
      target: { value: 'ME' },
    });
    expect(onAgentChange).toHaveBeenCalledWith('ME');

    fireEvent.change(screen.getByLabelText(/filter by sales stage/i), {
      target: { value: 'DEMO' },
    });
    expect(onStageChange).toHaveBeenCalledWith('DEMO');

    fireEvent.change(screen.getByLabelText(/filter by contact tag/i), {
      target: { value: 'vip' },
    });
    expect(onTagChange).toHaveBeenCalledWith('vip');

    fireEvent.change(screen.getByLabelText(/filter by campaign/i), {
      target: { value: 'camp_1' },
    });
    expect(onCampaignChange).toHaveBeenCalledWith('camp_1');
  });

  it('6. Shows Clear button only when any filter or search query is active and invokes onClearFilters', () => {
    const onClearFilters = vi.fn();

    // Inactive state: no clear button
    const { rerender } = render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        searchQuery=""
        operationalStatus="ALL"
        selectedAgent="ALL"
        selectedStage="ALL"
        selectedTag="ALL"
        selectedCampaign="ALL"
        onClearFilters={onClearFilters}
        filterOptions={mockFilterOptions}
      />
    );

    expect(screen.queryByLabelText(/clear all filters/i)).not.toBeInTheDocument();

    // Active filter state: clear button appears
    rerender(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        searchQuery=""
        operationalStatus="CLOSING_SOON"
        selectedAgent="ALL"
        selectedStage="ALL"
        selectedTag="ALL"
        selectedCampaign="ALL"
        onClearFilters={onClearFilters}
        filterOptions={mockFilterOptions}
      />
    );

    const clearAllBtn = screen.getByLabelText(/clear all filters/i);
    expect(clearAllBtn).toBeInTheDocument();

    fireEvent.click(clearAllBtn);
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it('7. Displays filter error banner with retry button when filterError is provided', () => {
    const onRefresh = vi.fn();
    render(
      <ConversationList
        conversations={[]}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={onRefresh}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        filterError="Network connection timeout"
      />
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Network connection timeout');
    const retryBtn = screen.getByLabelText(/retry filter query/i);
    fireEvent.click(retryBtn);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('8. Shows friendly empty state with Reset Filters button when results are empty and filters active', () => {
    const onClearFilters = vi.fn();
    render(
      <ConversationList
        conversations={[]}
        selectedId={null}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
        searchQuery="non_existent"
        onClearFilters={onClearFilters}
      />
    );

    expect(screen.getByText(/no conversations matching current filters/i)).toBeInTheDocument();
    const resetBtn = screen.getByRole('button', { name: /reset filters/i });
    fireEvent.click(resetBtn);
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it('9. TeamInbox fetches filter options on mount and passes them to ConversationList', async () => {
    vi.useRealTimers();
    vi.spyOn(api.inbox, 'getFilterOptions').mockResolvedValue({
      success: true,
      ...mockFilterOptions,
    });
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversations,
      nextCursor: null,
      hasMore: false,
    });

    render(<TeamInbox />);

    await waitFor(() => {
      expect(api.inbox.getFilterOptions).toHaveBeenCalledTimes(1);
      expect(api.inbox.listConversations).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Suresh Patel')).toBeInTheDocument();
      expect(screen.getByText('Neha Sharma')).toBeInTheDocument();
    });
  });

  it('10. TeamInbox resets pagination cursor when search or filter changes', async () => {
    vi.useRealTimers();
    vi.spyOn(api.inbox, 'getFilterOptions').mockResolvedValue({
      success: true,
      ...mockFilterOptions,
    });
    const listSpy = vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversations,
      nextCursor: 'cursor_page_1',
      hasMore: true,
    });

    render(<TeamInbox />);

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({});
    });

    // Change status filter
    const statusSelect = screen.getByLabelText(/filter by operational status/i);
    fireEvent.change(statusSelect, { target: { value: 'NEEDS_REPLY' } });

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({
        operationalStatus: 'NEEDS_REPLY',
      });
    });
  });

  it('11. TeamInbox clears selected conversation safely when filtered out of results', async () => {
    vi.useRealTimers();
    vi.spyOn(api.inbox, 'getFilterOptions').mockResolvedValue({
      success: true,
      ...mockFilterOptions,
    });
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: mockConversations,
      nextCursor: null,
      hasMore: false,
    });
    vi.spyOn(api.inbox, 'listMessages').mockResolvedValue({
      success: true,
      messages: [],
      nextCursor: null,
      hasMore: false,
    });
    vi.spyOn(api.inbox, 'markConversationRead').mockResolvedValue({
      success: true,
      conversation: mockConversations[0],
    });

    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Suresh Patel')).toBeInTheDocument();
    });

    // Select conv_1
    fireEvent.click(screen.getByText('Suresh Patel'));

    // Now filter: return only conv_2
    vi.spyOn(api.inbox, 'listConversations').mockResolvedValue({
      success: true,
      conversations: [mockConversations[1]], // only Neha Sharma
      nextCursor: null,
      hasMore: false,
    });

    const statusSelect = screen.getByLabelText(/filter by operational status/i);
    fireEvent.change(statusSelect, { target: { value: 'WAITING' } });

    await waitFor(() => {
      expect(screen.queryByText('Suresh Patel')).not.toBeInTheDocument();
      expect(screen.getByText('Neha Sharma')).toBeInTheDocument();
    });
  });
});
