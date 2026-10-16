import React, { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { MessageSquare, AlertCircle, Loader2 } from 'lucide-react';
import './AuthView.css';

export const AuthView: React.FC = () => {
  const { login, register, error, clearError, isLoading } = useAuth();
  const [tab, setTab] = useState<'login' | 'register'>('login');

  // Form fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [tenantSlug, setTenantSlug] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleTabChange = (nextTab: 'login' | 'register') => {
    setTab(nextTab);
    clearError();
    setValidationError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    if (!email.trim() || !password) {
      setValidationError('Please enter both email and password.');
      return;
    }

    if (tab === 'register') {
      if (!displayName.trim()) {
        setValidationError('Please enter your full or display name.');
        return;
      }
      if (password.length < 8) {
        setValidationError('Password must be at least 8 characters long.');
        return;
      }
      try {
        await register(email.trim(), password, displayName.trim(), tenantName.trim() || undefined);
      } catch {
        // Error captured in auth context
      }
    } else {
      try {
        await login(email.trim(), password, tenantSlug.trim() || undefined);
      } catch {
        // Error captured in auth context
      }
    }
  };

  const activeError = validationError || error;

  return (
    <div className="auth-container">
      <div className="auth-card animate-fade-in">
        <div className="auth-brand">
          <div className="auth-brand-icon">
            <MessageSquare size={22} />
          </div>
          <h1 className="auth-title">Oxiro</h1>
        </div>
        <p className="auth-subtitle">WhatsApp Business SaaS Team Inbox</p>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'login'}
            className={`auth-tab ${tab === 'login' ? 'active' : ''}`}
            onClick={() => handleTabChange('login')}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'register'}
            className={`auth-tab ${tab === 'register' ? 'active' : ''}`}
            onClick={() => handleTabChange('register')}
          >
            Create Workspace
          </button>
        </div>

        {activeError && (
          <div className="auth-error-alert animate-fade-in" role="alert" style={{ marginBottom: '1.25rem' }}>
            <AlertCircle size={18} style={{ flexShrink: 0 }} />
            <span>{activeError}</span>
          </div>
        )}

        <form className="auth-form" onSubmit={handleSubmit}>
          {tab === 'register' && (
            <>
              <div className="form-group">
                <label className="form-label" htmlFor="displayName">
                  Full Name / Display Name
                </label>
                <input
                  id="displayName"
                  type="text"
                  className="form-input"
                  placeholder="Jane Doe"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  disabled={isLoading}
                  required
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="tenantName">
                  Workspace Name (Optional)
                </label>
                <input
                  id="tenantName"
                  type="text"
                  className="form-input"
                  placeholder="Acme Support"
                  value={tenantName}
                  onChange={(e) => setTenantName(e.target.value)}
                  disabled={isLoading}
                />
              </div>
            </>
          )}

          <div className="form-group">
            <label className="form-label" htmlFor="email">
              Email Address
            </label>
            <input
              id="email"
              type="email"
              className="form-input"
              placeholder="agent@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={isLoading}
              required
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="password">
              Password {tab === 'register' && '(min 8 characters)'}
            </label>
            <input
              id="password"
              type="password"
              className="form-input"
              placeholder="••••••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isLoading}
              required
            />
          </div>

          {tab === 'login' && (
            <div className="form-group">
              <label className="form-label" htmlFor="tenantSlug">
                Workspace Slug (Optional)
              </label>
              <input
                id="tenantSlug"
                type="text"
                className="form-input"
                placeholder="acme-support"
                value={tenantSlug}
                onChange={(e) => setTenantSlug(e.target.value)}
                disabled={isLoading}
              />
            </div>
          )}

          <button
            type="submit"
            className="btn-primary auth-submit-btn"
            disabled={isLoading}
          >
            {isLoading ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                <span>{tab === 'login' ? 'Authenticating...' : 'Creating Workspace...'}</span>
              </>
            ) : (
              <span>{tab === 'login' ? 'Sign In to Inbox' : 'Get Started Free'}</span>
            )}
          </button>
        </form>

        <div className="auth-footer">
          <span>Enterprise Multi-Tenant WhatsApp Business API &bull; End-to-End Encrypted Sessions</span>
        </div>
      </div>
    </div>
  );
};
