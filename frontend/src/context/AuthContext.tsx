import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { User, Tenant } from '../types';
import { api, getToken } from '../api/client';

interface AuthContextType {
  user: User | null;
  tenant: Tenant | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  login: (email: string, password: string, tenantSlug?: string) => Promise<void>;
  register: (
    email: string,
    password: string,
    displayName: string,
    tenantName?: string,
    role?: 'ADMIN' | 'AGENT'
  ) => Promise<void>;
  logout: () => void;
  clearError: () => void;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [token, setTokenState] = useState<string | null>(getToken());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const clearError = useCallback(() => setError(null), []);

  const refreshProfile = useCallback(async () => {
    const currentToken = getToken();
    if (!currentToken) {
      setUser(null);
      setTenant(null);
      setTokenState(null);
      setIsLoading(false);
      return;
    }

    try {
      const data = await api.auth.getProfile();
      if (data.success && data.user) {
        setUser(data.user);
        setTenant(data.tenant || null);
        setTokenState(currentToken);
      } else {
        api.auth.logout();
        setUser(null);
        setTenant(null);
        setTokenState(null);
      }
    } catch {
      api.auth.logout();
      setUser(null);
      setTenant(null);
      setTokenState(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  const login = async (email: string, password: string, tenantSlug?: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.auth.login(email, password, tenantSlug);
      setUser(res.user);
      setTokenState(res.token);
      try {
        const profile = await api.auth.getProfile();
        if (profile.tenant) {
          setTenant(profile.tenant);
        } else {
          setTenant(res.tenant || null);
        }
      } catch {
        setTenant(res.tenant || null);
      }
    } catch (err: any) {
      setError(err.message || 'Login failed. Please check your credentials.');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const register = async (
    email: string,
    password: string,
    displayName: string,
    tenantName?: string,
    role: 'ADMIN' | 'AGENT' = 'ADMIN'
  ) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.auth.register(email, password, displayName, tenantName, role);
      setUser(res.user);
      setTokenState(res.token);
      try {
        const profile = await api.auth.getProfile();
        if (profile.tenant) {
          setTenant(profile.tenant);
        } else {
          setTenant(res.tenant || null);
        }
      } catch {
        setTenant(res.tenant || null);
      }
    } catch (err: any) {
      setError(err.message || 'Registration failed. Please check the provided information.');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const logout = () => {
    api.auth.logout();
    setUser(null);
    setTenant(null);
    setTokenState(null);
    setError(null);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        tenant,
        token,
        isAuthenticated: !!user && !!token,
        isLoading,
        error,
        login,
        register,
        logout,
        clearError,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
