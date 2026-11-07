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

export type ContactStage =
  | 'NEW_LEAD'
  | 'LEAD'
  | 'CONTACTED'
  | 'DEMO'
  | 'CLIENT'
  | 'NOT_INTERESTED';

export interface Contact {
  _id: string;
  tenantId?: string;
  phone: string;
  name?: string;
  email?: string;
  stage?: ContactStage | string;
  status?: string;
  expectedBusiness?: number;
  customFields?: Record<string, string>;
  tags?: string[];
  assignedAgentId?: string | { _id: string; displayName: string; email?: string } | null;
  assignedAgent?: { _id: string; displayName: string; email?: string } | null;
  lastInboundAt?: string;
  lastInboundMessageAt?: string;
  isServiceWindowOpen?: boolean;
  optedOut?: boolean;
  optedOutAt?: string;
  optOutSource?: string;
  optOutProof?: string;
  reOptInAt?: string;
  reOptInProof?: string;
  marketingConsent?: boolean;
  utilityConsent?: boolean;
  lastActivityAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ContactTagCount {
  name: string;
  count: number;
}

export interface Agent {
  _id: string;
  userId?: string;
  displayName: string;
  name?: string;
  email: string;
  role?: string;
  status?: string;
  isOnline?: boolean;
}

export type ConversationStatus = 'OPEN' | 'CLOSED';
export type AssignmentStatus = 'UNASSIGNED' | 'ASSIGNED';

export type OperationalStatus =
  | 'ALL'
  | 'DUE_TODAY'
  | 'OVERDUE'
  | 'NEEDS_REPLY'
  | 'CLOSING_SOON'
  | 'WAITING';

export interface InboxFilterOptions {
  stages: ContactStage[];
  tags: string[];
  agents: Agent[];
  campaigns: Array<{ _id: string; name: string; status: string; createdAt: string }>;
  operationalStatuses: Array<{ id: OperationalStatus; label: string }>;
}

export interface ConversationFilterParams {
  status?: 'OPEN' | 'CLOSED';
  operationalStatus?: OperationalStatus;
  assignmentStatus?: 'UNASSIGNED' | 'ASSIGNED';
  assignedAgentId?: string;
  agent?: string;
  stage?: string;
  tags?: string[] | string;
  campaignId?: string;
  search?: string;
  unreadOnly?: boolean;
  cursor?: string;
  limit?: number;
  sortBy?: 'lastMessageAt' | 'createdAt' | 'unreadCount';
  sortOrder?: 'asc' | 'desc';
}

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
  conversationWindowUntil?: string;
  serviceWindowExpiresAt?: string;
  lastInboundMessageAt?: string;
  isServiceWindowOpen?: boolean;
  lastMessageDirection?: 'INBOUND' | 'OUTBOUND';
  botPausedUntil?: string;
  handoffWindowMinutes?: number;
  isMarkedUnread?: boolean;
  markedUnreadAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EligibleTemplatesResponse {
  success: boolean;
  isWindowOpen: boolean;
  windowUntil: string | null;
  serviceWindowExpiresAt?: string | null;
  lastInboundMessageAt?: string | null;
  canSendFreeForm: boolean;
  optedOut: boolean;
  contact: {
    _id: string;
    phone: string;
    name?: string;
    optedOut: boolean;
  };
  whatsappAccount?: {
    _id?: string;
    wabaId?: string;
    name?: string;
  };
  templates: Template[];
}

export interface SendHumanMessagePayload {
  agentId?: string;
  message?: string;
  type?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'TEMPLATE';
  mediaUrl?: string;
  templateId?: string;
  templateName?: string;
  language?: string;
  parameters?: string[];
  headerImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  headerVideo?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  headerDocument?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
    filename?: string;
  };
  headerMedia?: {
    type?: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | string;
    mediaUrl?: string;
    mediaId?: string;
    id?: string;
    filename?: string;
  };
  carouselCards?: Array<{
    cardIndex: number;
    headerImage: {
      mediaUrl?: string;
      mediaId?: string;
      link?: string;
      id?: string;
    };
  }>;
  couponCode?: string;
  offerHours?: number;
  limitedTimeOffer?: {
    expirationHours?: number;
    expirationTimeMs?: number;
  };
  idempotencyKey?: string;
  replyToMessageId?: string;
}

export type MessageDirection = 'INBOUND' | 'OUTBOUND';
export type MessageType =
  | 'TEXT'
  | 'IMAGE'
  | 'VIDEO'
  | 'AUDIO'
  | 'DOCUMENT'
  | 'LOCATION'
  | 'CONTACT'
  | 'STICKER'
  | 'TEMPLATE'
  | 'INTERACTIVE'
  | 'UNKNOWN';
export type MessageDeliveryStatus = 'PENDING' | 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'RECEIVED' | 'UNCERTAIN';

export interface MessageMedia {
  mediaId?: string;
  mimeType?: string;
  filename?: string;
  sha256?: string;
  fileSize?: number;
}

export interface QuotedMessage {
  _id?: string;
  whatsappMessageId?: string;
  body?: string;
  type?: MessageType;
  direction?: MessageDirection;
  senderName?: string;
  mediaUrl?: string;
  unavailable?: boolean;
}

export interface Message {
  _id: string;
  tenantId: string;
  conversationId: string;
  whatsappMessageId?: string;
  direction: MessageDirection;
  type: MessageType;
  body: string;
  mediaUrl?: string;
  caption?: string;
  media?: MessageMedia;
  status: MessageDeliveryStatus;
  source?: 'HUMAN_AGENT' | 'BOT' | 'CAMPAIGN';
  agentId?: string;
  context?: {
    messageId?: string;
    from?: string;
    forwarded?: boolean;
    frequentlyForwarded?: boolean;
  };
  replyToMessageId?: string;
  quotedMessage?: QuotedMessage;
  content?: {
    text?: string;
    mediaUrl?: string;
    caption?: string;
    template?: {
      name?: string;
      language?: string;
      parameters?: string[];
      headerImage?: { link?: string; id?: string; mediaUrl?: string; mediaAssetId?: string };
      carouselCards?: Array<{
        cardIndex: number;
        headerImage?: { link?: string; id?: string; mediaUrl?: string; mediaAssetId?: string };
        headerVideo?: { link?: string; id?: string; mediaUrl?: string; mediaAssetId?: string };
        parameters?: string[];
        bodyText?: string;
        text?: string;
        buttons?: Array<{ type?: string; subType?: string; text?: string; url?: string; phone_number?: string; phoneNumber?: string; payload?: string; [key: string]: any }>;
        [key: string]: any;
      }>;
      couponCode?: string;
      limitedTimeOffer?: { expirationTimeMs?: number };
    };
    interactive?: any;
  };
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
  name?: string;
  title?: string;
  content: string;
  category?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface Customer360Profile {
  contact: {
    id: string;
    name?: string;
    phone: string;
    email?: string;
    stage: string;
    status?: string;
    expectedBusiness?: number;
    customFields?: Record<string, string>;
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
  | 'note.created'
  | 'response.received'
  | 'response.updated'
  | 'followup.created'
  | 'followup.updated'
  | 'followup.deleted'
  | 'contact.updated';

export interface InboxEventPayload {
  tenantId: string;
  type: InboxEventType;
  data: any;
  timestamp: string;
}

// ─── Campaign Types ──────────────────────────────────────────────────────────

export type CampaignStatus =
  | 'DRAFT'
  | 'PENDING_TEST'
  | 'READY_TO_DEPLOY'
  | 'SCHEDULED'
  | 'UNDO_GRACE_WINDOW'
  | 'DISPATCHING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'FAILED'
  | 'VALIDATING'
  | 'READY'
  | 'TEST_SENT'
  | 'GRACE_PERIOD';

export interface CampaignCounters {
  targeted: number;
  eligible: number;
  excluded: number;
  queued: number;
  sent: number;
  delivered?: number;
  read?: number;
  replied?: number;
  failed: number;
  cancelled?: number;
}

export interface CampaignSafetySummary {
  totalAudience: number;
  eligibleContacts: number;
  excludedContacts: number;
  missingConsentCount: number;
  optedOutCount: number;
  frequencyCapCount: number;
  invalidPhoneCount: number;
  duplicatePhoneCount: number;
  otherExclusionsCount: number;
  calculatedAt?: string;
}

export interface CampaignSchedule {
  isScheduled: boolean;
  scheduledAt?: string;
  timezonePolicy?: string;
}

export interface Campaign {
  _id: string;
  tenantId: string;
  name: string;
  description?: string;
  status: CampaignStatus;
  templateId: string | Template;
  templateName?: string;
  templateLanguage?: string;
  segmentId?: string | Segment;
  audience?: {
    filterType: string;
    segmentId?: string;
    tags?: string[];
    stage?: string[];
    hasMarketingConsent?: boolean;
  };
  schedule?: CampaignSchedule;
  counters: CampaignCounters;
  safetySummary?: CampaignSafetySummary;
  testSentTo?: string[];
  reconciledAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignRecipient {
  _id: string;
  campaignId: string;
  contactId: string | Contact;
  phone: string;
  status: 'PENDING' | 'ELIGIBLE' | 'EXCLUDED' | 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'CANCELLED';
  providerMessageId?: string;
  failureReason?: string;
  sentAt?: string;
  deliveredAt?: string;
  readAt?: string;
  failedAt?: string;
  createdAt: string;
}

// ─── Template Types ──────────────────────────────────────────────────────────

export type TemplateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
export type TemplateStatus =
  | 'DRAFT'
  | 'LOCAL_VALIDATION_PASSED'
  | 'SUBMISSION_PENDING'
  | 'SUBMISSION_FAILED'
  | 'SUBMITTED'
  | 'SUBMITTED_TO_META'
  | 'IN_REVIEW'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'ARCHIVED'
  | 'DELETED';

export type TemplateComponentType = 'HEADER' | 'BODY' | 'FOOTER' | 'BUTTONS' | 'CAROUSEL' | 'LIMITED_TIME_OFFER';

export interface TemplateCardComponent {
  type: 'HEADER' | 'BODY' | 'BUTTONS';
  format?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION';
  text?: string;
  buttons?: Array<{
    type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE' | 'CATALOG' | 'OTP' | 'FLOW' | string;
    text: string;
    url?: string;
    phone_number?: string;
    phoneNumber?: string;
    coupon_code?: string;
  }>;
}

export interface TemplateCard {
  components: TemplateCardComponent[];
}

export interface TemplateComponent {
  type: TemplateComponentType;
  format?: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION';
  text?: string;
  buttons?: Array<{
    type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE' | 'CATALOG' | 'OTP' | 'FLOW' | string;
    text: string;
    url?: string;
    phone_number?: string;
    phoneNumber?: string;
    coupon_code?: string;
  }>;
  cards?: TemplateCard[];
  example?: any;
  limited_time_offer?: {
    text?: string;
    has_expiration?: boolean;
  };
}

export interface TemplateMediaDefault {
  type: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  mediaAssetId?: string;
  url?: string;
  originalFilename?: string;
  detectedMimeType?: string;
  sizeBytes?: number;
}

export interface TemplateDefaults {
  variables?: Record<string, string>;
  headerMedia?: TemplateMediaDefault;
  carouselCards?: Array<{
    cardIndex: number;
    variables?: Record<string, string>;
    headerMedia?: TemplateMediaDefault;
  }>;
  buttonVariables?: Record<string, string>;
  couponCode?: string;
  offerHours?: number;
  updatedAt?: string;
}

export interface Template {
  _id: string;
  tenantId: string;
  name: string;
  language: string;
  category: TemplateCategory;
  providerCategory?: string;
  status: TemplateStatus;
  providerTemplateId?: string;
  wabaId?: string;
  mediaAssetId?: string;
  mediaAsset?: {
    mediaAssetId: string;
    originalFilename: string;
    detectedMimeType: string;
    headerFormat: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
    sizeBytes: number;
    url?: string;
  };
  components: TemplateComponent[];
  variableCount: number;
  defaults?: TemplateDefaults;
  rejectionReason?: string;
  submittedAt?: string;
  approvedAt?: string;
  rejectedAt?: string;
  lastSyncedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyItem {
  _id?: string;
  name: string;
  preview: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface PublicMessagePayload {
  to: string;
  templateId?: string;
  templateName?: string;
  language?: string;
  variables?: string[];
  mediaUrl?: string;
  mediaId?: string;
  filename?: string;
  idempotencyKey?: string;
}

export interface PublicMessageResponse {
  success: boolean;
  messageId: string;
  status: string;
  recipient: string;
  template?: {
    id: string;
    name: string;
    language: string;
    category?: string;
  };
  error?: string;
}

export interface TemplateSentLog {
  _id: string;
  messageId: string;
  providerMessageId?: string | null;
  templateName: string;
  templateLanguage: string;
  parameters?: string[];
  recipient: string;
  contactName?: string;
  status: 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | string;
  timestamp: string;
  error?: string | null;
}

// ─── Segment Types ───────────────────────────────────────────────────────────

export interface SegmentCondition {
  field: string;
  operator: string;
  value?: any;
}

export interface Segment {
  _id: string;
  tenantId: string;
  name: string;
  description?: string;
  type: 'DYNAMIC' | 'STATIC';
  matchType?: 'ALL' | 'ANY';
  conditions?: SegmentCondition[];
  estimatedCount?: number;
  contactCount?: number;
  status?: 'ACTIVE' | 'ARCHIVED';
  lastCalculatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

// ─── Order & Commerce Types ──────────────────────────────────────────────────

export type OrderStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus =
  | 'PENDING'
  | 'PAID'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_PAID';

export interface OrderItem {
  name: string;
  sku?: string;
  quantity: number;
  unitPrice: number; // in minor units (e.g. paise / cents)
  total: number;     // in minor units
}

export interface Order {
  _id: string;
  tenantId: string;
  orderNumber: string;
  contactId: string | Contact;
  conversationId?: string;
  assignedAgentId?: string | Agent;
  items: OrderItem[];
  currency: string;
  subtotal: number;
  discount: number;
  tax: number;
  shippingFee: number;
  total: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod?: string;
  source: 'MANUAL' | 'WHATSAPP' | 'API' | 'WEBSITE' | 'OTHER';
  notes?: string;
  notificationHistory?: Array<{
    templateName: string;
    sentAt: string;
    status: string;
    whatsappMessageId?: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface RevenueSummary {
  tenantId: string;
  currency: string;
  dateRange: { from: string; to: string };
  totalRevenueMinorUnits: number;
  refundedAmountMinorUnits: number;
  totalOrders: number;
  paidOrders: number;
  pendingPaymentOrders: number;
  cancelledOrders: number;
  refundedOrders: number;
  netRevenueMinorUnits: number;
  averageOrderValueMinorUnits: number;
}

// ─── WhatsApp Onboarding & Health Types ──────────────────────────────────────

export interface WhatsAppPhoneNumber {
  _id: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  verifiedName?: string;
  qualityRating?: string;
  codeVerificationStatus?: string;
  status: 'ACTIVE' | 'PENDING' | 'DISCONNECTED';
}

export interface HealthDiagnosticCheck {
  name: string;
  status: 'HEALTHY' | 'WARNING' | 'FAILED' | 'UNAVAILABLE';
  message: string;
  details?: Record<string, any>;
}

export interface AccountHealthVerificationResult {
  success: boolean;
  tenantId?: string;
  wabaId?: string;
  accountId?: string;
  healthStatus?: 'HEALTHY' | 'DEGRADED' | 'EXPIRED' | 'REVOKED' | 'INVALID' | 'UNKNOWN' | string;
  reconnectionRequired?: boolean;
  reconnectionReason?: string;
  lastVerifiedAt?: string | Date;
  lastCheckedAt?: string | Date;
  authErrorCode?: string;
  details?: {
    name?: string;
    accountReviewStatus?: string;
    currency?: string;
    timezoneId?: string;
  };
  checks?: {
    tokenValidity?: HealthDiagnosticCheck;
    wabaAccess?: HealthDiagnosticCheck;
    phoneNumberAccess?: HealthDiagnosticCheck;
    registeredNumbers?: HealthDiagnosticCheck;
    permissions?: HealthDiagnosticCheck;
    webhookSubscription?: HealthDiagnosticCheck;
    [key: string]: HealthDiagnosticCheck | undefined;
  };
  [key: string]: any;
}

export interface WhatsAppOnboardingStatus {
  connected: boolean;
  allowDevTestConnection?: boolean;
  account?: {
    id?: string;
    wabaId: string;
    businessId?: string;
    name?: string;
    status: string;
    credentialMetadata?: {
      tokenType?: string;
      credentialSource?: 'EMBEDDED_SIGNUP' | 'SYSTEM_USER' | 'MANUAL' | string;
      acquiredAt?: string;
      expiresAt?: string;
      isNonExpiring?: boolean;
    };
    health?: {
      healthStatus: 'HEALTHY' | 'DEGRADED' | 'EXPIRED' | 'REVOKED' | 'INVALID' | 'UNKNOWN' | string;
      lastCheckedAt?: string;
      lastVerifiedAt?: string;
      lastSuccessAt?: string;
      consecutiveFailures?: number;
      reconnectionRequired?: boolean;
      reconnectionReason?: string;
      lastAuthErrorMessage?: string;
      checks?: {
        tokenValidity?: HealthDiagnosticCheck;
        wabaAccess?: HealthDiagnosticCheck;
        phoneNumberAccess?: HealthDiagnosticCheck;
        registeredNumbers?: HealthDiagnosticCheck;
        permissions?: HealthDiagnosticCheck;
        webhookSubscription?: HealthDiagnosticCheck;
        [key: string]: HealthDiagnosticCheck | undefined;
      };
    };
  };
  phoneNumbers?: WhatsAppPhoneNumber[];
  numbers?: Array<{
    id: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName?: string;
    status: string;
    qualityRating?: string;
    messagingTier?: string;
    isRegistered?: boolean;
    registeredAt?: Date;
  }>;
}

// ─── Responses and Follow-ups Types ──────────────────────────────────────────

export type ResponseSentiment = 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | 'QUESTION';

export type ResponseIntent =
  | 'INTERESTED'
  | 'NOT_INTERESTED'
  | 'QUESTION'
  | 'SUPPORT'
  | 'OPT_OUT'
  | 'GENERAL';

export type ResponseStatus =
  | 'NEW'
  | 'ASSIGNED'
  | 'FOLLOW_UP_SCHEDULED'
  | 'HANDLED'
  | 'ARCHIVED';

export interface CustomerResponse {
  _id: string;
  tenantId: string;
  contactId: Contact | string;
  conversationId: Conversation | string;
  messageId: string;
  providerMessageId?: string;
  campaignId?: any;
  campaignRecipientId?: string;
  campaignName?: string;
  contactPhone: string;
  contactName?: string;
  responseText: string;
  receivedAt: string;
  sentiment: ResponseSentiment;
  intent: ResponseIntent;
  status: ResponseStatus;
  assignedAgentId?: Agent | string | null;
  followUpId?: FollowUp | string | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type FollowUpPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

export type FollowUpStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'SNOOZED';

export type FollowUpType =
  | 'MANUAL_FOLLOWUP'
  | 'CALL'
  | 'WHATSAPP_MESSAGE'
  | 'CAMPAIGN_RESPONSE'
  | 'ORDER_ISSUE';

export interface FollowUp {
  _id: string;
  tenantId: string;
  contactId: Contact | string;
  conversationId: Conversation | string;
  campaignId?: any;
  responseId?: CustomerResponse | string | null;
  assignedAgentId?: Agent | string | null;
  title: string;
  description?: string;
  dueAt: string;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  type: FollowUpType;
  snoozedUntil?: string | null;
  snoozeCount: number;
  completedAt?: string | null;
  completedBy?: any;
  completionNotes?: string;
  cancelledAt?: string | null;
  cancelledReason?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ResponseStats {
  total: number;
  byStatus: Record<ResponseStatus, number>;
  byIntent: Record<ResponseIntent, number>;
  bySentiment: Record<ResponseSentiment, number>;
  campaignAttributedCount: number;
  organicCount: number;
}

export interface FollowUpStats {
  total: number;
  pending: number;
  inProgress: number;
  overdue: number;
  dueToday: number;
  completed: number;
  snoozed: number;
  cancelled: number;
  urgentOrHighCount: number;
}

// ─── Auto Replies & Keyword Triggers ─────────────────────────────────────────

export type AutoReplyTriggerType = 'KEYWORD' | 'INTENT' | 'DEFAULT_FALLBACK';
export type AutoReplyMatchType = 'EXACT' | 'CONTAINS' | 'STARTS_WITH' | 'REGEX';
export type BusinessHoursPolicy = 'ALWAYS' | 'WITHIN_HOURS' | 'OUTSIDE_HOURS';

export interface WorkingHourSchedule {
  dayOfWeek: number; // 0 = Sun, 1 = Mon, ..., 6 = Sat
  isOpen: boolean;
  openTime: string; // HH:mm
  closeTime: string; // HH:mm
}

export interface AutoReplyActions {
  sendReply?: {
    enabled: boolean;
    message: string;
  };
  assignAgent?: {
    enabled: boolean;
    agentId?: string | null;
  };
  pauseBot?: {
    enabled: boolean;
    handoffMinutes?: number;
  };
  createFollowUp?: {
    enabled: boolean;
    title: string;
    dueInHours?: number;
    priority?: FollowUpPriority;
    type?: FollowUpType;
  };
  addTags?: {
    enabled: boolean;
    tags: string[];
  };
}

export interface AutoReplyRule {
  _id: string;
  tenantId: string;
  name: string;
  description?: string;
  enabled: boolean;
  priority: number;
  triggerType: AutoReplyTriggerType;
  keywords: string[];
  matchType: AutoReplyMatchType;
  intents: ResponseIntent[];
  businessHoursPolicy: BusinessHoursPolicy;
  timezone: string;
  workingHours: WorkingHourSchedule[];
  actions: AutoReplyActions;
  cooldownMinutes: number;
  stopProcessing: boolean;
  executionCount: number;
  lastTriggeredAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RuleMatchEvaluation {
  matched: boolean;
  reason?: string;
  matchedKeyword?: string;
  matchedIntent?: ResponseIntent;
  businessHoursResult: {
    isWithinHours: boolean;
    localTimeStr: string;
    dayOfWeek: number;
    timezone: string;
  };
}

export interface RuleSimulationResult {
  ruleId: string;
  ruleName: string;
  priority: number;
  triggerType: AutoReplyTriggerType;
  enabled: boolean;
  businessHoursPolicy: BusinessHoursPolicy;
  matchResult: RuleMatchEvaluation;
  cooldownActive: boolean;
  wouldExecute: boolean;
  actionsPreview: Record<string, unknown>;
}

export interface SimulationReport {
  timestamp: string;
  input: {
    messageText: string;
    classifiedIntent: ResponseIntent;
    simulatedDate: string;
    contactId?: string;
  };
  totalRulesEvaluated: number;
  matchedRule: RuleSimulationResult | null;
  ruleEvaluations: RuleSimulationResult[];
}

// ─── Reports & Analytics Types ──────────────────────────────────────────────

export type AnalyticsDateRangePreset = 'today' | 'yesterday' | 'last7days' | 'last30days' | 'custom';

export interface AnalyticsDateRange {
  preset: AnalyticsDateRangePreset;
  from: string;
  to: string;
}

export interface CampaignRateSummary {
  totalCampaigns: number;
  targeted: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  deliveryRate: number;
  readRate: number;
  replyRate: number;
  failureRate: number;
}

export interface CampaignComparisonItem {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  templateName: string;
  templateId?: string;
  targeted: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  deliveryRate: number;
  readRate: number;
  replyRate: number;
  failureRate: number;
}

export interface CampaignAnalyticsResponse {
  success: boolean;
  data: {
    dateRange: AnalyticsDateRange;
    summary: CampaignRateSummary;
    campaigns: CampaignComparisonItem[];
    pagination: {
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    };
  };
}

export interface AudienceAnalyticsResponse {
  success: boolean;
  data: {
    dateRange: AnalyticsDateRange;
    totalContacts: number;
    newContactsInPeriod: number;
    stageDistribution: Record<string, number>;
    compliance: {
      optedOut: number;
      nonOptedOut: number;
      marketingConsentGiven: number;
      marketingConsentNotRecorded: number;
    };
    segments: Array<{
      id: string;
      name: string;
      type: string;
      contactCount: number;
      lastCalculatedAt?: string;
    }>;
  };
}

export interface ResponseAnalyticsResponse {
  success: boolean;
  data: {
    dateRange: AnalyticsDateRange;
    responses: {
      total: number;
      attributedToCampaigns: number;
      organic: number;
      byIntent: Record<string, number>;
      bySentiment: Record<string, number>;
    };
    followUps: {
      totalCreatedInPeriod: number;
      byStatus: Record<string, number>;
      overdueTasks: number;
      completionRate: number;
    };
  };
}

export interface AnalyticsOverviewResponse {
  success: boolean;
  data: {
    dateRange: AnalyticsDateRange;
    campaigns: CampaignRateSummary;
    audience: {
      totalContacts: number;
      newContactsInPeriod: number;
      optedOutCount: number;
      activeMarketingConsentCount: number;
    };
    responses: {
      totalInPeriod: number;
      campaignAttributedCount: number;
      campaignAttributionRate: number;
    };
    followUps: {
      totalCreatedInPeriod: number;
      completedCount: number;
      overdueCount: number;
      completionRate: number;
    };
  };
}

// ============================================================================
// BILLING & SUBSCRIPTION TYPES
// ============================================================================

export type SubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'UNPAID'
  | 'CANCELLED'
  | 'EXPIRED';

export type BillingInterval = 'MONTHLY' | 'ANNUAL';

export interface IPlanPricing {
  interval: BillingInterval;
  priceMinorUnits?: number;
  currency?: string;
  isConfiguredPrice: boolean;
}

export interface IPlanLimits {
  maxContacts?: number;
  maxActiveAgents?: number;
  maxCampaignMessagesPerMonth?: number;
}

export interface IPlanFeatures {
  customTemplates: boolean;
  autoReplies: boolean;
  advancedAnalytics: boolean;
  prioritySupport: boolean;
  webhooks: boolean;
}

export interface PlanConfig {
  id: string;
  name: string;
  description: string;
  tier: number;
  isTrial?: boolean;
  trialDurationDays?: number;
  pricing: IPlanPricing[];
  limits: IPlanLimits;
  features: IPlanFeatures;
  isAvailableForSelection: boolean;
  badge?: string;
}

export interface Subscription {
  _id: string;
  tenantId: string;
  planId: string;
  status: SubscriptionStatus;
  billingInterval?: BillingInterval;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  trialEndsAt?: string;
  cancelAtPeriodEnd: boolean;
  cancelledAt?: string;
  endedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface QuotaMetric {
  current: number;
  limit: number | null;
  isConfigured: boolean;
  isUnlimited: boolean;
  remainingCapacity: number | null;
  percentUsed: number | null;
  warning: boolean;
}

export interface TenantUsageSummary {
  contacts: QuotaMetric;
  activeSeats: QuotaMetric;
  monthlyCampaignMessages: QuotaMetric;
  period: {
    start: string;
    end: string;
  };
}

export interface BillingOverview {
  subscription: Subscription;
  plan: PlanConfig;
  usage: TenantUsageSummary;
  trial: {
    isTrial: boolean;
    daysRemaining: number | null;
    trialEndsAt: string | null;
  };
}

export interface BillingOverviewResponse {
  success: boolean;
  data: BillingOverview;
}

export interface PlansResponse {
  success: boolean;
  data: PlanConfig[];
}

export type InvoiceStatus = 'DRAFT' | 'OPEN' | 'PAID' | 'UNCOLLECTIBLE' | 'VOID';

export interface Invoice {
  _id: string;
  tenantId: string;
  invoiceNumber: string;
  amountMinorUnits: number;
  currency: string;
  status: InvoiceStatus;
  issuedAt: string;
  dueAt?: string;
  paidAt?: string;
  periodStart?: string;
  periodEnd?: string;
  downloadUrl?: string;
  notes?: string;
}

export interface InvoicesResponse {
  success: boolean;
  data: Invoice[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface UpgradeInquiryRequest {
  requestedPlanId: string;
  contactEmail: string;
  companyName?: string;
  contactPhone?: string;
  notes?: string;
}

export interface UpgradeInquiryResponse {
  success: boolean;
  data: {
    success: boolean;
    inquiryId: string;
    message: string;
    isDuplicate?: boolean;
  };
}

export type InteractiveActionType = 'TEMPLATE' | 'TEXT' | 'HUMAN_HANDOFF' | 'FOLLOW_UP';

export interface InteractiveButton {
  id: string;
  title: string;
}

export interface InteractiveCarouselCardConfig {
  cardIndex: number;
  headerImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  parameters?: string[];
  buttons?: Array<{
    type?: string;
    subType?: string;
    index?: number | string;
    payload?: string;
    text?: string;
  }>;
}

export interface InteractiveButtonAction {
  buttonId: string;
  actionType: InteractiveActionType;
  templateId?: string;
  templateName?: string;
  templateLanguage?: string;
  templateParameters?: string[];
  templateHeaderImage?: {
    mediaUrl?: string;
    mediaId?: string;
    link?: string;
    id?: string;
  };
  templateCarouselCards?: InteractiveCarouselCardConfig[];
  templateLimitedTimeOffer?: {
    expirationHours?: number;
    expirationTimeMs?: number;
  };
  templateCouponCode?: string;
  textMessage?: string;
  agentId?: string;
  handoffMinutes?: number;
  followUpTitle?: string;
  followUpDueHours?: number;
}

export interface InteractiveFallbackAction {
  enabled: boolean;
  actionType: 'TEXT' | 'TEMPLATE' | 'HUMAN_HANDOFF';
  textMessage?: string;
  templateId?: string;
  handoffMinutes?: number;
}

export interface InteractiveWelcomeMessage {
  headerText?: string;
  bodyText: string;
  footerText?: string;
  buttons: InteractiveButton[];
}

export interface InteractiveExperience {
  _id: string;
  tenantId: string;
  name: string;
  description?: string;
  enabled: boolean;
  triggerKeywords: string[];
  triggerOnNewConversation: boolean;
  welcomeMessage: InteractiveWelcomeMessage;
  buttonActions: InteractiveButtonAction[];
  fallbackAction: InteractiveFallbackAction;
  executionCount: number;
  lastTriggeredAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InteractiveExperiencesResponse {
  success: boolean;
  experiences: InteractiveExperience[];
}

export interface SingleInteractiveExperienceResponse {
  success: boolean;
  experience: InteractiveExperience;
}

export interface InteractivePresetResponse {
  success: boolean;
  preset: {
    name: string;
    description: string;
    triggerKeywords: string[];
    welcomeMessage: InteractiveWelcomeMessage;
    buttonActions: InteractiveButtonAction[];
    fallbackAction: InteractiveFallbackAction;
  };
}


