/**
 * Minutes as a document: audit notices, the pending-annotation navigation,
 * section splitting and the pane and split pane that render the Markdown.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import {
  btnSecondary,
  card,
  COLORS,
  disabledStyle,
  label2,
  mono,
  radius,
  SERIF,
  space,
  T,
  tabActive,
  tabIdle,
  type,
} from './design.js'
import { domKey } from './format.js'
import { pendingAnnotations } from './text-view.js'

/** @param {{React, h, renderMarkdown, scrollOptions, serifTitle, tablistKeys}} deps */
export function createMinutesView({ React, h, renderMarkdown, scrollOptions, serifTitle, tablistKeys }) {
  function MinutesAuditNotice({ t, audit }) {
    const counts = (audit && audit.counts) || {}
    const stale = Boolean(audit && audit.stale)
    const status = audit && !stale ? audit.status : 'unverified'
    const text =
      status === 'verified'
        ? t('minutesVerified', { n: counts.verified ?? 0 })
        : status === 'partial'
          ? t('minutesPartial', { n: counts.verified ?? 0, pending: counts.pending ?? 0 })
          : status === 'review'
            ? t('minutesReview', { n: counts.pending ?? 0 })
            : stale
              ? t('minutesStale')
              : t('minutesUnverified')
    const verified = status === 'verified'
    return h(
      'div',
      {
        role: 'status',
        style: {
          margin: `0 0 ${space.md}px`,
          padding: `${space.sm}px ${space.md}px`,
          borderRadius: radius.sm,
          background: verified ? COLORS.verifiedBg : COLORS.warnBg,
          border: `1px solid ${verified ? COLORS.verifiedBorder : COLORS.annotationBorder}`,
          fontSize: type.xs,
          lineHeight: 1.6,
        },
      },
      h('div', { style: { fontWeight: 600, color: verified ? T.success : T.warn } }, verified ? `✓ ${text}` : text),
      (counts.repaired ?? 0) > 0 && !stale
        ? h('div', { style: { ...label2(), marginTop: 2 } }, t('minutesRepaired', { n: counts.repaired }))
        : null,
    )
  }

  const MINUTES_SECTION_KEYS = [
    ['overview', /^(速览|Overview|概要)$/],
    ['chapters', /^(会议要点|章节|Meeting highlights|Chapters|会議の要点|章立て)$/],
    ['qa', /^(问答|Q&A|質疑応答)$/],
    ['metrics', /^(关键指标|Key figures|主要指標)$/],
  ]

  // A section heading may itself be a jump link: `## [速览](#s0009)`.
  const plainMinutesHeading = heading => heading.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim()

  function splitMinutesSections(markdown) {
    const parts = { overview: [], chapters: [], qa: [], metrics: [], rest: [] }
    let current = 'rest'
    for (const line of String(markdown ?? '').split('\n')) {
      if (line.startsWith('## ')) {
        const heading = plainMinutesHeading(line.slice(3))
        const hit = MINUTES_SECTION_KEYS.find(([, pattern]) => pattern.test(heading))
        current = hit ? hit[0] : 'rest'
      }
      parts[current].push(line)
    }
    return Object.fromEntries(Object.entries(parts).map(([key, lines]) => [key, lines.join('\n').trim()]))
  }

  function nextPendingAnnotation(current, total, delta) {
    if (total <= 0) return null
    if (current === null || current < 0 || current >= total) return delta < 0 ? total - 1 : 0
    return (current + delta + total) % total
  }

  function usePendingAnnotations(source, meetingKey, viewKey = 'all') {
    const annotations = React.useMemo(() => pendingAnnotations(source), [source])
    const scope = meetingKey ?? ''
    const [picked, setPicked] = React.useState(null)
    const total = annotations.length
    const current =
      picked && picked.scope === scope && picked.source === source && picked.index >= 0 && picked.index < total
        ? picked.index
        : null
    const step = delta => {
      const next = nextPendingAnnotation(current, total, delta)
      if (next === null) return null
      setPicked({ scope, source, index: next })
      return next
    }
    React.useEffect(() => {
      if (current === null) return
      const node = document.getElementById(domKey('mtn', current))
      if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(scrollOptions('center'))
    }, [picked, current, viewKey])
    return { annotations, total, current, step, reset: () => setPicked(null) }
  }

  function MinutesPendingNav({ t, total, current, onStep, sticky = false }) {
    if (total <= 0) return null
    const navButton = (key, label, delta, text) =>
      h(
        'button',
        {
          key,
          type: 'button',
          className: 'dshm-btn',
          'aria-label': label,
          'aria-describedby': current === null ? undefined : domKey('mtn', current),
          title: label,
          onClick: () => onStep(delta),
          style: { ...btnSecondary(), height: 26, padding: '0 8px', gap: 4, fontSize: type.xs },
        },
        text,
      )
    return h(
      'div',
      {
        role: 'group',
        'aria-label': t('minutesPendingNav'),
        style: {
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: space.xs,
          margin: `0 0 ${space.sm}px`,
          padding: `${space.xs}px ${space.sm}px`,
          borderRadius: radius.sm,
          borderBottom: `1px solid ${T.border1}`,
          background: sticky ? T.bgBase : 'transparent',
          fontSize: type.xs,
          lineHeight: 1.6,
          ...(sticky ? { position: 'sticky', top: 0, zIndex: 2 } : {}),
        },
      },
      h('span', { style: { fontWeight: 600, color: T.warn } }, t('minutesPendingLabel')),
      h(
        'span',
        { role: 'status', 'aria-live': 'polite', style: { ...mono, color: T.label2 } },
        current === null
          ? t('minutesPendingTotal', { n: total })
          : t('minutesPendingPosition', { current: current + 1, total }),
      ),
      h('span', { style: { flex: 1 } }),
      navButton('prev', t('minutesPendingPrev'), -1, `‹ ${t('minutesPendingPrevShort')}`),
      navButton('next', t('minutesPendingNext'), 1, `${t('minutesPendingNextShort')} ›`),
    )
  }

  function MinutesSplitPane({
    t,
    minutes,
    audit,
    viewing,
    onJump,
    onCopy,
    busy = false,
    onGenerate,
    onCancel,
    cancelling = false,
    progress = null,
    meetingKey = null,
  }) {
    const source = viewing ? viewing.minutes : minutes
    const loaded = source !== null
    const hasMinutes = loaded && source.trim().length > 0
    const [section2, setSection] = React.useState(null)
    const parts = hasMinutes ? splitMinutesSections(source) : {}
    const tabs = hasMinutes
      ? [
          ['overview', t('sectionOverview')],
          ['chapters', t('sectionChapters')],
          ['qa', t('sectionQa')],
          ['metrics', t('sectionMetrics')],
          ['all', t('sectionAll')],
        ].filter(([key]) => key === 'all' || parts[key])
      : []
    const active = tabs.some(([key]) => key === section2) ? section2 : tabs[0]?.[0]
    const shown = hasMinutes ? (active === 'all' ? source : parts[active]) : ''
    const pending = usePendingAnnotations(hasMinutes ? source : '', meetingKey, active)
    const shownStart = hasMinutes ? (active === 'all' ? 0 : source.indexOf(shown)) : -1
    const annotationOffset = pending.annotations.filter(at => at < shownStart).length
    const annotationMarks = pending.total > 0 ? { offset: annotationOffset, current: pending.current } : null
    const stepAnnotation = delta => {
      const next = pending.step(delta)
      if (next === null || !hasMinutes || active === 'all') return
      const at = pending.annotations[next]
      const start = source.indexOf(shown)
      if (start < 0 || at < start || at >= start + shown.length) setSection('all')
    }
    const selectSection = key => {
      if (active !== key) pending.reset()
      setSection(key)
    }
    const generateLabel = hasMinutes ? t('regenerateMinutes') : t('generateMinutes')
    const progressText =
      busy && progress && Number(progress.total) > 0
        ? progress.stage === 'verify'
          ? t('minutesVerifying', { done: progress.done ?? 0, total: progress.total })
          : t('minutesDrafting', { done: progress.done ?? 0, total: progress.total })
        : busy
          ? t('minutesGenerating')
          : ''
    const actionButtonStyle = {
      ...btnSecondary(),
      height: 28,
      padding: '0 10px',
      fontSize: type.sm,
      flexShrink: 0,
    }
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 } },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: `${space.xs}px ${space.sm}px`,
            padding: `${space.sm}px ${space.md}px ${space.xs}px`,
            borderBottom: `1px solid ${T.border1}`,
            flexWrap: 'wrap',
            flexShrink: 0,
            minWidth: 0,
          },
        },
        h(
          'div',
          {
            role: 'tablist',
            'aria-label': t('minutes'),
            onKeyDown: tablistKeys(
              tabs.map(([key]) => key),
              selectSection,
            ),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 2,
              flexWrap: 'wrap',
              flex: '1 1 auto',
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
                'aria-selected': active === key ? 'true' : 'false',
                'aria-current': active === key ? 'page' : undefined,
                onClick: () => selectSection(key),
                className: 'dshm-btn',
                style: {
                  ...(active === key ? tabActive() : tabIdle()),
                  marginRight: 0,
                  padding: '4px 2px',
                  fontSize: type.sm,
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                },
              },
              label,
            ),
          ),
        ),
        // The minutes actions live on the pane itself and stay together as
        // one right-aligned group, dropping to their own line when narrow.
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.xs,
              flexShrink: 0,
              marginLeft: 'auto',
              flexWrap: 'wrap',
              minWidth: 0,
            },
          },
          busy
            ? h(
                'span',
                {
                  role: 'status',
                  'aria-live': 'polite',
                  style: { ...label2(), color: T.label2, flexShrink: 0 },
                },
                progressText,
              )
            : null,
          busy
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dshm-btn',
                  onClick: () => {
                    if (onCancel && !cancelling) onCancel()
                  },
                  disabled: cancelling,
                  'aria-label': cancelling ? t('minutesStopping') : t('stopMinutes'),
                  style: { ...actionButtonStyle, ...(cancelling ? disabledStyle : {}) },
                },
                cancelling ? t('minutesStopping') : t('stopMinutes'),
              )
            : h(
                'button',
                {
                  type: 'button',
                  className: 'dshm-btn',
                  onClick: () => {
                    if (onGenerate) onGenerate()
                  },
                  'aria-label': generateLabel,
                  style: actionButtonStyle,
                },
                generateLabel,
              ),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: { ...actionButtonStyle, ...(hasMinutes ? {} : disabledStyle) },
              onClick: () => void onCopy(source),
              disabled: !hasMinutes,
            },
            t('copyMinutes'),
          ),
        ),
      ),
      pending.total > 0
        ? h(
            'div',
            { style: { padding: `${space.xs}px ${space.md}px 0` } },
            h(MinutesPendingNav, {
              t,
              total: pending.total,
              current: pending.current,
              onStep: stepAnnotation,
            }),
          )
        : null,
      h(
        'div',
        {
          style: {
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: `${space.sm}px ${space.md}px ${space.lg}px`,
            fontSize: type.md,
            lineHeight: 1.75,
          },
        },
        !loaded
          ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
          : !hasMinutes
            ? h(MinutesPane, { t, minutes, audit, viewing, onJump, meetingKey })
            : h(
                React.Fragment,
                null,
                active === 'all' || active === 'overview' ? h(MinutesAuditNotice, { t, audit }) : null,
                renderMarkdown(shown, onJump, annotationMarks),
              ),
      ),
    )
  }

  function MinutesPane({ t, minutes, audit, viewing, onJump, meetingKey = null }) {
    const source = viewing ? viewing.minutes : minutes
    const pending = usePendingAnnotations(typeof source === 'string' ? source : '', meetingKey)
    if (source === null)
      return h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
    if (!source.trim()) {
      return h(
        'div',
        { style: { padding: space.lg, fontSize: type.sm, lineHeight: 1.7, color: T.label2 } },
        h('div', { style: serifTitle(type.lg, { marginBottom: space.sm }) }, t('minutesEmptyTitle')),
        h('div', { style: { marginBottom: space.md } }, t('minutesEmpty')),
        h(
          'div',
          { style: { ...card(), fontFamily: SERIF, fontSize: type.sm, lineHeight: 1.7, color: T.label } },
          t('minutesHint'),
        ),
      )
    }
    return h(
      'div',
      { style: { padding: `${space.xs}px ${space.xs}px ${space.xl}px`, fontSize: type.md, lineHeight: 1.7 } },
      h(MinutesPendingNav, {
        t,
        total: pending.total,
        current: pending.current,
        onStep: pending.step,
        sticky: true,
      }),
      h(MinutesAuditNotice, { t, audit }),
      renderMarkdown(source, onJump, pending.total > 0 ? { offset: 0, current: pending.current } : null),
    )
  }

  return { MinutesPane, MinutesSplitPane }
}
