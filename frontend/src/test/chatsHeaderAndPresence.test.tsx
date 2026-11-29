import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TeamInbox } from '../components/inbox/TeamInbox';
import { ConversationList } from '../components/inbox/ConversationList';
import { ChatPanel } from '../components/inbox/ChatPanel';
import { api } from '../api/client';
import type { Conversation, InboxFilterOptions } from '../types';

// Mock AuthContext
vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'agent_1',
      displayName: 'Alex Morgan',
      role: 'ADMIN',
      tenantId: 'tenant_1',
    },
  }),
}));

// Mock SSE
let sseListeners: Array<(event: any) => void> = [];
vi.mock('../api/sse', () => ({
  inboxSSE: {
    subscribe: (cb: (event: any) => void) => {
      sseListeners.push(cb);
      return () => {
        sseListeners = sseListeners.filter((l) => l !== cb);
      };
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
    onStatusChange: vi.fn(() => () => {}),
  },
}));

// Mock API client
vi.mock('../api/client', () => ({
  api: {
    inbox: {
      getFilterOptions: vi.fn(),
      listConversations: vi.fn(),
      listMessages: vi.fn(),
      sendMessage: vi.fn(),
      sendMedia: vi.fn(),
      markConversationRead: vi.fn().mockResolvedValue({ success: true }),
      markConversationUnread: vi.fn(),
      assignConversation: vi.fn(),
      unassignConversation: vi.fn(),
      resolveConversation: vi.fn(),
      reopenConversation: vi.fn(),
      getEligibleTemplates: vi.fn().mockResolvedValue({ success: true, templates: [] }),
      listCannedResponses: vi.fn().mockResolvedValue({ success: true, responses: [] }),
      listNotes: vi.fn().mockResolvedValue({ success: true, notes: [] }),
      createNote: vi.fn(),
    },
    contacts: {
      get360Profile: vi.fn(),
      updateContact: vi.fn(),
      listFollowUps: vi.fn().mockResolvedValue({ success: true, followUps: [] }),
      createFollowUp: vi.fn(),
    },
    templates: {
      listTemplates: vi.fn().mockResolvedValue({ templates: [] }),
    },
  },
}));

describe('Chats Header Simplification & Online Presence Verification', () => {
  const mockConversations: Conversation[] = [
    {
      _id: 'conv_1',
      tenantId: 'tenant_1',
      contactId: {
        _id: 'contact_1',
        name: 'Aarav Sharma',
        phone: '919876543210',
        stage: 'NEW_LEAD',
        tags: ['vip'],
        status: 'ACTIVE',
        expectedBusiness: 50000,
        optedOut: false,
      },
      lastMessagePreview: 'Hello, I need pricing information for enterprise.',
      lastMessageAt: new Date().toISOString(),
      unreadCount: 3,
      status: 'OPEN',
      agentId: 'agent_1',
      agent: {
        _id: 'agent_1',
        displayName: 'Alex Morgan',
      },
      updatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    },
    {
      _id: 'conv_2',
      tenantId: 'tenant_1',
      contactId: {
        _id: 'contact_2',
        name: 'Priya Patel',
        phone: '919876543211',
        stage: 'CLIENT',
        tags: ['retail'],
        status: 'ACTIVE',
        optedOut: false,
      },
      lastMessagePreview: 'Thank you for following up!',
      lastMessageAt: new Date(Date.now() - 3600000).toISOString(),
      unreadCount: 0,
      status: 'OPEN',
      updatedAt: new Date(Date.now() - 3600000).toISOString(),
      createdAt: new Date().toISOString(),
    },
  ];

  const mockFilterOptions: InboxFilterOptions = {
    stages: ['NEW_LEAD', 'LEAD', 'CONTACTED', 'DEMO', 'CLIENT', 'NOT_INTERESTED'],
    tags: ['vip', 'retail'],
    agents: [{ _id: 'agent_1', displayName: 'Alex Morgan', email: 'alex@oxiro.io', isOnline: true }],
    campaigns: [],
    operationalStatuses: [
      { id: 'ALL', label: 'All Status' },
      { id: 'NEEDS_REPLY', label: 'Needs Reply' },
      { id: 'OVERDUE', label: 'Overdue' },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (api.inbox.listConversations as any).mockResolvedValue({
      success: true,
      conversations: mockConversations,
      hasMore: false,
    });
    (api.inbox.getFilterOptions as any).mockResolvedValue(mockFilterOptions);
    (api.inbox.listMessages as any).mockResolvedValue({
      success: true,
      messages: [],
      hasMore: false,
    });
    (api.contacts.get360Profile as any).mockResolvedValue({
      success: true,
      contact: mockConversations[0].contactId,
      stats: {},
    });
    (api.contacts.listFollowUps as any).mockResolvedValue({ success: true, followUps: [] });
  });

  it('1. Chats header renders title on left and exactly 3 action buttons (Search, Analytics, Notifications) on right', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Aarav Sharma')).toBeInTheDocument();
    });

    // Heading "Chats" is present on the left
    const heading = screen.getByRole('heading', { level: 2, name: /chats/i });
    expect(heading).toBeInTheDocument();

    // Exactly 3 action buttons on the right
    const searchBtn = screen.getByTitle(/search chats/i);
    expect(searchBtn).toBeInTheDocument();

    const analyticsBtn = screen.getByTitle(/chat analytics/i);
    expect(analyticsBtn).toBeInTheDocument();

    const notificationsBtn = screen.getByTitle(/notifications/i);
    expect(notificationsBtn).toBeInTheDocument();
    expect(notificationsBtn.querySelector('.notification-badge-red')).toBeInTheDocument();
  });

  it('2. Unnecessary Refresh button and duplicate Search all pill are removed from Chats header', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Aarav Sharma')).toBeInTheDocument();
    });

    // Refresh button is completely removed from the header
    expect(screen.queryByTitle(/refresh conversations/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/refresh conversations/i)).not.toBeInTheDocument();

    // Duplicate "Search all" pill is removed
    expect(screen.queryByText('Search all')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/global search contacts and chats/i)).not.toBeInTheDocument();
  });

  it('3. Header search button focuses the search input below', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Aarav Sharma')).toBeInTheDocument();
    });

    const searchBtn = screen.getByTitle(/search chats/i);
    const searchInput = screen.getByPlaceholderText(/search by name or number/i);

    expect(searchInput).not.toHaveFocus();
    fireEvent.click(searchBtn);
    expect(searchInput).toHaveFocus();
  });

  it('4. Search input below header functions correctly with debounced queries', async () => {
    render(<TeamInbox />);

    await waitFor(() => {
      expect(screen.getByText('Aarav Sharma')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/search by name or number/i);
    fireEvent.change(searchInput, { target: { value: 'Priya' } });

    await waitFor(() => {
      expect(api.inbox.listConversations).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Priya' })
      );
    });
  });

  it('5. Contact avatars in ConversationList NEVER render green online status dots', async () => {
    const { container } = render(
      <ConversationList
        conversations={mockConversations}
        selectedId={mockConversations[0]._id}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
      />
    );

    // Both contacts rendered
    expect(screen.getByText('Aarav Sharma')).toBeInTheDocument();
    expect(screen.getByText('Priya Patel')).toBeInTheDocument();

    // Ensure NO avatar status dots exist
    const statusDots = container.querySelectorAll('.avatar-status-dot');
    expect(statusDots.length).toBe(0);

    const activeDots = container.querySelectorAll('.avatar-status-dot.active');
    expect(activeDots.length).toBe(0);

    // Verify avatars have clean initials
    const avatars = container.querySelectorAll('.conversation-avatar');
    expect(avatars.length).toBe(2);
    expect(avatars[0].textContent?.trim()).toBe('AS');
    expect(avatars[1].textContent?.trim()).toBe('PP');
  });

  it('6. Contact avatar in ChatPanel header NEVER renders a green online status dot', () => {
    const { container } = render(
      <ChatPanel
        conversation={mockConversations[0]}
        messages={[]}
        onSendMessage={vi.fn()}
        isLoadingMessages={false}
        hasMoreMessages={false}
        onToggleContactDetails={vi.fn()}
        isContactDetailsOpen={false}
      />
    );

    // Avatar in ChatPanel
    const chatAvatar = container.querySelector('.chat-contact-avatar');
    expect(chatAvatar).toBeInTheDocument();
    expect(chatAvatar?.textContent?.trim()).toBe('AS');

    // Ensure NO chat avatar status dot exists
    const chatStatusDots = container.querySelectorAll('.chat-avatar-status-dot');
    expect(chatStatusDots.length).toBe(0);
  });

  it('7. Preserves chat tabs (All, Overdue, Unread, Muted) and filter dropdown functionality', async () => {
    const handleFilterChange = vi.fn();
    const handleStageChange = vi.fn();
    const handleAgentChange = vi.fn();

    const { container } = render(
      <ConversationList
        conversations={mockConversations}
        selectedId={mockConversations[0]._id}
        onSelect={vi.fn()}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={handleFilterChange}
        filterOptions={mockFilterOptions}
        selectedStage="ALL"
        onStageChange={handleStageChange}
        selectedAgent="ALL"
        onAgentChange={handleAgentChange}
      />
    );

    // Filter tabs exist
    const filterTabs = container.querySelectorAll('.filter-tab');
    expect(filterTabs.length).toBe(4);

    // Click Unread tab (index 2)
    fireEvent.click(filterTabs[2]);
    expect(handleFilterChange).toHaveBeenCalledWith('UNREAD');

    // Stage dropdown
    const stageSelect = screen.getByDisplayValue(/all stages/i);
    fireEvent.change(stageSelect, { target: { value: 'CLIENT' } });
    expect(handleStageChange).toHaveBeenCalledWith('CLIENT');
  });
});
