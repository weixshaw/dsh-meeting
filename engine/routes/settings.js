/**
 * Settings: one document, read whole and patched in place.
 *
 * A patch may change the overlay's visibility or geometry, which is the only
 * reason this route touches a process: the sidecar reads its flags once, at spawn.
 */
import { readJsonBody, sendJson } from '../http.js'
import { listTranscriptionModels } from '../lib/asr.js'
import { recognizerConfig } from '../lib/recognition.js'

export const settingsRoutes = [
  {
    // The settings page's "test connection": what the server lists, and which
    // model would be picked. Answered with 200 either way so the page shows
    // the message instead of treating an unreachable server as a failed call.
    method: 'POST',
    pattern: '/recognition/test',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, async payload => {
        const current = recognizerConfig(ctx.settings)
        const baseUrl =
          typeof payload.baseUrl === 'string' && payload.baseUrl.trim() ? payload.baseUrl.trim() : current.baseUrl
        const model = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : ''
        if (!/^https?:\/\//i.test(baseUrl))
          return sendJson(req, res, 200, { ok: false, error: 'invalid address', models: [], picked: null, ms: 0 })
        try {
          const listing = await listTranscriptionModels(baseUrl, { timeoutMs: 5000 })
          return sendJson(req, res, 200, { ...listing, picked: model || listing.picked })
        } catch (error) {
          return sendJson(req, res, 200, {
            ok: false,
            error: error?.message ?? String(error),
            models: [],
            picked: null,
            ms: 0,
          })
        }
      })
    },
  },
  {
    method: 'GET',
    pattern: '/settings',
    handler: (ctx, req, res) => sendJson(req, res, 200, ctx.settings),
  },
  {
    method: '*',
    pattern: '/settings',
    handler: (ctx, req, res) => {
      readJsonBody(req, res, patch => {
        const { state, settings } = ctx
        const previousTargets = Array.isArray(settings.translateTo) ? [...settings.translateTo] : []
        const previousAiCorrect = settings.aiCorrect === true
        ctx.settingsStore.patch(patch)
        // A language turned on from now on only covers lines spoken from now on.
        // That is what keeps a settings change from turning a finished meeting
        // (or its earlier lines) into automatic work.
        ctx.translate.retarget(previousTargets, previousAiCorrect)
        ctx.settingsStore.save()
        // The engine settings decide what "ready" means, so /state must re-probe.
        ctx.capabilities.invalidate()
        if ('remoteMeeting' in patch && process.platform === 'darwin') {
          // macOS keeps the system-audio helper warm while the feature is on;
          // turning it off stops capture immediately, not at the next meeting.
          if (ctx.settings.remoteMeeting === true) ctx.sidecars.ensureSystemAudio(true)
          else ctx.sidecars.ensureSystemAudio(false)
        }
        if ('overlayEnabled' in patch || 'overlayScale' in patch || 'overlayDrag' in patch || 'overlayLines' in patch) {
          // The sidecar reads its flags once, at spawn. Stop the current window
          // through the sidecar service so its observable state stays accurate,
          // then let ensureOverlay decide from the new settings whether a
          // recording should have one: this also starts an overlay enabled live.
          ctx.sidecars.ensureOverlay(false)
          if (state.status === 'recording') ctx.sidecars.ensureOverlay(true)
        }
        sendJson(req, res, 200, settings)
      })
    },
  },
]
