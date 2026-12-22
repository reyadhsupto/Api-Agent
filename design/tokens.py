# design/tokens.py

"""
Design tokens for the Api-Agent web interface.

Four palettes ship, all with an orange accent: ``light`` (paper-on-grey),
``dark`` (pure black), ``paper`` (warm notebook), and ``midnight`` (blue-black).
Every palette declares exactly the same token names, so every stylesheet is
written once against the semantic names and never branches on the theme.
``tests/test_theme_tokens.py`` asserts that parity, so a token added to one
palette cannot silently go missing from the other.

Token layers
    Surfaces   canvas, rail, panel, panel-alt, elevated, overlay
    Edges      line, line-soft, line-strong, line-contrast, line-accent
    Type       text, text-dim, text-mute, on-accent
    Accent     accent (text-safe ink), accent-fill (solid buttons), on-accent
    Meaning    ok, warn, bad, info plus soft and strong variants, on-status
    Shape      box-fill, box-line, box-shadow, box-pad, chip-fill, chip-line
    Scene      scene-bg, scene-pattern, scene-size: the themed backdrop for the
               sign-in panel, Project flow, Home header, empty states, errors
    Type       SIZES and TRACKING, theme-independent scale steps

The ``line`` ladder exists because a border on pure black stops being visible
below roughly 1.4:1 contrast. ``line-soft`` is a divider inside a surface,
``line`` is the quiet card edge, ``line-strong`` is the hover edge, and
``line-contrast`` is reserved for interactive controls that must be
identifiable without hover (WCAG 1.4.11 asks for 3:1 there).

Accepts:
    theme (str): "light", "dark", "paper", or "midnight".

Returns:
    str: A ``:root`` rule declaring every token for the requested theme.
"""

METHOD_COLORS = {
    "GET": "green",
    "POST": "orange",
    "PUT": "blue",
    "PATCH": "violet",
    "DELETE": "red",
    "HEAD": "gray",
    "OPTIONS": "gray",
    "TRACE": "gray",
}

# Tight corners keep dense tool surfaces looking like a workbench, not a
# marketing page.
RADII = {
    "aa-radius-xs": "4px",
    "aa-radius-sm": "6px",
    "aa-radius-md": "6px",
    "aa-radius": "8px",
    "aa-radius-lg": "10px",
    "aa-radius-pill": "999px",
}

MOTION = {
    "aa-fast": "120ms",
    "aa-base": "180ms",
    "aa-slow": "260ms",
    "aa-ease": "cubic-bezier(.2,.8,.2,1)",
}

FONTS = {
    "aa-font-ui": (
        "ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', "
        "Inter, Roboto, Helvetica, Arial, sans-serif"
    ),
    "aa-font-mono": (
        "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
    ),
}

# Ink for text sitting on the orange accent fill and on solid status fills in
# dark mode. White measures 2.8:1 on #ff6c37 and fails WCAG AA for the button
# sizes used here; this measures about 6.9:1.
ON_ACCENT = "#0b0d10"

# Font-size scale shared by every page. Steps replace hand-picked pixel sizes.
SIZES = {
    "aa-size-micro": "11px",
    "aa-size-caption": "12px",
    "aa-size-body-sm": "13px",
    "aa-size-body": "14px",
    "aa-size-title": "18px",
    "aa-size-display": "24px",
}

# Line height paired with each size step in the Tailwind mapping.
LINE_HEIGHTS = {
    "aa-size-micro": "1.45",
    "aa-size-caption": "1.5",
    "aa-size-body-sm": "1.5",
    "aa-size-body": "1.55",
    "aa-size-title": "1.35",
    "aa-size-display": "1.2",
}

TRACKING = {
    "aa-tracking-label": "0.05em",
    "aa-tracking-eyebrow": "0.1em",
}

DARK = {
    # Accent ink: text, icons, focus rings, and borders. Measures at least
    # 5.3:1 on every dark surface.
    "aa-accent": "#ff6c37",
    "aa-accent-hover": "#ff8355",
    "aa-accent-press": "#e2521f",
    "aa-accent-rgb": "255, 108, 55",
    "aa-accent-soft": "rgba(255, 108, 55, .16)",
    "aa-accent-wash": "rgba(255, 108, 55, .08)",
    "aa-fg-rgb": "255, 255, 255",

    # Accent fill: solid primary buttons and selected chips, with on-accent ink.
    "aa-accent-fill": "#ff6c37",
    "aa-accent-fill-hover": "#ff8355",
    "aa-accent-fill-press": "#e2521f",

    "aa-ok": "#2ea043",
    "aa-ok-strong": "#3fb950",
    "aa-ok-soft": "rgba(46, 160, 67, .16)",
    "aa-warn": "#d29922",
    "aa-warn-soft": "rgba(210, 153, 34, .16)",
    "aa-bad": "#f85149",
    "aa-bad-strong": "#ff6a63",
    "aa-bad-soft": "rgba(248, 81, 73, .16)",
    "aa-info": "#58a6ff",
    "aa-info-soft": "rgba(88, 166, 255, .16)",
    # Ink for text on solid ok/bad fills.
    "aa-on-status": ON_ACCENT,

    # HTTP method ink and fill, tuned to stay legible on the black canvas.
    "aa-method-get": "#3fb950",
    "aa-method-post": "#f0883e",
    "aa-method-put": "#58a6ff",
    "aa-method-patch": "#a371f7",
    "aa-method-delete": "#f85149",
    "aa-method-other": "#8a919c",
    "aa-method-get-fill": "rgba(63, 185, 80, .14)",
    "aa-method-post-fill": "rgba(240, 136, 62, .14)",
    "aa-method-put-fill": "rgba(88, 166, 255, .14)",
    "aa-method-patch-fill": "rgba(163, 113, 247, .14)",
    "aa-method-delete-fill": "rgba(248, 81, 73, .14)",
    "aa-method-other-fill": "rgba(138, 145, 156, .14)",

    # Surfaces: a lift ladder above a pure black canvas.
    "aa-canvas": "#000000",
    "aa-rail": "#040506",
    "aa-panel": "#0d0f12",
    "aa-panel-alt": "#121519",
    "aa-elevated": "#191c21",
    "aa-overlay": "#20242a",
    "aa-hover": "#1a1d22",
    "aa-active": "#23272e",

    # Edges: the smallest alpha that still resolves as a 1px line on black.
    "aa-line-soft": "rgba(255, 255, 255, .16)",
    "aa-line": "rgba(255, 255, 255, .20)",
    "aa-line-strong": "rgba(255, 255, 255, .32)",
    "aa-line-contrast": "rgba(255, 255, 255, .60)",
    "aa-line-accent": "rgba(255, 108, 55, .55)",

    "aa-surface": "rgba(255, 255, 255, .04)",
    "aa-surface-hover": "rgba(255, 255, 255, .075)",

    "aa-text": "#f2f3f5",
    "aa-text-dim": "#a3a9b4",
    "aa-text-mute": "#8a919c",
    "aa-on-accent": ON_ACCENT,

    "aa-code-bg": "#000000",
    "aa-code-border": "rgba(255, 255, 255, .18)",

    "aa-shadow-1": "0 1px 2px rgba(0, 0, 0, .85)",
    "aa-shadow-2": "0 8px 22px rgba(0, 0, 0, .90)",
    "aa-shadow-3": "0 20px 48px rgba(0, 0, 0, .95)",

    # Box recipe: a raised card on the black canvas.
    "aa-box-fill": "#0d0f12",
    "aa-box-line": "rgba(255, 255, 255, .20)",
    "aa-box-shadow": (
        "inset 0 1px 0 rgba(255, 255, 255, .05), 0 1px 2px rgba(0, 0, 0, .65)"
    ),
    "aa-box-pad": ".75rem .9rem",
    "aa-chip-fill": "rgba(255, 255, 255, .07)",
    "aa-chip-line": "rgba(255, 255, 255, .16)",

    # Named surface levels follow the same contrast ladder.
    "background-color": "#000000",
    "secondary-background-color": "#0d0f12",
    "text-color": "#f2f3f5",
    "secondary-text-color": "#a3a9b4",
    "primary-color": "#ff6c37",
    "code-background-color": "#000000",

    # Scene: the themed backdrop used only on the sign-in panel, Project flow,
    # Home header, empty states, and error pages. A faint dot grid on black.
    "aa-scene-bg": "#07080a",
    "aa-scene-pattern": "radial-gradient(rgba(255, 255, 255, .11) 1px, transparent 1.3px)",
    "aa-scene-size": "18px 18px",
}

LIGHT = {
    # #ff6c37 is only 2.8:1 on white, so text and icons use a burnt orange ink
    # (5.2:1 on white) while buttons keep the brighter fill.
    "aa-accent": "#c2410c",
    "aa-accent-hover": "#b93d12",
    "aa-accent-press": "#9a3412",
    "aa-accent-rgb": "255, 108, 55",
    "aa-accent-soft": "rgba(255, 108, 55, .14)",
    "aa-accent-wash": "rgba(255, 108, 55, .07)",
    "aa-fg-rgb": "15, 23, 42",

    "aa-accent-fill": "#ff6c37",
    "aa-accent-fill-hover": "#f25c26",
    "aa-accent-fill-press": "#d94c19",

    "aa-ok": "#1a7f37",
    "aa-ok-strong": "#116329",
    "aa-ok-soft": "rgba(26, 127, 55, .10)",
    "aa-warn": "#9a6700",
    "aa-warn-soft": "rgba(154, 103, 0, .10)",
    "aa-bad": "#cf222e",
    "aa-bad-strong": "#a40e26",
    "aa-bad-soft": "rgba(207, 34, 46, .10)",
    "aa-info": "#0969da",
    "aa-info-soft": "rgba(9, 105, 218, .10)",
    "aa-on-status": "#ffffff",

    # HTTP method ink and fill, tuned to stay legible on the light canvas.
    "aa-method-get": "#1a7f37",
    "aa-method-post": "#b45309",
    "aa-method-put": "#0969da",
    "aa-method-patch": "#8250df",
    "aa-method-delete": "#cf222e",
    "aa-method-other": "#6b7280",
    "aa-method-get-fill": "rgba(26, 127, 55, .10)",
    "aa-method-post-fill": "rgba(180, 83, 9, .10)",
    "aa-method-put-fill": "rgba(9, 105, 218, .10)",
    "aa-method-patch-fill": "rgba(130, 80, 223, .10)",
    "aa-method-delete-fill": "rgba(207, 34, 46, .10)",
    "aa-method-other-fill": "rgba(107, 114, 128, .10)",

    "aa-canvas": "#f6f7fa",
    "aa-rail": "#ffffff",
    "aa-panel": "#ffffff",
    "aa-panel-alt": "#fafbfd",
    "aa-elevated": "#ffffff",
    "aa-overlay": "#ffffff",
    "aa-hover": "#eef0f4",
    "aa-active": "#e6e9ef",

    "aa-line-soft": "rgba(15, 23, 42, .10)",
    "aa-line": "rgba(15, 23, 42, .18)",
    "aa-line-strong": "rgba(15, 23, 42, .32)",
    "aa-line-contrast": "rgba(15, 23, 42, .42)",
    "aa-line-accent": "rgba(194, 65, 12, .50)",

    "aa-surface": "rgba(15, 23, 42, .035)",
    "aa-surface-hover": "rgba(15, 23, 42, .07)",

    "aa-text": "#12161d",
    "aa-text-dim": "#566070",
    "aa-text-mute": "#646c79",
    "aa-on-accent": ON_ACCENT,

    "aa-code-bg": "#f1f3f7",
    "aa-code-border": "rgba(15, 23, 42, .12)",

    "aa-shadow-1": "0 1px 2px rgba(16, 24, 40, .07)",
    "aa-shadow-2": "0 6px 18px rgba(16, 24, 40, .10)",
    "aa-shadow-3": "0 16px 40px rgba(16, 24, 40, .14)",

    "aa-box-fill": "#ffffff",
    "aa-box-line": "rgba(15, 23, 42, .18)",
    "aa-box-shadow": "0 1px 2px rgba(16, 24, 40, .07), 0 1px 3px rgba(16, 24, 40, .05)",
    "aa-box-pad": ".75rem .9rem",
    "aa-chip-fill": "rgba(15, 23, 42, .05)",
    "aa-chip-line": "rgba(15, 23, 42, .14)",

    "background-color": "#f6f7fa",
    "secondary-background-color": "#ffffff",
    "text-color": "#12161d",
    "secondary-text-color": "#566070",
    "primary-color": "#ff6c37",
    "code-background-color": "#f1f3f7",

    # Scene: a faint dot grid on cool grey.
    "aa-scene-bg": "#eef0f4",
    "aa-scene-pattern": "radial-gradient(rgba(15, 23, 42, .14) 1px, transparent 1.3px)",
    "aa-scene-size": "18px 18px",
}

# Paper: a warm notebook palette. Starts from light and overrides surfaces,
# inks, and status colours; text and accent still reach 4.5:1 on every surface.
PAPER = {
    **LIGHT,
    "aa-accent": "#b23c0c",
    "aa-accent-hover": "#9e340a",
    "aa-accent-press": "#84300c",
    "aa-accent-soft": "rgba(255, 108, 55, .16)",
    "aa-accent-wash": "rgba(255, 108, 55, .08)",
    "aa-fg-rgb": "42, 36, 25",

    "aa-ok": "#2a6f2e",
    "aa-ok-strong": "#1f5a23",
    "aa-ok-soft": "rgba(42, 111, 46, .12)",
    "aa-warn": "#875400",
    "aa-warn-soft": "rgba(135, 84, 0, .12)",
    "aa-bad": "#b42318",
    "aa-bad-strong": "#8f1c13",
    "aa-bad-soft": "rgba(180, 35, 24, .10)",
    "aa-info": "#1d5a9e",
    "aa-info-soft": "rgba(29, 90, 158, .10)",

    "aa-canvas": "#f3eee3",
    "aa-rail": "#faf6ee",
    "aa-panel": "#fffdf8",
    "aa-panel-alt": "#f8f3e9",
    "aa-elevated": "#fffdf8",
    "aa-overlay": "#fffdf8",
    "aa-hover": "#ece4d4",
    "aa-active": "#e4dac6",

    "aa-line-soft": "rgba(60, 45, 20, .12)",
    "aa-line": "rgba(60, 45, 20, .20)",
    "aa-line-strong": "rgba(60, 45, 20, .34)",
    "aa-line-contrast": "rgba(60, 45, 20, .45)",
    "aa-line-accent": "rgba(178, 60, 12, .45)",

    "aa-surface": "rgba(60, 45, 20, .04)",
    "aa-surface-hover": "rgba(60, 45, 20, .07)",

    "aa-text": "#2a2419",
    "aa-text-dim": "#5a5042",
    "aa-text-mute": "#685d4c",

    "aa-code-bg": "#f4eee2",
    "aa-code-border": "rgba(60, 45, 20, .14)",

    "aa-shadow-1": "0 1px 2px rgba(60, 45, 20, .08)",
    "aa-shadow-2": "0 6px 18px rgba(60, 45, 20, .12)",
    "aa-shadow-3": "0 16px 40px rgba(60, 45, 20, .16)",

    "aa-box-fill": "#fffdf8",
    "aa-box-line": "rgba(60, 45, 20, .20)",
    "aa-box-shadow": "0 1px 2px rgba(60, 45, 20, .08), 0 1px 3px rgba(60, 45, 20, .05)",
    "aa-chip-fill": "rgba(60, 45, 20, .06)",
    "aa-chip-line": "rgba(60, 45, 20, .16)",

    "background-color": "#f3eee3",
    "secondary-background-color": "#fffdf8",
    "text-color": "#2a2419",
    "secondary-text-color": "#5a5042",
    "code-background-color": "#f4eee2",

    # Scene: blue ruled lines, like a notebook page.
    "aa-scene-bg": "#f1ebdd",
    "aa-scene-pattern": (
        "repeating-linear-gradient(180deg, transparent 0 27px, rgba(70, 110, 170, .16) 27px 28px)"
    ),
    "aa-scene-size": "auto",
}

# Midnight: blue-black surfaces with a lighter orange ink. Starts from dark.
MIDNIGHT = {
    **DARK,
    "aa-accent": "#ff8a5c",
    "aa-accent-hover": "#ffa27e",
    "aa-accent-press": "#ff6c37",
    "aa-accent-rgb": "255, 138, 92",
    "aa-accent-soft": "rgba(255, 138, 92, .16)",
    "aa-accent-wash": "rgba(255, 138, 92, .08)",
    "aa-fg-rgb": "230, 237, 247",

    "aa-ok": "#3fb950",
    "aa-ok-strong": "#56d364",
    "aa-ok-soft": "rgba(63, 185, 80, .16)",
    "aa-bad": "#ff7b72",
    "aa-bad-strong": "#ffa198",
    "aa-bad-soft": "rgba(255, 123, 114, .16)",
    "aa-info": "#79c0ff",
    "aa-info-soft": "rgba(121, 192, 255, .16)",

    "aa-method-other": "#8b9bb3",
    "aa-method-other-fill": "rgba(139, 155, 179, .14)",

    "aa-canvas": "#0a1220",
    "aa-rail": "#0c1526",
    "aa-panel": "#101b2e",
    "aa-panel-alt": "#132037",
    "aa-elevated": "#17253d",
    "aa-overlay": "#1c2c47",
    "aa-hover": "#182740",
    "aa-active": "#1f3150",

    "aa-line-soft": "rgba(173, 198, 255, .16)",
    "aa-line": "rgba(173, 198, 255, .22)",
    "aa-line-strong": "rgba(173, 198, 255, .34)",
    "aa-line-contrast": "rgba(173, 198, 255, .60)",
    "aa-line-accent": "rgba(255, 138, 92, .55)",

    "aa-surface": "rgba(173, 198, 255, .05)",
    "aa-surface-hover": "rgba(173, 198, 255, .08)",

    "aa-text": "#e6edf7",
    "aa-text-dim": "#a4b3c9",
    "aa-text-mute": "#8b9bb3",

    "aa-code-bg": "#08101d",
    "aa-code-border": "rgba(173, 198, 255, .16)",

    "aa-shadow-1": "0 1px 2px rgba(2, 6, 16, .8)",
    "aa-shadow-2": "0 8px 22px rgba(2, 6, 16, .85)",
    "aa-shadow-3": "0 20px 48px rgba(2, 6, 16, .9)",

    "aa-box-fill": "#101b2e",
    "aa-box-line": "rgba(173, 198, 255, .20)",
    "aa-box-shadow": "inset 0 1px 0 rgba(173, 198, 255, .05), 0 1px 2px rgba(2, 6, 16, .6)",
    "aa-chip-fill": "rgba(173, 198, 255, .08)",
    "aa-chip-line": "rgba(173, 198, 255, .18)",

    "background-color": "#0a1220",
    "secondary-background-color": "#101b2e",
    "text-color": "#e6edf7",
    "secondary-text-color": "#a4b3c9",
    "code-background-color": "#08101d",

    # Scene: a blueprint grid.
    "aa-scene-bg": "#0c1c33",
    "aa-scene-pattern": (
        "linear-gradient(rgba(121, 192, 255, .09) 1px, transparent 1px), "
        "linear-gradient(90deg, rgba(121, 192, 255, .09) 1px, transparent 1px)"
    ),
    "aa-scene-size": "24px 24px",
}

# Names kept from the first pass so existing stylesheets keep resolving. Each
# one points at a canonical token instead of repeating a literal, which is what
# kept them drifting apart before.
ALIASES = {
    "aa-border": "var(--aa-line)",
    "aa-border-strong": "var(--aa-line-strong)",
    "aa-panel-bg": "var(--aa-rail)",
    "aa-panel-border": "var(--aa-line)",
    "border-color": "var(--aa-line)",
    "secondary-background-color": "var(--aa-rail)",
    "code-background-color": "var(--aa-code-bg)",
    "st-background-color": "var(--aa-canvas)",
    "st-secondary-background-color": "var(--aa-panel)",
    "st-text-color": "var(--aa-text)",
    "st-secondary-text-color": "var(--aa-text-dim)",
    "st-border-color": "var(--aa-line)",
    "st-primary-color": "var(--aa-accent)",
    "st-code-background-color": "var(--aa-code-bg)",
}

PALETTES = {"dark": DARK, "light": LIGHT, "paper": PAPER, "midnight": MIDNIGHT}

# Browser colour scheme for each palette; dark-scheme palettes also carry the
# ``dark`` class in the web app.
THEME_SCHEMES = {"light": "light", "dark": "dark", "paper": "light", "midnight": "dark"}

# The product ships the pure-black workspace by default. The light palette is a
# first-class alternative selected from the Appearance switch in the web UI.
DEFAULT_THEME = "dark"


def palette(theme: str = DEFAULT_THEME) -> dict[str, str]:
    """Return the resolved token map for a theme name.

    Args:
        theme (str): Requested theme; unknown values fall back to dark.

    Returns:
        dict[str, str]: Token name to CSS value mapping, aliases included.
    """
    name = str(theme or DEFAULT_THEME).lower()
    base = PALETTES.get(name, PALETTES[DEFAULT_THEME])
    resolved = dict(base)
    for alias, value in ALIASES.items():
        resolved.setdefault(alias, value)
    return resolved


def token_names() -> list[str]:
    """Return every token name declared by the dark palette.

    Returns:
        list[str]: Canonical token names, without the leading dashes.
    """
    return sorted(palette(DEFAULT_THEME))


def css_variables(theme: str = DEFAULT_THEME, selector: str = ":root") -> str:
    """Render the design tokens as a CSS custom property block.

    Args:
        theme (str): Requested theme; unknown values fall back to dark.
        selector (str): Selector that receives the declarations.

    Returns:
        str: A rule declaring every token, radius, speed, font, and type value.
    """
    tokens = {
        **palette(theme),
        **RADII,
        **MOTION,
        **FONTS,
        **SIZES,
        **TRACKING,
    }
    lines = [selector + " {", "    color-scheme: " + str(theme).lower() + ";"]
    for name, value in tokens.items():
        lines.append("    --" + name + ": " + value + ";")
    lines.append("}")
    return "\n".join(lines)
