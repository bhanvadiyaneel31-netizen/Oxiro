import React, { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { inboxSSE } from '../../api/sse';
import type { SSEConnectionStatus } from '../../api/sse';
import {
  MessageSquare,
  Inbox,
  LogOut,
  Users,
  ShieldCheck,
} from 'lucide-react';
import './Sidebar.css';

interface SidebarProps {
  activeView: string;
  onNavigate: (view: string) => void;
  unreadCount?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onNavigate,
  unreadCount = 0,
}) => {
  const { user, tenant, logout } = useAuth();
  const [sseStatus, setSseStatus] = useState<SSEConnectionStatus>('DISCONNECTED');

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

  return (
    <aside className="app-sidebar" aria-label="Main Navigation">
      <div className="sidebar-header">
        <div className="sidebar-brand">
          <div className="sidebar-logo-icon">
            <MessageSquare size={18} />
          </div>
          <div className="sidebar-brand-text">
            <span className="sidebar-title">Oxiro</span>
            <span className="sidebar-workspace-name" title={tenant?.name || 'Workspace'}>
              {tenant?.name || 'Workspace'}
            </span>
          </div>
        </div>
      </div>

      <nav className="sidebar-nav">
        <button
          type="button"
          className={`nav-item ${activeView === 'inbox' ? 'active' : ''}`}
          onClick={() => onNavigate('inbox')}
        >
          <Inbox size={18} />
          <span>Team Inbox</span>
          {unreadCount > 0 && <span className="nav-badge">{unreadCount}</span>}
        </button>

        <button
          type="button"
          className={`nav-item ${activeView === 'contacts' ? 'active' : ''}`}
          onClick={() => onNavigate('contacts')}
          title="Module in development"
          style={{ opacity: 0.6 }}
        >
          <Users size={18} />
          <span>Contacts</span>
        </button>
      </nav>

      <div className="sidebar-footer">
        <div className="sse-status-indicator" title={getStatusLabel()}>
          <span className={`status-dot ${sseStatus.toLowerCase()}`} />
          <span>{getStatusLabel()}</span>
        </div>

        <div className="user-profile-bar">
          <div className="user-avatar" title={user?.displayName}>
            {getInitials(user?.displayName)}
          </div>
          <div className="user-details">
            <div className="user-name">{user?.displayName || 'Agent'}</div>
            <div className="user-role-badge">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                <ShieldCheck size={11} /> {user?.role || 'AGENT'}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="btn-logout"
            onClick={logout}
            title="Log Out of Oxiro"
            aria-label="Log Out"
          >
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </aside>
  );
};
