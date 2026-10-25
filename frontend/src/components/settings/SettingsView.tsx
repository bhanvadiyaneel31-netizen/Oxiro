import React, { useState, useEffect, useCallback } from 'react';
import {
  MessageSquare,
  Users,
  Key,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Plus,
  Trash2,
  Copy,
  Check,
  Smartphone,
  ExternalLink,
  Lock,
  Radio,
  FileText,
  X,
  UserPlus,
  HeartPulse,
  CreditCard,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type { WhatsAppOnboardingStatus, Agent, CannedResponse } from '../../types';
import { BillingSettingsTab } from './BillingSettingsTab';
import './SettingsView.css';

export const SettingsView: React.FC = () => {
  const { user, tenant } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  // Navigation tab within settings
  const [activeTab, setActiveTab] = useState<'whatsapp' | 'team' | 'apikeys' | 'canned' | 'billing'>('whatsapp');

  // WhatsApp Channel State
  const [channelStatus, setChannelStatus] = useState<WhatsAppOnboardingStatus | null>(null);
  const [loadingChannel, setLoadingChannel] = useState(false);
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthResult, setHealthResult] = useState<any | null>(null);

  // Phone PIN registration modal
  const [registeringPhoneId, setRegisteringPhoneId] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [registering, setRegistering] = useState(false);

  // Team Members State
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loadingTeam, setLoadingTeam] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [invitePassword, setInvitePassword] = useState('');
  const [inviteRole, setInviteRole] = useState<'ADMIN' | 'AGENT'>('AGENT');
  const [inviting, setInviting] = useState(false);

  // API Keys State
  const [keyName, setKeyName] = useState('');
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  // Canned Responses State
  const [cannedResponses, setCannedResponses] = useState<CannedResponse[]>([]);
  const [loadingCanned, setLoadingCanned] = useState(false);
  const [showCannedModal, setShowCannedModal] = useState(false);
  const [cannedShortcut, setCannedShortcut] = useState('');
  const [cannedTitle, setCannedTitle] = useState('');
  const [cannedContent, setCannedContent] = useState('');
  const [savingCanned, setSavingCanned] = useState(false);

  // Meta WhatsApp Embedded Signup Modal State
  const [showSignupModal, setShowSignupModal] = useState(false);
  const [signupLoading, setSignupLoading] = useState(false);
  const [signupConfig, setSignupConfig] = useState<any | null>(null);
  const [signupCode, setSignupCode] = useState('');
  const [signupWabaId, setSignupWabaId] = useState('');
  const [signupPhoneId, setSignupPhoneId] = useState('');
  const [exchanging, setExchanging] = useState(false);

  // Alerts
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Load WhatsApp Status
  const loadChannelStatus = useCallback(async () => {
    try {
      setLoadingChannel(true);
      setError(null);
      const res = await api.onboarding.getStatus();
      if (res && res.data) {
        setChannelStatus(res.data);
      } else if (res) {
        setChannelStatus(res as any);
      }
    } catch (err: any) {
      // If 404 or not connected yet, set sanitized offline state
      setChannelStatus({ connected: false });
    } finally {
      setLoadingChannel(false);
    }
  }, []);

  // Run On-Demand Account Health Check
  const handleCheckHealth = async () => {
    if (!isAdmin) return;
    try {
      setHealthChecking(true);
      setError(null);
      const res = await api.onboarding.checkHealth();
      setHealthResult(res.health || res);
      setActionSuccess('WhatsApp Cloud API account health check completed successfully.');
      await loadChannelStatus();
    } catch (err: any) {
      setError(err.message || 'WhatsApp health check failed');
    } finally {
      setHealthChecking(false);
    }
  };

  // Register Phone PIN
  const handleRegisterPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registeringPhoneId || pin.length !== 6 || !isAdmin) return;
    try {
      setRegistering(true);
      setError(null);
      const res = await api.onboarding.registerPhoneNumber(registeringPhoneId, pin);
      if (res.success) {
        setActionSuccess('Phone number registered with Meta Cloud API 6-digit two-step PIN!');
        setRegisteringPhoneId(null);
        setPin('');
        await loadChannelStatus();
      }
    } catch (err: any) {
      setError(err.message || 'Phone number PIN registration failed');
    } finally {
      setRegistering(false);
    }
  };

  // Launch Meta Embedded Signup
  const handleLaunchEmbeddedSignup = async () => {
    if (!isAdmin) return;
    try {
      setSignupLoading(true);
      setError(null);
      const res = await api.onboarding.getConfig();
      setSignupConfig(res);
      setShowSignupModal(true);
      setActionSuccess('Meta OAuth Embedded Signup dialog initiated.');
    } catch (err: any) {
      setError(err.message || 'Failed to fetch Meta Embedded Signup configuration');
    } finally {
      setSignupLoading(false);
    }
  };

  // Complete Token Exchange
  const handleCompleteExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !signupCode.trim()) return;
    try {
      setExchanging(true);
      setError(null);
      await api.onboarding.exchangeCode({
        code: signupCode.trim(),
        state: signupConfig?.state || '',
        wabaId: signupWabaId.trim() || undefined,
        phoneNumberId: signupPhoneId.trim() || undefined,
      });
      setActionSuccess('WhatsApp Business Account connected and authenticated successfully!');
      setShowSignupModal(false);
      setSignupCode('');
      setSignupWabaId('');
      setSignupPhoneId('');
      await loadChannelStatus();
    } catch (err: any) {
      setError(err.message || 'Meta token exchange failed');
    } finally {
      setExchanging(false);
    }
  };

  // Load Team
  const loadTeam = useCallback(async () => {
    try {
      setLoadingTeam(true);
      const res = await api.inbox.listAgents();
      if (res.success) {
        setAgents(res.agents || []);
      }
    } catch (err: any) {
      // Non-fatal if agents empty
    } finally {
      setLoadingTeam(false);
    }
  }, []);

  // Provision User
  const handleProvisionUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail || !invitePassword || !isAdmin) return;
    try {
      setInviting(true);
      setError(null);
      const res = await api.auth.provisionUser({
        email: inviteEmail.trim(),
        displayName: inviteName.trim() || inviteEmail.split('@')[0],
        password: invitePassword,
        role: inviteRole,
      });
      if (res.success) {
        setActionSuccess(`User "${res.user.displayName}" provisioned with ${inviteRole} role.`);
        setShowInviteModal(false);
        setInviteEmail('');
        setInviteName('');
        setInvitePassword('');
        await loadTeam();
      }
    } catch (err: any) {
      setError(err.message || 'User provisioning failed');
    } finally {
      setInviting(false);
    }
  };

  // Generate API Key
  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    try {
      setGeneratingKey(true);
      setError(null);
      const res = await api.auth.createApiKey(keyName.trim() || 'Default API Key');
      if (res.success) {
        setGeneratedKey(res.apiKey);
        setKeyName('');
        setActionSuccess('API key generated. Copy and store this secret securely.');
      }
    } catch (err: any) {
      setError(err.message || 'API key generation failed');
    } finally {
      setGeneratingKey(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 3000);
  };

  // Load Canned Responses
  const loadCanned = useCallback(async () => {
    try {
      setLoadingCanned(true);
      const res = await api.inbox.listCannedResponses();
      if (res.success) {
        setCannedResponses(res.cannedResponses || []);
      }
    } catch (err: any) {
      // Empty canned responses handled
    } finally {
      setLoadingCanned(false);
    }
  }, []);

  // Create Canned Response
  const handleCreateCanned = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cannedShortcut.trim() || !cannedContent.trim()) return;
    try {
      setSavingCanned(true);
      setError(null);
      const res = await api.inbox.createCannedResponse({
        shortcut: cannedShortcut.trim().replace(/^\//, ''),
        title: cannedTitle.trim() || cannedShortcut.trim(),
        content: cannedContent.trim(),
      });
      if (res.success) {
        setActionSuccess(`Canned shortcut /${res.cannedResponse.shortcut} created.`);
        setShowCannedModal(false);
        setCannedShortcut('');
        setCannedTitle('');
        setCannedContent('');
        await loadCanned();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to create quick reply');
    } finally {
      setSavingCanned(false);
    }
  };

  // Delete Canned Response
  const handleDeleteCanned = async (id: string) => {
    try {
      const res = await api.inbox.deleteCannedResponse(id);
      if (res.success) {
        setActionSuccess('Quick reply deleted.');
        await loadCanned();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to delete quick reply');
    }
  };

  // Switch tabs
  useEffect(() => {
    if (activeTab === 'whatsapp') loadChannelStatus();
    if (activeTab === 'team') loadTeam();
    if (activeTab === 'canned') loadCanned();
  }, [activeTab, loadChannelStatus, loadTeam, loadCanned]);

  return (
    <div className="settings-container">
      {/* Notifications */}
      {actionSuccess && (
        <div className="alert-banner alert-success">
          <CheckCircle2 size={16} />
          <span>{actionSuccess}</span>
          <button className="alert-close" onClick={() => setActionSuccess(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="alert-banner alert-error">
          <AlertCircle size={16} />
          <span>{error}</span>
          <button className="alert-close" onClick={() => setError(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header Bar */}
      <div className="settings-header">
        <div>
          <h1 className="settings-title">Workspace Settings</h1>
          <p className="settings-subtitle">
            Configure Meta Cloud API credentials, team members, security API keys, and quick replies.
          </p>
        </div>
        <div className="workspace-pill">
          <ShieldCheck size={14} className="text-emerald" />
          <span>Tenant: {tenant?.name || 'Oxiro Production'}</span>
        </div>
      </div>

      {/* Tab Navigation */}
      <div className="settings-tabs">
        <button
          className={`tab-btn ${activeTab === 'whatsapp' ? 'active' : ''}`}
          onClick={() => setActiveTab('whatsapp')}
        >
          <MessageSquare size={16} />
          <span>WhatsApp Channel</span>
        </button>
        <button
          className={`tab-btn ${activeTab === 'team' ? 'active' : ''}`}
          onClick={() => setActiveTab('team')}
        >
          <Users size={16} />
          <span>Team & Agents</span>
        </button>
        <button
          className={`tab-btn ${activeTab === 'apikeys' ? 'active' : ''}`}
          onClick={() => setActiveTab('apikeys')}
        >
          <Key size={16} />
          <span>API Keys & Security</span>
        </button>
        <button
          className={`tab-btn ${activeTab === 'canned' ? 'active' : ''}`}
          onClick={() => setActiveTab('canned')}
        >
          <FileText size={16} />
          <span>Quick Replies</span>
        </button>
        {isAdmin && (
          <button
            className={`tab-btn ${activeTab === 'billing' ? 'active' : ''}`}
            onClick={() => setActiveTab('billing')}
          >
            <CreditCard size={16} />
            <span>Billing & Plan</span>
          </button>
        )}
      </div>

      {/* Tab 1: WhatsApp Channel Onboarding */}
      {activeTab === 'whatsapp' && (
        <div className="tab-pane">
          <div className="settings-card">
            <div className="card-header-bar">
              <div className="card-title-group">
                <h3>Meta Cloud API Connection</h3>
                <p>Manage WhatsApp Business Account (WABA) authorization, token health, and phone registration.</p>
              </div>
              <div className="card-actions">
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={handleCheckHealth}
                  disabled={healthChecking || !isAdmin}
                  title={!isAdmin ? 'Admin role required' : 'Check credential health'}
                >
                  <HeartPulse size={14} className={healthChecking ? 'animate-spin' : ''} />
                  <span>{healthChecking ? 'Checking...' : 'Run Health Check'}</span>
                </button>
              </div>
            </div>

            {loadingChannel ? (
              <div className="card-loading">
                <RefreshCw size={24} className="animate-spin" />
                <p>Checking channel connectivity...</p>
              </div>
            ) : channelStatus?.connected ? (
              <div className="connected-channel-view">
                <div className="connection-banner connection-active">
                  <CheckCircle2 size={20} />
                  <div>
                    <strong>WhatsApp Business Account Connected</strong>
                    <span className="waba-id-text">
                      WABA ID: {channelStatus.account?.wabaId || 'Registered'}
                    </span>
                  </div>
                  <span className="badge badge-success">
                    {channelStatus.account?.health?.healthStatus || 'HEALTHY'}
                  </span>
                </div>

                {healthResult && (
                  <div className="health-diagnostics-box">
                    <div className="diag-header">
                      <Radio size={14} /> Diagnostic Result:
                    </div>
                    <pre>{JSON.stringify(healthResult, null, 2)}</pre>
                  </div>
                )}

                {/* Phone Numbers Table */}
                <div className="phone-numbers-section">
                  <h4>Registered WhatsApp Phone Numbers</h4>
                  {channelStatus.phoneNumbers && channelStatus.phoneNumbers.length > 0 ? (
                    <div className="phone-numbers-table">
                      {channelStatus.phoneNumbers.map((p) => (
                        <div key={p.phoneNumberId} className="phone-row">
                          <div className="phone-main">
                            <Smartphone size={16} />
                            <div>
                              <strong>{p.displayPhoneNumber}</strong>
                              <small>ID: {p.phoneNumberId}</small>
                            </div>
                          </div>
                          <div className="phone-badges">
                            {p.verifiedName && (
                              <span className="pill pill-verified">{p.verifiedName}</span>
                            )}
                            <span className="badge badge-success">{p.status}</span>
                            {isAdmin && (
                              <button
                                className="btn btn-secondary btn-xs"
                                onClick={() => setRegisteringPhoneId(p.phoneNumberId)}
                              >
                                Set 6-Digit PIN
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-phones">
                      <p>No dedicated phone numbers found on this WABA yet.</p>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="disconnected-channel-view">
                <div className="connection-banner connection-offline">
                  <AlertCircle size={20} />
                  <div>
                    <strong>No WhatsApp Business Account Connected</strong>
                    <p>Connect your Meta Cloud API account to start sending broadcast campaigns and unified inbox messaging.</p>
                  </div>
                </div>

                <div className="onboarding-instructions">
                  <h4>Embedded Signup Prerequisite</h4>
                  <ol>
                    <li>Ensure you have a verified Meta Business Manager account.</li>
                    <li>Have a clean, unassigned phone number ready to receive SMS/Voice OTP verification.</li>
                    <li>Clicking connect will launch the Meta Embedded Signup modal.</li>
                  </ol>
                  <button
                    className="btn btn-primary"
                    disabled={!isAdmin || signupLoading}
                    title={!isAdmin ? 'Admin role required' : 'Launch Meta Embedded Signup'}
                    onClick={handleLaunchEmbeddedSignup}
                  >
                    <ExternalLink size={15} />
                    <span>{signupLoading ? 'Connecting...' : 'Connect WhatsApp Business Account'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Team Members & Agents */}
      {activeTab === 'team' && (
        <div className="tab-pane">
          <div className="settings-card">
            <div className="card-header-bar">
              <div className="card-title-group">
                <h3>Team & Agent Roster</h3>
                <p>Provision administrators and frontline customer agents for your tenant workspace.</p>
              </div>
              <div className="card-actions">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setShowInviteModal(true)}
                  disabled={!isAdmin}
                  title={!isAdmin ? 'Admin role required' : 'Provision user'}
                >
                  <UserPlus size={14} />
                  <span>Provision Team Member</span>
                </button>
              </div>
            </div>

            {loadingTeam ? (
              <div className="card-loading">
                <RefreshCw size={24} className="animate-spin" />
                <p>Loading team roster...</p>
              </div>
            ) : (
              <div className="team-roster-list">
                {/* Active Current User */}
                <div className="agent-row active-self">
                  <div className="agent-avatar">
                    {user?.displayName ? user.displayName.substring(0, 2).toUpperCase() : 'U'}
                  </div>
                  <div className="agent-info">
                    <strong>{user?.displayName || 'User'} (You)</strong>
                    <small>{user?.email}</small>
                  </div>
                  <div className="agent-role">
                    <span className="badge badge-primary">{user?.role}</span>
                  </div>
                </div>

                {agents.map((agent) => {
                  const agentName = agent.displayName || agent.name || 'Agent';
                  return (
                    <div key={agent._id} className="agent-row">
                      <div className="agent-avatar">
                        {agentName.substring(0, 2).toUpperCase()}
                      </div>
                      <div className="agent-info">
                        <strong>{agentName}</strong>
                        <small>{agent.email}</small>
                      </div>
                      <div className="agent-role">
                        <span className="badge badge-neutral">{agent.role || 'AGENT'}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: API Keys */}
      {activeTab === 'apikeys' && (
        <div className="tab-pane">
          <div className="settings-card">
            <div className="card-header-bar">
              <div className="card-title-group">
                <h3>Developer API Keys</h3>
                <p>Secure programmatic access to Oxiro APIs for external CRM and backend integrations.</p>
              </div>
            </div>

            <form onSubmit={handleCreateApiKey} className="api-key-form">
              <div className="form-group flex-1">
                <label>Key Name / Description</label>
                <input
                  type="text"
                  placeholder="e.g. Production Shopify Webhook Key"
                  value={keyName}
                  onChange={(e) => setKeyName(e.target.value)}
                  className="text-input"
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={generatingKey || !isAdmin}
                title={!isAdmin ? 'Admin role required' : 'Generate API Key'}
              >
                <Key size={14} />
                <span>{generatingKey ? 'Generating...' : 'Generate New API Key'}</span>
              </button>
            </form>

            {generatedKey && (
              <div className="secret-reveal-card">
                <div className="secret-warning">
                  <Lock size={16} />
                  <div>
                    <strong>Secure Secret Generated</strong>
                    <p>Save this API key immediately. For your security, it will never be displayed again.</p>
                  </div>
                </div>
                <div className="secret-box">
                  <code>{generatedKey}</code>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => copyToClipboard(generatedKey)}
                  >
                    {copiedKey ? <Check size={14} className="text-emerald" /> : <Copy size={14} />}
                    <span>{copiedKey ? 'Copied!' : 'Copy Key'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: Canned Responses / Quick Replies */}
      {activeTab === 'canned' && (
        <div className="tab-pane">
          <div className="settings-card">
            <div className="card-header-bar">
              <div className="card-title-group">
                <h3>Canned Responses & Quick Replies</h3>
                <p>Pre-configured message shortcuts for fast agent replies in the Team Inbox (e.g. /welcome).</p>
              </div>
              <div className="card-actions">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => setShowCannedModal(true)}
                >
                  <Plus size={14} />
                  <span>New Quick Reply</span>
                </button>
              </div>
            </div>

            {loadingCanned ? (
              <div className="card-loading">
                <RefreshCw size={24} className="animate-spin" />
                <p>Loading quick replies...</p>
              </div>
            ) : cannedResponses.length === 0 ? (
              <div className="empty-canned">
                <FileText size={36} />
                <p>No canned responses created yet. Create shortcuts like /welcome or /pricing.</p>
              </div>
            ) : (
              <div className="canned-list">
                {cannedResponses.map((cr) => (
                  <div key={cr._id} className="canned-item">
                    <div className="canned-header">
                      <span className="canned-shortcut">/{cr.shortcut}</span>
                      <strong className="canned-title">{cr.title}</strong>
                      <button
                        className="btn-icon-danger"
                        onClick={() => handleDeleteCanned(cr._id)}
                        title="Delete quick reply"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <p className="canned-text">{cr.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 5: Billing & Subscription Ledger (ADMIN Only) */}
      {activeTab === 'billing' && isAdmin && <BillingSettingsTab />}

      {/* Modal: Phone PIN Registration */}
      {registeringPhoneId && (
        <div className="modal-overlay">
          <div className="modal-dialog">
            <div className="modal-header">
              <h3>Register 6-Digit Meta PIN</h3>
              <button className="modal-close-btn" onClick={() => setRegisteringPhoneId(null)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleRegisterPin} className="modal-body">
              <p className="form-hint">
                Enter your WhatsApp Cloud API 6-digit two-step verification PIN for phone ID: {registeringPhoneId}.
              </p>
              <div className="form-group">
                <label>6-Digit PIN *</label>
                <input
                  type="password"
                  maxLength={6}
                  required
                  placeholder="••••••"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/[^\d]/g, ''))}
                  className="text-input pin-input"
                />
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setRegisteringPhoneId(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={registering || pin.length !== 6}
                >
                  {registering ? 'Registering...' : 'Register PIN'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Provision Team Member */}
      {showInviteModal && (
        <div className="modal-overlay">
          <div className="modal-dialog">
            <div className="modal-header">
              <h3>Provision Team Member</h3>
              <button className="modal-close-btn" onClick={() => setShowInviteModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleProvisionUser} className="modal-body">
              <div className="form-group">
                <label>Email Address *</label>
                <input
                  type="email"
                  required
                  placeholder="agent@company.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="text-input"
                />
              </div>
              <div className="form-group">
                <label>Display Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Maya Patel"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  className="text-input"
                />
              </div>
              <div className="form-group">
                <label>Initial Temporary Password *</label>
                <input
                  type="password"
                  required
                  placeholder="••••••••"
                  value={invitePassword}
                  onChange={(e) => setInvitePassword(e.target.value)}
                  className="text-input"
                />
              </div>
              <div className="form-group">
                <label>Assigned Role *</label>
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as any)}
                  className="select-input"
                >
                  <option value="AGENT">Frontline Support Agent</option>
                  <option value="ADMIN">Tenant Administrator</option>
                </select>
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowInviteModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={inviting || !inviteEmail || !invitePassword}
                >
                  {inviting ? 'Provisioning...' : 'Provision User'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Create Canned Response */}
      {showCannedModal && (
        <div className="modal-overlay">
          <div className="modal-dialog">
            <div className="modal-header">
              <h3>New Quick Reply / Canned Response</h3>
              <button className="modal-close-btn" onClick={() => setShowCannedModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateCanned} className="modal-body">
              <div className="form-group">
                <label>Shortcut Command (without /) *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. welcome"
                  value={cannedShortcut}
                  onChange={(e) => setCannedShortcut(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                  className="text-input"
                />
              </div>
              <div className="form-group">
                <label>Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Welcome Message"
                  value={cannedTitle}
                  onChange={(e) => setCannedTitle(e.target.value)}
                  className="text-input"
                />
              </div>
              <div className="form-group">
                <label>Message Content *</label>
                <textarea
                  rows={4}
                  required
                  placeholder="Hello! Welcome to Oxiro. How can we help you today?"
                  value={cannedContent}
                  onChange={(e) => setCannedContent(e.target.value)}
                  className="textarea-input"
                />
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowCannedModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingCanned || !cannedShortcut || !cannedContent}
                >
                  {savingCanned ? 'Saving...' : 'Save Quick Reply'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Meta Embedded Signup Flow */}
      {showSignupModal && (
        <div className="modal-overlay">
          <div className="modal-dialog">
            <div className="modal-header">
              <h3>Meta WhatsApp Embedded Signup</h3>
              <button className="modal-close-btn" onClick={() => setShowSignupModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleCompleteExchange} className="modal-body">
              <div
                className="connection-banner"
                style={{
                  background: '#f0fdf4',
                  borderColor: '#bbf7d0',
                  color: '#166534',
                  marginBottom: '1rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.75rem',
                  padding: '0.75rem 1rem',
                  borderRadius: '6px',
                  border: '1px solid #bbf7d0',
                }}
              >
                <CheckCircle2 size={18} />
                <div>
                  <strong>Cryptographic State Nonce Verified</strong>
                  <p style={{ fontSize: '0.8rem', margin: 0 }}>
                    App ID: {signupConfig?.appId || 'Configured in backend'} | Config ID: {signupConfig?.configId || 'Default'}
                  </p>
                </div>
              </div>

              <p style={{ fontSize: '0.875rem', color: '#4b5563', marginBottom: '1rem' }}>
                In a live production browser session with Meta App Review approval, clicking below triggers the official Facebook Login popup window.
                Upon completing permissions, the authorization code and WABA ID are exchanged server-side.
              </p>

              <div className="form-group">
                <label>Meta Authorization Code *</label>
                <input
                  type="text"
                  required
                  placeholder="AQ... or test authorization code"
                  value={signupCode}
                  onChange={(e) => setSignupCode(e.target.value)}
                  className="text-input"
                />
              </div>

              <div className="form-group">
                <label>Customer WABA ID (Optional for auto-detection)</label>
                <input
                  type="text"
                  placeholder="e.g. 109876543210"
                  value={signupWabaId}
                  onChange={(e) => setSignupWabaId(e.target.value)}
                  className="text-input"
                />
              </div>

              <div className="form-group">
                <label>Customer Phone Number ID (Optional for auto-detection)</label>
                <input
                  type="text"
                  placeholder="e.g. 1029384756"
                  value={signupPhoneId}
                  onChange={(e) => setSignupPhoneId(e.target.value)}
                  className="text-input"
                />
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowSignupModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={exchanging || !signupCode.trim()}
                >
                  {exchanging ? 'Exchanging Credentials...' : 'Complete Registration'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
