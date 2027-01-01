/**
 * Page layout pieces: the reading columns and the right-hand pane switch.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import { chip, space, T } from './design.js'

/** @param {{MinutesSplitPane, NotesQaPane, React, h, tablistKeys, visuallyHidden}} deps */
export function createLayout({ MinutesSplitPane, NotesQaPane, React, h, tablistKeys, visuallyHidden }) {
  function ReadingColumns({ t, width, preference, children }) {
    const [ratio, setRatio] = React.useState(() => preference.current)
    const available = width - 12
    const min = Math.max(30, Math.ceil((370 / available) * 100))
    const max = 100 - min
    const clamp = value => Math.min(max, Math.max(min, Math.round(value)))
    const left = clamp(Number.isFinite(ratio) ? ratio : 50)
    const resize = value => {
      preference.current = clamp(value)
      setRatio(preference.current)
    }
    const onKeyDown = event => {
      const targets = { ArrowLeft: left - 2, ArrowRight: left + 2, Home: min, End: max, Enter: 50 }
      if (!Object.hasOwn(targets, event.key)) return
      event.preventDefault()
      event.stopPropagation()
      resize(targets[event.key])
    }
    return h(
      'div',
      {
        style: {
          display: 'grid',
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          gridTemplateRows: 'minmax(0, 1fr)',
          gridTemplateColumns: `minmax(0, ${left}fr) 12px minmax(0, ${100 - left}fr)`,
        },
      },
      children[0],
      h(
        'div',
        {
          role: 'separator',
          tabIndex: 0,
          className: 'dshm-resize',
          'aria-label': t('columnResize'),
          'aria-describedby': 'dshm-resize-help',
          'aria-orientation': 'vertical',
          'aria-valuemin': min,
          'aria-valuemax': max,
          'aria-valuenow': left,
          'aria-valuetext': `${left}%`,
          title: t('columnResizeHint'),
          onKeyDown,
          onDoubleClick: () => resize(50),
          onPointerDown: event => {
            if (event.button !== 0 || !event.isPrimary) return
            event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture(event.pointerId)
          },
          onPointerMove: event => {
            const handle = event.currentTarget
            if (!handle.hasPointerCapture(event.pointerId)) return
            const rect = handle.parentElement.getBoundingClientRect()
            if (rect.width > 12) resize(((event.clientX - rect.left - 6) / (rect.width - 12)) * 100)
          },
        },
        h('span', { id: 'dshm-resize-help', style: visuallyHidden }, t('columnResizeHint')),
      ),
      children[1],
    )
  }

  function MeetingRightPane({ t, minutesProps, notesProps, tab, onSelect }) {
    const tabs = [
      ['minutes', t('minutes')],
      ['notes', t('notes')],
    ]
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
      h(
        'div',
        {
          role: 'tablist',
          'aria-label': tabs.map(([, label]) => label).join(' / '),
          onKeyDown: tablistKeys(
            tabs.map(([key]) => key),
            onSelect,
          ),
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: space.xs,
            padding: `${space.xs}px ${space.md}px`,
            borderBottom: `1px solid ${T.border1}`,
            flexShrink: 0,
            flexWrap: 'wrap',
            minWidth: 0,
          },
        },
        ...tabs.map(([key, label]) =>
          h(
            'button',
            {
              key,
              type: 'button',
              role: 'tab',
              id: `dshm-right-${key}`,
              'aria-controls': 'dshm-right-content',
              'aria-selected': tab === key ? 'true' : 'false',
              onClick: () => onSelect(key),
              className: 'dshm-btn',
              style: {
                ...chip(tab === key ? 'solid' : 'idle'),
                cursor: 'pointer',
                font: 'inherit',
                padding: '2px 10px',
                fontWeight: 600,
                flexShrink: 0,
              },
            },
            label,
          ),
        ),
      ),
      h(
        'div',
        {
          role: 'tabpanel',
          id: 'dshm-right-content',
          'aria-labelledby': `dshm-right-${tab}`,
          style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 },
        },
        tab === 'minutes'
          ? h(MinutesSplitPane, minutesProps)
          : h(NotesQaPane, { ...notesProps, key: notesProps.meetingKey }),
      ),
    )
  }

  return { MeetingRightPane, ReadingColumns }
}
