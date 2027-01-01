/**
 * Shared control primitives over the design vocabulary: buttons, tabs, chips,
 * field rows and the model / effort / context pickers the settings and action
 * bars are built from.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import * as design from './design.js'
import {
  btnGhost,
  btnSecondary,
  disabledStyle,
  field,
  fieldRow,
  hint,
  label2,
  optionStyle,
  sectionTitle,
  SERIF,
  space,
  T,
  tabActive,
  tabIdle,
  textarea,
  type,
} from './design.js'
import { domKey, LANGS } from './format.js'
import { createQuickControls } from './quick-controls.js'

/** @param {{React, h}} deps */
export function createPrimitives({ React, h }) {
  const serifTitle = (size, extra = {}) => ({
    fontFamily: SERIF,
    fontSize: size,
    fontWeight: 600,
    lineHeight: 1.3,
    color: T.label,
    ...extra,
  })

  const section = label => h('div', { style: sectionTitle() }, label)

  const settingRow = (label, control2, options = {}) => {
    const named =
      control2 &&
      control2.type === 'input' &&
      control2.props &&
      control2.props.type === 'number' &&
      !control2.props['aria-label'] &&
      typeof label === 'string'
        ? { ...control2, props: { ...control2.props, 'aria-label': label } }
        : control2
    return h(
      'div',
      { key: options.key, style: fieldRow() },
      h('span', { style: label2() }, label),
      h('div', { style: { minWidth: 0 } }, named, options.hint ? h('div', { style: hint() }, options.hint) : null),
    )
  }

  const toggleRow = (label, checked, onchange, options = {}) =>
    h(
      'label',
      {
        key: options.key,
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          gap: space.sm,
          fontSize: type.sm,
          lineHeight: 1.55,
          cursor: 'pointer',
          margin: options.margin ?? '0 0 4px',
        },
      },
      h('input', {
        type: 'checkbox',
        checked,
        onChange: event => onchange(event.target.checked),
        style: { marginTop: 3, accentColor: T.brand },
      }),
      h('span', null, label),
    )

  const divider = () => h('span', { style: { width: 1, height: 18, background: T.border1, flex: '0 0 auto' } })

  const visuallyHidden = Object.freeze({
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  })

  const actionButton = (label, onClick, options = {}) => {
    const blocked = options.disabled === true
    const reason = blocked ? (options.reason ?? options.title ?? null) : null
    const reasonId = reason ? domKey('reason', options.key ?? label) : undefined
    const rest =
      options.size === 'small' ? { ...btnGhost(), height: 24, fontSize: type.xs, padding: '0 7px' } : btnGhost()
    return h(
      'button',
      {
        key: options.key,
        type: 'button',
        onClick: blocked ? (reason && options.onBlocked ? () => options.onBlocked(reason) : undefined) : onClick,
        'aria-disabled': blocked ? 'true' : undefined,
        'aria-describedby': reasonId,
        'aria-expanded': options.expanded,
        'aria-controls': options.controls,
        title: reason ?? options.title ?? options.ariaLabel,
        'aria-label': options.ariaLabel,
        className: 'dshm-btn',
        style: { ...rest, ...(blocked ? disabledStyle : {}) },
      },
      label,
      reasonId ? h('span', { id: reasonId, style: visuallyHidden }, reason) : null,
    )
  }

  const smallButton = (label, onClick, key) => actionButton(label, onClick, { key, size: 'small' })

  const trapTabKey = event => {
    if (event.key !== 'Tab' || typeof event.currentTarget?.querySelectorAll !== 'function') return
    const focusable = [
      ...event.currentTarget.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(node => !node.hasAttribute('aria-hidden'))
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const tablistKeys = (values, onSelect) => event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const current = event.target
    const tabs =
      typeof event.currentTarget?.querySelectorAll === 'function'
        ? [...event.currentTarget.querySelectorAll('[role="tab"]')]
        : []
    const at = tabs.indexOf(current)
    if (at < 0 || tabs.length === 0) return
    event.preventDefault()
    const step = event.key === 'ArrowRight' ? 1 : tabs.length - 1
    const next = (at + step) % tabs.length
    if (tabs[next] && typeof tabs[next].focus === 'function') tabs[next].focus()
    onSelect(values[next])
  }

  const pageTabButton = ({ label, value, active, onSelect }) =>
    h(
      'button',
      {
        key: value,
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
        'aria-current': active ? 'page' : undefined,
        onClick: () => onSelect(value),
        style: active ? tabActive() : tabIdle(),
      },
      label,
    )

  const settingsTabButton = ({ id, label, active, onSelect }) =>
    h(
      'button',
      {
        key: id,
        type: 'button',
        role: 'tab',
        'aria-selected': active ? 'true' : 'false',
        'aria-current': active ? 'page' : undefined,
        onClick: () => onSelect(id),
        style: active ? { ...tabActive(), marginRight: space.md } : { ...tabIdle(), marginRight: space.md },
      },
      label,
    )

  const languageOptions = autoLabel => [
    h('option', { key: 'auto', value: 'auto', style: optionStyle }, autoLabel),
    ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle }, lang.name)),
  ]

  const numberInput = (value, step, min, max, onchange, label = '') =>
    h('input', {
      type: 'number',
      step,
      min,
      max,
      defaultValue: value,
      'aria-label': label || undefined,
      onBlur: event => onchange(Number(event.target.value)),
      style: { ...field(), width: 84 },
    })

  const modelRow = ({ t, modelKey, label, note, size, installed, offline, onDownload }) =>
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: space.sm + 2,
          padding: '8px 0',
          borderBottom: `1px solid ${T.border1}`,
        },
      },
      h(
        'div',
        { style: { flex: 1, minWidth: 0 } },
        h('div', { style: { fontSize: type.sm, lineHeight: 1.5 } }, label),
        note ? h('div', { style: hint() }, note) : null,
      ),
      h(
        'span',
        { style: { ...label2(), color: installed ? T.success : T.warn, whiteSpace: 'nowrap' } },
        installed ? t('installed') : t('missing'),
      ),
      installed
        ? null
        : h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: { ...btnSecondary(), ...(offline ? disabledStyle : {}) },
              disabled: offline,
              title: offline ? t('engineOfflineHint') : undefined,
              onClick: () => onDownload(modelKey),
            },
            `${t('download')} ${size}`,
          ),
    )

  const EFFORT_LEVELS = [
    ['auto', 'effortAuto'],
    ['off', 'effortOff'],
    ['low', 'effortLow'],
    ['high', 'effortHigh'],
    ['max', 'effortMax'],
  ]

  const CONTEXT_LEVELS = [0, 1, 2, 3, 4, 5]

  const modelSelect = ({ t, value, settingKey, routes, onPatch, compact = false, label = null, hint = null }) =>
    h(
      'select',
      {
        value,
        onChange: event => void onPatch({ [settingKey]: event.target.value }),
        title: hint || t(settingKey),
        'aria-label': label || t(settingKey),
        style: {
          ...field(),
          maxWidth: 220,
          ...(compact ? { height: 26, fontSize: type.xs, padding: '0 6px' } : {}),
        },
      },
      h('option', { value: 'auto', style: optionStyle }, t('autoModel')),
      (routes || []).map(item =>
        h(
          'option',
          {
            key: `${item.provider}|${item.model}`,
            value: `${item.provider}|${item.model}`,
            style: optionStyle,
          },
          item.name || item.model,
        ),
      ),
    )

  const QuickControls = createQuickControls({ React, h, design: design, modelSelect })

  const effortSelect = ({ t, value, settingKey, onPatch }) =>
    h(
      'select',
      {
        value,
        onChange: event => void onPatch({ [settingKey]: event.target.value }),
        title: t(settingKey),
        'aria-label': t(settingKey),
        style: { ...field(), maxWidth: 220 },
      },
      EFFORT_LEVELS.map(([level, label]) => h('option', { key: level, value: level, style: optionStyle }, t(label))),
    )

  const contextSelect = ({ t, value, settingKey, onPatch }) =>
    h(
      'select',
      {
        value: String(value),
        onChange: event => void onPatch({ [settingKey]: Number(event.target.value) }),
        title: t(settingKey),
        'aria-label': t(settingKey),
        style: { ...field(), maxWidth: 220 },
      },
      CONTEXT_LEVELS.map(n =>
        h(
          'option',
          { key: n, value: String(n), style: optionStyle },
          n === 0 ? t('contextOff') : t('contextLines', { n }),
        ),
      ),
    )

  const effortRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
    settingRow(label, effortSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })

  const contextRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
    settingRow(label, contextSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })

  const promptField = (t, { label, note, placeholder, value, settingKey, onPatch, rows = 6 }) =>
    h(
      'div',
      { key: settingKey, style: { margin: `${space.sm}px 0` } },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'baseline',
            gap: space.sm,
            marginBottom: space.xs,
            flexWrap: 'wrap',
          },
        },
        h('span', { style: { fontSize: type.sm, color: T.label } }, label),
        h('span', { style: label2() }, note),
      ),
      h('textarea', {
        'aria-label': label,
        defaultValue: value ?? '',
        placeholder,
        rows,
        onBlur: event => void onPatch({ [settingKey]: event.target.value }),
        style: { ...textarea(), width: '100%', minHeight: 96 },
      }),
    )

  const statusDot = (color, recording) =>
    h('span', {
      'aria-hidden': true,
      className: recording ? 'dshm-dot-rec' : undefined,
      style: {
        width: 8,
        height: 8,
        borderRadius: 4,
        flex: '0 0 auto',
        background: color,
        boxSizing: 'border-box',
      },
    })

  return {
    QuickControls,
    actionButton,
    contextRow,
    divider,
    effortRow,
    languageOptions,
    modelRow,
    modelSelect,
    numberInput,
    pageTabButton,
    promptField,
    section,
    serifTitle,
    settingRow,
    settingsTabButton,
    smallButton,
    statusDot,
    tablistKeys,
    toggleRow,
    trapTabKey,
    visuallyHidden,
  }
}
