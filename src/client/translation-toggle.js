/** Translation is opt-in: any selected target means on; no target means off. */
const SUPPORTED = new Set(['zh', 'en', 'ja'])

export function translationTargets(settings) {
  const raw = settings?.translateTo
  const list = Array.isArray(raw) ? raw : raw && raw !== 'off' ? [raw] : []
  return [...new Set(list.filter(item => SUPPORTED.has(item)))]
}

/** Pick a useful first target that differs from the language being spoken. */
export function defaultTranslationTarget(settings, state) {
  const captions = Array.isArray(state?.captions) ? state.captions : []
  const spoken = captions.length > 0 ? captions[captions.length - 1]?.lang : settings?.meetingLanguage
  return spoken === 'zh' ? 'en' : 'zh'
}

export function nextTranslationTargets(settings, state) {
  if (translationTargets(settings).length > 0) return []
  return [defaultTranslationTarget(settings, state)]
}
