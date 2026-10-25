import React, { useState, useEffect, useCallback, useRef } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { formatDate } from '../../utils/format';
import type {
  AnalyticsDateRangePreset,
  CampaignAnalyticsResponse,
  AudienceAnalyticsResponse,
  ResponseAnalyticsResponse,
} from '../../types';
import {
  Send,
  CheckCircle2,
  Eye,
  MessageSquare,
  AlertTriangle,
  Users,
  Filter,
  CheckSquare,
  RefreshCw,
  AlertCircle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  Calendar,
  Layers,
} from 'lucide-react';
import './ReportsView.css';

type ActiveTab = 'campaigns' | 'audience' | 'responses';

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string; border: string }> = {
  COMPLETED: { label: 'Completed', color: '#34d399', bg: 'rgba(16, 185, 129, 0.15)', border: 'rgba(16, 185, 129, 0.3)' },
  DISPATCHING: { label: 'Dispatching', color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.15)', border: 'rgba(14, 165, 233, 0.3)' },
  PAUSED: { label: 'Paused', color: '#fbbf24', bg: 'rgba(245, 158, 11, 0.15)', border: 'rgba(245, 158, 11, 0.3)' },
  CANCELLED: { label: 'Cancelled', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.15)', border: 'rgba(148, 163, 184, 0.3)' },
  FAILED: { label: 'Failed', color: '#f87171', bg: 'rgba(239, 68, 68, 0.15)', border: 'rgba(239, 68, 68, 0.3)' },
  SCHEDULED: { label: 'Scheduled', color: '#a78bfa', bg: 'rgba(139, 92, 246, 0.15)', border: 'rgba(139, 92, 246, 0.3)' },
  DEFAULT: { label: 'Active', color: '#cbd5e1', bg: 'rgba(255, 255, 255, 0.08)', border: 'rgba(255, 255, 255, 0.12)' },
};

export const ReportsView: React.FC = () => {
  const { tenant } = useAuth();
  const [activeTab, setActiveTab] = useState<ActiveTab>('campaigns');
  const [preset, setPreset] = useState<AnalyticsDateRangePreset>('last30days');
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [appliedCustomDates, setAppliedCustomDates] = useState<{ from?: string; to?: string }>({});

  // Table pagination and sorting
  const [page, setPage] = useState<number>(1);
  const [sortBy, setSortBy] = useState<string>('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // API Data States
  const [campaignData, setCampaignData] = useState<CampaignAnalyticsResponse['data'] | null>(null);
  const [audienceData, setAudienceData] = useState<AudienceAnalyticsResponse['data'] | null>(null);
  const [responseData, setResponseData] = useState<ResponseAnalyticsResponse['data'] | null>(null);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Stale request guard
  const requestIdRef = useRef<number>(0);

  const fetchAnalytics = useCallback(async () => {
    // If preset is 'custom' and no dates applied yet, wait for user input
    if (preset === 'custom' && (!appliedCustomDates.from || !appliedCustomDates.to)) {
      setIsLoading(false);
      return;
    }

    const currentRequestId = ++requestIdRef.current;
    setIsLoading(true);
    setError(null);

    const dateParams: { preset: AnalyticsDateRangePreset; from?: string; to?: string } = {
      preset,
      ...(preset === 'custom' && appliedCustomDates.from && appliedCustomDates.to
        ? { from: appliedCustomDates.from, to: appliedCustomDates.to }
        : {}),
    };

    try {
      if (activeTab === 'campaigns') {
        const res = await api.analytics.getCampaigns({
          ...dateParams,
          page,
          limit: 10,
          sortBy,
          sortOrder,
        });
        if (currentRequestId === requestIdRef.current) {
          setCampaignData(res.data);
        }
      } else if (activeTab === 'audience') {
        const res = await api.analytics.getAudience(dateParams);
        if (currentRequestId === requestIdRef.current) {
          setAudienceData(res.data);
        }
      } else if (activeTab === 'responses') {
        const res = await api.analytics.getResponses(dateParams);
        if (currentRequestId === requestIdRef.current) {
          setResponseData(res.data);
        }
      }
    } catch (err: any) {
      if (currentRequestId === requestIdRef.current) {
        setError(err?.message || 'Failed to load authoritative analytics reports');
      }
    } finally {
      if (currentRequestId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [activeTab, preset, appliedCustomDates, page, sortBy, sortOrder]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  const handlePresetChange = (newPreset: AnalyticsDateRangePreset) => {
    setPreset(newPreset);
    setPage(1);
  };

  const handleApplyCustomDates = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customFrom || !customTo) {
      setError("Please provide both 'From' and 'To' dates for custom range.");
      return;
    }
    if (new Date(customFrom) > new Date(customTo)) {
      setError("'From' date must be before or equal to 'To' date.");
      return;
    }
    setError(null);
    setAppliedCustomDates({ from: customFrom, to: customTo });
    setPage(1);
  };

  const handleSort = (field: string) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder('desc');
    }
    setPage(1);
  };

  const summary = campaignData?.summary;

  return (
    <div className="reports-container" data-testid="reports-view">
      {/* Header Row */}
      <div className="reports-header-row">
        <div>
          <h2 className="reports-greeting">
            <BarChart3 size={24} className="text-emerald" />
            <span>Reports & Analytics</span>
          </h2>
          <p className="reports-subtitle">
            Workspace: <strong>{tenant?.name || 'Default Workspace'}</strong> • Authoritative metrics calculated from MongoDB ledger
          </p>
        </div>

        {/* Date Controls */}
        <div className="reports-controls">
          <div className="preset-selector" role="group" aria-label="Date Range Preset">
            <button
              type="button"
              className={`preset-btn ${preset === 'today' ? 'active' : ''}`}
              onClick={() => handlePresetChange('today')}
              data-testid="preset-today"
            >
              Today
            </button>
            <button
              type="button"
              className={`preset-btn ${preset === 'last7days' ? 'active' : ''}`}
              onClick={() => handlePresetChange('last7days')}
              data-testid="preset-last7days"
            >
              7 Days
            </button>
            <button
              type="button"
              className={`preset-btn ${preset === 'last30days' ? 'active' : ''}`}
              onClick={() => handlePresetChange('last30days')}
              data-testid="preset-last30days"
            >
              30 Days
            </button>
            <button
              type="button"
              className={`preset-btn ${preset === 'custom' ? 'active' : ''}`}
              onClick={() => handlePresetChange('custom')}
              data-testid="preset-custom"
            >
              Custom
            </button>
          </div>

          {preset === 'custom' && (
            <form onSubmit={handleApplyCustomDates} className="custom-date-bar">
              <div className="date-input-group">
                <span className="date-input-label">From:</span>
                <input
                  type="date"
                  className="date-input"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </div>
              <div className="date-input-group">
                <span className="date-input-label">To:</span>
                <input
                  type="date"
                  className="date-input"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </div>
              <button type="submit" className="btn-apply-date">
                Apply
              </button>
            </form>
          )}

          <button
            type="button"
            className="btn-refresh"
            onClick={fetchAnalytics}
            disabled={isLoading}
            title="Refresh authoritative metrics"
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="reports-error-banner" role="alert" data-testid="reports-error">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button type="button" onClick={fetchAnalytics} className="btn-retry">
            Retry
          </button>
        </div>
      )}

      {/* Tab Navigation */}
      <div className="reports-tab-nav" role="tablist">
        <button
          type="button"
          className={`tab-btn ${activeTab === 'campaigns' ? 'active' : ''}`}
          onClick={() => { setActiveTab('campaigns'); setPage(1); }}
          data-testid="tab-campaigns"
        >
          <Send size={16} />
          <span>Campaigns & Funnel</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'audience' ? 'active' : ''}`}
          onClick={() => setActiveTab('audience')}
          data-testid="tab-audience"
        >
          <Users size={16} />
          <span>Audience & Contacts</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'responses' ? 'active' : ''}`}
          onClick={() => setActiveTab('responses')}
          data-testid="tab-responses"
        >
          <MessageSquare size={16} />
          <span>Responses & Tasks</span>
        </button>
      </div>

      {/* Loading Indicator */}
      {isLoading && (
        <div className="state-container" data-testid="reports-loading">
          <RefreshCw size={28} className="animate-spin text-emerald" />
          <span>Loading authoritative analytics...</span>
        </div>
      )}

      {/* TAB 1: CAMPAIGNS & FUNNEL */}
      {!isLoading && activeTab === 'campaigns' && summary && (
        <>
          {/* Top KPI Grid */}
          <div className="kpi-grid">
            <div className="kpi-card" data-testid="kpi-total-campaigns">
              <div className="kpi-card-header">
                <span className="kpi-label">Campaigns Run</span>
                <div className="kpi-icon-badge emerald">
                  <Send size={16} />
                </div>
              </div>
              <div className="kpi-value">{summary.totalCampaigns}</div>
              <div className="kpi-subtext">
                <span>{summary.targeted.toLocaleString()} total targeted</span>
              </div>
            </div>

            <div className="kpi-card" data-testid="kpi-sent">
              <div className="kpi-card-header">
                <span className="kpi-label">Messages Sent</span>
                <div className="kpi-icon-badge sky">
                  <Send size={16} />
                </div>
              </div>
              <div className="kpi-value">{summary.sent.toLocaleString()}</div>
              <div className="kpi-subtext">
                <span className="text-emerald">{summary.deliveryRate}% delivery rate</span>
              </div>
            </div>

            <div className="kpi-card" data-testid="kpi-delivered">
              <div className="kpi-card-header">
                <span className="kpi-label">Delivered</span>
                <div className="kpi-icon-badge indigo">
                  <CheckCircle2 size={16} />
                </div>
              </div>
              <div className="kpi-value">{summary.delivered.toLocaleString()}</div>
              <div className="kpi-subtext">
                <span className="text-indigo">{summary.readRate}% open rate</span>
              </div>
            </div>

            <div className="kpi-card" data-testid="kpi-read">
              <div className="kpi-card-header">
                <span className="kpi-label">Read Receipts</span>
                <div className="kpi-icon-badge indigo">
                  <Eye size={16} />
                </div>
              </div>
              <div className="kpi-value">{summary.read.toLocaleString()}</div>
              <div className="kpi-subtext">
                <span>{summary.replyRate}% replied</span>
              </div>
            </div>

            <div className="kpi-card" data-testid="kpi-replied">
              <div className="kpi-card-header">
                <span className="kpi-label">Replies Received</span>
                <div className="kpi-icon-badge emerald">
                  <MessageSquare size={16} />
                </div>
              </div>
              <div className="kpi-value">{summary.replied.toLocaleString()}</div>
              <div className="kpi-subtext">
                <span className="text-pink">Direct engagement</span>
              </div>
            </div>

            <div className="kpi-card" data-testid="kpi-failed">
              <div className="kpi-card-header">
                <span className="kpi-label">Failed</span>
                <div className="kpi-icon-badge danger">
                  <AlertTriangle size={16} />
                </div>
              </div>
              <div className="kpi-value text-danger">{summary.failed.toLocaleString()}</div>
              <div className="kpi-subtext">
                <span>{summary.failureRate}% failure rate</span>
              </div>
            </div>
          </div>

          {/* Funnel Visualizer */}
          <div className="funnel-card">
            <div className="card-title-row">
              <h4 className="card-title">
                <Layers size={18} className="text-emerald" />
                <span>Conversion Funnel Analysis</span>
              </h4>
              <span className="card-badge">Delivered Denominator Standard</span>
            </div>
            <div className="funnel-step-list">
              <div className="funnel-step">
                <div className="funnel-step-header">
                  <span className="funnel-step-title">1. Targeted Audience</span>
                  <span className="funnel-step-val">{summary.targeted.toLocaleString()}</span>
                </div>
                <div className="funnel-bar-bg">
                  <div className="funnel-bar-fill targeted" style={{ width: '100%' }} />
                </div>
              </div>

              <div className="funnel-step">
                <div className="funnel-step-header">
                  <span className="funnel-step-title">2. Messages Sent ({summary.targeted > 0 ? Math.round((summary.sent / summary.targeted) * 100) : 0}%)</span>
                  <span className="funnel-step-val">{summary.sent.toLocaleString()}</span>
                </div>
                <div className="funnel-bar-bg">
                  <div
                    className="funnel-bar-fill sent"
                    style={{ width: `${summary.targeted > 0 ? (summary.sent / summary.targeted) * 100 : 0}%` }}
                  />
                </div>
              </div>

              <div className="funnel-step">
                <div className="funnel-step-header">
                  <span className="funnel-step-title">3. Delivered to Handset ({summary.deliveryRate}%)</span>
                  <span className="funnel-step-val">{summary.delivered.toLocaleString()}</span>
                </div>
                <div className="funnel-bar-bg">
                  <div
                    className="funnel-bar-fill delivered"
                    style={{ width: `${summary.sent > 0 ? (summary.delivered / summary.sent) * 100 : 0}%` }}
                  />
                </div>
              </div>

              <div className="funnel-step">
                <div className="funnel-step-header">
                  <span className="funnel-step-title">4. Read Receipts ({summary.readRate}%)</span>
                  <span className="funnel-step-val">{summary.read.toLocaleString()}</span>
                </div>
                <div className="funnel-bar-bg">
                  <div
                    className="funnel-bar-fill read"
                    style={{ width: `${summary.delivered > 0 ? (summary.read / summary.delivered) * 100 : 0}%` }}
                  />
                </div>
              </div>

              <div className="funnel-step">
                <div className="funnel-step-header">
                  <span className="funnel-step-title">5. Replied ({summary.replyRate}%)</span>
                  <span className="funnel-step-val">{summary.replied.toLocaleString()}</span>
                </div>
                <div className="funnel-bar-bg">
                  <div
                    className="funnel-bar-fill replied"
                    style={{ width: `${summary.delivered > 0 ? (summary.replied / summary.delivered) * 100 : 0}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Campaign Comparison Table */}
          <div className="comparison-section">
            <div className="card-title-row">
              <h4 className="card-title">
                <Calendar size={18} className="text-sky" />
                <span>Campaign Comparison Cohort</span>
              </h4>
              <span className="card-badge">
                Showing {campaignData.campaigns.length} of {campaignData.pagination.total} campaigns
              </span>
            </div>

            {campaignData.campaigns.length === 0 ? (
              <div className="state-container" data-testid="reports-empty">
                <Send size={32} className="text-muted" />
                <span className="empty-title">No campaigns found</span>
                <span className="empty-desc">
                  No active or completed campaigns match the selected date range. Run a broadcast campaign to view performance metrics.
                </span>
              </div>
            ) : (
              <>
                <div className="table-responsive">
                  <table className="analytics-table" data-testid="campaign-comparison-table">
                    <thead>
                      <tr>
                        <th onClick={() => handleSort('name')}>
                          <span className="th-content">
                            Campaign Name <ArrowUpDown size={12} />
                          </span>
                        </th>
                        <th>Status</th>
                        <th onClick={() => handleSort('createdAt')}>
                          <span className="th-content">
                            Created <ArrowUpDown size={12} />
                          </span>
                        </th>
                        <th>Template</th>
                        <th onClick={() => handleSort('targeted')}>
                          <span className="th-content">
                            Targeted <ArrowUpDown size={12} />
                          </span>
                        </th>
                        <th onClick={() => handleSort('sent')}>
                          <span className="th-content">
                            Sent <ArrowUpDown size={12} />
                          </span>
                        </th>
                        <th onClick={() => handleSort('delivered')}>
                          <span className="th-content">
                            Delivered <ArrowUpDown size={12} />
                          </span>
                        </th>
                        <th>Read</th>
                        <th>Replied</th>
                        <th>Delivery %</th>
                        <th>Read %</th>
                        <th>Reply %</th>
                        <th>Failure %</th>
                      </tr>
                    </thead>
                    <tbody>
                      {campaignData.campaigns.map((camp) => {
                        const statusCfg = STATUS_CONFIG[camp.status] || STATUS_CONFIG.DEFAULT;
                        return (
                          <tr key={camp.id} data-testid={`campaign-row-${camp.id}`}>
                            <td>
                              <span className="camp-cell-name">{camp.name}</span>
                            </td>
                            <td>
                              <span
                                className="status-pill"
                                style={{
                                  color: statusCfg.color,
                                  backgroundColor: statusCfg.bg,
                                  borderColor: statusCfg.border,
                                }}
                              >
                                {statusCfg.label}
                              </span>
                            </td>
                            <td>
                              <span className="camp-cell-date">{formatDate(camp.createdAt)}</span>
                            </td>
                            <td>
                              <span>{camp.templateName || 'Custom'}</span>
                            </td>
                            <td>{camp.targeted.toLocaleString()}</td>
                            <td>{camp.sent.toLocaleString()}</td>
                            <td className="text-sky">{camp.delivered.toLocaleString()}</td>
                            <td className="text-indigo">{camp.read.toLocaleString()}</td>
                            <td className="text-emerald">{camp.replied.toLocaleString()}</td>
                            <td className="text-emerald font-semibold">{camp.deliveryRate}%</td>
                            <td className="text-indigo font-semibold">{camp.readRate}%</td>
                            <td className="text-pink font-semibold">{camp.replyRate}%</td>
                            <td className={camp.failureRate > 0 ? 'text-danger' : 'text-muted'}>
                              {camp.failureRate}%
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Controls */}
                <div className="pagination-row">
                  <span>
                    Page {campaignData.pagination.page} of {campaignData.pagination.totalPages}
                  </span>
                  <div className="pagination-controls">
                    <button
                      type="button"
                      className="btn-page"
                      disabled={campaignData.pagination.page <= 1 || isLoading}
                      onClick={() => setPage(campaignData.pagination.page - 1)}
                      data-testid="btn-prev-page"
                    >
                      <ChevronLeft size={14} /> Previous
                    </button>
                    <button
                      type="button"
                      className="btn-page"
                      disabled={
                        campaignData.pagination.page >= campaignData.pagination.totalPages || isLoading
                      }
                      onClick={() => setPage(campaignData.pagination.page + 1)}
                      data-testid="btn-next-page"
                    >
                      Next <ChevronRight size={14} />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* TAB 2: AUDIENCE & CONTACTS */}
      {!isLoading && activeTab === 'audience' && audienceData && (
        <div className="analytics-two-col">
          <div className="detail-card">
            <div className="card-title-row">
              <h4 className="card-title">
                <Users size={18} className="text-emerald" />
                <span>Contact Growth & Compliance</span>
              </h4>
              <span className="card-badge">Total: {audienceData.totalContacts.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">New Contacts Created in Period:</span>
              <span className="dist-count text-emerald">+{audienceData.newContactsInPeriod.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Active (Non-Opted-Out):</span>
              <span className="dist-count text-sky">{audienceData.compliance.nonOptedOut.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Opted Out (STOP received):</span>
              <span className="dist-count text-danger">{audienceData.compliance.optedOut.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Marketing Consent Explicitly Recorded:</span>
              <span className="dist-count text-emerald">{audienceData.compliance.marketingConsentGiven.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Transactional Only (No Marketing Consent):</span>
              <span className="dist-count text-muted">{audienceData.compliance.marketingConsentNotRecorded.toLocaleString()}</span>
            </div>
          </div>

          <div className="detail-card">
            <div className="card-title-row">
              <h4 className="card-title">
                <Filter size={18} className="text-indigo" />
                <span>CRM Lifecycle Stage Distribution</span>
              </h4>
            </div>

            {Object.entries(audienceData.stageDistribution).map(([stage, count]) => (
              <div key={stage} className="dist-row">
                <span className="dist-label">{stage.replace('_', ' ')}:</span>
                <span className="dist-count">{count.toLocaleString()}</span>
              </div>
            ))}
          </div>

          <div className="detail-card" style={{ gridColumn: '1 / -1' }}>
            <div className="card-title-row">
              <h4 className="card-title">
                <Filter size={18} className="text-sky" />
                <span>Active Audience Segments</span>
              </h4>
              <span className="card-badge">{audienceData.segments.length} Segments</span>
            </div>

            {audienceData.segments.length === 0 ? (
              <span className="text-muted" style={{ fontSize: '0.85rem' }}>
                No active audience segments defined. Create dynamic segments to personalize broadcasts.
              </span>
            ) : (
              audienceData.segments.map((seg) => (
                <div key={seg.id} className="dist-row">
                  <span className="dist-label">
                    <strong>{seg.name}</strong> ({seg.type})
                  </span>
                  <span className="dist-count text-sky">{seg.contactCount.toLocaleString()} contacts</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 3: RESPONSES & TASKS */}
      {!isLoading && activeTab === 'responses' && responseData && (
        <div className="analytics-two-col">
          <div className="detail-card">
            <div className="card-title-row">
              <h4 className="card-title">
                <MessageSquare size={18} className="text-emerald" />
                <span>Inbound Response Attribution</span>
              </h4>
              <span className="card-badge">Total: {responseData.responses.total.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Attributed to Broadcast Campaigns:</span>
              <span className="dist-count text-emerald">
                {responseData.responses.attributedToCampaigns.toLocaleString()} (
                {responseData.responses.total > 0
                  ? Math.round((responseData.responses.attributedToCampaigns / responseData.responses.total) * 100)
                  : 0}
                %)
              </span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Organic (Customer-Initiated):</span>
              <span className="dist-count text-sky">
                {responseData.responses.organic.toLocaleString()} (
                {responseData.responses.total > 0
                  ? Math.round((responseData.responses.organic / responseData.responses.total) * 100)
                  : 0}
                %)
              </span>
            </div>

            <div style={{ marginTop: '0.75rem', fontWeight: 600, fontSize: '0.85rem', color: '#94a3b8' }}>
              Detected Intent Breakdown:
            </div>
            {Object.entries(responseData.responses.byIntent).map(([intent, count]) => (
              <div key={intent} className="dist-row">
                <span className="dist-label">{intent}:</span>
                <span className="dist-count">{count.toLocaleString()}</span>
              </div>
            ))}
          </div>

          <div className="detail-card">
            <div className="card-title-row">
              <h4 className="card-title">
                <CheckSquare size={18} className="text-indigo" />
                <span>Follow-Up Task Resolution</span>
              </h4>
              <span className="card-badge">
                Completion Rate: {responseData.followUps.completionRate}%
              </span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Tasks Created in Period:</span>
              <span className="dist-count">{responseData.followUps.totalCreatedInPeriod.toLocaleString()}</span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Completed:</span>
              <span className="dist-count text-emerald">
                {(responseData.followUps.byStatus['COMPLETED'] || 0).toLocaleString()}
              </span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Pending / In Progress:</span>
              <span className="dist-count text-sky">
                {(
                  (responseData.followUps.byStatus['PENDING'] || 0) +
                  (responseData.followUps.byStatus['IN_PROGRESS'] || 0)
                ).toLocaleString()}
              </span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Overdue Tasks:</span>
              <span className="dist-count text-danger">
                {responseData.followUps.overdueTasks.toLocaleString()}
              </span>
            </div>

            <div className="dist-row">
              <span className="dist-label">Cancelled:</span>
              <span className="dist-count text-muted">
                {(responseData.followUps.byStatus['CANCELLED'] || 0).toLocaleString()}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
