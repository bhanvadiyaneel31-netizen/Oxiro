import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SegmentsView } from '../components/segments/SegmentsView';
import { api } from '../api/client';
import type { Segment } from '../types';

vi.mock('../api/client', () => ({
  api: {
    segments: {
      listSegments: vi.fn(),
      getSegment: vi.fn(),
      createSegment: vi.fn(),
      updateSegment: vi.fn(),
      deleteSegment: vi.fn(),
      previewSegment: vi.fn(),
      getContacts: vi.fn(),
    },
  },
}));

const mockSegments: Segment[] = [
  {
    _id: 'seg-1',
    tenantId: 'tenant-123',
    name: 'High Value Leads',
    description: 'Leads with marketing opt-in consent',
    type: 'DYNAMIC',
    matchType: 'ALL',
    conditions: [
      { field: 'stage', operator: 'equals', value: 'LEAD' },
      { field: 'marketingConsent', operator: 'equals', value: true },
    ],
    contactCount: 42,
    createdAt: '2026-10-15T10:00:00Z',
    updatedAt: '2026-10-15T10:00:00Z',
  },
  {
    _id: 'seg-2',
    tenantId: 'tenant-123',
    name: 'VIP Customers',
    description: 'Customers with closed sales',
    type: 'STATIC',
    matchType: 'ANY',
    conditions: [
      { field: 'stage', operator: 'equals', value: 'CUSTOMER' },
    ],
    contactCount: 15,
    createdAt: '2026-10-16T12:00:00Z',
    updatedAt: '2026-10-16T12:00:00Z',
  },
];

describe('SegmentsView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (api.segments.listSegments as any).mockResolvedValue({
      success: true,
      segments: mockSegments,
    });
  });

  it('renders segments list with criteria chips and counts', async () => {
    render(<SegmentsView />);

    expect(screen.getByText('Loading audience segments...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('High Value Leads')).toBeInTheDocument();
      expect(screen.getByText('VIP Customers')).toBeInTheDocument();
      expect(screen.getByText(/42 estimated/)).toBeInTheDocument();
      expect(screen.getByText(/15 estimated/)).toBeInTheDocument();
      expect(screen.getByText('DYNAMIC')).toBeInTheDocument();
      expect(screen.getByText('STATIC')).toBeInTheDocument();
    });
  });

  it('filters segments by search query', async () => {
    render(<SegmentsView />);

    await waitFor(() => {
      expect(screen.getByText('High Value Leads')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/Search segments by name or description/i);
    fireEvent.change(searchInput, { target: { value: 'VIP' } });

    expect(screen.getByText('VIP Customers')).toBeInTheDocument();
    expect(screen.queryByText('High Value Leads')).not.toBeInTheDocument();
  });

  it('opens preview drawer with live contact samples', async () => {
    (api.segments.previewSegment as any).mockResolvedValue({
      success: true,
      count: 42,
      matchCount: 42,
      sample: [
        {
          _id: 'c-1',
          name: 'Jane Doe',
          phone: '+15551234567',
          stage: 'LEAD',
          marketingConsent: true,
          optedOut: false,
        },
      ],
      sampleContacts: [
        {
          _id: 'c-1',
          name: 'Jane Doe',
          phone: '+15551234567',
          stage: 'LEAD',
          marketingConsent: true,
          optedOut: false,
        },
      ],
    });

    render(<SegmentsView />);

    await waitFor(() => {
      expect(screen.getByText('High Value Leads')).toBeInTheDocument();
    });

    const previewButtons = screen.getAllByRole('button', { name: /Preview/i });
    fireEvent.click(previewButtons[0]);

    await waitFor(() => {
      expect(api.segments.previewSegment).toHaveBeenCalledWith('seg-1', 20);
      expect(screen.getByText('Total Matching Contacts')).toBeInTheDocument();
      expect(screen.getByText('Jane Doe')).toBeInTheDocument();
      expect(screen.getByText('+15551234567')).toBeInTheDocument();
      expect(screen.getByText('Opted In')).toBeInTheDocument();
    });
  });

  it('creates a new segment using builder form', async () => {
    (api.segments.createSegment as any).mockResolvedValue({
      success: true,
      segment: {
        _id: 'seg-new',
        name: 'Churned Users',
        type: 'DYNAMIC',
        matchType: 'ALL',
        conditions: [{ field: 'stage', operator: 'equals', value: 'CHURNED' }],
        contactCount: 8,
      },
    });

    render(<SegmentsView />);

    await waitFor(() => {
      expect(screen.getByText('High Value Leads')).toBeInTheDocument();
    });

    // Click New Segment
    fireEvent.click(screen.getByRole('button', { name: /New Segment/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. High Value Opted-In Leads/i)).toBeInTheDocument();
    });

    const nameInput = screen.getByPlaceholderText(/e\.g\. High Value Opted-In Leads/i);
    fireEvent.change(nameInput, { target: { value: 'Churned Users' } });

    // Submit form
    const createBtn = screen.getByRole('button', { name: /Create Segment/i });
    fireEvent.click(createBtn);

    await waitFor(() => {
      expect(api.segments.createSegment).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Churned Users',
          type: 'DYNAMIC',
          matchType: 'ALL',
        })
      );
      expect(screen.getByText(/Segment "Churned Users" created successfully/i)).toBeInTheDocument();
    });
  });

  it('deletes a segment after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    (api.segments.deleteSegment as any).mockResolvedValue({ success: true });

    render(<SegmentsView />);

    await waitFor(() => {
      expect(screen.getByText('High Value Leads')).toBeInTheDocument();
    });

    const deleteButtons = screen.getAllByTitle('Delete segment');
    fireEvent.click(deleteButtons[0]);

    await waitFor(() => {
      expect(api.segments.deleteSegment).toHaveBeenCalledWith('seg-1');
      expect(screen.getByText(/Segment "High Value Leads" deleted/i)).toBeInTheDocument();
    });
  });
});
