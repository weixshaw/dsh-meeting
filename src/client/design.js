/**
 * Design system for the meeting panel: theme tokens, the type scale and the
 * style-object factories every view shares.
 *
 * Editorial and document-like: a serif for headings, the host's UI font for
 * body copy, hairline borders, layered surfaces and no motion beyond the pulse
 * on the recording dot. Pure data and functions only, so Node tests can import
 * it and the bundle stays free of runtime imports.
 *
 * Colour comes from the DSH theme tokens. Every fallback is a CSS system colour
 * (or a `color-mix` over one), so a missing token still flips with the page's
 * colour scheme instead of pinning a light or dark grey. The one exception is
 * the warm accent used for recording and primary actions.
 */

/** The single warm accent: a restrained terracotta that reads on paper and on ink. */
export const ACCENT = '#b4533c'

/** Theme tokens with adaptive fallbacks. */
export const T = Object.freeze({
  bgBase: 'var(--dsw-alias-bg-base, Canvas)',
  bgLayer1: 'var(--dsw-alias-bg-layer-1, color-mix(in srgb, CanvasText 4%, Canvas))',
  bgLayer2: 'var(--dsw-alias-bg-layer-2, color-mix(in srgb, CanvasText 8%, Canvas))',
  bgOverlay: 'var(--dsw-alias-bg-overlay, Canvas)',
  sidebarFill: 'var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1, Canvas))',
  border1: 'var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 14%, Canvas))',
  border2: 'var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 26%, Canvas))',
  brand: 'var(--dsw-alias-brand-primary, AccentColor)',
  label: 'var(--dsw-alias-label-primary, CanvasText)',
  label2: 'var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 62%, Canvas))',
  error: 'var(--dsw-alias-state-error-primary, color-mix(in srgb, CanvasText 72%, Canvas))',
  idle: 'var(--dsw-alias-state-idle-primary, color-mix(in srgb, CanvasText 45%, Canvas))',
  success: 'var(--dsw-alias-state-success-primary, color-mix(in srgb, CanvasText 62%, Canvas))',
  warn: 'var(--dsw-alias-state-warn-primary, color-mix(in srgb, CanvasText 72%, Canvas))',
})

/** `color-mix` helper; `base` defaults to transparent so the result is a tint. */
export const mix = (color, percent, base = 'transparent') => `color-mix(in srgb, ${color} ${percent}%, ${base})`

/** Derived colours: tints and lines built from the tokens above. */
export const COLORS = Object.freeze({
  accent: ACCENT,
  // Pulled well toward the label colour: a dark brick on paper, a light terracotta on ink, ≥ 4.5:1 in both.
  accentText: mix(ACCENT, 62, T.label),
  accentTint: mix(ACCENT, 11),
  accentLine: mix(ACCENT, 55),
  highlight: mix(T.brand, 16),
  searchMatch: mix(T.warn, 22),
  mark: mix(T.warn, 38),
  translation: T.label2,
  del: T.error,
  ins: T.success,
  delBg: mix(T.error, 12),
  insBg: mix(T.success, 14),
  annotationBg: mix(T.warn, 12),
  annotationBorder: mix(T.warn, 35),
  verifiedBg: mix(T.success, 10),
  verifiedBorder: mix(T.success, 32),
  warnBg: mix(T.warn, 12),
  errorBg: mix(T.error, 10),
  infoBg: mix(T.label, 5),
  // A shadow has to be dark in every theme; a CanvasText mix would glow white on dark.
  overlayShadow: 'rgba(0,0,0,.28)',
  // Text-view surfaces: body text, card fills, hairlines and jump links.
  text: T.label,
  surface: T.bgLayer1,
  border1: T.border1,
  border2: T.border2,
  link: T.brand,
})

/** Serif stack for headings and titles: Latin faces first, then CJK, then a generic serif. */
export const SERIF =
  "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', Georgia, serif"

/** Type scale in px; body copy keeps a line-height of at least 1.55. */
export const type = Object.freeze({ xs: 12, sm: 13, md: 15, lg: 19, xl: 24 })

/** Tabular numerals for timestamps, counters and durations. */
export const mono = Object.freeze({ fontVariantNumeric: 'tabular-nums' })

/** Spacing steps (4 / 8 / 12 / 16 / 24) and radii. */
export const space = Object.freeze({ xs: 4, sm: 8, md: 12, lg: 16, xl: 24 })
export const radius = Object.freeze({ sm: 6, md: 10, lg: 12 })

/**
 * The widest a single reading column gets. A list or a document that fills a
 * wide main panel puts its actions a screen away from its titles; past this
 * width the column is centred and the margins stay empty. The two-column
 * meeting view is not capped: both columns are under it already.
 */
export const READ_WIDTH = 1040

/** The one animation: a gentle pulse on the recording dot, plus the static rules inline styles cannot express. */
export const PULSE_ID = 'dsh-meeting-pulse'
export const PAGE_CLASS = 'dsh-meeting-page'
export const CSS = `
@keyframes dsh-meeting-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
.${PAGE_CLASS} .dshm-dot-rec {
  animation: dsh-meeting-pulse 1.6s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .${PAGE_CLASS} .dshm-dot-rec {
    animation: none;
  }
}
.${PAGE_CLASS} :focus-visible {
  outline: 2px solid ${T.brand};
  outline-offset: 2px;
}
.${PAGE_CLASS} .dshm-resize {
  display: grid; place-items: center; cursor: col-resize; touch-action: none; user-select: none;
  background: linear-gradient(${T.border1}, ${T.border1}) center / 1px 100% no-repeat;
}
.${PAGE_CLASS} .dshm-resize::before {
  content: ''; width: 4px; height: 34px; border-radius: 2px; background: ${T.border2};
}
.${PAGE_CLASS} .dshm-resize:is(:hover, :active, :focus-visible)::before { background: ${T.brand}; }
.${PAGE_CLASS} .dshm-hover:hover {
  background: ${T.bgLayer1};
}
.${PAGE_CLASS} .dshm-hover-soft:hover {
  background: ${COLORS.infoBg};
}
.${PAGE_CLASS} .dshm-chipbox:focus-within {
  border-color: ${T.brand};
}
.${PAGE_CLASS} .dshm-btn:hover {
  filter: brightness(0.96);
}
.${PAGE_CLASS} .dshm-btn:active {
  filter: brightness(0.92);
}
.${PAGE_CLASS} .dshm-scrub {
  appearance: none;
  -webkit-appearance: none;
  flex: 1 1 60px;
  min-width: 40px;
  height: 24px;
  margin: 0;
  padding: 0;
  background: transparent;
  cursor: pointer;
}
.${PAGE_CLASS} .dshm-scrub::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 4px;
  background: linear-gradient(to right, ${ACCENT} var(--dshm-progress, 0%), ${T.bgLayer2} var(--dshm-progress, 0%));
}
.${PAGE_CLASS} .dshm-scrub::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 12px;
  height: 12px;
  margin-top: -4px;
  border-radius: 50%;
  background: ${T.brand};
  border: 2px solid ${T.bgBase};
  box-sizing: border-box;
}
.${PAGE_CLASS} .dshm-scrub:hover::-webkit-slider-thumb { transform: scale(1.15); }
.${PAGE_CLASS} .dshm-scrub::-moz-range-track { height: 4px; border-radius: 4px; background: ${T.bgLayer2}; }
.${PAGE_CLASS} .dshm-scrub::-moz-range-progress { height: 4px; border-radius: 4px; background: ${ACCENT}; }
.${PAGE_CLASS} .dshm-scrub::-moz-range-thumb { width: 10px; height: 10px; border-radius: 50%; border: 2px solid ${T.bgBase}; background: ${T.brand}; }
.${PAGE_CLASS} .dshm-scrub:disabled { opacity: 0.45; cursor: not-allowed; }
`.trim()

/** Shared control primitives. */
const controlBase = {
  fontFamily: 'inherit',
  boxSizing: 'border-box',
  minWidth: 0,
  color: T.label,
}

const buttonBase = {
  ...controlBase,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 30,
  padding: '0 12px',
  borderRadius: radius.sm,
  fontSize: type.sm,
  lineHeight: 1,
  cursor: 'pointer',
  border: '1px solid transparent',
  background: 'transparent',
  whiteSpace: 'nowrap',
}

/** A 30 px text field, select or number input. */
export const field = () => ({
  ...controlBase,
  height: 30,
  padding: '0 8px',
  borderRadius: radius.sm,
  fontSize: type.sm,
  background: T.bgLayer1,
  border: `1px solid ${T.border2}`,
})

/** A multiline field. */
export const textarea = () => ({
  ...field(),
  height: 'auto',
  padding: '6px 8px',
  lineHeight: 1.55,
  resize: 'vertical',
})

/** `<option>`s are painted by the OS; give them the panel colours inline. */
export const optionStyle = Object.freeze({ background: T.bgOverlay, color: T.label })

/** A small pill label. `accent` is for the recording state, `solid` for a restful badge. */
export const chip = (variant = 'idle') => ({
  display: 'inline-block',
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  verticalAlign: 'bottom',
  fontSize: type.xs,
  lineHeight: 1.55,
  padding: '2px 9px',
  borderRadius: 999,
  border: `1px solid ${T.border1}`,
  color: T.label2,
  background: 'transparent',
  ...(variant === 'accent'
    ? { color: COLORS.accentText, borderColor: COLORS.accentLine, background: COLORS.accentTint }
    : {}),
  ...(variant === 'solid' ? { background: T.bgLayer2, color: T.label } : {}),
})

/**
 * A chip with a control inside (a × to remove it): the name ellipsizes in its
 * own span so the control stays reachable at the edge.
 */
export const chipRemovable = (variant = 'solid') => ({
  ...chip(variant),
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  overflow: 'visible',
  textOverflow: 'clip',
})

/** The ellipsizing name inside a removable chip. */
export const chipName = () => ({ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 })

/** The primary action: warm accent tint, accent text, never a filled block. */
export const btnPrimary = () => ({
  ...buttonBase,
  height: 32,
  padding: '0 14px',
  fontWeight: 600,
  color: COLORS.accentText,
  background: COLORS.accentTint,
  borderColor: COLORS.accentLine,
})

/** A quiet outlined button. */
export const btnSecondary = () => ({ ...buttonBase, borderColor: T.border2, background: T.bgLayer1 })

/** An unobtrusive button for secondary actions. */
export const btnGhost = () => ({ ...buttonBase, color: T.label2, padding: '0 8px' })

/** A text-only button (settings, close). */
export const textButton = () => ({ ...btnGhost(), height: 'auto', padding: '2px 4px', fontSize: type.xs })

/** Page tabs: text with an underline for the active one. */
export const tabActive = () => ({
  ...buttonBase,
  height: 'auto',
  padding: '6px 2px',
  marginRight: space.md,
  border: 'none',
  borderRadius: 0,
  borderBottom: `2px solid ${T.label}`,
  color: T.label,
  fontWeight: 600,
})
export const tabIdle = () => ({ ...tabActive(), borderBottomColor: 'transparent', color: T.label2, fontWeight: 400 })

/** A layered card on the base surface. */
export const card = () => ({
  background: T.bgLayer1,
  border: `1px solid ${T.border1}`,
  borderRadius: radius.md,
  padding: space.md,
})

/** Secondary label and a one-line hint under a control. */
export const label2 = () => ({ fontSize: type.xs, color: T.label2, lineHeight: 1.55 })
export const hint = () => ({ ...label2(), marginTop: space.xs })

/** Serif section heading inside the settings dialog. */
export const sectionTitle = () => ({
  fontFamily: SERIF,
  fontSize: type.md,
  fontWeight: 600,
  color: T.label,
  margin: `${space.lg}px 0 ${space.sm}px`,
})

/** Label column plus control, for settings rows. */
export const fieldRow = () => ({
  display: 'grid',
  gridTemplateColumns: '128px minmax(0, 1fr)',
  alignItems: 'center',
  gap: space.sm,
  marginBottom: space.sm,
})

/** The disabled treatment shared by every button: dimmed, with the reason on hover. */
export const disabledStyle = Object.freeze({ opacity: 0.45, cursor: 'not-allowed' })
