import React, { useState, useEffect, useCallback } from 'react';
import {
  MessageSquare,
  Users,
  Key,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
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
  Send,
  Eye,
  EyeOff,
  PowerOff,
  Info,
  HelpCircle,
  SendHorizonal,
} from 'lucide-react';
import { api } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type { WhatsAppOnboardingStatus, Agent, CannedResponse, AccountHealthVerificationResult } from '../../types';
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
  const [healthResult, setHealthResult] = useState<AccountHealthVerificationResult | null>(null);
  const [showRawDiag, setShowRawDiag] = useState(false);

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

  // Meta Developer Test Number State
  const [testAccessToken, setTestAccessToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [testPhoneId, setTestPhoneId] = useState('');
  const [testWabaId, setTestWabaId] = useState('');
  const [testLabel, setTestLabel] = useState('');
  const [connectingTest, setConnectingTest] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  // Credential Rotation / Reconnect Modal State
  const [showReconnectModal, setShowReconnectModal] = useState(false);
  const [reconnectToken, setReconnectToken] = useState('');
  const [showReconnectToken, setShowReconnectToken] = useState(false);
  const [rotatingToken, setRotatingToken] = useState(false);

  // Explicit Test Message Send Modal State
  const [showTestSendModal, setShowTestSendModal] = useState(false);
  const [testRecipientPhone, setTestRecipientPhone] = useState('');
  const [testMessageText, setTestMessageText] = useState('Hello from Oxiro! Your WhatsApp Cloud API test number is successfully connected.');
  const [sendingTest, setSendingTest] = useState(false);
  const [testSendResult, setTestSendResult] = useState<{ messageId: string; recipientId: string } | null>(null);

  // Alerts
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Load WhatsApp Status (Supports silent refresh without unmounting connected view)
  const loadChannelStatus = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoadingChannel(true);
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
      if (!silent) setLoadingChannel(false);
    }
  }, []);

  // Run On-Demand Account Health Check (Strictly read-only diagnostic)
  const handleCheckHealth = async () => {
    if (!isAdmin) return;
    try {
      setHealthChecking(true);
      setError(null);
      setActionSuccess(null);
      const res = await api.onboarding.checkHealth({
        accountId: channelStatus?.account?.id,
        wabaId: channelStatus?.account?.wabaId,
      });
      const resultData = (res.health || res) as AccountHealthVerificationResult;
      setHealthResult(resultData);
      if (res.success && res.healthStatus !== 'EXPIRED' && !res.reconnectionRequired) {
        setActionSuccess('WhatsApp Cloud API account health check completed successfully.');
      } else {
        const errorDetail =
          res.reconnectionReason ||
          res.error ||
          (res.healthStatus === 'EXPIRED'
            ? 'The WhatsApp access token has expired and requires renewal.'
            : 'WhatsApp health check detected that the access token requires renewal or re-authorization.');
        setError(`WhatsApp health check warning: ${errorDetail}`);
      }
      await loadChannelStatus(true);
    } catch (err: any) {
      setError(err.message || 'WhatsApp health check failed');
    } finally {
      setHealthChecking(false);
    }
  };

  // Rotate / Update Meta Access Token & Reconnect
  const handleRotateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reconnectToken.trim() || !isAdmin) return;
    try {
      setRotatingToken(true);
      setError(null);
      const res = await api.onboarding.connectTestAccount({
        accessToken: reconnectToken.trim(),
        phoneNumberId: testPhoneId || channelStatus?.phoneNumbers?.[0]?.phoneNumberId || '',
        wabaId: testWabaId || channelStatus?.account?.wabaId || '',
        label: testLabel || channelStatus?.account?.name || 'Meta Developer Test Account',
      });
      if (res.success) {
        setActionSuccess('WhatsApp Cloud API access token updated and reconnected successfully!');
        setShowReconnectModal(false);
        setReconnectToken('');
        await loadChannelStatus(true);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to update access token');
    } finally {
      setRotatingToken(false);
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

  // Connect Meta Developer Test Account
  const handleConnectTestAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !testAccessToken.trim() || !testPhoneId.trim() || !testWabaId.trim()) return;
    try {
      setConnectingTest(true);
      setError(null);
      const res = await api.onboarding.connectTestAccount({
        accessToken: testAccessToken.trim(),
        phoneNumberId: testPhoneId.trim(),
        wabaId: testWabaId.trim(),
        label: testLabel.trim() || undefined,
      });
      if (res.success) {
        setActionSuccess('Meta Developer Test Number successfully verified, encrypted, and connected!');
        setTestAccessToken('');
        setTestPhoneId('');
        setTestWabaId('');
        setTestLabel('');
        await loadChannelStatus();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to connect Meta Developer Test Account');
    } finally {
      setConnectingTest(false);
    }
  };

  // Disconnect WhatsApp Account
  const handleDisconnectAccount = async () => {
    if (!isAdmin) return;
    if (!window.confirm('Are you sure you want to disconnect this WhatsApp Business Account? This will pause outbound messaging and webhook synchronization until reconnected.')) {
      return;
    }
    try {
      setDisconnecting(true);
      setError(null);
      const res = await api.onboarding.disconnectAccount();
      if (res.success) {
        setActionSuccess('WhatsApp account disconnected successfully.');
        setHealthResult(null);
        await loadChannelStatus();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to disconnect WhatsApp account');
    } finally {
      setDisconnecting(false);
    }
  };

  // Send Explicit Test Message
  const handleSendTestMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !testRecipientPhone.trim()) return;
    try {
      setSendingTest(true);
      setError(null);
      setTestSendResult(null);
      const res = await api.onboarding.sendTestMessage({
        recipientPhone: testRecipientPhone.trim(),
        messageText: testMessageText.trim(),
      });
      if (res.success) {
        setTestSendResult(res);
        setActionSuccess(`Test WhatsApp message sent successfully! Provider Message ID: ${res.messageId}`);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to send test message');
    } finally {
      setSendingTest(false);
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
              <div className="card-actions" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                {(channelStatus?.connected || (channelStatus?.account && channelStatus.account.status === 'CONNECTED')) && isAdmin && (
                  <>
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setShowTestSendModal(true);
                        setTestSendResult(null);
                      }}
                      title="Send a live test message to a verified recipient"
                    >
                      <SendHorizonal size={14} />
                      <span>Send Test Message</span>
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        if (channelStatus.account?.wabaId) setTestWabaId(channelStatus.account.wabaId);
                        if (channelStatus.phoneNumbers?.[0]?.phoneNumberId) setTestPhoneId(channelStatus.phoneNumbers[0].phoneNumberId);
                        setShowReconnectModal(true);
                      }}
                      title="Rotate or update Meta developer access token"
                    >
                      <Key size={14} />
                      <span>Update Token</span>
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={handleDisconnectAccount}
                      disabled={disconnecting}
                      style={{ color: '#ef4444', borderColor: '#fca5a5' }}
                      title="Disconnect WhatsApp Account"
                    >
                      <PowerOff size={14} />
                      <span>{disconnecting ? 'Disconnecting...' : 'Disconnect'}</span>
                    </button>
                  </>
                )}
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={handleCheckHealth}
                  disabled={healthChecking || !isAdmin}
                  title={!isAdmin ? 'Admin role required' : 'Check credential health'}
                >
                  <HeartPulse size={14} className={healthChecking ? 'animate-spin' : ''} />
                  <span>{healthChecking ? 'Checking...' : 'Run Health Check'}</span>
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => loadChannelStatus(false)}
                  disabled={loadingChannel}
                  title="Refresh connection status from database"
                >
                  <RefreshCw size={14} className={loadingChannel ? 'animate-spin' : ''} />
                  <span>{loadingChannel ? 'Refreshing...' : 'Refresh Status'}</span>
                </button>
              </div>
            </div>

            {loadingChannel ? (
              <div className="card-loading">
                <RefreshCw size={24} className="animate-spin" />
                <p>Checking channel connectivity...</p>
              </div>
            ) : (channelStatus?.connected || (channelStatus?.account && channelStatus.account.status === 'CONNECTED')) ? (
              <div className="connected-channel-view">
                <div className="connection-banner connection-active">
                  <CheckCircle2 size={20} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <strong>WhatsApp Business Account Connected</strong>
                      {channelStatus.account?.credentialMetadata?.credentialSource === 'MANUAL' && (
                        <span className="badge badge-warning" style={{ fontSize: '0.7rem', padding: '0.15rem 0.5rem' }}>
                          DEVELOPER TEST NUMBER
                        </span>
                      )}
                    </div>
                    <span className="waba-id-text">
                      WABA ID: {channelStatus.account?.wabaId || 'Registered'}
                      {channelStatus.account?.name ? ` • ${channelStatus.account.name}` : ''}
                    </span>
                  </div>
                  <span className={`badge ${
                    channelStatus.account?.health?.healthStatus === 'HEALTHY'
                      ? 'badge-success'
                      : channelStatus.account?.health?.healthStatus === 'EXPIRED'
                      ? 'badge-warning'
                      : 'badge-danger'
                  }`}>
                    {channelStatus.account?.health?.healthStatus || 'HEALTHY'}
                  </span>
                </div>

                {/* Prominent Actionable Warning when Token Expired or Reconnection Required */}
                {(channelStatus.account?.health?.reconnectionRequired || channelStatus.account?.health?.healthStatus === 'EXPIRED') && (
                  <div className="token-expiry-alert-prominent" style={{
                    background: 'rgba(239, 68, 68, 0.12)',
                    border: '1px solid rgba(239, 68, 68, 0.4)',
                    borderRadius: '8px',
                    padding: '1rem',
                    marginTop: '1rem',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.75rem',
                  }}>
                    <AlertCircle size={20} style={{ color: '#ef4444', flexShrink: 0, marginTop: '2px' }} />
                    <div style={{ flex: 1 }}>
                      <strong style={{ color: '#fca5a5', fontSize: '0.95rem' }}>
                        {channelStatus.account.health?.healthStatus === 'EXPIRED' ? 'Access Token Expired' : 'Reconnection Required'}
                      </strong>
                      <p style={{ margin: '0.25rem 0 0.5rem 0', color: '#e2e8f0', fontSize: '0.875rem' }}>
                        {channelStatus.account.health?.reconnectionReason || 'Access token expired. Generate a fresh Meta access token and reconnect.'}
                      </p>
                      {isAdmin && (
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          onClick={() => {
                            if (channelStatus.account?.wabaId) setTestWabaId(channelStatus.account.wabaId);
                            if (channelStatus.phoneNumbers?.[0]?.phoneNumberId) setTestPhoneId(channelStatus.phoneNumbers[0].phoneNumberId);
                            setShowReconnectModal(true);
                          }}
                          style={{ marginTop: '0.25rem' }}
                        >
                          <Key size={12} style={{ marginRight: '4px' }} />
                          Update Access Token &amp; Reconnect
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {channelStatus.account?.credentialMetadata?.credentialSource === 'MANUAL' && (
                  <div className="token-expiry-warning">
                    <Info size={18} style={{ flexShrink: 0 }} />
                    <div>
                      <strong>Temporary Meta Developer Access Token Active</strong>
                      <p>
                        Connected using a Meta Cloud API Developer Test Token. Meta temporary access tokens expire after 24 hours.
                        {channelStatus.account.credentialMetadata.expiresAt && (
                          <span> (Estimated expiry: {new Date(channelStatus.account.credentialMetadata.expiresAt).toLocaleString()}). </span>
                        )}
                        When it expires, generate a fresh token from Meta App Dashboard &gt; WhatsApp &gt; API Setup and reconnect.
                      </p>
                    </div>
                  </div>
                )}

                {healthResult && (
                  <div className="health-diagnostics-card" data-testid="health-diagnostics-card">
                    <div className="diag-header-bar">
                      <div className="diag-header-title">
                        <HeartPulse size={16} className="diag-icon-pulse" />
                        <strong>WhatsApp Cloud API Health Diagnostics</strong>
                        {healthResult.healthStatus && (
                          <span
                            className={`health-status-badge badge-${healthResult.healthStatus.toLowerCase()}`}
                            data-testid="health-status-badge"
                          >
                            {healthResult.healthStatus}
                          </span>
                        )}
                      </div>
                      <div className="diag-header-actions">
                        {healthResult.lastCheckedAt && (
                          <span className="diag-timestamp">
                            Checked: {new Date(healthResult.lastCheckedAt).toLocaleTimeString()}
                          </span>
                        )}
                        <button
                          type="button"
                          className="btn-diag-dismiss"
                          onClick={() => setHealthResult(null)}
                          title="Dismiss diagnostics"
                          aria-label="Dismiss diagnostics"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>

                    {healthResult.checks ? (
                      <div className="diag-grid">
                        {Object.entries(healthResult.checks).map(([key, check]) => {
                          if (!check) return null;
                          const statusClass = (check.status || 'unknown').toLowerCase();
                          return (
                            <div
                              key={key}
                              className={`diag-item-card diag-status-${statusClass}`}
                              data-testid={`diag-check-${key}`}
                            >
                              <div className="diag-item-top">
                                <div className="diag-item-info">
                                  <div className="diag-item-name">{check.name || key}</div>
                                  <div className="diag-item-message">{check.message}</div>
                                </div>
                                <span className={`diag-pill pill-${statusClass}`}>
                                  {check.status === 'HEALTHY' && <CheckCircle2 size={12} />}
                                  {check.status === 'WARNING' && <AlertTriangle size={12} />}
                                  {check.status === 'FAILED' && <AlertCircle size={12} />}
                                  {check.status === 'UNAVAILABLE' && <HelpCircle size={12} />}
                                  <span>{check.status}</span>
                                </span>
                              </div>
                              {check.details && Object.keys(check.details).length > 0 && (
                                <div className="diag-item-details">
                                  {Object.entries(check.details).map(([k, v]) => (
                                    <span key={k} className="diag-detail-chip">
                                      <span className="diag-chip-label">{k}:</span>
                                      <span className="diag-chip-val">
                                        {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="diag-summary-box">
                        <p className="diag-item-message">
                          {healthResult.message ||
                            (typeof healthResult.status === 'string'
                              ? `Status: ${healthResult.status}`
                              : 'Health check returned results successfully.')}
                        </p>
                      </div>
                    )}

                    <div className="diag-raw-toggle">
                      <button
                        type="button"
                        className="btn-diag-raw"
                        onClick={() => setShowRawDiag(!showRawDiag)}
                      >
                        {showRawDiag ? 'Hide Raw Details' : 'View Raw Diagnostics JSON'}
                      </button>
                      {showRawDiag && (
                        <pre className="diag-raw-pre">{JSON.stringify(healthResult, null, 2)}</pre>
                      )}
                    </div>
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

                {/* Webhook Configuration Details */}
                <div className="webhook-info-box">
                  <div className="webhook-info-header">
                    <Radio size={16} />
                    <strong>Webhook Ingestion & Routing</strong>
                  </div>
                  <p>
                    Inbound WhatsApp messages and delivery statuses are routed through Oxiro's webhook endpoint.
                    For local testing, expose port 5001 using a public tunnel (e.g. ngrok or Cloudflare Tunnel).
                  </p>
                  <div className="webhook-details-grid">
                    <div className="webhook-detail-item">
                      <label>Callback URL</label>
                      <code>https://&lt;your-public-tunnel&gt;/webhooks/whatsapp</code>
                    </div>
                    <div className="webhook-detail-item">
                      <label>Verify Token</label>
                      <code>WHATSAPP_WEBHOOK_VERIFY_TOKEN (configured server-side)</code>
                    </div>
                    <div className="webhook-detail-item">
                      <label>Subscribed Webhook Fields</label>
                      <code>messages</code>
                    </div>
                  </div>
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

                {/* Option 1: Meta Developer Test Number (Local / Dev Testing) */}
                {channelStatus?.allowDevTestConnection !== false && (
                  <div className="dev-test-connection-card">
                    <div className="dev-test-card-header">
                      <div className="dev-test-header-text">
                        <h4>Connect Meta Developer Test Number (Local Testing)</h4>
                        <p>
                          Enter your Meta-provided WhatsApp Cloud API test number credentials from the Meta App Dashboard (WhatsApp &gt; API Setup).
                          Tokens are encrypted at rest with AES-256-GCM and never exposed to the browser.
                        </p>
                      </div>
                      <span className="badge badge-dev">DEV / TEST ONLY</span>
                    </div>

                    <form onSubmit={handleConnectTestAccount} className="dev-test-form">
                      <div className="form-group">
                        <label>
                          Meta Developer Temporary Access Token *
                          <span className="label-hint">(Never stored in plaintext; masked upon save)</span>
                        </label>
                        <div className="password-input-wrapper">
                          <input
                            type={showToken ? 'text' : 'password'}
                            required
                            placeholder="EAAB... (Paste temporary token from Meta API Setup)"
                            value={testAccessToken}
                            onChange={(e) => setTestAccessToken(e.target.value)}
                            className="text-input"
                            autoComplete="off"
                          />
                          <button
                            type="button"
                            className="token-toggle-btn"
                            onClick={() => setShowToken(!showToken)}
                            title={showToken ? 'Hide token' : 'Show token'}
                          >
                            {showToken ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        </div>
                      </div>

                      <div className="form-row-grid">
                        <div className="form-group">
                          <label>Phone Number ID *</label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. 1303957239475438"
                            value={testPhoneId}
                            onChange={(e) => setTestPhoneId(e.target.value)}
                            className="text-input"
                          />
                        </div>

                        <div className="form-group">
                          <label>WhatsApp Business Account ID (WABA ID) *</label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. 2051657052221590"
                            value={testWabaId}
                            onChange={(e) => setTestWabaId(e.target.value)}
                            className="text-input"
                          />
                        </div>
                      </div>

                      <div className="form-group">
                        <label>Optional Connection Label</label>
                        <input
                          type="text"
                          placeholder="e.g. Meta Developer Test Number (Dev Team)"
                          value={testLabel}
                          onChange={(e) => setTestLabel(e.target.value)}
                          className="text-input"
                        />
                      </div>

                      <div className="dev-test-callout">
                        <HelpCircle size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
                        <div style={{ fontSize: '0.8rem', lineHeight: '1.4' }}>
                          <strong>Testing Checklist:</strong>
                          <ol style={{ margin: '0.25rem 0 0 1.25rem', padding: 0 }}>
                            <li>Add your personal WhatsApp number to Meta's 'To' recipient test list in Meta App Dashboard.</li>
                            <li>Meta developer test tokens expire after 24 hours; generate a fresh token whenever expired.</li>
                            <li>Clicking below will verify Phone Number &amp; WABA ownership server-side via Graph API before connecting.</li>
                          </ol>
                        </div>
                      </div>

                      <div className="form-actions" style={{ marginTop: '0.5rem' }}>
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={connectingTest || !testAccessToken.trim() || !testPhoneId.trim() || !testWabaId.trim() || !isAdmin}
                        >
                          <CheckCircle2 size={15} />
                          <span>{connectingTest ? 'Verifying & Connecting...' : 'Connect Meta Test Number'}</span>
                        </button>
                      </div>
                    </form>
                  </div>
                )}

                {/* Option 2: Meta Embedded Signup (Production / Real Customer Onboarding) */}
                <div className="onboarding-instructions">
                  <h4>Meta Embedded Signup (Standard Production Flow)</h4>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '0.75rem' }}>
                    Use Embedded Signup for onboarding standard customer WhatsApp Business Accounts via Facebook Login.
                  </p>
                  <ol>
                    <li>Ensure you have a verified Meta Business Manager account.</li>
                    <li>Have a clean, unassigned phone number ready to receive SMS/Voice OTP verification.</li>
                    <li>Clicking connect will launch the Meta Embedded Signup modal.</li>
                  </ol>
                  <button
                    className="btn btn-secondary"
                    disabled={!isAdmin || signupLoading}
                    title={!isAdmin ? 'Admin role required' : 'Launch Meta Embedded Signup'}
                    onClick={handleLaunchEmbeddedSignup}
                  >
                    <ExternalLink size={15} />
                    <span>{signupLoading ? 'Connecting...' : 'Launch Meta Embedded Signup'}</span>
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

      {/* Modal: Explicit Send Test Message */}
      {showTestSendModal && (
        <div className="modal-overlay">
          <div className="modal-dialog">
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <SendHorizonal size={18} style={{ color: 'var(--primary-color)' }} />
                <h3>Send WhatsApp Test Message</h3>
              </div>
              <button className="modal-close-btn" onClick={() => setShowTestSendModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSendTestMessage} className="modal-body">
              <div className="connection-banner" style={{ background: 'var(--bg-primary)', padding: '0.75rem 1rem' }}>
                <Info size={16} style={{ flexShrink: 0 }} />
                <p style={{ fontSize: '0.8rem', margin: 0, color: 'var(--text-secondary)' }}>
                  For Meta Developer Test accounts, messages can only be delivered to numbers explicitly added to your
                  <strong> 'To' recipient test list</strong> in Meta App Dashboard &gt; WhatsApp &gt; API Setup.
                </p>
              </div>

              {testSendResult && (
                <div
                  className="connection-banner"
                  style={{
                    background: '#f0fdf4',
                    borderColor: '#bbf7d0',
                    color: '#166534',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.75rem 1rem',
                  }}
                >
                  <CheckCircle2 size={18} />
                  <div>
                    <strong>Message Delivered to Provider!</strong>
                    <p style={{ fontSize: '0.75rem', margin: 0, fontFamily: 'monospace' }}>
                      ID: {testSendResult.messageId}
                    </p>
                  </div>
                </div>
              )}

              <div className="form-group">
                <label>Recipient WhatsApp Phone Number *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. +1 555 123 4567 or 919876543210"
                  value={testRecipientPhone}
                  onChange={(e) => setTestRecipientPhone(e.target.value)}
                  className="text-input"
                />
                <small style={{ color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
                  Include country code with no punctuation or spaces.
                </small>
              </div>

              <div className="form-group">
                <label>Test Message Body *</label>
                <textarea
                  rows={3}
                  required
                  value={testMessageText}
                  onChange={(e) => setTestMessageText(e.target.value)}
                  className="textarea-input"
                />
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowTestSendModal(false)}
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={sendingTest || !testRecipientPhone.trim() || !testMessageText.trim()}
                >
                  <Send size={14} />
                  <span>{sendingTest ? 'Sending Message...' : 'Send Test Message'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Update Access Token & Reconnect (Credential Rotation) */}
      {showReconnectModal && (
        <div className="modal-overlay">
          <div className="modal-dialog">
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Key size={18} style={{ color: 'var(--primary-color)' }} />
                <h3>Update Access Token &amp; Reconnect</h3>
              </div>
              <button className="modal-close-btn" onClick={() => setShowReconnectModal(false)}>
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleRotateToken} className="modal-body">
              <div className="connection-banner" style={{ background: 'var(--bg-primary)', padding: '0.75rem 1rem' }}>
                <Info size={16} style={{ flexShrink: 0 }} />
                <p style={{ fontSize: '0.8rem', margin: 0, color: 'var(--text-secondary)' }}>
                  Meta temporary developer access tokens expire every 24 hours. Paste a fresh token from Meta App Dashboard &gt; WhatsApp &gt; API Setup to renew the connection without resetting your account setup.
                </p>
              </div>

              <div className="form-group">
                <label>
                  Fresh Meta Developer Access Token *
                  <span className="label-hint">(Encrypted server-side with AES-256-GCM)</span>
                </label>
                <div className="password-input-wrapper">
                  <input
                    type={showReconnectToken ? 'text' : 'password'}
                    required
                    placeholder="EAAB... (Paste fresh temporary access token)"
                    value={reconnectToken}
                    onChange={(e) => setReconnectToken(e.target.value)}
                    className="text-input"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    className="token-toggle-btn"
                    onClick={() => setShowReconnectToken(!showReconnectToken)}
                    title={showReconnectToken ? 'Hide token' : 'Show token'}
                  >
                    {showReconnectToken ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div className="form-row-grid">
                <div className="form-group">
                  <label>Phone Number ID</label>
                  <input
                    type="text"
                    value={testPhoneId || channelStatus?.phoneNumbers?.[0]?.phoneNumberId || ''}
                    onChange={(e) => setTestPhoneId(e.target.value)}
                    className="text-input"
                    placeholder="e.g. 1303957239475438"
                    required
                  />
                </div>
                <div className="form-group">
                  <label>WABA ID</label>
                  <input
                    type="text"
                    value={testWabaId || channelStatus?.account?.wabaId || ''}
                    onChange={(e) => setTestWabaId(e.target.value)}
                    className="text-input"
                    placeholder="e.g. 2051657052221590"
                    required
                  />
                </div>
              </div>

              <div className="modal-footer">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowReconnectModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={rotatingToken || !reconnectToken.trim()}
                >
                  <RefreshCw size={14} className={rotatingToken ? 'animate-spin' : ''} />
                  <span>{rotatingToken ? 'Verifying & Reconnecting...' : 'Save & Reconnect'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
