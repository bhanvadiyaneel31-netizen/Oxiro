import { EventEmitter } from 'events';
import { Types } from 'mongoose';
import { logger } from '../../utils/logger';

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
  | 'contact.updated'
  | 'contact.deleted'
  | 'response.received'
  | 'response.updated'
  | 'followup.created'
  | 'followup.updated'
  | 'followup.deleted'
  | 'autoreply.triggered'
  | 'autoreply.rule_created'
  | 'autoreply.rule_updated'
  | 'autoreply.rule_deleted';

export interface InboxEventPayload {
  tenantId: string;
  type: InboxEventType;
  data: any;
  timestamp: string;
}

export class InboxEventsService {
  private emitter = new EventEmitter();

  constructor() {
    // Set higher max listeners for multi-client concurrency
    this.emitter.setMaxListeners(200);
  }

  /**
   * Emits a realtime event strictly scoped to a tenant channel.
   * Cross-tenant event leakage is strictly impossible.
   */
  public emitToTenant(
    tenantId: string | Types.ObjectId,
    type: InboxEventType,
    data: any
  ): void {
    const tenantKey = `tenant:${String(tenantId)}`;
    const payload: InboxEventPayload = {
      tenantId: String(tenantId),
      type,
      data,
      timestamp: new Date().toISOString(),
    };

    this.emitter.emit(tenantKey, payload);

    logger.debug('📡 [InboxEvents] Emitted event', {
      tenantId: String(tenantId),
      type,
    });
  }

  /**
   * Subscribes a listener to a specific tenant's event stream.
   * Returns an unsubscribe cleanup callback.
   */
  public subscribeTenant(
    tenantId: string | Types.ObjectId,
    listener: (event: InboxEventPayload) => void
  ): () => void {
    const tenantKey = `tenant:${String(tenantId)}`;
    this.emitter.on(tenantKey, listener);

    return () => {
      this.emitter.off(tenantKey, listener);
    };
  }
}

export const inboxEventsService = new InboxEventsService();
