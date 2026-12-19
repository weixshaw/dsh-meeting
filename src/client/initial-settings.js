/** The small settings subset the page can render before the engine answers. */
import { DEFAULT_SETTINGS } from '../../lib/contracts.js'

export const initialClientSettings = () => ({
  autoMinutes: DEFAULT_SETTINGS.autoMinutes,
  refine: DEFAULT_SETTINGS.refine,
  refineMaxMinutes: DEFAULT_SETTINGS.refineMaxMinutes,
  refinePrompt: DEFAULT_SETTINGS.refinePrompt ?? '',
  threads: DEFAULT_SETTINGS.threads,
  meetingLanguage: DEFAULT_SETTINGS.meetingLanguage,
  asrEngine: DEFAULT_SETTINGS.asrEngine,
  asrBaseUrl: DEFAULT_SETTINGS.asrBaseUrl,
  asrModel: DEFAULT_SETTINGS.asrModel,
  asrTimeoutSeconds: DEFAULT_SETTINGS.asrTimeoutSeconds,
  translateTo: [...DEFAULT_SETTINGS.translateTo],
  overlayEnabled: DEFAULT_SETTINGS.overlayEnabled,
})
