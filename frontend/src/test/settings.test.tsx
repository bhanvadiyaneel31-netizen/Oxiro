import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsView } from '../components/settings/SettingsView';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { WhatsAppOnboardingStatus } from '../types';

vi.mock('../api/client', () => ({
  api: {
    onboarding: {
      getStatus: vi.fn(),
      checkHealth: vi.fn(),
      registerPhoneNumber: vi.fn(),
      getConfig: vi.fn(),
      connectTestAccount: vi.fn(),
      disconnectAccount: vi.fn(),
      sendTestMessage: vi.fn(),
    },
    inbox: {
      listAgents: vi.fn(),
      listCannedResponses: vi.fn(),
      createCannedResponse: vi.fn(),
      deleteCannedResponse: vi.fn(),
    },
    auth: {
      provisionUser: vi.fn(),
      createApiKey: vi.fn(),
    },
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

const mockChannelStatus: WhatsAppOnboardingStatus = {
  connected: true,
  account: {
    wabaId: 'waba-prod-9988',
    status: 'ACTIVE',
    health: {
      healthStatus: 'HEALTHY',
      consecutiveFailures: 0,
      reconnectionRequired: false,
    },
  },
  phoneNumbers: [
    {
      _id: 'pn-1',
      phoneNumberId: 'phone-meta-101',
      displayPhoneNumber: '+91 98765 43210',
      verifiedName: 'Oxiro Support Official',
      status: 'ACTIVE',
    },
  ],
};

describe('SettingsView Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (useAuth as any).mockReturnValue({
      user: { id: 'u1', email: 'admin@oxiro.com', role: 'ADMIN', displayName: 'Admin User' },
      tenant: { id: 't1', name: 'Oxiro Retail Ltd' },
    });
    (api.onboarding.getStatus as any).mockResolvedValue({
      success: true,
      data: mockChannelStatus,
    });
    (api.inbox.listAgents as any).mockResolvedValue({
      success: true,
      agents: [
        { _id: 'ag-1', name: 'Maya Agent', email: 'maya@oxiro.com', role: 'AGENT' },
      ],
    });
    (api.inbox.listCannedResponses as any).mockResolvedValue({
      success: true,
      cannedResponses: [
        { _id: 'cr-1', shortcut: 'welcome', title: 'Welcome Message', content: 'Welcome to Oxiro!' },
      ],
    });
  });

  it('renders WhatsApp channel status and registered phone numbers', async () => {
    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('WhatsApp Business Account Connected')).toBeInTheDocument();
      expect(screen.getByText(/WABA ID: waba-prod-9988/)).toBeInTheDocument();
      expect(screen.getByText('+91 98765 43210')).toBeInTheDocument();
      expect(screen.getByText('Oxiro Support Official')).toBeInTheDocument();
    });
  });

  it('runs on-demand health check for Meta Cloud API credentials', async () => {
    (api.onboarding.checkHealth as any).mockResolvedValue({
      success: true,
      health: { status: 'HEALTHY', wabaValid: true, tokenValid: true },
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Run Health Check')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Run Health Check'));

    await waitFor(() => {
      expect(api.onboarding.checkHealth).toHaveBeenCalled();
      expect(
        screen.getByText(/WhatsApp Cloud API account health check completed successfully/i)
      ).toBeInTheDocument();
    });
  });

  it('renders multi-point diagnostic checks with badges and details when health check returns full payload', async () => {
    (api.onboarding.checkHealth as any).mockResolvedValue({
      success: true,
      healthStatus: 'HEALTHY',
      reconnectionRequired: false,
      lastCheckedAt: new Date().toISOString(),
      checks: {
        tokenValidity: {
          name: 'Access Token Validity',
          status: 'HEALTHY',
          message: 'Valid Meta Cloud API access token with business messaging permissions.',
          details: { valid: true },
        },
        wabaAccess: {
          name: 'WABA Accessibility',
          status: 'HEALTHY',
          message: 'WABA ID waba-prod-9988 is accessible. Review status: APPROVED.',
          details: { currency: 'USD', reviewStatus: 'APPROVED' },
        },
        phoneNumberAccess: {
          name: 'Phone Number Accessibility',
          status: 'HEALTHY',
          message: 'Verified name: Oxiro Support Official, Quality: GREEN.',
          details: { qualityRating: 'GREEN' },
        },
        registeredNumbers: {
          name: 'Registered Phone Numbers',
          status: 'HEALTHY',
          message: '1 registered number(s) saved in configuration.',
          details: { count: 1 },
        },
        permissions: {
          name: 'WhatsApp Permissions',
          status: 'HEALTHY',
          message: 'Required permissions whatsapp_business_messaging and whatsapp_business_management granted.',
          details: { messaging: true, management: true },
        },
        webhookSubscription: {
          name: 'Webhook Subscription',
          status: 'HEALTHY',
          message: 'App is subscribed to WABA webhooks (1 subscribed app found).',
          details: { subscribedAppsCount: 1 },
        },
      },
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Run Health Check')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Run Health Check'));

    await waitFor(() => {
      expect(screen.getByTestId('health-diagnostics-card')).toBeInTheDocument();
      expect(screen.getByTestId('health-status-badge')).toHaveTextContent('HEALTHY');
      expect(screen.getByTestId('diag-check-tokenValidity')).toBeInTheDocument();
      expect(screen.getByText('Access Token Validity')).toBeInTheDocument();
      expect(screen.getByText('WABA Accessibility')).toBeInTheDocument();
      expect(screen.getByText('Phone Number Accessibility')).toBeInTheDocument();
      expect(screen.getByText('Registered Phone Numbers')).toBeInTheDocument();
      expect(screen.getByText('WhatsApp Permissions')).toBeInTheDocument();
      expect(screen.getByText('Webhook Subscription')).toBeInTheDocument();
      expect(screen.getByText(/Oxiro Support Official, Quality: GREEN/)).toBeInTheDocument();
    });

    // Test toggle raw details
    const toggleRawBtn = screen.getByText('View Raw Diagnostics JSON');
    fireEvent.click(toggleRawBtn);
    expect(screen.getByText('Hide Raw Details')).toBeInTheDocument();

    // Test dismiss diagnostics
    const dismissBtn = screen.getByRole('button', { name: /Dismiss diagnostics/i });
    fireEvent.click(dismissBtn);
    expect(screen.queryByTestId('health-diagnostics-card')).not.toBeInTheDocument();
  });

  it('renders warning badges and messages when health check reveals non-fatal issues', async () => {
    (api.onboarding.checkHealth as any).mockResolvedValue({
      success: true,
      healthStatus: 'DEGRADED',
      reconnectionRequired: false,
      lastCheckedAt: new Date().toISOString(),
      checks: {
        tokenValidity: {
          name: 'Access Token Validity',
          status: 'HEALTHY',
          message: 'Token is valid.',
        },
        wabaAccess: {
          name: 'WABA Accessibility',
          status: 'HEALTHY',
          message: 'WABA is reachable.',
        },
        phoneNumberAccess: {
          name: 'Phone Number Accessibility',
          status: 'WARNING',
          message: 'Phone number quality rating is YELLOW.',
          details: { qualityRating: 'YELLOW' },
        },
        registeredNumbers: {
          name: 'Registered Phone Numbers',
          status: 'HEALTHY',
          message: '1 number configured.',
        },
        permissions: {
          name: 'WhatsApp Permissions',
          status: 'HEALTHY',
          message: 'All permissions granted.',
        },
        webhookSubscription: {
          name: 'Webhook Subscription',
          status: 'WARNING',
          message: 'Could not verify webhook subscription directly.',
        },
      },
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Run Health Check')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Run Health Check'));

    await waitFor(() => {
      expect(screen.getByTestId('health-diagnostics-card')).toBeInTheDocument();
      expect(screen.getByTestId('health-status-badge')).toHaveTextContent('DEGRADED');
      expect(screen.getByTestId('diag-check-phoneNumberAccess')).toHaveClass('diag-status-warning');
      expect(screen.getByText('Phone number quality rating is YELLOW.')).toBeInTheDocument();
    });
  });

  it('registers 6-digit phone number PIN', async () => {
    (api.onboarding.registerPhoneNumber as any).mockResolvedValue({ success: true });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Set 6-Digit PIN')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Set 6-Digit PIN'));

    await waitFor(() => {
      expect(screen.getByText('Register 6-Digit Meta PIN')).toBeInTheDocument();
    });

    const pinInput = screen.getByPlaceholderText('••••••');
    fireEvent.change(pinInput, { target: { value: '123456' } });

    const submitBtn = screen.getByRole('button', { name: /Register PIN/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.onboarding.registerPhoneNumber).toHaveBeenCalledWith('phone-meta-101', '123456');
      expect(
        screen.getByText(/Phone number registered with Meta Cloud API 6-digit two-step PIN!/i)
      ).toBeInTheDocument();
    });
  });

  it('connects a Meta Developer Test Number from disconnected state', async () => {
    (api.onboarding.getStatus as any).mockResolvedValueOnce({
      success: true,
      data: { connected: false, allowDevTestConnection: true },
    });
    (api.onboarding.connectTestAccount as any).mockResolvedValue({
      success: true,
      account: { wabaId: '2051657052221590', status: 'CONNECTED' },
      number: { phoneNumberId: '1303957239475438', displayPhoneNumber: '+1 555-0199', status: 'CONNECTED' },
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Connect Meta Developer Test Number (Local Testing)')).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/Paste temporary token from Meta API Setup/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/Paste temporary token from Meta API Setup/i), {
      target: { value: 'EAAB_mock_test_token_xyz' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. 1303957239475438'), {
      target: { value: '1303957239475438' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. 2051657052221590'), {
      target: { value: '2051657052221590' },
    });

    const connectBtn = screen.getByRole('button', { name: /Connect Meta Test Number/i });
    fireEvent.click(connectBtn);

    await waitFor(() => {
      expect(api.onboarding.connectTestAccount).toHaveBeenCalledWith({
        accessToken: 'EAAB_mock_test_token_xyz',
        phoneNumberId: '1303957239475438',
        wabaId: '2051657052221590',
        label: undefined,
      });
      expect(
        screen.getByText(/Meta Developer Test Number successfully verified, encrypted, and connected!/i)
      ).toBeInTheDocument();
    });
  });

  it('sends an explicit test message from connected channel view', async () => {
    (api.onboarding.sendTestMessage as any).mockResolvedValue({
      success: true,
      messageId: 'wamid.HBgTEST123456',
      recipientId: '15551234567',
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Send Test Message')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Send Test Message'));

    await waitFor(() => {
      expect(screen.getByText('Send WhatsApp Test Message')).toBeInTheDocument();
    });

    const phoneInput = screen.getByPlaceholderText(/e\.g\. \+1 555 123 4567/i);
    fireEvent.change(phoneInput, { target: { value: '15551234567' } });

    const sendBtn = screen.getAllByRole('button', { name: /Send Test Message/i }).find(
      (btn) => btn.closest('form') !== null
    );
    expect(sendBtn).toBeDefined();
    fireEvent.click(sendBtn!);

    await waitFor(() => {
      expect(api.onboarding.sendTestMessage).toHaveBeenCalledWith({
        recipientPhone: '15551234567',
        messageText: 'Hello from Oxiro! Your WhatsApp Cloud API test number is successfully connected.',
      });
      expect(
        screen.getByText(/Test WhatsApp message sent successfully! Provider Message ID: wamid\.HBgTEST123456/i)
      ).toBeInTheDocument();
    });
  });

  it('disconnects WhatsApp account with confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    (api.onboarding.disconnectAccount as any).mockResolvedValue({ success: true, message: 'Disconnected' });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Disconnect')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Disconnect'));

    await waitFor(() => {
      expect(api.onboarding.disconnectAccount).toHaveBeenCalled();
      expect(screen.getByText(/WhatsApp account disconnected successfully/i)).toBeInTheDocument();
    });
  });

  it('retains connected account details and shows actionable reconnect banner when health check reports expired token', async () => {
    (api.onboarding.checkHealth as any).mockResolvedValue({
      success: false,
      healthStatus: 'EXPIRED',
      reconnectionRequired: true,
      reconnectionReason: 'Access token expired. Generate a fresh Meta access token and reconnect.',
    });

    // Mock getStatus returning the account with EXPIRED health
    (api.onboarding.getStatus as any).mockResolvedValue({
      success: true,
      data: {
        ...mockChannelStatus,
        account: {
          ...mockChannelStatus.account,
          health: {
            healthStatus: 'EXPIRED',
            reconnectionRequired: true,
            reconnectionReason: 'Access token expired. Generate a fresh Meta access token and reconnect.',
          },
        },
      },
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Run Health Check')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Run Health Check'));

    await waitFor(() => {
      expect(api.onboarding.checkHealth).toHaveBeenCalled();
      // Crucial: UI MUST NOT fall back to 'No WhatsApp Business Account Connected'
      expect(screen.queryByText('No WhatsApp Business Account Connected')).not.toBeInTheDocument();
      // Must retain WABA ID and registered phone numbers
      expect(screen.getByText(/WABA ID: waba-prod-9988/)).toBeInTheDocument();
      expect(screen.getByText('+91 98765 43210')).toBeInTheDocument();
      // Must show prominent warning and reconnect action
      expect(screen.getByText(/Access token expired\. Generate a fresh Meta access token and reconnect\./i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Update Access Token & Reconnect/i })).toBeInTheDocument();
    });
  });

  it('refreshes status using dedicated Refresh Status button', async () => {
    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Refresh Status')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Refresh Status'));

    await waitFor(() => {
      expect(api.onboarding.getStatus).toHaveBeenCalled();
      expect(screen.getByText('WhatsApp Business Account Connected')).toBeInTheDocument();
    });
  });

  it('opens credential rotation modal and updates access token', async () => {
    (api.onboarding.connectTestAccount as any).mockResolvedValue({
      success: true,
      account: { wabaId: 'waba-prod-9988', status: 'CONNECTED' },
      number: { phoneNumberId: 'phone-meta-101', status: 'CONNECTED' },
    });

    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Update Token')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Update Token'));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Update Access Token & Reconnect/i })).toBeInTheDocument();
    });

    const tokenInput = screen.getByPlaceholderText(/Paste fresh temporary access token/i);
    fireEvent.change(tokenInput, { target: { value: 'EAAB_new_fresh_token_123' } });

    const submitBtn = screen.getByRole('button', { name: /Save & Reconnect/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.onboarding.connectTestAccount).toHaveBeenCalledWith({
        accessToken: 'EAAB_new_fresh_token_123',
        phoneNumberId: 'phone-meta-101',
        wabaId: 'waba-prod-9988',
        label: 'Meta Developer Test Account',
      });
      expect(screen.getByText(/WhatsApp Cloud API access token updated and reconnected successfully!/i)).toBeInTheDocument();
    });
  });

  it('switches to Team tab and provisions a new agent user', async () => {
    (api.auth.provisionUser as any).mockResolvedValue({
      success: true,
      user: { id: 'u-new', displayName: 'Pooja Verma', email: 'pooja@oxiro.com', role: 'AGENT' },
    });

    render(<SettingsView />);

    // Click Team & Agents tab
    fireEvent.click(screen.getByText('Team & Agents'));

    await waitFor(() => {
      expect(screen.getByText('Maya Agent')).toBeInTheDocument();
      expect(screen.getByText('Provision Team Member')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Provision Team Member'));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('agent@company.com')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText('agent@company.com'), {
      target: { value: 'pooja@oxiro.com' },
    });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Maya Patel/i), {
      target: { value: 'Pooja Verma' },
    });
    fireEvent.change(screen.getByPlaceholderText('••••••••'), {
      target: { value: 'Password123!' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Provision User/i }));

    await waitFor(() => {
      expect(api.auth.provisionUser).toHaveBeenCalledWith({
        email: 'pooja@oxiro.com',
        displayName: 'Pooja Verma',
        password: 'Password123!',
        role: 'AGENT',
      });
      expect(
        screen.getByText(/User "Pooja Verma" provisioned with AGENT role/i)
      ).toBeInTheDocument();
    });
  });

  it('switches to API Keys tab and generates secure API key secret', async () => {
    (api.auth.createApiKey as any).mockResolvedValue({
      success: true,
      apiKey: 'oxiro_live_sk_893247891234987',
    });

    render(<SettingsView />);

    fireEvent.click(screen.getByText('API Keys & Security'));

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/e\.g\. Production Shopify Webhook Key/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Production Shopify Webhook Key/i), {
      target: { value: 'Shopify Integration' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Generate New API Key/i }));

    await waitFor(() => {
      expect(api.auth.createApiKey).toHaveBeenCalledWith('Shopify Integration');
      expect(screen.getByText('oxiro_live_sk_893247891234987')).toBeInTheDocument();
      expect(screen.getByText('Secure Secret Generated')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Copy Key/i })).toBeInTheDocument();
    });
  });

  it('switches to Quick Replies tab and manages canned responses', async () => {
    (api.inbox.createCannedResponse as any).mockResolvedValue({
      success: true,
      cannedResponse: {
        _id: 'cr-2',
        shortcut: 'pricing',
        title: 'Pricing Details',
        content: 'Our plans start at Rs. 999/mo.',
      },
    });

    render(<SettingsView />);

    fireEvent.click(screen.getByText('Quick Replies'));

    await waitFor(() => {
      expect(screen.getByText('/welcome')).toBeInTheDocument();
      expect(screen.getByText('New Quick Reply')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('New Quick Reply'));

    await waitFor(() => {
      expect(screen.getAllByPlaceholderText(/welcome/i).length).toBeGreaterThan(0);
    });

    const shortcutInput = screen.getAllByPlaceholderText(/welcome/i)[0];
    fireEvent.change(shortcutInput, {
      target: { value: 'pricing' },
    });
    fireEvent.change(screen.getByPlaceholderText(/e\.g\. Welcome Message/i), {
      target: { value: 'Pricing Details' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Hello! Welcome to Oxiro/i), {
      target: { value: 'Our plans start at Rs. 999/mo.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Save Quick Reply/i }));

    await waitFor(() => {
      expect(api.inbox.createCannedResponse).toHaveBeenCalledWith({
        shortcut: 'pricing',
        title: 'Pricing Details',
        content: 'Our plans start at Rs. 999/mo.',
      });
      expect(screen.getByText(/Canned shortcut \/pricing created/i)).toBeInTheDocument();
    });
  });
});
