import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { AutoRepliesView } from '../components/autoreplies/AutoRepliesView';
import { api } from '../api/client';
import type { AutoReplyRule, SimulationReport } from '../types';

vi.mock('../api/client', () => {
  return {
    api: {
      autoReplies: {
        list: vi.fn(),
        get: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        toggle: vi.fn(),
        delete: vi.fn(),
        simulate: vi.fn(),
      },
      inbox: {
        listAgents: vi.fn(),
      },
    },
  };
});

let sseHandler: ((e: any) => void) | null = null;
vi.mock('../api/sse', () => {
  return {
    inboxSSE: {
      subscribe: vi.fn((cb) => {
        sseHandler = cb;
        return () => {
          sseHandler = null;
        };
      }),
      connect: vi.fn(),
      disconnect: vi.fn(),
      onStatusChange: vi.fn(() => () => {}),
    },
  };
});

describe('Auto Replies & Keyword Triggers View', () => {
  const mockRules: AutoReplyRule[] = [
    {
      _id: 'rule_1',
      tenantId: 'tenant_1',
      name: 'VIP Quote Auto-Responder',
      description: 'Instant response for quote inquiries',
      priority: 100,
      triggerType: 'KEYWORD',
      matchType: 'CONTAINS',
      keywords: ['quote', 'pricing'],
      intents: [],
      businessHoursPolicy: 'ALWAYS',
      timezone: 'UTC',
      workingHours: [],
      actions: {
        sendReply: {
          enabled: true,
          message: 'Our sales director will reach out within 15 minutes.',
        },
        createFollowUp: {
          enabled: true,
          title: 'VIP lead callback',
          dueInHours: 12,
          priority: 'URGENT',
          type: 'WHATSAPP_MESSAGE',
        },
      },
      cooldownMinutes: 5,
      stopProcessing: true,
      executionCount: 42,
      enabled: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      _id: 'rule_2',
      tenantId: 'tenant_1',
      name: 'Out of Office Responder',
      description: 'Replies outside office hours',
      priority: 10,
      triggerType: 'DEFAULT_FALLBACK',
      matchType: 'CONTAINS',
      keywords: [],
      intents: [],
      businessHoursPolicy: 'OUTSIDE_HOURS',
      timezone: 'UTC',
      workingHours: [],
      actions: {
        sendReply: {
          enabled: true,
          message: 'We are currently closed. We will reply during business hours.',
        },
      },
      cooldownMinutes: 15,
      stopProcessing: true,
      executionCount: 18,
      enabled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    (api.autoReplies.list as any).mockResolvedValue({
      success: true,
      rules: mockRules,
      total: 2,
      page: 1,
      totalPages: 1,
    });
    (api.autoReplies.create as any).mockResolvedValue({
      success: true,
      rule: { ...mockRules[0], _id: 'rule_3', name: 'New Test Rule' },
    });
    (api.autoReplies.toggle as any).mockResolvedValue({
      success: true,
      rule: { ...mockRules[0], enabled: false },
    });
    (api.autoReplies.delete as any).mockResolvedValue({
      success: true,
      message: 'Deleted',
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the header and table with automation rules', async () => {
    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('autoreplies-view')).toBeInTheDocument();
      expect(screen.getByText('Auto Replies & Keyword Triggers')).toBeInTheDocument();
      expect(screen.getByText('VIP Quote Auto-Responder')).toBeInTheDocument();
      expect(screen.getByText('Out of Office Responder')).toBeInTheDocument();
    });

    // Verify priority badges
    expect(screen.getByText('P100')).toBeInTheDocument();
    expect(screen.getByText('P10')).toBeInTheDocument();

    // Verify trigger mode labels
    expect(screen.getByText('Keyword (CONTAINS)')).toBeInTheDocument();
    expect(screen.getAllByText('Default Fallback').length).toBeGreaterThanOrEqual(1);

    // Verify keyword chips
    expect(screen.getByText('quote')).toBeInTheDocument();
    expect(screen.getByText('pricing')).toBeInTheDocument();
  });

  it('renders empty state when no rules exist', async () => {
    (api.autoReplies.list as any).mockResolvedValueOnce({
      success: true,
      rules: [],
      total: 0,
      page: 1,
      totalPages: 1,
    });

    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('empty-rules-state')).toBeInTheDocument();
      expect(screen.getByText('No automation rules configured')).toBeInTheDocument();
    });
  });

  it('filters rules by trigger type and search input', async () => {
    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('rules-table')).toBeInTheDocument();
    });

    const searchInput = screen.getByTestId('search-rules-input');
    fireEvent.change(searchInput, { target: { value: 'Quote' } });

    await waitFor(() => {
      expect(api.autoReplies.list).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'Quote' })
      );
    });

    const triggerSelect = screen.getByTestId('trigger-filter-select');
    fireEvent.change(triggerSelect, { target: { value: 'KEYWORD' } });

    await waitFor(() => {
      expect(api.autoReplies.list).toHaveBeenCalledWith(
        expect.objectContaining({ triggerType: 'KEYWORD' })
      );
    });
  });

  it('toggles rule enabled state with optimistic update', async () => {
    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('rule-toggle-rule_1')).toBeInTheDocument();
    });

    const toggleCheckbox = screen.getByTestId('rule-toggle-rule_1');
    expect(toggleCheckbox).toBeChecked();

    fireEvent.click(toggleCheckbox);

    await waitFor(() => {
      expect(api.autoReplies.toggle).toHaveBeenCalledWith('rule_1', false);
    });
  });

  it('opens rule editor modal, inputs keyword tags, and saves rule', async () => {
    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('create-rule-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('create-rule-btn'));

    expect(screen.getByTestId('rule-editor-modal')).toBeInTheDocument();

    const nameInput = screen.getByTestId('rule-name-input');
    fireEvent.change(nameInput, { target: { value: 'New Test Rule' } });

    const priorityInput = screen.getByTestId('rule-priority-input');
    fireEvent.change(priorityInput, { target: { value: '75' } });

    // Add a keyword tag
    const kwInput = screen.getByTestId('keyword-input');
    fireEvent.change(kwInput, { target: { value: 'support' } });
    fireEvent.click(screen.getByTestId('add-keyword-btn'));

    expect(screen.getByText('support')).toBeInTheDocument();

    // Switch to Actions tab and configure message
    fireEvent.click(screen.getByText('3. Automated Actions'));

    const msgTextarea = screen.getByTestId('action-reply-textarea');
    fireEvent.change(msgTextarea, { target: { value: 'Support team on the way.' } });

    // Save rule
    fireEvent.click(screen.getByTestId('save-rule-btn'));

    await waitFor(() => {
      expect(api.autoReplies.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'New Test Rule',
          priority: 75,
          keywords: ['support'],
          actions: expect.objectContaining({
            sendReply: expect.objectContaining({
              enabled: true,
              message: 'Support team on the way.',
            }),
          }),
        })
      );
    });
  });

  it('opens dry-run simulator modal, executes preview and displays winner diagnostic', async () => {
    const mockReport: SimulationReport = {
      timestamp: new Date().toISOString(),
      input: {
        messageText: 'I need a quote',
        classifiedIntent: 'INTERESTED',
        simulatedDate: new Date().toISOString(),
      },
      totalRulesEvaluated: 2,
      matchedRule: {
        ruleId: 'rule_1',
        ruleName: 'VIP Quote Auto-Responder',
        priority: 100,
        triggerType: 'KEYWORD',
        enabled: true,
        businessHoursPolicy: 'ALWAYS',
        matchResult: {
          matched: true,
          matchedKeyword: 'quote',
          businessHoursResult: {
            isWithinHours: true,
            localTimeStr: '12:00',
            dayOfWeek: 1,
            timezone: 'UTC',
          },
        },
        cooldownActive: false,
        wouldExecute: true,
        actionsPreview: {
          sendReply: 'Our sales director will reach out within 15 minutes.',
        },
      },
      ruleEvaluations: [
        {
          ruleId: 'rule_1',
          ruleName: 'VIP Quote Auto-Responder',
          priority: 100,
          triggerType: 'KEYWORD',
          enabled: true,
          businessHoursPolicy: 'ALWAYS',
          matchResult: {
            matched: true,
            matchedKeyword: 'quote',
            businessHoursResult: {
              isWithinHours: true,
              localTimeStr: '12:00',
              dayOfWeek: 1,
              timezone: 'UTC',
            },
          },
          cooldownActive: false,
          wouldExecute: true,
          actionsPreview: {
            sendReply: 'Our sales director will reach out within 15 minutes.',
          },
        },
      ],
    };

    (api.autoReplies.simulate as any).mockResolvedValueOnce({
      success: true,
      report: mockReport,
    });

    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('open-simulator-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('open-simulator-btn'));
    expect(screen.getByTestId('simulator-modal')).toBeInTheDocument();

    const simInput = screen.getByTestId('simulator-text-input');
    fireEvent.change(simInput, { target: { value: 'I need a quote' } });

    fireEvent.click(screen.getByTestId('run-simulator-btn'));

    await waitFor(() => {
      expect(api.autoReplies.simulate).toHaveBeenCalledWith({
        messageText: 'I need a quote',
      });
      expect(screen.getByTestId('simulator-results-panel')).toBeInTheDocument();
      expect(screen.getByText(/Winning Rule: VIP Quote Auto-Responder/)).toBeInTheDocument();
      expect(screen.getByText(/Our sales director will reach out within 15 minutes/)).toBeInTheDocument();
    });
  });

  it('refreshes rules on SSE autoreply event', async () => {
    render(<AutoRepliesView />);

    await waitFor(() => {
      expect(screen.getByTestId('rules-table')).toBeInTheDocument();
    });

    expect(api.autoReplies.list).toHaveBeenCalledTimes(1);

    // Trigger SSE event
    if (sseHandler) {
      sseHandler({ type: 'autoreply.rule_updated', data: { ruleId: 'rule_1' } });
    }

    await waitFor(() => {
      expect(api.autoReplies.list).toHaveBeenCalledTimes(2);
    });
  });
});
