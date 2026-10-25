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
