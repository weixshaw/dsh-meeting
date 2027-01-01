import { buildTurns } from './meeting-turns.js'

/**
 * Pure projection of runtime state, settings and capabilities into the `/state`
 * response. Transport-specific filesystem/platform probes stay in the route.
 *
 * `count` is the bounded in-memory caption array length; `countTotal` is the
 * true number recorded for the meeting and can be larger after the cap is hit.
 * The returned captions are a copy of the trailing window and never trim state.
 */
export function buildStateView({
  state,
  settings,
  capabilities,
  support,
  translation,
  retranslate,
  recut,
  speakerJob,
  minutes,
  refinement,
  remoteAudioState,
  downloadState,
  overlayLines,
  overlayState,
  caps,
}) {
  return {
    status: state.status,
    dir: state.dir,
    startedAt: state.startedAt,
    count: state.captions.length,
    countTotal: state.seq,
    diarizing: speakerJob.active,
    diarizeDir: speakerJob.dir ?? null,
    diarizeRev: speakerJob.revision ?? 0,
    diarizeProgress: speakerJob.progress ?? null,
    speakerQuality: state.speakerQuality,
    speakerTracks: state.speakerTracks ?? null,
    diarizationRev: state.diarizationRev ?? 0,
    speakerNamesRev: state.speakerNamesRev ?? 0,
    recutting: recut.active,
    recutProgress: recut.progress ?? null,
    refining: refinement.active,
    refineDir: refinement.dir ?? null,
    refineRev: refinement.revision ?? 0,
    progress: refinement.progress ?? null,
    skipped: refinement.skipped,
    refine: capabilities.refine === true,
    diarization: capabilities.diarization,
    models: capabilities.models,
    recognition: capabilities.recognition ?? null,
    support,
    download: downloadState ?? null,
    translateTo: settings.translateTo ?? 'off',
    overlayLines,
    // The caption overlay's own lifecycle (`off | disabled | starting | running |
    // unavailable | failed`, plus `reason`/`pid` where relevant). The status
    // route passes the sidecar service's `overlayView()` explicitly.
    overlay: overlayState ?? { status: 'off' },
    minutesModel: settings.minutesModel ?? 'auto',
    minutesLanguage: settings.minutesLanguage ?? 'auto',
    minutesEffort: settings.minutesEffort ?? 'auto',
    expectedSpeakers: Number(settings.expectedSpeakers ?? 0),
    micExpectedSpeakers: Number(settings.micExpectedSpeakers ?? 0),
    remoteExpectedSpeakers: Number(settings.remoteExpectedSpeakers ?? 0),
    minutesRequest: minutes.request,
    minutesGenerating: minutes.generating === true,
    minutesCancelling: minutes.cancelling === true,
    minutesProgress: minutes.progress ?? null,
    minutesError: minutes.error ?? null,
    minutesRequestDir: minutes.requestDir ?? null,
    translateModel: settings.translateModel ?? 'auto',
    translateEffort: settings.translateEffort ?? 'off',
    translateContext: Number(settings.translateContext ?? 2),
    translateRetry: translation?.retry ?? 0,
    translation,
    retranslateModel: settings.retranslateModel ?? 'auto',
    retranslateEffort: settings.retranslateEffort ?? 'auto',
    retranslateBudget: settings.retranslateBudget ?? 8000,
    retranslate,
    micEnabled: settings.micEnabled !== false,
    remoteMeeting: settings.remoteMeeting === true,
    remoteAudioPort: remoteAudioState.port ?? null,
    remoteAudioToken: remoteAudioState.token ?? null,
    remoteAudio: remoteAudioState.audio ?? { status: 'off' },
    tracks: state.tracks ?? [],
    micProcessing: settings.micProcessing ?? 'clean',
    micDeviceId: settings.micDeviceId ?? '',
    llmRoutes: state.llmRoutes,
    speakers: state.speakerCount,
    // Segments the recogniser never got to in this session; the page says so.
    droppedCaptions: state.droppedCaptions ?? 0,
    captions: state.captions.slice(-caps.stateCaptionWindow),
    // The same captions as dialogue: one entry per speaker turn.
    turns: buildTurns(state.captions.slice(-caps.stateCaptionWindow)),
    // The current meeting's own notes and AI questions (see routes/notes.js).
    notes: typeof state.notes === 'string' ? state.notes : '',
    qa: Array.isArray(state.qa) ? state.qa : [],
  }
}
