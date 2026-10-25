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
} from 'lucide-react';
import './Sidebar.css';

export type NavigationModule =
  | 'dashboard'
  | 'inbox'
  | 'responses'
  | 'autoreplies'
  | 'contacts'
  | 'segments'
  | 'campaigns'
  | 'reports'
  | 'templates'
  | 'orders'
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
  const [isCollapsed, setIsCollapsed] = useState<boolean>(false);

  useEffect(() => {
    if (user) {
      inboxSSE.connect();
    }
    const unsubscribe = inboxSSE.onStatusChange((status) => {
      setSseStatus(status);
    });
    return unsubscribe;
  }, [user]);

  const getStatusLabel = () => {
    switch (sseStatus) {
      case 'CONNECTED':
        return 'Live Stream Online';
      case 'CONNECTING':
        return 'Connecting...';
      case 'RECONNECTING':
        return 'Reconnecting...';
      case 'ERROR':
        return 'Reconnecting (Error)';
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
      id: 'campaigns',
      label: 'Campaigns',
      icon: <Send size={18} />,
    },
    {
      id: 'reports',
      label: 'Reports & Analytics',
      icon: <BarChart3 size={18} />,
    },
    {
      id: 'templates',
      label: 'Templates',
      icon: <FileText size={18} />,
    },
    {
      id: 'orders',
      label: 'Orders & Commerce',
      icon: <ShoppingBag size={18} />,
    },
    {
      id: 'settings',
      label: 'Settings & Channel',
      icon: <Settings size={18} />,
      adminOnly: true,
    },
  ];

  return (
    <aside
      className={`app-sidebar ${isCollapsed ? 'collapsed' : ''}`}
      aria-label="Main Navigation"
      data-testid="app-sidebar"
    >
      <div className="sidebar-header">
        <div className="sidebar-brand">
          <div className="sidebar-logo-icon">
            <MessageSquare size={18} />
          </div>
          {!isCollapsed && (
            <div className="sidebar-brand-text">
              <span className="sidebar-title">Oxiro</span>
              <span className="sidebar-workspace-name" title={tenant?.name || 'Workspace'}>
                {tenant?.name || 'Workspace'}
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          className="btn-collapse"
          onClick={() => setIsCollapsed(!isCollapsed)}
          title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {isCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </div>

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

      <div className="sidebar-footer">
        <div className="sse-status-indicator" title={getStatusLabel()}>
          <span className={`status-dot ${sseStatus.toLowerCase()}`} />
          {!isCollapsed && <span>{getStatusLabel()}</span>}
        </div>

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
          <button
            type="button"
            className="btn-logout"
            onClick={logout}
            title="Log Out of Oxiro"
            aria-label="Log Out"
            data-testid="logout-button"
          >
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
};

