/**
 * Engine error codes, said in the page's language.
 *
 * Pure so the dictionaries can be checked against it: every mapped key must
 * exist in every locale, and a code that is not listed here is wrapped as an
 * unknown error that keeps the raw detail visible instead of showing a bare code.
 */

/** Engine error code → dictionary key. */
export const REASON_KEYS = Object.freeze({
  'meeting-busy': 'reasonBusy',
  busy: 'reasonBusy',
  'meeting-recording': 'reasonRecording',
  'stop the meeting first': 'reasonRecording',
  recutting: 'reasonRecutting',
  'already-recutting': 'reasonRecutting',
  refining: 'reasonRefining',
  'already-refining': 'refineAlready',
  diarizing: 'reasonDiarizing',
  'already-diarizing': 'reasonDiarizing',
  'models-missing': 'reasonNoCoreModel',
  'no-model': 'reasonNoModel',
  'refine-unavailable': 'refineNoModel',
  'no-vad': 'reasonNoVadModel',
  'no-url': 'reasonNoAsrUrl',
  'no-such-meeting': 'refineNoMeeting',
  'no-captions': 'reasonNoCaptions',
  'no-audio': 'refineNoAudio',
  'nothing-to-translate': 'retranslateNothing',
  'no-targets': 'retranslateNoTargets',
  'already-running': 'retranslateAlready',
  'diarization-model-missing': 'diarizeNoModel',
})

/**
 * The text for an engine refusal: the mapped phrase for a known code, an
 * "unknown error" wrapper that keeps the code visible, or `fallbackKey` when
 * the engine said nothing at all.
 *
 * @param {Function} t the translator
 * @param {unknown} code the engine's error code
 * @param {string} [fallbackKey]
 */
export const reasonText = (t, code, fallbackKey = 'reasonBusy') => {
  const text = String(code ?? '').trim()
  if (!text) return t(fallbackKey)
  return REASON_KEYS[text] ? t(REASON_KEYS[text]) : t('failedUnknown', { detail: text })
}

/** A refusal without a code is reported by its HTTP status instead of a bare "busy". */
export const statusReason = (t, code, status) =>
  String(code ?? '').trim() ? reasonText(t, code) : t('failedUnknown', { detail: `HTTP ${status}` })
