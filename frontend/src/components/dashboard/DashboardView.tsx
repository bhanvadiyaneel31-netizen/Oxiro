import React, { useState, useEffect, useCallback } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { formatMoney, formatDate, formatPhone } from '../../utils/format';
import type { RevenueSummary, Order, Conversation, WhatsAppOnboardingStatus } from '../../types';
import type { NavigationModule } from '../layout/Sidebar';
import {
  TrendingUp,
  ShoppingBag,
  MessageSquare,
  Radio,
  RefreshCw,
  ArrowRight,
  Send,
  Users,
  Settings,
  AlertCircle,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import './DashboardView.css';

interface DashboardViewProps {
  onNavigate: (view: NavigationModule) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({ onNavigate }) => {
  const { user, tenant } = useAuth();
  const [preset, setPreset] = useState<'today' | 'last7days' | 'last30days'>('last30days');
  const [revenue, setRevenue] = useState<RevenueSummary | null>(null);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [activeConversations, setActiveConversations] = useState<Conversation[]>([]);
  const [channelStatus, setChannelStatus] = useState<WhatsAppOnboardingStatus | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboardData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [revRes, ordersRes, convRes, onboardingRes] = await Promise.allSettled([
        api.orders.getRevenueSummary({ preset }),
        api.orders.listOrders({ limit: 5 }),
        api.inbox.listConversations({ limit: 5, status: 'OPEN' }),
        api.onboarding.getStatus(),
      ]);

      if (revRes.status === 'fulfilled' && revRes.value?.summary) {
        setRevenue(revRes.value.summary);
      }
      if (ordersRes.status === 'fulfilled' && ordersRes.value?.orders) {
        setRecentOrders(ordersRes.value.orders);
      }
      if (convRes.status === 'fulfilled' && convRes.value?.conversations) {
        setActiveConversations(convRes.value.conversations);
      }
      if (onboardingRes.status === 'fulfilled' && onboardingRes.value?.data) {
        setChannelStatus(onboardingRes.value.data);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load dashboard metrics');
    } finally {
      setIsLoading(false);
    }
  }, [preset]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  const totalUnreadCount = activeConversations.reduce((acc, c) => acc + (c.unreadCount || 0), 0);

  return (
    <div className="dashboard-container" data-testid="dashboard-view">
      {/* Top Banner */}
      <div className="dashboard-header-row">
        <div>
          <h2 className="dashboard-greeting">
            Welcome back, <span className="greeting-highlight">{user?.displayName || 'Agent'}</span>
          </h2>
          <p className="dashboard-tenant-info">
            Workspace: <strong>{tenant?.name || 'Default Workspace'}</strong> ({user?.role || 'AGENT'} role)
          </p>
        </div>

        <div className="dashboard-controls">
          <div className="preset-selector" role="group" aria-label="Date Range Preset">
            <button
              type="button"
              className={`preset-btn ${preset === 'today' ? 'active' : ''}`}
              onClick={() => setPreset('today')}
              disabled={isLoading}
            >
              Today
            </button>
            <button
              type="button"
              className={`preset-btn ${preset === 'last7days' ? 'active' : ''}`}
              onClick={() => setPreset('last7days')}
              disabled={isLoading}
            >
              7 Days
            </button>
            <button
              type="button"
              className={`preset-btn ${preset === 'last30days' ? 'active' : ''}`}
              onClick={() => setPreset('last30days')}
              disabled={isLoading}
            >
              30 Days
            </button>
          </div>

          <button
            type="button"
            className="btn-refresh"
            onClick={fetchDashboardData}
            disabled={isLoading}
            title="Refresh dashboard authoritative data"
          >
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="dashboard-error-banner" role="alert">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button type="button" onClick={fetchDashboardData} className="btn-retry">
            Retry
          </button>
        </div>
      )}

      {/* 4 KPI Cards */}
      <div className="kpi-grid">
        {/* Total Revenue */}
        <div className="kpi-card" data-testid="kpi-revenue">
          <div className="kpi-card-header">
            <span className="kpi-label">Paid Revenue</span>
            <div className="kpi-icon-badge emerald">
              <TrendingUp size={18} />
            </div>
          </div>
          <div className="kpi-value">
            {formatMoney(revenue?.totalRevenueMinorUnits || 0, revenue?.currency || 'INR')}
          </div>
          <div className="kpi-subtext">
            <span>Net: {formatMoney(revenue?.netRevenueMinorUnits || 0, revenue?.currency || 'INR')}</span>
            <span className="bullet-sep">•</span>
            <span>AOV: {formatMoney(revenue?.averageOrderValueMinorUnits || 0, revenue?.currency || 'INR')}</span>
          </div>
        </div>

        {/* Orders Count */}
        <div className="kpi-card" data-testid="kpi-orders">
          <div className="kpi-card-header">
            <span className="kpi-label">Orders Processed</span>
            <div className="kpi-icon-badge indigo">
              <ShoppingBag size={18} />
            </div>
          </div>
          <div className="kpi-value">{revenue?.totalOrders ?? 0}</div>
          <div className="kpi-subtext">
            <span className="text-emerald">{revenue?.paidOrders ?? 0} Paid</span>
            <span className="bullet-sep">•</span>
            <span className="text-amber">{revenue?.pendingPaymentOrders ?? 0} Pending</span>
          </div>
        </div>

        {/* Active Conversations */}
        <div className="kpi-card" data-testid="kpi-conversations">
          <div className="kpi-card-header">
            <span className="kpi-label">Active Conversations</span>
            <div className="kpi-icon-badge sky">
              <MessageSquare size={18} />
            </div>
          </div>
          <div className="kpi-value">{activeConversations.length}</div>
          <div className="kpi-subtext">
            {totalUnreadCount > 0 ? (
              <span className="badge badge-warning">{totalUnreadCount} Unread Messages</span>
            ) : (
              <span className="text-muted">Inbox up to date</span>
            )}
          </div>
        </div>

        {/* WhatsApp Channel Health */}
        <div className="kpi-card" data-testid="kpi-channel">
          <div className="kpi-card-header">
            <span className="kpi-label">WhatsApp Channel</span>
            <div className="kpi-icon-badge emerald">
              <Radio size={18} />
            </div>
          </div>
          <div className="kpi-value channel-status-val">
            {channelStatus?.connected ? (
              <span className="status-online">
                <CheckCircle2 size={16} /> Connected
              </span>
            ) : (
              <span className="status-ready">
                <CheckCircle2 size={16} /> Ready (Replica Set)
              </span>
            )}
          </div>
          <div className="kpi-subtext">
            {channelStatus?.account?.wabaId ? (
              <span>WABA: {channelStatus.account.wabaId.slice(-6)}</span>
            ) : (
              <span>Cloud API Sandbox / Live Ready</span>
            )}
          </div>
        </div>
      </div>

      {/* Quick Launch Bar */}
      <div className="quick-actions-bar">
        <span className="quick-actions-title">Quick Actions:</span>
        <button
          type="button"
          className="quick-action-chip"
          onClick={() => onNavigate('inbox')}
          data-testid="quick-action-inbox"
        >
          <MessageSquare size={14} />
          <span>Open Team Inbox</span>
          <ArrowRight size={13} />
        </button>

        <button
          type="button"
          className="quick-action-chip"
          onClick={() => onNavigate('campaigns')}
          data-testid="quick-action-campaigns"
        >
          <Send size={14} />
          <span>New Broadcast Campaign</span>
          <ArrowRight size={13} />
        </button>

        <button
          type="button"
          className="quick-action-chip"
          onClick={() => onNavigate('contacts')}
          data-testid="quick-action-contacts"
        >
          <Users size={14} />
          <span>Manage Contacts</span>
          <ArrowRight size={13} />
        </button>

        <button
          type="button"
          className="quick-action-chip"
          onClick={() => onNavigate('orders')}
          data-testid="quick-action-orders"
        >
          <ShoppingBag size={14} />
          <span>View Commerce Orders</span>
          <ArrowRight size={13} />
        </button>

        {user?.role === 'ADMIN' && (
          <button
            type="button"
            className="quick-action-chip"
            onClick={() => onNavigate('settings')}
            data-testid="quick-action-settings"
          >
            <Settings size={14} />
            <span>Channel Onboarding</span>
            <ArrowRight size={13} />
          </button>
        )}
      </div>

      {/* Two Columns: Recent Orders & Active Conversations */}
      <div className="dashboard-grid-two">
        {/* Recent Orders */}
        <div className="dashboard-panel">
          <div className="panel-header">
            <div className="panel-title-group">
              <ShoppingBag size={16} className="text-indigo" />
              <h3 className="panel-title">Recent Commerce Orders</h3>
            </div>
            <button
              type="button"
              className="btn-panel-link"
              onClick={() => onNavigate('orders')}
            >
              View all orders <ArrowRight size={13} />
            </button>
          </div>

          <div className="panel-body">
            {recentOrders.length === 0 ? (
              <div className="panel-empty-state">
                <ShoppingBag size={32} className="text-muted" />
                <p>No orders placed yet in this workspace</p>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => onNavigate('orders')}
                >
                  Create First Order
                </button>
              </div>
            ) : (
              <div className="orders-table-wrapper">
                <table className="mini-table">
                  <thead>
                    <tr>
                      <th>Order #</th>
                      <th>Total</th>
                      <th>Status</th>
                      <th>Payment</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentOrders.map((ord) => (
                      <tr key={ord._id} className="mini-table-row">
                        <td className="font-mono text-emerald font-semibold">
                          {ord.orderNumber}
                        </td>
                        <td>{formatMoney(ord.total, ord.currency)}</td>
                        <td>
                          <span
                            className={`badge ${
                              ord.status === 'DELIVERED'
                                ? 'badge-success'
                                : ord.status === 'CANCELLED'
                                ? 'badge-danger'
                                : 'badge-neutral'
                            }`}
                          >
                            {ord.status}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              ord.paymentStatus === 'PAID'
                                ? 'badge-success'
                                : ord.paymentStatus === 'REFUNDED'
                                ? 'badge-danger'
                                : 'badge-warning'
                            }`}
                          >
                            {ord.paymentStatus}
                          </span>
                        </td>
                        <td className="text-muted text-xs">
                          {formatDate(ord.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Active Conversations */}
        <div className="dashboard-panel">
          <div className="panel-header">
            <div className="panel-title-group">
              <MessageSquare size={16} className="text-emerald" />
              <h3 className="panel-title">Active Conversations</h3>
            </div>
            <button
              type="button"
              className="btn-panel-link"
              onClick={() => onNavigate('inbox')}
            >
              Go to Inbox <ArrowRight size={13} />
            </button>
          </div>

          <div className="panel-body">
            {activeConversations.length === 0 ? (
              <div className="panel-empty-state">
                <MessageSquare size={32} className="text-muted" />
                <p>No open conversations waiting for response</p>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => onNavigate('inbox')}
                >
                  View Team Inbox
                </button>
              </div>
            ) : (
              <div className="conversation-mini-list">
                {activeConversations.map((conv) => (
                  <div
                    key={conv._id}
                    className="conv-mini-item"
                    onClick={() => onNavigate('inbox')}
                    role="button"
                    tabIndex={0}
                  >
                    <div className="conv-mini-avatar">
                      {conv.contactId?.name?.[0] || 'C'}
                    </div>
                    <div className="conv-mini-content">
                      <div className="conv-mini-top">
                        <span className="conv-mini-name">
                          {conv.contactId?.name || formatPhone(conv.contactId?.phone)}
                        </span>
                        <span className="conv-mini-time">
                          <Clock size={11} /> {formatDate(conv.updatedAt)}
                        </span>
                      </div>
                      <p className="conv-mini-snippet">
                        {conv.lastMessagePreview || 'New inbound WhatsApp conversation'}
                      </p>
                    </div>
                    {!!conv.unreadCount && conv.unreadCount > 0 && (
                      <span className="badge badge-warning">{conv.unreadCount}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
