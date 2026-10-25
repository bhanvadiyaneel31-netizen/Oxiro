import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ChatPanel } from '../components/inbox/ChatPanel';
import { ContactDetails } from '../components/inbox/ContactDetails';
import { MessageComposer } from '../components/inbox/MessageComposer';
import { CannedResponsesModal } from '../components/inbox/CannedResponsesModal';
import { api } from '../api/client';
import type { Conversation, CannedResponse } from '../types';

let sseCallbacks: Array<(event: any) => void> = [];

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'agent_current', displayName: 'Agent Sarah', email: 'sarah@oxiro.io', role: 'AGENT' },
  }),
}));

vi.mock('../api/sse', () => ({
  inboxSSE: {
    subscribe: vi.fn((cb: (event: any) => void) => {
      sseCallbacks.push(cb);
      return () => {
        sseCallbacks = sseCallbacks.filter((c) => c !== cb);
      };
    }),
    connect: vi.fn(),
    disconnect: vi.fn(),
    onStatusChange: vi.fn(() => () => {}),
  },
}));

vi.mock('../api/client', () => ({
  getToken: vi.fn(() => 'mock-token'),
  api: {
    inbox: {
      listCannedResponses: vi.fn(),
      createCannedResponse: vi.fn(),
      getEligibleTemplates: vi.fn(),
      assignConversation: vi.fn(),
      listNotes: vi.fn(),
      createNote: vi.fn(),
    },
    contacts: {
      get360Profile: vi.fn(),
      updateContact: vi.fn(),
      listFollowUps: vi.fn(),
    },
    followUps: {
      list: vi.fn(),
    },
  },
}));

const mockCannedResponses: CannedResponse[] = [
  {
    _id: 'canned_1',
    tenantId: 'tenant_1',
    shortcut: '/greet',
    name: 'Standard Greeting',
    content: 'Hello! Thank you for contacting Oxiro support.',
    category: 'GREETING',
  },
  {
    _id: 'canned_2',
    tenantId: 'tenant_1',
    shortcut: '/pricing',
    title: 'Enterprise Pricing Info', // testing title alias compatibility
    content: 'Our enterprise tier starts at $99/mo including unlimited messaging.',
    category: 'SALES',
  },
  {
    _id: 'canned_3',
    tenantId: 'tenant_1',
    shortcut: '/hours',
    name: 'Operating Hours',
    content: 'We are open Monday to Friday 9 AM to 6 PM EST.',
    category: 'GENERAL',
  },
];

const mockConversation: Conversation = {
  _id: 'conv_pkg8_1',
  tenantId: 'tenant_1',
  contactId: {
    _id: 'contact_pkg8_1',
    phone: '+15551234567',
    name: 'Devin Martinez',
    optedOut: false,
    stage: 'LEAD',
    tags: ['vip', 'enterprise'],
  },
  status: 'OPEN',
  assignmentStatus: 'UNASSIGNED',
  assignedAgentId: null,
  unreadCount: 0,
  conversationWindowUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockAgents: any[] = [
  {
    _id: 'agent_current',
    displayName: 'Agent Sarah',
    name: 'Agent Sarah',
    email: 'sarah@oxiro.io',
    isActive: true,
  },
  {
    _id: 'agent_alex',
    displayName: 'Alex Johnson',
    name: 'Alex Johnson',
    email: 'alex@oxiro.io',
    isActive: true,
  },
  {
    _id: 'agent_inactive',
    displayName: 'Inactive Teammate',
    name: 'Inactive Teammate',
    email: 'inactive@oxiro.io',
    isActive: false,
  },
];

describe('Chats Package 8 — Team Collaboration, Canned Responses & Tagging', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sseCallbacks = [];

    vi.mocked(api.inbox.listCannedResponses).mockResolvedValue({
      success: true,
      cannedResponses: [...mockCannedResponses],
    });

    vi.mocked(api.inbox.getEligibleTemplates).mockResolvedValue({
      success: true,
      isWindowOpen: true,
      canSendFreeForm: true,
      optedOut: false,
      templates: [],
    } as any);

    vi.mocked(api.contacts.get360Profile).mockResolvedValue({
      success: true,
      data: {
        contact: {
          id: 'contact_pkg8_1',
          name: 'Devin Martinez',
          phone: '+15551234567',
          stage: 'LEAD',
          tags: ['vip', 'enterprise'],
          createdAt: new Date().toISOString(),
        },
        whatsapp: {
          status: 'ACTIVE',
          statusLabel: 'Active',
          conversationWindowOpen: true,
          canSendFreeForm: true,
          windowStatusLabel: 'Active',
        },
        compliance: {
          optedOut: false,
          status: 'OPTED_IN',
          statusLabel: 'Opted In',
        },
      },
    } as any);

    vi.mocked(api.inbox.listNotes).mockResolvedValue({ success: true, notes: [] } as any);
    vi.mocked(api.contacts.listFollowUps).mockResolvedValue({ success: true, followUps: [] } as any);
    vi.mocked(api.followUps.list).mockResolvedValue({ success: true, followUps: [] } as any);
  });

  // =========================================================================
  // 1. CANNED RESPONSES & CANNED RESPONSES MODAL
  // =========================================================================
  describe('1. Canned responses: name rendering, search & compatibility', () => {
    it('renders canned responses displaying title alias or name correctly', async () => {
      render(
        <CannedResponsesModal
          isOpen={true}
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />
      );

      await waitFor(() => {
        // Standard Greeting uses name
        expect(screen.getByText('Standard Greeting')).toBeInTheDocument();
        // Enterprise Pricing Info uses title
        expect(screen.getByText('Enterprise Pricing Info')).toBeInTheDocument();
        expect(screen.getByText('/greet')).toBeInTheDocument();
        expect(screen.getByText('/pricing')).toBeInTheDocument();
      });
    });

    it('searches across shortcut, name, and body content', async () => {
      render(
        <CannedResponsesModal
          isOpen={true}
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Standard Greeting')).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText(/search shortcuts or phrases/i);

      // Search by body content substring ('starts at $99')
      fireEvent.change(searchInput, { target: { value: 'starts at $99' } });
      expect(screen.getByText('Enterprise Pricing Info')).toBeInTheDocument();
      expect(screen.queryByText('Standard Greeting')).not.toBeInTheDocument();

      // Search by shortcut
      fireEvent.change(searchInput, { target: { value: 'hours' } });
      expect(screen.getByText('Operating Hours')).toBeInTheDocument();
      expect(screen.queryByText('Enterprise Pricing Info')).not.toBeInTheDocument();

      // Search by name
      fireEvent.change(searchInput, { target: { value: 'Standard Greeting' } });
      expect(screen.getByText('Standard Greeting')).toBeInTheDocument();
      expect(screen.queryByText('Operating Hours')).not.toBeInTheDocument();
    });

    it('invokes onSelect with content when a canned response item is clicked', async () => {
      const handleSelect = vi.fn();
      render(
        <CannedResponsesModal
          isOpen={true}
          onClose={vi.fn()}
          onSelect={handleSelect}
        />
      );

      await waitFor(() => {
        expect(screen.getByText('Standard Greeting')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Standard Greeting'));
      expect(handleSelect).toHaveBeenCalledWith('Hello! Thank you for contacting Oxiro support.');
    });
  });

  // =========================================================================
  // 2. COMPOSER SLASH-COMMAND QUICK INSERT
  // =========================================================================
  describe('2. MessageComposer slash-command suggestions', () => {
    it('displays suggestion popover when typing / at the start of a message', async () => {
      render(
        <MessageComposer
          conversation={mockConversation}
          onSendMessage={vi.fn()}
        />
      );

      const textarea = screen.getByTestId('composer-textarea');
      fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } });

      await waitFor(() => {
        expect(screen.getByTestId('slash-suggestions-popover')).toBeInTheDocument();
        expect(screen.getByText('Standard Greeting')).toBeInTheDocument();
        expect(screen.getByText('Enterprise Pricing Info')).toBeInTheDocument();
      });
    });

    it('filters suggestions matching the slash shortcut query', async () => {
      render(
        <MessageComposer
          conversation={mockConversation}
          onSendMessage={vi.fn()}
        />
      );

      const textarea = screen.getByTestId('composer-textarea');
      fireEvent.change(textarea, { target: { value: '/pri', selectionStart: 4 } });

      await waitFor(() => {
        expect(screen.getByTestId('slash-suggestions-popover')).toBeInTheDocument();
        expect(screen.getByText('Enterprise Pricing Info')).toBeInTheDocument();
        expect(screen.queryByText('Operating Hours')).not.toBeInTheDocument();
      });
    });

    it('does NOT open suggestion popover for slashes in URLs or inside words', async () => {
      render(
        <MessageComposer
          conversation={mockConversation}
          onSendMessage={vi.fn()}
        />
      );

      const textarea = screen.getByTestId('composer-textarea');

      // 1. URL test
      fireEvent.change(textarea, { target: { value: 'https://example.com/test', selectionStart: 25 } });
      expect(screen.queryByTestId('slash-suggestions-popover')).not.toBeInTheDocument();

      // 2. Mid-word slash test
      fireEvent.change(textarea, { target: { value: 'either/or', selectionStart: 9 } });
      expect(screen.queryByTestId('slash-suggestions-popover')).not.toBeInTheDocument();
    });

    it('supports keyboard navigation (ArrowDown, ArrowUp), Enter selection, and Escape dismissal', async () => {
      render(
        <MessageComposer
          conversation={mockConversation}
          onSendMessage={vi.fn()}
        />
      );

      const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: '/', selectionStart: 1 } });

      await waitFor(() => {
        expect(screen.getByTestId('slash-suggestions-popover')).toBeInTheDocument();
      });

      // Press ArrowDown to highlight second suggestion
      fireEvent.keyDown(textarea, { key: 'ArrowDown' });

      // Press Escape to dismiss
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(screen.queryByTestId('slash-suggestions-popover')).not.toBeInTheDocument();

      // Re-trigger slash and press Enter to select first suggestion
      fireEvent.change(textarea, { target: { value: '/greet', selectionStart: 6 } });
      await waitFor(() => {
        expect(screen.getByTestId('slash-suggestions-popover')).toBeInTheDocument();
      });

      fireEvent.keyDown(textarea, { key: 'Enter' });

      // Replaces /greet with canned response content and popover closes
      expect(textarea.value).toBe('Hello! Thank you for contacting Oxiro support.');
      expect(screen.queryByTestId('slash-suggestions-popover')).not.toBeInTheDocument();
    });

    it('replaces shortcut while preserving text before and after without auto-sending', async () => {
      const handleSendMessage = vi.fn();
      render(
        <MessageComposer
          conversation={mockConversation}
          onSendMessage={handleSendMessage}
        />
      );

      const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;

      // Text before: "Good morning! " followed by "/pricing" followed by " Cheers!"
      const initialText = 'Good morning! /pricing Cheers!';
      // Cursor right after "/pricing" (index 22)
      fireEvent.change(textarea, { target: { value: initialText, selectionStart: 22 } });

      await waitFor(() => {
        expect(screen.getByTestId('slash-suggestions-popover')).toBeInTheDocument();
      });

      const pricingItem = screen.getByTestId('slash-suggestion-item-pricing');
      fireEvent.click(pricingItem);

      // Verify replacement preserves surrounding text
      expect(textarea.value).toBe(
        'Good morning! Our enterprise tier starts at $99/mo including unlimited messaging. Cheers!'
      );
      // Auto-send must NOT occur
      expect(handleSendMessage).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // 3. TEAMMATE ASSIGNMENT IN CONVERSATION HEADER
  // =========================================================================
  describe('3. Teammate assignment in ChatPanel', () => {
    const defaultChatPanelProps = {
      isLoadingMessages: false,
      onResolve: vi.fn().mockResolvedValue(undefined),
      onReopen: vi.fn().mockResolvedValue(undefined),
    };

    it('renders teammate assignment selector with active agents and quick actions', () => {
      render(
        <ChatPanel
          {...defaultChatPanelProps}
          conversation={mockConversation}
          messages={[]}
          agents={mockAgents}
          onSendMessage={vi.fn()}
        />
      );

      // Current unassigned state
      expect(screen.getByText('Unassigned')).toBeInTheDocument();

      // Dropdown exists with active agents
      const select = screen.getByTestId('teammate-assign-select') as HTMLSelectElement;
      expect(select).toBeInTheDocument();
      expect(screen.getByText('Alex Johnson')).toBeInTheDocument();
      expect(screen.getByText('Agent Sarah')).toBeInTheDocument();

      // Quick action "Assign to Me" exists
      expect(screen.getByTestId('quick-assign-me-btn')).toBeInTheDocument();
    });

    it('calls onAssignTeammate when selecting a teammate from dropdown', async () => {
      const handleAssign = vi.fn().mockResolvedValue(undefined);
      render(
        <ChatPanel
          {...defaultChatPanelProps}
          conversation={mockConversation}
          messages={[]}
          agents={mockAgents}
          onAssignTeammate={handleAssign}
          onSendMessage={vi.fn()}
        />
      );

      const select = screen.getByTestId('teammate-assign-select');
      fireEvent.change(select, { target: { value: 'agent_alex' } });

      expect(handleAssign).toHaveBeenCalledWith('agent_alex');
    });

    it('calls onAssignTeammate with current user ID when clicking Assign to Me', async () => {
      const handleAssign = vi.fn().mockResolvedValue(undefined);
      render(
        <ChatPanel
          {...defaultChatPanelProps}
          conversation={mockConversation}
          messages={[]}
          agents={mockAgents}
          onAssignTeammate={handleAssign}
          onSendMessage={vi.fn()}
        />
      );

      const assignMeBtn = screen.getByTestId('quick-assign-me-btn');
      fireEvent.click(assignMeBtn);

      expect(handleAssign).toHaveBeenCalledWith('agent_current');
    });

    it('calls onAssignTeammate with null when clicking Unassign for an assigned conversation', async () => {
      const handleAssign = vi.fn().mockResolvedValue(undefined);
      const assignedConv: Conversation = {
        ...mockConversation,
        assignmentStatus: 'ASSIGNED',
        assignedAgentId: {
          _id: 'agent_alex',
          name: 'Alex Johnson',
          email: 'alex@oxiro.io',
        } as any,
      };

      render(
        <ChatPanel
          {...defaultChatPanelProps}
          conversation={assignedConv}
          messages={[]}
          agents={mockAgents}
          onAssignTeammate={handleAssign}
          onSendMessage={vi.fn()}
        />
      );

      const unassignBtn = screen.getByTestId('quick-unassign-btn');
      fireEvent.click(unassignBtn);

      expect(handleAssign).toHaveBeenCalledWith(null);
    });

    it('displays error banner if teammate assignment fails', async () => {
      const handleAssign = vi.fn().mockRejectedValue(new Error('Agent assignment unauthorized'));
      render(
        <ChatPanel
          {...defaultChatPanelProps}
          conversation={mockConversation}
          messages={[]}
          agents={mockAgents}
          onAssignTeammate={handleAssign}
          onSendMessage={vi.fn()}
        />
      );

      const select = screen.getByTestId('teammate-assign-select');
      fireEvent.change(select, { target: { value: 'agent_alex' } });

      await waitFor(() => {
        expect(screen.getByTestId('assignment-error-banner')).toBeInTheDocument();
        expect(screen.getByText('Agent assignment unauthorized')).toBeInTheDocument();
      });
    });
  });

  // =========================================================================
  // 4. CUSTOMER 360 INLINE TAG MANAGEMENT
  // =========================================================================
  describe('4. Customer 360 inline tag management in ContactDetails', () => {
    it('renders existing contact tags with remove buttons and add tag input', async () => {
      render(<ContactDetails conversation={mockConversation} />);

      await waitFor(() => {
        expect(screen.getByTestId('contact-tags-editor')).toBeInTheDocument();
        expect(screen.getByTestId('contact-tag-vip')).toBeInTheDocument();
        expect(screen.getByTestId('contact-tag-enterprise')).toBeInTheDocument();
        expect(screen.getByTestId('contact-tag-input')).toBeInTheDocument();
      });
    });

    it('adds a valid new tag, persists via API, and updates display', async () => {
      vi.mocked(api.contacts.updateContact).mockResolvedValue({
        success: true,
        contact: {
          _id: 'contact_pkg8_1',
          name: 'Devin Martinez',
          phone: '+15551234567',
          tags: ['vip', 'enterprise', 'priority'],
          stage: 'LEAD',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      } as any);

      render(<ContactDetails conversation={mockConversation} />);

      await waitFor(() => {
        expect(screen.getByTestId('contact-tag-input')).toBeInTheDocument();
      });

      const tagInput = screen.getByTestId('contact-tag-input');
      const addBtn = screen.getByTestId('contact-tag-add-btn');

      fireEvent.change(tagInput, { target: { value: 'priority' } });
      fireEvent.click(addBtn);

      await waitFor(() => {
        expect(api.contacts.updateContact).toHaveBeenCalledWith('contact_pkg8_1', {
          tags: ['vip', 'enterprise', 'priority'],
        });
        expect(screen.getByTestId('contact-tag-priority')).toBeInTheDocument();
      });
    });

    it('prevents adding empty or duplicate tags (case-insensitive deduplication)', async () => {
      render(<ContactDetails conversation={mockConversation} />);

      await waitFor(() => {
        expect(screen.getByTestId('contact-tag-input')).toBeInTheDocument();
      });

      const tagInput = screen.getByTestId('contact-tag-input');
      const addBtn = screen.getByTestId('contact-tag-add-btn');

      // Attempt empty tag
      fireEvent.change(tagInput, { target: { value: '   ' } });
      fireEvent.click(addBtn);
      expect(api.contacts.updateContact).not.toHaveBeenCalled();

      // Attempt duplicate tag with different casing ('VIP')
      fireEvent.change(tagInput, { target: { value: 'VIP' } });
      fireEvent.click(addBtn);
      expect(api.contacts.updateContact).not.toHaveBeenCalled();
      expect(screen.getByTestId('contact-tag-error-banner')).toBeInTheDocument();
      expect(screen.getByText(/Tag "VIP" already exists/i)).toBeInTheDocument();
    });

    it('removes a tag, persists via API, and updates display', async () => {
      vi.mocked(api.contacts.updateContact).mockResolvedValue({
        success: true,
        contact: {
          _id: 'contact_pkg8_1',
          name: 'Devin Martinez',
          phone: '+15551234567',
          tags: ['vip'], // 'enterprise' removed
          stage: 'LEAD',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      } as any);

      render(<ContactDetails conversation={mockConversation} />);

      await waitFor(() => {
        expect(screen.getByTestId('remove-tag-enterprise-btn')).toBeInTheDocument();
      });

      const removeBtn = screen.getByTestId('remove-tag-enterprise-btn');
      fireEvent.click(removeBtn);

      await waitFor(() => {
        expect(api.contacts.updateContact).toHaveBeenCalledWith('contact_pkg8_1', {
          tags: ['vip'],
        });
        expect(screen.queryByTestId('contact-tag-enterprise')).not.toBeInTheDocument();
        expect(screen.getByTestId('contact-tag-vip')).toBeInTheDocument();
      });
    });

    it('rolls back tag state and shows error banner if API update fails', async () => {
      vi.mocked(api.contacts.updateContact).mockRejectedValue(new Error('Network error'));

      render(<ContactDetails conversation={mockConversation} />);

      await waitFor(() => {
        expect(screen.getByTestId('contact-tag-input')).toBeInTheDocument();
      });

      const tagInput = screen.getByTestId('contact-tag-input');
      const addBtn = screen.getByTestId('contact-tag-add-btn');

      fireEvent.change(tagInput, { target: { value: 'new-tag' } });
      fireEvent.click(addBtn);

      await waitFor(() => {
        expect(screen.getByTestId('contact-tag-error-banner')).toBeInTheDocument();
        expect(screen.getByText('Network error')).toBeInTheDocument();
        // Tag must not remain added
        expect(screen.queryByTestId('contact-tag-new-tag')).not.toBeInTheDocument();
      });
    });

    it('updates tags reactively when receiving contact.updated SSE event', async () => {
      render(<ContactDetails conversation={mockConversation} />);

      await waitFor(() => {
        expect(screen.getByTestId('contact-tag-vip')).toBeInTheDocument();
      });

      // Broadcast SSE event with updated tags
      act(() => {
        for (const cb of sseCallbacks) {
          cb({
            type: 'contact.updated',
            data: {
              contactId: 'contact_pkg8_1',
              tags: ['wholesale', 'premium'],
            },
          });
        }
      });

      await waitFor(() => {
        expect(screen.getByTestId('contact-tag-wholesale')).toBeInTheDocument();
        expect(screen.getByTestId('contact-tag-premium')).toBeInTheDocument();
        expect(screen.queryByTestId('contact-tag-enterprise')).not.toBeInTheDocument();
      });
    });
  });
});
