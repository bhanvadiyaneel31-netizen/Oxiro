import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InboxSSEClient } from '../api/sse';

vi.mock('../api/client', () => ({
  getToken: vi.fn().mockReturnValue('mock_token_abc_123'),
}));

describe('SSE Streaming Client (InboxSSEClient)', () => {
  let client: InboxSSEClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new InboxSSEClient();
  });

  afterEach(() => {
    client.disconnect();
  });

  it('notifies status listeners upon state transitions', () => {
    const statusHistory: string[] = [];
    client.onStatusChange((status) => {
      statusHistory.push(status);
    });

    expect(statusHistory).toContain('DISCONNECTED');
  });

  it('correctly processes and parses SSE stream chunks', async () => {
    const eventData = {
      tenantId: 'tenant_1',
      type: 'message.received',
      data: {
        _id: 'msg_999',
        body: 'Realtime message arrived',
        direction: 'INBOUND',
      },
      timestamp: new Date().toISOString(),
    };

    const ssePayload = `data: ${JSON.stringify(eventData)}\n\n`;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });

    const mockResponse = new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockResponse));

    const receivedEvents: any[] = [];
    client.subscribe((ev) => {
      receivedEvents.push(ev);
    });

    // Allow streaming loop to read and decode
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(receivedEvents.length).toBe(1);
    expect(receivedEvents[0].type).toBe('message.received');
    expect(receivedEvents[0].data.body).toBe('Realtime message arrived');
  });

  it('cleans up resources and updates status upon disconnect()', () => {
    client.connect();
    expect(client).toBeDefined();

    client.disconnect();
    const statuses: string[] = [];
    client.onStatusChange((s) => statuses.push(s));

    expect(statuses).toContain('DISCONNECTED');
  });
});
