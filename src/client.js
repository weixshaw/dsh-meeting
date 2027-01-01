// The loader identifies this browser module by its package name, so the id must
// equal package.json's name; a mismatch leaves the sidebar entry unloadable.
// HMR invalidates the old factory before it re-evaluates this bundle, so the
// registration below must run again on every evaluation and must not be guarded.
//
// This entry is the page itself: useMeetingSession (the state of one meeting)
// and MeetingPage (its layout), plus the slot registration at the very bottom.
// Everything else lives in ./client/ as a factory that takes what it cannot
// import — React from the loader, the engine API, and the modules before it —
// and is wired here, in order, just above useMeetingSession:
//   transport      — the shared /state store, its poller and its socket
//   microphone     — the mic capture that feeds voiceprint matching
//   primitives     — buttons, tabs, chips, field rows over the design tokens
//   hooks          — one hook per concern: transcript, speakers, minutes, jobs…
//   transcript     — the dialogue view, the player bar and the split pane
//   minutes-view   — the generated minutes and their outline
//   notes-qa       — live notes and Ask AI
//   library        — the meeting library and search
//   actions        — the status strip, quick controls and speaker menu
//   masthead       — the title bar, page tabs, search box, footer
//   settings       — the settings dialog
//   layout         — MeetingRightPane and the reading columns
// tools/test-client-wiring.mjs checks that each factory is given what it
// destructures; eslint does not, and the render test does not reach every line.
// The dictionary and the style constants were plain modules already
// (./client/i18n.js, ./client/design.js) and stay where they were.
//
// Contract with the engine, which listens on 127.0.0.1:41871 (PORT): a JSON
// /state snapshot every 5 s plus a WebSocket push on /ingest that only triggers
// an early refresh, so the page never depends on the socket being up. Every
// other call goes out over fetch; the engine owns all meeting files on disk.
//
// The look is editorial: a serif for headings, the host's UI font for body
// copy, theme tokens only, and one pulse on the recording dot. Every style
// value lives in ./client/design.js so the views below share one vocabulary.
import { DEFAULT_ENGINE_PORT, ENGINE_HOST } from '../lib/contracts.js'
import { createEngineApi } from './client/api.js'
import {
  LANGS,
  LANG_TAGS,
  NAME_LIST_ID,
  domKey,
  fmtElapsed,
  meetingDateLabel,
  meetingFallbackTitle,
  stripAnchors,
  uiLocale,
} from './client/format.js'
import { DICT, tr } from './client/i18n.js'
import { createTextView } from './client/text-view.js'
import { meetingTitleOf } from './client/metadata.js'
import { captureBlocker } from './client/sources.js'
import { statusReason } from './client/reasons.js'
import { speakerKeyOf } from './client/speakers.js'
import { speakerOrdinals } from '../lib/speaker-labels.js'
import * as design from './client/design.js'
import { btnSecondary, chip, label2, PULSE_ID, PAGE_CLASS, CSS } from './client/design.js'
import { createTransport } from './client/transport.js'
import { createMicrophone } from './client/microphone.js'
import { createPrimitives } from './client/primitives.js'
import { createHooks } from './client/hooks.js'
import { createTranscript } from './client/transcript.js'
import { createMinutesView } from './client/minutes-view.js'
import { createNotesQa } from './client/notes-qa.js'
import { createLibrary } from './client/library.js'
import { createActions } from './client/actions.js'
import { createMasthead } from './client/masthead.js'
import { createSettings } from './client/settings.js'
import { createLayout } from './client/layout.js'

window.__ModuleLoader__.load({
  id: 'dsh-meeting-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PORT = DEFAULT_ENGINE_PORT
    const HTTP_ORIGIN = `http://${ENGINE_HOST}:${PORT}`
    const WS_ORIGIN = `ws://${ENGINE_HOST}:${PORT}`
    const NS = 'meeting'
    let hostCtx = null
    const { T, COLORS, SERIF, mono, radius, space, type } = design
    const { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown } = createTextView({
      h,
      LANGS,
      LANG_TAGS,
      domKey,
      stripAnchors,
      theme: COLORS,
      type: type,
      serif: SERIF,
    })
    const memo = component => (React.memo ? React.memo(component) : component)
    const {
      getJson,
      postAction,
      postJson,
      postControl,
      request: engineRequest,
      getToken: getEngineToken,
      searchMeetings,
      patchMeetingInfo,
      testRecognition,
      exportMeeting,
    } = createEngineApi()

    // —— Feature modules ——
    // Each factory takes what it cannot import: React from the loader, the engine
    // API, and the modules before it. A later module spreads an earlier one's
    // exports into its deps, so the page itself only destructures what it uses.
    const transport = createTransport({ React, WS_ORIGIN, engineRequest, getEngineToken, postControl })
    const microphone = createMicrophone({ ...transport, React, WS_ORIGIN, getEngineToken })
    const primitives = createPrimitives({ React, h })
    const hooks = createHooks({
      ...transport,
      React,
      WS_ORIGIN,
      engineRequest,
      exportMeeting,
      getEngineToken,
      getJson,
      patchMeetingInfo,
      postAction,
      postControl,
      postJson,
      searchMeetings,
      testRecognition,
    })
    const transcript = createTranscript({
      ...primitives,
      ...hooks,
      React,
      h,
      memo,
      renderCaptionText,
      translationLines,
    })
    const minutesView = createMinutesView({ ...primitives, ...transport, React, h, renderMarkdown })
    const notesQa = createNotesQa({ React, h, HTTP_ORIGIN, getEngineToken, postJson })
    const library = createLibrary({ ...primitives, React, h, highlightMatches })
    const actions = createActions({ ...primitives, React, h })
    const masthead = createMasthead({ ...primitives, PORT, h })
    // The host context is assigned when the plugin applies; the settings read it late.
    const settings = createSettings({ ...primitives, ...masthead, React, h, engineRequest, getHost: () => hostCtx })
    const layout = createLayout({ ...primitives, ...minutesView, ...notesQa, React, h })
    const { scrollOptions, control, useEngineState } = transport
    const { MicrophoneKeeper } = microphone
    const { QuickControls, actionButton } = primitives
    const {
      eventNotice,
      meetingKeyOf,
      useClock,
      useImport,
      useInfoEditor,
      useJobs,
      useLibrary,
      useMeetingBook,
      useMinutes,
      useNoticeBoard,
      useNoticeLifecycle,
      usePanel,
      useRecognitionCatalog,
      useRecognitionTest,
      useSettings,
      useSpeakers,
      useTranscriptView,
      writeClipboard,
    } = hooks
    const {
      BackToLatest,
      BackToPlayback,
      DialogueView,
      PlayerBar,
      TranscriptSplitPane,
      TranscriptView,
      dateLabelText,
    } = transcript
    const { MinutesPane } = minutesView
    const { NotesQaPane } = notesQa
    const { EDITOR_ID, LibraryPane } = library
    const { MeetingActions, SpeakerMenu, StatusStrip } = actions
    const { MeetingActionBar, MeetingIcon, MeetingMasthead, MeetingSearchBox, PAGE_TABS, PageFooter, SETTINGS_TABS } =
      masthead
    const { SettingsDialog } = settings
    const { MeetingRightPane, ReadingColumns } = layout

    function useMeetingSession(t, state) {
      const [tab, selectTab] = React.useState('transcript')
      const [panelWidth, setPanelWidth] = React.useState(0)
      const split = panelWidth >= 760
      const rightTab = React.useRef('minutes')
      const setTab = React.useCallback(
        next => {
          if (next === 'notes' || next === 'minutes') rightTab.current = next
          selectTab(split && next === 'transcript' && rightTab.current === 'notes' ? 'notes' : next)
        },
        [split],
      )
      const noticeBoard = useNoticeBoard()
      const book = useMeetingBook(t, tab, setTab, noticeBoard)
      const config = useSettings(t, noticeBoard)
      const captions = book.viewing ? book.viewing.captions : state.captions || []
      const turns = book.viewing
        ? Array.isArray(book.viewing.turns)
          ? book.viewing.turns
          : []
        : Array.isArray(state.turns)
          ? state.turns
          : []
      const speakerNumbers = React.useMemo(() => speakerOrdinals(captions), [captions])
      const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state)
      const pageRef = React.useRef(null)
      React.useEffect(() => {
        const node = pageRef.current
        if (!node || typeof ResizeObserver === 'undefined') return undefined
        const observer = new ResizeObserver(entries2 => {
          for (const entry of entries2) setPanelWidth(entry.contentRect.width)
        })
        observer.observe(node)
        return () => observer.disconnect()
      }, [])
      const minutes = useMinutes(t, split ? 'minutes' : tab, state, book.viewing, book.loadMeeting, noticeBoard)
      const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
      const displayTab = split && tab !== 'library' ? 'transcript' : tab
      const view = useTranscriptView(t, displayTab, state, book.viewing, captions, setTab, noticeBoard)
      const player = view.player
      const panel = usePanel(t, state)
      const library = useLibrary(book.history)
      const editor = useInfoEditor(book, noticeBoard)
      const recognitionTest = useRecognitionTest()
      const recognitionCatalog = useRecognitionCatalog(config.settings.asrBaseUrl)
      const recording = state.status === 'recording'
      const now = useClock(recording)
      const elapsed =
        recording && state.startedAt ? fmtElapsed((now - new Date(state.startedAt).getTime()) / 1000) : null
      const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
      const onScreenId = currentMeetingId
      const liveId = meetingKeyOf(state.dir)
      const onLiveMeeting = !book.viewing || book.viewing.id === liveId
      const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
      const recutPair =
        book.viewing && book.viewing.recutOf
          ? { id: book.viewing.recutOf, label: t('openOriginal') }
          : currentSummary && currentSummary.recutId
            ? { id: currentSummary.recutId, label: t('openRecut') }
            : null
      const hasRecut = Boolean(
        book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
      )
      const speakerIds = React.useMemo(() => {
        const ids = new Set()
        for (const caption of captions) {
          const key = speakerKeyOf(caption)
          if (key) ids.add(key)
        }
        return [...ids].sort(
          (a, b) => (speakerNumbers.get(a) ?? Infinity) - (speakerNumbers.get(b) ?? Infinity) || a.localeCompare(b),
        )
      }, [captions, speakerNumbers])
      const speakerIndex = new Map()
      for (const caption of captions) {
        if (caption.speaker == null) continue
        const key = speakerKeyOf(caption)
        const entry = speakerIndex.get(key) ?? { name: '', count: 0 }
        entry.count += 1
        if (!entry.name && caption.speakerName) entry.name = caption.speakerName
        speakerIndex.set(key, entry)
      }
      const lookupSpeakerName = speaker => speakerIndex.get(speaker)?.name ?? ''
      const speakerCountText = speaker => t('segments', { n: speakerIndex.get(speaker)?.count ?? 0 })
      const supportsDiarize = state.diarizationRev !== undefined && state.diarization !== false
      const modelInstalled = name => state.models?.[name] === true
      const translation = state.translation && typeof state.translation === 'object' ? state.translation : null
      const failedTranslations = translation && typeof translation.failed === 'number' ? translation.failed : 0
      const failedDetail = translation && Array.isArray(translation.failedItems) ? translation.failedItems : []
      const statusTargets = Array.isArray(state.translateTo) ? state.translateTo : config.targets
      const pendingTranslations =
        !recording && !book.viewing && statusTargets.length > 0
          ? translation && typeof translation.waiting === 'number'
            ? translation.waiting
            : (state.captions || []).reduce((count, caption) => {
                const map = caption.translations || {}
                const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
                return count + (missing ? 1 : 0)
              }, 0)
          : 0
      const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
      const retranslateActive = Boolean(retranslate && retranslate.active)
      const countMissing = list =>
        (Array.isArray(list) ? list : []).reduce((count, caption) => {
          const map = caption.translations || {}
          const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
          return count + (missing ? 1 : 0)
        }, 0)
      const missingTranslations =
        book.viewing || !translation
          ? countMissing(captions)
          : typeof translation.missing === 'number'
            ? translation.missing
            : countMissing(captions)
      const startMeeting = async () => {
        noticeBoard.clear('startNotice')
        const result = await postControl('/start')
        if (!result.ok) {
          const reason = statusReason(t, result.data && result.data.error, result.status)
          noticeBoard.push(
            eventNotice('startNotice', t('startFailed', { reason }), 'error', {
              title: String((result.data && result.data.error) || `HTTP ${result.status}`),
            }),
          )
          return
        }
        book.setViewing(null)
        setTab('transcript')
      }
      const importer = useImport(t, startMeeting, message =>
        noticeBoard.push(eventNotice('importNotice', message, 'error')),
      )
      const stopMeeting = () => {
        noticeBoard.clear('startNotice')
        void control('stop')
      }
      const recognition = state.recognition
      const recognitionMissing = recognition
        ? recognition.ready === false
          ? recognition.reason === 'no-vad'
            ? t('reasonNoVadModel')
            : recognition.reason === 'no-url'
              ? t('reasonNoAsrUrl')
              : t('reasonNoCoreModel')
          : null
        : state.models && state.models.core === false
          ? t('reasonNoCoreModel')
          : null
      const runningJob = state.refining
        ? t('reasonRefining')
        : state.diarizing
          ? t('reasonDiarizing')
          : state.recutting
            ? t('reasonRecutting')
            : null
      const remoteStatus = state.remoteAudio && state.remoteAudio.status
      const remoteReady = state.remoteAudio ? remoteStatus === 'ready' : Boolean(state.remoteAudioPort)
      const sourceBlocker = captureBlocker({
        micEnabled: config.settings.micEnabled,
        remoteMeeting: config.settings.remoteMeeting,
        remoteStatus,
        remoteReady,
      })
      const sourceReason =
        sourceBlocker === 'no-source'
          ? t('reasonNoSource')
          : sourceBlocker === 'system-starting'
            ? t('remoteAudioStarting')
            : sourceBlocker === 'system-failed'
              ? t('remoteAudioFailed', { reason: (state.remoteAudio && state.remoteAudio.reason) || 'unknown' })
              : sourceBlocker === 'system-unavailable'
                ? t(
                    state.support && state.support.platform === 'darwin' && state.support.systemAudio === false
                      ? 'remoteAudioUnavailable'
                      : 'remoteAudioMissing',
                  )
                : sourceBlocker
                  ? t('reasonSystemNotReady')
                  : null
      const startReason =
        state.status === 'offline'
          ? t('reasonOffline')
          : runningJob
            ? runningJob
            : sourceReason
              ? sourceReason
              : recognitionMissing
                ? recognitionMissing
                : null
      const stopReason = state.status === 'offline' ? t('reasonOffline') : null
      const offline = state.status === 'offline'
      const locale = uiLocale()
      const statusText = recording
        ? t('recording')
        : offline
          ? t('reasonOffline')
          : runningJob
            ? runningJob
            : recognitionMissing
              ? recognitionMissing
              : state.dir
                ? t('statusReady')
                : t('statusIdle')
      const statusTone = offline || recognitionMissing ? 'error' : 'idle'
      const reportBlocked = reason => noticeBoard.push(eventNotice('blockedAction', reason, 'info'))
      const pushEvent = (key, text, tone = 'info', title) => noticeBoard.push(eventNotice(key, text, tone, { title }))
      const liveSummary = (book.history || []).find(meeting => meeting.id === liveId)
      const titleSource = book.viewing || liveSummary || (state.dir ? { id: liveId, startedAt: state.startedAt } : null)
      const mastheadTitle = titleSource
        ? meetingTitleOf(
            titleSource,
            meetingFallbackTitle(titleSource.id, titleSource.startedAt ?? state.startedAt, locale),
          ) || t('untitled')
        : t('meetingTitle')
      const hasRefined = captions.some(caption => Boolean(caption && caption.refined))
      const titleNote = book.viewing ? t('viewingHistory') : null
      const tracks = book.viewing ? book.viewing.tracks : state.tracks || []
      const engineBadge = recognition
        ? {
            label:
              recognition.engine === 'openai-http'
                ? t('engineBadgeHttp', {
                    model: recognition.model || config.settings.asrModel || t('engineModelAuto'),
                  })
                : 'SenseVoice',
            title: recognition.baseUrl || undefined,
          }
        : null
      const missingModelBanner = !recognition
        ? state.models && state.models.core === false
          ? { kind: 'core', text: t('missingCore'), hint: t('missingCoreHint') }
          : null
        : recognition.ready !== false
          ? null
          : recognition.reason === 'no-vad'
            ? { kind: 'vad', text: t('missingVad'), hint: t('missingVadHint') }
            : recognition.reason === 'no-model'
              ? { kind: 'core', text: t('missingCore'), hint: t('missingCoreHint') }
              : null
      React.useEffect(() => {
        if (!book.viewing || !retranslate) return
        if (retranslate.meetingId !== book.viewing.id) return
        void book.loadMeeting(book.viewing.id)
      }, [
        retranslate && retranslate.rev,
        retranslate && retranslate.active,
        book.viewing && book.viewing.id,
        book.loadMeeting,
      ])
      const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
      React.useEffect(() => {
        const rev = state.diarizationRev ?? 0
        if (rev === lastDiarizationRev.current) return
        lastDiarizationRev.current = rev
        if (book.viewing) void book.loadMeeting(book.viewing.id)
        void book.loadHistory()
      }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])
      React.useEffect(() => {
        book.setConfirming(false)
        speakers.setConfirmDiarizeDelete(false)
      }, [tab, onScreenId])
      const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
      React.useEffect(() => {
        const generating = state.minutesGenerating === true
        if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
        wasGeneratingMinutes.current = generating
      }, [state.minutesGenerating, book.loadHistory])
      const entries = []
      if (recording && state.captureError) {
        const captureKey =
          {
            NotAllowedError: 'micPermissionDenied',
            SecurityError: 'micPermissionDenied',
            NotFoundError: 'micNotFound',
            NotReadableError: 'micBusy',
          }[state.captureError] ?? 'micCaptureFailed'
        entries.push({
          key: 'captureFailure',
          tone: 'error',
          text: t('captureFailed', { reason: t(captureKey) }),
          signature: `capture:${state.captureError}:${state.dir || ''}`,
        })
      }
      if (recording && state.remoteSilent && state.remoteMeeting === true) {
        entries.push({
          key: 'remoteSilent',
          tone: 'warning',
          text: t('remoteSilentHint'),
          signature: `remote-silent:${state.dir || ''}`,
        })
      }
      const diarizeId = meetingKeyOf(state.diarizeDir)
      const refineId = meetingKeyOf(state.refineDir)
      const retranslateId = retranslate ? retranslate.meetingId || meetingKeyOf(retranslate.dir) : null
      if (state.diarizing) {
        const progress = state.diarizeProgress
        const percent =
          progress && progress.total > 0 ? Math.min(99, Math.round((progress.done / progress.total) * 100)) : null
        const stageKeys = {
          segmentation: 'diarizeStageSegmentation',
          features: 'diarizeStageFeatures',
          embedding: 'diarizeStageEmbedding',
          clustering: 'diarizeStageClustering',
          reconstruction: 'diarizeStageReconstruction',
          done: 'diarizeStageDone',
        }
        const stageKey = stageKeys[progress?.stage]
        const progressText =
          percent === null
            ? t('diarizing')
            : stageKey
              ? t('diarizingStage', { n: percent, stage: t(stageKey) })
              : t('diarizingProgress', { n: percent })
        entries.push({
          key: 'diarizing',
          tone: 'progress',
          text: progressText + (diarizeId && diarizeId !== onScreenId ? ` · ${diarizeId}` : ''),
          actions: [
            {
              key: 'cancelDiarize',
              label: t('cancel'),
              onClick: async () => {
                const result = await postJson('/diarize/cancel', {})
                if (result.ok && result.data.stopped) {
                  noticeBoard.push(eventNotice('speakerNotice', t('diarizeCancelled'), 'info'))
                }
              },
            },
          ],
        })
      }
      if (
        !state.diarizing &&
        state.speakerQuality &&
        state.speakerQuality.rejected &&
        (!diarizeId || diarizeId === onScreenId)
      ) {
        entries.push({
          key: 'rejected',
          tone: 'warning',
          text: t('diarizeRejected'),
          signature: `rejected:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(state.speakerQuality)}`,
        })
      }
      if (
        !state.diarizing &&
        state.speakerQuality &&
        state.speakerQuality.timedOut &&
        (!diarizeId || diarizeId === onScreenId)
      ) {
        entries.push({
          key: 'diarizeTimeout',
          tone: 'warning',
          text: t('diarizeTimedOut'),
          signature: `timeout:${state.diarizeRev ?? 0}:${diarizeId || ''}`,
        })
      }
      if (!state.diarizing && state.speakerTracks && (!diarizeId || diarizeId === onScreenId)) {
        for (const source of ['mic', 'remote']) {
          const quality = state.speakerTracks[source]?.quality
          if (!quality || !quality.rejected) continue
          entries.push({
            key: `rejected-${source}`,
            tone: 'warning',
            text: t('diarizeRejectedTrack', { track: t(source === 'mic' ? 'sourceMic' : 'sourceRemote') }),
            signature: `rejected:${source}:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(quality)}`,
          })
        }
      }
      if (!state.diarizing && (!diarizeId || diarizeId === onScreenId)) {
        const addDiarizeDetail = (key, quality, source) => {
          if (!quality || quality.rejected) return
          const units = Math.max(0, Number(quality.units) || 0)
          const hasAssigned = typeof quality.assigned === 'number' && Number.isFinite(quality.assigned)
          const assigned = hasAssigned ? Math.max(0, Math.min(units, quality.assigned)) : units
          const unknown = hasAssigned ? Math.max(0, units - assigned) : 0
          const mixed = Math.max(0, Number(quality.mixed) || 0)
          const track = source ? `${t(source === 'mic' ? 'sourceMic' : 'sourceRemote')} · ` : ''
          if (unknown > 0 || mixed > 0) {
            entries.push({
              key: `diarizeDetail-${key}`,
              tone: 'info',
              text: t('diarizeDetailHint', { track, assigned, units, unknown, mixed }),
              title: t('diarizeDetailTitle'),
              ttl: 2e4,
              signature: `diarize-detail:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${assigned}:${units}:${unknown}:${mixed}`,
            })
          }
          if (quality.speakerCountMatches === false && Number(quality.requestedSpeakers) > 1) {
            entries.push({
              key: `diarizeCount-${key}`,
              tone: 'info',
              text: t('diarizeCountMismatch', {
                track,
                actual: quality.speakers,
                requested: quality.requestedSpeakers,
              }),
              ttl: 2e4,
              signature: `diarize-count:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${quality.speakers}:${quality.requestedSpeakers}`,
            })
          }
        }
        if (state.speakerQuality) addDiarizeDetail('legacy', state.speakerQuality, null)
        if (state.speakerTracks) {
          for (const source of ['mic', 'remote']) addDiarizeDetail(source, state.speakerTracks[source]?.quality, source)
        }
      }
      if (
        recording &&
        state.remoteMeeting === true &&
        state.remoteAudio &&
        (state.remoteAudio.status === 'failed' || state.remoteAudio.status === 'unavailable')
      ) {
        const remote = state.remoteAudio
        entries.push({
          key: 'remoteAudioDown',
          tone: 'warning',
          text:
            (remote.status === 'unavailable'
              ? t('remoteAudioMissing')
              : t('remoteAudioFailed', { reason: remote.reason || 'unknown' })) +
            (recording && state.micEnabled === false ? ` · ${t('micNotEnabled')}` : ''),
          signature: `remote-audio:${remote.status}:${remote.reason ?? ''}`,
        })
      }
      if (jobs.recutting) {
        const percent = (state.recutProgress && state.recutProgress.percent) || 0
        entries.push({ key: 'recutting', tone: 'progress', text: `${t('recutting')} ${percent}%` })
      }
      if (state.refining) {
        const percent = (state.progress && state.progress.percent) || 0
        entries.push({
          key: 'refining',
          tone: 'progress',
          text:
            refineId && refineId !== onScreenId
              ? t('refiningOn', { id: refineId, n: percent })
              : t('refiningProgress', { n: percent }),
        })
      }
      const skipped = state.skipped && state.skipped.code !== 'off' ? state.skipped : null
      if (skipped && (!skipped.dir || meetingKeyOf(skipped.dir) === onScreenId)) {
        entries.push({
          key: 'skipped',
          tone: skipped.code === 'failed' ? 'error' : 'info',
          text: t('skipped', { reason: skippedReason(t, skipped) }),
          signature: `skipped:${skipped.code}:${skipped.minutes ?? ''}:${skipped.max ?? ''}:${skipped.dir ?? ''}:${state.refineRev ?? 0}`,
        })
      }
      // The engine gives up its oldest waiting captions when the recogniser
      // cannot keep up with a live microphone; the count belongs to this session.
      const droppedCount = Number(state.droppedCaptions) || 0
      if (droppedCount > 0 && onLiveMeeting) {
        entries.push({
          key: 'droppedCaptions',
          tone: 'error',
          text: t('captionsDropped', { n: droppedCount }),
          signature: `dropped:${droppedCount}:${state.dir ?? ''}`,
        })
      }
      if (!recording && onLiveMeeting && failedTranslations > 0) {
        entries.push({
          key: 'failedTranslations',
          tone: 'error',
          text: t('translatingFailed', { n: failedTranslations }),
          title: failedDetail
            .map(
              item =>
                `${item.id}${item.langs && item.langs.length ? ` (${item.langs.join('/')})` : ''}: ${item.reason || ''}`,
            )
            .join('\n'),
          actions: [{ label: t('retryTranslate'), onClick: jobs.retryTranslations }],
          signature: `failed-translations:${failedTranslations}:${translation.retry ?? 0}:${onScreenId || ''}`,
        })
      }
      if (!recording && onLiveMeeting && pendingTranslations > 0) {
        entries.push({
          key: 'pendingTranslations',
          tone: 'progress',
          text: t('translatingPending', { n: pendingTranslations }),
        })
      }
      if (retranslateActive) {
        entries.push({
          key: 'retranslateRunning',
          tone: 'progress',
          text:
            t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 }) +
            (retranslateId && retranslateId !== onScreenId ? ` · ${retranslateId}` : ''),
          actions: [{ label: t('retranslateCancel'), onClick: jobs.cancelRetranslate }],
        })
      }
      if (!retranslateActive && missingTranslations > 0) {
        entries.push({
          key: 'missingTranslations',
          tone: 'info',
          text: t('retranslateMissing', { n: missingTranslations }),
          signature: `missing-translations:${missingTranslations}:${onScreenId || ''}`,
        })
      }
      if (
        !retranslateActive &&
        retranslate &&
        (retranslate.failed || 0) > 0 &&
        (!retranslateId || retranslateId === onScreenId)
      ) {
        entries.push({
          key: 'retranslateFailed',
          tone: 'error',
          text: t('retranslateFailed', { n: retranslate.failed }),
          title: (retranslate.failedItems || []).map(item => `${item.id}: ${item.reason || ''}`).join('\n'),
          signature: `retranslate-failed:${retranslate.failed}:${retranslate.rev}`,
        })
      }
      for (const event of noticeBoard.events) {
        if (event.key === 'minutesHint' && tab !== 'minutes' && !split) continue
        if (event.meetingId && event.meetingId !== onScreenId) continue
        entries.push(event)
      }
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      if (book.confirming && pickedCount > 0) {
        entries.push({
          key: 'confirmDeleteMeetings',
          tone: 'confirm',
          text: t('deleteConfirm', { n: pickedCount }),
          actions: [
            { label: t('confirm'), onClick: () => void book.deleteSelected() },
            { label: t('cancel'), onClick: () => book.setConfirming(false) },
          ],
          signature: `confirm-delete:${pickedCount}`,
        })
      }
      if (speakers.confirmDiarizeDelete) {
        entries.push({
          key: 'confirmDiarizeDelete',
          tone: 'confirm',
          text: t('diarizeDeleteConfirm'),
          actions: [
            { label: t('confirm'), onClick: () => void speakers.deleteDiarization() },
            { label: t('cancel'), onClick: () => speakers.setConfirmDiarizeDelete(false) },
          ],
          signature: 'confirm-diarize-delete',
        })
      }
      const noticeView = useNoticeLifecycle(entries, onScreenId)
      const minutesText = book.viewing ? book.viewing.minutes : minutes.minutes
      const hasMinutes = Boolean(minutesText && String(minutesText).trim())
      return {
        tab,
        setTab,
        captions,
        turns,
        recording,
        recutPair,
        hasRecut,
        speakerIds,
        speakerNumbers,
        lookupSpeakerName,
        speakerCountText,
        supportsDiarize,
        modelInstalled,
        failedTranslations,
        failedDetail,
        pendingTranslations,
        retranslate,
        retranslateActive,
        missingTranslations,
        startMeeting,
        stopMeeting,
        importProgress: importer.progress,
        importAudio: importer.run,
        player,
        pageRef,
        split,
        panelWidth,
        displayTab,
        titleSource,
        currentMeetingId,
        copyTranscript: view.copyTranscript,
        startReason,
        stopReason,
        notices: noticeView.notices,
        dismissNotice: noticeView.dismiss,
        hasMinutes,
        elapsed,
        statusText,
        statusTone,
        mastheadTitle,
        titleNote,
        tracks,
        engineBadge,
        hasRefined,
        missingModelBanner,
        locale,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
        library,
        editor,
        recognitionTest,
        recognitionCatalog,
        reportBlocked,
        pushEvent,
      }
    }
    function MeetingPage(props) {
      const t = tr(props)
      const state = useEngineState()
      const session = useMeetingSession(t, state)
      const {
        tab,
        setTab,
        captions,
        turns,
        recording,
        recutPair,
        hasRecut,
        speakerIds,
        speakerNumbers,
        lookupSpeakerName,
        speakerCountText,
        supportsDiarize,
        modelInstalled,
        retranslate,
        retranslateActive,
        startMeeting,
        stopMeeting,
        importProgress,
        importAudio,
        player,
        pageRef,
        split,
        panelWidth,
        displayTab,
        titleSource,
        currentMeetingId,
        copyTranscript,
        startReason,
        stopReason,
        notices,
        dismissNotice,
        hasMinutes,
        elapsed,
        statusText,
        statusTone,
        mastheadTitle,
        titleNote,
        tracks,
        engineBadge,
        hasRefined,
        missingModelBanner,
        locale,
        book,
        config,
        minutes,
        speakers,
        jobs,
        view,
        panel,
        library,
        editor,
        recognitionTest,
        recognitionCatalog,
        reportBlocked,
        pushEvent,
      } = session
      const notesMeetingId = book.viewing ? book.viewing.id : null
      const meetingNotes = book.viewing ? (book.viewing.notes ?? '') : (state.notes ?? '')
      const meetingQa = book.viewing ? (book.viewing.qa ?? []) : (state.qa ?? [])
      const saveNotes = async text => {
        const result = await postJson('/notes', notesMeetingId ? { id: notesMeetingId, text } : { text })
        return result.ok
      }
      // New notes belong to the moment: recording elapsed time while capturing, else
      // the playback position when reviewing.
      const noteTime = () => {
        if (recording && state.startedAt) {
          const elapsed = (Date.now() - new Date(state.startedAt).getTime()) / 1000
          return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0
        }
        const played = player.position()
        if (player.active || played > 0) return played
        return 0
      }
      const askAi = async question => {
        await postJson('/ask', notesMeetingId ? { id: notesMeetingId, question } : { question })
      }
      const listRef = React.useRef(null)
      const settingsButtonRef = React.useRef(null)
      const pinnedRef = React.useRef(true)
      // The same fact as state, so the way back can be shown: while captions
      // keep arriving, a reader who scrolled up has lost the follow.
      const [atTail, setAtTail] = React.useState(true)
      const [exportMenuId, setExportMenuId] = React.useState(null)
      React.useEffect(() => {
        if (typeof document === 'undefined' || !document.head) return undefined
        if (document.getElementById(PULSE_ID)) return undefined
        const style = document.createElement('style')
        style.id = PULSE_ID
        style.textContent = CSS
        document.head.appendChild(style)
        return () => {
          if (style.parentNode) style.parentNode.removeChild(style)
        }
      }, [])
      const onListScroll = event => {
        const node = event.currentTarget
        pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
        setAtTail(pinnedRef.current)
        view.onTranscriptScroll(node)
      }
      const returnToLatest = () => {
        pinnedRef.current = true
        setAtTail(true)
        const node = listRef.current
        if (node) node.scrollTop = node.scrollHeight
      }
      const meetingKey = book.viewing ? book.viewing.id : state.dir
      const columnPreference = React.useRef(50)
      const lastAnchor = React.useRef({ tab: displayTab, meetingKey })
      React.useEffect(() => {
        const node = listRef.current
        if (!node || displayTab !== 'transcript') return
        if (lastAnchor.current.tab !== displayTab || lastAnchor.current.meetingKey !== meetingKey) {
          lastAnchor.current = { tab: displayTab, meetingKey }
          pinnedRef.current = true
          setAtTail(true)
        }
        if (view.query || !pinnedRef.current) return
        node.scrollTop = node.scrollHeight
      }, [captions.length, displayTab, meetingKey])
      const editingId = editor.item ? editor.item.id : null
      React.useEffect(() => {
        if (!editingId || typeof document === 'undefined') return
        const node = document.getElementById(EDITOR_ID)
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(scrollOptions('nearest'))
      }, [editingId])
      const closeSettings = () => {
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (active && typeof active.blur === 'function') active.blur()
        panel.setShowSettings(false)
        const button = settingsButtonRef.current
        if (button && typeof button.focus === 'function') button.focus()
      }
      const openSettings = settingsTab => {
        if (settingsTab && !SETTINGS_TABS.includes(settingsTab)) settingsTab = 'general'
        if (settingsTab) panel.setSettingsTab(settingsTab)
        panel.setShowSettings(true)
      }
      const rowVisible =
        tab === 'library' ? (library.rows?.length ?? 0) > 0 : Boolean(book.viewing) || captions.length > 0
      // Captions still arrive while recording or importing; a search navigates
      // the list itself, so the bar stays out of its way.
      const lostFollow = tab === 'transcript' && !atTail && (recording || Boolean(importProgress)) && !view.query
      const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
      const historyCount = library.rows?.length ?? 0
      const context = []
      if (book.viewing) {
        context.push(
          h('span', { key: 'viewing', style: { ...label2(), ...mono } }, `${t('viewingHistory')} ${book.viewing.id}`),
        )
        context.push(actionButton(t('backToCurrent'), () => book.setViewing(null), { key: 'backToCurrent' }))
      }
      if (recutPair) {
        context.push(
          actionButton(recutPair.label, () => void book.loadMeeting(recutPair.id), {
            key: 'recutPair',
            title: t('recutHint'),
          }),
        )
      }
      if (recording && state.remoteMeeting === true) {
        const remote = state.remoteAudio
        const remoteReady = remote ? remote.status === 'ready' : Boolean(state.remoteAudioPort)
        const remoteInUse = Array.isArray(state.tracks) && state.tracks.includes('remote')
        if (remoteReady && remoteInUse) {
          context.push(
            h(
              'span',
              { key: 'remote', style: { ...chip(), color: T.brand, borderColor: 'transparent', paddingLeft: 0 } },
              t('remoteMeetingOn'),
            ),
          )
        } else if (remote && remote.status !== 'off') {
          context.push(
            h(
              'span',
              { key: 'remote', style: { ...chip(), color: T.warn, borderColor: 'transparent', paddingLeft: 0 } },
              t(recording && state.micEnabled === false ? 'remoteAudioNoSource' : 'remoteAudioFallback'),
            ),
          )
        }
      }
      const actions =
        displayTab === 'notes'
          ? null
          : displayTab !== 'library'
            ? h(MeetingActions, {
                t,
                tab: displayTab,
                state,
                captions,
                recording,
                hasRecut,
                supportsDiarize,
                speakerIds,
                voiceprintCount: speakers.voiceprintCount,
                retranslate,
                retranslateActive,
                targets: config.targets,
                hasMinutes,
                minutesBusy: minutes.busy,
                minutesCancelling: minutes.cancelling,
                onCancelMinutes: minutes.cancelMinutes,
                onDiarize: speakers.diarizeNow,
                onMatchVoiceprints: speakers.matchVoiceprints,
                onAskDeleteDiarization: () => speakers.setConfirmDiarizeDelete(true),
                onRefine: jobs.refineNow,
                onRecut: jobs.recutNow,
                recutting: jobs.recutting,
                onStartRetranslate: jobs.startRetranslate,
                onCopyTranscript: split ? null : view.copyTranscript,
                onRequestMinutes: minutes.requestMinutes,
                onRefreshMinutes: minutes.refreshMinutes,
                onCopyMinutes: minutes.copyMinutes,
                onBlocked: reportBlocked,
              })
            : [
                actionButton(
                  historyCount > 0 && pickedCount === historyCount ? t('selectNone') : t('selectAll'),
                  book.toggleAll,
                  {
                    key: 'selectAll',
                    disabled: historyCount === 0,
                    reason: historyCount === 0 ? t('libraryEmpty') : undefined,
                    onBlocked: reportBlocked,
                  },
                ),
                actionButton(t('refreshHistory'), () => void book.loadHistory(), { key: 'refreshHistory' }),
                actionButton(
                  `${t('deleteSelected')}${pickedCount > 0 ? ` (${pickedCount})` : ''}`,
                  () => book.setConfirming(true),
                  {
                    key: 'deleteSelected',
                    disabled: pickedCount === 0,
                    reason: pickedCount === 0 ? t('reasonSelectMeetings') : undefined,
                    onBlocked: reportBlocked,
                  },
                ),
                historyCount > 0
                  ? actionButton(
                      t('syncMinutes'),
                      () =>
                        void book.syncMinutes().then(result => {
                          if (!result) return
                          const text =
                            result.ok && result.count > 0
                              ? t('syncMinutesDone', { n: result.count, dir: result.dir })
                              : t('syncMinutesNone')
                          pushEvent(
                            'syncNotice',
                            text,
                            result.ok ? 'info' : 'error',
                            result.ok ? undefined : result.error,
                          )
                        }),
                      {
                        key: 'syncMinutes',
                        title: t('syncMinutesHint', { n: pickedCount > 0 ? pickedCount : historyCount }),
                      },
                    )
                  : null,
              ]
      const search = view.showSearch
        ? h(MeetingSearchBox, {
            t,
            search: view.search,
            query: view.query,
            occurrences: view.occurrences,
            safeMatchIndex: view.safeMatchIndex,
            onSearch: view.updateSearch,
            onStep: view.stepMatch,
          })
        : null
      const toggleSelected = (id, checked) => book.setSelected(previous => ({ ...previous, [id]: checked }))
      const toggleExport = id => setExportMenuId(current => (current === id ? null : id))
      const exportRow = (item, format) => {
        setExportMenuId(null)
        void book.exportOne(item, format)
      }
      const viewingLoading = Boolean(book.viewing && book.viewing.loading)
      const content = [
        h(MeetingMasthead, {
          t,
          tab: displayTab,
          onSelectTab: setTab,
          tabs: split ? ['transcript', 'library'] : PAGE_TABS,
          split,
          recording,
          elapsed,
          statusText,
          statusTone,
          title: mastheadTitle,
          titleNote,
          tracks,
          captionCount: captions.length,
          engineBadge,
          hasRefined,
          showRefined: view.showRefined,
          onSetShowRefined: view.setShowRefined,
          onStart: startMeeting,
          onStop: stopMeeting,
          importProgress,
          onImport: importAudio,
          startReason,
          stopReason,
          onBlocked: reportBlocked,
          onOpenSettings: () => openSettings(),
          settingsButtonRef,
        }),
        tab !== 'library' && !panel.showSettings
          ? h(QuickControls, {
              t,
              settings: config.settings,
              state,
              routes: state.llmRoutes,
              onPatch: config.patchSettings,
              onOpenSettings: () => openSettings('recognition'),
              recording,
              recognitionModels: recognitionCatalog.models,
            })
          : null,
        // Context actions and transcript search.
        rowVisible && !viewingLoading && (context.length || actions || search)
          ? h(MeetingActionBar, { context, actions, search, sheet: tab === 'library' })
          : null,
        h(StatusStrip, { t, notices, onDismiss: dismissNotice }),
        missingModelBanner
          ? h(
              'div',
              {
                role: 'status',
                style: {
                  margin: `${space.md}px ${space.lg}px 0`,
                  padding: `${space.sm}px ${space.md}px`,
                  borderRadius: radius.md,
                  border: `1px solid ${COLORS.annotationBorder}`,
                  background: COLORS.warnBg,
                  fontSize: type.sm,
                  lineHeight: 1.6,
                  display: 'flex',
                  alignItems: 'center',
                  gap: space.sm,
                  flexWrap: 'wrap',
                },
              },
              h(
                'div',
                { style: { flex: '1 1 160px', minWidth: 0 } },
                h('span', { style: { fontWeight: 600, color: T.label } }, missingModelBanner.text),
                ' ',
                h('span', { style: label2() }, missingModelBanner.hint),
              ),
              // The banner offers the way out: fetch whatever is missing.
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshm-btn',
                  onClick: () => panel.downloadPart('core'),
                  style: btnSecondary(),
                },
                t('downloadMissing'),
              ),
            )
          : null,
        h(
          'datalist',
          { id: NAME_LIST_ID },
          speakers.nameBook.map(name => h('option', { key: name, value: name })),
        ),
        h(
          'div',
          {
            style: {
              flex: 1,
              minHeight: 0,
              ...(split && tab !== 'library'
                ? { display: 'flex', overflow: 'hidden' }
                : { overflowY: 'auto', padding: `${space.sm}px ${space.lg}px ${space.xl}px` }),
              fontSize: type.md,
              lineHeight: 1.6,
            },
            ref: split && tab !== 'library' ? undefined : listRef,
            onScroll: split && tab !== 'library' ? undefined : onListScroll,
          },
          split && tab !== 'library'
            ? viewingLoading
              ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center', flex: 1 } }, t('loading'))
              : h(
                  ReadingColumns,
                  { t, width: panelWidth, preference: columnPreference },
                  h(TranscriptSplitPane, {
                    t,
                    title: mastheadTitle,
                    dateLabel: dateLabelText(
                      meetingDateLabel(
                        titleSource?.id ?? currentMeetingId,
                        titleSource?.startedAt ?? state.startedAt,
                        locale,
                      ),
                    ),
                    wordCount: captions.reduce((sum, caption) => sum + String(caption.text ?? '').length, 0),
                    tags: titleSource?.info?.tags ?? [],
                    turns,
                    captions,
                    status: state.status,
                    view,
                    speakerIds,
                    speakers,
                    player,
                    durationSeconds: titleSource?.durationSeconds ?? null,
                    onCopyTranscript: copyTranscript,
                    listRef,
                    onListScroll,
                    away: lostFollow,
                    onReturnLatest: returnToLatest,
                  }),
                  h(MeetingRightPane, {
                    t,
                    tab: tab === 'notes' ? 'notes' : 'minutes',
                    onSelect: setTab,
                    minutesProps: {
                      t,
                      minutes: minutes.minutes,
                      audit: book.viewing ? book.viewing.audit : minutes.audit,
                      viewing: book.viewing,
                      onJump: view.jump,
                      onCopy: text => void writeClipboard(text),
                      busy: minutes.busy,
                      onGenerate: () => void minutes.requestMinutes(),
                      onCancel: () => void minutes.cancelMinutes(),
                      cancelling: minutes.cancelling,
                      progress: minutes.progress,
                      meetingKey,
                    },
                    notesProps: {
                      t,
                      meetingKey,
                      meetingId: notesMeetingId,
                      notes: meetingNotes,
                      qa: meetingQa,
                      onSaveNotes: saveNotes,
                      onAsk: askAi,
                      getTime: noteTime,
                    },
                  }),
                )
            : viewingLoading
              ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
              : tab === 'transcript'
                ? turns.length > 0
                  ? h(DialogueView, {
                      t,
                      turns,
                      captions,
                      status: state.status,
                      query: view.query,
                      highlight: view.highlight,
                      playingId: view.playingId,
                      onPlay: view.playCaption,
                      onPlayText: view.playCaptionText,
                    })
                  : h(TranscriptView, {
                      t,
                      captions,
                      status: state.status,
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
                    })
                : tab === 'minutes'
                  ? h(MinutesPane, {
                      t,
                      minutes: minutes.minutes,
                      audit: book.viewing ? book.viewing.audit : minutes.audit,
                      viewing: book.viewing,
                      onJump: view.jump,
                      meetingKey,
                    })
                  : tab === 'notes'
                    ? h(NotesQaPane, {
                        key: meetingKey,
                        t,
                        meetingId: notesMeetingId,
                        notes: meetingNotes,
                        qa: meetingQa,
                        onSaveNotes: saveNotes,
                        onAsk: askAi,
                        getTime: noteTime,
                      })
                    : h(LibraryPane, {
                        t,
                        rows: library.rows,
                        snippets: library.snippets,
                        query: library.query,
                        filter: library.filter,
                        onFilter: library.setFilter,
                        facets: library.facets,
                        searching: library.searching,
                        searchFailed: library.searchFailed,
                        loaded: library.active || book.history !== null,
                        selected: book.selected,
                        onToggleSelected: toggleSelected,
                        onOpen: book.openMeeting,
                        onEdit: editor.open,
                        exportMenuId,
                        onToggleExport: toggleExport,
                        onExport: exportRow,
                        locale,
                        editor: editor.item
                          ? {
                              item: editor.item,
                              draft: editor.draft,
                              saving: editor.saving,
                              onDraft: editor.update,
                              onAddTag: editor.addTag,
                              onRemoveTag: editor.removeTag,
                              onSave: () => void editor.save(),
                              onClose: editor.close,
                            }
                          : null,
                      }),
        ),
        !split && tab === 'transcript' && view.playbackAway && view.playingId ? h(BackToPlayback, { t, view }) : null,
        !split && lostFollow && !view.playingId ? h(BackToLatest, { t, onReturn: returnToLatest }) : null,
        !split && tab === 'transcript' && player.available && !viewingLoading
          ? h(PlayerBar, { t, player, total: titleSource?.durationSeconds ?? captions.at(-1)?.t1 ?? 0 })
          : null,
        h(PageFooter, { t, state, settings: config.settings }),
      ]
      return h(
        'div',
        {
          className: PAGE_CLASS,
          ref: pageRef,
          style: { height: '100%', position: 'relative', display: 'flex', flexDirection: 'column' },
        },
        // While the dialog is open the page behind it is inert, so focus and
        // pointer events cannot wander behind the modal (the dialog also wraps Tab).
        h(
          'div',
          {
            inert: panel.showSettings ? true : undefined,
            style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 },
          },
          ...content,
        ),
        panel.showSettings
          ? h(SettingsDialog, {
              t,
              settings: config.settings,
              settingsTab: panel.settingsTab,
              onSelectTab: panel.setSettingsTab,
              onClose: closeSettings,
              state,
              targets: config.targets,
              onToggleTarget: config.toggleTarget,
              onPatch: config.patchSettings,
              downloadNote: panel.downloadNote,
              onDownload: panel.downloadPart,
              nameBook: speakers.nameBook,
              onRemoveName: speakers.removeName,
              speakerIds,
              speakerNumbers,
              lookupSpeakerName,
              speakerCountText,
              onMergeSpeaker: speakers.mergeSpeaker,
              onRememberVoice: speakers.rememberVoiceprint,
              voiceprintProfiles: speakers.voiceprintProfiles,
              modelInstalled,
              recognitionTest,
              recognitionCatalog,
              onTestRecognition: (baseUrl, model) => void recognitionTest.run(baseUrl, model),
            })
          : null,
        h(SpeakerMenu, {
          t,
          menu: speakers.speakerMenu,
          speakerIds,
          speakerNumbers,
          lookupSpeakerName,
          onClose: () => speakers.setSpeakerMenu(null),
          onAssign: speakers.assignSpeaker,
          onMerge: speakers.mergeSpeaker,
          onRename: speakers.startRename,
        }),
      )
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        hostCtx = ctx
        ctx.effect(() => ctx.locale.register(NS, DICT), 'meeting: dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'shell.overlay',
                id: 'dsh-meeting-mic',
                order: 60,
              },
              MicrophoneKeeper,
            ),
          'meeting: microphone keeper',
        )
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'sidebar.panellist',
                id: 'meeting',
                order: 20,
                locale: NS,
                label: () => t('title'),
              },
              MeetingIcon,
            ),
          'meeting: sidebar entry',
        )
        ctx.effect(
          () =>
            ctx.slots.register(
              {
                name: 'main',
                key: 'meeting',
                locale: NS,
              },
              MeetingPage,
            ),
          'meeting: page',
        )
      },
    }
  },
})
