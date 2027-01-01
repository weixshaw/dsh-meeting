/**
 * The transcript as dialogue: caption rows, speaker turns, the two views and
 * the split pane with its player bar.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import * as design from './design.js'
import {
  ACCENT,
  btnGhost,
  btnPrimary,
  btnSecondary,
  chip,
  COLORS,
  disabledStyle,
  field,
  label2,
  mono,
  optionStyle,
  radius,
  SERIF,
  space,
  T,
  textButton,
  type,
} from './design.js'
import { domKey, fmtTime, LANG_TAGS, NAME_LIST_ID } from './format.js'
import { captionSpeakerLabel } from './speakers.js'
import { speakerNumber, speakerOrdinals } from '../../lib/speaker-labels.js'
import { turnParagraphs } from './paragraphs.js'
import { PLAYBACK_RATES } from './playback.js'

/** @param {{React, h, memo, renderCaptionText, serifTitle, translationLines, useClock}} deps */
export function createTranscript({ React, h, memo, renderCaptionText, serifTitle, translationLines, useClock }) {
  function CaptionRow({
    t,
    caption,
    query,
    highlight,
    currentMatchId,
    playingId,
    speakerIds,
    speakerNumbers,
    isRenaming,
    renameValue,
    refinedOpen,
    onPlay,
    onPlayText,
    onRenameInput,
    onRenameCommit,
    onRenameCancel,
    onOpenSpeakerMenu,
    onToggleRefined,
  }) {
    const liveMatchName = caption.speaker == null ? (caption.voiceMatch?.name ?? null) : null
    const playText = onPlayText ?? onPlay
    const hasSpeakerControl =
      caption.speaker != null || caption.speakerConfidence === 0 || speakerIds.length > 0 || liveMatchName
    return h(
      'div',
      {
        key: caption.id,
        id: domKey('mtg', caption.id),
        className: 'dshm-hover-soft',
        style: {
          display: 'grid',
          gridTemplateColumns: 'auto auto minmax(0, 1fr)',
          columnGap: space.sm + 2,
          rowGap: 2,
          alignItems: 'baseline',
          padding: `${space.xs}px ${space.sm}px`,
          borderRadius: radius.sm,
          background:
            playingId === caption.id
              ? COLORS.accentTint
              : highlight === caption.id
                ? COLORS.highlight
                : currentMatchId === caption.id
                  ? COLORS.searchMatch
                  : 'transparent',
          boxShadow: playingId === caption.id ? `inset 2px 0 0 ${ACCENT}` : undefined,
          'data-playing': playingId === caption.id ? 'true' : undefined,
        },
      },
      h(
        'button',
        {
          type: 'button',
          title: `${playingId === caption.id ? t('stopClip') : t('playClip')} · ${caption.id}`,
          'aria-label': playingId === caption.id ? t('stopClip') : t('playClip'),
          onClick: () => onPlay(caption),
          className: 'dshm-btn',
          style: {
            justifySelf: 'start',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            border: 'none',
            background: 'transparent',
            color: T.label2,
            font: 'inherit',
            fontSize: type.xs,
            padding: 0,
            cursor: 'pointer',
            ...mono,
          },
        },
        h('span', { style: { fontSize: 9, opacity: 0.8 } }, playingId === caption.id ? '■' : '▶'),
        fmtTime(caption.t0),
      ),
      !hasSpeakerControl
        ? h('span')
        : liveMatchName
          ? h('span', { title: t('voiceprintLiveHint'), style: { ...chip(), justifySelf: 'start' } }, liveMatchName)
          : isRenaming
            ? h('input', {
                autoFocus: true,
                list: NAME_LIST_ID,
                value: renameValue,
                'aria-label': t('speakerPlaceholder'),
                placeholder: t('speakerPlaceholder'),
                onChange: event => onRenameInput(event.target.value),
                onKeyDown: event => {
                  if (event.key === 'Enter') void onRenameCommit()
                  if (event.key === 'Escape') onRenameCancel()
                },
                onBlur: () => void onRenameCommit(),
                style: { ...field(), height: 22, width: 96, fontSize: type.xs, padding: '0 6px' },
              })
            : h(
                'button',
                {
                  type: 'button',
                  title: t('speakerHint'),
                  onClick: event => onOpenSpeakerMenu(caption, event),
                  className: 'dshm-btn',
                  style: {
                    justifySelf: 'start',
                    display: 'inline-block',
                    fontSize: type.xs,
                    fontWeight: 600,
                    letterSpacing: '0.02em',
                    lineHeight: 1.5,
                    padding: 0,
                    borderRadius: 0,
                    border: 'none',
                    background: 'transparent',
                    color: T.label2,
                    font: 'inherit',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    opacity: caption.speaker == null ? 0.7 : 1,
                  },
                },
                caption.speaker == null ? t('speakerUnknown') : captionSpeakerLabel(t, caption, speakerNumbers),
              ),
      h(
        'div',
        {
          onClick: transcriptClick(() => playText(caption)),
          style: { minWidth: 0, fontSize: type.md, lineHeight: 1.6, color: T.label, cursor: 'pointer' },
        },
        h(
          'span',
          {
            role: 'button',
            tabIndex: 0,
            'data-transcript-play': caption.id,
            title: `${playingId === caption.id ? t('stopClip') : t('playClip')} · ${fmtTime(caption.t0)}`,
            onKeyDown: transcriptKeys(() => playText(caption)),
            className: 'dshm-hover-soft',
            style: { borderRadius: radius.sm, outlineOffset: 2 },
          },
          renderCaptionText(caption, query),
        ),
        ...translationLines(caption),
        caption.refined
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  gap: space.sm,
                  alignItems: 'flex-start',
                  marginTop: space.xs,
                },
              },
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => onToggleRefined(caption.id),
                  title: t('showRefined'),
                  'aria-label': t('showRefined'),
                  'aria-expanded': refinedOpen,
                  className: 'dshm-btn',
                  style: {
                    ...btnGhost(),
                    height: 20,
                    minWidth: 22,
                    padding: '0 6px',
                    fontSize: 11,
                    borderColor: COLORS.accentLine,
                    color: COLORS.accentText,
                  },
                },
                t('refinedShort'),
              ),
              refinedOpen
                ? // Refined text is marked by a thin accent rule, not by colour alone.
                  h(
                    'div',
                    {
                      style: {
                        fontSize: type.sm,
                        lineHeight: 1.6,
                        color: T.label,
                        opacity: 0.85,
                        paddingLeft: space.sm,
                        borderLeft: `2px solid ${ACCENT}`,
                      },
                    },
                    caption.refined,
                  )
                : null,
            )
          : null,
      ),
    )
  }

  const MemoCaptionRow = memo(CaptionRow)

  function speakerLabelOf(t, turn, speakerNumbers) {
    if (turn && turn.name) return String(turn.name)
    const n = speakerNumber(turn, speakerNumbers)
    return n == null ? t('speakerLabel') : t('speakerNumbered', { n })
  }

  function markText(text, query) {
    const source = String(text ?? '')
    const needle = String(query ?? '').trim()
    if (!needle) return source
    const out = []
    const lower = source.toLowerCase()
    const target = needle.toLowerCase()
    let at = 0
    for (;;) {
      const found = lower.indexOf(target, at)
      if (found < 0) break
      if (found > at) out.push(source.slice(at, found))
      out.push(
        h(
          'mark',
          { key: `m${found}`, style: { background: COLORS.mark, color: 'inherit' } },
          source.slice(found, found + needle.length),
        ),
      )
      at = found + needle.length
    }
    if (at < source.length) out.push(source.slice(at))
    return out
  }

  const hasSelectedTranscript = () => {
    if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false
    const selection = window.getSelection()
    return Boolean(selection && String(selection).trim())
  }

  /** Clicking transcript text plays its segment; selecting text to copy must never start audio. */
  const transcriptClick = play => event => {
    if (!play) return
    if (event) {
      if (
        event.defaultPrevented ||
        event.button === 1 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return
      const target = event.target
      if (target && typeof target.closest === 'function' && target.closest('button, a, input, textarea, select')) return
    }
    if (hasSelectedTranscript()) return
    play()
  }

  const transcriptKeys = play => event => {
    if (!event || (event.key !== 'Enter' && event.key !== ' ')) return
    if (typeof event.preventDefault === 'function') event.preventDefault()
    play()
  }

  /**
   * The time column of a turn's later paragraphs. A paragraph that opens with
   * its own time gets that time in a fixed gutter, so a wrapped line starts
   * under the text, not under the time; the turn's first paragraph, which has
   * no time of its own, leaves the gutter empty so the text edges line up.
   */
  const TIME_GUTTER = 48

  function DialogueTurn({ t, turn, playingId, highlight, query, onPlay, onPlayText, speakerNumbers, captionsById }) {
    const paragraphs = turnParagraphs(turn, captionsById)
    const playText = onPlayText ?? onPlay
    const first = { id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }
    const playing = playingId === first.id
    const inTurn = Boolean(playingId) && turn.captionIds.includes(playingId)
    const marked = Boolean(highlight) && turn.captionIds.includes(highlight)
    const translations = Object.entries(turn.translations ?? {}).filter(
      ([, line]) => typeof line === 'string' && line.trim(),
    )
    const timeOf = para => (para.first && para.captionId && para.t0 != null ? para : null)
    const timed = paragraphs.some((para, index) => index > 0 && timeOf(para))
    return h(
      'div',
      {
        id: domKey('mtg', first.id),
        style: {
          padding: `${space.sm + 2}px ${space.md}px`,
          marginLeft: space.xs,
          borderLeft: `2px solid ${marked || inTurn ? COLORS.accent : T.border1}`,
          marginBottom: space.sm,
          ...(marked ? { background: COLORS.highlight } : {}),
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: `${space.xs}px ${space.md}px`,
            marginBottom: space.xs,
          },
        },
        h(
          'span',
          { style: { fontWeight: 600, fontSize: type.sm, color: T.label } },
          speakerLabelOf(t, turn, speakerNumbers),
        ),
        h(
          'button',
          {
            type: 'button',
            onClick: () => onPlay(first),
            title: `${playing ? t('stopClip') : t('playClip')} · ${first.id}`,
            'aria-label': `${playing ? t('stopClip') : t('playClip')} ${fmtTime(turn.t0)}`,
            style: { ...textButton(), ...mono, color: T.label2, padding: 0 },
          },
          `${playing ? '■ ' : ''}${fmtTime(turn.t0)}`,
        ),
        turn.count > 1
          ? h('span', { style: { fontSize: type.xs, color: T.label2 } }, t('turnCount', { n: turn.count }))
          : null,
      ),
      ...paragraphs.map((para, index) => {
        const time = index > 0 ? timeOf(para) : null
        return h(
          'p',
          {
            key: `${para.captionId ?? 'p'}${index}`,
            id: index > 0 && para.first && para.captionId ? domKey('mtg', para.captionId) : undefined,
            'data-playing': para.captionId === playingId ? 'true' : undefined,
            style: {
              margin: index === 0 ? 0 : `${space.xs}px 0 0`,
              fontSize: type.md,
              lineHeight: 1.65,
              color: T.label,
              background: para.captionId === playingId ? COLORS.accentTint : undefined,
              boxShadow: para.captionId === playingId ? `inset 2px 0 0 ${ACCENT}` : undefined,
              borderRadius: radius.sm,
              scrollMarginBlock: 48,
              ...(timed ? { display: 'flex', alignItems: 'baseline', columnGap: space.xs } : {}),
            },
          },
          timed
            ? h(
                'span',
                { style: { flex: `0 0 ${TIME_GUTTER}px`, whiteSpace: 'nowrap' } },
                time
                  ? h(
                      'button',
                      {
                        type: 'button',
                        onClick: () => onPlay({ id: time.captionId, t0: time.t0, t1: time.t1, source: time.source }),
                        title: `${playingId === time.captionId ? t('stopClip') : t('playClip')} · ${time.captionId}`,
                        'aria-label': `${t('playClip')} ${fmtTime(time.t0)}`,
                        style: {
                          ...textButton(),
                          ...mono,
                          color: playingId === time.captionId ? ACCENT : T.label2,
                          padding: 0,
                          fontSize: type.xs,
                        },
                      },
                      fmtTime(time.t0),
                    )
                  : null,
              )
            : null,
          h(
            'span',
            {
              role: 'button',
              tabIndex: 0,
              'data-transcript-play': para.captionId ?? first.id,
              title: `${playingId === para.captionId ? t('stopClip') : t('playClip')} · ${fmtTime(para.t0 ?? first.t0)}`,
              onClick: transcriptClick(() =>
                playText({
                  id: para.captionId ?? first.id,
                  t0: para.t0 ?? first.t0,
                  t1: para.t1 ?? first.t1,
                  source: para.source ?? first.source,
                }),
              ),
              onKeyDown: transcriptKeys(() =>
                playText({
                  id: para.captionId ?? first.id,
                  t0: para.t0 ?? first.t0,
                  t1: para.t1 ?? first.t1,
                  source: para.source ?? first.source,
                }),
              ),
              className: 'dshm-hover-soft',
              style: {
                cursor: 'pointer',
                borderRadius: radius.sm,
                outlineOffset: 2,
                ...(timed ? { flex: '1 1 auto', minWidth: 0 } : {}),
              },
            },
            markText(para.text, query),
          ),
        )
      }),
      translations.length > 0
        ? h(
            'div',
            {
              role: 'button',
              tabIndex: 0,
              title: `${playing ? t('stopClip') : t('playClip')} · ${fmtTime(turn.t0)}`,
              onClick: transcriptClick(() => playText(first)),
              onKeyDown: transcriptKeys(() => playText(first)),
              className: 'dshm-hover-soft',
              style: {
                marginTop: space.xs,
                // Under the text column, past the gutter.
                paddingLeft: timed ? TIME_GUTTER + space.xs : 0,
                fontSize: type.sm,
                lineHeight: 1.6,
                color: T.label2,
                cursor: 'pointer',
                borderRadius: radius.sm,
              },
            },
            translations.map(([lang, line]) =>
              h('div', { key: lang }, h('span', { style: mono }, LANG_TAGS[lang] ?? lang), ' ', markText(line, query)),
            ),
          )
        : null,
    )
  }

  function DialogueView({ t, turns, status, query, highlight, playingId, onPlay, onPlayText, captions }) {
    const captionsById = React.useMemo(
      () => new Map((Array.isArray(captions) ? captions : []).map(caption => [String(caption.id), caption])),
      [captions],
    )
    if (!Array.isArray(turns) || turns.length === 0) {
      return h(
        'div',
        { style: { padding: `${space.xl * 2}px ${space.lg}px`, textAlign: 'center', color: T.label2 } },
        h('div', { style: serifTitle(type.lg, { color: T.label, marginBottom: space.sm }) }, t('emptyTitle')),
        h(
          'div',
          { style: { fontSize: type.sm, lineHeight: 1.7 } },
          status === 'offline' ? t('engineDown') : t('emptyTranscript'),
        ),
      )
    }
    const speakerNumbers = React.useMemo(() => speakerOrdinals(captions), [captions])
    return turns.map(turn =>
      h(DialogueTurn, {
        key: turn.id,
        t,
        turn,
        playingId,
        highlight,
        query,
        onPlay,
        onPlayText,
        speakerNumbers,
        captionsById,
      }),
    )
  }

  function TranscriptView({ t, captions, status, renaming, showRefined, openRefined, ...row }) {
    const speakerNumbers = React.useMemo(() => speakerOrdinals(captions), [captions])
    if (captions.length === 0) {
      return h(
        'div',
        {
          style: {
            padding: `${space.xl * 2}px ${space.lg}px`,
            textAlign: 'center',
            color: T.label2,
          },
        },
        h('div', { style: serifTitle(type.lg, { color: T.label, marginBottom: space.sm }) }, t('emptyTitle')),
        h(
          'div',
          { style: { fontSize: type.sm, lineHeight: 1.7 } },
          status === 'offline' ? t('engineDown') : t('emptyTranscript'),
        ),
      )
    }
    return captions.map(caption => {
      const isRenaming = Boolean(renaming && renaming.id === caption.id)
      return h(MemoCaptionRow, {
        key: caption.id,
        t,
        caption,
        ...row,
        speakerNumbers,
        isRenaming,
        renameValue: isRenaming ? renaming.value : '',
        refinedOpen: Boolean(showRefined || openRefined[caption.id]),
      })
    })
  }

  function PlayerBar({ t, player, total }) {
    useClock(player.active)
    const [scrub, setScrub] = React.useState(null)
    const scrubRef = React.useRef(null)
    const maxTime = total > 0 ? total : Math.max(player.position(), 1)
    const elapsed = Math.min(maxTime, Math.max(0, scrub == null ? player.position() : scrub))
    const preview = next => {
      const value = Math.min(maxTime, Math.max(0, next))
      scrubRef.current = value
      setScrub(value)
      if (player.preview) player.preview(value)
    }
    const cancelPreview = () => {
      scrubRef.current = null
      setScrub(null)
      if (player.preview) player.preview(null)
    }
    const commit = () => {
      const at = scrubRef.current
      if (at == null) return
      scrubRef.current = null
      setScrub(null)
      player.seek(at)
    }
    const percent = total > 0 ? Math.min(100, (elapsed / total) * 100) : 0
    return h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: `${space.xs + 2}px ${space.md}px`,
          borderTop: `1px solid ${T.border1}`,
          background: T.bgBase,
          flexShrink: 0,
          minWidth: 0,
        },
      },
      h(
        'button',
        {
          type: 'button',
          className: 'dshm-btn',
          'aria-label': player.active ? t('pause') : t('play'),
          onClick: player.toggle,
          disabled: !player.available,
          style: {
            ...btnPrimary(),
            width: 30,
            height: 30,
            padding: 0,
            borderRadius: 15,
            fontSize: type.xs,
            flexShrink: 0,
            ...(!player.available ? disabledStyle : {}),
          },
        },
        player.active ? '❚❚' : '▶',
      ),
      h(
        'span',
        {
          style: {
            ...mono,
            fontSize: type.xs,
            color: T.label2,
            whiteSpace: 'nowrap',
            minWidth: 34,
            textAlign: 'right',
          },
        },
        fmtTime(elapsed),
      ),
      h('input', {
        type: 'range',
        className: 'dshm-scrub',
        min: 0,
        max: maxTime,
        step: 0.1,
        value: elapsed,
        disabled: !player.available || total <= 0,
        'aria-label': t('playbackPosition'),
        'aria-valuetext': `${fmtTime(elapsed)} / ${fmtTime(total)}`,
        title: t('playbackSeekHint'),
        onChange: event => preview(Number(event.target.value)),
        onPointerUp: commit,
        onPointerCancel: cancelPreview,
        onKeyUp: commit,
        onBlur: commit,
        style: { '--dshm-progress': `${percent}%` },
      }),
      h(
        'span',
        { style: { ...mono, fontSize: type.xs, color: T.label2, whiteSpace: 'nowrap', minWidth: 34 } },
        fmtTime(total),
      ),
      h(
        'select',
        {
          className: 'dshm-btn',
          'aria-label': t('playSpeed'),
          title: t('playSpeed'),
          value: player.rate,
          onChange: event => player.setRate(Number(event.target.value)),
          style: {
            ...design.field(),
            width: 'auto',
            height: 24,
            padding: '0 4px',
            fontSize: type.xs,
            ...mono,
            color: T.label2,
            cursor: 'pointer',
            flexShrink: 0,
          },
        },
        ...PLAYBACK_RATES.map(rate => h('option', { key: rate, value: rate, style: optionStyle }, `${rate}×`)),
      ),
    )
  }

  function dateLabelText(when) {
    if (!when || typeof when === 'string') return String(when ?? '')
    return when.fallback ? String(when.date ?? '') : [when.date, when.time].filter(Boolean).join(' ')
  }

  /** A bar over the player with one way back: to the playing sentence, or to the newest one. */
  function ReturnBar({ label, hint, marker, onReturn }) {
    return h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'center',
          padding: `${space.xs}px ${space.md}px`,
          borderTop: `1px solid ${T.border1}`,
          background: T.bgBase,
          flexShrink: 0,
        },
      },
      h(
        'button',
        {
          type: 'button',
          className: 'dshm-btn',
          [marker]: 'true',
          title: hint,
          onClick: onReturn,
          style: {
            ...btnSecondary(),
            height: 26,
            padding: '0 12px',
            fontSize: type.xs,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            whiteSpace: 'nowrap',
          },
        },
        `↓ ${label}`,
      ),
    )
  }

  function BackToPlayback({ t, view }) {
    if (!view.playbackAway || !view.playingId) return null
    return h(ReturnBar, {
      label: t('backToPlayback'),
      hint: t('backToPlaybackHint'),
      marker: 'data-back-to-playback',
      onReturn: view.returnToPlayback,
    })
  }

  /**
   * While captions keep arriving, a reader who scrolled up has lost the
   * follow; nothing else on the page says so or brings them back.
   */
  function BackToLatest({ t, onReturn }) {
    return h(ReturnBar, {
      label: t('backToLatest'),
      hint: t('backToLatestHint'),
      marker: 'data-back-to-latest',
      onReturn,
    })
  }

  function TranscriptSplitPane({
    t,
    title,
    dateLabel,
    wordCount,
    tags,
    turns,
    captions,
    status,
    view,
    speakerIds,
    speakers,
    player,
    durationSeconds,
    onCopyTranscript,
    listRef,
    onListScroll,
    // The follow was lost while captions keep arriving; the bar is the way back.
    away,
    onReturnLatest,
  }) {
    const total = durationSeconds ?? (captions.length > 0 ? captions[captions.length - 1].t1 : 0)
    const transcriptTags = Array.isArray(tags)
      ? tags.filter(tag => tag !== null && tag !== undefined && tag !== '')
      : []
    const shownTags = transcriptTags.slice(0, 3)
    const hiddenTags = transcriptTags.slice(shownTags.length)
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
      // The masthead already announces the meeting; the record column only
      // needs a quiet header: which pane, how much text, when, and copy.
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: space.sm,
            padding: `${space.xs}px ${space.md}px`,
            borderBottom: `1px solid ${T.border1}`,
            flexShrink: 0,
            minWidth: 0,
          },
        },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 } },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                columnGap: space.sm,
                rowGap: 2,
                minWidth: 0,
                fontSize: type.xs,
                lineHeight: 1.6,
                color: T.label2,
              },
            },
            h(
              'span',
              {
                title: title || undefined,
                style: {
                  fontFamily: SERIF,
                  fontSize: type.md,
                  fontWeight: 600,
                  color: T.label,
                  whiteSpace: 'nowrap',
                },
              },
              t('transcript'),
            ),
            h(
              'span',
              { style: { ...mono, whiteSpace: 'nowrap' } },
              t('wordCount', { n: wordCount, m: Math.max(1, Math.round(wordCount / 500)) }),
            ),
            dateLabel
              ? h(
                  'span',
                  {
                    style: {
                      ...mono,
                      whiteSpace: 'nowrap',
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    },
                  },
                  dateLabel,
                )
              : null,
          ),
          shownTags.length > 0
            ? h(
                'div',
                {
                  title: transcriptTags.join(' · '),
                  style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, minWidth: 0 },
                },
                ...shownTags.map(tag =>
                  h(
                    'span',
                    {
                      key: tag,
                      style: { ...chip(), padding: '0 6px', fontSize: type.xs, lineHeight: 1.7, flexShrink: 0 },
                    },
                    tag,
                  ),
                ),
                hiddenTags.length > 0
                  ? h(
                      'span',
                      {
                        style: { ...label2(), ...mono, whiteSpace: 'nowrap', flexShrink: 0 },
                        title: hiddenTags.join(' · '),
                      },
                      `+${hiddenTags.length}`,
                    )
                  : null,
              )
            : null,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dshm-btn',
            onClick: () => void onCopyTranscript(),
            style: {
              ...btnSecondary(),
              height: 28,
              padding: '0 10px',
              fontSize: type.sm,
              flexShrink: 0,
              whiteSpace: 'nowrap',
            },
          },
          t('copyTranscript'),
        ),
      ),
      h(
        'div',
        {
          style: {
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: `${space.sm}px ${space.md}px ${space.lg}px`,
            fontSize: type.md,
            lineHeight: 1.6,
          },
          ref: listRef,
          onScroll: onListScroll,
        },
        turns.length > 0
          ? h(DialogueView, {
              t,
              turns,
              captions,
              status,
              query: view.query,
              highlight: view.highlight,
              playingId: view.playingId,
              onPlay: view.playCaption,
              onPlayText: view.playCaptionText,
            })
          : h(TranscriptView, {
              t,
              captions,
              status,
              query: view.query,
              highlight: view.highlight,
              currentMatchId: view.currentMatchId,
              playingId: view.playingId,
              speakerIds,
              renaming: speakers.renaming,
              showRefined: view.showRefined,
              openRefined: view.openRefined,
              onPlay: view.playCaption,
              onPlayText: view.playCaptionText,
              onRenameInput: speakers.renameInput,
              onRenameCommit: speakers.commitRename,
              onRenameCancel: speakers.cancelRename,
              onOpenSpeakerMenu: speakers.openSpeakerMenu,
              onToggleRefined: view.toggleRefined,
            }),
      ),
      // Playback is the stronger claim on the reader's place: while audio plays,
      // the way back is to the playing sentence, not to the tail.
      away && !view.playingId ? h(BackToLatest, { t, onReturn: onReturnLatest }) : null,
      h(BackToPlayback, { t, view }),
      h(PlayerBar, { t, player, total }),
    )
  }

  return {
    BackToLatest,
    BackToPlayback,
    DialogueView,
    PlayerBar,
    TranscriptSplitPane,
    TranscriptView,
    dateLabelText,
  }
}
