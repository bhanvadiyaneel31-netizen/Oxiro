import type {
  AuthResponse,
  User,
  Conversation,
  Message,
  ConversationNote,
  CannedResponse,
  Customer360Profile,
  Agent,
} from '../types';

const TOKEN_KEY = 'oxiro_auth_token';

export class ApiError extends Error {
  public status: number;
  public rule?: string;

  constructor(message: string, status: number, rule?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.rule = rule;
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function removeToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore
  }
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(endpoint, {
    ...options,
    headers,
  });

  const contentType = response.headers.get('content-type');
  let data: any = null;

  if (contentType && contentType.includes('application/json')) {
    data = await response.json();
  } else {
    const text = await response.text();
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text || response.statusText };
    }
  }

  if (!response.ok) {
    const errorMessage = data?.error || data?.message || `Request failed with status ${response.status}`;
    throw new ApiError(errorMessage, response.status, data?.rule);
  }

  return data;
}

export const api = {
  auth: {
    async login(email: string, password: string, tenantSlug?: string): Promise<AuthResponse> {
      const res = await request<AuthResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, tenantSlug }),
      });
      if (res.token) {
        setToken(res.token);
      }
      return res;
    },

    async register(
      email: string,
      password: string,
      displayName: string,
      tenantName?: string,
      role: 'ADMIN' | 'AGENT' = 'ADMIN'
    ): Promise<AuthResponse> {
      const res = await request<AuthResponse>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, displayName, tenantName, role }),
      });
      if (res.token) {
        setToken(res.token);
      }
      return res;
    },

    async getProfile(): Promise<{ success: boolean; user: User; tenant: any }> {
      return request('/api/auth/me', { method: 'GET' });
    },

    logout(): void {
      removeToken();
    },
  },

  inbox: {
    async listConversations(params: {
      status?: 'OPEN' | 'CLOSED';
      assignmentStatus?: 'UNASSIGNED' | 'ASSIGNED';
      assignedAgentId?: string;
      unreadOnly?: boolean;
      cursor?: string;
      limit?: number;
    } = {}): Promise<{
      success: boolean;
      conversations: Conversation[];
      nextCursor: string | null;
      hasMore: boolean;
    }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.assignmentStatus) query.set('assignmentStatus', params.assignmentStatus);
      if (params.assignedAgentId) query.set('assignedAgentId', params.assignedAgentId);
      if (params.unreadOnly) query.set('unreadOnly', 'true');
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));

      const qs = query.toString();
      return request(`/api/inbox/conversations${qs ? `?${qs}` : ''}`);
    },

    async getConversation(id: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${id}`);
    },

    async listMessages(
      conversationId: string,
      params: { cursor?: string; limit?: number } = {}
    ): Promise<{
      success: boolean;
      messages: Message[];
      nextCursor: string | null;
      hasMore: boolean;
    }> {
      const query = new URLSearchParams();
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));

      const qs = query.toString();
      return request(`/api/inbox/conversations/${conversationId}/messages${qs ? `?${qs}` : ''}`);
    },

    async sendMessage(
      conversationId: string,
      payload: {
        agentId: string;
        message: string;
        type?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'TEMPLATE';
        mediaUrl?: string;
      }
    ): Promise<{ success: boolean; messageId: string }> {
      return request(`/api/inbox/conversations/${conversationId}/send`, {
        method: 'POST',
        headers: {
          'x-agent-id': payload.agentId,
        },
        body: JSON.stringify(payload),
      });
    },

    async markConversationRead(conversationId: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/read`, {
        method: 'POST',
      });
    },

    async assignConversation(
      conversationId: string,
      agentId: string
    ): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ agentId }),
      });
    },

    async unassignConversation(conversationId: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/unassign`, {
        method: 'POST',
      });
    },

    async resolveConversation(conversationId: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/resolve`, {
        method: 'POST',
      });
    },

    async reopenConversation(conversationId: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/reopen`, {
        method: 'POST',
      });
    },

    async listNotes(conversationId: string): Promise<{ success: boolean; notes: ConversationNote[] }> {
      return request(`/api/inbox/conversations/${conversationId}/notes`);
    },

    async createNote(
      conversationId: string,
      authorId: string,
      body: string
    ): Promise<{ success: boolean; note: ConversationNote }> {
      return request(`/api/inbox/conversations/${conversationId}/notes`, {
        method: 'POST',
        headers: {
          'x-agent-id': authorId,
        },
        body: JSON.stringify({ authorId, body }),
      });
    },

    async listCannedResponses(): Promise<{ success: boolean; cannedResponses: CannedResponse[] }> {
      return request('/api/inbox/canned-responses');
    },

    async listAgents(): Promise<{ success: boolean; agents: Agent[] }> {
      return request('/api/inbox/agents');
    },
  },

  contacts: {
    async get360Profile(contactId: string): Promise<{ success: boolean; data: Customer360Profile }> {
      return request(`/api/contacts/${contactId}/360`);
    },
  },
};
