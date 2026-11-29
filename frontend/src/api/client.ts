import type {
  AuthResponse,
  User,
  Conversation,
  Message,
  ConversationNote,
  CannedResponse,
  Customer360Profile,
  Contact,
  Agent,
  Campaign,
  CampaignRecipient,
  CampaignSafetySummary,
  Template,
  TemplateDefaults,
  Segment,
  Order,
  RevenueSummary,
  WhatsAppOnboardingStatus,
  CustomerResponse,
  FollowUp,
  ResponseStats,
  FollowUpStats,
  ResponseStatus,
  ResponseIntent,
  ResponseSentiment,
  FollowUpPriority,
  FollowUpStatus,
  FollowUpType,
  AutoReplyRule,
  AutoReplyTriggerType,
  SimulationReport,
  CampaignAnalyticsResponse,
  AudienceAnalyticsResponse,
  ResponseAnalyticsResponse,
  AnalyticsOverviewResponse,
  AnalyticsDateRangePreset,
  BillingOverviewResponse,
  PlansResponse,
  InvoicesResponse,
  UpgradeInquiryRequest,
  UpgradeInquiryResponse,
  InboxFilterOptions,
  ConversationFilterParams,
  EligibleTemplatesResponse,
  SendHumanMessagePayload,
  InteractiveExperience,
  InteractiveExperiencesResponse,
  SingleInteractiveExperienceResponse,
  InteractivePresetResponse,
  ApiKeyItem,
  AccountHealthVerificationResult,
  PublicMessagePayload,
  PublicMessageResponse,
  TemplateSentLog,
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

const templateMediaBlobCache = new Map<string, { blob: Blob; timestamp: number }>();
const MAX_BLOB_CACHE_SIZE = 25;
const BLOB_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function clearTemplateMediaBlobCache(assetId?: string): void {
  if (assetId) {
    templateMediaBlobCache.delete(assetId);
  } else {
    templateMediaBlobCache.clear();
  }
}

export function removeToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    clearTemplateMediaBlobCache();
  } catch {
    // Ignore
  }
}

async function requestBlob(endpoint: string, options: RequestInit = {}): Promise<Blob> {
  const token = getToken();
  const headers = new Headers(options.headers || {});

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(endpoint, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorMessage = `Request failed with status ${response.status}`;
    try {
      const data = await response.json();
      errorMessage = data?.error || data?.message || errorMessage;
    } catch {
      // Ignore parsing errors for non-JSON bodies
    }
    throw new ApiError(errorMessage, response.status);
  }

  return response.blob();
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});

  let requestBody = options.body;
  if (
    requestBody &&
    typeof requestBody === 'object' &&
    !(requestBody instanceof FormData) &&
    !(requestBody instanceof Blob) &&
    !(typeof ArrayBuffer !== 'undefined' && requestBody instanceof ArrayBuffer)
  ) {
    requestBody = JSON.stringify(requestBody);
  }

  if (!headers.has('Content-Type') && !(requestBody instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(endpoint, {
    ...options,
    headers,
    body: requestBody,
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

    async provisionUser(payload: {
      email: string;
      password: string;
      displayName: string;
      role: 'ADMIN' | 'AGENT';
    }): Promise<{ success: boolean; user: User }> {
      return request('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async createApiKey(name?: string): Promise<{ success: boolean; apiKey: string }> {
      return request('/api/auth/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },

    async listApiKeys(): Promise<{ success: boolean; apiKeys: ApiKeyItem[] }> {
      return request('/api/auth/api-keys', { method: 'GET' });
    },

    async rotateApiKey(name?: string): Promise<{ success: boolean; apiKey: string; preview: string; name: string; createdAt: string }> {
      return request('/api/auth/api-keys/rotate', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },
  },

  inbox: {
    async listConversations(params: ConversationFilterParams = {}): Promise<{
      success: boolean;
      conversations: Conversation[];
      nextCursor: string | null;
      hasMore: boolean;
    }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.operationalStatus && params.operationalStatus !== 'ALL') {
        query.set('operationalStatus', params.operationalStatus);
      }
      if (params.assignmentStatus) query.set('assignmentStatus', params.assignmentStatus);
      if (params.assignedAgentId) query.set('assignedAgentId', params.assignedAgentId);
      if (params.agent && params.agent !== 'ALL') query.set('agent', params.agent);
      if (params.stage && params.stage !== 'ALL') query.set('stage', params.stage);
      if (params.tags) {
        if (Array.isArray(params.tags)) {
          if (params.tags.length > 0) query.set('tags', params.tags.join(','));
        } else {
          query.set('tags', params.tags);
        }
      }
      if (params.campaignId && params.campaignId !== 'ALL') query.set('campaignId', params.campaignId);
      if (params.search) query.set('search', params.search);
      if (params.unreadOnly) query.set('unreadOnly', 'true');
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));
      if (params.sortBy) query.set('sortBy', params.sortBy);
      if (params.sortOrder) query.set('sortOrder', params.sortOrder);

      const qs = query.toString();
      return request(`/api/inbox/conversations${qs ? `?${qs}` : ''}`);
    },

    async getFilterOptions(): Promise<{
      success: boolean;
    } & InboxFilterOptions> {
      return request('/api/inbox/filter-options');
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

    async getEligibleTemplates(
      conversationId?: string
    ): Promise<EligibleTemplatesResponse> {
      const endpoint = conversationId
        ? `/api/inbox/conversations/${conversationId}/eligible-templates`
        : '/api/inbox/templates/eligible';
      return request(endpoint);
    },

    async sendMessage(
      conversationId: string,
      payload: SendHumanMessagePayload
    ): Promise<{ success: boolean; messageId: string; message?: Message }> {
      return request(`/api/inbox/conversations/${conversationId}/send`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async sendMedia(
      conversationId: string,
      formData: FormData
    ): Promise<{ success: boolean; messageId: string; message?: Message }> {
      return request(`/api/inbox/conversations/${conversationId}/media`, {
        method: 'POST',
        body: formData,
      });
    },

    async markConversationRead(conversationId: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/read`, {
        method: 'POST',
      });
    },

    async markConversationUnread(conversationId: string): Promise<{ success: boolean; conversation: Conversation }> {
      return request(`/api/inbox/conversations/${conversationId}/unread`, {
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
      const res = await request<{ success: boolean; cannedResponses: CannedResponse[] }>('/api/inbox/canned-responses');
      if (res && Array.isArray(res.cannedResponses)) {
        res.cannedResponses = res.cannedResponses.map((r) => ({
          ...r,
          name: r.name || r.title || 'Untitled',
          title: r.title || r.name || 'Untitled',
        }));
      }
      return res;
    },

    async createCannedResponse(payload: {
      shortcut: string;
      name?: string;
      title?: string;
      content: string;
      category?: string;
      tags?: string[];
    }): Promise<{ success: boolean; cannedResponse: CannedResponse }> {
      const resolvedName = payload.name || payload.title || '';
      return request('/api/inbox/canned-responses', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          name: resolvedName,
          title: resolvedName,
        }),
      });
    },

    async updateCannedResponse(
      id: string,
      payload: Partial<CannedResponse>
    ): Promise<{ success: boolean; cannedResponse: CannedResponse }> {
      return request(`/api/inbox/canned-responses/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async deleteCannedResponse(id: string): Promise<{ success: boolean }> {
      return request(`/api/inbox/canned-responses/${id}`, {
        method: 'DELETE',
      });
    },

    async listAgents(): Promise<{ success: boolean; agents: Agent[] }> {
      return request('/api/inbox/agents');
    },

    async getMyAgentProfile(): Promise<{
      success: boolean;
      agent: Agent | null;
      canActivate: boolean;
    }> {
      return request('/api/inbox/agents/me');
    },

    async activateMyAgentProfile(): Promise<{
      success: boolean;
      agent: Agent;
    }> {
      return request('/api/inbox/agents/me/activate', {
        method: 'POST',
      });
    },

    async createAgent(payload: {
      displayName: string;
      email: string;
      role?: string;
    }): Promise<{ success: boolean; agent: Agent }> {
      return request('/api/inbox/agents', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
  },

  contacts: {
    async listContacts(params: {
      search?: string;
      stage?: string;
      status?: string;
      optedOut?: boolean;
      marketingConsent?: boolean;
      tag?: string;
      tags?: string[];
      tagStatus?: string;
      assignedAgentId?: string;
      followUp?: string;
      startDate?: string;
      endDate?: string;
      dateField?: string;
      tzOffset?: number;
      page?: number;
      limit?: number | string;
    } = {}): Promise<{
      success: boolean;
      contacts: Contact[];
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    }> {
      const query = new URLSearchParams();
      if (params.search) query.set('search', params.search);
      if (params.stage) query.set('stage', params.stage);
      if (params.status) query.set('status', params.status);
      if (params.optedOut !== undefined) query.set('optedOut', String(params.optedOut));
      if (params.marketingConsent !== undefined) query.set('marketingConsent', String(params.marketingConsent));
      if (params.tag) query.set('tag', params.tag);
      if (params.tags && params.tags.length > 0) query.set('tags', params.tags.join(','));
      if (params.tagStatus) query.set('tagStatus', params.tagStatus);
      if (params.assignedAgentId) query.set('assignedAgentId', params.assignedAgentId);
      if (params.followUp) query.set('followUp', params.followUp);
      if (params.startDate) query.set('startDate', params.startDate);
      if (params.endDate) query.set('endDate', params.endDate);
      if (params.dateField) query.set('dateField', params.dateField);
      if (params.tzOffset !== undefined) query.set('tzOffset', String(params.tzOffset));
      if (params.page) query.set('page', String(params.page));
      if (params.limit !== undefined) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request(`/api/contacts${qs ? `?${qs}` : ''}`);
    },

    async getTags(): Promise<{
      success: boolean;
      tags: Array<{ name: string; count: number }>;
      totalContacts: number;
    }> {
      return request('/api/contacts/tags');
    },

    async deleteContact(contactId: string): Promise<{ success: boolean; message: string }> {
      return request(`/api/contacts/${contactId}`, {
        method: 'DELETE',
      });
    },

    async bulkOperation(payload: {
      action: 'addTags' | 'removeTags' | 'updateStage' | 'assignAgent' | 'delete' | 'editField';
      contactIds?: string[];
      selectAllMatching?: boolean;
      filter?: any;
      payload?: any;
    }): Promise<{
      success: boolean;
      action: string;
      modifiedCount: number;
      error?: string;
    }> {
      return request('/api/contacts/bulk', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async getContact(contactId: string): Promise<{ success: boolean; contact: Contact }> {
      return request(`/api/contacts/${contactId}`);
    },

    async createContact(payload: {
      name?: string;
      phone: string;
      email?: string;
      stage?: string;
      status?: string;
      expectedBusiness?: number;
      customFields?: Record<string, string>;
      tags?: string[];
      marketingConsent?: boolean;
      utilityConsent?: boolean;
      consentSource?: string;
      consentProof?: string;
    }): Promise<{ success: boolean; contact: Contact; error?: string }> {
      return request('/api/contacts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async updateContact(
      contactId: string,
      payload: {
        name?: string;
        phone?: string;
        email?: string;
        stage?: string;
        status?: string;
        expectedBusiness?: number;
        customFields?: Record<string, any>;
        tags?: string[];
        assignedAgentId?: string | null;
        optedOut?: boolean;
        marketingConsent?: boolean;
        optOutReason?: string;
        reOptInProof?: string;
      }
    ): Promise<{ success: boolean; contact: Contact; error?: string }> {
      return request(`/api/contacts/${contactId}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async get360Profile(contactId: string): Promise<{ success: boolean; data: Customer360Profile }> {
      return request(`/api/contacts/${contactId}/360`);
    },

    async getTimeline(
      contactId: string,
      params: { limit?: number; cursor?: string } = {}
    ): Promise<{ success: boolean; data: any }> {
      const query = new URLSearchParams();
      if (params.limit) query.set('limit', String(params.limit));
      if (params.cursor) query.set('cursor', params.cursor);
      const qs = query.toString();
      return request(`/api/contacts/${contactId}/timeline${qs ? `?${qs}` : ''}`);
    },

    async getOrders(contactId: string): Promise<{ success: boolean; orders: Order[] }> {
      return request(`/api/contacts/${contactId}/orders`);
    },

    async getDuplicates(params: { limit?: number; offset?: number } = {}): Promise<{
      success: boolean;
      totalDuplicateGroups: number;
      totalDuplicateContacts: number;
      groups: any[];
    }> {
      const query = new URLSearchParams();
      if (params.limit) query.set('limit', String(params.limit));
      if (params.offset) query.set('offset', String(params.offset));
      const qs = query.toString();
      return request(`/api/contacts/duplicates${qs ? `?${qs}` : ''}`);
    },

    async listFollowUps(
      contactId: string,
      params: {
        status?: FollowUpStatus;
        priority?: FollowUpPriority;
        limit?: number;
        page?: number;
      } = {}
    ): Promise<{
      success: boolean;
      followUps: FollowUp[];
      total: number;
    }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.priority) query.set('priority', params.priority);
      if (params.limit) query.set('limit', String(params.limit));
      if (params.page) query.set('page', String(params.page));
      const qs = query.toString();
      return request(`/api/contacts/${contactId}/follow-ups${qs ? `?${qs}` : ''}`);
    },

    async createFollowUp(
      contactId: string,
      data: {
        title: string;
        dueAt: string;
        priority?: FollowUpPriority;
        type?: FollowUpType;
        description?: string;
        conversationId?: string;
        assignedAgentId?: string | null;
      }
    ): Promise<{ success: boolean; followUp: FollowUp }> {
      return request(`/api/contacts/${contactId}/follow-ups`, {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },

    async importContacts(file: File): Promise<{
      success: boolean;
      message: string;
      summary: {
        totalRows: number;
        importedCount: number;
        duplicateCount: number;
        invalidCount: number;
        skippedCount: number;
        errors: Array<{ row: number; phone?: string; name?: string; error: string }>;
      };
      error?: string;
    }> {
      const formData = new FormData();
      formData.append('file', file);
      return request('/api/contacts/import', {
        method: 'POST',
        body: formData,
      });
    },

    async downloadTemplate(format: 'xlsx' | 'csv' = 'xlsx'): Promise<Blob> {
      return requestBlob(`/api/contacts/import/template?format=${format}`);
    },

    async exportContactsCsv(params: {
      search?: string;
      stage?: string;
      status?: string;
      optedOut?: string;
      marketingConsent?: string;
      tag?: string;
      tags?: string;
      followUp?: string;
      selectedIds?: string[];
      all?: boolean;
    } = {}): Promise<Blob> {
      const query = new URLSearchParams();
      if (params.search) query.set('search', params.search);
      if (params.stage) query.set('stage', params.stage);
      if (params.status) query.set('status', params.status);
      if (params.optedOut) query.set('optedOut', params.optedOut);
      if (params.marketingConsent) query.set('marketingConsent', params.marketingConsent);
      if (params.tag) query.set('tag', params.tag);
      if (params.tags) query.set('tags', params.tags);
      if (params.followUp) query.set('followUp', params.followUp);
      if (params.selectedIds && params.selectedIds.length > 0 && !params.all) {
        query.set('selectedIds', params.selectedIds.join(','));
      }
      const qs = query.toString();
      return requestBlob(`/api/contacts/export${qs ? `?${qs}` : ''}`);
    },

    async importGoogleContactsCsv(file: File): Promise<{
      success: boolean;
      message: string;
      summary: {
        totalRows: number;
        importedCount: number;
        duplicateCount: number;
        invalidCount: number;
        skippedCount: number;
        errors: Array<{ row: number; phone?: string; name?: string; error: string }>;
      };
      error?: string;
    }> {
      const formData = new FormData();
      formData.append('file', file);
      return request('/api/contacts/sync/google-csv', {
        method: 'POST',
        body: formData,
      });
    },

    async getGoogleSyncStatus(): Promise<{
      success: boolean;
      connected: boolean;
      googleEmail?: string;
      lastSyncedAt?: string;
      syncedContactsCount: number;
      status: string;
      lastError?: string;
      isGoogleConfigured: boolean;
      error?: string;
    }> {
      return request('/api/contacts/sync/google/status');
    },

    async getGoogleAuthUrl(): Promise<{
      success: boolean;
      configured: boolean;
      authUrl?: string;
      message?: string;
      error?: string;
    }> {
      return request('/api/contacts/sync/google/auth-url');
    },

    async disconnectGoogleSync(): Promise<{
      success: boolean;
      error?: string;
    }> {
      return request('/api/contacts/sync/google/disconnect', {
        method: 'POST',
      });
    },
  },

  campaigns: {
    async listCampaigns(params: { status?: string; cursor?: string; limit?: number } = {}): Promise<{
      success: boolean;
      campaigns: Campaign[];
      nextCursor: string | null;
    }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request(`/api/campaigns${qs ? `?${qs}` : ''}`);
    },

    async getCampaign(id: string): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}`);
    },

    async createCampaign(payload: {
      name: string;
      description?: string;
      templateId: string;
      segmentId?: string;
      audience?: any;
      templateParameters?: string[];
      templateHeaderImage?: string;
      schedule?: { isScheduled: boolean; scheduledAt?: string };
    }): Promise<{ success: boolean; campaign: Campaign }> {
      return request('/api/campaigns', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async validateCampaign(id: string): Promise<{
      success: boolean;
      safetySummary: CampaignSafetySummary;
      preflightPassed: boolean;
    }> {
      return request(`/api/campaigns/${id}/validate`, {
        method: 'POST',
      });
    },

    async previewCampaign(id: string, limit: number = 5): Promise<{
      success: boolean;
      previews: Array<{ recipientPhone: string; renderedBody: string }>;
    }> {
      return request(`/api/campaigns/${id}/preview`, {
        method: 'POST',
        body: JSON.stringify({ limit }),
      });
    },

    async sendTestMessage(
      id: string,
      recipientPhone: string
    ): Promise<{ success: boolean; messageId: string }> {
      return request(`/api/campaigns/${id}/test`, {
        method: 'POST',
        body: JSON.stringify({ recipientPhone }),
      });
    },

    async triggerCampaign(id: string): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}/send`, {
        method: 'POST',
      });
    },

    async rescheduleCampaign(
      id: string,
      scheduledAt: string
    ): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}/reschedule`, {
        method: 'POST',
        body: JSON.stringify({ scheduledAt }),
      });
    },

    async dispatchCampaign(
      id: string,
      batchSize?: number
    ): Promise<{ success: boolean; dispatchedCount: number }> {
      return request(`/api/campaigns/${id}/dispatch`, {
        method: 'POST',
        body: JSON.stringify({ batchSize }),
      });
    },

    async pauseCampaign(id: string): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}/pause`, {
        method: 'POST',
      });
    },

    async resumeCampaign(id: string): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}/resume`, {
        method: 'POST',
      });
    },

    async cancelCampaign(id: string): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}/cancel`, {
        method: 'POST',
      });
    },

    async reconcileCampaign(id: string): Promise<{ success: boolean; campaign: Campaign }> {
      return request(`/api/campaigns/${id}/reconcile`, {
        method: 'POST',
      });
    },

    async getRecipients(
      id: string,
      params: { status?: string; cursor?: string; limit?: number } = {}
    ): Promise<{
      success: boolean;
      recipients: CampaignRecipient[];
      nextCursor: string | null;
    }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request(`/api/campaigns/${id}/recipients${qs ? `?${qs}` : ''}`);
    },
  },

  templates: {
    async listTemplates(params: {
      category?: string;
      status?: string;
      language?: string;
      search?: string;
      limit?: number;
    } = {}): Promise<{ success: boolean; templates: Template[] }> {
      const query = new URLSearchParams();
      if (params.category) query.set('category', params.category);
      if (params.status) query.set('status', params.status);
      if (params.language) query.set('language', params.language);
      if (params.search) query.set('search', params.search);
      if (params.limit) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request(`/api/templates${qs ? `?${qs}` : ''}`);
    },

    async getTemplate(id: string): Promise<{ success: boolean; template: Template }> {
      return request(`/api/templates/${id}`);
    },

    async getTemplateDefaults(id: string): Promise<{ success: boolean; defaults: TemplateDefaults }> {
      return request(`/api/templates/${id}/defaults`);
    },

    async updateTemplateDefaults(
      id: string,
      defaults: TemplateDefaults
    ): Promise<{ success: boolean; template: Template; defaults: TemplateDefaults }> {
      return request(`/api/templates/${id}/defaults`, {
        method: 'PUT',
        body: JSON.stringify({ defaults }),
      });
    },

    async createTemplate(payload: {
      name: string;
      language: string;
      category: string;
      components: any[];
      mediaAssetId?: string;
      defaults?: TemplateDefaults;
      submit?: boolean;
    }): Promise<{ success: boolean; template: Template }> {
      return request('/api/templates', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async updateTemplate(
      id: string,
      payload: {
        name?: string;
        language?: string;
        category?: string;
        components?: any[];
        mediaAssetId?: string | null;
        defaults?: TemplateDefaults;
        submit?: boolean;
      }
    ): Promise<{ success: boolean; template: Template; submission?: any }> {
      return request(`/api/templates/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async uploadMedia(formData: FormData): Promise<{
      success: boolean;
      asset: {
        mediaAssetId: string;
        originalFilename: string;
        detectedMimeType: string;
        headerFormat: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
        sizeBytes: number;
        url: string;
      };
    }> {
      return request('/api/templates/media/upload', {
        method: 'POST',
        body: formData,
      });
    },

    async getMetaSampleHandle(assetId: string): Promise<{
      success: boolean;
      handle: string;
      expiresAt: string;
      wabaId: string;
      reused: boolean;
    }> {
      return request(`/api/templates/media/${assetId}/meta-sample-handle`, {
        method: 'POST',
      });
    },

    async deleteMedia(assetId: string): Promise<{ success: boolean; message: string }> {
      clearTemplateMediaBlobCache(assetId);
      return request(`/api/templates/media/${assetId}`, {
        method: 'DELETE',
      });
    },

    async getMediaBlob(assetId: string, forceFresh = false): Promise<Blob> {
      if (!forceFresh) {
        const cached = templateMediaBlobCache.get(assetId);
        if (cached && Date.now() - cached.timestamp < BLOB_CACHE_TTL_MS) {
          return cached.blob;
        }
      }

      const blob = await requestBlob(`/api/templates/media/${assetId}`);

      if (templateMediaBlobCache.size >= MAX_BLOB_CACHE_SIZE) {
        const oldestKey = templateMediaBlobCache.keys().next().value;
        if (oldestKey) templateMediaBlobCache.delete(oldestKey);
      }
      templateMediaBlobCache.set(assetId, { blob, timestamp: Date.now() });

      return blob;
    },

    clearMediaBlobCache(assetId?: string): void {
      clearTemplateMediaBlobCache(assetId);
    },

    async validateDraft(payload: any): Promise<{ success: boolean; valid: boolean; errors?: string[] }> {
      return request('/api/templates/validate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async syncTemplates(wabaAccountId?: string): Promise<{ success: boolean; synced: number }> {
      return request('/api/templates/sync', {
        method: 'POST',
        body: JSON.stringify({ wabaAccountId }),
      });
    },

    async submitForReview(id: string): Promise<{ success: boolean; template: Template }> {
      return request(`/api/templates/${id}/submit`, {
        method: 'POST',
      });
    },

    async getSubmissionStatus(id: string): Promise<{ success: boolean; status: string; state: any; submissionState?: any }> {
      return request(`/api/templates/${id}/status?live=true`);
    },

    async deleteTemplate(
      id: string,
      options: { deleteFromMeta?: boolean; force?: boolean } = {}
    ): Promise<{
      success: boolean;
      message?: string;
      deletedLocal?: boolean;
      deletedMeta?: boolean;
      error?: string;
      code?: string;
      resolutionSteps?: string[];
      activeCampaigns?: Array<{ id: string; name: string; status: string }>;
      details?: Record<string, unknown>;
    }> {
      const search = new URLSearchParams();
      if (options.deleteFromMeta) search.set('deleteFromMeta', 'true');
      if (options.force) search.set('force', 'true');
      const qs = search.toString() ? `?${search.toString()}` : '';
      return request(`/api/templates/${id}${qs}`, {
        method: 'DELETE',
      });
    },

    async getLogs(params: { templateId?: string; templateName?: string; limit?: number } = {}): Promise<{
      success: boolean;
      logs: TemplateSentLog[];
    }> {
      const query = new URLSearchParams();
      if (params.templateId) query.set('templateId', params.templateId);
      if (params.templateName) query.set('templateName', params.templateName);
      if (params.limit) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request(`/api/templates/logs${qs ? `?${qs}` : ''}`);
    },
  },

  segments: {
    async listSegments(params: { status?: string; limit?: number; offset?: number } = {}): Promise<{
      success: boolean;
      segments: Segment[];
      total?: number;
    }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.limit) query.set('limit', String(params.limit));
      if (params.offset) query.set('offset', String(params.offset));
      const qs = query.toString();
      return request(`/api/segments${qs ? `?${qs}` : ''}`);
    },

    async getSegment(id: string): Promise<{ success: boolean; segment: Segment }> {
      return request(`/api/segments/${id}`);
    },

    async createSegment(payload: {
      name: string;
      description?: string;
      type?: 'DYNAMIC' | 'STATIC';
      matchType?: 'ALL' | 'ANY';
      conditions?: any[];
      status?: 'ACTIVE' | 'ARCHIVED';
    }): Promise<{ success: boolean; segment: Segment }> {
      return request('/api/segments', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async updateSegment(id: string, payload: Partial<Segment>): Promise<{ success: boolean; segment: Segment }> {
      return request(`/api/segments/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async deleteSegment(id: string): Promise<{ success: boolean; message?: string }> {
      return request(`/api/segments/${id}`, {
        method: 'DELETE',
      });
    },

    async previewSegment(
      id: string,
      sampleLimit: number = 20
    ): Promise<{
      success: boolean;
      count: number;
      matchCount: number;
      sample: any[];
      sampleContacts: any[];
    }> {
      const res: any = await request(`/api/segments/${id}/preview`, {
        method: 'POST',
        body: JSON.stringify({ sampleLimit }),
      });
      const count = res.count ?? res.matchCount ?? 0;
      const sample = res.sample ?? res.sampleContacts ?? [];
      return {
        ...res,
        count,
        matchCount: count,
        sample,
        sampleContacts: sample,
      };
    },

    async getContacts(
      id: string,
      params: { cursor?: string; limit?: number } = {}
    ): Promise<{
      success: boolean;
      contacts: any[];
      nextCursor: string | null;
      hasMore: boolean;
      totalCount: number;
    }> {
      const query = new URLSearchParams();
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));
      const qs = query.toString();
      return request(`/api/segments/${id}/contacts${qs ? `?${qs}` : ''}`);
    },
  },

  orders: {
    async listOrders(params: {
      status?: string;
      paymentStatus?: string;
      contactId?: string;
      orderNumber?: string;
      limit?: number;
      cursor?: string;
    } = {}): Promise<{ success: boolean; orders: Order[]; nextCursor?: string }> {
      const query = new URLSearchParams();
      if (params.status) query.set('status', params.status);
      if (params.paymentStatus) query.set('paymentStatus', params.paymentStatus);
      if (params.contactId) query.set('contactId', params.contactId);
      if (params.orderNumber) query.set('orderNumber', params.orderNumber);
      if (params.limit) query.set('limit', String(params.limit));
      if (params.cursor) query.set('cursor', params.cursor);
      const qs = query.toString();
      return request(`/api/orders${qs ? `?${qs}` : ''}`);
    },

    async getOrder(id: string): Promise<{ success: boolean; order: Order }> {
      return request(`/api/orders/${id}`);
    },

    async createOrder(payload: {
      contactId: string;
      conversationId?: string;
      assignedAgentId?: string;
      items: Array<{ name: string; sku?: string; quantity: number; unitPrice: number; total: number }>;
      currency?: string;
      discount?: number;
      tax?: number;
      shippingFee?: number;
      paymentMethod?: string;
      source?: string;
      notes?: string;
    }): Promise<{ success: boolean; order: Order }> {
      return request('/api/orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async updateOrder(id: string, payload: Partial<Order>): Promise<{ success: boolean; order: Order }> {
      return request(`/api/orders/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async transitionStatus(
      id: string,
      status: string,
      reason?: string,
      actor?: any
    ): Promise<{ success: boolean; order: Order }> {
      return request(`/api/orders/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ newStatus: status, status, reason, actor }),
      });
    },

    async transitionPayment(
      id: string,
      paymentStatus: string,
      paymentMethod?: string,
      reason?: string,
      actor?: any
    ): Promise<{ success: boolean; order: Order }> {
      return request(`/api/orders/${id}/payment`, {
        method: 'POST',
        body: JSON.stringify({
          newPaymentStatus: paymentStatus,
          paymentStatus,
          paymentMethod,
          reason,
          actor,
        }),
      });
    },

    async cancelOrder(id: string, reason?: string, actor?: any): Promise<{ success: boolean; order: Order }> {
      return request(`/api/orders/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason, actor }),
      });
    },

    async sendNotification(
      id: string,
      payload: {
        event?: string;
        whatsappNumberId?: string;
        templateId?: string;
        actor?: any;
      } = {}
    ): Promise<{ success: boolean; notification?: any; messageId?: string }> {
      return request(`/api/orders/${id}/notify`, {
        method: 'POST',
        body: JSON.stringify({
          event: payload.event || 'ORDER_CONFIRMED',
          whatsappNumberId: payload.whatsappNumberId || 'default',
          templateId: payload.templateId,
          actor: payload.actor,
        }),
      });
    },

    async getRevenueSummary(params: {
      preset?: 'today' | 'yesterday' | 'last7days' | 'last30days' | 'custom';
      customFrom?: string;
      customTo?: string;
      currency?: string;
    } = {}): Promise<{ success: boolean; summary: RevenueSummary }> {
      const query = new URLSearchParams();
      if (params.preset) query.set('preset', params.preset);
      if (params.customFrom) query.set('customFrom', params.customFrom);
      if (params.customTo) query.set('customTo', params.customTo);
      if (params.currency) query.set('currency', params.currency);
      const qs = query.toString();
      const res: any = await request(`/api/orders/revenue/summary${qs ? `?${qs}` : ''}`);
      // revenue endpoint returns the summary directly or in data/summary
      return {
        success: true,
        summary: res.summary || res.data || res,
      };
    },
  },

  onboarding: {
    async getConfig(): Promise<{ success: boolean; appId: string; config: any }> {
      return request('/api/whatsapp/onboarding/config');
    },

    async exchangeCode(
      payload: string | { code: string; state: string; wabaId?: string; phoneNumberId?: string }
    ): Promise<{ success: boolean; account: any }> {
      const body = typeof payload === 'string' ? { code: payload, state: '' } : payload;
      return request('/api/whatsapp/onboarding/exchange', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },

    async getStatus(): Promise<{ success: boolean; data: WhatsAppOnboardingStatus }> {
      return request('/api/whatsapp/onboarding/status');
    },

    async checkHealth(body?: { accountId?: string; wabaId?: string }): Promise<AccountHealthVerificationResult> {
      return request('/api/whatsapp/onboarding/health-check', {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
    },

    async registerPhoneNumber(
      phoneNumberId: string,
      pin: string
    ): Promise<{ success: boolean }> {
      return request(`/api/whatsapp/onboarding/phone-numbers/${phoneNumberId}/register`, {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
    },

    async connectTestAccount(payload: {
      accessToken: string;
      phoneNumberId: string;
      wabaId: string;
      label?: string;
    }): Promise<{ success: boolean; account: any; number: any }> {
      return request('/api/whatsapp/onboarding/connect-test-account', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async disconnectAccount(): Promise<{ success: boolean; message: string }> {
      return request('/api/whatsapp/onboarding/disconnect', {
        method: 'POST',
      });
    },

    async sendTestMessage(payload: {
      recipientPhone: string;
      messageText?: string;
      phoneNumberId?: string;
    }): Promise<{ success: boolean; messageId: string; recipientId: string }> {
      return request('/api/whatsapp/onboarding/test-send', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
  },

  responses: {
    async list(params: {
      page?: number;
      limit?: number;
      status?: ResponseStatus;
      intent?: ResponseIntent;
      sentiment?: ResponseSentiment;
      campaignId?: string;
      assignedAgentId?: string;
      search?: string;
      startDate?: string;
      endDate?: string;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    } = {}): Promise<{
      success: boolean;
      responses: CustomerResponse[];
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    }> {
      const query = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          query.set(k, String(v));
        }
      });
      const qs = query.toString();
      return request(`/api/responses${qs ? `?${qs}` : ''}`);
    },

    async get(id: string): Promise<{ success: boolean; response: CustomerResponse }> {
      return request(`/api/responses/${id}`);
    },

    async update(
      id: string,
      data: {
        status?: ResponseStatus;
        assignedAgentId?: string | null;
        followUpId?: string | null;
        intent?: ResponseIntent;
        sentiment?: ResponseSentiment;
        metadata?: Record<string, unknown>;
      }
    ): Promise<{ success: boolean; response: CustomerResponse }> {
      return request(`/api/responses/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },

    async getStats(): Promise<{ success: boolean; stats: ResponseStats }> {
      return request('/api/responses/stats');
    },
  },

  followUps: {
    async list(params: {
      page?: number;
      limit?: number;
      filter?: 'all' | 'pending' | 'overdue' | 'today' | 'upcoming' | 'completed' | 'snoozed' | 'cancelled';
      status?: FollowUpStatus;
      priority?: FollowUpPriority;
      type?: FollowUpType;
      assignedAgentId?: string;
      contactId?: string;
      responseId?: string;
      search?: string;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    } = {}): Promise<{
      success: boolean;
      followUps: FollowUp[];
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    }> {
      const query = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          query.set(k, String(v));
        }
      });
      const qs = query.toString();
      return request(`/api/follow-ups${qs ? `?${qs}` : ''}`);
    },

    async get(id: string): Promise<{ success: boolean; followUp: FollowUp }> {
      return request(`/api/follow-ups/${id}`);
    },

    async create(data: {
      contactId: string;
      conversationId?: string;
      campaignId?: string | null;
      responseId?: string | null;
      assignedAgentId?: string | null;
      title: string;
      description?: string;
      dueAt: string;
      priority?: FollowUpPriority;
      type?: FollowUpType;
      metadata?: Record<string, unknown>;
    }): Promise<{ success: boolean; followUp: FollowUp }> {
      return request('/api/follow-ups', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },

    async update(
      id: string,
      data: {
        title?: string;
        description?: string;
        dueAt?: string;
        priority?: FollowUpPriority;
        type?: FollowUpType;
        assignedAgentId?: string | null;
        status?: FollowUpStatus;
      }
    ): Promise<{ success: boolean; followUp: FollowUp }> {
      return request(`/api/follow-ups/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
    },

    async complete(
      id: string,
      notes?: string
    ): Promise<{ success: boolean; followUp: FollowUp }> {
      return request(`/api/follow-ups/${id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ notes }),
      });
    },

    async snooze(
      id: string,
      snoozedUntil: string
    ): Promise<{ success: boolean; followUp: FollowUp }> {
      return request(`/api/follow-ups/${id}/snooze`, {
        method: 'POST',
        body: JSON.stringify({ snoozedUntil }),
      });
    },

    async cancel(
      id: string,
      reason?: string
    ): Promise<{ success: boolean; followUp: FollowUp }> {
      return request(`/api/follow-ups/${id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
    },

    async delete(id: string): Promise<{ success: boolean; message: string }> {
      return request(`/api/follow-ups/${id}`, {
        method: 'DELETE',
      });
    },

    async getStats(): Promise<{ success: boolean; stats: FollowUpStats }> {
      return request('/api/follow-ups/stats');
    },
  },

  autoReplies: {
    async list(params: {
      page?: number;
      limit?: number;
      search?: string;
      enabled?: boolean;
      triggerType?: AutoReplyTriggerType;
    } = {}): Promise<{
      success: boolean;
      rules: AutoReplyRule[];
      total: number;
      page: number;
      totalPages: number;
    }> {
      const query = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          query.set(k, String(v));
        }
      });
      const qs = query.toString();
      return request(`/api/auto-replies${qs ? `?${qs}` : ''}`);
    },

    async get(id: string): Promise<{ success: boolean; rule: AutoReplyRule }> {
      return request(`/api/auto-replies/${id}`);
    },

    async create(data: Partial<AutoReplyRule>): Promise<{ success: boolean; rule: AutoReplyRule }> {
      return request('/api/auto-replies', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },

    async update(id: string, data: Partial<AutoReplyRule>): Promise<{ success: boolean; rule: AutoReplyRule }> {
      return request(`/api/auto-replies/${id}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      });
    },

    async toggle(id: string, enabled: boolean): Promise<{ success: boolean; rule: AutoReplyRule }> {
      return request(`/api/auto-replies/${id}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
    },

    async delete(id: string): Promise<{ success: boolean; message: string }> {
      return request(`/api/auto-replies/${id}`, {
        method: 'DELETE',
      });
    },

    async simulate(data: {
      messageText: string;
      classifiedIntent?: string;
      simulatedDate?: string;
      contactId?: string;
    }): Promise<{ success: boolean; report: SimulationReport }> {
      return request('/api/auto-replies/simulate', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
  },

  system: {
    async getLiveness(): Promise<{ status: string; uptime: number; timestamp: string }> {
      return request('/health/live');
    },

    async getReadiness(): Promise<{ status: string; database: { connected: boolean } }> {
      return request('/health/ready');
    },
  },

  analytics: {
    async getOverview(params?: {
      preset?: AnalyticsDateRangePreset;
      from?: string;
      to?: string;
    }): Promise<AnalyticsOverviewResponse> {
      const sp = new URLSearchParams();
      if (params?.preset) sp.set('preset', params.preset);
      if (params?.from) sp.set('from', params.from);
      if (params?.to) sp.set('to', params.to);
      const qs = sp.toString();
      return request<AnalyticsOverviewResponse>(`/api/analytics/overview${qs ? `?${qs}` : ''}`);
    },

    async getCampaigns(params?: {
      preset?: AnalyticsDateRangePreset;
      from?: string;
      to?: string;
      page?: number;
      limit?: number;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
    }): Promise<CampaignAnalyticsResponse> {
      const sp = new URLSearchParams();
      if (params?.preset) sp.set('preset', params.preset);
      if (params?.from) sp.set('from', params.from);
      if (params?.to) sp.set('to', params.to);
      if (params?.page) sp.set('page', String(params.page));
      if (params?.limit) sp.set('limit', String(params.limit));
      if (params?.sortBy) sp.set('sortBy', params.sortBy);
      if (params?.sortOrder) sp.set('sortOrder', params.sortOrder);
      const qs = sp.toString();
      return request<CampaignAnalyticsResponse>(`/api/analytics/campaigns${qs ? `?${qs}` : ''}`);
    },

    async getAudience(params?: {
      preset?: AnalyticsDateRangePreset;
      from?: string;
      to?: string;
    }): Promise<AudienceAnalyticsResponse> {
      const sp = new URLSearchParams();
      if (params?.preset) sp.set('preset', params.preset);
      if (params?.from) sp.set('from', params.from);
      if (params?.to) sp.set('to', params.to);
      const qs = sp.toString();
      return request<AudienceAnalyticsResponse>(`/api/analytics/audience${qs ? `?${qs}` : ''}`);
    },

    async getResponses(params?: {
      preset?: AnalyticsDateRangePreset;
      from?: string;
      to?: string;
    }): Promise<ResponseAnalyticsResponse> {
      const sp = new URLSearchParams();
      if (params?.preset) sp.set('preset', params.preset);
      if (params?.from) sp.set('from', params.from);
      if (params?.to) sp.set('to', params.to);
      const qs = sp.toString();
      return request<ResponseAnalyticsResponse>(`/api/analytics/responses${qs ? `?${qs}` : ''}`);
    },
  },

  billing: {
    async getOverview(): Promise<BillingOverviewResponse> {
      return request<BillingOverviewResponse>('/api/billing/overview');
    },

    async getPlans(): Promise<PlansResponse> {
      return request<PlansResponse>('/api/billing/plans');
    },

    async getInvoices(params?: {
      page?: number;
      limit?: number;
    }): Promise<InvoicesResponse> {
      const sp = new URLSearchParams();
      if (params?.page) sp.set('page', String(params.page));
      if (params?.limit) sp.set('limit', String(params.limit));
      const qs = sp.toString();
      return request<InvoicesResponse>(`/api/billing/invoices${qs ? `?${qs}` : ''}`);
    },

    async submitUpgradeInquiry(
      data: UpgradeInquiryRequest
    ): Promise<UpgradeInquiryResponse> {
      return request<UpgradeInquiryResponse>('/api/billing/upgrade-inquiry', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
  },

  interactiveExperiences: {
    async list(): Promise<InteractiveExperiencesResponse> {
      return request<InteractiveExperiencesResponse>('/api/interactive-experiences');
    },

    async getPreset(): Promise<InteractivePresetResponse> {
      return request<InteractivePresetResponse>('/api/interactive-experiences/preset');
    },

    async get(id: string): Promise<SingleInteractiveExperienceResponse> {
      return request<SingleInteractiveExperienceResponse>(`/api/interactive-experiences/${id}`);
    },

    async create(payload: Partial<InteractiveExperience>): Promise<SingleInteractiveExperienceResponse> {
      return request<SingleInteractiveExperienceResponse>('/api/interactive-experiences', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async update(id: string, payload: Partial<InteractiveExperience>): Promise<SingleInteractiveExperienceResponse> {
      return request<SingleInteractiveExperienceResponse>(`/api/interactive-experiences/${id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    },

    async toggle(id: string): Promise<SingleInteractiveExperienceResponse> {
      return request<SingleInteractiveExperienceResponse>(`/api/interactive-experiences/${id}/toggle`, {
        method: 'PATCH',
      });
    },

    async delete(id: string): Promise<{ success: boolean; message: string }> {
      return request<{ success: boolean; message: string }>(`/api/interactive-experiences/${id}`, {
        method: 'DELETE',
      });
    },

    async testSend(id: string, to: string, whatsappNumberId?: string): Promise<{ success: boolean; message: string; result: any }> {
      return request<{ success: boolean; message: string; result: any }>(`/api/interactive-experiences/${id}/test-send`, {
        method: 'POST',
        body: JSON.stringify({ to, whatsappNumberId }),
      });
    },
  },

  public: {
    async sendMessage(payload: PublicMessagePayload): Promise<PublicMessageResponse> {
      return request<PublicMessageResponse>('/api/public/v1/messages', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
  },
};

