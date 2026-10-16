export type UserRole = 'ADMIN' | 'AGENT';

export interface User {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  tenantId: string;
}

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

export interface AuthResponse {
  success: boolean;
  token: string;
  user: User;
  tenant?: Tenant;
  error?: string;
}

export interface Contact {
  _id: string;
  phone: string;
  name?: string;
  stage?: string;
  tags?: string[];
  optedOut?: boolean;
}

export interface Agent {
  _id: string;
  displayName: string;
  email: string;
  status?: string;
  isOnline?: boolean;
}

export type ConversationStatus = 'OPEN' | 'CLOSED';
export type AssignmentStatus = 'UNASSIGNED' | 'ASSIGNED';

export interface Conversation {
  _id: string;
  tenantId: string;
  whatsappNumberId?: string | {
    _id: string;
    phoneNumberId?: string;
    displayPhoneNumber?: string;
    verifiedName?: string;
  };
  contactId: Contact;
  status: ConversationStatus;
  assignmentStatus: AssignmentStatus;
  assignedAgentId?: Agent | null;
  unreadCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: string;
  lastMessageDirection?: 'INBOUND' | 'OUTBOUND';
  botPausedUntil?: string;
  handoffWindowMinutes?: number;
  createdAt: string;
  updatedAt: string;
}

export type MessageDirection = 'INBOUND' | 'OUTBOUND';
export type MessageType = 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'TEMPLATE';
export type MessageDeliveryStatus = 'PENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'RECEIVED';

export interface Message {
  _id: string;
  tenantId: string;
  conversationId: string;
  whatsappMessageId?: string;
  direction: MessageDirection;
  type: MessageType;
  body?: string;
  mediaUrl?: string;
  status: MessageDeliveryStatus;
  source?: 'HUMAN_AGENT' | 'BOT' | 'CAMPAIGN';
  agentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationNote {
  _id: string;
  tenantId: string;
  conversationId: string;
  authorId: string | {
    _id: string;
    displayName: string;
    email?: string;
  };
  body: string;
  createdAt: string;
}

export interface CannedResponse {
  _id: string;
  tenantId: string;
  shortcut: string;
  title: string;
  content: string;
  category?: string;
  tags?: string[];
}

export interface Customer360Profile {
  contact: {
    id: string;
    name?: string;
    phone: string;
    email?: string;
    stage: string;
    tags: string[];
    createdAt: string;
    lastInteractionAt?: string | null;
  };
  whatsapp: {
    status: string;
    statusLabel: string;
    conversationWindowOpen: boolean;
    windowExpiresAt?: string | null;
    windowStatusLabel: string;
    canSendFreeForm: boolean;
  };
  compliance: {
    optedOut: boolean;
    status: string;
    statusLabel: string;
    consentGrantedAt?: string | null;
    consentSource?: string | null;
  };
  summary: {
    totalOrders: number;
    paidOrders: number;
    totalSpent: number;
    totalSpentDisplay: string;
    averageOrderValue: number;
    averageOrderValueDisplay: string;
    totalConversations: number;
    openConversations: number;
    unreadMessages: number;
  };
  orders: {
    total: number;
    paidCount: number;
    latest?: {
      id: string;
      orderNumber: string;
      total: number;
      totalDisplay: string;
      currency: string;
      status: string;
      statusLabel: string;
      paymentStatus: string;
      paymentStatusLabel: string;
      createdAt: string;
    } | null;
    recent: Array<{
      id: string;
      orderNumber: string;
      total: number;
      totalDisplay: string;
      currency: string;
      status: string;
      paymentStatus: string;
      createdAt: string;
    }>;
  };
}

export type InboxEventType =
  | 'conversation.created'
  | 'conversation.updated'
  | 'conversation.assigned'
  | 'conversation.unassigned'
  | 'conversation.resolved'
  | 'conversation.reopened'
  | 'message.received'
  | 'message.sent'
  | 'message.status.updated'
  | 'note.created';

export interface InboxEventPayload {
  tenantId: string;
  type: InboxEventType;
  data: any;
  timestamp: string;
}
