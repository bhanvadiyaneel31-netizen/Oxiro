import React from 'react';
import { useAuth } from '../../context/AuthContext';
import type { NavigationModule } from './Sidebar';
import { MessageSquare, ShieldCheck, Radio } from 'lucide-react';
import './Header.css';

interface HeaderProps {
  activeView: NavigationModule;
  onNavigate?: (view: NavigationModule) => void;
}

const VIEW_METADATA: Record<NavigationModule, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Workspace Overview',
    subtitle: 'Real-time performance, revenue, and WhatsApp channel health',
  },
  inbox: {
    title: 'Team Inbox',
    subtitle: 'Unified omnichannel conversations, agent handoff, and compliance tracking',
  },
  responses: {
    title: 'Responses & Follow-ups',
    subtitle: 'Customer replies to campaigns, actionable tasks, and follow-up reminders',
  },
  autoreplies: {
    title: 'Auto Replies & Keyword Triggers',
    subtitle: 'Automated conversational flows, keyword precedence rules, and office-hours policies',
  },
  contacts: {
    title: 'Contacts & Leads',
    subtitle: 'Customer 360 profiles, opt-in consent records, and CRM stages',
  },
  segments: {
    title: 'Audience Segments',
    subtitle: 'Dynamic and static CRM audience segmentation rules and real-time previews',
  },
  campaigns: {
    title: 'Campaigns & Broadcasts',
    subtitle: 'Targeted broadcast marketing with safety preflights and delivery reconciliation',
  },
  reports: {
    title: 'Reports & Analytics',
    subtitle: 'Authoritative campaign funnels, audience growth, response attribution, and resolution rates',
  },
  templates: {
    title: 'Approved Templates',
    subtitle: 'Meta Cloud API message templates, dynamic variables, and review submissions',
  },
  orders: {
    title: 'Orders & Commerce',
    subtitle: 'Multi-item orders, payment lifecycle states, and WhatsApp notifications',
  },
  settings: {
    title: 'Settings & WhatsApp Channel',
    subtitle: 'WABA onboarding, phone number registration, team access, and API keys',
  },
};

export const Header: React.FC<HeaderProps> = ({ activeView }) => {
  const { user, tenant } = useAuth();
  const metadata = VIEW_METADATA[activeView] || {
    title: 'Oxiro Platform',
    subtitle: 'WhatsApp Cloud API Customer Engagement',
  };

  return (
    <header className="app-header" data-testid="app-header">
      <div className="header-left">
        {activeView !== 'templates' && (
          <>
            <h1 className="header-title">{metadata.title}</h1>
            <p className="header-subtitle">{metadata.subtitle}</p>
          </>
        )}
      </div>

      <div className="header-right">
        <div className="header-badge workspace-badge" title={`Active Tenant: ${tenant?.name || 'Workspace'}`}>
          <MessageSquare size={13} className="text-emerald" />
          <span className="badge-text">{tenant?.name || 'Oxiro Workspace'}</span>
        </div>

        <div className="header-badge live-badge" title="Authoritative Real-Time Stream Active">
          <Radio size={13} className="text-emerald animate-pulse" />
          <span className="badge-text">Live Sync</span>
        </div>

        <div className="header-user-pill">
          <span className="header-user-name">{user?.displayName || 'Agent'}</span>
          <span className="header-user-role">
            <ShieldCheck size={11} /> {user?.role || 'AGENT'}
          </span>
        </div>
      </div>
    </header>
  );
};
