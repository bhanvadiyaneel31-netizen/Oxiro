import React, { useState, useEffect, useCallback, useRef } from 'react';
import type { Conversation, Message, InboxEventPayload } from '../../types';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import { useAuth } from '../../context/AuthContext';
import { ConversationList } from './ConversationList';
import { ChatPanel } from './ChatPanel';
import { ContactDetails } from './ContactDetails';

export const TeamInbox: React.FC = () => {
  const { user } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoadingConversations, setIsLoadingConversations] = useState<boolean>(true);
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false);
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'OPEN' | 'CLOSED' | 'UNREAD'>('ALL');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);

  // Keep a ref to the selected conversation ID for use in SSE callbacks
  const selectedConvIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedConvIdRef.current = selectedConversation?._id || null;
  }, [selectedConversation]);

  // Load conversations
  const loadConversations = useCallback(
    async (cursorParam?: string, append = false) => {
      setIsLoadingConversations(true);
      try {
        const filterParams: any = {};
        if (activeFilter === 'OPEN') filterParams.status = 'OPEN';
        if (activeFilter === 'CLOSED') filterParams.status = 'CLOSED';
        if (activeFilter === 'UNREAD') filterParams.unreadOnly = true;
        if (cursorParam) filterParams.cursor = cursorParam;

        const res = await api.inbox.listConversations(filterParams);
        if (res.success) {
          setConversations((prev) => (append ? [...prev, ...res.conversations] : res.conversations));
          setNextCursor(res.nextCursor);
          setHasMore(res.hasMore);
        }
      } catch (err) {
        console.error('Failed to load conversations:', err);
      } finally {
        setIsLoadingConversations(false);
      }
    },
    [activeFilter]
  );

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  // Load messages for a conversation
  const loadMessages = useCallback(async (conversationId: string) => {
    setIsLoadingMessages(true);
    try {
      const res = await api.inbox.listMessages(conversationId);
      if (res.success && res.messages) {
        setMessages(res.messages);
      }
    } catch (err) {
      console.error('Failed to load messages:', err);
    } finally {
      setIsLoadingMessages(false);
    }
  }, []);

  const handleSelectConversation = async (conv: Conversation) => {
    setSelectedConversation(conv);
    loadMessages(conv._id);

    // If conversation has unread messages, mark read
    if (conv.unreadCount > 0) {
      try {
        await api.inbox.markConversationRead(conv._id);
        setConversations((prev) =>
          prev.map((c) => (c._id === conv._id ? { ...c, unreadCount: 0 } : c))
        );
      } catch (err) {
        console.warn('Failed to mark read:', err);
      }
    }
  };

  // Reconcile real-time SSE events
  useEffect(() => {
    const unsubscribe = inboxSSE.subscribe((event: InboxEventPayload) => {
      const { type, data } = event;

      if (type === 'message.received') {
        const incomingMsg = data.message || data;
        const convId = incomingMsg?.conversationId || data.conversationId;

        // If for the currently open conversation, append without duplicating
        if (convId && convId === selectedConvIdRef.current) {
          setMessages((prev) => {
            const exists = prev.some(
              (m) =>
                m._id === incomingMsg._id ||
                (incomingMsg.whatsappMessageId && m.whatsappMessageId === incomingMsg.whatsappMessageId)
            );
            if (exists) return prev;
            return [...prev, incomingMsg];
          });
        }

        // Update preview in conversation list
        setConversations((prev) => {
          const index = prev.findIndex((c) => c._id === convId);
          if (index === -1) {
            // New conversation or not loaded, refresh
            loadConversations();
            return prev;
          }
          const updated = [...prev];
          const conv = updated[index];
          const isCurrentlyActive = convId === selectedConvIdRef.current;
          updated[index] = {
            ...conv,
            lastMessagePreview: incomingMsg.body || conv.lastMessagePreview,
            lastMessageAt: incomingMsg.createdAt || new Date().toISOString(),
            unreadCount: isCurrentlyActive ? 0 : conv.unreadCount + 1,
          };
          // Move updated to top
          const [moved] = updated.splice(index, 1);
          return [moved, ...updated];
        });
      } else if (type === 'message.sent') {
        const sentMsg = data.message || data;
        const convId = sentMsg?.conversationId || data.conversationId;

        if (convId && convId === selectedConvIdRef.current) {
          setMessages((prev) => {
            const exists = prev.some(
              (m) =>
                m._id === sentMsg._id ||
                (sentMsg.whatsappMessageId && m.whatsappMessageId === sentMsg.whatsappMessageId)
            );
            if (exists) return prev;
            return [...prev, sentMsg];
          });
        }

        // Update preview
        setConversations((prev) =>
          prev.map((c) =>
            c._id === convId
              ? {
                  ...c,
                  lastMessagePreview: sentMsg.body || c.lastMessagePreview,
                  lastMessageAt: sentMsg.createdAt || new Date().toISOString(),
                  unreadCount: 0,
                }
              : c
          )
        );
      } else if (type === 'message.status.updated') {
        const { messageId, status } = data;
        if (messageId && status) {
          setMessages((prev) =>
            prev.map((m) =>
              m._id === messageId || m.whatsappMessageId === messageId
                ? { ...m, status }
                : m
            )
          );
        }
      } else if (
        type === 'conversation.updated' ||
        type === 'conversation.assigned' ||
        type === 'conversation.unassigned' ||
        type === 'conversation.resolved' ||
        type === 'conversation.reopened'
      ) {
        const updatedConv = data.conversation || data;
        if (updatedConv?._id) {
          setConversations((prev) =>
            prev.map((c) => (c._id === updatedConv._id ? { ...c, ...updatedConv } : c))
          );
          if (selectedConvIdRef.current === updatedConv._id) {
            setSelectedConversation((prev) => (prev ? { ...prev, ...updatedConv } : null));
          }
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [loadConversations]);

  const handleSendMessage = async (text: string) => {
    if (!selectedConversation || !user) return;

    const res = await api.inbox.sendMessage(selectedConversation._id, {
      agentId: user.id,
      message: text,
      type: 'TEXT',
    });

    // Create optimistic message if needed while SSE confirms
    const optimisticMessage: Message = {
      _id: `temp_${Date.now()}`,
      tenantId: selectedConversation.tenantId,
      conversationId: selectedConversation._id,
      whatsappMessageId: res.messageId,
      direction: 'OUTBOUND',
      type: 'TEXT',
      body: text,
      status: 'SENT',
      source: 'HUMAN_AGENT',
      agentId: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    setMessages((prev) => {
      const exists = prev.some((m) => m.whatsappMessageId === res.messageId);
      if (exists) return prev;
      return [...prev, optimisticMessage];
    });

    setConversations((prev) =>
      prev.map((c) =>
        c._id === selectedConversation._id
          ? {
              ...c,
              lastMessagePreview: text,
              lastMessageAt: new Date().toISOString(),
              unreadCount: 0,
            }
          : c
      )
    );
  };

  const handleAssignToMe = async () => {
    if (!selectedConversation || !user) return;
    try {
      const res = await api.inbox.assignConversation(selectedConversation._id, user.id);
      if (res.success && res.conversation) {
        setSelectedConversation(res.conversation);
        setConversations((prev) =>
          prev.map((c) => (c._id === res.conversation._id ? res.conversation : c))
        );
      }
    } catch (err: any) {
      alert(`Assignment failed: ${err.message}`);
    }
  };

  const handleUnassign = async () => {
    if (!selectedConversation) return;
    try {
      const res = await api.inbox.unassignConversation(selectedConversation._id);
      if (res.success && res.conversation) {
        setSelectedConversation(res.conversation);
        setConversations((prev) =>
          prev.map((c) => (c._id === res.conversation._id ? res.conversation : c))
        );
      }
    } catch (err: any) {
      alert(`Unassign failed: ${err.message}`);
    }
  };

  const handleResolve = async () => {
    if (!selectedConversation) return;
    try {
      const res = await api.inbox.resolveConversation(selectedConversation._id);
      if (res.success && res.conversation) {
        setSelectedConversation(res.conversation);
        setConversations((prev) =>
          prev.map((c) => (c._id === res.conversation._id ? res.conversation : c))
        );
      }
    } catch (err: any) {
      alert(`Resolve failed: ${err.message}`);
    }
  };

  const handleReopen = async () => {
    if (!selectedConversation) return;
    try {
      const res = await api.inbox.reopenConversation(selectedConversation._id);
      if (res.success && res.conversation) {
        setSelectedConversation(res.conversation);
        setConversations((prev) =>
          prev.map((c) => (c._id === res.conversation._id ? res.conversation : c))
        );
      }
    } catch (err: any) {
      alert(`Reopen failed: ${err.message}`);
    }
  };

  return (
    <div style={{ display: 'flex', width: '100%', height: '100%', overflow: 'hidden' }}>
      <ConversationList
        conversations={conversations}
        selectedId={selectedConversation?._id || null}
        onSelect={handleSelectConversation}
        isLoading={isLoadingConversations}
        hasMore={hasMore}
        onLoadMore={() => nextCursor && loadConversations(nextCursor, true)}
        onRefresh={() => loadConversations()}
        activeFilter={activeFilter}
        onFilterChange={(filter) => setActiveFilter(filter)}
      />

      <ChatPanel
        conversation={selectedConversation}
        messages={messages}
        isLoadingMessages={isLoadingMessages}
        onSendMessage={handleSendMessage}
        onAssignToMe={handleAssignToMe}
        onUnassign={handleUnassign}
        onResolve={handleResolve}
        onReopen={handleReopen}
      />

      <ContactDetails conversation={selectedConversation} />
    </div>
  );
};
