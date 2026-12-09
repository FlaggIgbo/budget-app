# Design: Budget App

The locked system. Every Hallmark run reads this first and pages share it. Change it on purpose; the file is the rule.

## System
- Genre: modern-minimal
- Shape of the first page: app screen
- Theme: Console (dealt 2/3, seed `personal-finance-tracker-monitoring-285a·70c8ce7a·2026-12-09·r0`)
- Axes: dark/grotesk-sans/chromatic-amber · posture: restrained (with `paper` light colourway for `ThemeService`)

## Tokens
`client/src/tokens.css` is the source of truth. The roles:
```css
:root {
  --color-paper: oklch(17% 0.008 250);  --color-paper-2: oklch(21% 0.009 250);  --color-paper-3: oklch(13.5% 0.007 250);
  --color-ink: oklch(95% 0.005 250);  --color-ink-2: oklch(83% 0.008 250);  --color-muted: oklch(71% 0.01 250);
  --color-rule: oklch(31% 0.01 250);  --color-rule-2: oklch(42% 0.012 250);
  --color-accent: oklch(82% 0.15 80);  --color-accent-ink: oklch(18% 0.04 75);  --color-focus: oklch(82% 0.15 80);
  --color-cool: oklch(77% 0.12 245);  --color-ok: oklch(76% 0.15 150);  --color-bad: oklch(70% 0.17 25);
  --font-display: "Host Grotesk", ui-sans-serif, system-ui, sans-serif;
  --font-body: var(--font-display);
  --font-outlier: "Atkinson Hyperlegible Mono", ui-monospace, monospace;
  --radius-card: 10px;  --radius-pill: 6px;  --rule-hair: 1px;  --shadow-card: none;
}
```
The spacing scale, the fixed 1.2 app type scale, the easings and the durations live in `client/src/tokens.css`. Light mode (`html[data-theme='light']` / `prefers-color-scheme: light`) maps to Console's `paper` colourway (`oklch(98% 0.006 85)` ground, `oklch(19% 0.010 60)` ink, `oklch(54% 0.14 70)` amber, `oklch(52% 0.14 250)` cool).

## Controls
- Primary: `--color-accent` fill with `--color-accent-ink` · `6px` (`--radius-pill`) · `36px` (44px hit target)
- Secondary: `1px solid var(--color-rule-2)` on `--color-paper-2` · same radius and height

## Motion
- Character: still; `--dur-micro` (120ms) and `--dur-short` (220ms) on `--ease-out` for state changes only; under reduced motion everything ends at once.

## Exports
`client/src/tokens.css` in this project. Angular Material 3 `--mat-sys-*` overrides in `client/src/styles.scss` map to Hallmark tokens.
