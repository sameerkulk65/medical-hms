import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, refreshSession, setAccessToken, setSessionLostHandler } from '../api/client';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [restoring, setRestoring] = useState(true);

  // Restore the session after a page reload using the httpOnly refresh cookie.
  useEffect(() => {
    let cancelled = false;

    refreshSession()
      .then(data => {
        if (!cancelled) setUser(data.user);
      })
      .catch(() => {
        // No valid session: show the login page.
      })
      .finally(() => {
        if (!cancelled) setRestoring(false);
      });

    setSessionLostHandler(() => setUser(null));

    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email, password, portal) => {
    const data = await api('/auth/login', {
      method: 'POST',
      body: { email, password, portal },
      skipRefresh: true
    });

    setAccessToken(data.accessToken);
    setUser(data.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST', skipRefresh: true });
    } catch {
      // The local session is cleared either way.
    }

    setAccessToken('');
    setUser(null);
  }, []);

  // Changing the password revokes every session, so the user signs in again.
  const changePassword = useCallback(async values => {
    await api('/auth/change-password', { method: 'POST', body: values });
    setAccessToken('');
    setUser(null);
  }, []);

  const value = useMemo(() => {
    const permissions = user?.permissions || [];

    return {
      user,
      restoring,
      login,
      logout,
      changePassword,
      can: key => permissions.some(item => item.key === key),
      scopeOf: key => permissions.find(item => item.key === key)?.scope || null,
      readOnly: user?.accessMode === 'READ_ONLY'
    };
  }, [user, restoring, login, logout, changePassword]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) throw new Error('useAuth must be used inside AuthProvider');

  return context;
}
