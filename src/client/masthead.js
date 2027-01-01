/**
 * The page chrome: the sidebar icon, the masthead with its page tabs and
 * search, the action bar and the footer.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import {
  ACCENT,
  btnPrimary,
  btnSecondary,
  chip,
  COLORS,
  field,
  label2,
  mono,
  READ_WIDTH,
  space,
  T,
  textButton,
  type,
} from './design.js'

/** @param {{PORT, actionButton, divider, h, pageTabButton, serifTitle, statusDot, tablistKeys, visuallyHidden}} deps */
export function createMasthead({
  PORT,
  actionButton,
  divider,
  h,
  pageTabButton,
  serifTitle,
  statusDot,
  tablistKeys,
  visuallyHidden,
}) {
  function MeetingIcon() {
    return h(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: 18,
        height: 18,
        'aria-hidden': true,
        focusable: 'false',
        style: { display: 'block', pointerEvents: 'none' },
      },
      h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: 'currentColor' }),
      h('path', {
        d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
      }),
      h('path', { d: 'M12 18v3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
      h('rect', { x: 6, y: 21, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor' }),
    )
  }

  /**
   * `sheet` lines the bar's content up with a reading column below it (the
   * library's); the rule under the bar still spans the page.
   */
  function MeetingActionBar({ context, actions, search, sheet = false }) {
    const row = [
      ...context,
      // `actions` is one element (a tab's action component) or an array (the
      // library batch), so it is rendered as a child rather than spread.
      context.length > 0 && actions ? divider() : null,
      actions,
      // Search takes the width left over and wraps to its own line rather than
      // squeezing the actions; the cap keeps a wide pane from stretching it.
      search
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                flex: '1 1 220px',
                minWidth: 0,
                maxWidth: 420,
                marginLeft: 'auto',
              },
            },
            search,
          )
        : null,
    ]
    const line = {
      display: 'flex',
      alignItems: 'center',
      gap: space.xs + 2,
      flexWrap: 'wrap',
      minWidth: 0,
    }
    return h(
      'div',
      { style: { ...line, padding: `${space.xs + 2}px ${space.lg}px`, borderBottom: `1px solid ${T.border1}` } },
      sheet ? h('div', { style: { ...line, flex: 1, maxWidth: READ_WIDTH, marginInline: 'auto' } }, ...row) : row,
    )
  }

  function MeetingSearchBox({ t, search, query, occurrences, safeMatchIndex, onSearch, onStep }) {
    return h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: space.xs + 2,
          flexWrap: 'wrap',
          flex: '1 1 180px',
          minWidth: 0,
          maxWidth: 420,
        },
      },
      h('input', {
        type: 'search',
        value: search,
        placeholder: t('searchPlaceholder'),
        'aria-label': t('searchPlaceholder'),
        onChange: event => onSearch(event.target.value),
        onKeyDown: event => {
          if (event.nativeEvent && event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            onStep(event.shiftKey ? -1 : 1)
          }
          if (event.key === 'Escape') onSearch('')
        },
        style: { ...field(), flex: '1 1 120px', width: 'auto', minWidth: 0, height: 26 },
      }),
      query
        ? h(
            'span',
            { style: { ...label2(), ...mono, whiteSpace: 'nowrap', flexShrink: 0 } },
            occurrences.length > 0 ? safeMatchIndex + 1 + '/' + occurrences.length : t('searchNoMatch'),
          )
        : null,
      query
        ? actionButton('◀', () => onStep(-1), {
            key: 'prev',
            size: 'small',
            title: t('searchPrev'),
            ariaLabel: t('searchPrev'),
          })
        : null,
      query
        ? actionButton('▶', () => onStep(1), {
            key: 'next',
            size: 'small',
            title: t('searchNext'),
            ariaLabel: t('searchNext'),
          })
        : null,
      query
        ? actionButton('×', () => onSearch(''), {
            key: 'clear',
            size: 'small',
            title: t('searchClear'),
            ariaLabel: t('searchClear'),
          })
        : null,
    )
  }

  const mastheadChip = (label, title) => h('span', { title, style: chip() }, label)

  const PAGE_TABS = ['transcript', 'minutes', 'notes', 'library']

  const SETTINGS_TABS = ['general', 'minutes', 'translate', 'speakers', 'audio']

  function MeetingMasthead({
    t,
    tab,
    onSelectTab,
    recording,
    elapsed,
    statusText,
    statusTone,
    title,
    titleNote,
    tracks,
    captionCount,
    engineBadge,
    hasRefined,
    showRefined,
    onSetShowRefined,
    onStart,
    onStop,
    startReason,
    stopReason,
    onBlocked,
    onOpenSettings,
    settingsButtonRef,
    importProgress,
    onImport,
    tabs = PAGE_TABS,
    split = false,
  }) {
    const blocked = recording ? stopReason !== null : startReason !== null
    const reason = blocked ? (recording ? stopReason : startReason) : null
    const reasonId = reason ? 'dshm-reason-record' : undefined
    return h(
      'div',
      {
        style: {
          padding: `${space.md}px ${space.lg}px 0`,
          borderBottom: `1px solid ${T.border1}`,
          minWidth: 0,
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: space.sm,
            rowGap: space.xs,
            minWidth: 0,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: space.sm,
              flex: '0 1 auto',
              minWidth: 0,
              fontSize: type.xs,
              color: T.label2,
              lineHeight: 1.6,
            },
          },
          statusDot(recording ? ACCENT : statusTone === 'error' ? T.error : T.idle, recording),
          h('span', { style: { color: recording ? COLORS.accentText : T.label2 } }, statusText),
          recording && elapsed != null ? h('span', { style: { ...mono, color: T.label } }, elapsed) : null,
        ),
        h(
          'h2',
          {
            title,
            style: {
              display: 'block',
              margin: 0,
              flex: '1 1 140px',
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              ...serifTitle(type.lg),
            },
          },
          title,
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: space.xs,
              flexWrap: 'wrap',
              flex: '0 1 auto',
              minWidth: 0,
              maxWidth: '100%',
              marginLeft: 'auto',
            },
          },
          // The refined-text switch exists only once there is refined text to show.
          hasRefined
            ? h(
                'button',
                {
                  type: 'button',
                  'aria-pressed': showRefined ? 'true' : 'false',
                  title: t('showRefined'),
                  onClick: () => onSetShowRefined(!showRefined),
                  className: 'dshm-btn',
                  style: {
                    ...chip(showRefined ? 'accent' : 'idle'),
                    cursor: 'pointer',
                    font: 'inherit',
                    height: 22,
                    flexShrink: 0,
                  },
                },
                t('showRefined'),
              )
            : null,
          // An imported recording goes through the same pipeline as the microphone;
          // while one streams in, the masthead says so instead of offering Start.
          importProgress
            ? h(
                'span',
                { style: { ...label2(), minWidth: 0, overflowWrap: 'anywhere' } },
                t('importing', {
                  index: importProgress.index ?? 1,
                  count: importProgress.count ?? 1,
                  name: importProgress.name,
                  pct: Math.round((importProgress.sent / Math.max(1, importProgress.total)) * 100),
                }),
              )
            : recording
              ? null
              : h(
                  'label',
                  {
                    className: 'dshm-btn',
                    title: t('importHint'),
                    style: {
                      ...btnSecondary(),
                      height: 32,
                      display: 'inline-flex',
                      alignItems: 'center',
                      cursor: 'pointer',
                      flexShrink: 0,
                    },
                  },
                  t('importAudio'),
                  h('input', {
                    type: 'file',
                    multiple: true,
                    accept: 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac',
                    style: { display: 'none' },
                    'aria-label': t('importAudio'),
                    onChange: event => {
                      const files = event.target.files ? Array.from(event.target.files) : []
                      event.target.value = ''
                      if (files.length > 0 && onImport) void onImport(files)
                    },
                  }),
                ),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              title: reason ?? undefined,
              'aria-disabled': blocked ? 'true' : undefined,
              'aria-describedby': reasonId,
              onClick: blocked
                ? reason && onBlocked
                  ? () => onBlocked(reason)
                  : undefined
                : recording
                  ? onStop
                  : onStart,
              style: {
                ...(recording
                  ? { ...btnSecondary(), height: 32, borderColor: COLORS.accentLine, color: COLORS.accentText }
                  : { ...btnPrimary(), height: 32 }),
                flexShrink: 0,
              },
            },
            // Start carries a filled dot; Stop an outlined one with the accent dot inside.
            h('span', {
              'aria-hidden': true,
              style: {
                width: 8,
                height: 8,
                borderRadius: 4,
                boxSizing: 'border-box',
                background: recording ? ACCENT : 'currentColor',
              },
            }),
            t(recording ? 'stop' : 'start'),
            reasonId ? h('span', { id: reasonId, style: visuallyHidden }, reason) : null,
          ),
          h(
            'button',
            {
              type: 'button',
              ref: settingsButtonRef,
              className: 'dshm-btn',
              title: t('settings'),
              onClick: onOpenSettings,
              style: { ...textButton(), flexShrink: 0 },
            },
            t('settings'),
          ),
        ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: space.sm,
            rowGap: space.xs,
            marginTop: space.xs,
            minWidth: 0,
          },
        },
        h(
          'div',
          {
            role: 'tablist',
            'aria-label': t('meetingTitle'),
            onKeyDown: tablistKeys(tabs, onSelectTab),
            style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', minWidth: 0 },
          },
          ...tabs.map(value =>
            pageTabButton({
              label: t(split && value === 'transcript' ? 'tabMeeting' : value),
              value,
              active: tab === value,
              onSelect: onSelectTab,
            }),
          ),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'flex-end',
              minWidth: 0,
              marginLeft: 'auto',
            },
          },
          titleNote ? mastheadChip(titleNote) : null,
          ...(tracks || []).map(track =>
            mastheadChip(
              t(track === 'mic' ? 'sourceMic' : 'audioSystem'),
              t(track === 'mic' ? 'trackMicTitle' : 'trackSystemTitle'),
            ),
          ),
          mastheadChip(t('segments', { n: captionCount })),
          engineBadge ? mastheadChip(engineBadge.label, engineBadge.title) : null,
        ),
      ),
    )
  }

  function PageFooter({ t, state, settings }) {
    const status = state.overlay?.status
    const enabled = settings?.overlayEnabled !== false
    const problem = status === 'failed' || status === 'unavailable'
    const overlayKey = !enabled
      ? 'overlayOff'
      : status === 'unavailable'
        ? 'overlayUnavailable'
        : status === 'failed'
          ? 'overlayFailed'
          : status === 'starting'
            ? 'overlayStarting'
            : status === 'running'
              ? 'overlayRunning'
              : state.status === 'recording'
                ? 'overlayStarting'
                : 'overlayStandby'
    return h(
      'div',
      {
        style: {
          padding: `${space.xs + 2}px ${space.lg}px`,
          borderTop: `1px solid ${T.border1}`,
          fontSize: type.xs,
          color: T.label2,
          display: 'flex',
          gap: space.md,
          background: T.sidebarFill,
          ...mono,
        },
      },
      h('span', null, t('engineLabel', { port: PORT })),
      state.dir
        ? h(
            'span',
            { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            String(state.dir).split(/[\\/]/).pop(),
          )
        : null,
      h(
        'span',
        {
          role: 'status',
          title: state.overlay?.reason,
          style: { marginLeft: 'auto', color: problem && settings?.overlayEnabled !== false ? T.error : undefined },
        },
        t(overlayKey),
      ),
    )
  }

  return { MeetingActionBar, MeetingIcon, MeetingMasthead, MeetingSearchBox, PAGE_TABS, PageFooter, SETTINGS_TABS }
}
