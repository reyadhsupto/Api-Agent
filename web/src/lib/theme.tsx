'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/** Supported palettes. */
export type Theme = 'dark' | 'light';

const STORAGE_KEY = 'aa-theme';

/** The first visit starts in the light palette. */
export const DEFAULT_THEME: Theme = 'light';

/**
 * Script that applies the stored palette before first paint.
 *
 * Runs in the document head to avoid a light flash on a dark reload. Kept as a
 * plain string so no user input can reach it.
 */
export const THEME_BOOT_SCRIPT = [
  'try{',
  "var t=window.localStorage.getItem('" + STORAGE_KEY + "');",
  "if(t==='dark'){document.documentElement.classList.add('dark');document.documentElement.style.colorScheme='dark';}",
  "else{document.documentElement.classList.remove('dark');document.documentElement.style.colorScheme='light';}",
  '}catch(e){}',
].join('');

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/**
 * Apply one palette to the document element.
 *
 * @param theme - Palette to activate.
 */
function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}

/**
 * Provide the active palette and a toggle to the tree.
 *
 * @param props - React children.
 * @returns Provider element.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(DEFAULT_THEME);
  const hydrated = useRef(false);

  useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    const next: Theme = stored === 'light' || stored === 'dark' ? stored : DEFAULT_THEME;
    hydrated.current = true;
    setThemeState(next);
    applyTheme(next);
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    applyTheme(theme);
    window.localStorage.setItem(STORAGE_KEY, theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => setThemeState(next), []);
  const toggleTheme = useCallback(
    () => setThemeState((previous) => (previous === 'dark' ? 'light' : 'dark')),
    [],
  );

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

/**
 * Read the active palette and its setters.
 *
 * @returns Theme context value.
 * @throws Error When called outside ThemeProvider.
 */
export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within a ThemeProvider');
  return context;
}
