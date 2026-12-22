'use client';

import React from 'react';

import Icon from '@/components/ui/Icon';
import { cx } from '@/components/ui/primitives';
import { THEMES, useTheme, type Theme } from '@/lib/theme';

/**
 * Show a small preview of one palette.
 *
 * The swatch carries the palette's own class and data attribute, so the token
 * rules in tokens.css apply to it directly and it shows the real canvas, panel,
 * and accent colours whatever theme the page is using.
 *
 * @param props - Palette to preview and extra classes.
 * @returns Decorative swatch element.
 */
function ThemeSwatch({ theme, className }: { theme: Theme; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-theme={theme}
      className={cx(
        'relative flex h-6 w-full overflow-hidden rounded border border-line-strong bg-canvas',
        (theme === 'dark' || theme === 'midnight') && 'dark',
        className,
      )}
    >
      <span className="m-1 w-2/5 rounded-sm bg-panel" />
      <span className="absolute bottom-1 right-1 h-2 w-2 rounded-full bg-accent-fill" />
    </span>
  );
}

/**
 * Render the Appearance picker.
 *
 * The full form shows every palette as a swatch in one row (a radio group,
 * each swatch named by its label and tooltip), with the current name above. The
 * compact form, used in the collapsed sidebar and the header, is one button
 * that steps to the next palette and names it in its label.
 *
 * @param props - Extra classes and whether to use the compact button.
 * @returns Theme picker element.
 */
export default function ThemeToggle({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { theme, setTheme, toggleTheme } = useTheme();
  const current = THEMES.find((item) => item.id === theme) ?? THEMES[0];
  const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
  const darkScheme = theme === 'dark' || theme === 'midnight';

  if (compact) {
    return (
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={`Theme: ${current.label}. Switch to ${next.label}`}
        title={`Theme: ${current.label}. Click for ${next.label}`}
        className={cx(
          'flex h-8 w-8 items-center justify-center rounded-md border border-line-strong bg-panel-alt p-1.5 text-text-dim transition-colors',
          'hover:border-line-contrast hover:bg-hover hover:text-text',
          className,
        )}
      >
        <Icon name={darkScheme ? 'moon' : 'sun'} size={14} />
      </button>
    );
  }

  return (
    <fieldset className={cx('w-full', className)}>
      <legend className="mb-1.5 flex w-full items-center justify-between text-body-sm font-semibold text-text-dim">
        <span className="inline-flex items-center gap-2">
          <Icon name={darkScheme ? 'moon' : 'sun'} size={14} />
          Appearance
        </span>
        <span className="text-caption font-normal text-text-mute">{current.label}</span>
      </legend>
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-4 gap-1.5">
        {THEMES.map((item) => {
          const selected = item.id === theme;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={item.label}
              title={`${item.label} · ${item.note}`}
              onClick={() => setTheme(item.id)}
              className={cx(
                'rounded-md border p-0.5 transition-colors',
                selected ? 'border-accent' : 'border-transparent hover:border-line-strong',
              )}
            >
              <ThemeSwatch theme={item.id} />
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
