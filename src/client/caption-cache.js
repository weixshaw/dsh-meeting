/**
 * Revisions that make the cached full transcript older than the current state.
 * Name-only edits have their own revision because they rewrite speakerName
 * without recomputing the diarization report. A shrinking live window means
 * echo withdrawal removed captions; the cached older rows must follow it.
 */
export const fullCaptionsStale = (previous, next) =>
  ['diarizationRev', 'refineRev', 'speakerNamesRev'].some(key => (previous?.[key] ?? 0) !== (next?.[key] ?? 0)) ||
  Boolean(previous?.dir && previous.dir === next?.dir && Number(next?.count ?? 0) < Number(previous?.count ?? 0))
