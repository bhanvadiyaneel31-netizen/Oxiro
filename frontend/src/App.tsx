import React, { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthView } from './components/auth/AuthView';
import { Sidebar } from './components/layout/Sidebar';
import { TeamInbox } from './components/inbox/TeamInbox';
import { Loader2, MessageSquare } from 'lucide-react';

const MainLayout: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const [activeView, setActiveView] = useState('inbox');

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
      <main style={{ flex: 1, height: '100%', overflow: 'hidden' }}>
        {activeView === 'inbox' && <TeamInbox />}
        {activeView === 'contacts' && (
          <div style={{ padding: '3rem', color: 'var(--text-muted)', textAlign: 'center' }}>
            <h2>Contacts Module</h2>
            <p style={{ marginTop: '0.5rem' }}>Full contact list & directory view coming in next phase.</p>
          </div>
        )}
      </main>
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
