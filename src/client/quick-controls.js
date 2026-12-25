/**
 * Quick, always-visible meeting controls: source, recognizer, caption overlay
 * and one short disclosure with the device and model choices used most often.
 *
 * This module is deliberately hook-free. The page's offline renderer invokes
 * view components inline, so local hooks here would disturb its hook order.
 * The disclosure is a native details element, and microphone inputs are
 * enumerated lazily when it opens: enumerateDevices does not prompt for
 * permission, and nothing here calls getUserMedia.
 */

import { translationTargets, nextTranslationTargets } from './translation-toggle.js'

/** The backend's own rule for a usable external recognizer address. */
const isHttpAddress = value => /^https?:\/\//i.test(String(value ?? '').trim())

export function createQuickControls({ React, h, design, modelSelect }) {
  const { T, COLORS, type, space, radius, optionStyle, field, chip, label2, textButton, disabledStyle } = design

  /** Audio inputs listed during this page's lifetime; never fetched during render. */
  let inputDevices = []
  let devicesPending = null

  const fillDeviceOptions = (node, t, savedId) => {
    if (!node || typeof node.replaceChildren !== 'function') return
    const doc = node.ownerDocument
    if (!doc || typeof doc.createElement !== 'function') return
    const selected = node.value || savedId || ''
    const seen = new Set([''])
    const options = []
    const add = (value, label) => {
      const option = doc.createElement('option')
      option.value = value
      option.textContent = label
      if (option.style) Object.assign(option.style, optionStyle)
      options.push(option)
      seen.add(value)
    }
    add('', t('micDeviceDefault'))
    inputDevices.forEach((item, index) => {
      const id = String(item.deviceId ?? '')
      if (!id || seen.has(id)) return
      add(id, item.label || t('micDeviceFallback', { n: index + 1 }))
    })
    // A saved id can be absent until permission exposes labels or the device
    // comes back; keep it selectable rather than silently snapping to default.
    if (selected && !seen.has(selected)) add(selected, t('quickMicSaved'))
    node.replaceChildren(...options)
    node.value = selected
  }

  const refreshDevices = (node, t, savedId) => {
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : null
    if (!media || typeof media.enumerateDevices !== 'function') return
    if (!devicesPending) {
      const pending = Promise.resolve()
        .then(() => media.enumerateDevices())
        .then(list => {
          inputDevices = (Array.isArray(list) ? list : []).filter(item => item && item.kind === 'audioinput')
        })
        .catch(() => {
          inputDevices = []
        })
        .finally(() => {
          if (devicesPending === pending) devicesPending = null
        })
      devicesPending = pending
    }
    void devicesPending
      .then(() => {
        const select =
          node && typeof node.querySelector === 'function'
            ? node.querySelector('[data-dshm-quick-mic-device="true"]')
            : null
        if (select) fillDeviceOptions(select, t, savedId)
      })
      .catch(() => {})
  }

  function QuickControls({ t, settings, state, routes, onPatch, onOpenSettings, recording, recognitionModels = [] }) {
    const locked = recording === true || state?.status === 'recording'
    const patch = value => {
      if (typeof onPatch === 'function') void onPatch(value)
    }
    // Follow the saved settings, with /state as the fallback before /settings
    // answers. At least one source stays on in both representations.
    const micOn = typeof settings?.micEnabled === 'boolean' ? settings.micEnabled : state?.micEnabled !== false
    const remoteOn =
      typeof settings?.remoteMeeting === 'boolean' ? settings.remoteMeeting : state?.remoteMeeting === true
    const overlayOn = settings?.overlayEnabled !== false
    const engine = settings?.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice'
    const externalReady = isHttpAddress(settings?.asrBaseUrl)
    const modelRoutes = Array.isArray(routes) ? routes : Array.isArray(state?.llmRoutes) ? state.llmRoutes : []
    const micDeviceId = String(settings?.micDeviceId ?? '')
    const asrModel = String(settings?.asrModel ?? '')

    const sourceOptions = [
      {
        key: 'mic',
        label: t('quickSourceMic'),
        active: micOn && !remoteOn,
        next: { micEnabled: true, remoteMeeting: false },
      },
      {
        key: 'system',
        label: t('quickSourceSystem'),
        active: !micOn && remoteOn,
        next: { micEnabled: false, remoteMeeting: true },
      },
      {
        key: 'both',
        label: t('quickSourceBoth'),
        active: micOn && remoteOn,
        next: { micEnabled: true, remoteMeeting: true },
      },
    ]

    const sourceButton = option =>
      h(
        'button',
        {
          key: 'quick-source-' + option.key,
          type: 'button',
          className: 'dshm-btn',
          'aria-pressed': option.active ? 'true' : 'false',
          disabled: locked,
          title: locked ? t('quickRecordingLocked') : undefined,
          onClick: () => {
            if (locked || option.active) return
            patch(option.next)
          },
          style: {
            ...chip(option.active ? 'accent' : 'idle'),
            cursor: locked ? 'not-allowed' : 'pointer',
            font: 'inherit',
            fontSize: type.xs,
            height: 26,
            padding: '0 10px',
            flexShrink: 0,
            ...(locked ? disabledStyle : {}),
          },
        },
        option.label,
      )

    const discovered = []
    const seenModels = new Set()
    for (const item of Array.isArray(recognitionModels) ? recognitionModels : []) {
      const id = String(item?.id ?? item?.model ?? '').trim()
      if (!id || seenModels.has(id)) continue
      seenModels.add(id)
      const kind = String(item?.model_type ?? '').toLowerCase()
      const speech = kind === 'audio_stt' || /asr|whisper|stt|speech/i.test(id)
      discovered.push({ id, kind, speech })
    }
    // Keep speech models first, but let the user choose any model the service lists.
    discovered.sort((left, right) => Number(right.speech) - Number(left.speech))
    const localValue = 'local:sensevoice'
    const modelValue = id => 'remote:' + id
    const selectedModel = engine === 'openai-http' ? modelValue(asrModel) : localValue
    if (externalReady && !seenModels.has('')) {
      discovered.unshift({ id: '', kind: 'auto', speech: true })
      seenModels.add('')
    }
    if (engine === 'openai-http' && externalReady && !seenModels.has(asrModel)) {
      discovered.unshift({ id: asrModel, kind: asrModel ? 'configured' : 'auto', speech: true })
      seenModels.add(asrModel)
    }
    const externalOptions = externalReady
      ? discovered
      : engine === 'openai-http'
        ? [{ id: asrModel, kind: asrModel ? 'configured' : 'auto', speech: true }]
        : []
    const modelOptions = [
      h('option', { key: localValue, value: localValue, style: optionStyle }, t('engineLocal')),
      ...externalOptions.map(model =>
        h(
          'option',
          {
            key: modelValue(model.id),
            value: modelValue(model.id),
            disabled: !externalReady,
            style: optionStyle,
          },
          model.id
            ? model.kind === 'configured' || model.kind === 'auto'
              ? model.id
              : model.speech
                ? model.id
                : `${model.id} · ${model.kind || 'model'}`
            : t('engineModelAuto'),
        ),
      ),
      h(
        'option',
        { key: 'configure-remote', value: 'configure-remote', style: optionStyle },
        t('quickConfigureRemote'),
      ),
    ]
    const recognitionSelect = h(
      'select',
      {
        value: selectedModel,
        'aria-label': t('quickModelLabel'),
        title: locked ? t('quickRecordingLocked') : t('quickModelHint'),
        disabled: locked,
        onChange: event => {
          const next = event.target.value
          if (locked || next === selectedModel) return
          if (next === 'configure-remote') {
            if (typeof onOpenSettings === 'function') onOpenSettings()
            return
          }
          if (next === localValue) {
            patch({ asrEngine: 'sensevoice' })
            return
          }
          if (next.startsWith('remote:') && externalReady) {
            patch({ asrEngine: 'openai-http', asrModel: next.slice('remote:'.length) })
          }
        },
        style: {
          ...field(),
          height: 26,
          fontSize: type.xs,
          padding: '0 6px',
          flex: '0 1 auto',
          minWidth: 0,
          maxWidth: 240,
          ...(locked ? disabledStyle : {}),
        },
      },
      ...modelOptions,
    )

    const translateTargets = translationTargets(settings)
    const translateOn = translateTargets.length > 0
    const translationToggle = h(
      'label',
      {
        title: t('translateToggleHint'),
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          flexShrink: 0,
          fontSize: type.xs,
          color: translateOn ? T.label : T.label2,
          lineHeight: 1.5,
          whiteSpace: 'nowrap',
          cursor: 'pointer',
        },
      },
      h('input', {
        type: 'checkbox',
        'aria-label': t('translateEnabled'),
        checked: translateOn,
        onChange: () => patch({ translateTo: nextTranslationTargets(settings, state) }),
        style: { margin: 0, accentColor: T.brand },
      }),
      t('translateToggle'),
    )

    const liveTranslate =
      modelRoutes.length > 0
        ? h(
            'label',
            {
              title: t('liveTranslateHint'),
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                flex: '0 1 auto',
                minWidth: 0,
                maxWidth: '100%',
                fontSize: type.xs,
                color: T.label2,
                whiteSpace: 'nowrap',
              },
            },
            t('liveTranslateModel'),
            modelSelect({
              t,
              value: settings?.translateModel || 'auto',
              settingKey: 'translateModel',
              routes: modelRoutes,
              onPatch: patch,
              compact: true,
              label: t('liveTranslateModel'),
              hint: t('liveTranslateHint'),
            }),
          )
        : null

    const overlayToggle = h(
      'label',
      {
        title: t('overlayEnabledHint'),
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          flexShrink: 0,
          fontSize: type.xs,
          color: T.label2,
          lineHeight: 1.5,
          whiteSpace: 'nowrap',
          cursor: 'pointer',
        },
      },
      h('input', {
        type: 'checkbox',
        'aria-label': t('quickOverlay'),
        checked: overlayOn,
        onChange: event => patch({ overlayEnabled: event.target.checked }),
        style: { margin: 0, accentColor: T.brand },
      }),
      t('quickOverlay'),
    )

    const micDeviceSelect = h('select', {
      'data-dshm-quick-mic-device': 'true',
      value: micDeviceId,
      'aria-label': t('micDeviceLabel'),
      title: locked ? t('quickRecordingLocked') : t('micDeviceHint'),
      disabled: locked,
      onChange: event => {
        if (locked) return
        patch({ micDeviceId: event.target.value })
      },
      ref: node => {
        if (node) fillDeviceOptions(node, t, micDeviceId)
      },
      style: {
        ...field(),
        width: '100%',
        maxWidth: 260,
        ...(locked ? disabledStyle : {}),
      },
    })

    const fieldBox = (key, label, control, hint) =>
      h(
        'label',
        {
          key,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            flex: '1 1 170px',
            minWidth: 0,
            fontSize: type.xs,
            color: T.label2,
          },
        },
        h('span', { style: { lineHeight: 1.5 } }, label),
        control,
        hint ? h('span', { style: { ...label2(), overflowWrap: 'anywhere' } }, hint) : null,
      )

    const modelField = (key, label) =>
      fieldBox(
        'quick-field-' + key,
        label,
        modelSelect({
          t,
          value: settings?.[key] || 'auto',
          settingKey: key,
          routes: modelRoutes,
          onPatch: patch,
        }),
      )

    const morePanel = h(
      'div',
      {
        key: 'quick-more-panel',
        style: {
          position: 'absolute',
          top: '100%',
          left: space.lg,
          right: space.lg,
          marginTop: space.xs,
          zIndex: 6,
        },
      },
      h(
        'div',
        {
          role: 'group',
          'aria-label': t('quickMore'),
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-start',
            gap: space.sm,
            padding: space.md,
            borderRadius: radius.md,
            border: '1px solid ' + T.border2,
            background: T.bgOverlay,
            color: T.label,
            boxShadow: '0 12px 32px ' + COLORS.overlayShadow,
            minWidth: 0,
            maxWidth: '100%',
            boxSizing: 'border-box',
          },
        },
        fieldBox('quick-field-mic', t('micDeviceLabel'), micDeviceSelect),
        modelRoutes.length > 0
          ? modelField('minutesModel', t('minutesModel'))
          : h('div', { key: 'quick-models-empty', style: { ...label2(), flex: '1 1 100%' } }, t('quickModelsEmpty')),
        h(
          'div',
          { key: 'quick-settings-row', style: { display: 'flex', justifyContent: 'flex-end', flex: '1 1 100%' } },
          h(
            'button',
            {
              type: 'button',
              className: 'dshm-btn',
              onClick: () => {
                if (typeof onOpenSettings === 'function') onOpenSettings()
              },
              style: { ...textButton(), cursor: 'pointer' },
            },
            t('openSettings'),
          ),
        ),
      ),
    )

    return h(
      'div',
      {
        style: {
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: space.sm,
          minWidth: 0,
          padding: space.sm + 'px ' + space.lg + 'px',
          borderBottom: '1px solid ' + T.border1,
          background: T.bgBase,
        },
      },
      h(
        'div',
        {
          role: 'group',
          'aria-label': t('sourceGroup'),
          title: locked ? t('quickRecordingLocked') : undefined,
          style: { display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 },
        },
        h('span', { style: { ...label2(), whiteSpace: 'nowrap' } }, t('sourceGroup')),
        ...sourceOptions.map(sourceButton),
      ),
      h(
        'label',
        {
          title: locked ? t('quickRecordingLocked') : undefined,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flex: '0 1 auto',
            minWidth: 0,
            maxWidth: '100%',
            fontSize: type.xs,
            color: T.label2,
            whiteSpace: 'nowrap',
          },
        },
        t('quickModelLabel'),
        recognitionSelect,
      ),
      translationToggle,
      liveTranslate,
      overlayToggle,
      h(
        'details',
        {
          key: 'quick-more-details',
          onToggle: event => {
            const node = event.currentTarget
            if (!node || node.open !== true) return
            refreshDevices(node, t, micDeviceId)
          },
          style: { position: 'static', marginLeft: 'auto', flexShrink: 0, minWidth: 0 },
        },
        h(
          'summary',
          {
            style: {
              ...textButton(),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: 26,
              padding: '0 6px',
              cursor: 'pointer',
              font: 'inherit',
              fontSize: type.xs,
              listStyle: 'none',
              color: T.label2,
              whiteSpace: 'nowrap',
              userSelect: 'none',
            },
          },
          t('quickMore'),
          h('span', { 'aria-hidden': true, style: { fontSize: 10, lineHeight: 1 } }, '▾'),
        ),
        morePanel,
      ),
    )
  }

  return QuickControls
}
