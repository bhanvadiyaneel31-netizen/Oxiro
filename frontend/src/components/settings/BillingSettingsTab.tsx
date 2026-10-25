import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CreditCard,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Clock,
  Users,
  Send,
  ArrowUpRight,
  FileText,
  RefreshCw,
  X,
  ShieldCheck,
  Check,
  HelpCircle,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type {
  BillingOverview,
  PlanConfig,
  Invoice,
  QuotaMetric,
} from '../../types';
import './BillingSettingsTab.css';

export const BillingSettingsTab: React.FC = () => {
  const { user } = useAuth();
  const isMountedRef = useRef(true);

  // Core data states
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [plans, setPlans] = useState<PlanConfig[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [invoiceTotal, setInvoiceTotal] = useState<number>(0);
  const [invoicePage, setInvoicePage] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Upgrade inquiry modal state
  const [selectedPlanForInquiry, setSelectedPlanForInquiry] = useState<PlanConfig | null>(null);
  const [inquiryEmail, setInquiryEmail] = useState<string>('');
  const [inquiryCompany, setInquiryCompany] = useState<string>('');
  const [inquiryPhone, setInquiryPhone] = useState<string>('');
  const [inquiryNotes, setInquiryNotes] = useState<string>('');
  const [submittingInquiry, setSubmittingInquiry] = useState<boolean>(false);
  const [inquirySuccessMsg, setInquirySuccessMsg] = useState<string | null>(null);
  const [inquiryErrorMsg, setInquiryErrorMsg] = useState<string | null>(null);

  // Track component mount status
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Pre-fill user email when opening modal
  useEffect(() => {
    if (user?.email) {
      setInquiryEmail(user.email);
    }
  }, [user]);

  // Load all billing data
  const loadBillingData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      const [overviewRes, plansRes, invoicesRes] = await Promise.all([
        api.billing.getOverview(),
        api.billing.getPlans(),
        api.billing.getInvoices({ page: invoicePage, limit: 10 }),
      ]);

      if (!isMountedRef.current) return;

      if (overviewRes && overviewRes.data) {
        setOverview(overviewRes.data);
      }
      if (plansRes && plansRes.data) {
        setPlans(plansRes.data);
      }
      if (invoicesRes && invoicesRes.data) {
        setInvoices(invoicesRes.data);
        setInvoiceTotal(invoicesRes.meta?.total || 0);
      }
    } catch (err: any) {
      if (!isMountedRef.current) return;
      setError(err?.message || 'Failed to load billing and subscription information.');
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, [invoicePage]);

  useEffect(() => {
    loadBillingData();
  }, [loadBillingData]);

  // Format currency minor units (e.g. 4900 -> $49.00)
  const formatPrice = (minorUnits?: number, currency: string = 'USD') => {
    if (typeof minorUnits !== 'number') return 'Contact Sales';
    if (minorUnits === 0) return 'Free';
    const amount = (minorUnits / 100).toFixed(2);
    return `${currency} $${amount}`;
  };

  // Submit upgrade inquiry
  const handleSubmitInquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlanForInquiry) return;

    try {
      setSubmittingInquiry(true);
      setInquiryErrorMsg(null);
      setInquirySuccessMsg(null);

      const res = await api.billing.submitUpgradeInquiry({
        requestedPlanId: selectedPlanForInquiry.id,
        contactEmail: inquiryEmail.trim(),
        companyName: inquiryCompany.trim() || undefined,
        contactPhone: inquiryPhone.trim() || undefined,
        notes: inquiryNotes.trim() || undefined,
      });

      if (res && res.data) {
        setInquirySuccessMsg(res.data.message);
        setTimeout(() => {
          if (isMountedRef.current) {
            setSelectedPlanForInquiry(null);
            setInquirySuccessMsg(null);
            setInquiryNotes('');
          }
        }, 3000);
      }
    } catch (err: any) {
      setInquiryErrorMsg(err?.message || 'Failed to submit inquiry. Please try again.');
    } finally {
      if (isMountedRef.current) {
        setSubmittingInquiry(false);
      }
    }
  };

  if (loading && !overview) {
    return (
      <div className="tab-pane billing-tab-pane">
        <div className="card-loading billing-loading">
          <RefreshCw size={28} className="animate-spin text-emerald" />
          <p>Loading subscription ledger and usage metrics...</p>
        </div>
      </div>
    );
  }

  const currentPlan = overview?.plan;
  const subscription = overview?.subscription;
  const usage = overview?.usage;
  const trial = overview?.trial;

  return (
    <div className="tab-pane billing-tab-pane">
      {/* Top Error Alert */}
      {error && (
        <div className="billing-alert-banner alert-error">
          <AlertCircle size={18} />
          <div className="alert-content">
            <strong>Error loading billing information</strong>
            <p>{error}</p>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={loadBillingData}>
            <RefreshCw size={14} />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Subscription Status Hero Card */}
      <div className="billing-hero-card">
        <div className="hero-left">
          <div className="plan-badge-row">
            <span className="current-plan-name">{currentPlan?.name || 'Standard Workspace'}</span>
            {subscription && (
              <span className={`status-pill status-${subscription.status.toLowerCase()}`}>
                {subscription.status}
              </span>
            )}
            {currentPlan?.badge && (
              <span className="plan-tier-badge">{currentPlan.badge}</span>
            )}
          </div>
          <p className="plan-description">
            {currentPlan?.description || 'WhatsApp engagement platform.'}
          </p>

          <div className="subscription-meta-row">
            {trial?.isTrial && trial.daysRemaining !== null && (
              <div className="meta-item trial-countdown">
                <Clock size={15} />
                <span>
                  <strong>{trial.daysRemaining} days</strong> remaining in trial
                  {trial.trialEndsAt && ` (ends ${new Date(trial.trialEndsAt).toLocaleDateString()})`}
                </span>
              </div>
            )}
            {subscription?.status === 'EXPIRED' && (
              <div className="meta-item trial-expired-warning">
                <AlertTriangle size={15} />
                <span>Trial period has concluded. Operations remain active without hard quota blocks.</span>
              </div>
            )}
            <div className="meta-item">
              <ShieldCheck size={15} />
              <span>Provider-Independent Ledger (Authoritative)</span>
            </div>
          </div>
        </div>

        <div className="hero-right">
          <button
            className="btn btn-secondary btn-sm"
            onClick={loadBillingData}
            title="Refresh usage and billing metrics"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Usage & Quota Section */}
      <div className="billing-section">
        <div className="section-header">
          <div>
            <h3 className="section-title">Tenant Usage & Quotas</h3>
            <p className="section-subtitle">
              Live consumption metrics calculated across your team, audience, and campaign dispatches.
            </p>
          </div>
          <span className="unmetered-note">
            <HelpCircle size={14} />
            <span>Informational monitoring only — no operations blocked in this phase</span>
          </span>
        </div>

        <div className="usage-grid">
          {/* Card 1: Audience Contacts */}
          <UsageCard
            title="Contacts in Audience"
            icon={<Users size={18} />}
            metric={usage?.contacts}
            unit="contacts"
          />

          {/* Card 2: Active Team Seats */}
          <UsageCard
            title="Active Team Seats"
            icon={<ShieldCheck size={18} />}
            metric={usage?.activeSeats}
            unit="seats"
          />

          {/* Card 3: Monthly Campaign Messages */}
          <UsageCard
            title="Campaign Messages (UTC Month)"
            icon={<Send size={18} />}
            metric={usage?.monthlyCampaignMessages}
            unit="messages"
            subtitle={
              usage?.period
                ? `${new Date(usage.period.start).toLocaleDateString(undefined, { month: 'short' })} 1 - End of month`
                : undefined
            }
          />
        </div>
      </div>

      {/* Available Plans Catalog */}
      <div className="billing-section">
        <div className="section-header">
          <div>
            <h3 className="section-title">Available Subscription Plans</h3>
            <p className="section-subtitle">
              Compare feature entitlements and submit an inquiry to scale your workspace capacity.
            </p>
          </div>
        </div>

        <div className="plans-grid">
          {plans.map((p) => {
            const isCurrent = subscription?.planId === p.id;
            return (
              <div
                key={p.id}
                className={`plan-card ${isCurrent ? 'active-plan-card' : ''}`}
              >
                {isCurrent && <div className="current-badge-ribbon">Current Plan</div>}
                <div className="plan-header">
                  <div className="plan-name-wrap">
                    <h4>{p.name}</h4>
                    {p.badge && <span className="tier-pill">{p.badge}</span>}
                  </div>
                  <p className="plan-desc">{p.description}</p>
                </div>

                <div className="plan-pricing-box">
                  {p.isTrial ? (
                    <div className="pricing-value">
                      <span className="amount">14-Day Free</span>
                      <span className="period">Full evaluation</span>
                    </div>
                  ) : (
                    <div className="pricing-value">
                      <span className="amount">
                        {p.pricing?.[0]?.isConfiguredPrice
                          ? formatPrice(p.pricing[0].priceMinorUnits, p.pricing[0].currency)
                          : 'Custom Pricing'}
                      </span>
                      <span className="period">
                        {p.pricing?.[0]?.isConfiguredPrice ? '/month' : 'Tailored to volume'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="plan-limits-list">
                  <div className="limit-row">
                    <span className="limit-label">Contacts:</span>
                    <span className="limit-val">
                      {p.limits?.maxContacts ? p.limits.maxContacts.toLocaleString() : 'Unmetered / Custom'}
                    </span>
                  </div>
                  <div className="limit-row">
                    <span className="limit-label">Team Seats:</span>
                    <span className="limit-val">
                      {p.limits?.maxActiveAgents ? p.limits.maxActiveAgents : 'Unmetered / Custom'}
                    </span>
                  </div>
                  <div className="limit-row">
                    <span className="limit-label">Monthly Messages:</span>
                    <span className="limit-val">
                      {p.limits?.maxCampaignMessagesPerMonth
                        ? p.limits.maxCampaignMessagesPerMonth.toLocaleString()
                        : 'Unmetered / Custom'}
                    </span>
                  </div>
                </div>

                <div className="plan-features-list">
                  <div className="feature-item">
                    <Check size={14} className="text-emerald" />
                    <span>Meta Cloud API Integration</span>
                  </div>
                  <div className="feature-item">
                    <Check size={14} className={p.features.customTemplates ? 'text-emerald' : 'text-muted'} />
                    <span className={!p.features.customTemplates ? 'text-muted' : ''}>
                      Custom Template Management
                    </span>
                  </div>
                  <div className="feature-item">
                    <Check size={14} className={p.features.autoReplies ? 'text-emerald' : 'text-muted'} />
                    <span className={!p.features.autoReplies ? 'text-muted' : ''}>
                      Keyword Auto Replies & Bot Rules
                    </span>
                  </div>
                  <div className="feature-item">
                    <Check size={14} className={p.features.advancedAnalytics ? 'text-emerald' : 'text-muted'} />
                    <span className={!p.features.advancedAnalytics ? 'text-muted' : ''}>
                      Advanced Campaign Analytics
                    </span>
                  </div>
                  <div className="feature-item">
                    <Check size={14} className={p.features.webhooks ? 'text-emerald' : 'text-muted'} />
                    <span className={!p.features.webhooks ? 'text-muted' : ''}>
                      Webhook Reconciliation & Export
                    </span>
                  </div>
                </div>

                <div className="plan-action-box">
                  {isCurrent ? (
                    <button className="btn btn-secondary w-full" disabled>
                      Active on Workspace
                    </button>
                  ) : p.isAvailableForSelection ? (
                    <button
                      className="btn btn-primary w-full"
                      onClick={() => setSelectedPlanForInquiry(p)}
                    >
                      <span>Inquire About Plan</span>
                      <ArrowUpRight size={14} />
                    </button>
                  ) : (
                    <button className="btn btn-secondary w-full" disabled>
                      Not Available
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Invoice History Section */}
      <div className="billing-section">
        <div className="section-header">
          <div>
            <h3 className="section-title">Invoice & Payment History</h3>
            <p className="section-subtitle">
              Verified billing records and statements for your workspace account ({invoiceTotal} recorded).
            </p>
          </div>
        </div>

        {invoices.length === 0 ? (
          <div className="empty-invoices-card">
            <FileText size={32} className="text-muted" />
            <h4>No Invoices Recorded</h4>
            <p>
              Genuine invoices and tax receipts will appear here once formal payment processing cycles commence.
            </p>
          </div>
        ) : (
          <div className="invoices-table-wrap">
            <table className="invoices-table">
              <thead>
                <tr>
                  <th>Invoice Number</th>
                  <th>Date Issued</th>
                  <th>Billing Period</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv._id}>
                    <td className="font-mono">{inv.invoiceNumber}</td>
                    <td>{new Date(inv.issuedAt).toLocaleDateString()}</td>
                    <td>
                      {inv.periodStart && inv.periodEnd
                        ? `${new Date(inv.periodStart).toLocaleDateString()} - ${new Date(inv.periodEnd).toLocaleDateString()}`
                        : '—'}
                    </td>
                    <td>{formatPrice(inv.amountMinorUnits, inv.currency)}</td>
                    <td>
                      <span className={`invoice-status-pill status-${inv.status.toLowerCase()}`}>
                        {inv.status}
                      </span>
                    </td>
                    <td>
                      {inv.downloadUrl ? (
                        <a
                          href={inv.downloadUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-ghost btn-sm"
                        >
                          Download
                        </a>
                      ) : (
                        <span className="text-muted text-sm">Receipt</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {invoiceTotal > 10 && (
              <div className="invoices-pagination-row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={invoicePage <= 1}
                  onClick={() => setInvoicePage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span className="pagination-label">Page {invoicePage}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={invoicePage * 10 >= invoiceTotal}
                  onClick={() => setInvoicePage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Upgrade Inquiry Modal */}
      {selectedPlanForInquiry && (
        <div className="modal-overlay">
          <div className="modal-dialog billing-modal">
            <div className="modal-header">
              <div className="modal-title-wrap">
                <CreditCard size={20} className="text-emerald" />
                <h3>Upgrade Inquiry: {selectedPlanForInquiry.name}</h3>
              </div>
              <button
                className="modal-close-btn"
                onClick={() => setSelectedPlanForInquiry(null)}
                disabled={submittingInquiry}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitInquiry} className="modal-body">
              <div className="modal-disclaimer">
                <ShieldCheck size={16} className="text-emerald shrink-0" />
                <p>
                  <strong>No Immediate Charge:</strong> Submitting this request sends an inquiry to
                  our enterprise team. We do not store payment cards or process automatic charges in this phase.
                </p>
              </div>

              {inquirySuccessMsg && (
                <div className="alert-banner alert-success">
                  <CheckCircle2 size={16} />
                  <span>{inquirySuccessMsg}</span>
                </div>
              )}

              {inquiryErrorMsg && (
                <div className="alert-banner alert-error">
                  <AlertCircle size={16} />
                  <span>{inquiryErrorMsg}</span>
                </div>
              )}

              <div className="form-group">
                <label>Contact Email *</label>
                <input
                  type="email"
                  className="form-input"
                  required
                  value={inquiryEmail}
                  onChange={(e) => setInquiryEmail(e.target.value)}
                  placeholder="name@company.com"
                  disabled={submittingInquiry}
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>Company / Organization</label>
                  <input
                    type="text"
                    className="form-input"
                    value={inquiryCompany}
                    onChange={(e) => setInquiryCompany(e.target.value)}
                    placeholder="Acme Inc."
                    disabled={submittingInquiry}
                  />
                </div>
                <div className="form-group">
                  <label>Contact Phone</label>
                  <input
                    type="tel"
                    className="form-input"
                    value={inquiryPhone}
                    onChange={(e) => setInquiryPhone(e.target.value)}
                    placeholder="+1 555-0199"
                    disabled={submittingInquiry}
                  />
                </div>
              </div>

              <div className="form-group">
                <label>Requirements or Custom Notes</label>
                <textarea
                  className="form-textarea"
                  rows={3}
                  value={inquiryNotes}
                  onChange={(e) => setInquiryNotes(e.target.value)}
                  placeholder="Expected monthly volume, agent count, custom integrations..."
                  disabled={submittingInquiry}
                />
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSelectedPlanForInquiry(null)}
                  disabled={submittingInquiry}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={submittingInquiry || !inquiryEmail.trim()}
                >
                  {submittingInquiry ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>Submitting...</span>
                    </>
                  ) : (
                    <span>Submit Upgrade Inquiry</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

// Sub-component for clean usage quota cards
interface UsageCardProps {
  title: string;
  icon: React.ReactNode;
  metric?: QuotaMetric;
  unit: string;
  subtitle?: string;
}

const UsageCard: React.FC<UsageCardProps> = ({ title, icon, metric, unit, subtitle }) => {
  const current = metric?.current ?? 0;
  const isConfigured = metric?.isConfigured && metric.limit !== null;
  const limit = metric?.limit;
  const percentUsed = metric?.percentUsed ?? 0;
  const warning = metric?.warning;

  return (
    <div className={`usage-card ${warning ? 'usage-card-warning' : ''}`}>
      <div className="usage-card-header">
        <div className="usage-card-title-group">
          <div className="usage-icon-wrap">{icon}</div>
          <div>
            <h4 className="usage-title">{title}</h4>
            {subtitle && <p className="usage-subtitle">{subtitle}</p>}
          </div>
        </div>
        {warning && (
          <span className="warning-pill" title="Approaching plan threshold">
            <AlertTriangle size={12} />
            <span>High Usage</span>
          </span>
        )}
      </div>

      <div className="usage-stats-row">
        <span className="current-count">{current.toLocaleString()}</span>
        <span className="unit-label">{unit}</span>
      </div>

      {isConfigured ? (
        <>
          <div className="progress-bar-container">
            <div
              className={`progress-bar-fill ${warning ? 'fill-warning' : 'fill-normal'}`}
              style={{ width: `${Math.min(100, percentUsed)}%` }}
            />
          </div>
          <div className="progress-label-row">
            <span>{percentUsed}% of limit ({limit?.toLocaleString()})</span>
            <span>
              {metric?.remainingCapacity !== null && (
                <>{metric?.remainingCapacity?.toLocaleString()} remaining</>
              )}
            </span>
          </div>
        </>
      ) : (
        <div className="unconfigured-limit-box">
          <span className="text-muted">Plan Limit: Not Configured (Unmetered)</span>
        </div>
      )}
    </div>
  );
};

export default BillingSettingsTab;
