import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OrdersView } from '../components/orders/OrdersView';
import { api } from '../api/client';
import type { Order } from '../types';

vi.mock('../api/client', () => ({
  api: {
    orders: {
      listOrders: vi.fn(),
      getOrder: vi.fn(),
      createOrder: vi.fn(),
      transitionStatus: vi.fn(),
      transitionPayment: vi.fn(),
      cancelOrder: vi.fn(),
      sendNotification: vi.fn(),
    },
    contacts: {
      createContact: vi.fn(),
      listContacts: vi.fn(),
    },
  },
}));

const mockOrders: Order[] = [
  {
    _id: 'ord-1',
    tenantId: 'tenant-123',
    orderNumber: 'ORD-2026-0001',
    contactId: {
      _id: 'c-1',
      tenantId: 'tenant-123',
      name: 'Rohan Mehra',
      phone: '+919876543210',
      stage: 'CUSTOMER',
      tags: ['VIP'],
      createdAt: '2026-10-15T10:00:00Z',
      updatedAt: '2026-10-15T10:00:00Z',
    },
    currency: 'INR',
    items: [
      { name: 'Wireless Headphones', sku: 'AUDIO-01', quantity: 2, unitPrice: 149900, total: 299800 },
    ],
    subtotal: 299800,
    discount: 20000,
    tax: 15000,
    shippingFee: 5000,
    total: 299800,
    status: 'PENDING',
    paymentStatus: 'PENDING',
    paymentMethod: 'UPI',
    source: 'WHATSAPP',
    createdAt: '2026-10-16T10:00:00Z',
    updatedAt: '2026-10-16T10:00:00Z',
  },
];

describe('OrdersView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (api.orders.listOrders as any).mockResolvedValue({
      success: true,
      orders: mockOrders,
    });
  });

  it('renders orders table with currency-formatted total and status badges', async () => {
    render(<OrdersView />);

    expect(screen.getByText('Loading commerce orders...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('ORD-2026-0001')).toBeInTheDocument();
      expect(screen.getByText('Rohan Mehra')).toBeInTheDocument();
      expect(screen.getByText(/1 item\(s\)/)).toBeInTheDocument();
      // Total 299800 minor units in INR = ₹2,998.00
      expect(screen.getByText(/2,998/)).toBeInTheDocument();
      expect(screen.getAllByText(/Pending/i).length).toBeGreaterThan(0);
      expect(screen.getByText('WHATSAPP')).toBeInTheDocument();
    });
  });

  it('filters orders by search query', async () => {
    render(<OrdersView />);

    await waitFor(() => {
      expect(screen.getByText('ORD-2026-0001')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/Search by order #, customer name/i);
    fireEvent.change(searchInput, { target: { value: 'ORD-9999' } });

    expect(screen.queryByText('Rohan Mehra')).not.toBeInTheDocument();
    expect(screen.getByText('No Orders Found')).toBeInTheDocument();
  });

  it('opens order drawer and executes lifecycle transitions', async () => {
    (api.orders.transitionStatus as any).mockResolvedValue({
      success: true,
      order: { ...mockOrders[0], status: 'CONFIRMED' },
    });
    (api.orders.transitionPayment as any).mockResolvedValue({
      success: true,
      order: { ...mockOrders[0], paymentStatus: 'PAID' },
    });

    render(<OrdersView />);

    await waitFor(() => {
      expect(screen.getByText('ORD-2026-0001')).toBeInTheDocument();
    });

    // Click Details button
    fireEvent.click(screen.getByRole('button', { name: /Details/i }));

    await waitFor(() => {
      expect(screen.getByText('Customer Information')).toBeInTheDocument();
      expect(screen.getByText('Wireless Headphones')).toBeInTheDocument();
      expect(screen.getByText('Move to CONFIRMED')).toBeInTheDocument();
      expect(screen.getByText('Mark as PAID')).toBeInTheDocument();
    });

    // Click Move to CONFIRMED
    fireEvent.click(screen.getByText('Move to CONFIRMED'));

    await waitFor(() => {
      expect(api.orders.transitionStatus).toHaveBeenCalledWith('ord-1', 'CONFIRMED', expect.any(String));
      expect(screen.getByText(/Order status transitioned to CONFIRMED/i)).toBeInTheDocument();
    });

    // Click Mark as PAID
    fireEvent.click(screen.getByText('Mark as PAID'));

    await waitFor(() => {
      expect(api.orders.transitionPayment).toHaveBeenCalledWith('ord-1', 'PAID', 'UPI', expect.any(String));
      expect(screen.getByText(/Payment status transitioned to PAID/i)).toBeInTheDocument();
    });
  });

  it('triggers WhatsApp order notification', async () => {
    (api.orders.sendNotification as any).mockResolvedValue({
      success: true,
      notification: { messageId: 'msg-notif-1' },
    });

    render(<OrdersView />);

    await waitFor(() => {
      expect(screen.getByText('ORD-2026-0001')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Details/i }));

    await waitFor(() => {
      expect(screen.getByText('Send WhatsApp Order Update')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Send WhatsApp Order Update'));

    await waitFor(() => {
      expect(api.orders.sendNotification).toHaveBeenCalledWith('ord-1', expect.any(Object));
      expect(screen.getByText(/WhatsApp order notification queued successfully/i)).toBeInTheDocument();
    });
  });

  it('creates a new multi-item order with contact lookup and monetary conversion', async () => {
    (api.contacts.createContact as any).mockResolvedValue({
      success: true,
      contact: { _id: 'c-new', phone: '919811223344', name: 'Priya Sharma' },
    });
    (api.orders.createOrder as any).mockResolvedValue({
      success: true,
      order: {
        _id: 'ord-new',
        orderNumber: 'ORD-2026-0002',
        status: 'PENDING',
        paymentStatus: 'PENDING',
        total: 49900,
        currency: 'INR',
      },
    });

    render(<OrdersView />);

    await waitFor(() => {
      expect(screen.getByText('ORD-2026-0001')).toBeInTheDocument();
    });

    // Click Create Order
    fireEvent.click(screen.getByRole('button', { name: /Create Order/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('+919876543210')).toBeInTheDocument();
    });

    const phoneInput = screen.getByPlaceholderText('+919876543210');
    fireEvent.change(phoneInput, { target: { value: '+919811223344' } });

    const nameInput = screen.getByPlaceholderText(/e\.g\. Rahul Sharma/i);
    fireEvent.change(nameInput, { target: { value: 'Priya Sharma' } });

    // Submit form
    const confirmBtn = screen.getByRole('button', { name: /Confirm & Create Order/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(api.contacts.createContact).toHaveBeenCalled();
      expect(api.orders.createOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          contactId: 'c-new',
          currency: 'INR',
          items: expect.arrayContaining([
            expect.objectContaining({
              name: 'Standard Product',
              quantity: 1,
              unitPrice: 49900, // Converted to minor units
            }),
          ]),
        })
      );
      expect(screen.getByText(/Order ORD-2026-0002 created successfully!/i)).toBeInTheDocument();
    });
  });
});
