/**
 * Speaker menu, the meeting actions bar, notices and the status strip.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import { COLORS, label2, radius, space, T, type } from './design.js'
import { domKey } from './format.js'
import { parseSpeakerRef, speakerRefLabel } from './speakers.js'

/** @param {{React, actionButton, h, serifTitle, smallButton}} deps */
export function createActions({ React, actionButton, h, serifTitle, smallButton }) {
  function SpeakerMenu({
    t,
    menu,
    speakerIds,
    speakerNumbers,
    lookupSpeakerName,
    onClose,
    onAssign,
    onMerge,
    onRename,
  }) {
    if (!menu) return null
    const current = menu.key
    const menuSpeakerIds = speakerIds.filter(id => parseSpeakerRef(id).source === menu.source)
    const labelFor = id => speakerRefLabel(t, id, lookupSpeakerName(id), speakerNumbers)
    const close = onClose
    const menuRow = (label, children) =>
      h(
        'div',
        {
          style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 },
        },
        h('span', { style: label2() }, label),
        ...children,
      )
    const chips = menuSpeakerIds.map(id =>
      smallButton(
        id === current ? `[${labelFor(id)}]` : labelFor(id),
        () => onAssign(menu.id, parseSpeakerRef(id).speaker, menu.source),
        domKey('assign', id),
      ),
    )
    return h(
      React.Fragment,
      null,
      h('div', { style: { position: 'fixed', inset: 0, zIndex: 30 }, onMouseDown: close }),
      h(
        'div',
        {
          role: 'dialog',
          'aria-label': current == null ? t('speakerUnknown') : labelFor(current),
          // Focus lives inside the popover while it is open, so Escape reaches it.
          onKeyDown: event => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              close()
            }
          },
          style: {
            position: 'fixed',
            left: menu.x,
            top: menu.y,
            zIndex: 31,
            width: 250,
            padding: `${space.sm}px ${space.md}px ${space.md}px`,
            borderRadius: radius.md,
            fontSize: type.xs,
            lineHeight: 1.5,
            color: T.label,
            background: T.bgOverlay,
            border: `1px solid ${T.border2}`,
            boxShadow: `0 12px 32px ${COLORS.overlayShadow}`,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
          h('span', { style: serifTitle(type.md) }, current == null ? t('speakerUnknown') : labelFor(current)),
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              title: t('close'),
              'aria-label': t('close'),
              autoFocus: true,
              onClick: close,
              style: {
                border: 'none',
                background: 'transparent',
                color: T.label2,
                cursor: 'pointer',
                fontSize: 14,
                padding: 0,
                lineHeight: 1,
              },
            },
            '×',
          ),
        ),
        current != null
          ? h(
              'div',
              { style: { marginTop: space.xs } },
              smallButton(t('renameSpeaker'), () => onRename(menu.id, current, lookupSpeakerName(current)), 'rename'),
            )
          : null,
        menuRow(t('speakerAssign'), [
          ...chips,
          smallButton(t('speakerNew'), () => onAssign(menu.id, 'new', menu.source), 'new'),
          current != null
            ? smallButton(t('speakerClear'), () => onAssign(menu.id, 'none', menu.source), 'clear')
            : null,
        ]),
        current != null && menuSpeakerIds.filter(id => id !== current).length > 0
          ? menuRow(
              t('speakerMerge', { name: labelFor(current) }),
              menuSpeakerIds
                .filter(id => id !== current)
                .map(id => smallButton(labelFor(id), () => onMerge(current, id, menu.source), domKey('merge', id))),
            )
          : null,
      ),
    )
  }

  function MeetingActions({
    t,
    tab,
    state,
    captions,
    recording,
    hasRecut,
    supportsDiarize,
    speakerIds,
    voiceprintCount,
    retranslate,
    retranslateActive,
    targets,
    hasMinutes,
    minutesBusy,
    minutesCancelling,
    onCancelMinutes,
    onDiarize,
    onMatchVoiceprints,
    onAskDeleteDiarization,
    onRefine,
    onRecut,
    recutting,
    onStartRetranslate,
    onCopyTranscript,
    onRequestMinutes,
    onRefreshMinutes,
    onCopyMinutes,
    onBlocked,
  }) {
    const buttons = []
    const btn = (label, onClick, options) => actionButton(label, onClick, { onBlocked, ...options })
    if (tab === 'transcript') {
      const diarizeReason = recording
        ? t('reasonRecording')
        : !supportsDiarize
          ? t('reasonNoDiarization')
          : state.diarizing
            ? t('reasonDiarizing')
            : state.refining
              ? t('reasonRefining')
              : null
      buttons.push(
        btn(speakerIds.length > 0 ? t('diarizeAgain') : t('diarizeNow'), onDiarize, {
          key: 'diarize',
          disabled: diarizeReason !== null,
          reason: diarizeReason,
        }),
      )
      const voiceprintReason = !supportsDiarize
        ? t('reasonNoDiarization')
        : speakerIds.length === 0
          ? t('reasonNeedSpeakers')
          : voiceprintCount === 0
            ? t('voiceprintNoProfiles')
            : recording
              ? t('reasonRecording')
              : state.diarizing
                ? t('reasonDiarizing')
                : state.refining
                  ? t('reasonRefining')
                  : recutting
                    ? t('reasonRecutting')
                    : null
      buttons.push(
        btn(t('matchVoiceprints'), onMatchVoiceprints, {
          key: 'matchVoiceprints',
          disabled: voiceprintReason !== null,
          reason: voiceprintReason,
          title: t('matchVoiceprintsHint'),
        }),
      )
      if (!recording && supportsDiarize && speakerIds.length > 0) {
        buttons.push(
          btn(t('diarizeDelete'), onAskDeleteDiarization, {
            key: 'diarizeDelete',
            disabled: state.diarizing,
            reason: state.diarizing ? t('reasonDiarizing') : undefined,
          }),
        )
      }
      const retranslateReason = retranslateActive
        ? t('retranslateAlready')
        : recording
          ? t('reasonRecording')
          : (targets || []).length === 0
            ? t('retranslateNoTargets')
            : null
      buttons.push(
        btn(
          retranslateActive
            ? t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 })
            : t('retranslate'),
          () => void onStartRetranslate(),
          {
            key: 'retranslate',
            disabled: retranslateReason !== null,
            reason: retranslateReason,
            title: t('retranslateHint'),
          },
        ),
      )
      if (onCopyTranscript)
        buttons.push(
          btn(t('copyTranscript'), onCopyTranscript, {
            key: 'copyTranscript',
            disabled: captions.length === 0,
            reason: captions.length === 0 ? t('reasonNoCaptions') : undefined,
          }),
        )
    } else if (tab === 'minutes') {
      const generatingMinutes = minutesBusy === true || state.minutesGenerating === true
      const stoppingMinutes = minutesCancelling === true || state.minutesCancelling === true
      if (generatingMinutes) {
        buttons.push(
          btn(stoppingMinutes ? t('minutesStopping') : t('stopMinutes'), onCancelMinutes, {
            key: 'generate',
            disabled: stoppingMinutes,
            reason: stoppingMinutes ? t('minutesStopping') : undefined,
          }),
        )
      } else {
        buttons.push(btn(t('generateMinutes'), onRequestMinutes, { key: 'generate' }))
      }
      buttons.push(btn(t('refresh'), onRefreshMinutes, { key: 'refresh' }))
      buttons.push(
        btn(t('copyMinutes'), onCopyMinutes, {
          key: 'copyMinutes',
          disabled: !hasMinutes,
          reason: !hasMinutes ? t('reasonNoMinutes') : undefined,
        }),
      )
    }
    return buttons
  }

  const NOTICE_STYLE = {
    progress: { color: T.brand },
    success: { color: T.success },
    info: { color: T.label2 },
    warning: { color: T.warn },
    error: { color: T.error },
    confirm: {
      color: T.error,
      padding: `${space.xs + 2}px ${space.md}px`,
      borderRadius: radius.sm,
      background: COLORS.errorBg,
      border: `1px solid ${COLORS.annotationBorder}`,
    },
  }

  function NoticeItem({ t, notice, onDismiss }) {
    const canDismiss = notice.dismissible !== false && notice.tone !== 'progress' && notice.tone !== 'confirm'
    return h(
      'span',
      {
        key: notice.key,
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          maxWidth: 520,
          ...NOTICE_STYLE[notice.tone],
        },
      },
      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' }, title: notice.title }, notice.text),
      ...(notice.actions || []).map(action =>
        actionButton(action.label, action.onClick, { key: action.key ?? action.label, size: 'small' }),
      ),
      canDismiss
        ? h(
            'button',
            {
              type: 'button',
              title: t('dismissNotice'),
              'aria-label': t('dismissNotice'),
              onClick: () => onDismiss(notice),
              style: {
                border: 'none',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                fontSize: 14,
                lineHeight: 1,
                padding: 0,
                opacity: 0.7,
              },
            },
            '×',
          )
        : null,
    )
  }

  function StatusStrip({ t, notices, onDismiss }) {
    if (notices.length === 0) return null
    return h(
      'div',
      {
        role: 'status',
        'aria-live': 'polite',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: space.sm + 2,
          rowGap: 4,
          flexWrap: 'wrap',
          padding: `${space.xs + 2}px ${space.lg}px`,
          borderBottom: `1px solid ${T.border1}`,
          background: T.bgLayer1,
          fontSize: type.xs,
          lineHeight: 1.6,
        },
      },
      ...notices.map(notice => h(NoticeItem, { key: notice.key, t, notice, onDismiss })),
    )
  }

  return { MeetingActions, SpeakerMenu, StatusStrip }
}
