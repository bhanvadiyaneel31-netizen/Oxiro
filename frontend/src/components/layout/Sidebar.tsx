import React, { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { inboxSSE } from '../../api/sse';
import type { SSEConnectionStatus } from '../../api/sse';
import {
  MessageSquare,
  LayoutDashboard,
  Inbox,
  Users,
  Filter,
  Send,
  FileText,
  ShoppingBag,
  Settings,
  LogOut,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  CalendarCheck,
  Zap,
  BarChart3,
  Lightbulb,
  Bug,
  X,
  CheckCircle,
} from 'lucide-react';
import './Sidebar.css';

export type NavigationModule =
  | 'dashboard'
  | 'inbox'
  | 'contacts'
  | 'segments'
  | 'orders'
  | 'templates'
  | 'campaigns'
  | 'responses'
  | 'autoreplies'
  | 'reports'
  | 'settings';

interface SidebarProps {
  activeView: string;
  onNavigate: (view: NavigationModule) => void;
  unreadCount?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onNavigate,
  unreadCount = 0,
}) => {
  const { user, tenant, logout } = useAuth();
  const [sseStatus, setSseStatus] = useState<SSEConnectionStatus>('DISCONNECTED');
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('oxiro_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  // Modals for feature request and bug report
  const [showFeatureModal, setShowFeatureModal] = useState<boolean>(false);
  const [featureTitle, setFeatureTitle] = useState<string>('');
  const [featureCategory, setFeatureCategory] = useState<string>('templates');
  const [featureDescription, setFeatureDescription] = useState<string>('');
  const [featureSubmitted, setFeatureSubmitted] = useState<boolean>(false);

  const [showBugModal, setShowBugModal] = useState<boolean>(false);
  const [bugTitle, setBugTitle] = useState<string>('');
  const [bugSeverity, setBugSeverity] = useState<string>('medium');
  const [bugDescription, setBugDescription] = useState<string>('');
  const [bugSubmitted, setBugSubmitted] = useState<boolean>(false);

  useEffect(() => {
    if (user) {
      inboxSSE.connect();
    }
    const unsubscribe = inboxSSE.onStatusChange((status) => {
      setSseStatus(status);
    });
    return unsubscribe;
  }, [user]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowFeatureModal(false);
        setShowBugModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const toggleCollapse = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('oxiro_sidebar_collapsed', String(next));
      } catch {}
      return next;
    });
  };

  const getStatusLabel = () => {
    switch (sseStatus) {
      case 'CONNECTED':
        return 'Online';
      case 'CONNECTING':
        return 'Connecting...';
      case 'RECONNECTING':
        return 'Reconnecting...';
      case 'ERROR':
        return 'Offline';
      case 'DISCONNECTED':
      default:
        return 'Offline';
    }
  };

  const getInitials = (name?: string) => {
    if (!name) return 'U';
    return name
      .split(' ')
      .map((part) => part[0])
      .join('')
      .toUpperCase()
      .substring(0, 2);
  };

  // Wababa Navigation Hierarchy with Oxiro modules preserved & Interactive Journeys removed
  const navItems: Array<{
    id: NavigationModule;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    adminOnly?: boolean;
  }> = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: <LayoutDashboard size={18} />,
    },
    {
      id: 'inbox',
      label: 'Team Inbox',
      icon: <Inbox size={18} />,
      badge: unreadCount,
    },
    {
      id: 'contacts',
      label: 'Contacts & Leads',
      icon: <Users size={18} />,
    },
    {
      id: 'segments',
      label: 'Audience Segments',
      icon: <Filter size={18} />,
    },
    {
      id: 'orders',
      label: 'Orders & Commerce',
      icon: <ShoppingBag size={18} />,
    },
    {
      id: 'templates',
      label: 'Templates',
      icon: <FileText size={18} />,
    },
    {
      id: 'campaigns',
      label: 'Campaigns',
      icon: <Send size={18} />,
    },
    {
      id: 'responses',
      label: 'Responses & Tasks',
      icon: <CalendarCheck size={18} />,
    },
    {
      id: 'autoreplies',
      label: 'Auto Replies',
      icon: <Zap size={18} />,
    },
    {
      id: 'reports',
      label: 'Reports & Analytics',
      icon: <BarChart3 size={18} />,
    },
    {
      id: 'settings',
      label: 'Settings & Channel',
      icon: <Settings size={18} />,
      adminOnly: true,
    },
  ];

  return (
    <>
      <aside
        className={`app-sidebar ${isCollapsed ? 'collapsed' : ''}`}
        aria-label="Main Navigation"
        data-testid="app-sidebar"
      >
        {/* Brand Header */}
        <div className="sidebar-header">
          <div className="sidebar-brand">
            <div className="sidebar-logo-icon">
              <MessageSquare size={18} />
            </div>
            {!isCollapsed && (
              <div className="sidebar-brand-text">
                <span className="sidebar-title">Oxiro</span>
                <span className="sidebar-workspace-name" title={tenant?.name || 'Apex Commerce'}>
                  {tenant?.name || 'Apex Commerce'}
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn-collapse"
            onClick={toggleCollapse}
            title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            data-testid="collapse-sidebar-button"
          >
            {isCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        </div>

        {/* Navigation Menu */}
        <nav className="sidebar-nav">
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${isActive ? 'active' : ''}`}
                onClick={() => onNavigate(item.id)}
                title={isCollapsed ? item.label : undefined}
                data-testid={`nav-item-${item.id}`}
              >
                <span className="nav-item-icon">{item.icon}</span>
                {!isCollapsed && <span className="nav-item-label">{item.label}</span>}
                {!isCollapsed && !!item.badge && item.badge > 0 && (
                  <span className="nav-badge">{item.badge}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Lower Sidebar Footer (Matching Wababa) */}
        <div className="sidebar-footer">
          {/* Action links */}
          <div className="footer-actions">
            <button
              type="button"
              className="footer-action-item"
              onClick={() => setShowFeatureModal(true)}
              title={isCollapsed ? 'Request Feature' : undefined}
              data-testid="btn-request-feature"
            >
              <span className="footer-action-icon"><Lightbulb size={17} /></span>
              {!isCollapsed && <span className="footer-action-label">Request Feature</span>}
            </button>

            <button
              type="button"
              className="footer-action-item"
              onClick={() => setShowBugModal(true)}
              title={isCollapsed ? 'Report Bug' : undefined}
              data-testid="btn-report-bug"
            >
              <span className="footer-action-icon"><Bug size={17} /></span>
              {!isCollapsed && <span className="footer-action-label">Report Bug</span>}
            </button>

            <button
              type="button"
              className="footer-action-item"
              onClick={toggleCollapse}
              title={isCollapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-label={isCollapsed ? 'Expand navigation' : 'Collapse navigation'}
              data-testid="btn-sidebar-collapse"
            >
              <span className="footer-action-icon">
                {isCollapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
              </span>
              {!isCollapsed && <span className="footer-action-label">Collapse</span>}
            </button>
          </div>

          {/* Real-time Online status card */}
          <div
            className="online-status-card"
            title={isCollapsed ? `${getStatusLabel()} · ${sseStatus === 'CONNECTED' ? 'Receiving leads' : 'Offline'}` : undefined}
            data-testid="online-status-card"
          >
            <div className="online-status-header">
              <span className={`status-dot ${sseStatus.toLowerCase()} ${sseStatus === 'CONNECTED' ? 'online' : ''}`} />
              {!isCollapsed && <span className="online-status-title">{getStatusLabel()}</span>}
            </div>
            {!isCollapsed && (
              <span className="online-status-subtitle">
                {sseStatus === 'CONNECTED' ? 'Receiving leads' : 'Channel disconnected'}
              </span>
            )}
          </div>

          {/* User Profile Bar & Sign Out */}
          <div className="sidebar-user-section">
            <div className="user-profile-bar">
              <div className="user-avatar" title={user?.displayName}>
                {getInitials(user?.displayName)}
              </div>
              {!isCollapsed && (
                <div className="user-details">
                  <div className="user-name">{user?.displayName || 'Agent'}</div>
                  <div className="user-role-badge">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                      <ShieldCheck size={11} /> {user?.role || 'AGENT'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              className="signout-button"
              onClick={logout}
              title="Sign out"
              aria-label="Log Out"
              data-testid="logout-button"
            >
              <span className="signout-icon"><LogOut size={16} /></span>
              {!isCollapsed && <span className="signout-label">Sign out</span>}
            </button>
          </div>
        </div>
      </aside>

      {/* Request Feature Modal */}
      {showFeatureModal && (
        <div
          className="sidebar-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowFeatureModal(false)}
          data-testid="request-feature-modal"
        >
          <div className="sidebar-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="sidebar-modal-header">
              <div className="sidebar-modal-title">
                <Lightbulb size={20} className="modal-title-icon feature" />
                <span>Request a Feature</span>
              </div>
              <button
                type="button"
                className="sidebar-modal-close"
                onClick={() => setShowFeatureModal(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {featureSubmitted ? (
              <div className="sidebar-modal-success">
                <CheckCircle size={32} className="success-icon" />
                <h4>Thank you!</h4>
                <p>Your feature suggestion has been recorded for our product roadmap.</p>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setFeatureSubmitted(true);
                  setTimeout(() => {
                    setShowFeatureModal(false);
                    setFeatureSubmitted(false);
                    setFeatureTitle('');
                    setFeatureDescription('');
                  }, 1600);
                }}
                className="sidebar-modal-form"
              >
                <p className="sidebar-modal-desc">
                  Have an idea to make Oxiro better? Tell us what capability or workflow you would like to see.
                </p>
                <div className="modal-field">
                  <label>Feature Title</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Multi-stage automated drip campaigns"
                    value={featureTitle}
                    onChange={(e) => setFeatureTitle(e.target.value)}
                  />
                </div>
                <div className="modal-field">
                  <label>Category</label>
                  <select
                    value={featureCategory}
                    onChange={(e) => setFeatureCategory(e.target.value)}
                  >
                    <option value="templates">Templates & Content</option>
                    <option value="inbox">Team Inbox & Messaging</option>
                    <option value="campaigns">Broadcast Campaigns</option>
                    <option value="automations">Auto Replies & Routing</option>
                    <option value="analytics">Reports & Analytics</option>
                    <option value="other">Other Capabilities</option>
                  </select>
                </div>
                <div className="modal-field">
                  <label>Description & Use Case</label>
                  <textarea
                    required
                    rows={4}
                    placeholder="Describe how this feature would work and the problem it solves for your team..."
                    value={featureDescription}
                    onChange={(e) => setFeatureDescription(e.target.value)}
                  />
                </div>
                <div className="sidebar-modal-actions">
                  <button
                    type="button"
                    className="btn-modal-cancel"
                    onClick={() => setShowFeatureModal(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-modal-submit">
                    Submit Request
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Report Bug Modal */}
      {showBugModal && (
        <div
          className="sidebar-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowBugModal(false)}
          data-testid="report-bug-modal"
        >
          <div className="sidebar-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="sidebar-modal-header">
              <div className="sidebar-modal-title">
                <Bug size={20} className="modal-title-icon bug" />
                <span>Report an Issue</span>
              </div>
              <button
                type="button"
                className="sidebar-modal-close"
                onClick={() => setShowBugModal(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {bugSubmitted ? (
              <div className="sidebar-modal-success">
                <CheckCircle size={32} className="success-icon" />
                <h4>Report Received</h4>
                <p>Our engineering team has been notified and will investigate the issue.</p>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setBugSubmitted(true);
                  setTimeout(() => {
                    setShowBugModal(false);
                    setBugSubmitted(false);
                    setBugTitle('');
                    setBugDescription('');
                  }, 1600);
                }}
                className="sidebar-modal-form"
              >
                <p className="sidebar-modal-desc">
                  Encountered an unexpected error or visual glitch? Let us know so we can fix it.
                </p>
                <div className="modal-field">
                  <label>Bug Summary</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Media upload fails on template editor save"
                    value={bugTitle}
                    onChange={(e) => setBugTitle(e.target.value)}
                  />
                </div>
                <div className="modal-field">
                  <label>Severity</label>
                  <select
                    value={bugSeverity}
                    onChange={(e) => setBugSeverity(e.target.value)}
                  >
                    <option value="low">Low - Minor cosmetic or copy issue</option>
                    <option value="medium">Medium - Annoyance but workaround exists</option>
                    <option value="high">High - Feature broken or workflow blocked</option>
                    <option value="critical">Critical - System crash or data loss</option>
                  </select>
                </div>
                <div className="modal-field">
                  <label>Steps to Reproduce</label>
                  <textarea
                    required
                    rows={4}
                    placeholder="1. Go to... 2. Click on... 3. Notice that..."
                    value={bugDescription}
                    onChange={(e) => setBugDescription(e.target.value)}
                  />
                </div>
                <div className="sidebar-modal-actions">
                  <button
                    type="button"
                    className="btn-modal-cancel"
                    onClick={() => setShowBugModal(false)}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-modal-submit bug-submit">
                    Submit Bug Report
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
};
