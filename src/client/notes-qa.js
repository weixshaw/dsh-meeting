/**
 * Live notes and Ask AI during a meeting, including pasted images.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import { btnPrimary, btnSecondary, disabledStyle, field, hint, label2, mono, radius, space, T, type } from './design.js'
import {
  insertAtSelection,
  noteImageEntries,
  PASTE_IMAGE_TYPES,
  timestampedImageMarkdown,
  timestampedNote,
} from './notes-images.js'

/** @param {{HTTP_ORIGIN, React, getEngineToken, h, postJson}} deps */
export function createNotesQa({ HTTP_ORIGIN, React, getEngineToken, h, postJson }) {
  const readImageFile = file =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('cannot read image'))
      reader.readAsDataURL(file)
    })

  function NotesQaPane({ t, notes, qa, meetingId = null, onSaveNotes, onAsk, getTime = () => 0 }) {
    const [saveState, setSaveState] = React.useState('')
    const [draft, setDraft] = React.useState(null)
    const value = typeof draft === 'string' ? draft : (notes ?? '')
    const areaRef = React.useRef(null)
    const [token, setToken] = React.useState('')
    const [question, setQuestion] = React.useState(null)
    const questionText = typeof question === 'string' ? question : ''
    const timer = React.useRef(null)
    const latest = React.useRef(notes ?? '')
    const saveRef = React.useRef(onSaveNotes)
    saveRef.current = onSaveNotes
    React.useEffect(() => {
      latest.current = notes ?? ''
    }, [notes])
    React.useEffect(
      () => () => {
        if (timer.current) {
          clearTimeout(timer.current)
          timer.current = null
          void saveRef.current(latest.current)
        }
      },
      [],
    )
    const commit = value2 => {
      timer.current = null
      setSaveState('saving')
      void Promise.resolve(onSaveNotes(value2)).then(ok => setSaveState(ok ? 'saved' : 'failed'))
    }
    React.useEffect(() => {
      let live = true
      void getEngineToken()
        .then(next => {
          if (live) setToken(next || '')
        })
        .catch(() => {})
      return () => {
        live = false
      }
    }, [])
    const change = event => {
      latest.current = event.target.value
      setDraft(event.target.value)
      setSaveState('')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => commit(latest.current), 900)
    }
    const blur = () => {
      if (!timer.current) return
      clearTimeout(timer.current)
      commit(latest.current)
    }
    const insertText = snippet => {
      const area = areaRef.current
      const current = latest.current ?? ''
      const start = area && typeof area.selectionStart === 'number' ? area.selectionStart : current.length
      const end = area && typeof area.selectionEnd === 'number' ? area.selectionEnd : current.length
      const next = insertAtSelection(current, snippet, start, end)
      latest.current = next
      setDraft(next)
      setSaveState('')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => commit(latest.current), 900)
    }
    const addNote = () => {
      const pending = String(areaRef.noteDraft ?? '').trim()
      const entry = timestampedNote(pending, getTime())
      if (!entry) return
      insertText(entry)
      areaRef.noteDraft = ''
      const composer = typeof document !== 'undefined' ? document.getElementById('dshm-note-composer') : null
      if (composer) composer.value = ''
    }
    const pasteImages = async (files, seconds = getTime()) => {
      for (const file of files) {
        try {
          const data = await readImageFile(file)
          const result = await postJson('/notes/image', {
            ...(meetingId ? { id: meetingId } : {}),
            mime: file.type,
            data,
          })
          const name = result.ok ? result.data?.name : null
          if (typeof name !== 'string' || !name) {
            setSaveState('failed')
            continue
          }
          insertText(timestampedImageMarkdown(name, seconds))
        } catch {
          setSaveState('failed')
        }
      }
    }
    const paste = event => {
      const clipboard = event.clipboardData
      if (!clipboard) return
      const files = []
      for (const item of Array.from(clipboard.items || [])) {
        if (typeof item.type === 'string' && PASTE_IMAGE_TYPES.includes(item.type)) {
          const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
          if (file) files.push(file)
        }
      }
      if (files.length === 0 && clipboard.files) {
        for (const file of Array.from(clipboard.files)) {
          if (file && PASTE_IMAGE_TYPES.includes(file.type)) files.push(file)
        }
      }
      if (files.length === 0) return
      if (typeof event.preventDefault === 'function') event.preventDefault()
      if (event.currentTarget?.id === 'dshm-note-composer' && areaRef.current) {
        const end = String(latest.current ?? '').length
        areaRef.current.selectionStart = end
        areaRef.current.selectionEnd = end
      }
      void pasteImages(files, getTime())
    }
    const imageEntries = noteImageEntries(value)
    const imageUrl = name =>
      `${HTTP_ORIGIN}/notes/image?name=${encodeURIComponent(name)}` +
      (meetingId ? `&meeting=${encodeURIComponent(meetingId)}` : '') +
      `&token=${encodeURIComponent(token)}`
    const send = () => {
      const text = questionText.trim()
      if (!text) return
      setQuestion('')
      void onAsk(text)
    }
    const items = Array.isArray(qa) ? qa : []
    return h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 } },
      h(
        'div',
        {
          style: { padding: `${space.sm}px ${space.lg}px`, fontSize: type.sm, fontWeight: 600, color: T.label },
        },
        t('myNotes'),
      ),
      h(
        'div',
        {
          role: 'group',
          'aria-label': t('noteComposerLabel'),
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: space.xs,
            margin: `0 ${space.lg}px ${space.sm}px`,
            minWidth: 0,
          },
        },
        h('input', {
          id: 'dshm-note-composer',
          type: 'text',
          placeholder: t('noteComposerPlaceholder'),
          'aria-label': t('noteComposerLabel'),
          onChange: event => {
            areaRef.noteDraft = event.target.value
          },
          onPaste: paste,
          onKeyDown: event => {
            if (event.nativeEvent && event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              addNote()
            }
          },
          style: { ...field(), flex: 1, minWidth: 0 },
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'dshm-btn',
            onClick: addNote,
            style: { ...btnSecondary(), flexShrink: 0 },
          },
          t('noteAdd'),
        ),
      ),
      h('textarea', {
        value,
        ref: areaRef,
        placeholder: t('notesPlaceholder'),
        'aria-label': t('myNotes'),
        onChange: change,
        onBlur: blur,
        onPaste: paste,
        style: {
          ...field(),
          margin: `0 ${space.lg}px`,
          minHeight: 90,
          flex: '0 0 auto',
          resize: 'vertical',
          fontFamily: 'inherit',
          lineHeight: 1.6,
        },
      }),
      h(
        'div',
        { style: { ...label2(), padding: `${space.xs}px ${space.lg}px`, minHeight: 18 } },
        saveState === 'saving'
          ? t('saving')
          : saveState === 'saved'
            ? t('notesSaved')
            : saveState === 'failed'
              ? t('notesSaveFailed')
              : t('notesHint'),
      ),
      imageEntries.length > 0
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'flex-start',
                gap: space.sm,
                padding: `0 ${space.lg}px ${space.sm}px`,
              },
            },
            ...imageEntries.map(entry =>
              token
                ? h(
                    'figure',
                    {
                      key: entry.name,
                      style: { margin: 0, maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: 3 },
                    },
                    h(
                      'a',
                      {
                        href: imageUrl(entry.name),
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        style: { display: 'block', maxWidth: '100%' },
                      },
                      h('img', {
                        src: imageUrl(entry.name),
                        alt: t('noteImage'),
                        style: {
                          maxWidth: '100%',
                          maxHeight: 180,
                          borderRadius: radius.sm,
                          border: `1px solid ${T.border1}`,
                          display: 'block',
                        },
                      }),
                    ),
                    entry.time
                      ? h(
                          'figcaption',
                          { style: { ...label2(), ...mono, color: T.label2 } },
                          t('noteImageAt', { time: entry.time }),
                        )
                      : null,
                  )
                : null,
            ),
          )
        : null,
      h(
        'div',
        {
          style: {
            borderTop: `1px solid ${T.border1}`,
            margin: `${space.xs}px 0 0`,
            padding: `${space.sm}px ${space.lg}px 0`,
            fontSize: type.sm,
            fontWeight: 600,
            color: T.label,
          },
        },
        t('askAi'),
      ),
      h(
        'div',
        { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: `${space.xs}px ${space.lg}px` } },
        items.length === 0
          ? h('div', { style: hint() }, t('askHint'))
          : items.map(item =>
              h(
                'div',
                { key: item.qid, style: { marginBottom: space.sm, fontSize: type.sm, lineHeight: 1.6 } },
                h('div', { style: { fontWeight: 600, color: T.label } }, `Q  ${item.q}`),
                item.pending
                  ? h('div', { style: { ...label2(), marginTop: 2 } }, t('askPending'))
                  : item.error
                    ? h('div', { style: { color: T.error, marginTop: 2 } }, t('askFailed', { reason: item.error }))
                    : h('div', { style: { color: T.label, marginTop: 2, whiteSpace: 'pre-wrap' } }, item.a),
              ),
            ),
      ),
      h(
        'div',
        {
          style: {
            display: 'flex',
            gap: space.xs,
            padding: `${space.xs}px ${space.lg}px ${space.sm}px`,
            borderTop: `1px solid ${T.border1}`,
          },
        },
        h('input', {
          type: 'text',
          value: questionText,
          placeholder: t('askPlaceholder'),
          'aria-label': t('askAi'),
          onChange: event => setQuestion(event.target.value),
          onKeyDown: event => {
            if (event.nativeEvent && event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              send()
            }
          },
          style: { ...field(), flex: 1, minWidth: 0 },
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'dshm-btn',
            onClick: send,
            disabled: !questionText.trim(),
            style: { ...btnPrimary(), ...(questionText.trim() ? {} : disabledStyle) },
          },
          t('askSend'),
        ),
      ),
    )
  }

  return { NotesQaPane }
}
