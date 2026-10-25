import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ShoppingBag,
  Plus,
  Search,
  RefreshCw,
  Eye,
  CheckCircle2,
  Clock,
  Truck,
  Package,
  XCircle,
  AlertCircle,
  X,
  CreditCard,
  Send,
  User,
  ArrowRight,
  Trash2,
  Receipt,
} from 'lucide-react';
import { api } from '../../api/client';
import { formatMoney, formatDateTime, formatPhone } from '../../utils/format';
import type { Order, OrderStatus, PaymentStatus } from '../../types';
import './OrdersView.css';

const ORDER_STATUS_FLOW: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: [],
  CANCELLED: [],
};

const PAYMENT_STATUS_FLOW: Record<PaymentStatus, PaymentStatus[]> = {
  PENDING: ['PAID', 'FAILED'],
  PAID: ['REFUNDED'],
  FAILED: ['PENDING'],
  REFUNDED: [],
  PARTIALLY_PAID: ['PAID', 'REFUNDED'],
};

export const OrdersView: React.FC = () => {
  // Orders list state
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [paymentFilter, setPaymentFilter] = useState<string>('ALL');

  // Selected Order Drawer
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [transitioning, setTransitioning] = useState(false);
  const [notifying, setNotifying] = useState(false);

  // Create Order Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [paymentMethod, setPaymentMethod] = useState('UPI');
  const [notes, setNotes] = useState('');

  // Items in Create Modal (unitPrice entered as major decimal, converted to minor integer)
  const [items, setItems] = useState<
    Array<{ name: string; sku: string; quantity: number; unitPrice: number }>
  >([
    { name: 'Standard Product', sku: 'SKU-001', quantity: 1, unitPrice: 499 },
  ]);
  const [discountMajor, setDiscountMajor] = useState(0);
  const [taxMajor, setTaxMajor] = useState(0);
  const [shippingMajor, setShippingMajor] = useState(0);
  const [creating, setCreating] = useState(false);

  // Load orders from API
  const loadOrders = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const params: { status?: string; paymentStatus?: string; orderNumber?: string } = {};
      if (statusFilter !== 'ALL') params.status = statusFilter;
      if (paymentFilter !== 'ALL') params.paymentStatus = paymentFilter;

      const res = await api.orders.listOrders(params);
      if (res.success) {
        setOrders(res.orders || []);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch orders');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, paymentFilter]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  // Handle Order Status Transition
  const handleTransitionStatus = async (orderId: string, nextStatus: string) => {
    try {
      setTransitioning(true);
      setError(null);
      const res = await api.orders.transitionStatus(orderId, nextStatus, 'Updated via Oxiro Dashboard');
      if (res.success) {
        setActionSuccess(`Order status transitioned to ${nextStatus}.`);
        setSelectedOrder(res.order);
        await loadOrders();
      }
    } catch (err: any) {
      setError(err.message || 'Status transition failed');
    } finally {
      setTransitioning(false);
    }
  };

  // Handle Payment Status Transition
  const handleTransitionPayment = async (orderId: string, nextPaymentStatus: string) => {
    try {
      setTransitioning(true);
      setError(null);
      const res = await api.orders.transitionPayment(
        orderId,
        nextPaymentStatus,
        selectedOrder?.paymentMethod || 'UPI',
        'Updated via Oxiro Dashboard'
      );
      if (res.success) {
        setActionSuccess(`Payment status transitioned to ${nextPaymentStatus}.`);
        setSelectedOrder(res.order);
        await loadOrders();
      }
    } catch (err: any) {
      setError(err.message || 'Payment status transition failed');
    } finally {
      setTransitioning(false);
    }
  };

  // Handle WhatsApp Notification
  const handleSendNotification = async (orderId: string) => {
    try {
      setNotifying(true);
      setError(null);
      const res = await api.orders.sendNotification(orderId, {
        event: 'ORDER_UPDATE',
        whatsappNumberId: 'default',
      });
      if (res.success) {
        setActionSuccess('WhatsApp order notification queued successfully via outbound gateway!');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to dispatch order notification');
    } finally {
      setNotifying(false);
    }
  };

  // Create Order Submit
  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerPhone.trim() || items.length === 0) return;

    try {
      setCreating(true);
      setError(null);

      // Lookup or create contact first if needed
      let contactId = '';
      try {
        const cleanPhone = customerPhone.replace(/[^\d+]/g, '');
        const contactRes = await api.contacts.createContact({
          phone: cleanPhone,
          name: customerName.trim() || undefined,
          stage: 'CUSTOMER',
          marketingConsent: true,
          consentSource: 'ORDER_CREATION',
        });
        contactId = contactRes.contact._id;
      } catch (cErr: any) {
        // If contact already exists (409), find the contact
        const listRes = await api.contacts.listContacts({ search: customerPhone.replace(/[^\d]/g, '') });
        if (listRes.contacts && listRes.contacts.length > 0) {
          contactId = listRes.contacts[0]._id;
        } else {
          throw new Error('Could not resolve or create customer contact for this order');
        }
      }

      // Convert items: unitPrice and total to minor units (e.g. * 100)
      const minorUnitMultiplier = 100;
      const orderItems = items.map((it) => {
        const uPrice = Math.round(it.unitPrice * minorUnitMultiplier);
        return {
          name: it.name.trim(),
          sku: it.sku.trim() || undefined,
          quantity: it.quantity,
          unitPrice: uPrice,
          total: uPrice * it.quantity,
        };
      });

      const discountMinor = Math.round(discountMajor * minorUnitMultiplier);
      const taxMinor = Math.round(taxMajor * minorUnitMultiplier);
      const shippingMinor = Math.round(shippingMajor * minorUnitMultiplier);

      const res = await api.orders.createOrder({
        contactId,
        currency,
        items: orderItems,
        discount: discountMinor,
        tax: taxMinor,
        shippingFee: shippingMinor,
        paymentMethod,
        source: 'MANUAL',
        notes: notes.trim() || undefined,
      });

      if (res.success) {
        setActionSuccess(`Order ${res.order.orderNumber} created successfully!`);
        setShowCreateModal(false);
        resetCreateForm();
        await loadOrders();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to create order');
    } finally {
      setCreating(false);
    }
  };

  const resetCreateForm = () => {
    setCustomerPhone('');
    setCustomerName('');
    setCurrency('INR');
    setPaymentMethod('UPI');
    setNotes('');
    setItems([{ name: 'Standard Product', sku: 'SKU-001', quantity: 1, unitPrice: 499 }]);
    setDiscountMajor(0);
    setTaxMajor(0);
    setShippingMajor(0);
  };

  // Filtered orders
  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      const q = searchQuery.toLowerCase().trim();
      const numMatch = o.orderNumber?.toLowerCase().includes(q);
      const contactObj = typeof o.contactId === 'object' ? o.contactId : null;
      const nameMatch = contactObj?.name?.toLowerCase().includes(q);
      const phoneMatch = contactObj?.phone?.includes(q);
      return !q || numMatch || nameMatch || phoneMatch;
    });
  }, [orders, searchQuery]);

  // Helpers for status badges
  const renderOrderStatusBadge = (status: OrderStatus) => {
    switch (status) {
      case 'CONFIRMED':
        return <span className="badge badge-info"><CheckCircle2 size={12} /> Confirmed</span>;
      case 'PROCESSING':
        return <span className="badge badge-warning"><Package size={12} /> Processing</span>;
      case 'SHIPPED':
        return <span className="badge badge-primary"><Truck size={12} /> Shipped</span>;
      case 'DELIVERED':
        return <span className="badge badge-success"><CheckCircle2 size={12} /> Delivered</span>;
      case 'CANCELLED':
        return <span className="badge badge-danger"><XCircle size={12} /> Cancelled</span>;
      case 'PENDING':
      default:
        return <span className="badge badge-neutral"><Clock size={12} /> Pending</span>;
    }
  };

  const renderPaymentStatusBadge = (status: PaymentStatus) => {
    switch (status) {
      case 'PAID':
        return <span className="badge badge-success"><CheckCircle2 size={12} /> Paid</span>;
      case 'REFUNDED':
        return <span className="badge badge-danger"><XCircle size={12} /> Refunded</span>;
      case 'FAILED':
        return <span className="badge badge-danger"><XCircle size={12} /> Failed</span>;
      case 'PARTIALLY_PAID':
        return <span className="badge badge-warning"><Clock size={12} /> Partial</span>;
      case 'PENDING':
      default:
        return <span className="badge badge-neutral"><Clock size={12} /> Unpaid</span>;
    }
  };

  return (
    <div className="orders-container">
      {/* Notifications */}
      {actionSuccess && (
        <div className="alert-banner alert-success">
          <CheckCircle2 size={16} />
          <span>{actionSuccess}</span>
          <button className="alert-close" onClick={() => setActionSuccess(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="alert-banner alert-error">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button className="alert-close" onClick={() => setError(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header Bar */}
      <div className="orders-header">
        <div>
          <h1 className="orders-title">Orders & Commerce</h1>
          <p className="orders-subtitle">
            Manage multi-item customer orders, payment status lifecycles, and WhatsApp commerce notifications.
          </p>
        </div>
        <div className="orders-actions">
          <button className="btn btn-secondary" onClick={loadOrders} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={() => {
              resetCreateForm();
              setShowCreateModal(true);
            }}
          >
            <Plus size={16} />
            <span>Create Order</span>
          </button>
        </div>
      </div>

      {/* Filters Row */}
      <div className="orders-filters">
        <div className="search-box">
          <Search size={16} className="search-icon" />
          <input
            type="text"
            placeholder="Search by order #, customer name, or phone..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button className="search-clear" onClick={() => setSearchQuery('')}>
              <X size={14} />
            </button>
          )}
        </div>

        <div className="filter-group">
          <label>Order Status:</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="select-input"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="PROCESSING">Processing</option>
            <option value="SHIPPED">Shipped</option>
            <option value="DELIVERED">Delivered</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>

        <div className="filter-group">
          <label>Payment:</label>
          <select
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
            className="select-input"
          >
            <option value="ALL">All Payments</option>
            <option value="PENDING">Pending (Unpaid)</option>
            <option value="PAID">Paid</option>
            <option value="REFUNDED">Refunded</option>
            <option value="FAILED">Failed</option>
          </select>
        </div>
      </div>

      {/* Content Area */}
      {loading ? (
        <div className="orders-loading">
          <RefreshCw size={24} className="animate-spin" />
          <p>Loading commerce orders...</p>
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="orders-empty">
          <ShoppingBag size={48} className="empty-icon" />
          <h3>No Orders Found</h3>
          <p>
            {orders.length === 0
              ? 'No customer orders have been placed or created yet.'
              : 'No orders match your current filter criteria.'}
          </p>
          {orders.length === 0 && (
            <button className="btn btn-primary" onClick={() => setShowCreateModal(true)}>
              <Plus size={16} /> Create First Order
            </button>
          )}
        </div>
      ) : (
        <div className="orders-table-wrapper">
          <table className="orders-table">
            <thead>
              <tr>
                <th>Order Number</th>
                <th>Customer</th>
                <th>Items</th>
                <th>Total Amount</th>
                <th>Order Status</th>
                <th>Payment Status</th>
                <th>Source</th>
                <th>Date</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredOrders.map((order) => {
                const contact = typeof order.contactId === 'object' ? order.contactId : null;
                return (
                  <tr
                    key={order._id}
                    className="order-row"
                    onClick={() => setSelectedOrder(order)}
                  >
                    <td>
                      <span className="order-number-text">{order.orderNumber}</span>
                    </td>
                    <td>
                      <div className="customer-info">
                        <strong>{contact?.name || 'Customer'}</strong>
                        <span className="customer-phone">
                          {contact?.phone ? formatPhone(contact.phone) : '—'}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className="items-count-text">
                        {order.items?.length || 0} item(s)
                      </span>
                    </td>
                    <td>
                      <strong className="order-total-text">
                        {formatMoney(order.total, order.currency)}
                      </strong>
                    </td>
                    <td>{renderOrderStatusBadge(order.status)}</td>
                    <td>{renderPaymentStatusBadge(order.paymentStatus)}</td>
                    <td>
                      <span className="pill pill-source">{order.source}</span>
                    </td>
                    <td>
                      <span className="order-date-text">
                        {formatDateTime(order.createdAt)}
                      </span>
                    </td>
                    <td>
                      <button
                        className="btn btn-secondary btn-xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedOrder(order);
                        }}
                      >
                        <Eye size={13} /> Details
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Order Detail Drawer */}
      {selectedOrder && (
        <div className="drawer-overlay" onClick={() => setSelectedOrder(null)}>
          <div className="order-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <h2>{selectedOrder.orderNumber}</h2>
                <div className="drawer-meta-pills">
                  {renderOrderStatusBadge(selectedOrder.status)}
                  {renderPaymentStatusBadge(selectedOrder.paymentStatus)}
                  <span className="pill pill-source">{selectedOrder.source}</span>
                </div>
              </div>
              <button className="drawer-close-btn" onClick={() => setSelectedOrder(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="drawer-body">
              {/* Customer Info Card */}
              <div className="order-drawer-card">
                <div className="drawer-card-header">
                  <User size={15} />
                  <span>Customer Information</span>
                </div>
                <div className="customer-details-grid">
                  <div>
                    <span className="label">Name:</span>
                    <strong>
                      {typeof selectedOrder.contactId === 'object'
                        ? selectedOrder.contactId.name || 'Unnamed'
                        : 'Customer'}
                    </strong>
                  </div>
                  <div>
                    <span className="label">Phone:</span>
                    <span className="phone">
                      {typeof selectedOrder.contactId === 'object'
                        ? formatPhone(selectedOrder.contactId.phone)
                        : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="label">Payment Method:</span>
                    <span>{selectedOrder.paymentMethod || 'Not specified'}</span>
                  </div>
                  <div>
                    <span className="label">Placed On:</span>
                    <span>{formatDateTime(selectedOrder.createdAt)}</span>
                  </div>
                </div>
              </div>

              {/* Line Items */}
              <div className="order-drawer-card">
                <div className="drawer-card-header">
                  <Receipt size={15} />
                  <span>Line Items ({selectedOrder.items?.length || 0})</span>
                </div>
                <div className="line-items-list">
                  {selectedOrder.items?.map((item, i) => (
                    <div key={i} className="line-item-row">
                      <div className="item-meta">
                        <strong>{item.name}</strong>
                        {item.sku && <small className="item-sku">SKU: {item.sku}</small>}
                      </div>
                      <div className="item-math">
                        <span>
                          {formatMoney(item.unitPrice, selectedOrder.currency)} × {item.quantity}
                        </span>
                        <strong>{formatMoney(item.total, selectedOrder.currency)}</strong>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Financial Summary */}
                <div className="order-financial-breakdown">
                  <div className="breakdown-row">
                    <span>Subtotal:</span>
                    <span>{formatMoney(selectedOrder.subtotal, selectedOrder.currency)}</span>
                  </div>
                  {selectedOrder.discount > 0 && (
                    <div className="breakdown-row text-success">
                      <span>Discount:</span>
                      <span>-{formatMoney(selectedOrder.discount, selectedOrder.currency)}</span>
                    </div>
                  )}
                  {selectedOrder.tax > 0 && (
                    <div className="breakdown-row">
                      <span>Tax:</span>
                      <span>+{formatMoney(selectedOrder.tax, selectedOrder.currency)}</span>
                    </div>
                  )}
                  {selectedOrder.shippingFee > 0 && (
                    <div className="breakdown-row">
                      <span>Shipping Fee:</span>
                      <span>+{formatMoney(selectedOrder.shippingFee, selectedOrder.currency)}</span>
                    </div>
                  )}
                  <div className="breakdown-row grand-total">
                    <strong>Grand Total:</strong>
                    <strong>{formatMoney(selectedOrder.total, selectedOrder.currency)}</strong>
                  </div>
                </div>
              </div>

              {/* Lifecycle Actions */}
              <div className="order-drawer-card">
                <div className="drawer-card-header">
                  <ArrowRight size={15} />
                  <span>Order Lifecycle Transitions</span>
                </div>

                <div className="lifecycle-section">
                  <span className="lifecycle-label">Next Order Status:</span>
                  <div className="lifecycle-btn-group">
                    {ORDER_STATUS_FLOW[selectedOrder.status]?.length > 0 ? (
                      ORDER_STATUS_FLOW[selectedOrder.status].map((nextSt) => (
                        <button
                          key={nextSt}
                          className={`btn btn-sm ${
                            nextSt === 'CANCELLED' ? 'btn-danger-outline' : 'btn-primary'
                          }`}
                          onClick={() => handleTransitionStatus(selectedOrder._id, nextSt)}
                          disabled={transitioning}
                        >
                          {nextSt === 'CONFIRMED' && <CheckCircle2 size={13} />}
                          {nextSt === 'PROCESSING' && <Package size={13} />}
                          {nextSt === 'SHIPPED' && <Truck size={13} />}
                          {nextSt === 'DELIVERED' && <CheckCircle2 size={13} />}
                          {nextSt === 'CANCELLED' && <XCircle size={13} />}
                          <span>Move to {nextSt}</span>
                        </button>
                      ))
                    ) : (
                      <span className="terminal-state-text">
                        Order has reached terminal state ({selectedOrder.status}).
                      </span>
                    )}
                  </div>
                </div>

                <div className="lifecycle-section">
                  <span className="lifecycle-label">Payment Status:</span>
                  <div className="lifecycle-btn-group">
                    {PAYMENT_STATUS_FLOW[selectedOrder.paymentStatus]?.length > 0 ? (
                      PAYMENT_STATUS_FLOW[selectedOrder.paymentStatus].map((nextPay) => (
                        <button
                          key={nextPay}
                          className={`btn btn-sm ${
                            nextPay === 'PAID' ? 'btn-success' : 'btn-danger-outline'
                          }`}
                          onClick={() => handleTransitionPayment(selectedOrder._id, nextPay)}
                          disabled={transitioning}
                        >
                          <CreditCard size={13} />
                          <span>Mark as {nextPay}</span>
                        </button>
                      ))
                    ) : (
                      <span className="terminal-state-text">
                        Payment in final state ({selectedOrder.paymentStatus}).
                      </span>
                    )}
                  </div>
                </div>

                {/* WhatsApp Notification Trigger */}
                <div className="whatsapp-notify-bar">
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleSendNotification(selectedOrder._id)}
                    disabled={notifying}
                  >
                    <Send size={13} className={notifying ? 'animate-spin' : ''} />
                    <span>{notifying ? 'Sending...' : 'Send WhatsApp Order Update'}</span>
                  </button>
                  <small className="form-hint">
                    Routes through background outbound queue and checks 24h compliance window.
                  </small>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Order Modal */}
      {showCreateModal && (
        <div className="modal-overlay">
          <div className="order-create-modal">
            <div className="modal-header">
              <div className="modal-title-wrap">
                <h2>Create New Commerce Order</h2>
                <span className="modal-subtitle">
                  Build a multi-item customer order with server-validated monetary totals.
                </span>
              </div>
              <button className="modal-close-btn" onClick={() => setShowCreateModal(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateOrder} className="order-form-body">
              {/* Customer Row */}
              <div className="form-row">
                <div className="form-group flex-1">
                  <label>Customer Phone Number *</label>
                  <input
                    type="tel"
                    required
                    placeholder="+919876543210"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="text-input"
                  />
                </div>
                <div className="form-group flex-1">
                  <label>Customer Name (Optional)</label>
                  <input
                    type="text"
                    placeholder="e.g. Rahul Sharma"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="text-input"
                  />
                </div>
              </div>

              <div className="form-row">
                <div className="form-group flex-1">
                  <label>Currency</label>
                  <select
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="select-input"
                  >
                    <option value="INR">INR (₹)</option>
                    <option value="USD">USD ($)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="GBP">GBP (£)</option>
                  </select>
                </div>
                <div className="form-group flex-1">
                  <label>Payment Method</label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="select-input"
                  >
                    <option value="UPI">UPI</option>
                    <option value="CARD">Credit / Debit Card</option>
                    <option value="NET_BANKING">Net Banking</option>
                    <option value="CASH">Cash on Delivery</option>
                  </select>
                </div>
              </div>

              {/* Items Table Builder */}
              <div className="create-items-section">
                <div className="section-header">
                  <label>Order Line Items *</label>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() =>
                      setItems([
                        ...items,
                        { name: `Item ${items.length + 1}`, sku: '', quantity: 1, unitPrice: 199 },
                      ])
                    }
                  >
                    <Plus size={12} /> Add Item
                  </button>
                </div>

                <div className="items-inputs-list">
                  {items.map((item, idx) => (
                    <div key={idx} className="item-input-row">
                      <input
                        type="text"
                        required
                        placeholder="Item Name"
                        value={item.name}
                        onChange={(e) => {
                          const updated = [...items];
                          updated[idx].name = e.target.value;
                          setItems(updated);
                        }}
                        className="text-input item-name-field"
                      />
                      <input
                        type="text"
                        placeholder="SKU"
                        value={item.sku}
                        onChange={(e) => {
                          const updated = [...items];
                          updated[idx].sku = e.target.value;
                          setItems(updated);
                        }}
                        className="text-input item-sku-field"
                      />
                      <input
                        type="number"
                        min="1"
                        required
                        value={item.quantity}
                        onChange={(e) => {
                          const updated = [...items];
                          updated[idx].quantity = Math.max(1, parseInt(e.target.value, 10) || 1);
                          setItems(updated);
                        }}
                        className="text-input item-qty-field"
                        title="Quantity"
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        required
                        value={item.unitPrice}
                        onChange={(e) => {
                          const updated = [...items];
                          updated[idx].unitPrice = Math.max(0, parseFloat(e.target.value) || 0);
                          setItems(updated);
                        }}
                        className="text-input item-price-field"
                        title="Unit Price in standard currency"
                      />
                      {items.length > 1 && (
                        <button
                          type="button"
                          className="btn-icon-danger"
                          onClick={() => setItems(items.filter((_, i) => i !== idx))}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Adjustments: Discount, Tax, Shipping */}
              <div className="form-row">
                <div className="form-group flex-1">
                  <label>Discount ({currency})</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={discountMajor}
                    onChange={(e) => setDiscountMajor(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="text-input"
                  />
                </div>
                <div className="form-group flex-1">
                  <label>Tax ({currency})</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={taxMajor}
                    onChange={(e) => setTaxMajor(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="text-input"
                  />
                </div>
                <div className="form-group flex-1">
                  <label>Shipping Fee ({currency})</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={shippingMajor}
                    onChange={(e) => setShippingMajor(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="text-input"
                  />
                </div>
              </div>

              <div className="form-group">
                <label>Internal Order Notes</label>
                <textarea
                  rows={2}
                  placeholder="Special instructions, delivery landmark, etc."
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="textarea-input"
                />
              </div>

              {/* Modal Footer */}
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowCreateModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={creating || !customerPhone.trim() || items.length === 0}
                >
                  {creating ? 'Creating Order...' : 'Confirm & Create Order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
