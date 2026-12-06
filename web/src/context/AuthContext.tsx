'use client';

import { createContext, useContext } from 'react';

export interface SessionIdentity {
  username: string;
  role: string;
  user_id?: string;
}

export interface AuthContextValue {
  identity: SessionIdentity | null;
  status: 'checking' | 'ready' | 'unavailable';
  error: string | null;
  retry: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

/** Read the identity returned by the workspace's single session check. */
export function useSession(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useSession must be used inside the workspace AuthGate.');
  return value;
}
