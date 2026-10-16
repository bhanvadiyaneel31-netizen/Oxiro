import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ConversationList } from '../components/inbox/ConversationList';
import type { Conversation } from '../types';

const mockConversations: Conversation[] = [
  {
    _id: 'conv_1',
    tenantId: 'tenant_1',
    contactId: {
      _id: 'contact_1',
      phone: '15551234567',
      name: 'Alice Johnson',
      optedOut: false,
    },
    status: 'OPEN',
    assignmentStatus: 'UNASSIGNED',
    unreadCount: 2,
    lastMessagePreview: 'Hello, need help with my order!',
    lastMessageAt: new Date(Date.now() - 1000 * 60 * 5).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    _id: 'conv_2',
    tenantId: 'tenant_1',
    contactId: {
      _id: 'contact_2',
      phone: '15559876543',
      name: 'Bob Smith',
      optedOut: true,
    },
    status: 'CLOSED',
    assignmentStatus: 'ASSIGNED',
    unreadCount: 0,
    lastMessagePreview: 'STOP',
    lastMessageAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
];

describe('Conversation List (ConversationList)', () => {
  it('renders conversations with contact names, previews, and badges', () => {
    const onSelect = vi.fn();
    const onFilterChange = vi.fn();

    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={onSelect}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={onFilterChange}
      />
    );

    expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    expect(screen.getByText('Hello, need help with my order!')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument(); // Unread badge
    expect(screen.getByText('Bob Smith')).toBeInTheDocument();
    expect(screen.getByText(/opted out/i)).toBeInTheDocument();
  });

  it('filters conversations dynamically based on search query', () => {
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
      />
    );

    const searchInput = screen.getByPlaceholderText(/search by name or number/i);
    fireEvent.change(searchInput, { target: { value: 'alice' } });

    expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    expect(screen.queryByText('Bob Smith')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: '9876543' } });
    expect(screen.queryByText('Alice Johnson')).not.toBeInTheDocument();
    expect(screen.getByText('Bob Smith')).toBeInTheDocument();
  });

  it('triggers onSelect when clicking a conversation item', () => {
    const onSelect = vi.fn();

    render(
      <ConversationList
        conversations={mockConversations}
        selectedId={null}
        onSelect={onSelect}
        isLoading={false}
        hasMore={false}
        onLoadMore={vi.fn()}
        onRefresh={vi.fn()}
        activeFilter="ALL"
        onFilterChange={vi.fn()}
      />
    );

    fireEvent.click(screen.getByText('Alice Johnson'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(mockConversations[0]);
  });

  it('handles filter tab switching', () => {
    const onFilterChange = vi.fn();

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
        onFilterChange={onFilterChange}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /unread/i }));
    expect(onFilterChange).toHaveBeenCalledWith('UNREAD');

    fireEvent.click(screen.getByRole('button', { name: /closed/i }));
    expect(onFilterChange).toHaveBeenCalledWith('CLOSED');
  });

  it('displays empty state when list is empty', () => {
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
      />
    );

    expect(screen.getByText(/no conversations in this view/i)).toBeInTheDocument();
  });
});
