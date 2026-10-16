import { getToken } from './client';
import type { InboxEventPayload } from '../types';

export type SSEConnectionStatus = 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'RECONNECTING' | 'ERROR';

export type InboxEventListener = (event: InboxEventPayload) => void;
export type StatusListener = (status: SSEConnectionStatus) => void;

export class InboxSSEClient {
  private abortController: AbortController | null = null;
  private isDestroyed = false;
  private reconnectTimeout: any = null;
  private retryDelayMs = 1000;
  private maxRetryDelayMs = 15000;
  private eventListeners: Set<InboxEventListener> = new Set();
  private statusListeners: Set<StatusListener> = new Set();
  private status: SSEConnectionStatus = 'DISCONNECTED';

  constructor() {}

  public subscribe(listener: InboxEventListener): () => void {
    this.eventListeners.add(listener);
    if (this.status === 'DISCONNECTED') {
      this.connect();
    }
    return () => {
      this.eventListeners.delete(listener);
      if (this.eventListeners.size === 0) {
        this.disconnect();
      }
    };
  }

  public onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private setStatus(status: SSEConnectionStatus): void {
    this.status = status;
    this.statusListeners.forEach((listener) => {
      try {
        listener(status);
      } catch (err) {
        console.error('[SSE] Status listener error:', err);
      }
    });
  }

  public connect(): void {
    const token = getToken();
    if (!token) {
      this.setStatus('DISCONNECTED');
      return;
    }

    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    this.isDestroyed = false;
    this.setStatus('CONNECTING');
    this.abortController = new AbortController();

    this.startStreaming(token, this.abortController.signal);
  }

  private async startStreaming(token: string, signal: AbortSignal): Promise<void> {
    try {
      const response = await fetch('/api/inbox/events', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        signal,
      });

      if (!response.ok) {
        throw new Error(`SSE stream failed with status ${response.status}`);
      }

      if (!response.body) {
        throw new Error('SSE response body is empty or unreadable');
      }

      this.setStatus('CONNECTED');
      this.retryDelayMs = 1000; // Reset backoff on successful connection

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        // The last part might be incomplete
        buffer = parts.pop() || '';

        for (const part of parts) {
          const lines = part.split('\n');
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              const rawData = line.substring(6).trim();
              if (rawData) {
                try {
                  const eventPayload: InboxEventPayload = JSON.parse(rawData);
                  this.notifyListeners(eventPayload);
                } catch (parseError) {
                  console.warn('[SSE] Failed to parse event JSON:', rawData, parseError);
                }
              }
            }
          }
        }
      }

      // Stream closed normally or aborted
      if (!signal.aborted && !this.isDestroyed) {
        this.scheduleReconnect();
      }
    } catch (err: any) {
      if (signal.aborted || this.isDestroyed) {
        return;
      }
      console.warn('[SSE] Connection error:', err.message);
      this.setStatus('ERROR');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.isDestroyed) return;

    this.setStatus('RECONNECTING');
    const delay = Math.min(this.retryDelayMs, this.maxRetryDelayMs);
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, this.maxRetryDelayMs);

    this.reconnectTimeout = setTimeout(() => {
      if (!this.isDestroyed) {
        this.connect();
      }
    }, delay);
  }

  private notifyListeners(payload: InboxEventPayload): void {
    this.eventListeners.forEach((listener) => {
      try {
        listener(payload);
      } catch (err) {
        console.error('[SSE] Listener error:', err);
      }
    });
  }

  public disconnect(): void {
    this.isDestroyed = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.setStatus('DISCONNECTED');
  }
}

export const inboxSSE = new InboxSSEClient();
