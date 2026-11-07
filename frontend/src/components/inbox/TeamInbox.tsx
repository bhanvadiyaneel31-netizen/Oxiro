import React, { useState, useEffect, useCallback, useRef } from 'react';
import type {
  Conversation,
  Message,
  InboxEventPayload,
  OperationalStatus,
  InboxFilterOptions,
  ConversationFilterParams,
  SendHumanMessagePayload,
} from '../../types';
import { api } from '../../api/client';
import { inboxSSE } from '../../api/sse';
import { useAuth } from '../../context/AuthContext';
import { ConversationList } from './ConversationList';
import { ChatPanel } from './ChatPanel';
import { ContactDetails } from './ContactDetails';
import {
  Send,
  FileText,
  Radio,
  MessageSquare,
  Users,
  UserCheck,
  DollarSign,
  Zap,
  ChevronRight,
} from 'lucide-react';
import './TeamInbox.css';

export const DEFAULT_CHATS_WIDTH = 320;
export const MIN_CHATS_WIDTH = 240;
export const MAX_CHATS_WIDTH = 520;
export const MIN_CONVERSATION_WIDTH = 360;
export const CRM_PANEL_WIDTH = 370;
export const CHATS_WIDTH_STORAGE_KEY = 'oxiro_chats_list_width';

export const TeamInbox: React.FC = () => {
  const { user } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoadingConversations, setIsLoadingConversations] = useState<boolean>(true);
  const [isLoadingMoreConversations, setIsLoadingMoreConversations] = useState<boolean>(false);
  const [isLoadingMessages, setIsLoadingMessages] = useState<boolean>(false);
  const [messagesNextCursor, setMessagesNextCursor] = useState<string | null>(null);
  const [hasMoreMessages, setHasMoreMessages] = useState<boolean>(false);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = useState<boolean>(false);
  const [olderMessagesError, setOlderMessagesError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<'ALL' | 'OPEN' | 'CLOSED' | 'UNREAD'>('ALL');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);

  // Multi-Filter Dropdowns State
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [operationalStatus, setOperationalStatus] = useState<OperationalStatus>('ALL');
  const [selectedAgent, setSelectedAgent] = useState<string>('ALL');
  const [selectedStage, setSelectedStage] = useState<string>('ALL');
  const [selectedTag, setSelectedTag] = useState<string>('ALL');
  const [selectedCampaign, setSelectedCampaign] = useState<string>('ALL');
  const [filterOptions, setFilterOptions] = useState<InboxFilterOptions | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [isContactDetailsOpen, setIsContactDetailsOpen] = useState<boolean>(true);
  const [isMetricsRailCollapsed, setIsMetricsRailCollapsed] = useState<boolean>(false);

  // Horizontal Resizing State between Chats List & Conversation Panel
  const [chatsWidth, setChatsWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(CHATS_WIDTH_STORAGE_KEY);
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= MIN_CHATS_WIDTH && parsed <= MAX_CHATS_WIDTH) {
          return parsed;
        }
      }
    } catch {
      // Graceful fallback if localStorage is unavailable
    }
    return DEFAULT_CHATS_WIDTH;
  });
  const [isResizingChats, setIsResizingChats] = useState<boolean>(false);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const dragStartXRef = useRef<number>(0);
  const dragStartWidthRef = useRef<number>(DEFAULT_CHATS_WIDTH);

  // Persist chatsWidth changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(CHATS_WIDTH_STORAGE_KEY, String(chatsWidth));
    } catch {
      // Storage unavailable or quota exceeded
    }
  }, [chatsWidth]);

  // Window resize handler: ensure conversation panel has at least MIN_CONVERSATION_WIDTH
  useEffect(() => {
    const handleWindowResize = () => {
      if (!workspaceRef.current) return;
      const workspaceWidth = workspaceRef.current.clientWidth;
      const crmWidth = isContactDetailsOpen ? CRM_PANEL_WIDTH : 0;
      const maxAllowed = workspaceWidth - crmWidth - MIN_CONVERSATION_WIDTH;
      if (maxAllowed >= MIN_CHATS_WIDTH && chatsWidth > maxAllowed) {
        setChatsWidth(Math.floor(maxAllowed));
      }
    };

    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, [chatsWidth, isContactDetailsOpen]);

  // Pointer move and pointer up listeners during active dragging
  useEffect(() => {
    if (!isResizingChats) return;

    const handlePointerMove = (e: PointerEvent) => {
      const delta = e.clientX - dragStartXRef.current;
      let newWidth = dragStartWidthRef.current + delta;

      // Bound within min & max constraints
      newWidth = Math.max(MIN_CHATS_WIDTH, Math.min(MAX_CHATS_WIDTH, newWidth));

      // Ensure conversation panel doesn't get squeezed below MIN_CONVERSATION_WIDTH
      if (workspaceRef.current) {
        const workspaceWidth = workspaceRef.current.clientWidth;
        const crmWidth = isContactDetailsOpen ? CRM_PANEL_WIDTH : 0;
        const maxAllowed = workspaceWidth - crmWidth - MIN_CONVERSATION_WIDTH;
        if (maxAllowed >= MIN_CHATS_WIDTH) {
          newWidth = Math.min(newWidth, maxAllowed);
        }
      }

      setChatsWidth(Math.round(newWidth));
    };

    const handlePointerUp = () => {
      setIsResizingChats(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [isResizingChats, isContactDetailsOpen]);

  // Handle pointer down on resizer divider
  const handleResizerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    setIsResizingChats(true);
    dragStartXRef.current = e.clientX;
    dragStartWidthRef.current = chatsWidth;

    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };

  // Keyboard accessibility on the resizer separator
  const handleResizerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === 'ArrowLeft') {
      delta = -16;
    } else if (e.key === 'ArrowRight') {
      delta = 16;
    } else if (e.key === 'Home') {
      setChatsWidth(MIN_CHATS_WIDTH);
      return;
    } else if (e.key === 'End') {
      setChatsWidth(MAX_CHATS_WIDTH);
      return;
    } else if (e.key === 'Enter') {
      setChatsWidth(DEFAULT_CHATS_WIDTH);
      return;
    } else {
      return;
    }

    e.preventDefault();
    setChatsWidth((prev) => Math.max(MIN_CHATS_WIDTH, Math.min(MAX_CHATS_WIDTH, prev + delta)));
  };

  const handleResizerDoubleClick = () => {
    setChatsWidth(DEFAULT_CHATS_WIDTH);
  };

  // Stale request tracking
  const requestIdRef = useRef(0);
  const messageRequestIdRef = useRef(0);
  const readActionSeqRef = useRef(0);

  // Keep a ref to the selected conversation ID for use in SSE callbacks
  const selectedConvIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedConvIdRef.current = selectedConversation?._id || null;
  }, [selectedConversation]);

  // Load filter options from API on mount
  useEffect(() => {
    let isMounted = true;
    const fetchFilterOptions = async () => {
      try {
        const res = await api.inbox.getFilterOptions();
        if (isMounted && res.success) {
          setFilterOptions({
            stages: res.stages,
            tags: res.tags,
            agents: res.agents,
            campaigns: res.campaigns,
            operationalStatuses: res.operationalStatuses,
          });
        }
      } catch (err: any) {
        console.warn('Failed to load filter options:', err);
      }
    };
    fetchFilterOptions();
    return () => {
      isMounted = false;
    };
  }, []);

  // Load conversations with server-side filters & search
  const loadConversations = useCallback(
    async (cursorParam?: string, append = false) => {
      const currentReqId = ++requestIdRef.current;
      if (append) {
        setIsLoadingMoreConversations(true);
      } else {
        setIsLoadingConversations(true);
      }
      setFilterError(null);

      try {
        const filterParams: ConversationFilterParams = {};
        if (activeFilter === 'OPEN') filterParams.status = 'OPEN';
        if (activeFilter === 'CLOSED') filterParams.status = 'CLOSED';
        if (activeFilter === 'UNREAD') filterParams.unreadOnly = true;

        if (operationalStatus !== 'ALL') filterParams.operationalStatus = operationalStatus;
        if (selectedAgent !== 'ALL') filterParams.agent = selectedAgent;
        if (selectedStage !== 'ALL') filterParams.stage = selectedStage;
        if (selectedTag !== 'ALL') filterParams.tags = selectedTag;
        if (selectedCampaign !== 'ALL') filterParams.campaignId = selectedCampaign;
        if (searchQuery.trim()) filterParams.search = searchQuery.trim();
        if (cursorParam) filterParams.cursor = cursorParam;

        const res = await api.inbox.listConversations(filterParams);

        // Cancel / disregard stale responses
        if (currentReqId !== requestIdRef.current) {
          return;
        }

        if (res.success) {
          setConversations((prev) => {
            if (!append) {
              // Preserve message selection when appropriate, but clear selection safely if the selected
              // conversation no longer matches the active filters.
              if (selectedConvIdRef.current) {
                const stillMatches = res.conversations.some((c) => c._id === selectedConvIdRef.current);
                if (!stillMatches) {
                  setSelectedConversation(null);
                  setMessages([]);
                }
              }
              return res.conversations;
            }

            // Append with deduplication to prevent duplicate entries if pages overlap or SSE arrived
            const seen = new Set(prev.map((c) => c._id));
            const unique = res.conversations.filter((c) => !seen.has(c._id));
            return [...prev, ...unique];
          });
          setNextCursor(res.nextCursor);
          setHasMore(res.hasMore);
        }
      } catch (err: any) {
        if (currentReqId === requestIdRef.current) {
          console.error('Failed to load conversations:', err);
          setFilterError(err.message || 'Failed to load conversations');
        }
      } finally {
        if (currentReqId === requestIdRef.current) {
          setIsLoadingConversations(false);
          setIsLoadingMoreConversations(false);
        }
      }
    },
    [
      activeFilter,
      operationalStatus,
      selectedAgent,
      selectedStage,
      selectedTag,
      selectedCampaign,
      searchQuery,
    ]
  );

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  const handleClearAllFilters = () => {
    setSearchQuery('');
    setActiveFilter('ALL');
    setOperationalStatus('ALL');
    setSelectedAgent('ALL');
    setSelectedStage('ALL');
    setSelectedTag('ALL');
    setSelectedCampaign('ALL');
  };

  // Load initial messages for a conversation
  const loadMessages = useCallback(async (conversationId: string) => {
    const currentMsgReqId = ++messageRequestIdRef.current;
    setIsLoadingMessages(true);
    setOlderMessagesError(null);
    setMessagesNextCursor(null);
    setHasMoreMessages(false);
    try {
      const res = await api.inbox.listMessages(conversationId);
      if (currentMsgReqId !== messageRequestIdRef.current) {
        return;
      }
      if (res.success && res.messages) {
        setMessages(res.messages);
        setMessagesNextCursor(res.nextCursor || null);
        setHasMoreMessages(Boolean(res.hasMore));
      }
    } catch (err: any) {
      if (currentMsgReqId === messageRequestIdRef.current) {
        console.error('Failed to load messages:', err);
        setOlderMessagesError(err.message || 'Failed to load messages');
      }
    } finally {
      if (currentMsgReqId === messageRequestIdRef.current) {
        setIsLoadingMessages(false);
      }
    }
  }, []);

  // Load older messages (prepend to thread)
  const loadOlderMessages = useCallback(async () => {
    if (!selectedConversation || !messagesNextCursor || isLoadingOlderMessages) {
      return;
    }
    const currentMsgReqId = messageRequestIdRef.current;
    setIsLoadingOlderMessages(true);
    setOlderMessagesError(null);
    try {
      const res = await api.inbox.listMessages(selectedConversation._id, {
        cursor: messagesNextCursor,
        limit: 50,
      });
      if (currentMsgReqId !== messageRequestIdRef.current) {
        return;
      }
      if (res.success && res.messages) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m._id));
          const existingWaIds = new Set(
            prev.filter((m) => m.whatsappMessageId).map((m) => m.whatsappMessageId)
          );
          const uniqueOlder = res.messages.filter(
            (m) =>
              !existingIds.has(m._id) &&
              (!m.whatsappMessageId || !existingWaIds.has(m.whatsappMessageId))
          );
          return [...uniqueOlder, ...prev];
        });
        setMessagesNextCursor(res.nextCursor || null);
        setHasMoreMessages(Boolean(res.hasMore));
      }
    } catch (err: any) {
      if (currentMsgReqId === messageRequestIdRef.current) {
        console.error('Failed to load older messages:', err);
        setOlderMessagesError(err.message || 'Failed to load older messages');
      }
    } finally {
      if (currentMsgReqId === messageRequestIdRef.current) {
        setIsLoadingOlderMessages(false);
      }
    }
  }, [selectedConversation, messagesNextCursor, isLoadingOlderMessages]);

  const handleSelectConversation = async (conv: Conversation) => {
    if (selectedConversation?._id === conv._id) return;
    selectedConvIdRef.current = conv._id;
    setSelectedConversation(conv);
    setMessages([]);
    loadMessages(conv._id);

    // If conversation has unread messages or was marked unread, mark read upon deliberate agent review
    if (conv.unreadCount > 0 || conv.isMarkedUnread) {
      const readReqSeq = ++readActionSeqRef.current;
      try {
        await api.inbox.markConversationRead(conv._id);
        if (readReqSeq !== readActionSeqRef.current) return;
        setConversations((prev) =>
          prev.map((c) =>
            c._id === conv._id
              ? { ...c, unreadCount: 0, isMarkedUnread: false, markedUnreadAt: null }
              : c
          )
        );
        setSelectedConversation((prev) =>
          prev && prev._id === conv._id
            ? { ...prev, unreadCount: 0, isMarkedUnread: false, markedUnreadAt: null }
            : prev
        );
      } catch (err) {
        console.warn('Failed to mark read:', err);
      }
    }
  };

  const handleMarkUnread = async () => {
    if (!selectedConversation) return;
    const convId = selectedConversation._id;
    const unreadReqSeq = ++readActionSeqRef.current;

    try {
      const res = await api.inbox.markConversationUnread(convId);
      if (unreadReqSeq !== readActionSeqRef.current) return;
      if (res.success && res.conversation) {
        const updated = res.conversation;
        setConversations((prev) =>
          prev.map((c) =>
            c._id === convId ? { ...c, ...updated, isMarkedUnread: true } : c
          )
        );
        setSelectedConversation((prev) =>
          prev && prev._id === convId ? { ...prev, ...updated, isMarkedUnread: true } : prev
        );
      }
    } catch (err: any) {
      console.error('Failed to mark unread:', err);
      throw err;
    }
  };

  // Reconcile real-time SSE events
  useEffect(() => {
    const unsubscribe = inboxSSE.subscribe((event: InboxEventPayload) => {
      const { type, data } = event;

      if (type === 'message.received') {
        const incomingMsg = data.message || data;
        const convId = incomingMsg?.conversationId || data.conversationId;
        const windowExpiresAt = data.serviceWindowExpiresAt || data.conversationWindowUntil;
        const lastInboundAt = data.lastInboundMessageAt;
        const isWindowOpen = data.isServiceWindowOpen;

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

          // Refresh selected conversation with updated 24h customer service window
          setSelectedConversation((prev) => {
            if (!prev || prev._id !== convId) return prev;
            return {
              ...prev,
              lastMessagePreview: incomingMsg.body || prev.lastMessagePreview,
              lastMessageAt: incomingMsg.createdAt || new Date().toISOString(),
              unreadCount: 0,
              ...(windowExpiresAt ? { conversationWindowUntil: windowExpiresAt, serviceWindowExpiresAt: windowExpiresAt } : {}),
              ...(lastInboundAt ? { lastInboundMessageAt: lastInboundAt } : {}),
              ...(typeof isWindowOpen === 'boolean' ? { isServiceWindowOpen: isWindowOpen } : {}),
            };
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
            ...(windowExpiresAt ? { conversationWindowUntil: windowExpiresAt, serviceWindowExpiresAt: windowExpiresAt } : {}),
            ...(lastInboundAt ? { lastInboundMessageAt: lastInboundAt } : {}),
            ...(typeof isWindowOpen === 'boolean' ? { isServiceWindowOpen: isWindowOpen } : {}),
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
          const STATUS_RANK: Record<string, number> = {
            PENDING: 0,
            ACCEPTED: 1,
            SENT: 2,
            DELIVERED: 3,
            READ: 4,
            FAILED: 5,
            UNCERTAIN: 0,
          };
          setMessages((prev) =>
            prev.map((m) => {
              if (m._id === messageId || m.whatsappMessageId === messageId) {
                const currentRank = STATUS_RANK[(m.status || '').toUpperCase()] || 0;
                const newRank = STATUS_RANK[(status || '').toUpperCase()] || 0;
                // Terminal failed cannot be overridden by non-failed
                if (currentRank === 5 && newRank !== 5) {
                  return m;
                }
                // Out-of-order or regressive status update blocked (e.g. read -> delivered)
                if (currentRank >= newRank && currentRank > 0 && !(currentRank === 5 && newRank === 5)) {
                  return m;
                }
                return { ...m, status: (status.toUpperCase() as any) };
              }
              return m;
            })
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
        const targetId = updatedConv?._id || data.conversationId;
        if (targetId) {
          setConversations((prev) =>
            prev.map((c) => {
              if (c._id !== targetId) return c;
              if (c.updatedAt && updatedConv.updatedAt) {
                const cTime = new Date(c.updatedAt).getTime();
                const uTime = new Date(updatedConv.updatedAt).getTime();
                if (uTime < cTime) {
                  return c;
                }
              }
              return { ...c, ...updatedConv };
            })
          );
          if (selectedConvIdRef.current === targetId) {
            setSelectedConversation((prev) => {
              if (!prev || prev._id !== targetId) return prev;
              if (prev.updatedAt && updatedConv.updatedAt) {
                const pTime = new Date(prev.updatedAt).getTime();
                const uTime = new Date(updatedConv.updatedAt).getTime();
                if (uTime < pTime) {
                  return prev;
                }
              }
              return { ...prev, ...updatedConv };
            });
          }
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [loadConversations]);

  // Handle SSE disconnection and reconnection recovery
  useEffect(() => {
    if (typeof inboxSSE.onStatusChange !== 'function') {
      return;
    }
    let wasConnected = false;
    const unsubscribeStatus = inboxSSE.onStatusChange((status) => {
      if (status === 'CONNECTED') {
        if (wasConnected) {
          // Reconnection event: refresh authoritative API data to heal any missed events
          loadConversations();
          if (selectedConvIdRef.current) {
            loadMessages(selectedConvIdRef.current);
          }
        }
        wasConnected = true;
      } else if (status === 'DISCONNECTED' || status === 'RECONNECTING' || status === 'ERROR') {
        // Track that we transitioned through a disconnected state
        wasConnected = true;
      }
    });

    return () => {
      if (typeof unsubscribeStatus === 'function') {
        unsubscribeStatus();
      }
    };
  }, [loadConversations, loadMessages]);

  const handleSendMessage = async (payloadOrText: string | SendHumanMessagePayload) => {
    if (!selectedConversation || !user) return;

    const payload: SendHumanMessagePayload =
      typeof payloadOrText === 'string'
        ? { message: payloadOrText, type: 'TEXT' }
        : payloadOrText;

    const res = await api.inbox.sendMessage(selectedConversation._id, payload);

    const canonicalMsg = (res as any)?.message;
    const bodyText =
      canonicalMsg?.body ||
      payload.message ||
      (payload.type === 'TEMPLATE' ? `[Template: ${payload.templateName}]` : '');

    const outboundMessage: Message = canonicalMsg || {
      _id: `temp_${Date.now()}`,
      tenantId: selectedConversation.tenantId,
      conversationId: selectedConversation._id,
      whatsappMessageId: res.messageId,
      direction: 'OUTBOUND',
      type: payload.type || 'TEXT',
      body: bodyText,
      status: 'SENT',
      source: 'HUMAN_AGENT',
      agentId: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    setMessages((prev) => {
      const exists = prev.some(
        (m) =>
          (res.messageId && m.whatsappMessageId === res.messageId) ||
          (canonicalMsg && m._id === canonicalMsg._id)
      );
      if (exists) return prev;
      return [...prev, outboundMessage];
    });

    setConversations((prev) =>
      prev.map((c) =>
        c._id === selectedConversation._id
          ? {
              ...c,
              lastMessagePreview: bodyText,
              lastMessageAt: new Date().toISOString(),
              unreadCount: 0,
            }
          : c
      )
    );
  };

  const handleSendMedia = async (formData: FormData) => {
    if (!selectedConversation || !user) return;
    const res = await api.inbox.sendMedia(selectedConversation._id, formData);
    const canonicalMsg = (res as any)?.message;

    if (canonicalMsg) {
      setMessages((prev) => {
        const exists = prev.some(
          (m) =>
            m._id === canonicalMsg._id ||
            (canonicalMsg.whatsappMessageId && m.whatsappMessageId === canonicalMsg.whatsappMessageId)
        );
        if (exists) return prev;
        return [...prev, canonicalMsg];
      });

      setConversations((prev) =>
        prev.map((c) =>
          c._id === selectedConversation._id
            ? {
                ...c,
                lastMessagePreview: canonicalMsg.caption || `[${canonicalMsg.type} attachment]`,
                lastMessageAt: canonicalMsg.createdAt || new Date().toISOString(),
                unreadCount: 0,
              }
            : c
        )
      );
    }
  };

  const handleAssignToMe = async () => {
    if (!selectedConversation || !user) return;
    try {
      const res = await api.inbox.assignConversation(selectedConversation._id, 'me');
      if (res.success && res.conversation) {
        setSelectedConversation(res.conversation);
        setConversations((prev) =>
          prev.map((c) => (c._id === res.conversation._id ? res.conversation : c))
        );
        api.inbox.getFilterOptions().then((opts) => {
          if (opts.success) {
            setFilterOptions({
              stages: opts.stages,
              tags: opts.tags,
              agents: opts.agents,
              campaigns: opts.campaigns,
              operationalStatuses: opts.operationalStatuses,
            });
          }
        }).catch(() => {});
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

  const handleAssignTeammate = async (agentId: string | null) => {
    if (!selectedConversation) return;
    if (!agentId) {
      await handleUnassign();
      return;
    }
    try {
      const res = await api.inbox.assignConversation(selectedConversation._id, agentId);
      if (res.success && res.conversation) {
        setSelectedConversation(res.conversation);
        setConversations((prev) =>
          prev.map((c) => (c._id === res.conversation._id ? res.conversation : c))
        );
      }
    } catch (err: any) {
      alert(`Assignment failed: ${err.message}`);
      throw err;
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
    <div
      ref={workspaceRef}
      className={`team-inbox-workspace ${isResizingChats ? 'resizing' : ''}`}
      aria-label="WhatsApp CRM Workspace"
    >
      <div
        className={`team-inbox-chats-panel ${selectedConversation ? 'hidden-mobile' : ''}`}
        style={{ width: `${chatsWidth}px` }}
      >
        <ConversationList
          conversations={conversations}
          selectedId={selectedConversation?._id || null}
          onSelect={handleSelectConversation}
          isLoading={isLoadingConversations}
          isLoadingMore={isLoadingMoreConversations}
          hasMore={hasMore}
          onLoadMore={() => nextCursor && loadConversations(nextCursor, true)}
          onRefresh={() => loadConversations()}
          activeFilter={activeFilter}
          onFilterChange={(filter) => setActiveFilter(filter)}
          searchQuery={searchQuery}
          onSearchChange={(q) => setSearchQuery(q)}
          operationalStatus={operationalStatus}
          onOperationalStatusChange={(s) => setOperationalStatus(s)}
          selectedAgent={selectedAgent}
          onAgentChange={(ag) => setSelectedAgent(ag)}
          selectedStage={selectedStage}
          onStageChange={(st) => setSelectedStage(st)}
          selectedTag={selectedTag}
          onTagChange={(t) => setSelectedTag(t)}
          selectedCampaign={selectedCampaign}
          onCampaignChange={(c) => setSelectedCampaign(c)}
          filterOptions={filterOptions}
          onClearFilters={handleClearAllFilters}
          filterError={filterError}
        />
      </div>

      {/* Draggable Vertical Splitter between Chats List and Conversation Panel */}
      <div
        className={`team-inbox-resizer ${isResizingChats ? 'resizing' : ''}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Chats List"
        aria-valuenow={chatsWidth}
        aria-valuemin={MIN_CHATS_WIDTH}
        aria-valuemax={MAX_CHATS_WIDTH}
        tabIndex={0}
        title="Drag to resize Chats and Conversation panels, double-click to reset"
        onPointerDown={handleResizerPointerDown}
        onKeyDown={handleResizerKeyDown}
        onDoubleClick={handleResizerDoubleClick}
      >
        <div className="resizer-line" />
        <div className="resizer-handle" />
      </div>

      <div className={`team-inbox-conversation-panel ${!selectedConversation ? 'hidden-mobile' : ''}`}>
        <ChatPanel
          conversation={selectedConversation}
          messages={messages}
          isLoadingMessages={isLoadingMessages}
          hasMoreMessages={hasMoreMessages}
          isLoadingOlderMessages={isLoadingOlderMessages}
          olderMessagesError={olderMessagesError}
          onLoadOlderMessages={loadOlderMessages}
          onSendMessage={handleSendMessage}
          onSendMedia={handleSendMedia}
          onAssignToMe={handleAssignToMe}
          onAssignTeammate={handleAssignTeammate}
          onUnassign={handleUnassign}
          onResolve={handleResolve}
          onReopen={handleReopen}
          onMarkUnread={handleMarkUnread}
          agents={filterOptions?.agents || []}
          isContactDetailsOpen={isContactDetailsOpen}
          onToggleContactDetails={() => setIsContactDetailsOpen((prev) => !prev)}
          onBackToChats={() => setSelectedConversation(null)}
        />
      </div>

      <div className={`team-inbox-contact-panel ${!isContactDetailsOpen ? 'collapsed' : ''}`}>
        <ContactDetails
          conversation={selectedConversation}
          onClose={() => setIsContactDetailsOpen(false)}
        />
      </div>

      {/* Far-Right Compact Metrics Rail (Wababa Today Stats) */}
      <aside
        className={`team-inbox-metrics-rail ${isMetricsRailCollapsed ? 'collapsed' : ''}`}
        aria-label="Today Metrics"
      >
        <div className="metrics-rail-header">
          <span className="metrics-rail-title">TODAY</span>
        </div>
        <div className="metrics-rail-items">
          <div className="metric-rail-item" title="0 Sent">
            <Send size={13} className="metric-icon" />
            <span className="metric-val">0</span>
            <span className="metric-lbl">SENT</span>
          </div>
          <div className="metric-rail-item" title="0 Templates">
            <FileText size={13} className="metric-icon" />
            <span className="metric-val">0</span>
            <span className="metric-lbl">TEMPLATES</span>
          </div>
          <div className="metric-rail-item" title="0 Broadcasts">
            <Radio size={13} className="metric-icon" />
            <span className="metric-val">0</span>
            <span className="metric-lbl">BROADCASTS</span>
          </div>
          <div className="metric-rail-item" title="0 Chats">
            <MessageSquare size={13} className="metric-icon" />
            <span className="metric-val">0</span>
            <span className="metric-lbl">CHATS</span>
          </div>
          <div className="metric-rail-item" title="0 Clients">
            <UserCheck size={13} className="metric-icon" />
            <span className="metric-val">0</span>
            <span className="metric-lbl">CLIENTS</span>
          </div>
          <div className="metric-rail-item" title="0 Leads">
            <Users size={13} className="metric-icon" />
            <span className="metric-val">0</span>
            <span className="metric-lbl">LEADS</span>
          </div>
          <div className="metric-rail-item highlight" title="₹0.00 Spend">
            <DollarSign size={13} className="metric-icon" />
            <span className="metric-val">₹0.00</span>
            <span className="metric-lbl">SPEND</span>
          </div>
          <div className="metric-rail-item" title="10K Limit">
            <Zap size={13} className="metric-icon" />
            <span className="metric-val">10K</span>
            <span className="metric-lbl">LIMIT</span>
          </div>
        </div>
        <button
          type="button"
          className="metrics-rail-collapse-btn"
          title={isMetricsRailCollapsed ? 'Expand metrics' : 'Collapse metrics'}
          onClick={() => setIsMetricsRailCollapsed((prev) => !prev)}
        >
          <ChevronRight size={14} className={isMetricsRailCollapsed ? 'rotated' : ''} />
        </button>
      </aside>
    </div>
  );
};
