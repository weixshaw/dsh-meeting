/**
 * The settings dialog and its tabs.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import {
  btnSecondary,
  card,
  chip,
  chipName,
  chipRemovable,
  COLORS,
  disabledStyle,
  field,
  hint,
  label2,
  mono,
  optionStyle,
  radius,
  space,
  T,
  type,
} from './design.js'
import { domKey, LANGS } from './format.js'
import { nextTranslationTargets } from './translation-toggle.js'
import { hasVoiceprintFor, parseSpeakerRef, speakerRefLabel } from './speakers.js'

/** @param {{React, SETTINGS_TABS, actionButton, contextRow, effortRow, engineRequest, h, getHost, languageOptions, modelRow, modelSelect, numberInput, promptField, section, serifTitle, settingRow, settingsTabButton, tablistKeys, toggleRow, trapTabKey}} deps */
export function createSettings({
  React,
  SETTINGS_TABS,
  actionButton,
  contextRow,
  effortRow,
  engineRequest,
  h,
  getHost,
  languageOptions,
  modelRow,
  modelSelect,
  numberInput,
  promptField,
  section,
  serifTitle,
  settingRow,
  settingsTabButton,
  tablistKeys,
  toggleRow,
  trapTabKey,
}) {
  function SettingsDialog({
    t,
    settings,
    settingsTab,
    onSelectTab,
    onClose,
    state,
    targets,
    onToggleTarget,
    onPatch,
    downloadNote,
    onDownload,
    nameBook,
    onRemoveName,
    speakerIds,
    speakerNumbers,
    lookupSpeakerName,
    speakerCountText,
    onMergeSpeaker,
    onRememberVoice,
    voiceprintProfiles,
    modelInstalled,
    recognitionTest,
    recognitionCatalog,
    onTestRecognition,
  }) {
    const tabs = SETTINGS_TABS.map(id => [id, t(`tab${id[0].toUpperCase()}${id.slice(1)}`)])
    return h(
      'div',
      {
        style: {
          position: 'absolute',
          inset: 0,
          zIndex: 20,
          background: 'color-mix(in srgb, CanvasText 32%, transparent)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: space.md,
        },
        onMouseDown: event => {
          if (event.target === event.currentTarget) onClose()
        },
        role: 'presentation',
      },
      h(
        'div',
        {
          style: {
            width: 'min(640px, 100%)',
            maxHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
            background: T.bgOverlay,
            color: T.label,
            border: `1px solid ${T.border2}`,
            borderRadius: radius.lg,
            boxShadow: `0 16px 40px ${COLORS.overlayShadow}`,
            overflow: 'hidden',
          },
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('settings'),
          onKeyDown: event => {
            if (event.key === 'Escape') onClose()
            else trapTabKey(event)
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space.md,
              padding: `${space.lg}px ${space.xl}px ${space.sm}px`,
            },
          },
          h('span', { style: serifTitle(type.xl) }, t('settings')),
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              autoFocus: true,
              onClick: onClose,
              style: btnSecondary(),
            },
            t('close'),
          ),
        ),
        h(
          'div',
          {
            role: 'tablist',
            'aria-label': t('settings'),
            onKeyDown: tablistKeys(
              tabs.map(([id]) => id),
              onSelectTab,
            ),
            style: {
              display: 'flex',
              flexWrap: 'wrap',
              padding: `0 ${space.xl}px`,
              borderBottom: `1px solid ${T.border1}`,
            },
          },
          ...tabs.map(([id, label]) =>
            settingsTabButton({ id, label, active: settingsTab === id, onSelect: onSelectTab }),
          ),
        ),
        h(
          'div',
          {
            style: {
              padding: `${space.xs}px ${space.xl}px ${space.xl}px`,
              overflowY: 'auto',
              minHeight: 280,
              fontSize: type.sm,
              lineHeight: 1.55,
            },
          },
          settingsTab === 'general'
            ? h(SettingsGeneral, {
                t,
                settings,
                state,
                onPatch,
                recognitionTest,
                recognitionCatalog,
                onTestRecognition,
                targets,
                onToggleTarget,
              })
            : null,
          settingsTab === 'recognition'
            ? h(
                React.Fragment,
                null,
                h(SettingsRecognition, {
                  t,
                  settings,
                  state,
                  onPatch,
                  recognitionTest,
                  recognitionCatalog,
                  onTestRecognition,
                }),
                // The second half of the engine page lives only here.
                h(SettingsRecognitionMore, { t, settings, onPatch }),
              )
            : null,
          settingsTab === 'models'
            ? h(SettingsModels, { t, settings, state, onPatch, downloadNote, onDownload, modelInstalled })
            : null,
          settingsTab === 'audio' ? h(SettingsAudio, { t, settings, state, onPatch }) : null,
          settingsTab === 'minutes' ? h(SettingsMinutes, { t, settings, state, onPatch }) : null,
          settingsTab === 'translate'
            ? h(SettingsTranslate, { t, settings, state, targets, onToggleTarget, onPatch })
            : null,
          settingsTab === 'ai' ? h(SettingsAi, { t, settings, state, onPatch }) : null,
          settingsTab === 'overlay' ? h(SettingsOverlay, { t, settings, onPatch }) : null,
          settingsTab === 'speakers'
            ? h(SettingsSpeakers, {
                t,
                settings,
                onPatch,
                nameBook,
                onRemoveName,
                speakerIds,
                speakerNumbers,
                lookupSpeakerName,
                speakerCountText,
                onMergeSpeaker,
                onRememberVoice,
                voiceprintProfiles,
              })
            : null,
        ),
      ),
    )
  }

  function SettingsRecognition({
    t,
    settings,
    state,
    onPatch,
    recognitionTest,
    recognitionCatalog,
    onTestRecognition,
  }) {
    const engine = settings.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice'
    const remoteReady = /^https?:\/\//i.test(String(settings.asrBaseUrl ?? '').trim())
    const discovered = []
    const seenModels = new Set()
    for (const model of Array.isArray(recognitionCatalog?.models) ? recognitionCatalog.models : []) {
      const id = String(model?.id ?? model?.model ?? '').trim()
      if (!id || seenModels.has(id)) continue
      seenModels.add(id)
      discovered.push({ id, kind: String(model?.model_type ?? '').toLowerCase() })
    }
    discovered.sort(
      (a, b) =>
        Number(/asr|whisper|stt|speech/i.test(b.id) || b.kind === 'audio_stt') -
        Number(/asr|whisper|stt|speech/i.test(a.id) || a.kind === 'audio_stt'),
    )
    if (remoteReady && !seenModels.has('')) {
      discovered.unshift({ id: '', kind: 'auto' })
      seenModels.add('')
    }
    if (settings.asrModel && !seenModels.has(settings.asrModel)) {
      discovered.unshift({ id: settings.asrModel, kind: 'configured' })
      seenModels.add(settings.asrModel)
    }
    const localOption = 'local:sensevoice'
    const remoteValue = id => 'remote:' + id
    const selectedRecognition = engine === 'openai-http' ? remoteValue(settings.asrModel ?? '') : localOption
    const status = state.recognition
    const statusText = status
      ? status.ready
        ? t('recognitionReady')
        : status.reason === 'no-vad'
          ? t('reasonNoVadModel')
          : status.reason === 'no-url'
            ? t('reasonNoAsrUrl')
            : t('reasonNoCoreModel')
      : null
    const test = recognitionTest?.result ?? null
    for (const model of test?.ok && Array.isArray(test.models) ? test.models : []) {
      const id = String(model?.id ?? '').trim()
      if (!id || seenModels.has(id)) continue
      discovered.push({ id, kind: String(model?.model_type ?? '').toLowerCase() })
      seenModels.add(id)
    }
    const testing = recognitionTest?.testing === true
    const fieldValue = (id, fallback2) => {
      const node = typeof document !== 'undefined' ? document.getElementById(id) : null
      const value = node && typeof node.value === 'string' ? node.value.trim() : ''
      return value || fallback2
    }
    return h(
      React.Fragment,
      null,
      section(t('engineSection')),
      settingRow(
        t('quickModelLabel'),
        h(
          'select',
          {
            id: 'dshm-asr-model-picker',
            value: selectedRecognition,
            'aria-label': t('quickModelLabel'),
            title: t('quickModelHint'),
            onChange: event => {
              const next = event.target.value
              if (next === localOption) void onPatch({ asrEngine: 'sensevoice' })
              else if (next.startsWith('remote:') && remoteReady)
                void onPatch({ asrEngine: 'openai-http', asrModel: next.slice('remote:'.length) })
            },
            style: { ...field(), width: '100%', maxWidth: 440 },
          },
          h('option', { value: localOption, style: optionStyle }, t('engineLocal')),
          ...(remoteReady || engine === 'openai-http'
            ? (remoteReady ? discovered : [{ id: settings.asrModel ?? '', kind: 'configured' }]).map(model =>
                h(
                  'option',
                  { key: remoteValue(model.id), value: remoteValue(model.id), style: optionStyle },
                  model.id
                    ? model.id +
                        (model.kind &&
                        model.kind !== 'configured' &&
                        model.kind !== 'audio_stt' &&
                        !/asr|whisper|stt|speech/i.test(model.id)
                          ? ` · ${model.kind}`
                          : '')
                    : t('engineModelAuto'),
                ),
              )
            : []),
        ),
        { hint: t('quickModelHint') },
      ),
      statusText
        ? h(
            'div',
            {
              role: 'status',
              style: {
                ...label2(),
                margin: `${space.xs}px 0 ${space.sm}px ${space.xl}px`,
                color: status.ready ? T.success : T.warn,
              },
            },
            t('recognitionStatus', { status: statusText }),
          )
        : null,
      h(
        React.Fragment,
        null,
        h(
          'div',
          { style: { margin: `${space.md}px 0 ${space.xs}px`, fontWeight: 600, color: T.label } },
          t('engineHttp'),
        ),
        h('div', { style: { ...label2(), marginBottom: space.sm } }, t('engineHttpHint')),
        settingRow(
          t('engineBaseUrl'),
          h('input', {
            id: 'dshm-asr-base-url',
            type: 'url',
            defaultValue: settings.asrBaseUrl ?? '',
            placeholder: 'http://127.0.0.1:8000',
            'aria-label': t('engineBaseUrl'),
            spellCheck: false,
            onBlur: event => void onPatch({ asrBaseUrl: event.target.value.trim() }),
            style: { ...field(), width: '100%', color: T.label },
          }),
          { hint: t('engineBaseUrlHint') },
        ),
        settingRow(
          t('engineModel'),
          h('input', {
            key: 'dshm-asr-model-' + (settings.asrModel ?? ''),
            id: 'dshm-asr-model',
            list: 'dshm-asr-model-options',
            type: 'text',
            defaultValue: settings.asrModel ?? '',
            placeholder: t('engineModelPlaceholder'),
            'aria-label': t('engineModel'),
            spellCheck: false,
            onBlur: event => {
              const asrModel = event.target.value.trim()
              void onPatch({ asrModel, ...(asrModel ? { asrEngine: 'openai-http' } : {}) })
            },
            onKeyDown: event => {
              if (event.key !== 'Enter') return
              const node = event.currentTarget
              if (node && typeof node.blur === 'function') node.blur()
            },
            style: { ...field(), width: '100%', color: T.label },
          }),
        ),
        h(
          'datalist',
          { id: 'dshm-asr-model-options' },
          ...discovered.map(model => h('option', { key: model.id, value: model.id })),
        ),
        settingRow(
          t('engineTimeout'),
          numberInput(settings.asrTimeoutSeconds ?? 60, 5, 5, 600, value => void onPatch({ asrTimeoutSeconds: value })),
          { hint: t('engineTimeoutHint') },
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: space.sm, marginBottom: space.xs } },
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              'aria-disabled': testing ? 'true' : undefined,
              onClick: testing
                ? undefined
                : () =>
                    onTestRecognition(
                      fieldValue('dshm-asr-base-url', settings.asrBaseUrl),
                      fieldValue('dshm-asr-model', settings.asrModel),
                    ),
              style: { ...btnSecondary(), ...(testing ? disabledStyle : {}) },
            },
            testing ? t('testing') : t('testConnection'),
          ),
        ),
        test
          ? h(
              'div',
              {
                role: 'status',
                'aria-live': 'polite',
                style: {
                  ...card(),
                  marginTop: space.xs,
                  marginBottom: space.md,
                  fontSize: type.xs,
                  lineHeight: 1.6,
                  borderColor: test.ok ? COLORS.verifiedBorder : COLORS.annotationBorder,
                },
              },
              test.ok
                ? h(
                    React.Fragment,
                    null,
                    h(
                      'div',
                      { style: { color: T.success, fontWeight: 600 } },
                      test.picked
                        ? t('testOk', { ms: test.ms, model: test.picked })
                        : t('testOkNoPick', { ms: test.ms }),
                    ),
                    // The server's catalogue as chips; the one that would be picked is accented.
                    (test.models ?? []).length > 0
                      ? h(
                          'div',
                          { style: { marginTop: space.xs } },
                          h('div', { style: label2() }, t('testModels')),
                          h(
                            'div',
                            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 } },
                            ...test.models.map(model =>
                              h(
                                'span',
                                {
                                  key: model.id,
                                  title: model.model_type || undefined,
                                  'data-picked': model.id === test.picked ? 'true' : undefined,
                                  style: chip(model.id === test.picked ? 'accent' : 'idle'),
                                },
                                model.id,
                              ),
                            ),
                          ),
                        )
                      : null,
                  )
                : h(
                    React.Fragment,
                    null,
                    h('div', { style: { color: T.error, fontWeight: 600 } }, t('testFailed')),
                    // The raw error stays visible: it is what the server actually said.
                    h('div', { style: { ...label2(), ...mono, marginTop: 2, wordBreak: 'break-word' } }, test.error),
                  ),
            )
          : null,
      ),
    )
  }

  function SettingsRecognitionMore({ t, settings, onPatch }) {
    return h(
      React.Fragment,
      null,
      section(t('refineSection')),
      toggleRow(t('refineLabel'), settings.refine === true, value => void onPatch({ refine: value })),
      h('div', { style: { ...label2(), marginLeft: space.xl, marginBottom: space.sm } }, t('refineSettingHint')),
      settingRow(
        t('refineMax'),
        numberInput(settings.refineMaxMinutes ?? 30, 1, 5, 240, value => void onPatch({ refineMaxMinutes: value })),
      ),
      promptField(t, {
        label: t('refinePromptLabel'),
        note: t('refinePromptHint'),
        placeholder: t('refinePromptPlaceholder'),
        value: settings.refinePrompt,
        settingKey: 'refinePrompt',
        onPatch,
      }),
      section(t('advancedGroup')),
      settingRow(
        t('meetingLanguage'),
        h(
          'select',
          {
            value: settings.meetingLanguage || 'auto',
            'aria-label': t('meetingLanguage'),
            onChange: event => void onPatch({ meetingLanguage: event.target.value }),
            style: { ...field(), maxWidth: 220 },
          },
          languageOptions(t('meetingLanguageAuto')),
        ),
      ),
      settingRow(
        t('threadsLabel'),
        numberInput(settings.threads ?? 14, 1, 1, 32, value => void onPatch({ threads: value })),
        { hint: t('threadsHint') },
      ),
    )
  }

  function SettingsModels({ t, settings, state, onPatch, downloadNote, onDownload, modelInstalled }) {
    const progress =
      state.download && state.download.active
        ? state.download.total > 0
          ? Math.round((state.download.received / state.download.total) * 100) + '%'
          : Math.max(0, Math.round(state.download.received / 1024 / 1024)) + ' MB'
        : null
    const offline = state.status === 'offline'
    const canRecut = !state.support || state.support.recut !== false
    const canDiarize = !state.support || state.support.recut !== false
    const httpEngine = state.recognition?.engine === 'openai-http'
    const coreInstalled = httpEngine
      ? state.recognition
        ? state.recognition.reason !== 'no-vad'
        : modelInstalled('core')
      : modelInstalled('core')
    return h(
      React.Fragment,
      null,
      section(t('modelsTitle')),
      modelRow({
        t,
        modelKey: 'core',
        label: t('modelCore'),
        note: httpEngine ? t('modelCoreVadHint') : null,
        size: httpEngine ? '2 MB' : '232 MB',
        installed: coreInstalled,
        offline,
        onDownload,
      }),
      canDiarize
        ? modelRow({
            t,
            modelKey: 'diarization',
            label: t('modelDiarization'),
            size: '34 MB + ONNX Runtime',
            installed: modelInstalled('diarization'),
            offline,
            onDownload,
          })
        : null,
      canRecut
        ? modelRow({
            t,
            modelKey: 'segmentation',
            label: t('modelSegmentation'),
            size: '116 MB',
            installed: modelInstalled('segmentation'),
            offline,
            onDownload,
          })
        : null,
      progress !== null
        ? h(
            'div',
            { style: { ...label2(), ...mono, marginTop: space.sm } },
            `${t('downloading')} ${state.download.label || ''} ${progress}`,
          )
        : null,
      downloadNote
        ? h('div', { role: 'alert', style: { fontSize: type.xs, color: T.error, marginTop: space.xs } }, downloadNote)
        : null,
    )
  }

  function SettingsGeneral({
    t,
    settings,
    state,
    onPatch,
    recognitionTest,
    recognitionCatalog,
    onTestRecognition,
    targets,
    onToggleTarget,
  }) {
    const pickFolder = async key => {
      const host = getHost()
      const picker = host && host.uiWorkspace && host.uiWorkspace.pickDirectory
      if (typeof picker !== 'function') return
      const picked = await picker.call(host.uiWorkspace)
      if (typeof picked === 'string' && picked) void onPatch({ [key]: picked })
    }
    return h(
      React.Fragment,
      null,
      h(SettingsSources, { t, settings, state, onPatch }),
      h(SettingsRecognition, { t, settings, state, onPatch, recognitionTest, recognitionCatalog, onTestRecognition }),
      settingRow(
        t('meetingLanguage'),
        h(
          'select',
          {
            value: settings.meetingLanguage || 'auto',
            'aria-label': t('meetingLanguage'),
            onChange: event => void onPatch({ meetingLanguage: event.target.value }),
            style: { ...field(), maxWidth: 220 },
          },
          languageOptions(t('meetingLanguageAuto')),
        ),
      ),
      h('div', { style: hint() }, t('meetingLanguageHint')),
      section(t('minutesSection')),
      toggleRow(t('autoMinutes'), settings.autoMinutes !== false, value => void onPatch({ autoMinutes: value }), {
        margin: `${space.sm}px 0`,
      }),
      state.llmRoutes && state.llmRoutes.length > 0
        ? settingRow(
            t('minutesModel'),
            modelSelect({
              t,
              value: settings.minutesModel || 'auto',
              settingKey: 'minutesModel',
              routes: state.llmRoutes,
              onPatch,
            }),
          )
        : null,
      section(t('translateSection')),
      toggleRow(
        t('translateEnabled'),
        targets.length > 0,
        value => {
          void onPatch({ translateTo: value ? nextTranslationTargets(settings, state) : [] })
        },
        { margin: `${space.sm}px 0` },
      ),
      h('div', { style: { ...label2(), marginBottom: space.sm } }, t('translateToggleHint')),
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', margin: `${space.sm}px 0` } },
        ...LANGS.map(lang => {
          const on = targets.includes(lang.code)
          return h(
            'button',
            {
              key: lang.code,
              type: 'button',
              'aria-pressed': on ? 'true' : 'false',
              onClick: () => onToggleTarget(lang.code),
              className: 'dshm-btn',
              style: {
                ...chip(on ? 'accent' : 'idle'),
                cursor: 'pointer',
                font: 'inherit',
                height: 24,
                padding: '0 10px',
              },
            },
            lang.name,
          )
        }),
      ),
      section(t('folderSection')),
      settingRow(
        t('meetingsDirLabel'),
        h(
          'div',
          { style: { display: 'flex', gap: space.xs, alignItems: 'center', flex: 1, minWidth: 0 } },
          h('input', {
            type: 'text',
            defaultValue: settings.meetingsDir || '',
            placeholder: t('meetingsDirPlaceholder'),
            'aria-label': t('meetingsDirLabel'),
            spellCheck: false,
            onBlur: event => {
              const value = event.target.value.trim()
              if (value !== (settings.meetingsDir || '')) void onPatch({ meetingsDir: value })
            },
            style: { ...field(), flex: 1, minWidth: 0 },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: btnSecondary(),
              onClick: () => void pickFolder('meetingsDir'),
            },
            t('pickDirectory'),
          ),
        ),
      ),
      h('div', { style: hint() }, t('meetingsDirHint')),
      settingRow(
        t('minutesDirLabel'),
        h(
          'div',
          { style: { display: 'flex', gap: space.xs, alignItems: 'center', flex: 1, minWidth: 0 } },
          h('input', {
            type: 'text',
            defaultValue: settings.minutesDir || '',
            placeholder: t('minutesDirPlaceholder'),
            'aria-label': t('minutesDirLabel'),
            spellCheck: false,
            onBlur: event => {
              const value = event.target.value.trim()
              if (value !== (settings.minutesDir || '')) void onPatch({ minutesDir: value })
            },
            style: { ...field(), flex: 1, minWidth: 0 },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              style: btnSecondary(),
              onClick: () => void pickFolder('minutesDir'),
            },
            t('pickDirectory'),
          ),
        ),
      ),
      h('div', { style: hint() }, t('minutesDirHint')),
      toggleRow(
        t('autoClassifyLabel'),
        settings.autoClassify !== false,
        value => void onPatch({ autoClassify: value }),
        {
          margin: `${space.sm}px 0 0`,
        },
      ),
      h('div', { style: hint() }, t('autoClassifyHint')),
    )
  }

  function SettingsMinutes({ t, settings, state, onPatch }) {
    return h(
      React.Fragment,
      null,
      toggleRow(t('autoMinutes'), settings.autoMinutes !== false, value => void onPatch({ autoMinutes: value }), {
        margin: `${space.sm}px 0 ${space.md}px`,
      }),
      settingRow(
        t('minutesLanguage'),
        h(
          'select',
          {
            value: settings.minutesLanguage || 'auto',
            'aria-label': t('minutesLanguage'),
            onChange: event => void onPatch({ minutesLanguage: event.target.value }),
            style: { ...field(), maxWidth: 220 },
          },
          languageOptions(t('autoLanguage')),
        ),
      ),
      state.llmRoutes && state.llmRoutes.length > 0
        ? h(
            React.Fragment,
            null,
            settingRow(
              t('minutesModel'),
              modelSelect({
                t,
                value: settings.minutesModel || 'auto',
                settingKey: 'minutesModel',
                routes: state.llmRoutes,
                onPatch,
              }),
            ),
            effortRow({
              t,
              label: t('minutesEffort'),
              hint: t('minutesEffortHint'),
              settingKey: 'minutesEffort',
              value: settings.minutesEffort || 'auto',
              onPatch,
            }),
          )
        : null,
      promptField(t, {
        label: t('minutesPromptLabel'),
        note: t('minutesPromptHint'),
        placeholder: t('minutesPromptPlaceholder'),
        value: settings.minutesPrompt,
        settingKey: 'minutesPrompt',
        onPatch,
        rows: 8,
      }),
    )
  }

  function SettingsAi({ t, settings, state, onPatch }) {
    const routes = state.llmRoutes && state.llmRoutes.length > 0
    return h(
      React.Fragment,
      null,
      toggleRow(t('aiCorrectLabel'), settings.aiCorrect === true, value => void onPatch({ aiCorrect: value }), {
        margin: `${space.sm}px 0 ${space.xs}px`,
      }),
      h('div', { style: { ...label2(), marginLeft: space.xl, marginBottom: space.md } }, t('aiCorrectHint')),
      routes
        ? h(
            React.Fragment,
            null,
            settingRow(
              t('aiCorrectModel'),
              modelSelect({
                t,
                value: settings.aiCorrectModel || 'auto',
                settingKey: 'aiCorrectModel',
                routes: state.llmRoutes,
                onPatch,
              }),
            ),
            effortRow({
              t,
              label: t('aiCorrectEffort'),
              hint: t('aiCorrectEffortHint'),
              settingKey: 'aiCorrectEffort',
              value: settings.aiCorrectEffort || 'off',
              onPatch,
            }),
          )
        : null,
      promptField(t, {
        label: t('aiCorrectPromptLabel'),
        note: t('aiCorrectPromptHint'),
        placeholder: t('aiCorrectPromptPlaceholder'),
        value: settings.aiCorrectPrompt,
        settingKey: 'aiCorrectPrompt',
        onPatch,
        rows: 8,
      }),
    )
  }

  function SettingsTranslate({ t, settings, state, targets, onToggleTarget, onPatch }) {
    return h(
      React.Fragment,
      null,
      section(t('translateTargets')),
      toggleRow(
        t('translateEnabled'),
        targets.length > 0,
        value => {
          void onPatch({ translateTo: value ? nextTranslationTargets(settings, state) : [] })
        },
        { margin: `${space.sm}px 0` },
      ),
      h('div', { style: { ...label2(), marginBottom: space.sm } }, t('translateToggleHint')),
      h(
        'div',
        { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: space.sm } },
        ...LANGS.map(lang => {
          const on = targets.includes(lang.code)
          return h(
            'button',
            {
              key: lang.code,
              type: 'button',
              'aria-pressed': on ? 'true' : 'false',
              onClick: () => onToggleTarget(lang.code),
              className: 'dshm-btn',
              style: {
                ...chip(on ? 'accent' : 'idle'),
                cursor: 'pointer',
                font: 'inherit',
                height: 24,
                padding: '0 10px',
              },
            },
            lang.name,
          )
        }),
      ),
      state.llmRoutes && state.llmRoutes.length > 0
        ? h(
            React.Fragment,
            null,
            section(t('tabTranslate')),
            settingRow(
              t('translateModel'),
              modelSelect({
                t,
                value: settings.translateModel || 'auto',
                settingKey: 'translateModel',
                routes: state.llmRoutes,
                onPatch,
              }),
            ),
            effortRow({
              t,
              label: t('translateEffort'),
              hint: t('translateEffortHint'),
              settingKey: 'translateEffort',
              value: settings.translateEffort || 'off',
              onPatch,
            }),
            contextRow({
              t,
              label: t('translateContext'),
              hint: t('translateContextHint'),
              settingKey: 'translateContext',
              value: settings.translateContext ?? 2,
              onPatch,
            }),
            // A language added here is not backfilled: the lines spoken
            // before it existed are left to the retranslation button.
            section(t('retranslate')),
            h('div', { style: { ...label2(), marginBottom: space.sm } }, t('retranslateHint')),
            settingRow(
              t('retranslateModel'),
              modelSelect({
                t,
                value: settings.retranslateModel || 'auto',
                settingKey: 'retranslateModel',
                routes: state.llmRoutes,
                onPatch,
              }),
            ),
            effortRow({
              t,
              label: t('retranslateEffort'),
              hint: t('retranslateEffortHint'),
              settingKey: 'retranslateEffort',
              value: settings.retranslateEffort || 'auto',
              onPatch,
            }),
            settingRow(
              t('retranslateBudget'),
              numberInput(
                settings.retranslateBudget ?? 8000,
                500,
                500,
                32000,
                value => void onPatch({ retranslateBudget: value }),
              ),
              { hint: t('retranslateBudgetHint') },
            ),
          )
        : null,
    )
  }

  function SettingsOverlay({ t, settings, onPatch }) {
    return h(
      React.Fragment,
      null,
      toggleRow(
        t('overlayEnabledLabel'),
        settings.overlayEnabled !== false,
        value => void onPatch({ overlayEnabled: value }),
      ),
      h('div', { style: { ...label2(), marginLeft: space.xl, marginBottom: space.md } }, t('overlayEnabledHint')),
      settingRow(
        t('overlayScaleLabel'),
        numberInput(settings.overlayScale ?? 1, 0.1, 0.6, 1.5, value => void onPatch({ overlayScale: value })),
      ),
      settingRow(
        t('overlayLinesLabel'),
        numberInput(settings.overlayLines ?? 3, 1, 2, 5, value => void onPatch({ overlayLines: value })),
      ),
      toggleRow(t('overlayDragLabel'), settings.overlayDrag === true, value => void onPatch({ overlayDrag: value })),
      h('div', { style: { ...label2(), marginLeft: space.xl } }, t('overlayHint')),
    )
  }

  function SettingsSources({ t, settings, state, onPatch }) {
    const systemAudioSupported = !state.support || state.support.systemAudio !== false
    const remoteAudio = state.remoteAudio || null
    const remoteStatus = remoteAudio && remoteAudio.status
    let remoteStatusLine = null
    if (remoteStatus && remoteStatus !== 'off' && (settings.remoteMeeting === true || remoteStatus === 'unavailable')) {
      let text
      if (remoteStatus === 'ready') text = t('remoteAudioReady')
      else if (remoteStatus === 'starting') text = t('remoteAudioStarting')
      else if (
        remoteStatus === 'unavailable' &&
        state.support &&
        state.support.platform === 'darwin' &&
        state.support.systemAudio === false
      ) {
        text = t('remoteAudioUnavailable')
      } else if (remoteStatus === 'unavailable') {
        text = t('remoteAudioMissing')
      } else {
        text = t('remoteAudioFailed', { reason: remoteAudio.reason || 'unknown' })
      }
      const color = remoteStatus === 'ready' ? T.success : remoteStatus === 'starting' ? T.warn : T.error
      remoteStatusLine = h('div', { style: { ...label2(), marginLeft: space.xl, marginTop: space.xs, color } }, text)
    }
    const retryRemoteAudio = () => {
      void engineRequest('/system-audio/retry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }).catch(() => {})
    }
    return h(
      React.Fragment,
      null,
      section(t('sourceGroup')),
      toggleRow(t('micSourceLabel'), settings.micEnabled !== false, value => {
        if (!value && settings.remoteMeeting !== true) return
        void onPatch({ micEnabled: value })
      }),
      h('div', { style: { ...label2(), marginLeft: space.xl } }, t('micSourceHint')),
      toggleRow(t('remoteMeetingLabel'), settings.remoteMeeting === true, value => {
        if (!value && settings.micEnabled === false) return
        void onPatch({ remoteMeeting: value })
      }),
      h('div', { style: { ...label2(), marginLeft: space.xl } }, t('remoteMeetingHint')),
      remoteStatusLine,
      remoteStatus &&
        (remoteStatus === 'failed' || remoteStatus === 'unavailable') &&
        systemAudioSupported &&
        settings.remoteMeeting === true
        ? h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: retryRemoteAudio,
              style: { ...btnSecondary(), marginLeft: space.xl, marginTop: space.sm },
            },
            t('remoteAudioRetry'),
          )
        : null,
      h('div', { style: { ...label2(), marginLeft: space.xl, marginTop: space.xs } }, t('sourceAtLeastOne')),
    )
  }

  function SettingsAudio({ t, settings, state, onPatch }) {
    const [devices, setDevices] = React.useState([])
    React.useEffect(() => {
      const media = navigator.mediaDevices
      if (!media || !media.enumerateDevices) return undefined
      let live = true
      const refresh = () => {
        media
          .enumerateDevices()
          .then(list => {
            if (live) setDevices(list.filter(item => item.kind === 'audioinput'))
          })
          .catch(() => {})
      }
      refresh()
      if (media.addEventListener) media.addEventListener('devicechange', refresh)
      return () => {
        live = false
        if (media.removeEventListener) media.removeEventListener('devicechange', refresh)
      }
    }, [])
    const deviceName = (item, index) => item.label || t('micDeviceFallback', { n: index + 1 })
    return h(
      React.Fragment,
      null,
      // Sources live on the general page; this page keeps the device and its processing.
      h('div', { style: hint() }, t('sourcesInGeneral')),
      section(t('audioMic')),
      settingRow(
        t('micDeviceLabel'),
        h(
          'select',
          {
            value: settings.micDeviceId || '',
            'aria-label': t('micDeviceLabel'),
            onChange: event => void onPatch({ micDeviceId: event.target.value }),
            style: { ...field(), maxWidth: 260 },
          },
          h('option', { value: '', style: optionStyle }, t('micDeviceDefault')),
          (devices ?? []).map((item, index) =>
            h(
              'option',
              { key: item.deviceId || String(index), value: item.deviceId, style: optionStyle },
              deviceName(item, index),
            ),
          ),
        ),
        { hint: t('micDeviceHint') },
      ),
      settingRow(
        t('micProcessingLabel'),
        h(
          'select',
          {
            value: settings.micProcessing || 'clean',
            'aria-label': t('micProcessingLabel'),
            onChange: event => void onPatch({ micProcessing: event.target.value }),
            style: { ...field(), maxWidth: 260 },
          },
          h('option', { value: 'clean', style: optionStyle }, t('micProcessingClean')),
          h('option', { value: 'raw', style: optionStyle }, t('micProcessingRaw')),
          h('option', { value: 'call', style: optionStyle }, t('micProcessingCall')),
        ),
        { hint: t('micProcessingHint') },
      ),
    )
  }

  function SettingsSpeakers({
    t,
    settings,
    onPatch,
    nameBook,
    onRemoveName,
    speakerIds,
    speakerNumbers,
    lookupSpeakerName,
    speakerCountText,
    onMergeSpeaker,
    onRememberVoice,
    voiceprintProfiles,
  }) {
    const [voiceprintNotice, setVoiceprintNotice] = React.useState(null)
    const voiceprintTimer = React.useRef(null)
    React.useEffect(
      () => () => {
        if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
      },
      [],
    )
    const rememberVoice = async speaker => {
      const name = lookupSpeakerName(speaker)
      if (!name || !onRememberVoice) return
      if (voiceprintTimer.current) clearTimeout(voiceprintTimer.current)
      const ok = await onRememberVoice(speaker, name)
      setVoiceprintNotice({
        text: t(ok ? 'voiceprintRemembered' : 'voiceprintRememberFailed', { name }),
        tone: ok ? T.success : T.warn,
      })
      voiceprintTimer.current = setTimeout(() => setVoiceprintNotice(null), 4000)
    }
    return h(
      React.Fragment,
      null,
      toggleRow(
        t('voiceprintMatchingLabel'),
        settings.voiceprintMatching === true,
        value => void onPatch({ voiceprintMatching: value }),
      ),
      h(
        'div',
        { style: { ...label2(), marginLeft: space.xl, lineHeight: 1.55, marginBottom: space.md } },
        t('voiceprintMatchingHint'),
      ),
      voiceprintNotice
        ? h(
            'div',
            {
              role: 'status',
              'aria-live': 'polite',
              style: { fontSize: type.sm, color: voiceprintNotice.tone, marginBottom: space.sm },
            },
            voiceprintNotice.text,
          )
        : null,
      section(t('speakerHint')),
      settingRow(
        t('micExpectedSpeakers'),
        numberInput(settings.micExpectedSpeakers ?? 0, 1, 0, 20, value => void onPatch({ micExpectedSpeakers: value })),
      ),
      settingRow(
        t('remoteExpectedSpeakers'),
        numberInput(
          settings.remoteExpectedSpeakers ?? 0,
          1,
          0,
          20,
          value => void onPatch({ remoteExpectedSpeakers: value }),
        ),
        { hint: t('speakerTrackHint') },
      ),
      section(t('tabSpeakers')),
      speakerIds.length === 0
        ? h('span', { style: label2() }, t('speakerEmpty'))
        : speakerIds.map(speaker =>
            h(
              'div',
              {
                key: domKey('sp', speaker),
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: space.sm,
                  padding: `${space.xs}px 0`,
                  fontSize: type.sm,
                  borderBottom: `1px solid ${T.border1}`,
                },
              },
              h(
                'span',
                { style: { minWidth: 120, color: T.label } },
                speakerRefLabel(t, speaker, lookupSpeakerName(speaker), speakerNumbers),
              ),
              h('span', { style: { ...label2(), ...mono } }, speakerCountText(speaker)),
              h('span', { style: { flex: 1 } }),
              lookupSpeakerName(speaker) &&
                hasVoiceprintFor(voiceprintProfiles, lookupSpeakerName(speaker), parseSpeakerRef(speaker).source)
                ? h(
                    'span',
                    { title: t('voiceprintSavedHint'), style: { ...label2(), color: T.success } },
                    t('voiceprintSaved'),
                  )
                : null,
              lookupSpeakerName(speaker)
                ? actionButton(t('rememberVoiceprint'), () => void rememberVoice(speaker), {
                    key: domKey('rememberVoice', speaker),
                    size: 'small',
                    title: t('rememberVoiceprintHint'),
                  })
                : null,
              speakerIds.filter(other => parseSpeakerRef(other).source === parseSpeakerRef(speaker).source).length > 1
                ? h(
                    'select',
                    {
                      value: '',
                      'aria-label': t('speakerMerge', {
                        name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker), speakerNumbers),
                      }),
                      onChange: event => {
                        if (event.target.value) void onMergeSpeaker(speaker, event.target.value)
                      },
                      style: { ...field(), height: 24, fontSize: type.xs, maxWidth: 160 },
                    },
                    h(
                      'option',
                      { value: '', style: optionStyle },
                      t('speakerMerge', {
                        name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker), speakerNumbers),
                      }),
                    ),
                    speakerIds
                      .filter(
                        other => other !== speaker && parseSpeakerRef(other).source === parseSpeakerRef(speaker).source,
                      )
                      .map(other =>
                        h(
                          'option',
                          { key: other, value: other, style: optionStyle },
                          speakerRefLabel(t, other, lookupSpeakerName(other), speakerNumbers),
                        ),
                      ),
                  )
                : null,
            ),
          ),
      section(t('nameBook')),
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
        nameBook.length === 0
          ? h('span', { style: label2() }, t('nameBookEmpty'))
          : nameBook.map(name =>
              h(
                'span',
                { key: name, style: { ...chipRemovable(), maxWidth: '100%' } },
                h('span', { style: chipName() }, name),
                h(
                  'button',
                  {
                    type: 'button',
                    title: t('removeName'),
                    'aria-label': `${t('removeName')} ${name}`,
                    onClick: () => void onRemoveName(name),
                    style: {
                      border: 'none',
                      background: 'transparent',
                      color: 'inherit',
                      cursor: 'pointer',
                      fontSize: 13,
                      lineHeight: 1,
                      padding: 0,
                      opacity: 0.7,
                    },
                  },
                  '×',
                ),
              ),
            ),
      ),
    )
  }

  return { SettingsDialog }
}
