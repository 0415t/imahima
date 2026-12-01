import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';

export type EntryAuth = {
  destination: '/sign-in' | '/(tabs)/home' | null;
  retry?: () => void;
  message?: string;
  retryHint?: string;
  protectedGate?: ReactNode;
  signedIn?: boolean;
};

export const EntryAuthContext = createContext<EntryAuth>({ destination: null });

export function useEntryAuth() {
  return useContext(EntryAuthContext);
}
