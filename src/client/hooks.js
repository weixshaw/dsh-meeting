/**
 * The page's behaviour: one hook per concern (settings, the meeting library,
 * minutes, speakers, jobs, playback, import), all built on the engine transport
 * and the notice board.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import { noticeExpired, noticeSignature, noticeTtl } from './notice-policy.js'
import { initialClientSettings } from './initial-settings.js'
import { reasonText, statusReason } from './reasons.js'
import { facetsOf, hasLibraryFilter, parseTags } from './metadata.js'
import { PAGE_CLASS } from './design.js'
import { parseSpeakerRef, sourceOfCaption, speakerKeyOf } from './speakers.js'
import { captionAtTime, createPlayback } from './playback.js'
import { displayText, domKey, fmtTime } from './format.js'

/** @param {{React, WS_ORIGIN, engineRefreshSoon, engineRequest, exportMeeting, getEngineToken, getJson, patchMeetingInfo, postAction, postControl, postJson, scrollOptions, searchMeetings, testRecognition}} deps */
export function createHooks({
  React,
  WS_ORIGIN,
  engineRefreshSoon,
  engineRequest,
  exportMeeting,
  getEngineToken,
  getJson,
  patchMeetingInfo,
  postAction,
  postControl,
  postJson,
  scrollOptions,
  searchMeetings,
  testRecognition,
}) {
  function useNoticeLifecycle(entries, onScreenId) {
    const [hidden, setHidden] = React.useState({})
    const [, tick] = React.useState(0)
    const seen = React.useRef(null)
    const present = React.useRef(null)
    if (!seen.current) seen.current = new Map()
    if (!present.current) present.current = new Set()
    const now = Date.now()
    const visible = []
    const current = new Set()
    let expiring = false
    for (const entry of entries) {
      if (entry.meetingId && entry.meetingId !== onScreenId) continue
      current.add(entry.key)
      const signature = noticeSignature(entry)
      const previous = seen.current.get(entry.key)
      if (!previous || previous.signature !== signature) seen.current.set(entry.key, { signature, at: now })
      const at = seen.current.get(entry.key).at
      if (hidden[entry.key] === signature) continue
      if (noticeExpired(entry, at, now)) continue
      if (noticeTtl(entry) > 0) expiring = true
      visible.push(entry)
    }
    for (const key of present.current) if (!current.has(key)) seen.current.delete(key)
    present.current = current
    React.useEffect(() => {
      if (!expiring) return undefined
      const id = setInterval(() => tick(value => value + 1), 500)
      return () => clearInterval(id)
    }, [expiring])
    const dismiss = React.useCallback(entry => {
      const signature = noticeSignature(entry)
      setHidden(previous => ({ ...previous, [entry.key]: signature }))
    }, [])
    return { notices: visible, dismiss }
  }

  const meetingKeyOf = dir => {
    if (!dir) return null
    const parts = String(dir).split(/[\\/]/).filter(Boolean)
    const last = parts[parts.length - 1]
    return last === 'recut' && parts.length > 1 ? `${parts[parts.length - 2]}/recut` : last
  }

  let noticeSerial = 0

  const eventNotice = (key, text, tone, options = {}) => ({
    key,
    text,
    tone,
    meetingId: options.meetingId ?? null,
    signature: `e${++noticeSerial}`,
    title: options.title,
    actions: options.actions,
    ttl: options.ttl,
  })

  function useImport(t, startMeeting, onError) {
    const [progress, setProgress] = React.useState(null)
    const settled = async () => {
      try {
        const state = await getJson('/state')
        return state && state.status !== 'recording' && !state.diarizing && !state.refining && !state.recutting
      } catch {
        return false
      }
    }
    const streamOne = async file => {
      try {
        const Offline =
          typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext)
        if (!Offline || typeof Offline.prototype.decodeAudioData !== 'function')
          throw new Error('this page cannot decode audio')
        // Decode straight to the recogniser's rate: the browser resamples as it
        // decodes, so the full-length buffer it holds is 16 kHz rather than the
        // file's 44.1 or 48 kHz — for a two-hour stereo file that is gigabytes
        // less at the peak. A mono file at that rate needs no second pass at all;
        // anything wider is mixed down once, and the wide buffer is let go
        // before the first byte is sent.
        let decoded = await new Offline(1, 1, 16000).decodeAudioData(await file.arrayBuffer())
        let samples
        if (decoded.numberOfChannels === 1 && Math.abs(decoded.sampleRate - 16000) < 1) {
          samples = decoded.getChannelData(0)
        } else {
          const mixer = new Offline(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000)
          const source = mixer.createBufferSource()
          source.buffer = decoded
          source.connect(mixer.destination)
          source.start(0)
          samples = (await mixer.startRendering()).getChannelData(0)
        }
        decoded = null
        await startMeeting()
        const token = await getEngineToken()
        const socket = new WebSocket(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
        await new Promise((resolve, reject) => {
          socket.onopen = resolve
          socket.onerror = () => reject(new Error('the engine refused the audio stream'))
        })
        // The engine asks the sender to wait while the recogniser is behind,
        // so a file streamed faster than it can transcribe does not pile up
        // inside the engine. Everything else this socket carries is a caption
        // broadcast the import has no use for.
        let sending = true
        let resume = null
        const waitForGoAhead = () =>
          new Promise(resolve => {
            resume = resolve
          })
        const wake = () => {
          const waiting = resume
          resume = null
          if (waiting) waiting()
        }
        socket.onmessage = event => {
          let message
          try {
            message = JSON.parse(String(event.data))
          } catch {
            return
          }
          if (!message || message.type !== 'flow') return
          sending = message.running !== false
          if (sending) wake()
        }
        // A socket that closes while the sender waits must not wait forever.
        socket.onclose = () => {
          sending = true
          wake()
        }
        socket.send(JSON.stringify({ type: 'meta', name: file.name }))
        const chunk = 16000
        const bytes = new Int16Array(chunk)
        for (let at = 0; at < samples.length; at += chunk) {
          while (!sending) await waitForGoAhead()
          if (socket.readyState !== 1) throw new Error('the engine closed the audio stream')
          const slice = samples.subarray(at, Math.min(samples.length, at + chunk))
          for (let i = 0; i < slice.length; i++) {
            bytes[i] = Math.max(-32768, Math.min(32767, Math.round(slice[i] * 32767)))
          }
          socket.send(bytes.buffer.slice(0, slice.length * 2))
          while (socket.bufferedAmount > 4 << 20) await new Promise(resolve => setTimeout(resolve, 20))
          if ((at / chunk) % 10 === 0)
            setProgress(current => (current ? { ...current, sent: at, total: samples.length } : current))
          await new Promise(resolve => setTimeout(resolve, 0))
        }
        setProgress(current => (current ? { ...current, sent: samples.length, total: samples.length } : current))
        socket.send(JSON.stringify({ type: 'stop' }))
        await new Promise(resolve => setTimeout(resolve, 300))
        socket.close()
      } catch (error) {
        try {
          await postControl('/stop')
        } catch {}
        onError(t('importFailed', { name: file.name, reason: String((error && error.message) || error) }))
      }
    }
    const run = async files => {
      const list = Array.from(files || []).filter(file => file && typeof file.arrayBuffer === 'function')
      for (const [index, file] of list.entries()) {
        setProgress({ name: file.name, sent: 0, total: 1, index: index + 1, count: list.length })
        await streamOne(file)
        await new Promise(resolve => setTimeout(resolve, 1500))
        for (let wait = 0; wait < 600 && !(await settled()); wait++) {
          await new Promise(resolve => setTimeout(resolve, 1000))
        }
      }
      setProgress(null)
    }
    return { progress, run }
  }

  const writeClipboard = async text => {
    if (!text || !navigator.clipboard) return false
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }

  function useNoticeBoard() {
    const [events, setEvents] = React.useState([])
    const push = React.useCallback(notice => {
      setEvents(previous => {
        const next = previous.filter(item => item.key !== notice.key)
        next.push(notice)
        return next.slice(-20)
      })
    }, [])
    const clear = React.useCallback(key => setEvents(previous => previous.filter(item => item.key !== key)), [])
    return React.useMemo(() => ({ events, push, clear }), [events, push, clear])
  }

  function useSettings(t, notices) {
    const [settings, setSettings] = React.useState(initialClientSettings)
    React.useEffect(() => {
      void getJson('/settings').then(value => {
        if (value) setSettings(value)
      })
    }, [])
    const settingsRef = React.useRef(settings)
    settingsRef.current = settings
    const targets = Array.isArray(settings.translateTo)
      ? settings.translateTo
      : settings.translateTo && settings.translateTo !== 'off'
        ? [settings.translateTo]
        : []
    const patchSettings = async patch => {
      const previous = { ...settingsRef.current }
      setSettings(current => ({ ...current, ...patch }))
      try {
        const response = await engineRequest('/settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(patch),
        })
        if (!response.ok) {
          let detail = `HTTP ${response.status}`
          try {
            detail = (await response.json()).error || detail
          } catch {}
          throw Object.assign(new Error(reasonText(t, detail)), { detail })
        }
        setSettings(await response.json())
        engineRefreshSoon()
        return true
      } catch (error) {
        const rollback = {}
        for (const key of Object.keys(patch)) rollback[key] = previous[key]
        setSettings(current => ({ ...current, ...rollback }))
        notices.push(
          eventNotice('settingsNotice', t('settingsSaveFailed', { reason: error.message || String(error) }), 'error', {
            title: String(error.detail ?? error.message ?? error),
          }),
        )
        return false
      }
    }
    const toggleTarget = lang => {
      const next = targets.includes(lang) ? targets.filter(item => item !== lang) : [...targets, lang]
      void patchSettings({ translateTo: next })
    }
    return { settings, targets, patchSettings, toggleTarget }
  }

  function useMeetingBook(t, tab, setTab, notices) {
    const [history, setHistory] = React.useState(null)
    const [viewing, setViewing] = React.useState(null)
    const [selected, setSelected] = React.useState({})
    const [confirming, setConfirming] = React.useState(false)
    const loadHistory = React.useCallback(async () => {
      const value = await getJson('/meetings')
      setHistory(value ? (value.meetings ?? []) : [])
    }, [])
    const loadMeeting = React.useCallback(
      async (id, options = {}) => {
        // Same-meeting refreshes keep the current content on screen. Only opening
        // another meeting (or an explicit reopen) shows the loading placeholder.
        setViewing(current => {
          if (!options.open && current && current.id === id && !current.loading) return current
          return { id, loading: true, captions: [], minutes: '', audit: null, info: {}, title: null, tracks: [] }
        })
        try {
          const response = await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
            cache: 'no-store',
          })
          if (!response.ok) {
            if (options.open === true) setTab('transcript')
            return null
          }
          const value = await response.json()
          const summary = (value.meeting && typeof value.meeting === 'object' ? value.meeting : {}) || {}
          const next = {
            id,
            captions: value.captions ?? [],
            minutes: value.minutes ?? '',
            audit: value.audit ?? null,
            info: summary.info ?? {},
            title: summary.title ?? null,
            startedAt: summary.startedAt ?? null,
            durationSeconds: summary.durationSeconds ?? null,
            tracks: Array.isArray(summary.tracks) ? summary.tracks : [],
            // A re-cut knows the original it came from; an original knows the
            // re-cut inside its directory, if one exists.
            recutOf: summary.recutOf || null,
            recutId: summary.recutId || null,
            // The dialogue reading and the meeting's own notes/questions.
            turns: Array.isArray(value.turns) ? value.turns : [],
            notes: typeof value.notes === 'string' ? value.notes : '',
            qa: Array.isArray(value.qa) ? value.qa : [],
          }
          setViewing(next)
          if (options.open === true) setTab('transcript')
          return next.minutes
        } catch {
          return null
        }
      },
      [setTab],
    )
    const saveInfo = async (id, patch) => {
      const before = history
      const beforeViewing = viewing
      const apply = (list, info2) =>
        (list ?? []).map(item =>
          item.id === id
            ? {
                ...item,
                info: { ...(item.info ?? {}), ...info2 },
                // The engine prefers the user's title over the minutes heading.
                title: info2.title || item.title || null,
              }
            : item,
        )
      setHistory(list => apply(list, patch))
      setViewing(current =>
        current && current.id === id
          ? {
              ...current,
              info: { ...(current.info ?? {}), ...patch },
              title: patch.title || current.title || null,
            }
          : current,
      )
      const result = await patchMeetingInfo({ id, ...patch })
      if (!result.ok) {
        setHistory(before)
        setViewing(beforeViewing)
        notices.push(
          eventNotice(
            'infoNotice',
            t('saveFailed', { reason: statusReason(t, result.data && result.data.error, result.status) }),
            'error',
            { meetingId: id },
          ),
        )
        return false
      }
      const info = (result.data && result.data.info) || patch
      setHistory(list => apply(list, info))
      setViewing(current =>
        current && current.id === id ? { ...current, info: { ...(current.info ?? {}), ...info } } : current,
      )
      notices.push(eventNotice('infoNotice', t('saved'), 'success', { meetingId: id }))
      return true
    }
    const exportOne = async (item, format) => {
      const result = await exportMeeting(item.id, format)
      if (!result.ok) {
        notices.push(
          eventNotice('exportNotice', t('exportFailed', { reason: reasonText(t, result.error) }), 'error', {
            meetingId: item.id,
          }),
        )
        return false
      }
      return true
    }
    const syncMinutes = async () => {
      const ids = Object.keys(selected).filter(id => selected[id])
      const result = await postJson('/minutes/export', ids.length > 0 ? { ids } : {})
      if (!result.ok) return { ok: false, error: reasonText(t, result.data && result.data.error) }
      const data = result.data || {}
      return { ok: true, count: (data.exported && data.exported.length) || 0, dir: data.dir || '' }
    }
    const deleteSelected = async () => {
      const ids = Object.keys(selected).filter(id => selected[id])
      if (ids.length === 0) return
      const result = await postJson('/meetings/delete', { ids })
      if (!result.ok) {
        const reason = reasonText(t, result.data && result.data.error)
        notices.push(eventNotice('deleteNotice', t('deleteFailed', { reason }), 'error'))
        setConfirming(false)
        return
      }
      setSelected({})
      setConfirming(false)
      const deleted = new Set(result.data.deleted || ids)
      if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf)))) setViewing(null)
      void loadHistory()
    }
    const toggleAll = () => {
      const ids = (history || []).map(item => item.id)
      const picked = ids.filter(id => selected[id])
      if (picked.length === ids.length) {
        setSelected({})
        return
      }
      const next = {}
      for (const id of ids) next[id] = true
      setSelected(next)
    }
    const openMeeting = React.useCallback(id => void loadMeeting(id, { open: true }), [loadMeeting])
    React.useEffect(() => {
      void loadHistory()
    }, [loadHistory])
    React.useEffect(() => {
      if (tab === 'library') void loadHistory()
    }, [tab, loadHistory])
    return {
      history,
      viewing,
      setViewing,
      selected,
      setSelected,
      confirming,
      setConfirming,
      loadHistory,
      loadMeeting,
      openMeeting,
      toggleAll,
      deleteSelected,
      syncMinutes,
      saveInfo,
      exportOne,
    }
  }

  function useLibrary(history) {
    const emptyFilter = { q: '', project: '', tag: '', from: '', to: '' }
    const [filter, setFilter] = React.useState(emptyFilter)
    const [debouncedQ, setDebouncedQ] = React.useState('')
    const [results, setResults] = React.useState(null)
    const [searching, setSearching] = React.useState(false)
    const [searchFailed, setSearchFailed] = React.useState(false)
    const requestSeq = React.useRef(0)
    const q = String(filter.q ?? '').trim()
    React.useEffect(() => {
      const id = setTimeout(() => setDebouncedQ(q), 250)
      return () => clearTimeout(id)
    }, [q])
    const active = hasLibraryFilter({ ...filter, q: debouncedQ })
    React.useEffect(() => {
      if (!active) {
        setResults(null)
        setSearchFailed(false)
        return undefined
      }
      const seq = ++requestSeq.current
      setSearching(true)
      setSearchFailed(false)
      void searchMeetings({ ...filter, q: debouncedQ }).then(value => {
        if (requestSeq.current !== seq) return
        setSearching(false)
        if (value) setResults(value.meetings ?? [])
        else {
          setResults(null)
          setSearchFailed(true)
        }
      })
    }, [active, debouncedQ, filter.project, filter.tag, filter.from, filter.to])
    const rows = active ? (results ?? []) : (history ?? [])
    const snippets = new Map((active ? (results ?? []) : []).map(item => [item.id, item.snippet]))
    const facets = React.useMemo(() => facetsOf(history ?? []), [history])
    return {
      filter,
      setFilter,
      searching: active && (searching || (results === null && !searchFailed)),
      searchFailed: active && searchFailed,
      active,
      rows,
      snippets,
      facets,
      query: debouncedQ.toLowerCase(),
    }
  }

  function useInfoEditor(book, notices) {
    const [editingId, setEditingId] = React.useState(null)
    const [draft, setDraft] = React.useState(null)
    const [saving, setSaving] = React.useState(false)
    const item = editingId == null ? null : ((book.history ?? []).find(meeting => meeting.id === editingId) ?? null)
    const open = meeting => {
      if (!meeting) return
      const info = meeting.info ?? {}
      setEditingId(meeting.id)
      setDraft({
        title: info.title ?? '',
        project: info.project ?? '',
        tags: Array.isArray(info.tags) ? [...info.tags] : [],
        tagDraft: '',
        notes: info.notes ?? '',
      })
    }
    const close = React.useCallback(() => {
      setEditingId(null)
      setDraft(null)
    }, [])
    const update = React.useCallback(patch => setDraft(current => (current ? { ...current, ...patch } : current)), [])
    const addTag = React.useCallback(() => {
      setDraft(current => {
        if (!current) return current
        const tags = parseTags([...current.tags, current.tagDraft])
        return { ...current, tags, tagDraft: '' }
      })
    }, [])
    const removeTag = React.useCallback(index => {
      setDraft(current => (current ? { ...current, tags: current.tags.filter((_, at) => at !== index) } : current))
    }, [])
    const save = React.useCallback(async () => {
      if (!draft || !item || saving) return
      setSaving(true)
      try {
        const patch = {
          title: draft.title.trim(),
          project: draft.project.trim(),
          tags: parseTags([...draft.tags, draft.tagDraft]),
          notes: draft.notes,
        }
        if (await book.saveInfo(item.id, patch)) close()
      } finally {
        setSaving(false)
      }
    }, [draft, item, saving, book.saveInfo, close])
    return { item, draft, saving, open, close, update, addTag, removeTag, save }
  }

  function useRecognitionTest() {
    const [state, setState] = React.useState({ result: null, testing: false })
    const run = async (baseUrl, model) => {
      setState(current => ({ ...current, testing: true }))
      const response = await testRecognition({ baseUrl, model })
      const data = response.ok && response.data && typeof response.data === 'object' ? response.data : {}
      const ok = response.ok && data.ok !== false
      setState({
        testing: false,
        result: ok
          ? {
              ok: true,
              models: Array.isArray(data.models) ? data.models : [],
              picked: typeof data.picked === 'string' ? data.picked : null,
              ms: Number(data.ms) || 0,
            }
          : { ok: false, error: data.error || `HTTP ${response.status}` },
      })
    }
    return { ...state, run }
  }

  /** Discover the configured service's models without changing the test-connection card. */
  function useRecognitionCatalog(baseUrl) {
    const url = typeof baseUrl === 'string' ? baseUrl.trim() : ''
    const [catalog, setCatalog] = React.useState({ url: '', loading: false, models: [], error: null })
    React.useEffect(() => {
      if (!/^https?:\/\//i.test(url)) {
        setCatalog({ url, loading: false, models: [], error: null })
        return undefined
      }
      let live = true
      setCatalog({ url, loading: true, models: [], error: null })
      void testRecognition({ baseUrl: url, model: '' })
        .then(response => {
          if (!live) return
          const data = response.ok && response.data && typeof response.data === 'object' ? response.data : {}
          const ok = response.ok && data.ok !== false
          setCatalog({
            url,
            loading: false,
            models: ok && Array.isArray(data.models) ? data.models : [],
            error: ok ? null : data.error || `HTTP ${response.status}`,
          })
        })
        .catch(error => {
          if (live) setCatalog({ url, loading: false, models: [], error: String(error?.message || error) })
        })
      return () => {
        live = false
      }
    }, [url])
    return catalog
  }

  function useClock(active) {
    const [now, setNow] = React.useState(() => Date.now())
    React.useEffect(() => {
      if (!active) return undefined
      setNow(Date.now())
      const id = setInterval(() => setNow(Date.now()), 1000)
      return () => clearInterval(id)
    }, [active])
    return now
  }

  // Long meetings are generated and verified in parts; do not report a timeout
  // while those bounded calls are still making progress.
  const MINUTES_TIMEOUT_MS = 60 * 60 * 1000

  function useMinutes(t, tab, state, viewing, loadMeeting, notices) {
    const [minutes, setMinutes] = React.useState(null)
    const [audit, setAudit] = React.useState(null)
    const pushNotice = notices.push
    const clearNotice = notices.clear
    const [pending, setPending] = React.useState(null)
    const requestLock = React.useRef(false)
    const pendingAt = pending ? pending.at : null
    const loadMinutes = React.useCallback(async () => {
      const value = await getJson('/minutes')
      const text = (value && value.minutes) || ''
      setMinutes(text)
      setAudit((value && value.audit) || null)
      return text
    }, [])
    const refreshMinutes = React.useCallback(() => {
      if (viewing) void loadMeeting(viewing.id)
      else void loadMinutes()
    }, [viewing, loadMeeting, loadMinutes])
    const requestMinutes = React.useCallback(async () => {
      if (requestLock.current) return
      const before = viewing ? viewing.minutes : minutes
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
      const at = Date.now()
      requestLock.current = true
      clearNotice('minutesHint')
      setPending({ at, before, seen: false })
      try {
        const response = await engineRequest('/minutes/generate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(viewing ? { id: viewing.id } : {}),
        })
        if (response.status === 409) {
          setPending({ at, before, seen: true })
          return
        }
        if (!response.ok) {
          let detail = ''
          try {
            detail = (await response.json()).error || ''
          } catch {}
          setPending(null)
          pushNotice(eventNotice('minutesHint', statusReason(t, detail, response.status), 'error', { meetingId }))
          return
        }
      } catch (error) {
        setPending(null)
        pushNotice(eventNotice('minutesHint', String((error && error.message) || error), 'error', { meetingId }))
      } finally {
        requestLock.current = false
      }
    }, [viewing, minutes, state.dir, pushNotice, clearNotice])
    const cancelMinutes = React.useCallback(async () => {
      try {
        const response = await engineRequest('/minutes/cancel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        const body = await response.json().catch(() => ({}))
        if (response.status === 404) {
          pushNotice(
            eventNotice('minutesHint', t('minutesCancelNeedsRestart'), 'error', {
              meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
            }),
          )
          return
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        if (body.cancelling !== true) {
          setPending(null)
          refreshMinutes()
        }
      } catch (error) {
        pushNotice(
          eventNotice('minutesHint', t('minutesCancelFailed'), 'error', {
            meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
          }),
        )
      }
    }, [t, viewing, state.dir, pushNotice, refreshMinutes, meetingKeyOf])
    const copyMinutes = () => {
      const source = viewing ? viewing.minutes : minutes
      void writeClipboard(String(source || ''))
    }
    React.useEffect(() => {
      if (!pending) return
      const error = state.minutesError
      if (error && (error.at ?? 0) >= pending.at) {
        pushNotice(
          eventNotice('minutesHint', t('minutesFailed'), 'error', {
            meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
          }),
        )
        setPending(null)
        return
      }
      if (state.minutesGenerating) {
        if (!pending.seen) setPending({ ...pending, seen: true })
        return
      }
      const source = viewing ? viewing.minutes : minutes
      if (pending.seen || (source !== null && source !== pending.before)) {
        setPending(null)
        clearNotice('minutesHint')
        refreshMinutes()
      }
    }, [
      state.minutesGenerating,
      state.minutesError,
      pending,
      minutes,
      viewing,
      state.dir,
      refreshMinutes,
      pushNotice,
      clearNotice,
    ])
    React.useEffect(() => {
      if (pendingAt === null) return undefined
      const id = setTimeout(() => {
        pushNotice(
          eventNotice('minutesHint', t('minutesTimeout'), 'error', {
            meetingId: viewing ? viewing.id : meetingKeyOf(state.dir),
          }),
        )
        setPending(null)
      }, MINUTES_TIMEOUT_MS)
      return () => clearTimeout(id)
    }, [pendingAt, viewing, state.dir, t, pushNotice])
    React.useEffect(() => {
      if (tab !== 'minutes' || !viewing) return undefined
      void loadMeeting(viewing.id)
      if (!state.minutesGenerating) return undefined
      const id = setInterval(() => {
        void loadMeeting(viewing.id)
      }, 2000)
      return () => clearInterval(id)
    }, [tab, viewing && viewing.id, state.minutesGenerating, loadMeeting])
    React.useEffect(() => {
      if (tab !== 'minutes' || viewing) return undefined
      void loadMinutes()
      const id = setInterval(() => {
        void loadMinutes()
      }, 3000)
      return () => clearInterval(id)
    }, [tab, loadMinutes, viewing])
    return {
      minutes,
      audit,
      loadMinutes,
      requestMinutes,
      cancelMinutes,
      refreshMinutes,
      copyMinutes,
      cancelling: state.minutesCancelling === true,
      progress: state.minutesProgress ?? null,
      busy: Boolean(pending) || state.minutesGenerating === true,
    }
  }

  function useSpeakers(t, viewing, loadMeeting, notices, state) {
    const [nameBook, setNameBook] = React.useState([])
    const [speakerMenu, setSpeakerMenu] = React.useState(null)
    const [renaming, setRenaming] = React.useState(null)
    const [confirmDiarizeDelete, setConfirmDiarizeDelete] = React.useState(false)
    const [voiceprintProfiles, setVoiceprintProfiles] = React.useState([])
    const pushNotice = notices.push
    const clearNotice = notices.clear
    const loadRegistry = React.useCallback(async () => {
      const value = await getJson('/speakers/registry')
      if (value) setNameBook(value.names ?? [])
    }, [])
    const loadVoiceprints = React.useCallback(async () => {
      const value = await getJson('/voiceprints')
      if (value) setVoiceprintProfiles(Array.isArray(value.profiles) ? value.profiles : [])
    }, [])
    React.useEffect(() => {
      void loadRegistry()
      void loadVoiceprints()
    }, [loadRegistry, loadVoiceprints])
    const removeName = async name => {
      const value = await postAction('/speakers/registry/remove', { name })
      if (value) {
        setNameBook(value.names ?? [])
        pushNotice(eventNotice('voiceprintNotice', t('voiceprintRemoved', { name }), 'info'))
        void loadVoiceprints()
      }
    }
    const rememberVoiceprint = async (speakerRef, name) => {
      const parsed = parseSpeakerRef(speakerRef)
      const result = await postJson('/voiceprints/learn', {
        ...(viewing ? { id: viewing.id } : {}),
        speaker: parsed.speaker,
        source: parsed.source,
        name,
      })
      if (result.ok) await loadVoiceprints()
      return result.ok
    }
    const renamingRef = React.useRef(null)
    React.useEffect(() => {
      renamingRef.current = renaming
    }, [renaming])
    const commitRename = React.useCallback(async () => {
      const target = renamingRef.current
      if (!target) return
      await postAction('/speakers/rename', {
        id: viewing ? viewing.id : undefined,
        speaker: target.speaker,
        source: target.source,
        name: target.value,
      })
      setRenaming(null)
      void loadRegistry()
      if (viewing) void loadMeeting(viewing.id, { open: true })
    }, [viewing, loadRegistry, loadMeeting])
    const renameInput = React.useCallback(value => setRenaming(previous => ({ ...previous, value })), [])
    const cancelRename = React.useCallback(() => setRenaming(null), [])
    const openSpeakerMenu = React.useCallback((caption, event) => {
      const current = event.currentTarget
      const rect = current.getBoundingClientRect()
      const root = typeof current.closest === 'function' ? current.closest(`.${PAGE_CLASS}`) : null
      const bounds = root && root.getBoundingClientRect ? root.getBoundingClientRect() : null
      const width = 250
      const height = 200
      const left = bounds ? bounds.left : 0
      const right = bounds ? bounds.right : window.innerWidth || 1200
      const top = bounds ? bounds.top : 0
      const bottom = bounds ? bounds.bottom : window.innerHeight || 800
      setSpeakerMenu({
        id: caption.id,
        key: speakerKeyOf(caption),
        source: sourceOfCaption(caption),
        x: Math.max(left + 8, Math.min(rect.left, right - width - 8)),
        y: Math.max(top + 8, Math.min(rect.bottom + 4, bottom - height - 8)),
      })
    }, [])
    const diarizeNow = async () => {
      setConfirmDiarizeDelete(false)
      setSpeakerMenu(null)
      clearNotice('speakerNotice')
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
      try {
        const response = await engineRequest('/diarize', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(viewing ? { id: viewing.id } : {}),
        })
        if (!response.ok) {
          let code = ''
          try {
            code = (await response.json()).error || ''
          } catch {}
          if (code === 'diarization-model-missing') {
            pushNotice(eventNotice('speakerNotice', t('diarizeNoModel'), 'warning', { meetingId }))
          } else if (code === 'meeting-recording' || code === 'stop the meeting first') {
            pushNotice(eventNotice('speakerNotice', t('reasonRecording'), 'warning', { meetingId }))
          } else {
            pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
          }
        }
      } catch {
        pushNotice(eventNotice('speakerNotice', t('diarizeFailed'), 'error', { meetingId }))
      }
    }
    const matchVoiceprints = async () => {
      clearNotice('speakerNotice')
      const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
      const result = await postJson('/voiceprints/match', viewing ? { id: viewing.id } : {})
      if (!result.ok) {
        pushNotice(eventNotice('speakerNotice', t('voiceprintMatchFailed'), 'warning', { meetingId }))
        return
      }
      if ((result.data.profiles ?? 0) === 0) {
        pushNotice(eventNotice('speakerNotice', t('voiceprintNoProfiles'), 'info', { meetingId }))
        return
      }
      pushNotice(
        eventNotice(
          'speakerNotice',
          t('voiceprintMatchDone', { matched: result.data.matched ?? 0, total: result.data.total ?? 0 }),
          result.data.matched > 0 ? 'success' : 'info',
          { meetingId },
        ),
      )
      if (viewing) void loadMeeting(viewing.id, { open: true })
    }
    const deleteDiarization = async () => {
      setConfirmDiarizeDelete(false)
      setSpeakerMenu(null)
      await postAction('/diarize/delete', viewing ? { id: viewing.id } : {})
      if (viewing) void loadMeeting(viewing.id)
    }
    const assignSpeaker = async (captionId, speaker, source = null) => {
      setSpeakerMenu(null)
      await postAction('/speakers/assign', {
        ...(viewing ? { id: viewing.id } : {}),
        captionId,
        speaker,
        source,
      })
      if (viewing) void loadMeeting(viewing.id)
    }
    const mergeSpeaker = async (from, to, sourceHint = null) => {
      setSpeakerMenu(null)
      const left = typeof from === 'string' ? parseSpeakerRef(from) : { source: sourceHint, speaker: Number(from) }
      const right = typeof to === 'string' ? parseSpeakerRef(to) : { source: left.source, speaker: Number(to) }
      if (left.source !== right.source) return
      await postAction('/speakers/merge', {
        ...(viewing ? { id: viewing.id } : {}),
        from: left.speaker,
        to: right.speaker,
        source: left.source,
      })
      if (viewing) void loadMeeting(viewing.id)
    }
    const startRename = (captionId, key, value) => {
      setSpeakerMenu(null)
      const { source, speaker } = parseSpeakerRef(key)
      setRenaming({ id: captionId, speaker, source, value })
    }
    return {
      nameBook,
      speakerMenu,
      setSpeakerMenu,
      renaming,
      setRenaming,
      confirmDiarizeDelete,
      setConfirmDiarizeDelete,
      removeName,
      commitRename,
      renameInput,
      cancelRename,
      openSpeakerMenu,
      rememberVoiceprint,
      voiceprintCount: voiceprintProfiles.length,
      voiceprintProfiles,
      matchVoiceprints,
      diarizeNow,
      deleteDiarization,
      assignSpeaker,
      mergeSpeaker,
      startRename,
    }
  }

  const REFINE_TIMEOUT_MS = 60 * 60 * 1000

  function useJobs(t, viewing, loadMeeting, loadHistory, targets, state, notices) {
    const [refinePending, setRefinePending] = React.useState(null)
    const [recutPending, setRecutPending] = React.useState(false)
    const recutInFlight = React.useRef(false)
    const recutting = state.recutting === true || recutPending
    const refinePendingAt = refinePending ? refinePending.at : null
    const refinePendingId = refinePending ? refinePending.id : null
    const pushNotice = notices.push
    const clearNotice = notices.clear
    const meetingId = viewing ? viewing.id : meetingKeyOf(state.dir)
    const refineErrorText = code =>
      ({
        'already-refining': t('refineAlready'),
        'already-diarizing': t('reasonDiarizing'),
        'already-recutting': t('reasonRecutting'),
        'meeting-recording': t('refineRecording'),
        'whisper-missing': t('refineNoModel'),
        'no-meeting': t('refineNoCaptions'),
        'no-audio': t('refineNoAudio'),
        'no-such-meeting': t('refineNoMeeting'),
      })[code] ?? reasonText(t, code, 'refineFailed')
    const refineNow = async () => {
      clearNotice('refineNotice')
      const target = viewing ? viewing.id : null
      const result = await postJson('/refine', target ? { id: target } : {})
      if (!result.ok) {
        pushNotice(
          eventNotice('refineNotice', t('refineNote', { reason: refineErrorText(result.data.error) }), 'error', {
            meetingId: target,
          }),
        )
        return
      }
      setRefinePending({ id: target, revAt: state.refineRev ?? 0, at: Date.now() })
    }
    React.useEffect(() => {
      if (!refinePending) return
      if ((state.refineRev ?? 0) <= refinePending.revAt) return
      const target = refinePending.id
      const skipped = state.skipped
      const failed = skipped && skipped.code === 'failed' && (!target || meetingKeyOf(skipped.dir) === target)
      setRefinePending(null)
      if (failed) return
      pushNotice(
        eventNotice('refineNotice', target ? t('refineDone', { id: target }) : t('refineDoneCurrent'), 'success', {
          meetingId: target,
        }),
      )
      if (target) void loadMeeting(target)
      void loadHistory()
    }, [state.refineRev, state.refining, state.skipped, refinePending, loadMeeting, loadHistory, t, pushNotice])
    React.useEffect(() => {
      if (refinePendingAt === null) return undefined
      const id = setTimeout(() => {
        setRefinePending(null)
        pushNotice(eventNotice('refineNotice', t('refineFailed'), 'error', { meetingId: refinePendingId }))
      }, REFINE_TIMEOUT_MS)
      return () => clearTimeout(id)
    }, [refinePendingAt, refinePendingId, t, pushNotice])
    const retryTranslations = () => {
      void engineRequest('/translate/retry', { method: 'POST' })
        .then(() => engineRefreshSoon())
        .catch(() => {})
    }
    const retranslateErrorText = code =>
      ({
        'meeting-recording': t('retranslateRecording'),
        'nothing-to-translate': t('retranslateNothing'),
        'no-targets': t('retranslateNoTargets'),
        'already-running': t('retranslateAlready'),
      })[code] ?? reasonText(t, code, 'retranslateNothing')
    const startRetranslate = async () => {
      clearNotice('retranslateNote')
      const body = viewing ? { id: viewing.id, langs: targets } : { langs: targets }
      const result = await postJson('/translate/retranslate/start', body)
      if (!result.ok) {
        pushNotice(
          eventNotice(
            'retranslateNote',
            t('retranslateNote', { reason: retranslateErrorText(result.data.error) }),
            'warning',
            { meetingId },
          ),
        )
        return
      }
      engineRefreshSoon()
    }
    const cancelRetranslate = () => {
      const jobId = state.retranslate?.jobId
      void engineRequest('/translate/retranslate/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(jobId ? { jobId } : {}),
      })
        .then(() => engineRefreshSoon())
        .catch(() => {})
    }
    const recutNow = async () => {
      if (recutInFlight.current) return
      recutInFlight.current = true
      setRecutPending(true)
      clearNotice('recutNote')
      try {
        const result = await postJson('/recut', viewing ? { id: viewing.id } : {})
        if (!result.ok) {
          if (result.data && result.data.error === 'already-recutting') {
            pushNotice(eventNotice('recutNote', t('reasonRecutting'), 'info', { meetingId }))
            engineRefreshSoon()
            return
          }
          pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
          return
        }
        const payload = result.data
        if (payload.available === false) {
          const why = { restart: 'recutNeedsRestart', 'no-engine': 'recutNoEngine' }
          pushNotice(
            eventNotice(
              'recutNote',
              why[payload.reason] ? t(why[payload.reason]) : reasonText(t, payload.reason, 'recutNoModel'),
              'warning',
              { meetingId },
            ),
          )
          return
        }
        if (!payload.id) {
          pushNotice(eventNotice('recutNote', t('recutFailed'), 'error', { meetingId }))
          return
        }
        pushNotice(eventNotice('recutNote', t('recutDone', { id: payload.id }), 'success'))
        const ai = payload.aiCorrections
        if (ai && Number(ai.missed) > 0) {
          pushNotice(eventNotice('recutAiMissed', t('recutAiMissed', { n: ai.missed }), 'info', { ttl: 2e4 }))
        }
        void loadHistory()
        void loadMeeting(payload.id)
      } finally {
        setRecutPending(false)
        recutInFlight.current = false
      }
    }
    return { retryTranslations, refineNow, startRetranslate, cancelRetranslate, recutNow, recutting }
  }

  function useTranscriptView(t, tab, state, viewing, captions, setTab, notices) {
    const [search, setSearch] = React.useState('')
    const [matchIndex, setMatchIndex] = React.useState(0)
    const [highlight, setHighlight] = React.useState(null)
    const [showRefined, setShowRefined] = React.useState(false)
    const [openRefined, setOpenRefined] = React.useState({})
    const id = viewing ? viewing.id : meetingKeyOf(state.dir)
    const [playback, setPlayback] = React.useState({ active: false, playingId: null, rate: 1 })
    const [previewTime, setPreviewTime] = React.useState(null)
    const [playbackAway, setPlaybackAway] = React.useState(false)
    const [seekTick, setSeekTick] = React.useState(0)
    const transport = React.useRef(null)
    const captionsRef = React.useRef(captions)
    captionsRef.current = captions
    if (!transport.current) {
      transport.current = createPlayback(
        engineRequest,
        setPlayback,
        detail => {
          notices.push(eventNotice('playbackError', t('playbackFailed', { reason: detail }), 'error'))
        },
        undefined,
        () => captionsRef.current,
      )
    }
    const audio = transport.current
    const activeId = previewTime == null ? (playback.playingId ?? null) : captionAtTime(captions, previewTime)
    const start = (caption, options = {}) => {
      notices.clear('playbackError')
      setPreviewTime(null)
      setPlaybackAway(false)
      if (caption && playback.active && activeId === caption.id) {
        audio.stop(true)
        return
      }
      void audio.start(id, caption, captions, { ...options, restart: Boolean(caption) })
    }
    const playCaptionText = caption => start(caption, { continuing: true })
    const seekTo = seconds => {
      notices.clear('playbackError')
      setPreviewTime(null)
      setPlaybackAway(false)
      setSeekTick(tick => tick + 1)
      void audio.seek(id, seconds, captions)
    }
    const player = {
      ...playback,
      available: Boolean(id),
      toggle: () => start(null),
      seek: seekTo,
      preview: seconds => {
        setPreviewTime(seconds == null ? null : Math.max(0, seconds))
        if (seconds != null) setPlaybackAway(false)
      },
      setRate: audio.setRate,
      cycleRate: audio.cycleRate,
      position: audio.position,
    }
    const jumpTimers = React.useRef([])
    const autoScrollUntil = React.useRef(0)
    const scrollTranscriptTo = node => {
      if (!node || typeof node.scrollIntoView !== 'function') return
      autoScrollUntil.current = Date.now() + 900
      node.scrollIntoView(scrollOptions('center'))
    }
    const query = search.trim().toLowerCase()
    const occurrences = []
    if (query) {
      for (const caption of captions) {
        const text = displayText(caption).toLowerCase()
        let at = text.indexOf(query)
        while (at >= 0) {
          occurrences.push({ id: caption.id, at })
          at = text.indexOf(query, at + query.length)
        }
      }
    }
    const safeMatchIndex = occurrences.length > 0 ? Math.min(matchIndex, occurrences.length - 1) : 0
    const currentMatchId = occurrences.length > 0 ? occurrences[safeMatchIndex].id : null
    const showSearch = tab === 'transcript' && captions.length > 0
    const jump = segmentId => {
      const caption = captions.find(item => String(item.id) === String(segmentId))
      setTab('transcript')
      setHighlight(segmentId)
      if (caption) {
        if (playback.active && activeId === caption.id) {
          setPlaybackAway(false)
          scrollTranscriptTo(document.getElementById(domKey('mtg', caption.id)))
        } else {
          playCaptionText(caption)
        }
      }
      jumpTimers.current.push(
        setTimeout(() => {
          const node = document.getElementById(domKey('mtg', segmentId))
          scrollTranscriptTo(node)
        }, 60),
        setTimeout(() => setHighlight(null), 2200),
      )
    }
    const stepMatch = delta => {
      if (occurrences.length === 0) return
      setMatchIndex((safeMatchIndex + delta + occurrences.length) % occurrences.length)
    }
    const updateSearch = value => {
      setSearch(value)
      setMatchIndex(0)
    }
    const toggleRefined = React.useCallback(
      id2 => setOpenRefined(previous => ({ ...previous, [id2]: !previous[id2] })),
      [],
    )
    const copyTranscript = () =>
      void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${displayText(c)}`).join('\n'))
    React.useEffect(() => {
      setOpenRefined({})
      audio.stop()
      return () => audio.stop(true, true)
    }, [audio, id])
    React.useEffect(() => {
      if (tab !== 'transcript') audio.stop()
    }, [audio, tab])
    React.useEffect(() => {
      const timers = jumpTimers.current
      return () => {
        for (const timer of timers) clearTimeout(timer)
      }
    }, [])
    React.useEffect(() => {
      if (!query || occurrences.length === 0) return
      const node = document.getElementById(domKey('mtg', occurrences[safeMatchIndex].id))
      scrollTranscriptTo(node)
    }, [matchIndex, query])
    // Playback and scrubbing keep the matching sentence in view. The effect
    // also runs for a paused seek, so the text moves without starting audio.
    React.useEffect(() => {
      if (!activeId || tab !== 'transcript' || playbackAway) return
      const node = document.getElementById(domKey('mtg', activeId))
      scrollTranscriptTo(node)
    }, [activeId, tab, seekTick, playbackAway])
    /** Remember when the reader manually leaves the playing sentence; do not pull them back. */
    const onTranscriptScroll = element => {
      if (Date.now() < autoScrollUntil.current) return
      if (!activeId || tab !== 'transcript' || !element) {
        if (playbackAway) setPlaybackAway(false)
        return
      }
      const node = document.getElementById(domKey('mtg', activeId))
      let visible = true
      if (
        node &&
        typeof node.getBoundingClientRect === 'function' &&
        typeof element.getBoundingClientRect === 'function'
      ) {
        const rect = node.getBoundingClientRect()
        const box = element.getBoundingClientRect()
        if (box.height > 0) visible = rect.bottom > box.top + 8 && rect.top < box.bottom - 8
      }
      if (!visible !== playbackAway) setPlaybackAway(!visible)
    }
    const returnToPlayback = () => {
      if (!activeId) return
      setPlaybackAway(false)
      scrollTranscriptTo(document.getElementById(domKey('mtg', activeId)))
    }
    return {
      query,
      occurrences,
      safeMatchIndex,
      currentMatchId,
      showSearch,
      search,
      updateSearch,
      stepMatch,
      highlight,
      jump,
      playingId: activeId,
      playbackAway,
      returnToPlayback,
      onTranscriptScroll,
      playCaption: start,
      playCaptionText,
      player,
      showRefined,
      setShowRefined,
      openRefined,
      toggleRefined,
      copyTranscript,
    }
  }

  function usePanel(t, state) {
    const [showSettings, setShowSettings] = React.useState(false)
    const [settingsTab, setSettingsTab] = React.useState('general')
    const [downloadNote, setDownloadNote] = React.useState(null)
    const downloadPart = async part => {
      if (state.status === 'offline') {
        setDownloadNote(t('engineOfflineHint'))
        return
      }
      try {
        const response = await engineRequest('/models/download', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ [part]: true }),
        })
        if (!response.ok) setDownloadNote(`HTTP ${response.status}`)
      } catch (error) {
        setDownloadNote(String(error))
      }
    }
    return { showSettings, setShowSettings, settingsTab, setSettingsTab, downloadNote, downloadPart }
  }

  return {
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
  }
}
