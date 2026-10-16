import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AuthProvider } from '../context/AuthContext';
import { AuthView } from '../components/auth/AuthView';
import { api } from '../api/client';

vi.mock('../api/client', () => {
  return {
    api: {
      auth: {
        login: vi.fn(),
        register: vi.fn(),
        getProfile: vi.fn().mockResolvedValue({ success: false }),
        logout: vi.fn(),
      },
    },
    getToken: vi.fn().mockReturnValue(null),
    setToken: vi.fn(),
    removeToken: vi.fn(),
  };
});

describe('Authentication Screen (AuthView)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders sign in form by default with email and password fields', () => {
    render(
      <AuthProvider>
        <AuthView />
      </AuthProvider>
    );

    expect(screen.getByText('Oxiro')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /sign in/i })).toHaveClass('active');
    expect(screen.getByLabelText(/email address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in to inbox/i })).toBeInTheDocument();
  });

  it('switches to create workspace tab and displays registration fields', () => {
    render(
      <AuthProvider>
        <AuthView />
      </AuthProvider>
    );

    const registerTab = screen.getByRole('tab', { name: /create workspace/i });
    fireEvent.click(registerTab);

    expect(registerTab).toHaveClass('active');
    expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/workspace name/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /get started free/i })).toBeInTheDocument();
  });

  it('displays validation error if attempting to submit empty fields', async () => {
    const { container } = render(
      <AuthProvider>
        <AuthView />
      </AuthProvider>
    );

    const form = container.querySelector('form');
    expect(form).toBeInTheDocument();
    fireEvent.submit(form!);

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/please enter both email and password/i)).toBeInTheDocument();
  });

  it('calls login API with credentials and handles authentication errors', async () => {
    vi.mocked(api.auth.login).mockRejectedValueOnce(new Error('Invalid email or password'));

    render(
      <AuthProvider>
        <AuthView />
      </AuthProvider>
    );

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'agent@oxiro.io' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'wrongpassword' },
    });

    fireEvent.click(screen.getByRole('button', { name: /sign in to inbox/i }));

    await waitFor(() => {
      expect(api.auth.login).toHaveBeenCalledWith('agent@oxiro.io', 'wrongpassword', undefined);
    });

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/invalid email or password/i)).toBeInTheDocument();
  });

  it('submits registration successfully', async () => {
    vi.mocked(api.auth.register).mockResolvedValueOnce({
      success: true,
      token: 'jwt_mock_token_123',
      user: {
        id: 'user_1',
        email: 'founder@oxiro.io',
        displayName: 'Founder',
        role: 'ADMIN',
        tenantId: 'tenant_1',
      },
    });

    render(
      <AuthProvider>
        <AuthView />
      </AuthProvider>
    );

    fireEvent.click(screen.getByRole('tab', { name: /create workspace/i }));

    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: 'Founder' },
    });
    fireEvent.change(screen.getByLabelText(/workspace name/i), {
      target: { value: 'Acme SaaS' },
    });
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'founder@oxiro.io' },
    });
    fireEvent.change(screen.getByLabelText(/^password/i), {
      target: { value: 'securepassword123' },
    });

    fireEvent.click(screen.getByRole('button', { name: /get started free/i }));

    await waitFor(() => {
      expect(api.auth.register).toHaveBeenCalledWith(
        'founder@oxiro.io',
        'securepassword123',
        'Founder',
        'Acme SaaS',
        'ADMIN'
      );
    });
  });
});
