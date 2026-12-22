'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

/** Supported palettes, generated from design/tokens.py. */
export type Theme = 'light' | 'dark' | 'paper' | 'midnight';

/** Palettes in the order the Appearance menu lists them, with their labels. */
export const THEMES: Array<{ id: Theme; label: string; note: string }> = [
  { id: 'light', label: 'Light', note: 'Grey and white' },
  { id: 'dark', label: 'Dark', note: 'Pure black' },
  { id: 'paper', label: 'Paper', note: 'Warm notebook' },
  { id: 'midnight', label: 'Midnight', note: 'Blue-black' },
];

/** Palettes that use the dark colour scheme and the `dark` class. */
const DARK_THEMES: ReadonlySet<Theme> = new Set<Theme>(['dark', 'midnight']);

/**
 * Narrow a stored value to a known palette.
 *
 * @param value - Raw value, usually from localStorage.
 * @returns The palette, or null when the value is unknown.
 */
function asTheme(value: unknown): Theme | null {
  return THEMES.some((item) => item.id === value) ? (value as Theme) : null;
}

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
  "var t=window.localStorage.getItem('" + STORAGE_KEY + "'),r=document.documentElement;",
  "if(['light','dark','paper','midnight'].indexOf(t)<0){t='" + DEFAULT_THEME + "';}",
  "var d=t==='dark'||t==='midnight';",
  "r.classList.toggle('dark',d);r.style.colorScheme=d?'dark':'light';",
  "if(t==='paper'||t==='midnight'){r.setAttribute('data-theme',t);}else{r.removeAttribute('data-theme');}",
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
  const dark = DARK_THEMES.has(theme);
  root.classList.toggle('dark', dark);
  root.style.colorScheme = dark ? 'dark' : 'light';
  if (theme === 'paper' || theme === 'midnight') root.setAttribute('data-theme', theme);
  else root.removeAttribute('data-theme');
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
    const next: Theme = asTheme(stored) ?? DEFAULT_THEME;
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
  /** Step to the next palette in menu order; used by the compact switch. */
  const toggleTheme = useCallback(
    () => setThemeState((previous) => {
      const index = THEMES.findIndex((item) => item.id === previous);
      return THEMES[(index + 1) % THEMES.length].id;
    }),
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
