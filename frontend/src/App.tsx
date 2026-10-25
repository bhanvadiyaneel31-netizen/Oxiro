import React, { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthView } from './components/auth/AuthView';
import { Sidebar } from './components/layout/Sidebar';
import type { NavigationModule } from './components/layout/Sidebar';
import { Header } from './components/layout/Header';
import { TeamInbox } from './components/inbox/TeamInbox';
import { DashboardView } from './components/dashboard/DashboardView';
import { ContactsView } from './components/contacts/ContactsView';
import { SegmentsView } from './components/segments/SegmentsView';
import { CampaignsView } from './components/campaigns/CampaignsView';
import { ReportsView } from './components/reports/ReportsView';
import { TemplatesView } from './components/templates/TemplatesView';
import { OrdersView } from './components/orders/OrdersView';
import { ResponsesView } from './components/responses/ResponsesView';
import { SettingsView } from './components/settings/SettingsView';
import { AutoRepliesView } from './components/autoreplies/AutoRepliesView';
import { Loader2, MessageSquare } from 'lucide-react';

const MainLayout: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const [activeView, setActiveView] = useState<NavigationModule>('dashboard');

  if (isLoading) {
    return (
      <div
        style={{
          width: '100vw',
          height: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '1rem',
          backgroundColor: 'var(--bg-primary)',
          color: 'var(--text-main)',
        }}
        data-testid="loading-screen"
      >
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: 12,
            background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'white',
            boxShadow: '0 4px 16px rgba(16, 185, 129, 0.4)',
          }}
        >
          <MessageSquare size={26} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-secondary)' }}>
          <Loader2 size={18} className="animate-spin" />
          <span style={{ fontSize: '0.9rem' }}>Initializing Oxiro Workspace...</span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthView />;
  }

  return (
    <div style={{ display: 'flex', width: '100vw', height: '100vh', overflow: 'hidden' }}>
      <Sidebar
        activeView={activeView}
        onNavigate={(view) => setActiveView(view)}
      />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', minHeight: 0, minWidth: 0 }}>
        <Header activeView={activeView} onNavigate={(view) => setActiveView(view)} />
        <main style={{ flex: 1, height: 'calc(100% - 64px)', overflow: 'hidden', minHeight: 0, minWidth: 0 }}>
          {activeView === 'dashboard' && (
            <DashboardView onNavigate={(view) => setActiveView(view)} />
          )}
          {activeView === 'inbox' && <TeamInbox />}
          {activeView === 'responses' && <ResponsesView />}
          {activeView === 'autoreplies' && <AutoRepliesView />}
          {activeView === 'contacts' && <ContactsView />}
          {activeView === 'segments' && <SegmentsView />}
          {activeView === 'campaigns' && <CampaignsView />}
          {activeView === 'reports' && <ReportsView />}
          {activeView === 'templates' && <TemplatesView />}
          {activeView === 'orders' && <OrdersView />}
          {activeView === 'settings' && <SettingsView />}
        </main>
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <MainLayout />
    </AuthProvider>
  );
};

export default App;

