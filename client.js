;(() => {
  var __defProp = Object.defineProperty
  var __export = (target, all) => {
    for (var name in all) __defProp(target, name, { get: all[name], enumerable: true })
  }

  // lib/contracts.js
  var ENGINE_HOST = '127.0.0.1'
  var DEFAULT_ENGINE_PORT = 41871
  var TRACK_IDS = Object.freeze(['mic', 'remote'])
  var TRACK_FILES = Object.freeze({ mic: 'mic.wav', remote: 'remote.wav' })
  var TRACKS_FILE = 'tracks.json'
  var MINUTES_FILE = 'minutes.md'
  var MINUTES_AUDIT_FILE = 'minutes.audit.json'
  var ASR_ENGINES = Object.freeze(['sensevoice', 'openai-http'])
  var MEETING_FILES = Object.freeze({
    audio: 'audio.wav',
    tracks: TRACKS_FILE,
    transcript: 'transcript.jsonl',
    finalTranscript: 'transcript.final.jsonl',
    whisperTranscript: 'transcript.whisper.jsonl',
    aiCorrections: 'ai-corrections.json',
    meta: 'meta.json',
    info: 'meeting.json',
    translations: 'translations.json',
    speakers: 'speakers.json',
    speakerNames: 'speaker-names.json',
    minutes: MINUTES_FILE,
    minutesAudit: MINUTES_AUDIT_FILE,
  })
  var DEFAULT_SETTINGS = Object.freeze({
    refine: false,
    refinePrompt: '',
    refineMaxMinutes: 30,
    threads: 14,
    translateTo: Object.freeze([]),
    autoMinutes: true,
    minRms: 2e-3,
    expectedSpeakers: 0,
    micExpectedSpeakers: 0,
    remoteExpectedSpeakers: 0,
    voiceprintMatching: false,
    overlayEnabled: true,
    overlayScale: 1,
    overlayDrag: false,
    overlayLines: 3,
    meetingLanguage: 'auto',
    minutesModel: 'auto',
    minutesLanguage: 'auto',
    minutesEffort: 'auto',
    minutesPrompt: '',
    translateModel: 'auto',
    translateEffort: 'off',
    translateContext: 2,
    aiCorrect: false,
    aiCorrectModel: 'auto',
    aiCorrectEffort: 'off',
    aiCorrectPrompt: '',
    retranslateModel: 'auto',
    retranslateEffort: 'auto',
    retranslateBudget: 8e3,
    micEnabled: true,
    remoteMeeting: true,
    micProcessing: 'clean',
    micDeviceId: '',
    asrEngine: 'sensevoice',
    asrBaseUrl: 'http://127.0.0.1:8000',
    asrModel: '',
    asrTimeoutSeconds: 60,
    autoDiarize: true,
    minutesDir: '',
    autoClassify: true,
  })

  // src/client/metadata.js
  var TAG_LIMITS = Object.freeze({ tags: 20, length: 40 })
  function parseTags(text) {
    const parts = Array.isArray(text) ? text : String(text ?? '').split(/[,，、;\n]+/)
    const seen = /* @__PURE__ */ new Set()
    const tags = []
    for (const part of parts) {
      const tag = String(part ?? '')
        .trim()
        .slice(0, TAG_LIMITS.length)
      if (!tag) continue
      const key = tag.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      tags.push(tag)
      if (tags.length >= TAG_LIMITS.tags) break
    }
    return tags
  }
  function facetsOf(list) {
    const projects = /* @__PURE__ */ new Set()
    const tags = /* @__PURE__ */ new Set()
    for (const item of list ?? []) {
      const info = item?.info ?? {}
      if (info.project) projects.add(String(info.project))
      for (const tag of info.tags ?? []) if (tag) tags.add(String(tag))
    }
    return { projects: [...projects].sort(), tags: [...tags].sort() }
  }
  var hasLibraryFilter = filter =>
    Boolean(filter && (String(filter.q ?? '').trim() || filter.project || filter.tag || filter.from || filter.to))
  function searchParams(filter) {
    const params = new URLSearchParams()
    const q = String(filter?.q ?? '').trim()
    if (q) params.set('q', q)
    for (const key of ['project', 'tag', 'from', 'to']) {
      const value = String(filter?.[key] ?? '').trim()
      if (value) params.set(key, value)
    }
    return params
  }
  var meetingTitleOf = (item, fallback2 = '') => String(item?.info?.title || item?.title || fallback2 || '').trim()
  var toggleTag = (filter, tag) =>
    filter?.tag === tag ? { ...filter, tag: '' } : { ...filter, tag: String(tag ?? '') }

  // src/client/api.js
  var TOKEN_PATH = '/dsh-meeting/token'
  function filenameFromDisposition(header) {
    const text = String(header ?? '')
    const utf8 = /filename\*\s*=\s*(?:UTF-8|iso-8859-1)?'[^']*'([^;]+)/i.exec(text)
    if (utf8) {
      try {
        const name = decodeURIComponent(utf8[1].trim())
        if (name) return name
      } catch {}
    }
    const plain = /filename\s*=\s*"([^"]*)"/i.exec(text) || /filename\s*=\s*([^;]+)/i.exec(text)
    return plain ? plain[1].trim() : ''
  }
  function createEngineApi({ port = DEFAULT_ENGINE_PORT, token = '', fetchImpl, tokenPath = TOKEN_PATH } = {}) {
    const baseUrl = `http://${ENGINE_HOST}:${port}`
    const request = fetchImpl ?? ((...args) => globalThis.fetch(...args))
    let capability = typeof token === 'string' ? token : ''
    let tokenPending = null
    const getToken = async (force = false) => {
      if (!force && capability) return capability
      if (tokenPending) return tokenPending
      tokenPending = (async () => {
        try {
          const response = await request(tokenPath, { cache: 'no-store', credentials: 'same-origin' })
          if (!response.ok) return ''
          const payload = await response.json()
          const next = typeof payload?.token === 'string' ? payload.token : ''
          if (next) capability = next
          return next
        } catch {
          return ''
        }
      })()
      try {
        return await tokenPending
      } finally {
        tokenPending = null
      }
    }
    const engineRequest = async (path, init = {}, retried = false) => {
      const auth = await getToken()
      const response = await request(`${baseUrl}${path}`, {
        ...init,
        headers: {
          ...(auth ? { authorization: `Bearer ${auth}` } : {}),
          ...(init.headers ?? {}),
        },
      })
      if (response.status !== 401 || retried) return response
      capability = ''
      if (!(await getToken(true))) return response
      return engineRequest(path, init, true)
    }
    const getJson = async path => {
      try {
        const response = await engineRequest(path, { cache: 'no-store' })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }
    const sendJson = async (method, path, body) => {
      try {
        const response = await engineRequest(path, {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body === void 0 ? {} : body),
        })
        const payload = await response.json().catch(() => ({}))
        return { ok: response.ok, status: response.status, data: payload }
      } catch (error) {
        return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
      }
    }
    const postAction = async (path, body) => {
      const result = await sendJson('POST', path, body)
      return result.ok ? result.data : null
    }
    const postJson = (path, body) => sendJson('POST', path, body)
    const patchJson = (path, body) => sendJson('PATCH', path, body)
    const postControl = async path => {
      try {
        const response = await engineRequest(path, { method: 'POST' })
        const payload = await response.json().catch(() => ({}))
        return { ok: response.ok, status: response.status, data: payload }
      } catch (error) {
        return { ok: false, status: 0, data: { error: String((error && error.message) || error) } }
      }
    }
    const download = async (path, fallbackName = 'download') => {
      try {
        const response = await engineRequest(path, { cache: 'no-store' })
        if (!response.ok) {
          let detail = `HTTP ${response.status}`
          try {
            detail = (await response.json()).error || detail
          } catch {}
          return { ok: false, error: detail }
        }
        const blob = await response.blob()
        const disposition =
          typeof response.headers?.get === 'function' ? response.headers.get('content-disposition') : ''
        const filename = filenameFromDisposition(disposition) || fallbackName
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.rel = 'noopener'
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1e3)
        return { ok: true, filename }
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error) }
      }
    }
    const searchMeetings = filter => getJson(`/meetings/search?${searchParams(filter)}`)
    const patchMeetingInfo = ({ id, ...patch }) => patchJson('/meetings/info', { id, ...patch })
    const testRecognition = body => postJson('/recognition/test', body)
    const exportMeeting = (id, format) =>
      download(
        `/meetings/export?id=${encodeURIComponent(id)}&format=${encodeURIComponent(format)}`,
        `${String(id).replace(/[\\/]/g, '-')}.${format}`,
      )
    return {
      baseUrl,
      getJson,
      postAction,
      postJson,
      patchJson,
      postControl,
      download,
      searchMeetings,
      patchMeetingInfo,
      testRecognition,
      exportMeeting,
      request: engineRequest,
      getToken,
    }
  }

  // src/client/format.js
  var LANGS = [
    { code: 'zh', short: '中', name: '中文' },
    { code: 'ja', short: '日', name: '日本語' },
    { code: 'en', short: 'EN', name: 'English' },
  ]
  var LANG_TAGS = Object.fromEntries(LANGS.map(lang => [lang.code, lang.short]))
  var NAME_LIST_ID = 'speaker-names'
  var domKey = (prefix, value) => `${prefix}-${value}`
  var stripAnchors = text => String(text).replace(/<a\s+id="[^"]*"><\/a>/gi, '')
  var displayText = caption =>
    caption && caption.ai && typeof caption.ai.text === 'string' && caption.ai.text
      ? caption.ai.text
      : String(caption?.text ?? '')
  function fmtTime(seconds) {
    const m = Math.floor((seconds || 0) / 60)
    const s = Math.floor((seconds || 0) % 60)
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  function fmtElapsed(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0))
    const hours = Math.floor(total / 3600)
    const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
    const ss = String(total % 60).padStart(2, '0')
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
  }
  var ID_DATE = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/
  function meetingDate(id, startedAt) {
    const fromIso = startedAt ? new Date(startedAt) : null
    if (fromIso && !Number.isNaN(fromIso.getTime())) return fromIso
    const match = ID_DATE.exec(String(id ?? ''))
    if (!match) return null
    return new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    )
  }
  function uiLocale() {
    const document_ = typeof document !== 'undefined' ? document : null
    const nav = typeof navigator !== 'undefined' ? navigator : null
    const lang = document_ && document_.documentElement ? String(document_.documentElement.lang ?? '').trim() : ''
    return lang || (nav && (nav.language || (nav.languages && nav.languages[0]))) || void 0
  }
  function meetingDateLabel(id, startedAt, locale) {
    const when = meetingDate(id, startedAt)
    if (!when) return { date: String(id ?? ''), time: '', fallback: true }
    return {
      date: when.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' }),
      time: when.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }),
      fallback: false,
    }
  }
  function meetingFallbackTitle(id, startedAt, locale) {
    const when = meetingDate(id, startedAt)
    if (!when) return String(id ?? '')
    return when.toLocaleString(locale, { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  // src/client/i18n.js
  var DICT = {
    zh: {
      title: '会议',
      meetingTitle: '会议记录',
      untitled: '未命名会议',
      recording: '录音中',
      statusReady: '就绪',
      statusIdle: '未开始',
      start: '开始新会议',
      stop: '停止',
      copyTranscript: '复制转写',
      copyMinutes: '复制纪要',
      refine: '精修',
      transcript: '对话',
      notes: '笔记',
      myNotes: '我的笔记',
      notesPlaceholder: '边听边记，想到什么写什么…',
      notesHint: '自动保存 · 可以直接粘贴图片',
      noteImage: '笔记图片',
      notesSaved: '已保存',
      notesSaveFailed: '保存失败，请重试',
      askAi: '问 AI',
      askHint: '针对当前会议提问，例如“刚才提到的关键数字是什么？” 回答只依据转写内容。',
      askPlaceholder: '向 AI 提问…',
      askSend: '提问',
      askPending: '正在思考…',
      askFailed: '没有答上来：{reason}',
      speakerMe: '我',
      speakerRemote: '对方',
      speakerRemoteNumbered: '对方 {n}',
      speakerNumbered: '发言人 {n}',
      speakerLabel: '发言人',
      turnCount: '{n} 句',
      minutes: '纪要',
      library: '会议库',
      refresh: '刷新纪要',
      refreshHistory: '刷新列表',
      loading: '读取中…',
      emptyTranscript: '还没有对话记录。点「开始新会议」，然后说话。',
      emptyTitle: '还没有记录',
      engineDown: '会议引擎未启动。刷新页面或检查插件日志。',
      minutesEmpty: '纪要还没生成。点右上方「生成纪要」就可以生成；在「设置 → 常规」可以打开自动生成。',
      minutesEmptyTitle: '纪要尚未生成',
      minutesHint:
        '用 meeting_transcript 读取转写，再用 meeting_write_minutes 提交带原文引用的候选条目；通过核实后写入 minutes.md。',
      autoMinutes: '自动纪要',
      translateModel: '翻译模型',
      translateEffort: '翻译思考',
      translateEffortHint: '关闭最快；字幕场景建议保持关闭，其它档会明显变慢。',
      translateContext: '翻译 / AI 参考上文',
      translateContextHint: '附带前面几句原始转写，供翻译与 AI校正参考，略增延迟；推荐 2 句。',
      aiCorrectLabel: 'AI校正',
      aiCorrectHint:
        '开启后先显示原始转写，再由下方选择的校正模型按提示词校正，删除与新增内容会以红绿上色显示；原文仍保留。翻译开启时，校正与翻译也由该模型在同一次调用中完成。仅处理开启之后的新字幕。',
      aiCorrectModel: '校正模型',
      aiCorrectEffort: '校正思考',
      aiCorrectEffortHint: '关闭最快；字幕场景建议保持关闭，其它档会明显变慢。',
      aiCorrectPromptLabel: '校正提示词',
      aiCorrectPromptHint: '发送给模型的会议背景、人名、术语或整理要求；留空时只纠正明显的识别错误。',
      aiCorrectPromptPlaceholder:
        '本次会议是产品评审，与会人员：张明、李娜。\n术语：……\n请纠正明显的同音错字，统一人名译法，可删去重复的口吃和语气词。不要改变事实、数字和原意；不确定时保留原文。',
      contextOff: '关闭',
      contextLines: '前 {n} 句',
      minutesLanguage: '纪要语言',
      minutesPromptLabel: '纪要附加提示',
      minutesPromptHint: '会原样附加到生成纪要的提示词；可写别名、术语与纠偏要求。',
      minutesPromptPlaceholder:
        '本次为研发/自动化方向的日报会。\n下文出现的与会人员与术语模糊音请尽可能纠偏，同人/同义请归一。\n与会人员：\n1. “张工”=“張さん”；\n2. “贺工”。\n术语：“车铣复合”、“外圆磨”。\n列表之外的名称、术语与同义关系不要擅自改动。',
      generateMinutes: '生成纪要',
      regenerateMinutes: '重新生成纪要',
      minutesGenerating: '生成中…',
      minutesFailed: '生成纪要失败，请稍后重试',
      minutesTimeout: '生成超时，请稍后重试（长会议需要更久）',
      minutesVerified: '引用已核实 · {n} 条',
      minutesPartial: '部分待确认：{n} 条已核实，{pending} 条已在原位批注',
      minutesReview: '待人工确认：{n} 条已在原位批注',
      minutesUnverified: '未校验：没有可用的校验记录',
      minutesStale: '校验已过期：转写、说话人或 AI 校正在这份纪要生成后发生了变更',
      minutesRepaired: '自动修复引用 {n} 处',
      renameSpeaker: '修改姓名',
      nameBook: '名字簿',
      nameBookEmpty: '还没有保存的名字',
      removeName: '移除',
      speakerPlaceholder: '输入姓名',
      micExpectedSpeakers: '麦克风预计人数',
      remoteExpectedSpeakers: '系统声音预计人数',
      speakerTrackHint: '麦克风与系统声音两条轨分别分组，只计实际讲话的人；0 为自动估计，填了就按这个人数分。',
      micSpeaker: '麦克风发言人 {n}',
      remoteSpeaker: '远程端发言人 {n}',
      sourceMic: '麦克风',
      sourceRemote: '系统声音',
      autoLanguage: '自动（会议主导语言）',
      minutesModel: '纪要模型',
      minutesEffort: '纪要思考',
      minutesEffortHint: '默认跟随模型；关闭会更快更省，但纪要质量可能下降。',
      autoModel: '自动',
      effortAuto: '自动（模型默认）',
      effortOff: '关闭',
      effortLow: '低',
      effortHigh: '高',
      effortMax: '最高',
      showRefined: '显示精修',
      refinedShort: '精',
      libraryEmpty: '还没有保存的会议。',
      librarySearchPlaceholder: '搜索标题、项目、标签或全文…',
      libraryProject: '项目',
      libraryProjectAll: '全部项目',
      libraryTags: '标签',
      libraryFrom: '从',
      libraryTo: '到',
      libraryReset: '重置筛选',
      libraryNoMatch: '没有符合条件的会议。',
      libraryCount: '{n} 场会议',
      editInfo: '编辑信息',
      infoTitle: '标题',
      infoTitlePlaceholder: '给这场会议起个名字',
      infoProject: '项目',
      infoProjectPlaceholder: '例如：Q3 路线图',
      infoTags: '标签',
      infoTagsHint: '用逗号或回车分隔',
      infoTagsAdd: '再加一个',
      infoNotes: '备注',
      infoNotesPlaceholder: '会议背景、参会人、后续事项…',
      save: '保存',
      saved: '已保存',
      saving: '保存中…',
      saveFailed: '保存失败：{reason}',
      exportMenu: '导出',
      exportMd: 'Markdown',
      exportJson: 'JSON',
      exportSrt: 'SRT',
      exportTxt: '纯文本',
      exportFailed: '导出失败：{reason}',
      selectAll: '全选',
      selectNone: '取消全选',
      selectMeeting: '选择这场会议',
      deleteSelected: '删除选中',
      deleteConfirm: '确认删除 {n} 场会议？会议目录会被永久删除。',
      confirm: '删除',
      cancel: '取消',
      viewingHistory: '正在查看历史会议',
      backToCurrent: '返回当前',
      badgeMinutes: '纪要',
      badgeMinutesRecut: '精切版有纪要',
      badgeRefined: '精修',
      badgeSpeaker: '分离',
      badgeRecut: '精切',
      badgeTranslated: '翻译',
      diarizeNow: '区分说话人',
      recut: '重新精切',
      recutCreate: '生成精切',
      recutting: '精切中…',
      recutDone: '已生成精切版 {id}',
      recutAiMissed:
        '有 {n} 条原版 AI 校正未在精切版中自动重新应用（精切原文可能已正确，或文字未能对齐）；原版仍保留。',
      recutFailed: '精切失败',
      recutNoModel: '未安装分段模型，无法精切',
      recutNoEngine: '精切所需组件未就绪，请在设置里下载',
      recutNeedsRestart: '分段模型刚装好，重启 DSH 后可用',
      recutHint: '按整场重新切分并重新识别，写入原会议的精切版；再次精切会覆盖它，原会议不变',
      openOriginal: '打开原版',
      openRecut: '打开精切版',
      diarizeAgain: '重新区分',
      diarizeDelete: '删除区分',
      diarizeDeleteConfirm: '确认删除区分结果？',
      diarizingProgress: '区分中 {n}%',
      diarizingStage: '区分中 {n}% · {stage}',
      diarizeStageSegmentation: '分析录音',
      diarizeStageFeatures: '准备声纹特征',
      diarizeStageEmbedding: '提取声纹',
      diarizeStageClustering: '聚类说话人',
      diarizeStageReconstruction: '整理发言片段',
      diarizeStageDone: '完成',
      diarizeCancelled: '已取消说话人区分',
      diarizeTimedOut:
        '区分说话人已超时停止：长时间没有收到进度。请重试；若录音很长，可调大 DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS。',
      diarizeRejected: '区分可信度低，已忽略结果。请检查录音后重试，或手动指定发言人。',
      diarizeRejectedTrack: '{track}轨的区分可信度低，已忽略该轨结果。请检查录音后重试，或手动指定发言人。',
      diarizeDetailHint: '{track}已归属 {assigned}/{units} 句，{unknown} 句待确定，{mixed} 句跨越多个说话人。',
      diarizeDetailTitle:
        '待确定可能来自跨说话人均分、语音覆盖不足或置信度低；可点发言人标签手动指定。跨越多个说话人的整句无法靠模型拆开，建议先“精切”再重新区分。',
      diarizeCountMismatch: '{track}自动识别为 {actual} 人，与预计的 {requested} 人不一致（预计人数仅作核对）。',
      diarizeFailed: '区分失败，请重试',
      diarizeNoModel: '未安装说话人模型',
      speakerUnknown: '未确定',
      speakerEmpty: '还没有区分结果。停止会议后点标题栏的「区分说话人」。',
      speakerAssign: '这句改为',
      speakerMerge: '把「{name}」合并到',
      speakerNew: '新建',
      speakerClear: '未确定',
      speakerHint: '点句子里的发言人标签，可改名、改归属或合并',
      voiceprintMatchingLabel: '会中自动匹配声纹',
      voiceprintMatchingHint:
        '开会时用已保存的声纹异步匹配新字幕；匹配到的已知发言人以临时姓名显示，最终以会后说话人分离结果为准。',
      voiceprintSaved: '已有声纹记录',
      voiceprintSavedHint: '该发言人在当前音轨已有本机保存的声纹模板',
      matchVoiceprints: '匹配声纹',
      matchVoiceprintsHint: '用已保存的声纹匹配当前已区分的发言人',
      voiceprintMatchDone: '已匹配 {matched}/{total} 位发言人',
      voiceprintMatchFailed: '声纹匹配失败',
      voiceprintNoProfiles: '尚未保存任何声纹',
      reasonNeedSpeakers: '请先区分说话人',
      reasonNoSource: '请至少开启一种录音来源（麦克风或系统声音）',
      rememberVoiceprint: '记住此声音',
      rememberVoiceprintHint: '从当前会议中该发言人的高置信度发言提取声纹',
      voiceprintRemembered: '已保存「{name}」的声纹',
      voiceprintRememberFailed: '声纹保存失败（发言太短或模型不可用）',
      voiceprintRemoved: '已移除「{name}」的名称和声纹',
      voiceprintLiveHint: '会中声纹匹配，待会后确认',
      playClip: '播放这句',
      stopClip: '停止播放',
      searchPlaceholder: '搜索对话…',
      searchNoMatch: '无匹配',
      searchPrev: '上一个',
      searchNext: '下一个',
      searchClear: '清除搜索',
      settings: '设置',
      tabRecognition: '识别',
      tabGeneral: '常规',
      tabMeeting: '会议',
      sectionOverview: '速览',
      sectionChapters: '章节',
      sectionQa: '问答',
      sectionMetrics: '指标',
      sectionAll: '全部',
      wordCount: '{n} 字 · 约 {m} 分钟',
      playSpeed: '倍速',
      play: '播放',
      pause: '暂停',
      tabRecognitionAdvanced: '识别（高级）',
      downloadMissing: '下载缺失模型',
      meetingLanguageHint: '多语会议选「自动」逐句识别；单语会议锁定后更稳',
      folderSection: '纪要目录',
      minutesDirLabel: '另存到',
      minutesDirPlaceholder: '留空则只保存在会议目录内',
      minutesDirHint: '填写后，纪要生成时自动另存为 Markdown，按项目分文件夹；已有会议可在会议库里「同步到纪要目录」',
      pickDirectory: '选择…',
      autoClassifyLabel: '自动分类',
      autoClassifyHint: '录完或导入后，用纪要模型读对话记录，自动起标题、定项目和标签',
      syncMinutes: '同步到纪要目录',
      syncMinutesHint: '把 {n} 场会议的纪要另存到设置的目录（未选中则同步全部）',
      syncMinutesDone: '已同步 {n} 场纪要到 {dir}',
      syncMinutesNone: '没有可同步的纪要，或未设置纪要目录',
      minutesSection: '纪要',
      translateSection: '翻译目标',
      importAudio: '导入录音',
      importHint: '选择一个音频文件（mp3 / m4a / wav 等），解码后和麦克风录音走同一套流程',
      importing: '导入中 {index}/{count} · {name} · {pct}%',
      importFailed: '导入 {name} 失败：{reason}',
      badgeImported: '导入',
      tabModels: '模型',
      tabMinutes: '纪要',
      tabTranslate: '翻译',
      tabAi: 'AI校正',
      tabSpeakers: '说话人',
      tabOverlay: '浮窗',
      tabAudio: '音频',
      engineSection: '识别引擎',
      engineLocal: '本地 SenseVoice',
      engineLocalHint: '在本机运行 ONNX 模型，无需网络；首次需下载约 232 MB。',
      engineHttp: 'OpenAI 兼容服务',
      engineHttpHint: '把每段语音发给 OpenAI 兼容的转写服务（omlx、LM Studio、vLLM 等）。',
      engineBaseUrl: '服务地址',
      engineBaseUrlHint: 'http 或 https；会自动接上 /v1/audio/transcriptions。',
      engineModel: '模型',
      engineModelPlaceholder: '留空则从 /v1/models 自动发现',
      engineTimeout: '超时（秒）',
      engineTimeoutHint: '每段识别请求的上限；服务宕机会快速失败。',
      testConnection: '测试连接',
      testing: '测试中…',
      testOk: '连接成功 · {ms} ms · 将使用 {model}',
      testOkNoPick: '连接成功 · {ms} ms · 未发现语音识别模型',
      testModels: '可用模型',
      testFailed: '连接失败',
      recognitionReady: '识别就绪',
      recognitionStatus: '状态：{status}',
      engineBadgeHttp: 'OpenAI 兼容 · {model}',
      engineModelAuto: '自动选择',
      refineSection: '精修',
      refineLabel: '会后二遍识别精修',
      refineSettingHint:
        '开启后可用「精修」按钮对当前或历史会议做二遍识别；识别引擎为 OpenAI 兼容服务时走同一台服务器。',
      refineMax: '精修上限（分钟）',
      refinePromptLabel: '精修提示词',
      refinePromptHint: '上下文、人名、术语、纠错要求；每次二遍识别都会带上。',
      refinePromptPlaceholder:
        '本次会议是产品评审，与会人员：张明、李娜。\n术语：Qwen3-ASR、VAD、精切。\n请纠正同音错字并统一人名译法，不要改变事实和数字。',
      advancedGroup: '高级',
      meetingLanguage: '会议语言',
      meetingLanguageAuto: '自动（多语会议）',
      threadsLabel: '识别线程',
      threadsHint: '本机 ONNX 运行时的 CPU 线程数。',
      overlayEnabledLabel: '显示悬浮字幕',
      overlayEnabledHint: '关闭后不显示悬浮窗；录音、转写、翻译和纪要仍照常运行。',
      overlayScaleLabel: '浮窗大小',
      overlayDragLabel: '可拖动（关闭点击穿透）',
      overlayLinesLabel: '浮窗行数',
      overlayHint: '修改后浮窗会重启；拖动时抓住顶部的小横条。',
      close: '关闭',
      modelsTitle: '本地模型',
      modelCore: '语音识别（必需）',
      modelCoreVadHint: '当前使用 OpenAI 兼容服务，这里只会下载语音分段模型（约 2 MB）。',
      modelDiarization: '说话人分离',
      modelSegmentation: '重新精切分段',
      installed: '已安装',
      missing: '未安装',
      download: '下载',
      downloading: '下载中',
      translateTargets: '翻译目标',
      remoteMeetingLabel: '系统声音（采集电脑内部声音）',
      remoteMeetingHint:
        '开启后电脑输出单独记为系统声音轨，与麦克风分别识别、分别区分说话人。戴耳机最干净；外放时麦克风里重复的那句会自动去掉。下一场会议生效。',
      remoteMeetingOn: '系统声音 · 双轨',
      remoteAudioStarting: '正在准备系统声音采集…首次使用需要允许「音频录制」。',
      remoteAudioReady: '系统声音采集已就绪',
      remoteAudioUnavailable: '此系统不支持系统声音采集（需要 macOS 14.2 或更高版本）。',
      remoteAudioMissing: '系统声音采集组件缺失或不可用。',
      remoteAudioFailed: '系统声音采集不可用：{reason}。请检查「系统设置 → 隐私与安全性 → 音频录制」，然后重试。',
      remoteAudioRetry: '重试系统声音',
      remoteAudioFallback: '系统声音未接入 · 本场仅麦克风',
      sourceGroup: '录音来源',
      micSourceLabel: '麦克风（现场说话）',
      micSourceHint: '关掉后只录电脑里播放的声音（内录），不采集麦克风。下一场会议生效。',
      sourceAtLeastOne: '至少保留一种录音来源。',
      sourcesInGeneral: '录音来源（麦克风 / 系统声音）在「常规」页设置。',
      audioMic: '麦克风',
      audioSystem: '系统声音',
      micDeviceLabel: '输入设备',
      micDeviceDefault: '系统默认',
      micDeviceFallback: '麦克风 {n}',
      micDeviceHint: '下一场会议生效；优先选择离说话人更近的设备。',
      micProcessingLabel: '麦克风处理',
      micProcessingClean: '清晰（关闭降噪）',
      micProcessingRaw: '原始（不做处理）',
      micProcessingCall: '通话（全部开启）',
      micProcessingHint: '清晰档关闭降噪；原始档关闭全部处理。',
      missingCore: '尚未安装语音识别模型',
      missingCoreHint: '请在设置页面下载（约 232 MB）。',
      missingVad: '尚未安装语音分段模型',
      missingVadHint: 'OpenAI 兼容服务也需要它来切分语音；请在设置中下载（约 2 MB）。',
      diarizing: '分离说话人中…',
      refiningProgress: '精修中 {n}%',
      skipped: '未精修：{reason}',
      speaker: '发言人 {n}',
      segments: '{n} 段',
      translatingPending: '翻译补全中 · 还剩 {n} 条',
      translatingFailed: '翻译失败 {n} 条',
      retryTranslate: '重试失败',
      retranslate: '重新翻译',
      retranslateRunning: '重译中 {done}/{total}',
      retranslateCancel: '取消重译',
      retranslateFailed: '重译失败 {n} 条',
      retranslateMissing: '{n} 行缺译文',
      retranslateModel: '重译模型',
      retranslateEffort: '重译思考',
      retranslateEffortHint: '会后重译不怕慢：换成思考模型质量更高；默认跟随模型。',
      retranslateBudget: '重译批量（tokens）',
      retranslateBudgetHint: '单次请求的预估输出上限，越大一次翻的行越多；过大被截断时会自动拆小重试。',
      retranslateHint: '新加的语言不会自动补翻译；用「重新翻译」把整场补成这个语言。',
      retranslateNote: '重译未能开始：{reason}',
      retranslateRecording: '会议进行中，结束后才能重译',
      retranslateNothing: '没有可重译的字幕',
      retranslateNoTargets: '先在设置里选翻译目标',
      retranslateAlready: '已有重译任务在进行',
      engineOfflineHint:
        '引擎未启动，暂时无法下载模型。请查看插件目录下的 engine.log；源码目录安装时，先在该目录执行 pnpm install --prod。',
      overlayOn: '浮窗字幕已开启',
      overlayOff: '浮窗字幕已关闭',
      engineLabel: '引擎 127.0.0.1:{port}',
      reasonOff: '精修已关闭',
      reasonNoModel: '精修模型或服务不可用',
      reasonTooLong: '会议 {minutes} 分钟，超过 {max} 分钟上限',
      reasonFailed: '精修运行失败',
      refineHint: '用二遍识别精修屏幕上的这场会议；历史会议同样可用',
      refineNote: '精修未能开始：{reason}',
      refineDone: '已精修 {id}',
      refineDoneCurrent: '已精修',
      refiningOn: '精修 {id} 中 {n}%',
      refineAlready: '已有精修任务在进行',
      refineRecording: '会议进行中，结束后才能精修',
      refineNoModel: '精修所需的模型或服务不可用',
      refineNoAudio: '这场会议没有可用的录音',
      refineNoCaptions: '没有可精修的字幕',
      refineNoMeeting: '找不到这场会议',
      refineFailed: '精修失败',
      reasonRecording: '录音中，结束后可用',
      reasonRefining: '精修进行中',
      reasonDiarizing: '区分说话人进行中',
      reasonRecutting: '精切进行中',
      reasonRefineOff: '精修已关闭（在设置中开启）',
      reasonNoDiarization: '未安装说话人模型或运行库（设置中下载）',
      reasonNoCaptions: '还没有字幕',
      reasonGenerating: '纪要生成中',
      reasonNoMinutes: '还没有纪要',
      reasonBusy: '有任务进行中',
      reasonOffline: '引擎未启动',
      reasonNoCoreModel: '尚未安装语音识别模型',
      reasonNoVadModel: '尚未安装语音分段模型',
      reasonNoAsrUrl: '未配置语音识别服务地址',
      reasonSelectMeetings: '先选择会议',
      startFailed: '无法开始会议：{reason}',
      deleteFailed: '删除失败：{reason}',
      dismissNotice: '关闭通知',
      librarySearchFailed: '搜索失败：引擎没有应答，请稍后重试。',
      trackSystemTitle: '系统声音轨',
      trackMicTitle: '麦克风轨',
      openSettings: '打开设置',
      failedUnknown: '未知错误（{detail}）',
      settingsSaveFailed: '设置未能保存：{reason}',
    },
    en: {
      title: 'Meeting',
      meetingTitle: 'Meeting notes',
      untitled: 'Untitled meeting',
      recording: 'Recording',
      statusReady: 'Ready',
      statusIdle: 'Not started',
      start: 'New meeting',
      stop: 'Stop',
      copyTranscript: 'Copy transcript',
      copyMinutes: 'Copy minutes',
      refine: 'Refine',
      transcript: 'Dialogue',
      notes: 'Notes',
      myNotes: 'My notes',
      notesPlaceholder: 'Jot things down while listening…',
      notesHint: 'Saved automatically · paste images directly',
      noteImage: 'Note image',
      notesSaved: 'Saved',
      notesSaveFailed: 'Could not save; try again',
      askAi: 'Ask AI',
      askHint: 'Ask about this meeting, e.g. “what were the key figures?” Answers rely only on the transcript.',
      askPlaceholder: 'Ask the AI…',
      askSend: 'Ask',
      askPending: 'Thinking…',
      askFailed: 'No answer: {reason}',
      speakerMe: 'Me',
      speakerRemote: 'Other side',
      speakerRemoteNumbered: 'Other side {n}',
      speakerNumbered: 'Speaker {n}',
      speakerLabel: 'Speaker',
      turnCount: '{n} lines',
      minutes: 'Minutes',
      library: 'Library',
      refresh: 'Refresh minutes',
      refreshHistory: 'Refresh list',
      loading: 'Loading…',
      emptyTranscript: 'No dialogue yet. Press “New meeting” and start talking.',
      emptyTitle: 'Nothing recorded yet',
      engineDown: 'Engine is not running. Reload the page or check the plugin log.',
      minutesEmpty:
        'No minutes yet. Use “Generate minutes” above to create them, or turn on automatic minutes in Settings → General.',
      minutesEmptyTitle: 'No minutes yet',
      minutesHint:
        'Use meeting_transcript to read the meeting, then submit cited claims to meeting_write_minutes. The tool writes minutes.md only after verification.',
      autoMinutes: 'Auto minutes',
      translateModel: 'Translate model',
      translateEffort: 'Translation reasoning',
      translateEffortHint: 'Off is fastest; keep it off for subtitles, other levels are noticeably slower.',
      translateContext: 'Translation / AI context',
      translateContextHint:
        'Send the preceding raw subtitles as context for translation and AI correction; slightly slower. 2 lines works well.',
      aiCorrectLabel: 'AI correction',
      aiCorrectHint:
        'The raw subtitle appears first, then the correction model selected below revises it using your instructions; deleted and added text is shown in red and green while the raw words are kept. With translation on, that same model does both in one call. Only captions spoken after you enable it are revised.',
      aiCorrectModel: 'Correction model',
      aiCorrectEffort: 'Correction thinking',
      aiCorrectEffortHint: 'Off is fastest; keep it off for subtitles, other levels are noticeably slower.',
      aiCorrectPromptLabel: 'Correction prompt',
      aiCorrectPromptHint:
        'Meeting context, names, terms or editing instructions for the model. Leave empty to fix only clear recognition errors.',
      aiCorrectPromptPlaceholder:
        'This is a product review. Participants: Ming Zhang, Li Na.\nTerms: ...\nFix clear homophone errors, use one spelling for each name, and remove repeated stutters or fillers. Do not change facts, numbers or intent; keep the raw wording when unsure.',
      contextOff: 'Off',
      contextLines: 'Previous {n}',
      minutesLanguage: 'Minutes language',
      minutesPromptLabel: 'Extra minutes instructions',
      minutesPromptHint: 'Appended to the minutes prompt; use it for aliases, terms and corrections.',
      minutesPromptPlaceholder:
        'This is a daily stand-up in software/automation.\nFix homophones for the people and terms below wherever possible, and normalise aliases to one form.\nPeople:\n1. "Zhang" = "張さん";\n2. "He".\nTerms: "turn-mill", "cylindrical grinding".\nDo not change names, terms or synonym pairs outside this list.',
      generateMinutes: 'Generate minutes',
      regenerateMinutes: 'Regenerate minutes',
      minutesGenerating: 'Generating…',
      minutesFailed: 'Could not generate minutes; try again later.',
      minutesTimeout: 'Generation timed out; try again later (long meetings take longer).',
      minutesVerified: 'Citations verified · {n} items',
      minutesPartial: 'Some need review: {n} verified, {pending} annotated in place',
      minutesReview: 'Needs review: {n} items annotated in place',
      minutesUnverified: 'Not verified: this minutes file has no usable verification record',
      minutesStale:
        'Verification is stale: the transcript, a speaker or AI corrections changed after these minutes were generated',
      minutesRepaired: 'Citations repaired automatically: {n}',
      renameSpeaker: 'Rename',
      nameBook: 'Name book',
      nameBookEmpty: 'No saved names yet',
      removeName: 'Remove',
      speakerPlaceholder: 'Name',
      micExpectedSpeakers: 'Microphone expected speakers',
      remoteExpectedSpeakers: 'System audio expected speakers',
      speakerTrackHint:
        'The microphone and system-audio tracks are grouped separately, counting only people who actually speak. 0 = automatic; a value is used as the exact count.',
      micSpeaker: 'Microphone speaker {n}',
      remoteSpeaker: 'Remote-end speaker {n}',
      sourceMic: 'Microphone',
      sourceRemote: 'System audio',
      autoLanguage: 'Auto (meeting language)',
      minutesModel: 'Minutes model',
      minutesEffort: 'Minutes reasoning',
      minutesEffortHint: 'Follows the model by default; off is faster and cheaper but may reduce quality.',
      autoModel: 'Auto',
      effortAuto: 'Auto (model default)',
      effortOff: 'Off',
      effortLow: 'Low',
      effortHigh: 'High',
      effortMax: 'Max',
      showRefined: 'Show refined',
      refinedShort: 'R',
      libraryEmpty: 'No saved meetings yet.',
      librarySearchPlaceholder: 'Search titles, projects, tags or text…',
      libraryProject: 'Project',
      libraryProjectAll: 'All projects',
      libraryTags: 'Tags',
      libraryFrom: 'From',
      libraryTo: 'To',
      libraryReset: 'Reset filters',
      libraryNoMatch: 'No meetings match these filters.',
      libraryCount: '{n} meetings',
      editInfo: 'Edit details',
      infoTitle: 'Title',
      infoTitlePlaceholder: 'Name this meeting',
      infoProject: 'Project',
      infoProjectPlaceholder: 'e.g. Q3 roadmap',
      infoTags: 'Tags',
      infoTagsHint: 'Separate with commas or Enter',
      infoTagsAdd: 'Add another',
      infoNotes: 'Notes',
      infoNotesPlaceholder: 'Context, attendees, follow-ups…',
      save: 'Save',
      saved: 'Saved',
      saving: 'Saving…',
      saveFailed: 'Could not save: {reason}',
      exportMenu: 'Export',
      exportMd: 'Markdown',
      exportJson: 'JSON',
      exportSrt: 'SRT',
      exportTxt: 'Plain text',
      exportFailed: 'Export failed: {reason}',
      selectAll: 'Select all',
      selectNone: 'Clear selection',
      selectMeeting: 'Select this meeting',
      deleteSelected: 'Delete selected',
      deleteConfirm: 'Delete {n} meetings? Their folders are removed permanently.',
      confirm: 'Delete',
      cancel: 'Cancel',
      viewingHistory: 'Viewing a saved meeting',
      backToCurrent: 'Back to current',
      badgeMinutes: 'minutes',
      badgeMinutesRecut: 'the re-cut has minutes',
      badgeRefined: 'refined',
      badgeSpeaker: 'speakers',
      badgeRecut: 're-cut',
      badgeTranslated: 'translated',
      diarizeNow: 'Separate speakers',
      recut: 'Re-cut',
      recutCreate: 'Generate re-cut',
      recutting: 'Re-cutting…',
      recutDone: 're-cut version {id} created',
      recutAiMissed:
        '{n} original AI corrections were not reapplied in the re-cut (its fresh raw text may already be correct, or the wording did not line up). The original keeps them.',
      recutFailed: 'Re-cut failed',
      recutNoModel: 'Segmentation model missing',
      recutNoEngine: 'The re-cut component is not ready; download it in Settings',
      recutNeedsRestart: 'Model installed; restart DSH to use it',
      recutHint:
        'Re-segments and re-transcribes the whole recording into the original meeting’s re-cut; a second run replaces it, the original is kept',
      openOriginal: 'Open original',
      openRecut: 'Open re-cut',
      diarizeAgain: 'Separate again',
      diarizeDelete: 'Delete speakers',
      diarizeDeleteConfirm: 'Delete the speaker labels?',
      diarizingProgress: 'Separating {n}%',
      diarizingStage: 'Separating {n}% · {stage}',
      diarizeStageSegmentation: 'analysing audio',
      diarizeStageFeatures: 'preparing voice features',
      diarizeStageEmbedding: 'extracting voiceprints',
      diarizeStageClustering: 'clustering speakers',
      diarizeStageReconstruction: 'building turns',
      diarizeStageDone: 'finishing',
      diarizeCancelled: 'Speaker separation cancelled',
      diarizeTimedOut:
        'Speaker separation stopped after making no progress for too long. Retry, or increase DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS for very long recordings.',
      diarizeRejected:
        'The split was not trustworthy, so nothing was stored. Check the recording and try again, or assign speakers manually.',
      diarizeRejectedTrack:
        'The {track} split was not trustworthy, so that track’s labels were not stored. Check the recording and try again, or assign speakers manually.',
      diarizeDetailHint:
        '{track}Assigned {assigned}/{units} captions; {unknown} need review and {mixed} span multiple speakers.',
      diarizeDetailTitle:
        'Unassigned lines may be ties, have too little diarized speech, or low confidence. Click a speaker chip to assign them manually. A caption spanning speakers cannot be split by the model; generate a re-cut and separate again for finer lines.',
      diarizeCountMismatch:
        '{track}Automatic separation found {actual} speakers, not the expected {requested}. The expected count is only checked, not enforced.',
      diarizeFailed: 'Speaker separation failed; try again',
      diarizeNoModel: 'Speaker model is not installed',
      speakerUnknown: 'Unknown',
      speakerEmpty: 'No speaker labels yet. Stop the meeting, then press “Separate speakers” in the header.',
      speakerAssign: 'This caption',
      speakerMerge: 'Merge “{name}” into',
      speakerNew: 'New',
      speakerClear: 'Unknown',
      speakerHint: 'Click a speaker chip to rename it, reassign this caption, or merge speakers',
      voiceprintMatchingLabel: 'Match voiceprints during meetings',
      voiceprintMatchingHint:
        'New captions are matched asynchronously against saved voiceprints during a meeting. Known speakers are shown with a provisional name; post-meeting speaker separation remains the final result.',
      voiceprintSaved: 'Voiceprint saved',
      voiceprintSavedHint: 'A local voiceprint template already exists for this speaker on this track',
      matchVoiceprints: 'Match voiceprints',
      matchVoiceprintsHint: 'Match the speakers already separated in this meeting against saved voiceprints',
      voiceprintMatchDone: 'Matched {matched}/{total} speakers',
      voiceprintMatchFailed: 'Voiceprint matching failed',
      voiceprintNoProfiles: 'No saved voiceprints yet',
      reasonNeedSpeakers: 'Separate speakers first',
      reasonNoSource: 'Turn on the microphone or system audio first',
      rememberVoiceprint: 'Remember this voice',
      rememberVoiceprintHint: 'Extract a voiceprint from this speaker’s high-confidence speech in this meeting',
      voiceprintRemembered: 'Saved the voiceprint for “{name}”',
      voiceprintRememberFailed: 'Could not save the voiceprint (too little speech or model unavailable)',
      voiceprintRemoved: 'Removed the name and voiceprint for “{name}”',
      voiceprintLiveHint: 'Live voiceprint match; confirmed after the meeting',
      playClip: 'Play this caption',
      stopClip: 'Stop playback',
      searchPlaceholder: 'Search dialogue…',
      searchNoMatch: 'No match',
      searchPrev: 'Previous',
      searchNext: 'Next',
      searchClear: 'Clear search',
      settings: 'Settings',
      tabRecognition: 'Recognition',
      tabGeneral: 'General',
      tabMeeting: 'Meeting',
      sectionOverview: 'Overview',
      sectionChapters: 'Chapters',
      sectionQa: 'Q&A',
      sectionMetrics: 'Figures',
      sectionAll: 'All',
      wordCount: '{n} characters · about {m} min',
      playSpeed: 'Speed',
      play: 'Play',
      pause: 'Pause',
      tabRecognitionAdvanced: 'Recognition (advanced)',
      downloadMissing: 'Download missing model',
      meetingLanguageHint:
        '“Auto” detects per line for mixed-language meetings; locking one language is steadier for a single-language one',
      folderSection: 'Minutes folder',
      minutesDirLabel: 'Save copies to',
      minutesDirPlaceholder: 'empty keeps minutes inside the meeting folder',
      minutesDirHint:
        'When set, minutes are also saved as Markdown under a folder per project as they are generated; “Sync minutes” in the library copies existing ones',
      pickDirectory: 'Choose…',
      autoClassifyLabel: 'Automatic classification',
      autoClassifyHint:
        'After a recording or import, the minutes model reads the dialogue and sets a title, project and tags',
      syncMinutes: 'Sync minutes to folder',
      syncMinutesHint: 'Copy the minutes of {n} meetings to the configured folder (all when none is selected)',
      syncMinutesDone: 'Synced {n} minutes to {dir}',
      syncMinutesNone: 'Nothing to sync, or no minutes folder is set',
      minutesSection: 'Minutes',
      translateSection: 'Translation targets',
      importAudio: 'Import recording',
      importHint:
        'Pick an audio file (mp3 / m4a / wav …); it is decoded here and goes through the same pipeline as a microphone recording',
      importing: 'Importing {index}/{count} · {name} · {pct}%',
      importFailed: 'Importing {name} failed: {reason}',
      badgeImported: 'Imported',
      tabModels: 'Models',
      tabMinutes: 'Minutes',
      tabTranslate: 'Translation',
      tabAi: 'AI correction',
      tabSpeakers: 'Speakers',
      tabOverlay: 'Overlay',
      tabAudio: 'Audio',
      engineSection: 'Recognition engine',
      engineLocal: 'Local SenseVoice',
      engineLocalHint: 'Runs the ONNX model on this machine, offline; about 232 MB to download first.',
      engineHttp: 'OpenAI-compatible server',
      engineHttpHint:
        'Sends each speech segment to an OpenAI-compatible transcription server (omlx, LM Studio, vLLM, …).',
      engineBaseUrl: 'Server URL',
      engineBaseUrlHint: 'http or https; /v1/audio/transcriptions is appended.',
      engineModel: 'Model',
      engineModelPlaceholder: 'Empty: discovered from /v1/models',
      engineTimeout: 'Timeout (s)',
      engineTimeoutHint: 'Per-segment request limit; a down server fails fast.',
      testConnection: 'Test connection',
      testing: 'Testing…',
      testOk: 'Connected · {ms} ms · will use {model}',
      testOkNoPick: 'Connected · {ms} ms · no speech model found',
      testModels: 'Available models',
      testFailed: 'Connection failed',
      recognitionReady: 'Recognition ready',
      recognitionStatus: 'Status: {status}',
      engineBadgeHttp: 'OpenAI-compatible · {model}',
      engineModelAuto: 'auto',
      refineSection: 'Refinement',
      refineLabel: 'Second-pass refinement after the meeting',
      refineSettingHint:
        'Enables the Refine button for the live or a saved meeting; with an OpenAI-compatible engine the same server is used.',
      refineMax: 'Refine limit (minutes)',
      refinePromptLabel: 'Refinement prompt',
      refinePromptHint: 'Context, names, terms and correction rules; sent with every second pass.',
      refinePromptPlaceholder:
        'This is a product review. Participants: Ming Zhang, Li Na.\nTerms: Qwen3-ASR, VAD, re-cut.\nFix homophone errors and use one spelling for each name; do not change facts or numbers.',
      advancedGroup: 'Advanced',
      meetingLanguage: 'Meeting language',
      meetingLanguageAuto: 'Auto (multilingual meeting)',
      threadsLabel: 'Recognition threads',
      threadsHint: 'CPU threads for the local ONNX runtime.',
      overlayEnabledLabel: 'Show floating captions',
      overlayEnabledHint:
        'When off, the floating window stays hidden. Recording, transcription, translation and minutes still run.',
      overlayScaleLabel: 'Overlay size',
      overlayDragLabel: 'Draggable (turns off click-through)',
      overlayLinesLabel: 'Overlay lines',
      overlayHint: 'The overlay restarts after a change; drag it by the small bar at the top.',
      close: 'Close',
      modelsTitle: 'Local models',
      modelCore: 'Speech recognition (required)',
      modelCoreVadHint: 'With the OpenAI-compatible engine this downloads only the voice activity model (about 2 MB).',
      modelDiarization: 'Speaker separation',
      modelSegmentation: 'Re-cut segmentation',
      installed: 'installed',
      missing: 'missing',
      download: 'Download',
      downloading: 'Downloading',
      translateTargets: 'Translation targets',
      remoteMeetingLabel: 'System audio (capture computer output)',
      remoteMeetingHint:
        'The computer output is recorded as a separate system-audio track, transcribed and separated independently from the microphone. Headphones are cleanest; when playing through speakers the duplicated microphone echo is removed automatically. Applies to the next meeting.',
      remoteMeetingOn: 'System audio · two tracks',
      remoteAudioStarting: 'Preparing system audio capture… the first use asks for Audio Recording permission.',
      remoteAudioReady: 'System audio capture is ready',
      remoteAudioUnavailable: 'System audio capture is not available on this OS (macOS 14.2 or later is required).',
      remoteAudioMissing: 'The system audio capture helper is missing or unavailable.',
      remoteAudioFailed:
        'System audio capture is unavailable: {reason}. Check System Settings → Privacy & Security → Audio Recording, then retry.',
      remoteAudioRetry: 'Retry system audio',
      remoteAudioFallback: 'System audio not connected · microphone only',
      sourceGroup: 'Recording sources',
      micSourceLabel: 'Microphone (people in the room)',
      micSourceHint:
        'Off records only what the computer plays (system audio), with no microphone capture. Applies to the next meeting.',
      sourceAtLeastOne: 'Keep at least one recording source on.',
      sourcesInGeneral: 'Recording sources (microphone / system audio) are on the General page.',
      audioMic: 'Microphone',
      audioSystem: 'System audio',
      micDeviceLabel: 'Input device',
      micDeviceDefault: 'System default',
      micDeviceFallback: 'Microphone {n}',
      micDeviceHint: 'Applies from the next meeting; a microphone closer to the speakers is better.',
      micProcessingLabel: 'Microphone processing',
      micProcessingClean: 'Clean (no noise suppression)',
      micProcessingRaw: 'Raw (no processing)',
      micProcessingCall: 'Call (everything on)',
      micProcessingHint: 'Clean turns only noise suppression off; Raw applies nothing.',
      missingCore: 'Speech recognition model is missing',
      missingCoreHint: 'Download it from Settings (about 232 MB).',
      missingVad: 'Voice activity model is missing',
      missingVadHint:
        'The OpenAI-compatible engine still needs it to segment speech; download it in Settings (about 2 MB).',
      diarizing: 'Separating speakers…',
      refiningProgress: 'Refining {n}%',
      skipped: 'Not refined: {reason}',
      speaker: 'Speaker {n}',
      segments: '{n} captions',
      translatingPending: 'Translating · {n} left',
      translatingFailed: '{n} translations failed',
      retryTranslate: 'Retry failed',
      retranslate: 'Retranslate',
      retranslateRunning: 'Retranslating {done}/{total}',
      retranslateCancel: 'Cancel retranslation',
      retranslateFailed: '{n} retranslations failed',
      retranslateMissing: '{n} lines without a translation',
      retranslateModel: 'Retranslate model',
      retranslateEffort: 'Retranslation reasoning',
      retranslateEffortHint:
        'A finished meeting can afford to be slow: a thinking model gives better results. Default follows the model.',
      retranslateBudget: 'Retranslate batch (tokens)',
      retranslateBudgetHint:
        'Estimated output per request; bigger means more lines at once, and a truncated reply is split and retried.',
      retranslateHint:
        'A newly added language is not backfilled automatically; use Retranslate to cover the whole meeting.',
      retranslateNote: 'Retranslation did not start: {reason}',
      retranslateRecording: 'The meeting is still being recorded',
      retranslateNothing: 'No captions to retranslate',
      retranslateNoTargets: 'Pick a translation target first',
      retranslateAlready: 'A retranslation is already running',
      engineOfflineHint:
        'The engine is not running, so models cannot be downloaded. Check engine.log in the plugin folder; for a source-directory install, run pnpm install --prod there first.',
      overlayOn: 'Floating captions on',
      overlayOff: 'Floating captions off',
      engineLabel: 'Engine 127.0.0.1:{port}',
      reasonOff: 'Refinement is off',
      reasonNoModel: 'Refinement model or server unavailable',
      reasonTooLong: 'Meeting is {minutes} min, over the {max} min limit',
      reasonFailed: 'Refinement failed',
      refineHint: 'Re-recognise and refine the meeting on screen with a second pass; saved meetings work too',
      refineNote: 'Refinement did not start: {reason}',
      refineDone: 'Refined {id}',
      refineDoneCurrent: 'Refined',
      refiningOn: 'Refining {id} {n}%',
      refineAlready: 'A refinement is already running',
      refineRecording: 'The meeting is still being recorded',
      refineNoModel: 'The refinement model or server is unavailable',
      refineNoAudio: 'This meeting has no recording',
      refineNoCaptions: 'No captions to refine',
      refineNoMeeting: 'Meeting not found',
      refineFailed: 'refinement failed',
      reasonRecording: 'Recording; available after it stops',
      reasonRefining: 'Refinement is running',
      reasonDiarizing: 'Speaker separation is running',
      reasonRecutting: 'A re-cut is running',
      reasonRefineOff: 'Refinement is off (enable it in Settings)',
      reasonNoDiarization: 'Speaker model or runtime is missing (download it in Settings)',
      reasonNoCaptions: 'No captions yet',
      reasonGenerating: 'Minutes are being generated',
      reasonNoMinutes: 'No minutes yet',
      reasonBusy: 'A job is running',
      reasonOffline: 'Engine is not running',
      reasonNoCoreModel: 'Speech recognition model is missing',
      reasonNoVadModel: 'Speech segmentation model is missing',
      reasonNoAsrUrl: 'The transcription server address is not set',
      reasonSelectMeetings: 'Select meetings first',
      startFailed: 'Could not start the meeting: {reason}',
      deleteFailed: 'Could not delete: {reason}',
      dismissNotice: 'Dismiss notification',
      librarySearchFailed: 'Search failed: the engine did not answer. Try again later.',
      trackSystemTitle: 'System audio track',
      trackMicTitle: 'Microphone track',
      openSettings: 'Open settings',
      failedUnknown: 'Unknown error ({detail})',
      settingsSaveFailed: 'Settings could not be saved: {reason}',
    },
    ja: {
      title: '会議',
      meetingTitle: '会議ノート',
      untitled: '無題の会議',
      recording: '録音中',
      statusReady: '準備完了',
      statusIdle: '未開始',
      start: '新しい会議',
      stop: '停止',
      copyTranscript: '文字起こしをコピー',
      copyMinutes: '議事録をコピー',
      refine: '再認識',
      transcript: '対話',
      notes: 'メモ',
      myNotes: '自分のメモ',
      notesPlaceholder: '聞きながらメモを取る…',
      notesHint: '自動保存 · 画像を直接貼り付けられます',
      noteImage: 'メモの画像',
      notesSaved: '保存しました',
      notesSaveFailed: '保存に失敗しました。もう一度お試しください',
      askAi: 'AI に質問',
      askHint: 'この会議について質問できます（例：「さっきの重要な数字は？」）。回答は文字起こしだけに基づきます。',
      askPlaceholder: 'AI に質問…',
      askSend: '質問',
      askPending: '考えています…',
      askFailed: '回答できませんでした：{reason}',
      speakerMe: '自分',
      speakerRemote: '相手',
      speakerRemoteNumbered: '相手 {n}',
      speakerNumbered: '発言者 {n}',
      speakerLabel: '発言者',
      turnCount: '{n} 行',
      minutes: '議事録',
      library: 'ライブラリ',
      refresh: '更新',
      refreshHistory: '一覧を更新',
      loading: '読み込み中…',
      emptyTranscript: '対話はまだありません。「新しい会議」を押して話してください。',
      emptyTitle: 'まだ記録がありません',
      engineDown: 'エンジンが起動していません。ページを再読み込みするか、プラグインのログを確認してください。',
      minutesEmpty: '議事録は生成中か、まだありません。チャットで DSH に依頼することもできます。',
      minutesEmptyTitle: '議事録はまだありません',
      minutesHint:
        'meeting_transcript で会議を読み、原文引用付きの項目を meeting_write_minutes に渡してください。検証後に minutes.md へ書き込まれます。',
      autoMinutes: '自動議事録',
      translateModel: '翻訳モデル',
      translateEffort: '翻訳の思考',
      translateEffortHint: 'オフが最速です。字幕ではオフ推奨、他の段階は明らかに遅くなります。',
      translateContext: '翻訳 / AI の参照文脈',
      translateContextHint: '直前の原文を翻訳と AI 補正の参考として送ります。少し遅くなります。2 件がおすすめです。',
      aiCorrectLabel: 'AI 補正',
      aiCorrectHint:
        '元の字幕を先に表示し、下で選んだ補正モデルが指示に沿って補正します。削除は赤、追加は緑で示し、元の文字も残します。翻訳が有効な場合はそのモデルが同じ呼び出しで補正と翻訳を行います。有効にした後に話した字幕だけが対象です。',
      aiCorrectModel: '補正モデル',
      aiCorrectEffort: '補正の思考',
      aiCorrectEffortHint: 'オフが最速です。字幕ではオフ推奨、他の段階は明らかに遅くなります。',
      aiCorrectPromptLabel: '補正プロンプト',
      aiCorrectPromptHint:
        '会議の背景、人名、用語、整文の指示をモデルに渡します。空欄なら明確な認識エラーのみ補正します。',
      aiCorrectPromptPlaceholder:
        '製品レビューの会議です。参加者：張明、李娜。\n用語：……\n明確な同音異字を直し、人名の表記を統一し、繰り返しのどもりや不要なフィラーは削除して構いません。事実・数字・意図は変えず、確信がなければ原文のままにしてください。',
      contextOff: 'オフ',
      contextLines: '直前 {n} 件',
      minutesLanguage: '議事録の言語',
      minutesPromptLabel: '議事録の追加指示',
      minutesPromptHint: '議事録生成のプロンプトにそのまま追加されます。別名や用語の修正に使えます。',
      minutesPromptPlaceholder:
        '本回はソフトウェア開発/自動化の日報会です。\n以下の参加者と用語の同音誤りはできるだけ補正し、同一人物/同義は一つに統一してください。\n参加者：\n1. 「張工」＝「張さん」；\n2. 「贺工」。\n用語：「車銑複合」、「外円研削」。\nリスト外の名前・用語・同義関係は変更しないでください。',
      generateMinutes: '議事録を生成',
      regenerateMinutes: '議事録を再生成',
      minutesGenerating: '生成中…',
      minutesFailed: '議事録の生成に失敗しました。後でもう一度お試しください。',
      minutesTimeout: '生成がタイムアウトしました。後でもう一度お試しください（長い会議ほど時間がかかります）。',
      minutesVerified: '引用を検証済み · {n} 件',
      minutesPartial: '一部確認待ち：{n} 件を検証済み、{pending} 件は本文中に注記',
      minutesReview: '確認待ち：{n} 件を本文中に注記',
      minutesUnverified: '未検証：利用できる検証記録がありません',
      minutesStale: '検証が古くなっています：議事録の生成後に文字起こし、話者、または AI 補正が変更されました',
      minutesRepaired: '引用を自動修正：{n} 件',
      renameSpeaker: '名前を変更',
      nameBook: '名前帳',
      nameBookEmpty: '保存された名前はまだありません',
      removeName: '削除',
      speakerPlaceholder: '名前',
      micExpectedSpeakers: 'マイクの想定人数',
      remoteExpectedSpeakers: 'システム音声の想定人数',
      speakerTrackHint:
        'マイクとシステム音声の 2 本のトラックを別々に分けます。数えるのは実際に話した人だけです。0 は自動、値を入れるとその人数で分けます。',
      micSpeaker: 'マイク側話者 {n}',
      remoteSpeaker: 'リモート話者 {n}',
      sourceMic: 'マイク',
      sourceRemote: 'システム音声',
      autoLanguage: '自動（会議の言語）',
      minutesModel: '議事録モデル',
      minutesEffort: '議事録の思考',
      minutesEffortHint: '既定はモデルに従います。オフは速く安い代わりに品質が下がる場合があります。',
      autoModel: '自動',
      effortAuto: '自動（モデルの既定）',
      effortOff: 'オフ',
      effortLow: '低',
      effortHigh: '高',
      effortMax: '最高',
      showRefined: '再認識文を表示',
      refinedShort: '再',
      libraryEmpty: '保存された会議はまだありません。',
      librarySearchPlaceholder: 'タイトル・プロジェクト・タグ・本文を検索…',
      libraryProject: 'プロジェクト',
      libraryProjectAll: 'すべてのプロジェクト',
      libraryTags: 'タグ',
      libraryFrom: '開始日',
      libraryTo: '終了日',
      libraryReset: 'フィルタを解除',
      libraryNoMatch: '条件に合う会議はありません。',
      libraryCount: '{n} 件の会議',
      editInfo: '情報を編集',
      infoTitle: 'タイトル',
      infoTitlePlaceholder: 'この会議に名前を付ける',
      infoProject: 'プロジェクト',
      infoProjectPlaceholder: '例：Q3 ロードマップ',
      infoTags: 'タグ',
      infoTagsHint: 'カンマか Enter で区切る',
      infoTagsAdd: '追加',
      infoNotes: 'メモ',
      infoNotesPlaceholder: '背景、参加者、今後の作業…',
      save: '保存',
      saved: '保存しました',
      saving: '保存中…',
      saveFailed: '保存できませんでした：{reason}',
      exportMenu: 'エクスポート',
      exportMd: 'Markdown',
      exportJson: 'JSON',
      exportSrt: 'SRT',
      exportTxt: 'プレーンテキスト',
      exportFailed: 'エクスポートに失敗：{reason}',
      selectAll: 'すべて選択',
      selectNone: '選択を解除',
      selectMeeting: 'この会議を選択',
      deleteSelected: '選択を削除',
      deleteConfirm: '{n} 件の会議を削除しますか？フォルダは完全に削除されます。',
      confirm: '削除',
      cancel: 'キャンセル',
      viewingHistory: '保存済みの会議を表示中',
      backToCurrent: '現在に戻る',
      badgeMinutes: '議事録',
      badgeMinutesRecut: '再分割版に議事録があります',
      badgeRefined: '再認識',
      badgeSpeaker: '話者',
      badgeRecut: '再分割',
      badgeTranslated: '翻訳',
      diarizeNow: '話者を分ける',
      recut: '再分割',
      recutCreate: '再分割を生成',
      recutting: '再分割中…',
      recutDone: '再分割版 {id} を作成しました',
      recutAiMissed:
        '{n} 件の元版 AI 補正は再分割版に自動適用されませんでした（新しい原文がすでに正しいか、文字列が対応しなかったため）。元版には保持されています。',
      recutFailed: '再分割に失敗しました',
      recutNoModel: 'セグメンテーションモデルがありません',
      recutNoEngine: '再分割に必要なコンポーネントが未準備です。設定からダウンロードしてください',
      recutNeedsRestart: 'モデルを追加しました。DSH の再起動後に使えます',
      recutHint:
        '録音全体を切り直して再認識し、元の会議の再分割版に書き込みます。再実行すると上書きされ、元の会議は残ります',
      openOriginal: '元を開く',
      openRecut: '再分割版を開く',
      diarizeAgain: 'もう一度分ける',
      diarizeDelete: '話者を削除',
      diarizeDeleteConfirm: '話者の区別を削除しますか？',
      diarizingProgress: '分離中 {n}%',
      diarizingStage: '分離中 {n}% · {stage}',
      diarizeStageSegmentation: '音声を分析中',
      diarizeStageFeatures: '声紋特徴を準備中',
      diarizeStageEmbedding: '声紋を抽出中',
      diarizeStageClustering: '話者をクラスタリング中',
      diarizeStageReconstruction: '発言区間を整理中',
      diarizeStageDone: '完了',
      diarizeCancelled: '話者の区別をキャンセルしました',
      diarizeTimedOut:
        '話者の区別は長時間進捗がなかったため停止しました。再試行するか、非常に長い録音では DSH_MEETING_DIARIZE_IDLE_TIMEOUT_MS を増やしてください。',
      diarizeRejected:
        '分離の信頼度が低いため保存しませんでした。録音を確認して再試行するか、手動で話者を指定してください。',
      diarizeRejectedTrack:
        '{track}トラックの分離の信頼度が低いため、その結果を保存しませんでした。録音を確認して再試行するか、手動で話者を指定してください。',
      diarizeDetailHint:
        '{track}{units} 行中 {assigned} 行を割り当て済み、{unknown} 行が未確定、{mixed} 行が複数話者にまたがっています。',
      diarizeDetailTitle:
        '未確定は、話者が均等に分かれた・声紋でカバーされた音声が少ない・信頼度が低いことが原因です。発言者ラベルを押して手動で指定できます。複数話者にまたがる 1 行はモデルでは分割できないため、再分割してから再度分けることをおすすめします。',
      diarizeCountMismatch:
        '{track}自動分離では {actual} 人と判定されました（想定 {requested} 人）。想定人数は照合用で、強制はしません。',
      diarizeFailed: '話者分離に失敗しました。再試行してください',
      diarizeNoModel: '話者モデルが未導入です',
      speakerUnknown: '未定',
      speakerEmpty: 'まだ話者の区別がありません。会議を停止し、ヘッダーの「話者を分ける」を押してください。',
      speakerAssign: 'この行を',
      speakerMerge: '「{name}」を統合',
      speakerNew: '新規',
      speakerClear: '未定',
      speakerHint: '話者タグをクリックすると、改名・この行の変更・統合ができます',
      voiceprintMatchingLabel: '会中に声紋を自動照合',
      voiceprintMatchingHint:
        '会議中、新しく確定した字幕を保存済みの声紋と非同期に照合します。一致した既知の話者は仮の名前で表示され、会議後の話者分離結果が優先されます。',
      voiceprintSaved: '声紋の記録あり',
      voiceprintSavedHint: 'この話者の声紋テンプレートがこの音声トラックに保存されています',
      matchVoiceprints: '声紋を照合',
      matchVoiceprintsHint: '保存済みの声紋で、この会議の区別済み話者を照合',
      voiceprintMatchDone: '{matched}/{total} 人の話者を照合しました',
      voiceprintMatchFailed: '声紋の照合に失敗しました',
      voiceprintNoProfiles: '保存済みの声紋がありません',
      reasonNeedSpeakers: '先に話者を分けてください',
      reasonNoSource: 'マイクかシステム音声をオンにしてください',
      rememberVoiceprint: 'この声を記憶',
      rememberVoiceprintHint: 'この会議の当該話者の高信頼発言から声紋を抽出',
      voiceprintRemembered: '「{name}」の声紋を保存しました',
      voiceprintRememberFailed: '声紋を保存できませんでした（発言が短いか、モデルがありません）',
      voiceprintRemoved: '「{name}」の名前と声紋を削除しました',
      voiceprintLiveHint: '会中の声紋照合（会議後に確定）',
      playClip: 'この行を再生',
      stopClip: '再生を止める',
      searchPlaceholder: '対話を検索…',
      searchNoMatch: '該当なし',
      searchPrev: '前へ',
      searchNext: '次へ',
      searchClear: '検索をクリア',
      settings: '設定',
      tabRecognition: '認識',
      tabGeneral: '一般',
      tabMeeting: '会議',
      sectionOverview: '概要',
      sectionChapters: '章立て',
      sectionQa: '質疑',
      sectionMetrics: '指標',
      sectionAll: 'すべて',
      wordCount: '{n} 文字 · 約 {m} 分',
      playSpeed: '速度',
      play: '再生',
      pause: '一時停止',
      tabRecognitionAdvanced: '認識（上級）',
      downloadMissing: '不足モデルをダウンロード',
      meetingLanguageHint: '多言語の会議は「自動」で行ごとに判定、単一言語なら固定した方が安定します',
      folderSection: '議事録フォルダ',
      minutesDirLabel: '保存先',
      minutesDirPlaceholder: '空欄なら会議フォルダ内のみ',
      minutesDirHint:
        '設定すると、議事録の生成時にプロジェクト別フォルダへ Markdown として保存します。既存の会議はライブラリの「議事録を同期」でコピーできます',
      pickDirectory: '選択…',
      autoClassifyLabel: '自動分類',
      autoClassifyHint: '録音・読み込み後、議事録モデルが対話を読んでタイトル・プロジェクト・タグを設定します',
      syncMinutes: '議事録をフォルダへ同期',
      syncMinutesHint: '{n} 件の議事録を設定フォルダへコピーします（未選択ならすべて）',
      syncMinutesDone: '{n} 件の議事録を {dir} へ同期しました',
      syncMinutesNone: '同期できる議事録がないか、フォルダが未設定です',
      minutesSection: '議事録',
      translateSection: '翻訳先',
      importAudio: '録音を読み込む',
      importHint: '音声ファイル（mp3 / m4a / wav など）を選ぶと、ここでデコードしてマイク録音と同じ流れで処理します',
      importing: '読み込み中 {index}/{count} · {name} · {pct}%',
      importFailed: '{name} の読み込みに失敗：{reason}',
      badgeImported: '読み込み',
      tabModels: 'モデル',
      tabMinutes: '議事録',
      tabTranslate: '翻訳',
      tabAi: 'AI 補正',
      tabSpeakers: '話者',
      tabOverlay: 'オーバーレイ',
      tabAudio: '音声',
      engineSection: '認識エンジン',
      engineLocal: 'ローカル SenseVoice',
      engineLocalHint: 'この PC で ONNX モデルを実行します。オフライン可。初回は約 232 MB のダウンロードが必要です。',
      engineHttp: 'OpenAI 互換サーバー',
      engineHttpHint: '各セグメントを OpenAI 互換の文字起こしサーバー（omlx、LM Studio、vLLM など）へ送ります。',
      engineBaseUrl: 'サーバー URL',
      engineBaseUrlHint: 'http または https。/v1/audio/transcriptions を補って呼びます。',
      engineModel: 'モデル',
      engineModelPlaceholder: '空欄で /v1/models から自動選択',
      engineTimeout: 'タイムアウト（秒）',
      engineTimeoutHint: '1 セグメントあたりの要求上限。停止中のサーバーでは早く失敗します。',
      testConnection: '接続をテスト',
      testing: 'テスト中…',
      testOk: '接続成功 · {ms} ms · {model} を使用',
      testOkNoPick: '接続成功 · {ms} ms · 音声モデルが見つかりません',
      testModels: '利用可能なモデル',
      testFailed: '接続失敗',
      recognitionReady: '認識準備完了',
      recognitionStatus: '状態：{status}',
      engineBadgeHttp: 'OpenAI 互換 · {model}',
      engineModelAuto: '自動選択',
      refineSection: '再認識',
      refineLabel: '会議後の再認識',
      refineSettingHint:
        '「再認識」ボタンで現在または保存済みの会議を再認識して整えます。OpenAI 互換エンジンでは同じサーバーを使います。',
      refineMax: '再認識の上限（分）',
      refinePromptLabel: '再認識プロンプト',
      refinePromptHint: '文脈・人名・用語・修正要件。再認識のたびに送ります。',
      refinePromptPlaceholder:
        '製品レビューの会議です。参加者：張明、李娜。\n用語：Qwen3-ASR、VAD、再分割。\n同音異字を直し、人名の表記を統一してください。事実・数字は変えないでください。',
      advancedGroup: '詳細設定',
      meetingLanguage: '会議の言語',
      meetingLanguageAuto: '自動（多言語会議）',
      threadsLabel: '認識スレッド',
      threadsHint: 'ローカル ONNX ランタイムの CPU スレッド数。',
      overlayEnabledLabel: 'フローティング字幕を表示',
      overlayEnabledHint:
        'オフにするとオーバーレイは表示されません。録音・文字起こし・翻訳・議事録はそのまま動作します。',
      overlayScaleLabel: 'オーバーレイの大きさ',
      overlayDragLabel: 'ドラッグ可（クリックスルー解除）',
      overlayLinesLabel: '表示行数',
      overlayHint: '変更するとオーバーレイが再起動します。上部の細いバーをつかんで移動します。',
      close: '閉じる',
      modelsTitle: 'ローカルモデル',
      modelCore: '音声認識（必須）',
      modelCoreVadHint: 'OpenAI 互換エンジンでは音声区分モデル（約 2 MB）だけをダウンロードします。',
      modelDiarization: '話者分離',
      modelSegmentation: '再分割セグメンテーション',
      installed: '導入済み',
      missing: '未導入',
      download: 'ダウンロード',
      downloading: 'ダウンロード中',
      translateTargets: '翻訳先',
      remoteMeetingLabel: 'システム音声（PC の出力音声を取得）',
      remoteMeetingHint:
        'PC の出力音声をシステム音声トラックとして別に録音し、マイクとは別々に文字起こし・話者分離します。ヘッドホンが最もきれいで、スピーカー再生時のマイクのかぶりは自動で除きます。次回の会議から有効です。',
      remoteMeetingOn: 'システム音声 · 2 トラック',
      remoteAudioStarting: 'システム音声の取得を準備中… 初回は「音声の録音」の許可が必要です。',
      remoteAudioReady: 'システム音声の取得準備完了',
      remoteAudioUnavailable: 'この OS ではシステム音声を取得できません（macOS 14.2 以降が必要です）。',
      remoteAudioMissing: 'システム音声の取得コンポーネントが見つからないか利用できません。',
      remoteAudioFailed:
        'システム音声を取得できません：{reason}。「システム設定 → プライバシーとセキュリティ → 音声の録音」を確認して再試行してください。',
      remoteAudioRetry: 'システム音声を再試行',
      remoteAudioFallback: 'システム音声未接続 · 今回はマイクのみ',
      sourceGroup: '録音ソース',
      micSourceLabel: 'マイク（会場の声）',
      micSourceHint: 'オフにすると PC で再生している音声だけを録音し、マイクは取得しません。次回の会議から有効です。',
      sourceAtLeastOne: '録音ソースは少なくとも 1 つ残してください。',
      sourcesInGeneral: '録音ソース（マイク / システム音声）は「一般」ページで設定します。',
      audioMic: 'マイク',
      audioSystem: 'システム音声',
      micDeviceLabel: '入力デバイス',
      micDeviceDefault: 'システム既定',
      micDeviceFallback: 'マイク {n}',
      micDeviceHint: '次の会議から有効。話者に近いデバイスを選んでください。',
      micProcessingLabel: 'マイク処理',
      micProcessingClean: 'クリーン（ノイズ抑制なし）',
      micProcessingRaw: '原音（処理なし）',
      micProcessingCall: '通話（すべて有効）',
      micProcessingHint: 'クリーンはノイズ抑制のみオフ、原音はすべての処理を切ります。',
      missingCore: '音声認識モデルがありません',
      missingCoreHint: '設定ページからダウンロードしてください（約 232 MB）。',
      missingVad: '音声区分モデルがありません',
      missingVadHint: 'OpenAI 互換エンジンでも音声の区分に必要です。設定からダウンロードしてください（約 2 MB）。',
      diarizing: '話者を分離中…',
      refiningProgress: '再認識中 {n}%',
      skipped: '再認識なし：{reason}',
      speaker: '話者 {n}',
      segments: '{n} 件',
      translatingPending: '翻訳を補完中 · 残り {n} 件',
      translatingFailed: '翻訳に失敗 {n} 件',
      retryTranslate: '失敗を再試行',
      retranslate: '再翻訳',
      retranslateRunning: '再翻訳中 {done}/{total}',
      retranslateCancel: '再翻訳を中止',
      retranslateFailed: '再翻訳に失敗 {n} 件',
      retranslateMissing: '未翻訳 {n} 行',
      retranslateModel: '再翻訳モデル',
      retranslateEffort: '再翻訳の思考',
      retranslateEffortHint:
        '会議後の再翻訳は時間をかけられます。思考モデルにすると品質が上がります。既定はモデル準拠。',
      retranslateBudget: '再翻訳バッチ（tokens）',
      retranslateBudgetHint:
        '1 リクエストの推定出力上限。大きいほど一度に多く翻訳します。切り捨てられた場合は自動で分割して再試行します。',
      retranslateHint: '後から追加した言語は自動補完されません。「再翻訳」で会議全体を補ってください。',
      retranslateNote: '再翻訳を開始できませんでした：{reason}',
      retranslateRecording: '会議中です。終了後に実行できます',
      retranslateNothing: '再翻訳できる字幕がありません',
      retranslateNoTargets: '先に設定で翻訳先を選んでください',
      retranslateAlready: '再翻訳が実行中です',
      engineOfflineHint:
        'エンジンが起動していないためダウンロードできません。プラグインの engine.log を確認してください。ソースディレクトリから入れた場合は、そこで pnpm install --prod を実行してください。',
      overlayOn: 'フローティング字幕オン',
      overlayOff: 'フローティング字幕オフ',
      engineLabel: 'エンジン 127.0.0.1:{port}',
      reasonOff: '再認識がオフです',
      reasonNoModel: '再認識モデルまたはサーバーが利用できません',
      reasonTooLong: '会議が {minutes} 分で上限 {max} 分を超えています',
      reasonFailed: '再認識に失敗しました',
      refineHint: '画面上の会議を再認識して整えます。保存済みの会議にも使えます',
      refineNote: '再認識を開始できません：{reason}',
      refineDone: '{id} を再認識しました',
      refineDoneCurrent: '再認識しました',
      refiningOn: '{id} を再認識中 {n}%',
      refineAlready: '再認識タスクが実行中です',
      refineRecording: '会議中です。終了後に再認識できます',
      refineNoModel: '再認識に必要なモデルまたはサーバーが利用できません',
      refineNoAudio: 'この会議には利用できる録音がありません',
      refineNoCaptions: '再認識する字幕がありません',
      refineNoMeeting: '会議が見つかりません',
      refineFailed: '再認識に失敗しました',
      reasonRecording: '録音中。終了後に使えます',
      reasonRefining: '再認識中です',
      reasonDiarizing: '話者分離中です',
      reasonRecutting: '再分割中です',
      reasonRefineOff: '再認識がオフです（設定で有効にしてください）',
      reasonNoDiarization: '話者モデルまたはランタイムがありません（設定からダウンロード）',
      reasonNoCaptions: '字幕はまだありません',
      reasonGenerating: '議事録を生成中です',
      reasonNoMinutes: '議事録はまだありません',
      reasonBusy: 'タスクが実行中です',
      reasonOffline: 'エンジンが起動していません',
      reasonNoCoreModel: '音声認識モデルがありません',
      reasonNoVadModel: '音声区分モデルがありません',
      reasonNoAsrUrl: '文字起こしサーバーのアドレスが未設定です',
      reasonSelectMeetings: '先に会議を選択してください',
      startFailed: '会議を開始できません：{reason}',
      deleteFailed: '削除できません：{reason}',
      dismissNotice: '通知を閉じる',
      librarySearchFailed: '検索に失敗しました：エンジンが応答しませんでした。後でもう一度お試しください。',
      trackSystemTitle: 'システム音声トラック',
      trackMicTitle: 'マイクトラック',
      openSettings: '設定を開く',
      failedUnknown: '不明なエラー（{detail}）',
      settingsSaveFailed: '設定を保存できませんでした：{reason}',
    },
  }
  var fallback = key => key
  var tr = props => (props && typeof props.t === 'function' ? props.t : fallback)

  // src/client/initial-settings.js
  var initialClientSettings = () => ({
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

  // src/client/text-view.js
  function createTextView({
    h,
    LANGS: LANGS2,
    LANG_TAGS: LANG_TAGS2,
    domKey: domKey2,
    stripAnchors: stripAnchors2,
    theme,
    type: type2,
    serif,
  }) {
    const skippedReason = (t, skipped) => {
      if (!skipped) return ''
      if (skipped.code === 'off') return t('reasonOff')
      if (skipped.code === 'no-model') return t('reasonNoModel')
      if (skipped.code === 'too-long') return t('reasonTooLong', { minutes: skipped.minutes, max: skipped.max })
      return t('reasonFailed')
    }
    const translationLines = caption => {
      const map = caption.translations || {}
      const order = LANGS2.map(lang => lang.code)
      return Object.keys(map)
        .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .map(lang =>
          h(
            'div',
            {
              key: domKey2('t', lang),
              style: { fontSize: type2.sm, lineHeight: 1.5, color: theme.translation, marginTop: 2 },
            },
            h(
              'span',
              { style: { fontSize: type2.xs, fontWeight: 600, marginRight: 4, opacity: 0.8 } },
              LANG_TAGS2[lang] || lang,
            ),
            map[lang],
          ),
        )
    }
    const highlightMatches = (text, query) => {
      const value = String(text || '')
      if (!query) return value
      const lower = value.toLowerCase()
      const parts = []
      let last = 0
      let at = lower.indexOf(query)
      let key = 0
      while (at >= 0) {
        if (at > last) parts.push(value.slice(last, at))
        parts.push(
          h(
            'mark',
            {
              key: domKey2('m', key++),
              style: { background: theme.mark, color: 'inherit', borderRadius: 3, padding: '0 1px' },
            },
            value.slice(at, at + query.length),
          ),
        )
        last = at + query.length
        at = lower.indexOf(query, last)
      }
      if (parts.length === 0) return value
      if (last < value.length) parts.push(value.slice(last))
      return parts
    }
    const renderCaptionText = (caption, query) => {
      const spans = caption?.ai?.diff
      if (!Array.isArray(spans) || spans.length === 0) return highlightMatches(displayText(caption), query)
      const out = []
      for (let index = 0; index < spans.length; index++) {
        const span = spans[index]
        const text = typeof span?.text === 'string' ? span.text : ''
        if (!text) continue
        const content = span.op === 'del' ? text : query ? highlightMatches(text, query) : text
        if (span.op === 'del') {
          out.push(
            h(
              'span',
              {
                key: domKey2('d', index),
                style: { color: theme.del, background: theme.delBg, textDecoration: 'line-through' },
              },
              content,
            ),
          )
        } else if (span.op === 'ins') {
          out.push(
            h(
              'span',
              {
                key: domKey2('d', index),
                style: { color: theme.ins, background: theme.insBg, fontWeight: 600 },
              },
              content,
            ),
          )
        } else {
          out.push(h('span', { key: domKey2('d', index) }, content))
        }
      }
      return out.length > 0 ? out : displayText(caption)
    }
    const inline = (text, onJump) => {
      text = stripAnchors2(text)
      const parts = []
      const pattern = /\[([^\]]+)\]\(#([^)]+)\)|〔([^〕]+)〕/g
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) parts.push(text.slice(last, match.index))
        if (match[1] !== void 0) {
          const label = match[1]
          const target = match[2]
          parts.push(
            h(
              'button',
              {
                key: domKey2('a', index++),
                type: 'button',
                onClick: () => onJump(target),
                title: target,
                style: {
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  color: theme.link,
                  font: 'inherit',
                  fontFamily: 'inherit',
                  fontVariantNumeric: 'tabular-nums',
                  textDecoration: 'underline',
                  textUnderlineOffset: 2,
                },
              },
              label,
            ),
          )
        } else {
          parts.push(
            h(
              'span',
              {
                key: domKey2('a', index++),
                style: {
                  color: 'inherit',
                  background: theme.annotationBg,
                  border: `1px solid ${theme.annotationBorder}`,
                  borderRadius: 4,
                  padding: '0 3px',
                  fontSize: '0.92em',
                },
              },
              match[0],
            ),
          )
        }
        last = pattern.lastIndex
      }
      if (last < text.length) parts.push(text.slice(last))
      return parts.length ? parts : text
    }
    const renderMarkdown = (markdown, onJump) => {
      const lines = markdown.split('\n')
      const out = []
      let key = 0
      let table = null
      const cellStyle = { padding: '5px 8px', fontSize: type2.sm, lineHeight: 1.55, minWidth: 0 }
      const flushTable = () => {
        if (!table) return
        const rows = table.filter(row => !/^\|[\s:|-]+\|$/.test(row))
        out.push(
          h(
            'div',
            {
              key: key++,
              style: {
                margin: '12px 0',
                border: `1px solid ${theme.border1}`,
                borderRadius: 6,
                overflowX: 'auto',
                overflowY: 'hidden',
              },
            },
            rows.map((row, index) => {
              const cells = row
                .replace(/^\||\|$/g, '')
                .split('|')
                .map(cell => cell.trim())
              return h(
                'div',
                {
                  key: index,
                  style: {
                    display: 'grid',
                    gridTemplateColumns: `repeat(${cells.length}, minmax(96px, 1fr))`,
                    gap: 10,
                    borderBottom: index < rows.length - 1 ? `1px solid ${theme.border1}` : 'none',
                    background: index === 0 ? theme.surface : 'transparent',
                    fontWeight: index === 0 ? 600 : 400,
                  },
                },
                cells.map((cell, cellIndex) => h('span', { key: cellIndex, style: cellStyle }, inline(cell, onJump))),
              )
            }),
          ),
        )
        table = null
      }
      const heading = (size, weight, margin, lineHeight) => ({
        fontFamily: serif,
        fontSize: size,
        fontWeight: weight,
        lineHeight,
        margin,
        color: theme.text,
      })
      for (const raw of lines) {
        const line = stripAnchors2(raw).replace(/^\s+/, '').trimEnd()
        if (line.startsWith('|')) {
          table = table || []
          table.push(line.trim())
          continue
        }
        flushTable()
        if (!line.trim()) {
          out.push(h('div', { key: key++, style: { height: 8 } }))
          continue
        }
        if (line.startsWith('# '))
          out.push(
            h('h2', { key: key++, style: heading(type2.xl, 700, '4px 0 10px', 1.3) }, inline(line.slice(2), onJump)),
          )
        else if (line.startsWith('## '))
          out.push(
            h('h3', { key: key++, style: heading(type2.lg, 600, '20px 0 8px', 1.35) }, inline(line.slice(3), onJump)),
          )
        else if (line.startsWith('### '))
          out.push(
            h('h4', { key: key++, style: heading(type2.md, 600, '14px 0 4px', 1.4) }, inline(line.slice(4), onJump)),
          )
        else if (line.startsWith('> '))
          out.push(
            h(
              'div',
              {
                key: key++,
                style: {
                  color: theme.translation,
                  fontSize: type2.sm,
                  lineHeight: 1.6,
                  margin: '2px 0 10px',
                  paddingLeft: 10,
                  borderLeft: `2px solid ${theme.border2}`,
                },
              },
              inline(line.slice(2), onJump),
            ),
          )
        else if (line.startsWith('- '))
          out.push(
            h(
              'div',
              { key: key++, style: { display: 'flex', gap: 8, margin: '3px 0', lineHeight: 1.7 } },
              h('span', { style: { opacity: 0.5 } }, '•'),
              h('span', { style: { minWidth: 0 } }, inline(line.slice(2), onJump)),
            ),
          )
        else if (line.startsWith('---'))
          out.push(h('div', { key: key++, style: { borderTop: `1px solid ${theme.border1}`, margin: '16px 0' } }))
        else out.push(h('div', { key: key++, style: { margin: '4px 0', lineHeight: 1.7 } }, inline(line, onJump)))
      }
      flushTable()
      return out
    }
    return { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown }
  }

  // src/client/capture-worklet.js
  var CAPTURE_WORKLET_SOURCE = `
// Two raw source channels on one AudioContext clock. The microphone
// passes through untouched; the remote queue is held briefly and then
// consumed at exactly the microphone's sample rate. No sum or limiter
// happens here: only the compatibility mix is derived in the engine.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.remote = []
    this.remoteOffset = 0
    this.remoteCount = 0
    this.mixing = false
    // Frames here are at the AudioContext rate, not always 16 kHz.
    // Keep the documented one-second cap and ~50 ms prebuffer at
    // whatever rate the graph actually runs at.
    const rate = Number(options && options.processorOptions && options.processorOptions.sampleRate) || 16000
    this.maxRemote = Math.max(1, Math.round(rate))
    this.prebuffer = Math.max(1, Math.round(rate * 0.05))
    this.port.onmessage = event => {
      const incoming = event.data
      if (!incoming) return
      let float
      if (incoming.pcmFloat) {
        float = incoming.pcmFloat instanceof Float32Array
          ? incoming.pcmFloat
          : new Float32Array(incoming.pcmFloat)
      } else if (incoming.pcm) {
        const pcm = new Int16Array(incoming.pcm)
        float = new Float32Array(pcm.length)
        for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
      } else {
        return
      }
      const queued = this.remoteCount - this.remoteOffset
      // Recovery beats keeping a stale backlog. If one slow batch
      // overflows the real-time queue, discard the oldest queued
      // audio down to the prebuffer, then append the new chunk. This
      // keeps accepting live audio; a gap accumulator would instead
      // never catch up with a steady producer. Lost samples are
      // reported, and the remote track may shift by that amount.
      if (queued + float.length > this.maxRemote) {
        // Keep the queue near the prebuffer after adding the new
        // chunk, so an overflow also sheds its accumulated latency.
        const target = Math.max(0, Math.min(this.prebuffer - float.length, this.maxRemote - float.length))
        const dropped = this.dropOldest(queued - target)
        if (dropped > 0) this.port.postMessage({ type: 'dropped', samples: dropped })
      }
      this.remote.push(float)
      this.remoteCount += float.length
    }
  }
  dropOldest(count) {
    let dropped = 0
    while (count > 0 && this.remote.length > 0) {
      const front = this.remote[0]
      const available = front.length - this.remoteOffset
      if (available <= count) {
        this.remote.shift()
        this.remoteOffset = 0
        this.remoteCount -= front.length
        count -= available
        dropped += available
      } else {
        this.remoteOffset += count
        dropped += count
        count = 0
      }
    }
    return dropped
  }
  takeRemote() {
    while (this.remote.length > 0) {
      const chunk = this.remote[0]
      if (this.remoteOffset < chunk.length) return chunk[this.remoteOffset++]
      this.remote.shift()
      this.remoteOffset = 0
      this.remoteCount -= chunk.length
    }
    return 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel || channel.length === 0) return true
    const mic = new Float32Array(channel.length)
    mic.set(channel)
    const remote = new Float32Array(channel.length)
    if (!this.mixing && this.remoteCount - this.remoteOffset >= this.prebuffer) this.mixing = true
    if (this.mixing) {
      for (let i = 0; i < remote.length; i++) remote[i] = this.takeRemote()
    }
    this.port.postMessage({ mic, remote }, [mic.buffer, remote.buffer])
    return true
  }
}
registerProcessor('dsh-meeting-capture', CaptureProcessor)
`

  // src/client/sources.js
  function captureSources({ micEnabled, remoteMeeting, remoteReady }) {
    const mic = micEnabled !== false
    const remote = remoteMeeting === true && remoteReady === true
    const sources = [...(mic ? ['mic'] : []), ...(remote ? ['remote'] : [])]
    return {
      mic,
      remote,
      sources,
      channels: sources.length,
      trackQuery: sources.length > 0 ? `?tracks=${sources.join(',')}` : '',
    }
  }

  // src/client/paragraphs.js
  var SENTENCE_END = '。！？!?；;…\n'
  var TRAILING_CLOSERS = `”’）)]」』】"'`
  function sentences(text) {
    const out = []
    let current = ''
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      current += char
      const ends = SENTENCE_END.includes(char) || (char === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])))
      if (!ends) continue
      while (i + 1 < text.length && TRAILING_CLOSERS.includes(text[i + 1])) current += text[++i]
      if (current.trim()) out.push(current.trim())
      current = ''
    }
    if (current.trim()) out.push(current.trim())
    return out
  }
  function breakLong(piece, max) {
    if (piece.length <= max * 1.5) return [piece]
    const out = []
    let rest = piece
    while (rest.length > max * 1.5) {
      let cut = -1
      for (let i = Math.min(max, rest.length - 1); i > max * 0.4; i--) {
        if ('，,、 	'.includes(rest[i])) {
          cut = i + (rest[i] === ' ' || rest[i] === '	' ? 0 : 1)
          break
        }
      }
      if (cut < 0) cut = max
      out.push(rest.slice(0, cut).trim())
      rest = rest.slice(cut).trim()
    }
    if (rest) out.push(rest)
    return out
  }
  function splitParagraphs(text, { min = 70, max = 170 } = {}) {
    const source = String(text ?? '').trim()
    if (!source) return []
    const out = []
    let current = ''
    for (const sentence of sentences(source)) {
      for (const piece of breakLong(sentence, max)) {
        if (current && (current.length >= min || current.length + piece.length > max)) {
          out.push(current.trim())
          current = ''
        }
        current += piece
      }
    }
    if (current.trim()) out.push(current.trim())
    return out
  }
  function turnParagraphs(turn, captionsById) {
    const ids = Array.isArray(turn?.captionIds) ? turn.captionIds : []
    const captions = ids.map(id => captionsById && captionsById.get(String(id))).filter(Boolean)
    if (captions.length > 0) {
      const out = []
      for (const caption of captions) {
        splitParagraphs(caption.text ?? '').forEach((text, index) => {
          out.push({
            text,
            captionId: String(caption.id),
            t0: caption.t0,
            t1: caption.t1,
            source: caption.source,
            first: index === 0,
          })
        })
      }
      return out
    }
    return splitParagraphs(turn?.text ?? '').map((text, index) => ({
      text,
      captionId: ids[0],
      t0: turn?.t0,
      t1: turn?.t1,
      source: turn?.source,
      first: index === 0,
    }))
  }

  // src/client/notes-images.js
  var IMAGE_REFERENCE = /!\[[^\]]*\]\((notes-assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif))\)/g
  var PASTE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
  function noteImages(text) {
    const out = []
    for (const match of String(text ?? '').matchAll(IMAGE_REFERENCE)) {
      if (!out.includes(match[1])) out.push(match[1])
    }
    return out
  }
  var imageMarkdown = name => `![图片](${name})`
  function insertAtSelection(text, snippet, start, end) {
    const source = String(text ?? '')
    const clamp = value => Math.max(0, Math.min(Number.isFinite(value) ? value : source.length, source.length))
    const from = clamp(start)
    const to = Math.max(from, clamp(end))
    const before = source.slice(0, from)
    const after = source.slice(to)
    const prefix = before && !before.endsWith('\n') ? '\n' : ''
    const suffix = after && !after.startsWith('\n') ? '\n' : ''
    return `${before}${prefix}${snippet}${suffix}${after}`
  }

  // src/client/notice-policy.js
  var NOTICE_TTL = {
    progress: 0,
    success: 5e3,
    info: 8e3,
    warning: 12e3,
    error: 0,
    confirm: 0,
  }
  var noticeSignature = notice => String(notice.signature ?? `${notice.tone}:${notice.text}`)
  var noticeTtl = notice => {
    if (typeof notice.ttl === 'number') return notice.ttl
    return NOTICE_TTL[notice.tone] ?? 0
  }
  var noticeExpired = (notice, at, now) => {
    const ttl = noticeTtl(notice)
    return ttl > 0 && now - at >= ttl
  }

  // src/client/reasons.js
  var REASON_KEYS = Object.freeze({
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
  var reasonText = (t, code, fallbackKey = 'reasonBusy') => {
    const text = String(code ?? '').trim()
    if (!text) return t(fallbackKey)
    return REASON_KEYS[text] ? t(REASON_KEYS[text]) : t('failedUnknown', { detail: text })
  }
  var statusReason = (t, code, status) =>
    String(code ?? '').trim() ? reasonText(t, code) : t('failedUnknown', { detail: `HTTP ${status}` })

  // src/client/resampler.js
  var RESAMPLE_TAPS = 96
  var RESAMPLE_PHASES = 256
  var RESAMPLE_PASS = 0.92
  function resampleTable(ratio) {
    const cutoff = ratio > 1 ? (0.5 * RESAMPLE_PASS) / ratio : 0.5 * RESAMPLE_PASS
    const table = new Float32Array(RESAMPLE_PHASES * RESAMPLE_TAPS)
    const half = RESAMPLE_TAPS / 2
    for (let phase = 0; phase < RESAMPLE_PHASES; phase++) {
      const row = phase * RESAMPLE_TAPS
      let sum = 0
      for (let tap = 0; tap < RESAMPLE_TAPS; tap++) {
        const u = tap - half + 1 - phase / RESAMPLE_PHASES
        const x = 2 * cutoff * u
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
        const n = (tap + 0.5) / RESAMPLE_TAPS
        const window2 = 0.42 - 0.5 * Math.cos(2 * Math.PI * n) + 0.08 * Math.cos(4 * Math.PI * n)
        const value = sinc * window2
        table[row + tap] = value
        sum += value
      }
      for (let tap = 0; tap < RESAMPLE_TAPS; tap++) table[row + tap] /= sum
    }
    return table
  }
  function createResampler(rateIn, rateOut = 16e3) {
    const ratio = rateIn / rateOut
    const table = resampleTable(ratio)
    const half = RESAMPLE_TAPS / 2
    const history = { data: new Float32Array(half), start: -half }
    let read = 0
    return {
      /** @param {Float32Array} input @returns {Float32Array} */
      push(input) {
        const merged = new Float32Array(history.data.length + input.length)
        merged.set(history.data)
        merged.set(input, history.data.length)
        history.data = merged
        const out = new Float32Array(Math.ceil(input.length / ratio) + 2)
        let count = 0
        for (;;) {
          const base = Math.floor(read)
          if (base + half - history.start >= history.data.length) break
          const phase = Math.min(RESAMPLE_PHASES - 1, Math.round((read - base) * RESAMPLE_PHASES))
          const row = phase * RESAMPLE_TAPS
          const from = base - half + 1 - history.start
          let sum = 0
          for (let tap = 0; tap < RESAMPLE_TAPS; tap++) sum += history.data[from + tap] * table[row + tap]
          out[count++] = sum
          read += ratio
        }
        const keep = Math.floor(read) - half + 1
        if (keep - history.start > 4096) {
          history.data = history.data.slice(keep - history.start)
          history.start = keep
        }
        return out.subarray(0, count)
      },
    }
  }

  // src/client/caption-cache.js
  var fullCaptionsStale = (previous, next) =>
    ['diarizationRev', 'refineRev', 'speakerNamesRev'].some(key => (previous?.[key] ?? 0) !== (next?.[key] ?? 0))

  // src/client/speakers.js
  var sourceOfCaption = caption =>
    caption && (caption.source === 'mic' || caption.source === 'remote') ? caption.source : null
  var speakerKeyOf = caption => {
    if (!caption || caption.speaker == null) return null
    const source = sourceOfCaption(caption)
    return `${source ? `${source}:` : ''}${caption.speaker}`
  }
  var parseSpeakerRef = key => {
    const text = String(key)
    const at = text.indexOf(':')
    if (at < 0) return { source: null, speaker: Number(text) }
    const source = text.slice(0, at)
    return {
      source: source === 'mic' || source === 'remote' ? source : null,
      speaker: Number(text.slice(at + 1)),
    }
  }
  var autoSpeakerLabel = (t, source, n) =>
    source === 'mic' ? t('micSpeaker', { n }) : source === 'remote' ? t('remoteSpeaker', { n }) : t('speaker', { n })
  var captionSpeakerLabel = (t, caption) =>
    caption.speakerName ||
    (caption.speaker == null ? caption.voiceMatch?.name : null) ||
    autoSpeakerLabel(t, sourceOfCaption(caption), caption.speaker)
  var speakerRefLabel = (t, key, name) => {
    if (name) return name
    const parsed = parseSpeakerRef(key)
    return autoSpeakerLabel(t, parsed.source, parsed.speaker)
  }
  var hasVoiceprintFor = (profiles, name, source) => {
    const target = String(name ?? '')
      .trim()
      .toLocaleLowerCase()
    if (!target) return false
    const profile = (profiles ?? []).find(
      item =>
        String(item?.name ?? '')
          .trim()
          .toLocaleLowerCase() === target,
    )
    if (!profile) return false
    const track = source === 'mic' || source === 'remote' ? source : 'legacy'
    return (profile.templates ?? []).some(template => template?.source === track)
  }

  // src/client/design.js
  var design_exports = {}
  __export(design_exports, {
    ACCENT: () => ACCENT,
    COLORS: () => COLORS,
    CSS: () => CSS,
    PAGE_CLASS: () => PAGE_CLASS,
    PULSE_ID: () => PULSE_ID,
    SERIF: () => SERIF,
    T: () => T,
    btnGhost: () => btnGhost,
    btnPrimary: () => btnPrimary,
    btnSecondary: () => btnSecondary,
    card: () => card,
    chip: () => chip,
    chipName: () => chipName,
    chipRemovable: () => chipRemovable,
    disabledStyle: () => disabledStyle,
    field: () => field,
    fieldRow: () => fieldRow,
    hint: () => hint,
    label2: () => label2,
    mix: () => mix,
    mono: () => mono,
    optionStyle: () => optionStyle,
    radius: () => radius,
    sectionTitle: () => sectionTitle,
    space: () => space,
    tabActive: () => tabActive,
    tabIdle: () => tabIdle,
    textButton: () => textButton,
    textarea: () => textarea,
    type: () => type,
  })
  var ACCENT = '#b4533c'
  var T = Object.freeze({
    bgBase: 'var(--dsw-alias-bg-base, Canvas)',
    bgLayer1: 'var(--dsw-alias-bg-layer-1, color-mix(in srgb, CanvasText 4%, Canvas))',
    bgLayer2: 'var(--dsw-alias-bg-layer-2, color-mix(in srgb, CanvasText 8%, Canvas))',
    bgOverlay: 'var(--dsw-alias-bg-overlay, Canvas)',
    sidebarFill: 'var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1, Canvas))',
    border1: 'var(--dsw-alias-border-l1, color-mix(in srgb, CanvasText 14%, Canvas))',
    border2: 'var(--dsw-alias-border-l2, color-mix(in srgb, CanvasText 26%, Canvas))',
    brand: 'var(--dsw-alias-brand-primary, AccentColor)',
    label: 'var(--dsw-alias-label-primary, CanvasText)',
    label2: 'var(--dsw-alias-label-secondary, color-mix(in srgb, CanvasText 62%, Canvas))',
    error: 'var(--dsw-alias-state-error-primary, color-mix(in srgb, CanvasText 72%, Canvas))',
    idle: 'var(--dsw-alias-state-idle-primary, color-mix(in srgb, CanvasText 45%, Canvas))',
    success: 'var(--dsw-alias-state-success-primary, color-mix(in srgb, CanvasText 62%, Canvas))',
    warn: 'var(--dsw-alias-state-warn-primary, color-mix(in srgb, CanvasText 72%, Canvas))',
  })
  var mix = (color, percent, base = 'transparent') => `color-mix(in srgb, ${color} ${percent}%, ${base})`
  var COLORS = Object.freeze({
    accent: ACCENT,
    // Pulled well toward the label colour: a dark brick on paper, a light terracotta on ink, ≥ 4.5:1 in both.
    accentText: mix(ACCENT, 62, T.label),
    accentTint: mix(ACCENT, 11),
    accentLine: mix(ACCENT, 55),
    highlight: mix(T.brand, 16),
    searchMatch: mix(T.warn, 22),
    mark: mix(T.warn, 38),
    translation: T.label2,
    del: T.error,
    ins: T.success,
    delBg: mix(T.error, 12),
    insBg: mix(T.success, 14),
    annotationBg: mix(T.warn, 12),
    annotationBorder: mix(T.warn, 35),
    verifiedBg: mix(T.success, 10),
    verifiedBorder: mix(T.success, 32),
    warnBg: mix(T.warn, 12),
    errorBg: mix(T.error, 10),
    infoBg: mix(T.label, 5),
    // A shadow has to be dark in every theme; a CanvasText mix would glow white on dark.
    overlayShadow: 'rgba(0,0,0,.28)',
    // Text-view surfaces: body text, card fills, hairlines and jump links.
    text: T.label,
    surface: T.bgLayer1,
    border1: T.border1,
    border2: T.border2,
    link: T.brand,
  })
  var SERIF =
    "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', Georgia, serif"
  var type = Object.freeze({ xs: 12, sm: 12.5, md: 14, lg: 17, xl: 22 })
  var mono = Object.freeze({ fontVariantNumeric: 'tabular-nums' })
  var space = Object.freeze({ xs: 4, sm: 8, md: 12, lg: 16, xl: 24 })
  var radius = Object.freeze({ sm: 6, md: 10, lg: 12 })
  var PULSE_ID = 'dsh-meeting-pulse'
  var PAGE_CLASS = 'dsh-meeting-page'
  var CSS = `
@keyframes dsh-meeting-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
.${PAGE_CLASS} .dshm-dot-rec {
  animation: dsh-meeting-pulse 1.6s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .${PAGE_CLASS} .dshm-dot-rec {
    animation: none;
  }
}
.${PAGE_CLASS} :focus-visible {
  outline: 2px solid ${T.brand};
  outline-offset: 2px;
}
.${PAGE_CLASS} .dshm-hover:hover {
  background: ${T.bgLayer1};
}
.${PAGE_CLASS} .dshm-hover-soft:hover {
  background: ${COLORS.infoBg};
}
.${PAGE_CLASS} .dshm-chipbox:focus-within {
  border-color: ${T.brand};
}
.${PAGE_CLASS} .dshm-btn:hover {
  filter: brightness(0.96);
}
.${PAGE_CLASS} .dshm-btn:active {
  filter: brightness(0.92);
}
`.trim()
  var controlBase = {
    fontFamily: 'inherit',
    boxSizing: 'border-box',
    minWidth: 0,
    color: T.label,
  }
  var buttonBase = {
    ...controlBase,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 28,
    padding: '0 12px',
    borderRadius: radius.sm,
    fontSize: type.sm,
    lineHeight: 1,
    cursor: 'pointer',
    border: '1px solid transparent',
    background: 'transparent',
    whiteSpace: 'nowrap',
  }
  var field = () => ({
    ...controlBase,
    height: 28,
    padding: '0 8px',
    borderRadius: radius.sm,
    fontSize: type.sm,
    background: T.bgLayer1,
    border: `1px solid ${T.border2}`,
  })
  var textarea = () => ({
    ...field(),
    height: 'auto',
    padding: '6px 8px',
    lineHeight: 1.55,
    resize: 'vertical',
  })
  var optionStyle = Object.freeze({ background: T.bgOverlay, color: T.label })
  var chip = (variant = 'idle') => ({
    display: 'inline-block',
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    verticalAlign: 'bottom',
    fontSize: type.xs,
    lineHeight: 1.6,
    padding: '1px 8px',
    borderRadius: 999,
    border: `1px solid ${T.border1}`,
    color: T.label2,
    background: 'transparent',
    ...(variant === 'accent'
      ? { color: COLORS.accentText, borderColor: COLORS.accentLine, background: COLORS.accentTint }
      : {}),
    ...(variant === 'solid' ? { background: T.bgLayer2, color: T.label } : {}),
  })
  var chipRemovable = (variant = 'solid') => ({
    ...chip(variant),
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    overflow: 'visible',
    textOverflow: 'clip',
  })
  var chipName = () => ({ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 })
  var btnPrimary = () => ({
    ...buttonBase,
    height: 30,
    padding: '0 14px',
    fontWeight: 600,
    color: COLORS.accentText,
    background: COLORS.accentTint,
    borderColor: COLORS.accentLine,
  })
  var btnSecondary = () => ({ ...buttonBase, borderColor: T.border2, background: T.bgLayer1 })
  var btnGhost = () => ({ ...buttonBase, color: T.label2, padding: '0 8px' })
  var textButton = () => ({ ...btnGhost(), height: 'auto', padding: '2px 4px', fontSize: type.xs })
  var tabActive = () => ({
    ...buttonBase,
    height: 'auto',
    padding: '6px 2px',
    marginRight: space.md,
    border: 'none',
    borderRadius: 0,
    borderBottom: `2px solid ${T.label}`,
    color: T.label,
    fontWeight: 600,
  })
  var tabIdle = () => ({ ...tabActive(), borderBottomColor: 'transparent', color: T.label2, fontWeight: 400 })
  var card = () => ({
    background: T.bgLayer1,
    border: `1px solid ${T.border1}`,
    borderRadius: radius.md,
    padding: space.md,
  })
  var label2 = () => ({ fontSize: type.xs, color: T.label2, lineHeight: 1.55 })
  var hint = () => ({ ...label2(), marginTop: space.xs })
  var sectionTitle = () => ({
    fontFamily: SERIF,
    fontSize: type.md,
    fontWeight: 600,
    color: T.label,
    margin: `${space.lg}px 0 ${space.sm}px`,
  })
  var fieldRow = () => ({
    display: 'grid',
    gridTemplateColumns: '128px minmax(0, 1fr)',
    alignItems: 'center',
    gap: space.sm,
    marginBottom: space.sm,
  })
  var disabledStyle = Object.freeze({ opacity: 0.45, cursor: 'not-allowed' })

  // src/client.js
  window.__ModuleLoader__.load({
    id: 'dsh-meeting-plugin',
    factory(require2) {
      const React = require2('react')
      const h = React.createElement
      const PORT = DEFAULT_ENGINE_PORT
      const HTTP_ORIGIN = `http://${ENGINE_HOST}:${PORT}`
      const WS_ORIGIN = `ws://${ENGINE_HOST}:${PORT}`
      const NS = 'meeting'
      let hostCtx = null
      const {
        T: T2,
        COLORS: COLORS2,
        SERIF: SERIF2,
        type: type2,
        mono: mono2,
        space: space2,
        radius: radius2,
        optionStyle: optionStyle2,
        disabledStyle: disabledStyle2,
      } = design_exports
      const ACCENT2 = ACCENT
      const { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown } = createTextView({
        h,
        LANGS,
        LANG_TAGS,
        domKey,
        stripAnchors,
        theme: COLORS2,
        type: type2,
        serif: SERIF2,
      })
      const memo = component => (React.memo ? React.memo(component) : component)
      const {
        getJson,
        postAction,
        postJson,
        postControl,
        request: engineRequest,
        getToken: getEngineToken,
        searchMeetings,
        patchMeetingInfo,
        testRecognition,
        exportMeeting,
      } = createEngineApi()
      function useNoticeLifecycle(entries, onScreenId) {
        const [hidden, setHidden] = React.useState({})
        const [, tick] = React.useState(0)
        const seen = React.useRef(null)
        const present = React.useRef(null)
        if (!seen.current) seen.current = /* @__PURE__ */ new Map()
        if (!present.current) present.current = /* @__PURE__ */ new Set()
        const now = Date.now()
        const visible = []
        const current = /* @__PURE__ */ new Set()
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
          if (!expiring) return void 0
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
      const scrollOptions = block => {
        const media = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia : null
        const reduce = media && media('(prefers-reduced-motion: reduce)').matches
        return { block, behavior: reduce ? 'auto' : 'smooth' }
      }
      const engineStore = {
        state: { status: 'offline', captions: [], count: 0 },
        listeners: /* @__PURE__ */ new Set(),
        started: false,
        closed: false,
        inFlight: false,
        timer: null,
        refreshTimer: null,
        reconnectTimer: null,
        socket: null,
        session: 0,
        snapshot: '',
        fullDir: null,
        fullCaptions: [],
      }
      const engineNotify = () => {
        for (const listener of engineStore.listeners) {
          try {
            listener(engineStore.state)
          } catch {}
        }
      }
      const mergeCaptions = (fresh, full) => {
        if (!Array.isArray(full) || full.length === 0) return fresh
        if (!Array.isArray(fresh) || fresh.length === 0) return full
        const merged = new Map(full.map(caption => [caption.id, caption]))
        for (const caption of fresh) merged.set(caption.id, caption)
        return [...merged.values()]
      }
      const engineFetch = async () => {
        if (engineStore.inFlight) return
        engineStore.inFlight = true
        try {
          const response = await engineRequest('/state', {
            cache: 'no-store',
            // A hung request must not latch `inFlight` forever and stop the poll.
            signal: AbortSignal.timeout(4e3),
          })
          if (!response.ok) return
          const value = await response.json()
          if (fullCaptionsStale(engineStore.state, value)) {
            engineStore.fullDir = null
            engineStore.fullCaptions = []
          }
          if (engineStore.fullDir && value.dir !== engineStore.fullDir) {
            engineStore.fullDir = null
            engineStore.fullCaptions = []
          }
          if (engineStore.state.status === 'recording' && value.status !== 'recording') {
            engineStore.fullDir = null
            engineStore.fullCaptions = []
          }
          const recorded = value.countTotal ?? value.count ?? 0
          const missing = value.dir && recorded > (value.captions || []).length
          if (missing && value.dir !== engineStore.fullDir) {
            const id = String(value.dir).split(/[\\/]/).pop()
            try {
              const detail = await (
                await engineRequest(`/meetings/${encodeURIComponent(id)}`, {
                  cache: 'no-store',
                })
              ).json()
              if (Array.isArray(detail.captions)) {
                engineStore.fullDir = value.dir
                engineStore.fullCaptions = detail.captions
              }
            } catch {}
          }
          if (engineStore.fullDir === value.dir && engineStore.fullCaptions.length > 0) {
            value.captions = mergeCaptions(value.captions, engineStore.fullCaptions)
          }
          const snapshot = JSON.stringify(value)
          if (snapshot === engineStore.snapshot) return
          engineStore.snapshot = snapshot
          engineStore.state = value
        } catch {
          if (engineStore.state.status !== 'offline') {
            engineStore.snapshot = ''
            engineStore.state = { status: 'offline', captions: [], count: 0 }
          }
        } finally {
          engineStore.inFlight = false
        }
        engineNotify()
      }
      const engineRefreshSoon = () => {
        if (engineStore.refreshTimer) return
        engineStore.refreshTimer = setTimeout(() => {
          engineStore.refreshTimer = null
          void engineFetch()
        }, 250)
      }
      const engineConnect = () => {
        if (engineStore.closed) return
        const SocketImpl = globalThis.WebSocket
        if (!SocketImpl) return
        const session = engineStore.session
        void getEngineToken()
          .then(token => {
            if (engineStore.closed || engineStore.session !== session) return
            let socket
            try {
              socket = new SocketImpl(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
            } catch {
              engineStore.reconnectTimer = setTimeout(engineConnect, 2e3)
              return
            }
            engineStore.socket = socket
            socket.addEventListener('message', event => {
              try {
                const message = JSON.parse(String(event.data))
                if (
                  message &&
                  (message.type === 'caption' ||
                    message.type === 'status' ||
                    message.type === 'translations' ||
                    message.type === 'ai' ||
                    message.type === 'minutes' ||
                    message.type === 'speakers' ||
                    message.type === 'voiceprints' ||
                    message.type === 'diarization' ||
                    message.type === 'retranslate' ||
                    message.type === 'qa' ||
                    message.type === 'notes')
                ) {
                  engineRefreshSoon()
                }
              } catch {}
            })
            socket.addEventListener('error', () => {
              try {
                socket.close()
              } catch {}
            })
            socket.addEventListener('close', () => {
              if (engineStore.socket === socket) engineStore.socket = null
              if (!engineStore.closed && engineStore.session === session) {
                engineStore.reconnectTimer = setTimeout(engineConnect, 2e3)
              }
            })
          })
          .catch(() => {
            if (!engineStore.closed && engineStore.session === session) {
              engineStore.reconnectTimer = setTimeout(engineConnect, 2e3)
            }
          })
      }
      const engineStart = () => {
        if (engineStore.started) return
        engineStore.started = true
        engineStore.closed = false
        engineStore.session += 1
        void engineFetch()
        engineStore.timer = setInterval(() => void engineFetch(), 5e3)
        engineConnect()
      }
      const engineStop = () => {
        engineStore.started = false
        engineStore.closed = true
        engineStore.session += 1
        if (engineStore.timer) clearInterval(engineStore.timer)
        engineStore.timer = null
        if (engineStore.refreshTimer) clearTimeout(engineStore.refreshTimer)
        engineStore.refreshTimer = null
        if (engineStore.reconnectTimer) clearTimeout(engineStore.reconnectTimer)
        engineStore.reconnectTimer = null
        try {
          engineStore.socket && engineStore.socket.close()
        } catch {}
        engineStore.socket = null
      }
      const engineSubscribe = listener => {
        engineStore.listeners.add(listener)
        engineStart()
        listener(engineStore.state)
        return () => {
          engineStore.listeners.delete(listener)
          if (engineStore.listeners.size === 0) engineStop()
        }
      }
      function useEngineState() {
        const [state, setState] = React.useState(engineStore.state)
        React.useEffect(() => engineSubscribe(setState), [])
        return state
      }
      function control(action) {
        void postControl(`/${action}`)
      }
      const MIC_MODES = {
        clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
        raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }
      const micConstraints = (mode, deviceId) => ({
        audio: {
          channelCount: 1,
          sampleRate: { ideal: 48e3 },
          ...(MIC_MODES[mode] ?? MIC_MODES.clean),
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
      })
      const openMicrophone = async (mode, deviceId) => {
        try {
          return await navigator.mediaDevices.getUserMedia(micConstraints(mode, deviceId))
        } catch (error) {
          const gone = error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
          if (!deviceId || !gone) throw error
          console.warn('[dsh-meeting] the saved microphone is unavailable, using the system default')
          return navigator.mediaDevices.getUserMedia(micConstraints(mode, ''))
        }
      }
      function useMicrophone(recording) {
        React.useEffect(() => {
          if (!recording) return void 0
          let stream = null
          let audio = null
          let node = null
          let gain = null
          let socket = null
          let disposed = false
          let reconnectTimer = null
          let statsTimer = null
          const queue = []
          let queued = 0
          let carry = new Int16Array(0)
          let tracked = false
          let channels = 1
          let sentSamples = 0
          let droppedSamples = 0
          let reconnects = 0
          let keepAlive = null
          let keepAliveGain = null
          let silentSource = null
          let micLabel = ''
          let peak = 0
          let remotePeak = 0
          let remoteDropped = 0
          let lastDropStatsAt = 0
          let detachAudio = null
          const remoteAudioState = engineStore.state.remoteAudio
          const remoteReady =
            remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
          const plan = captureSources({
            micEnabled: engineStore.state.micEnabled,
            remoteMeeting: engineStore.state.remoteMeeting,
            remoteReady,
          })
          const micEnabled = plan.mic
          const remotePort = plan.remote ? engineStore.state.remoteAudioPort : null
          let remoteSocket = null
          let remoteTimer = null
          const MAX_QUEUED = 16e3 * 20
          const FLUSH_SAMPLES = 640
          const maxQueuedValues = () => MAX_QUEUED * channels
          const flushValues = () => FLUSH_SAMPLES * channels
          const flush = () => {
            if (!socket || socket.readyState !== 1) return
            while (queue.length > 0) {
              const chunk = queue.shift()
              queued -= chunk.length
              try {
                socket.send(chunk.buffer)
                sentSamples += chunk.length / channels
              } catch {
                return
              }
            }
          }
          const sendStats = () => {
            if (!socket || socket.readyState !== 1 || !audio) return
            const payload = {
              type: 'stats',
              sent: sentSamples / 16e3,
              dropped: droppedSamples / 16e3,
              reconnects,
              queued: queued / channels / 16e3,
              state: audio.state,
              hidden: document.hidden,
              focused: document.hasFocus(),
              // What the capture actually costs, so a silent quality problem is
              // visible in the engine log instead of only in the WAV: the device and
              // the graph rate, plus the loudest sample since the last frame.
              mic: micLabel,
              rate: audio.sampleRate,
              peak,
              remotePeak,
              remoteDropped,
            }
            peak = 0
            remotePeak = 0
            try {
              socket.send(JSON.stringify(payload))
            } catch {}
          }
          const reportDrop = () => {
            const now = Date.now()
            if (now - lastDropStatsAt < 500) return
            lastDropStatsAt = now
            sendStats()
          }
          const enqueue = pcm => {
            queue.push(pcm)
            queued += pcm.length
            let lost = false
            while (queued > maxQueuedValues() && queue.length > 1) {
              const dropped = queue.shift()
              queued -= dropped.length
              droppedSamples += dropped.length / channels
              lost = true
            }
            flush()
            if (lost) reportDrop()
          }
          const connect = async () => {
            if (disposed) return
            const token = await getEngineToken()
            if (disposed) return
            const trackQuery = tracked ? plan.trackQuery : ''
            const separator = trackQuery ? '&' : '?'
            const ws = new WebSocket(`${WS_ORIGIN}/ingest${trackQuery}${separator}token=${encodeURIComponent(token)}`)
            socket = ws
            ws.onopen = () => flush()
            ws.onerror = () => {
              try {
                ws.close()
              } catch {}
            }
            ws.onclose = () => {
              if (socket === ws) socket = null
              if (disposed) return
              reconnects += 1
              reconnectTimer = setTimeout(() => void connect(), 1500)
            }
          }
          const startFallback = async () => {
            audio = new AudioContext({ sampleRate: 16e3 })
            const resumeAudio = () => {
              if (audio && audio.state === 'suspended') void audio.resume()
            }
            document.addEventListener('visibilitychange', resumeAudio)
            audio.addEventListener('statechange', resumeAudio)
            detachAudio = () => {
              document.removeEventListener('visibilitychange', resumeAudio)
              audio.removeEventListener('statechange', resumeAudio)
            }
            resumeAudio()
            tracked = Boolean(audio.audioWorklet)
            if (!tracked && !micEnabled) {
              console.error('[dsh-meeting] system-audio-only recording needs AudioWorklet')
              return
            }
            channels = tracked ? Math.max(1, plan.channels) : 1
            const source = stream ? audio.createMediaStreamSource(stream) : null
            void connect()
            const micResampler = audio.sampleRate === 16e3 ? null : createResampler(audio.sampleRate)
            const remoteResampler = audio.sampleRate === 16e3 ? null : createResampler(audio.sampleRate)
            const remoteUpsampler = audio.sampleRate === 16e3 ? null : createResampler(16e3, audio.sampleRate)
            const toPcm = (float32, resampler, which) => {
              const float = resampler ? resampler.push(float32) : float32
              if (!float || float.length === 0) return new Int16Array(0)
              const pcm = new Int16Array(float.length)
              let loudest = 0
              for (let i = 0; i < float.length; i++) {
                const value = Math.max(-1, Math.min(1, float[i] || 0))
                pcm[i] = Math.round(value * 32767)
                const level = value < 0 ? -value : value
                if (level > loudest) loudest = level
              }
              if (which === 'remote') {
                if (loudest > remotePeak) remotePeak = loudest
              } else if (loudest > peak) {
                peak = loudest
              }
              return pcm
            }
            const pushFrame = (micPcm, remotePcm) => {
              const frames = Math.max(micPcm ? micPcm.length : 0, remotePcm ? remotePcm.length : 0)
              if (frames === 0) return
              let pcm
              if (channels === 1) {
                pcm = micPcm && micPcm.length === frames ? micPcm : new Int16Array(frames)
              } else {
                pcm = new Int16Array(frames * channels)
                for (let i = 0; i < frames; i++) {
                  pcm[i * channels] = micPcm && i < micPcm.length ? micPcm[i] : 0
                  pcm[i * channels + 1] = remotePcm && i < remotePcm.length ? remotePcm[i] : 0
                }
              }
              const merged = new Int16Array(carry.length + pcm.length)
              merged.set(carry)
              merged.set(pcm, carry.length)
              let offset = 0
              while (merged.length - offset >= flushValues()) {
                enqueue(merged.slice(offset, offset + flushValues()))
                offset += flushValues()
              }
              carry = merged.slice(offset)
            }
            if (audio.audioWorklet) {
              const code = CAPTURE_WORKLET_SOURCE
              const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
              await audio.audioWorklet.addModule(url)
              URL.revokeObjectURL(url)
              node = new AudioWorkletNode(audio, 'dsh-meeting-capture', {
                numberOfInputs: 1,
                numberOfOutputs: 1,
                outputChannelCount: [1],
                processorOptions: { sampleRate: audio.sampleRate },
              })
              node.port.onmessage = event => {
                const message = event.data
                if (!message) return
                if (message.type === 'dropped') {
                  remoteDropped += Math.round(((Number(message.samples) || 0) * 16e3) / audio.sampleRate)
                  reportDrop()
                  return
                }
                if (!micEnabled) {
                  if (message.remote) pushFrame(toPcm(message.remote, remoteResampler, 'remote'), null)
                  return
                }
                if (!message.mic) return
                pushFrame(
                  toPcm(message.mic, micResampler, 'mic'),
                  channels === 2 && message.remote ? toPcm(message.remote, remoteResampler, 'remote') : null,
                )
              }
            } else {
              node = audio.createScriptProcessor(4096, 1, 1)
              node.onaudioprocess = event =>
                pushFrame(toPcm(event.inputBuffer.getChannelData(0), micResampler, 'mic'), null)
            }
            if (remotePort) {
              const remoteStillReady = () => {
                const current = engineStore.state
                if (current.remoteAudioPort !== remotePort) return false
                return !current.remoteAudio || current.remoteAudio.status === 'ready'
              }
              const connectRemote = () => {
                if (disposed) return
                if (!remoteStillReady()) {
                  remoteTimer = setTimeout(connectRemote, 1500)
                  return
                }
                let ws
                try {
                  const token = engineStore.state.remoteAudioToken || ''
                  ws = new WebSocket(
                    `ws://${ENGINE_HOST}:${remotePort}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`,
                  )
                } catch {
                  remoteTimer = setTimeout(connectRemote, 1500)
                  return
                }
                remoteSocket = ws
                ws.binaryType = 'arraybuffer'
                ws.onmessage = event => {
                  if (!node || !event.data || !event.data.byteLength) return
                  try {
                    const pcm = new Int16Array(event.data)
                    let float = new Float32Array(pcm.length)
                    for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
                    if (remoteUpsampler) float = remoteUpsampler.push(float)
                    if (float.length > 0) node.port.postMessage({ pcmFloat: float }, [float.buffer])
                  } catch {}
                }
                ws.onerror = () => {
                  try {
                    ws.close()
                  } catch {}
                }
                ws.onclose = () => {
                  if (remoteSocket === ws) remoteSocket = null
                  if (!disposed) remoteTimer = setTimeout(connectRemote, 1500)
                }
              }
              connectRemote()
            }
            statsTimer = setInterval(sendStats, 5e3)
            gain = audio.createGain()
            gain.gain.value = 0
            let driver = source
            if (!driver) {
              silentSource = audio.createConstantSource()
              silentSource.offset.value = 0
              silentSource.start()
              driver = silentSource
            }
            driver.connect(node)
            node.connect(gain)
            gain.connect(audio.destination)
            keepAlive = audio.createOscillator()
            keepAlive.frequency.value = 20
            keepAliveGain = audio.createGain()
            keepAliveGain.gain.value = 1e-4
            keepAlive.connect(keepAliveGain)
            keepAliveGain.connect(audio.destination)
            keepAlive.start()
          }
          const start = async () => {
            const { micProcessing, micDeviceId } = engineStore.state
            if (micEnabled) {
              stream = await openMicrophone(micProcessing, micDeviceId)
              if (disposed) return
              const track = stream.getAudioTracks()[0]
              micLabel = track ? track.label : ''
            }
            await startFallback()
          }
          start().catch(error => console.error('[dsh-meeting] microphone unavailable:', error))
          return () => {
            disposed = true
            if (detachAudio) detachAudio()
            if (reconnectTimer) clearTimeout(reconnectTimer)
            if (statsTimer) clearInterval(statsTimer)
            try {
              remoteSocket && remoteSocket.close()
            } catch {}
            if (remoteTimer) clearTimeout(remoteTimer)
            try {
              silentSource && silentSource.stop()
            } catch {}
            try {
              silentSource && silentSource.disconnect()
            } catch {}
            try {
              keepAlive && keepAlive.stop()
            } catch {}
            try {
              keepAlive && keepAlive.disconnect()
            } catch {}
            try {
              keepAliveGain && keepAliveGain.disconnect()
            } catch {}
            try {
              node && node.disconnect()
            } catch {}
            try {
              gain && gain.disconnect()
            } catch {}
            try {
              stream && stream.getTracks().forEach(track => track.stop())
            } catch {}
            try {
              socket && socket.close()
            } catch {}
            try {
              audio && audio.close()
            } catch {}
          }
        }, [recording])
      }
      function MicrophoneKeeper() {
        const state = useEngineState()
        useMicrophone(state.status === 'recording')
        return null
      }
      function MeetingIcon() {
        return h(
          'svg',
          {
            viewBox: '0 0 24 24',
            width: 18,
            height: 18,
            'aria-hidden': true,
            focusable: 'false',
            style: { display: 'block', pointerEvents: 'none' },
          },
          h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3, fill: 'currentColor' }),
          h('path', {
            d: 'M5.5 11.5a6.5 6.5 0 0 0 13 0',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
          }),
          h('path', { d: 'M12 18v3', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
          h('rect', { x: 6, y: 21, width: 12, height: 1.6, rx: 0.8, fill: 'currentColor' }),
        )
      }
      const {
        btnPrimary: btnPrimary2,
        btnSecondary: btnSecondary2,
        btnGhost: btnGhost2,
        textButton: textButton2,
        tabActive: tabActive2,
        tabIdle: tabIdle2,
        chip: chip2,
        chipRemovable: chipRemovable2,
        chipName: chipName2,
        card: card2,
        label2: label22,
        hint: hint2,
        sectionTitle: sectionTitle2,
      } = design_exports
      const serifTitle = (size, extra = {}) => ({
        fontFamily: SERIF2,
        fontSize: size,
        fontWeight: 600,
        lineHeight: 1.3,
        color: T2.label,
        ...extra,
      })
      const section = label => h('div', { style: sectionTitle2() }, label)
      const settingRow = (label, control2, options = {}) => {
        const named =
          control2 &&
          control2.type === 'input' &&
          control2.props &&
          control2.props.type === 'number' &&
          !control2.props['aria-label'] &&
          typeof label === 'string'
            ? { ...control2, props: { ...control2.props, 'aria-label': label } }
            : control2
        return h(
          'div',
          { key: options.key, style: fieldRow() },
          h('span', { style: label22() }, label),
          h('div', { style: { minWidth: 0 } }, named, options.hint ? h('div', { style: hint2() }, options.hint) : null),
        )
      }
      const toggleRow = (label, checked, onchange, options = {}) =>
        h(
          'label',
          {
            key: options.key,
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: space2.sm,
              fontSize: type2.sm,
              lineHeight: 1.55,
              cursor: 'pointer',
              margin: options.margin ?? '0 0 4px',
            },
          },
          h('input', {
            type: 'checkbox',
            checked,
            onChange: event => onchange(event.target.checked),
            style: { marginTop: 3, accentColor: T2.brand },
          }),
          h('span', null, label),
        )
      const divider = () => h('span', { style: { width: 1, height: 18, background: T2.border1, flex: '0 0 auto' } })
      const visuallyHidden = Object.freeze({
        position: 'absolute',
        width: 1,
        height: 1,
        overflow: 'hidden',
        clipPath: 'inset(50%)',
        whiteSpace: 'nowrap',
      })
      const actionButton = (label, onClick, options = {}) => {
        const blocked = options.disabled === true
        const reason = blocked ? (options.reason ?? options.title ?? null) : null
        const reasonId = reason ? domKey('reason', options.key ?? label) : void 0
        const rest =
          options.size === 'small' ? { ...btnGhost2(), height: 22, fontSize: type2.xs, padding: '0 6px' } : btnGhost2()
        return h(
          'button',
          {
            key: options.key,
            type: 'button',
            onClick: blocked ? (reason && options.onBlocked ? () => options.onBlocked(reason) : void 0) : onClick,
            'aria-disabled': blocked ? 'true' : void 0,
            'aria-describedby': reasonId,
            'aria-expanded': options.expanded,
            'aria-controls': options.controls,
            title: reason ?? options.title ?? options.ariaLabel,
            'aria-label': options.ariaLabel,
            className: 'dshm-btn',
            style: { ...rest, ...(blocked ? disabledStyle2 : {}) },
          },
          label,
          reasonId ? h('span', { id: reasonId, style: visuallyHidden }, reason) : null,
        )
      }
      const smallButton = (label, onClick, key) => actionButton(label, onClick, { key, size: 'small' })
      const trapTabKey = event => {
        if (event.key !== 'Tab' || typeof event.currentTarget?.querySelectorAll !== 'function') return
        const focusable = [
          ...event.currentTarget.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter(node => !node.hasAttribute('aria-hidden'))
        if (focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        const active = typeof document !== 'undefined' ? document.activeElement : null
        if (event.shiftKey && (active === first || !event.currentTarget.contains(active))) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first.focus()
        }
      }
      const tablistKeys = (values, onSelect) => event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        const current = event.target
        const tabs =
          typeof event.currentTarget?.querySelectorAll === 'function'
            ? [...event.currentTarget.querySelectorAll('[role="tab"]')]
            : []
        const at = tabs.indexOf(current)
        if (at < 0) return
        event.preventDefault()
        const step = event.key === 'ArrowRight' ? 1 : values.length - 1
        const next = (at + step) % values.length
        if (tabs[next] && typeof tabs[next].focus === 'function') tabs[next].focus()
        onSelect(values[next])
      }
      const pageTabButton = ({ label, value, active, onSelect }) =>
        h(
          'button',
          {
            key: value,
            type: 'button',
            role: 'tab',
            'aria-selected': active ? 'true' : 'false',
            'aria-current': active ? 'page' : void 0,
            onClick: () => onSelect(value),
            style: active ? tabActive2() : tabIdle2(),
          },
          label,
        )
      const settingsTabButton = ({ id, label, active, onSelect }) =>
        h(
          'button',
          {
            key: id,
            type: 'button',
            role: 'tab',
            'aria-selected': active ? 'true' : 'false',
            'aria-current': active ? 'page' : void 0,
            onClick: () => onSelect(id),
            style: active ? { ...tabActive2(), marginRight: space2.md } : { ...tabIdle2(), marginRight: space2.md },
          },
          label,
        )
      const languageOptions = autoLabel => [
        h('option', { key: 'auto', value: 'auto', style: optionStyle2 }, autoLabel),
        ...LANGS.map(lang => h('option', { key: lang.code, value: lang.code, style: optionStyle2 }, lang.name)),
      ]
      const numberInput = (value, step, min, max, onchange, label = '') =>
        h('input', {
          type: 'number',
          step,
          min,
          max,
          defaultValue: value,
          'aria-label': label || void 0,
          onBlur: event => onchange(Number(event.target.value)),
          style: { ...field(), width: 84 },
        })
      const modelRow = ({ t, modelKey, label, note, size, installed, offline, onDownload }) =>
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space2.sm + 2,
              padding: '8px 0',
              borderBottom: `1px solid ${T2.border1}`,
            },
          },
          h(
            'div',
            { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: type2.sm, lineHeight: 1.5 } }, label),
            note ? h('div', { style: hint2() }, note) : null,
          ),
          h(
            'span',
            { style: { ...label22(), color: installed ? T2.success : T2.warn, whiteSpace: 'nowrap' } },
            installed ? t('installed') : t('missing'),
          ),
          installed
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  className: 'dshm-btn',
                  style: { ...btnSecondary2(), ...(offline ? disabledStyle2 : {}) },
                  disabled: offline,
                  title: offline ? t('engineOfflineHint') : void 0,
                  onClick: () => onDownload(modelKey),
                },
                `${t('download')} ${size}`,
              ),
        )
      const EFFORT_LEVELS = [
        ['auto', 'effortAuto'],
        ['off', 'effortOff'],
        ['low', 'effortLow'],
        ['high', 'effortHigh'],
        ['max', 'effortMax'],
      ]
      const CONTEXT_LEVELS = [0, 1, 2, 3, 4, 5]
      const modelSelect = ({ t, value, settingKey, routes, onPatch }) =>
        h(
          'select',
          {
            value,
            onChange: event => void onPatch({ [settingKey]: event.target.value }),
            title: t(settingKey),
            'aria-label': t(settingKey),
            style: { ...field(), maxWidth: 220 },
          },
          h('option', { value: 'auto', style: optionStyle2 }, t('autoModel')),
          (routes || []).map(item =>
            h(
              'option',
              {
                key: `${item.provider}|${item.model}`,
                value: `${item.provider}|${item.model}`,
                style: optionStyle2,
              },
              item.name || item.model,
            ),
          ),
        )
      const effortSelect = ({ t, value, settingKey, onPatch }) =>
        h(
          'select',
          {
            value,
            onChange: event => void onPatch({ [settingKey]: event.target.value }),
            title: t(settingKey),
            'aria-label': t(settingKey),
            style: { ...field(), maxWidth: 220 },
          },
          EFFORT_LEVELS.map(([level, label]) =>
            h('option', { key: level, value: level, style: optionStyle2 }, t(label)),
          ),
        )
      const contextSelect = ({ t, value, settingKey, onPatch }) =>
        h(
          'select',
          {
            value: String(value),
            onChange: event => void onPatch({ [settingKey]: Number(event.target.value) }),
            title: t(settingKey),
            'aria-label': t(settingKey),
            style: { ...field(), maxWidth: 220 },
          },
          CONTEXT_LEVELS.map(n =>
            h(
              'option',
              { key: n, value: String(n), style: optionStyle2 },
              n === 0 ? t('contextOff') : t('contextLines', { n }),
            ),
          ),
        )
      const effortRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
        settingRow(label, effortSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })
      const contextRow = ({ t, label, hint: note, settingKey, value, onPatch }) =>
        settingRow(label, contextSelect({ t, value, settingKey, onPatch }), { key: settingKey, hint: note })
      const promptField = (t, { label, note, placeholder, value, settingKey, onPatch, rows = 6 }) =>
        h(
          'div',
          { key: settingKey, style: { margin: `${space2.sm}px 0` } },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'baseline',
                gap: space2.sm,
                marginBottom: space2.xs,
                flexWrap: 'wrap',
              },
            },
            h('span', { style: { fontSize: type2.sm, color: T2.label } }, label),
            h('span', { style: label22() }, note),
          ),
          h('textarea', {
            'aria-label': label,
            defaultValue: value ?? '',
            placeholder,
            rows,
            onBlur: event => void onPatch({ [settingKey]: event.target.value }),
            style: { ...textarea(), width: '100%', minHeight: 96 },
          }),
        )
      const statusDot = (color, recording) =>
        h('span', {
          'aria-hidden': true,
          className: recording ? 'dshm-dot-rec' : void 0,
          style: {
            width: 8,
            height: 8,
            borderRadius: 4,
            flex: '0 0 auto',
            background: color,
            boxSizing: 'border-box',
          },
        })
      function CaptionRow({
        t,
        caption,
        query,
        highlight,
        currentMatchId,
        playingId,
        speakerIds,
        isRenaming,
        renameValue,
        refinedOpen,
        onPlay,
        onRenameInput,
        onRenameCommit,
        onRenameCancel,
        onOpenSpeakerMenu,
        onToggleRefined,
      }) {
        const liveMatchName = caption.speaker == null ? (caption.voiceMatch?.name ?? null) : null
        const hasSpeakerControl =
          caption.speaker != null || caption.speakerConfidence === 0 || speakerIds.length > 0 || liveMatchName
        return h(
          'div',
          {
            key: caption.id,
            id: domKey('mtg', caption.id),
            className: 'dshm-hover-soft',
            style: {
              display: 'grid',
              gridTemplateColumns: 'auto auto minmax(0, 1fr)',
              columnGap: space2.sm + 2,
              rowGap: 2,
              alignItems: 'baseline',
              padding: `${space2.xs}px ${space2.sm}px`,
              borderRadius: radius2.sm,
              background:
                highlight === caption.id
                  ? COLORS2.highlight
                  : currentMatchId === caption.id
                    ? COLORS2.searchMatch
                    : 'transparent',
            },
          },
          h(
            'button',
            {
              type: 'button',
              title: `${playingId === caption.id ? t('stopClip') : t('playClip')} · ${caption.id}`,
              'aria-label': playingId === caption.id ? t('stopClip') : t('playClip'),
              onClick: () => onPlay(caption),
              className: 'dshm-btn',
              style: {
                justifySelf: 'start',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                border: 'none',
                background: 'transparent',
                color: T2.label2,
                font: 'inherit',
                fontSize: type2.xs,
                padding: 0,
                cursor: 'pointer',
                ...mono2,
              },
            },
            h('span', { style: { fontSize: 9, opacity: 0.8 } }, playingId === caption.id ? '■' : '▶'),
            fmtTime(caption.t0),
          ),
          !hasSpeakerControl
            ? h('span')
            : liveMatchName
              ? h(
                  'span',
                  { title: t('voiceprintLiveHint'), style: { ...chip2(), justifySelf: 'start' } },
                  liveMatchName,
                )
              : isRenaming
                ? h('input', {
                    autoFocus: true,
                    list: NAME_LIST_ID,
                    value: renameValue,
                    'aria-label': t('speakerPlaceholder'),
                    placeholder: t('speakerPlaceholder'),
                    onChange: event => onRenameInput(event.target.value),
                    onKeyDown: event => {
                      if (event.key === 'Enter') void onRenameCommit()
                      if (event.key === 'Escape') onRenameCancel()
                    },
                    onBlur: () => void onRenameCommit(),
                    style: { ...field(), height: 22, width: 96, fontSize: type2.xs, padding: '0 6px' },
                  })
                : h(
                    'button',
                    {
                      type: 'button',
                      title: t('speakerHint'),
                      onClick: event => onOpenSpeakerMenu(caption, event),
                      className: 'dshm-btn',
                      style: {
                        justifySelf: 'start',
                        display: 'inline-block',
                        fontSize: type2.xs,
                        fontWeight: 600,
                        letterSpacing: '0.02em',
                        lineHeight: 1.5,
                        padding: 0,
                        borderRadius: 0,
                        border: 'none',
                        background: 'transparent',
                        color: T2.label2,
                        font: 'inherit',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        opacity: caption.speaker == null ? 0.7 : 1,
                      },
                    },
                    caption.speaker == null ? t('speakerUnknown') : captionSpeakerLabel(t, caption),
                  ),
          h(
            'div',
            { style: { minWidth: 0, fontSize: type2.md, lineHeight: 1.6, color: T2.label } },
            h('div', null, renderCaptionText(caption, query)),
            ...translationLines(caption),
            caption.refined
              ? h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      gap: space2.sm,
                      alignItems: 'flex-start',
                      marginTop: space2.xs,
                    },
                  },
                  h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => onToggleRefined(caption.id),
                      title: t('showRefined'),
                      'aria-label': t('showRefined'),
                      'aria-expanded': refinedOpen,
                      className: 'dshm-btn',
                      style: {
                        ...btnGhost2(),
                        height: 20,
                        minWidth: 22,
                        padding: '0 6px',
                        fontSize: 11,
                        borderColor: COLORS2.accentLine,
                        color: COLORS2.accentText,
                      },
                    },
                    t('refinedShort'),
                  ),
                  refinedOpen
                    ? // Refined text is marked by a thin accent rule, not by colour alone.
                      h(
                        'div',
                        {
                          style: {
                            fontSize: type2.sm,
                            lineHeight: 1.6,
                            color: T2.label,
                            opacity: 0.85,
                            paddingLeft: space2.sm,
                            borderLeft: `2px solid ${ACCENT2}`,
                          },
                        },
                        caption.refined,
                      )
                    : null,
                )
              : null,
          ),
        )
      }
      const MemoCaptionRow = memo(CaptionRow)
      function numberedSources(turns) {
        const seen = /* @__PURE__ */ new Map()
        for (const turn of turns) {
          if (turn.speaker === null || turn.speaker === void 0) continue
          const key = turn.source ?? ''
          if (!seen.has(key)) seen.set(key, /* @__PURE__ */ new Set())
          seen.get(key).add(String(turn.speaker))
        }
        return new Set([...seen].filter(([, speakers]) => speakers.size > 1).map(([key]) => key))
      }
      function speakerLabelOf(t, turn, numbered = /* @__PURE__ */ new Set()) {
        if (turn && turn.name) return String(turn.name)
        const source = turn ? (turn.source ?? '') : ''
        if (turn && turn.speaker !== null && turn.speaker !== void 0 && numbered.has(source)) {
          return source === 'remote'
            ? t('speakerRemoteNumbered', { n: turn.speaker })
            : t('speakerNumbered', { n: turn.speaker })
        }
        if (source === 'mic') return t('speakerMe')
        if (source === 'remote') return t('speakerRemote')
        if (turn && turn.speaker !== null && turn.speaker !== void 0) return t('speakerNumbered', { n: turn.speaker })
        return t('speakerLabel')
      }
      function markText(text, query) {
        const source = String(text ?? '')
        const needle = String(query ?? '').trim()
        if (!needle) return source
        const out = []
        const lower = source.toLowerCase()
        const target = needle.toLowerCase()
        let at = 0
        for (;;) {
          const found = lower.indexOf(target, at)
          if (found < 0) break
          if (found > at) out.push(source.slice(at, found))
          out.push(
            h(
              'mark',
              { key: `m${found}`, style: { background: COLORS2.mark, color: 'inherit' } },
              source.slice(found, found + needle.length),
            ),
          )
          at = found + needle.length
        }
        if (at < source.length) out.push(source.slice(at))
        return out
      }
      function DialogueTurn({ t, turn, playingId, highlight, query, onPlay, numbered, captionsById }) {
        const paragraphs = turnParagraphs(turn, captionsById)
        const first = { id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }
        const playing = playingId === first.id
        const marked = Boolean(highlight) && turn.captionIds.includes(highlight)
        const translations = Object.entries(turn.translations ?? {}).filter(
          ([, line]) => typeof line === 'string' && line.trim(),
        )
        return h(
          'div',
          {
            id: domKey('mtg', first.id),
            style: {
              padding: `${space2.sm}px ${space2.md}px ${space2.sm}px ${space2.md}px`,
              marginLeft: space2.xs,
              borderLeft: `2px solid ${marked ? COLORS2.accent : T2.border1}`,
              marginBottom: space2.xs,
              ...(marked ? { background: COLORS2.highlight } : {}),
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'baseline',
                flexWrap: 'wrap',
                gap: `${space2.xs}px ${space2.md}px`,
                marginBottom: space2.xs,
              },
            },
            h(
              'span',
              { style: { fontWeight: 600, fontSize: type2.sm, color: T2.label } },
              speakerLabelOf(t, turn, numbered),
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => onPlay(first),
                title: `${playing ? t('stopClip') : t('playClip')} · ${first.id}`,
                'aria-label': `${playing ? t('stopClip') : t('playClip')} ${fmtTime(turn.t0)}`,
                style: { ...textButton2(), ...mono2, color: T2.label2, padding: 0 },
              },
              `${playing ? '■ ' : ''}${fmtTime(turn.t0)}`,
            ),
            turn.count > 1
              ? h('span', { style: { fontSize: type2.xs, color: T2.label2 } }, t('turnCount', { n: turn.count }))
              : null,
          ),
          ...paragraphs.map((para, index) =>
            h(
              'p',
              {
                key: `${para.captionId ?? 'p'}${index}`,
                id: index > 0 && para.first && para.captionId ? domKey('mtg', para.captionId) : void 0,
                style: {
                  margin: index === 0 ? 0 : `${space2.xs}px 0 0`,
                  fontSize: type2.md,
                  lineHeight: 1.65,
                  color: T2.label,
                },
              },
              index > 0 && para.first && para.captionId && para.t0 != null
                ? h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => onPlay({ id: para.captionId, t0: para.t0, t1: para.t1, source: para.source }),
                      title: `${playingId === para.captionId ? t('stopClip') : t('playClip')} · ${para.captionId}`,
                      'aria-label': `${t('playClip')} ${fmtTime(para.t0)}`,
                      style: {
                        ...textButton2(),
                        ...mono2,
                        color: playingId === para.captionId ? ACCENT2 : T2.label2,
                        padding: 0,
                        marginRight: space2.xs,
                        fontSize: type2.xs,
                      },
                    },
                    fmtTime(para.t0),
                  )
                : null,
              markText(para.text, query),
            ),
          ),
          translations.length > 0
            ? h(
                'div',
                { style: { marginTop: space2.xs, fontSize: type2.sm, lineHeight: 1.6, color: T2.label2 } },
                translations.map(([lang, line]) =>
                  h(
                    'div',
                    { key: lang },
                    h('span', { style: mono2 }, LANG_TAGS[lang] ?? lang),
                    ' ',
                    markText(line, query),
                  ),
                ),
              )
            : null,
        )
      }
      function DialogueView({ t, turns, status, query, highlight, playingId, onPlay, captions }) {
        const captionsById = React.useMemo(
          () => new Map((Array.isArray(captions) ? captions : []).map(caption => [String(caption.id), caption])),
          [captions],
        )
        if (!Array.isArray(turns) || turns.length === 0) {
          return h(
            'div',
            { style: { padding: `${space2.xl * 2}px ${space2.lg}px`, textAlign: 'center', color: T2.label2 } },
            h('div', { style: serifTitle(type2.lg, { color: T2.label, marginBottom: space2.sm }) }, t('emptyTitle')),
            h(
              'div',
              { style: { fontSize: type2.sm, lineHeight: 1.7 } },
              status === 'offline' ? t('engineDown') : t('emptyTranscript'),
            ),
          )
        }
        const numbered = numberedSources(turns)
        return turns.map(turn =>
          h(DialogueTurn, { key: turn.id, t, turn, playingId, highlight, query, onPlay, numbered, captionsById }),
        )
      }
      function TranscriptView({ t, captions, status, renaming, showRefined, openRefined, ...row }) {
        if (captions.length === 0) {
          return h(
            'div',
            {
              style: {
                padding: `${space2.xl * 2}px ${space2.lg}px`,
                textAlign: 'center',
                color: T2.label2,
              },
            },
            h('div', { style: serifTitle(type2.lg, { color: T2.label, marginBottom: space2.sm }) }, t('emptyTitle')),
            h(
              'div',
              { style: { fontSize: type2.sm, lineHeight: 1.7 } },
              status === 'offline' ? t('engineDown') : t('emptyTranscript'),
            ),
          )
        }
        return captions.map(caption => {
          const isRenaming = Boolean(renaming && renaming.id === caption.id)
          return h(MemoCaptionRow, {
            key: caption.id,
            t,
            caption,
            ...row,
            isRenaming,
            renameValue: isRenaming ? renaming.value : '',
            refinedOpen: Boolean(showRefined || openRefined[caption.id]),
          })
        })
      }
      function MinutesAuditNotice({ t, audit }) {
        const counts = (audit && audit.counts) || {}
        const stale = Boolean(audit && audit.stale)
        const status = audit && !stale ? audit.status : 'unverified'
        const text =
          status === 'verified'
            ? t('minutesVerified', { n: counts.verified ?? 0 })
            : status === 'partial'
              ? t('minutesPartial', { n: counts.verified ?? 0, pending: counts.pending ?? 0 })
              : status === 'review'
                ? t('minutesReview', { n: counts.pending ?? 0 })
                : stale
                  ? t('minutesStale')
                  : t('minutesUnverified')
        const verified = status === 'verified'
        return h(
          'div',
          {
            role: 'status',
            style: {
              margin: `0 0 ${space2.md}px`,
              padding: `${space2.sm}px ${space2.md}px`,
              borderRadius: radius2.sm,
              background: verified ? COLORS2.verifiedBg : COLORS2.warnBg,
              border: `1px solid ${verified ? COLORS2.verifiedBorder : COLORS2.annotationBorder}`,
              fontSize: type2.xs,
              lineHeight: 1.6,
            },
          },
          h(
            'div',
            { style: { fontWeight: 600, color: verified ? T2.success : T2.warn } },
            verified ? `✓ ${text}` : text,
          ),
          (counts.repaired ?? 0) > 0 && !stale
            ? h('div', { style: { ...label22(), marginTop: 2 } }, t('minutesRepaired', { n: counts.repaired }))
            : null,
        )
      }
      const MINUTES_SECTION_KEYS = [
        ['overview', /^(速览|Overview|概要)$/],
        ['chapters', /^(章节|Chapters|章立て)$/],
        ['qa', /^(问答|Q&A|質疑応答)$/],
        ['metrics', /^(关键指标|Key figures|主要指標)$/],
      ]
      function splitMinutesSections(markdown) {
        const parts = { overview: [], chapters: [], qa: [], metrics: [], rest: [] }
        let current = 'rest'
        for (const line of String(markdown ?? '').split('\n')) {
          if (line.startsWith('## ')) {
            const heading = line.slice(3).trim()
            const hit = MINUTES_SECTION_KEYS.find(([, pattern]) => pattern.test(heading))
            current = hit ? hit[0] : 'rest'
          }
          parts[current].push(line)
        }
        return Object.fromEntries(Object.entries(parts).map(([key, lines]) => [key, lines.join('\n').trim()]))
      }
      const readImageFile = file =>
        new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result ?? ''))
          reader.onerror = () => reject(reader.error ?? new Error('cannot read image'))
          reader.readAsDataURL(file)
        })
      function NotesQaPane({ t, notes, qa, meetingId = null, onSaveNotes, onAsk }) {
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
        const pasteImages = async files => {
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
              insertText(imageMarkdown(name))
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
          void pasteImages(files)
        }
        const imageNames = noteImages(value)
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
              style: { padding: `${space2.sm}px ${space2.lg}px`, fontSize: type2.sm, fontWeight: 600, color: T2.label },
            },
            t('myNotes'),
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
              margin: `0 ${space2.lg}px`,
              minHeight: 90,
              flex: '0 0 auto',
              resize: 'vertical',
              fontFamily: 'inherit',
              lineHeight: 1.6,
            },
          }),
          h(
            'div',
            { style: { ...label22(), padding: `${space2.xs}px ${space2.lg}px`, minHeight: 18 } },
            saveState === 'saving'
              ? t('saving')
              : saveState === 'saved'
                ? t('notesSaved')
                : saveState === 'failed'
                  ? t('notesSaveFailed')
                  : t('notesHint'),
          ),
          imageNames.length > 0
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: space2.xs,
                    padding: `0 ${space2.lg}px ${space2.sm}px`,
                  },
                },
                ...imageNames.map(name =>
                  token
                    ? h(
                        'a',
                        {
                          key: name,
                          href: imageUrl(name),
                          target: '_blank',
                          rel: 'noopener noreferrer',
                          style: { display: 'block', maxWidth: '100%' },
                        },
                        h('img', {
                          src: imageUrl(name),
                          alt: t('noteImage'),
                          style: {
                            maxWidth: '100%',
                            maxHeight: 180,
                            borderRadius: radius2.sm,
                            border: `1px solid ${T2.border1}`,
                            display: 'block',
                          },
                        }),
                      )
                    : null,
                ),
              )
            : null,
          h(
            'div',
            {
              style: {
                borderTop: `1px solid ${T2.border1}`,
                margin: `${space2.xs}px 0 0`,
                padding: `${space2.sm}px ${space2.lg}px 0`,
                fontSize: type2.sm,
                fontWeight: 600,
                color: T2.label,
              },
            },
            t('askAi'),
          ),
          h(
            'div',
            { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: `${space2.xs}px ${space2.lg}px` } },
            items.length === 0
              ? h('div', { style: hint2() }, t('askHint'))
              : items.map(item =>
                  h(
                    'div',
                    { key: item.qid, style: { marginBottom: space2.sm, fontSize: type2.sm, lineHeight: 1.6 } },
                    h('div', { style: { fontWeight: 600, color: T2.label } }, `Q  ${item.q}`),
                    item.pending
                      ? h('div', { style: { ...label22(), marginTop: 2 } }, t('askPending'))
                      : item.error
                        ? h('div', { style: { color: T2.error, marginTop: 2 } }, t('askFailed', { reason: item.error }))
                        : h('div', { style: { color: T2.label, marginTop: 2, whiteSpace: 'pre-wrap' } }, item.a),
                  ),
                ),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                gap: space2.xs,
                padding: `${space2.xs}px ${space2.lg}px ${space2.sm}px`,
                borderTop: `1px solid ${T2.border1}`,
              },
            },
            h('input', {
              type: 'text',
              value: questionText,
              placeholder: t('askPlaceholder'),
              'aria-label': t('askAi'),
              onChange: event => setQuestion(event.target.value),
              onKeyDown: event => {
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
                style: { ...btnPrimary2(), ...(questionText.trim() ? {} : disabledStyle2) },
              },
              t('askSend'),
            ),
          ),
        )
      }
      function MeetingRightPane({ t, minutesProps, notesProps }) {
        const [picked, setPicked] = React.useState(null)
        const tab = picked === 'notes' ? 'notes' : 'minutes'
        const tabs = [
          ['minutes', t('minutes')],
          ['notes', t('notes')],
        ]
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
          h(
            'div',
            {
              role: 'tablist',
              'aria-label': t('minutes'),
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space2.xs,
                padding: `0 ${space2.md}px`,
                borderBottom: `1px solid ${T2.border1}`,
              },
            },
            ...tabs.map(([key, label]) =>
              h(
                'button',
                {
                  key,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': tab === key ? 'true' : 'false',
                  onClick: () => setPicked(key === 'notes' ? 'notes' : null),
                  className: 'dshm-btn',
                  style: tab === key ? tabActive2() : tabIdle2(),
                },
                label,
              ),
            ),
          ),
          tab === 'minutes'
            ? h(MinutesSplitPane, minutesProps)
            : h(NotesQaPane, { ...notesProps, key: notesProps.meetingKey }),
        )
      }
      function MinutesSplitPane({ t, minutes, audit, viewing, onJump, onCopy, busy = false, onGenerate }) {
        const source = viewing ? viewing.minutes : minutes
        const loaded = source !== null
        const hasMinutes = loaded && source.trim().length > 0
        const [section2, setSection] = React.useState(null)
        const parts = hasMinutes ? splitMinutesSections(source) : {}
        const tabs = hasMinutes
          ? [
              ['overview', t('sectionOverview')],
              ['chapters', t('sectionChapters')],
              ['qa', t('sectionQa')],
              ['metrics', t('sectionMetrics')],
              ['all', t('sectionAll')],
            ].filter(([key]) => key === 'all' || parts[key])
          : []
        const active = tabs.some(([key]) => key === section2) ? section2 : tabs[0]?.[0]
        const shown = hasMinutes ? (active === 'all' ? source : parts[active]) : ''
        const generateLabel = busy ? t('minutesGenerating') : hasMinutes ? t('regenerateMinutes') : t('generateMinutes')
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 } },
          h(
            'div',
            {
              role: 'tablist',
              'aria-label': t('minutes'),
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space2.xs,
                padding: `${space2.xs}px ${space2.md}px`,
                borderBottom: `1px solid ${T2.border1}`,
                flexWrap: 'wrap',
              },
            },
            ...tabs.map(([key, label]) =>
              h(
                'button',
                {
                  key,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': active === key ? 'true' : 'false',
                  'aria-current': active === key ? 'page' : void 0,
                  onClick: () => setSection(key),
                  className: 'dshm-btn',
                  style: active === key ? tabActive2() : tabIdle2(),
                },
                label,
              ),
            ),
            h('span', { style: { flex: 1 } }),
            // The generate/regenerate control lives on the minutes pane itself: in
            // the two-column layout the page tab is the dialogue, so the tab bar's
            // minutes actions are not on screen. A failed or empty run stays
            // clickable the moment it is no longer generating.
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                onClick: () => {
                  if (onGenerate) onGenerate()
                },
                disabled: busy,
                'aria-label': generateLabel,
                style: {
                  ...btnSecondary2(),
                  height: 26,
                  padding: '0 10px',
                  fontSize: type2.sm,
                  ...(busy ? disabledStyle2 : {}),
                },
              },
              generateLabel,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: { ...textButton2(), color: T2.label2, ...(hasMinutes ? {} : disabledStyle2) },
                onClick: () => void onCopy(source),
                disabled: !hasMinutes,
              },
              t('copyMinutes'),
            ),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: `${space2.sm}px ${space2.lg}px ${space2.xl}px`,
                fontSize: type2.md,
                lineHeight: 1.7,
              },
            },
            !loaded
              ? h('div', { style: { ...label22(), padding: space2.xl, textAlign: 'center' } }, t('loading'))
              : !hasMinutes
                ? h(MinutesPane, { t, minutes, audit, viewing, onJump })
                : h(
                    React.Fragment,
                    null,
                    active === 'all' || active === 'overview' ? h(MinutesAuditNotice, { t, audit }) : null,
                    renderMarkdown(shown, onJump),
                  ),
          ),
        )
      }
      function usePlayer(items, playingId, play, stop) {
        const [active, setActive] = React.useState(false)
        const [index, setIndex] = React.useState(0)
        const [rate, setRate] = React.useState(1)
        const rateRef = React.useRef(1)
        rateRef.current = rate
        const requested = React.useRef(null)
        const started = React.useRef(false)
        React.useEffect(() => {
          if (!active) return void 0
          if (playingId !== null) {
            if (playingId === requested.current) started.current = true
            return void 0
          }
          if (requested.current !== null) {
            if (!started.current) return void 0
            requested.current = null
            started.current = false
            setIndex(current2 => current2 + 1)
            return void 0
          }
          if (index >= items.length) {
            setActive(false)
            return void 0
          }
          const item = items[index]
          if (!item) {
            setIndex(current2 => current2 + 1)
            return void 0
          }
          requested.current = item.id
          void play(item)
          return void 0
        }, [active, playingId, index, items, play])
        React.useEffect(
          () => () => {
            if (active) stop()
          },
          [active, stop],
        )
        const toggle = () => {
          if (active) {
            setActive(false)
            stop()
          } else {
            setActive(true)
          }
        }
        const cycleRate = () => setRate(current2 => (current2 === 1 ? 1.5 : current2 === 1.5 ? 2 : 1))
        const current = items[Math.min(index, Math.max(0, items.length - 1))]
        return { active, rate, rateRef, toggle, cycleRate, current }
      }
      function dateLabelText(when) {
        if (!when || typeof when === 'string') return String(when ?? '')
        return when.fallback ? String(when.date ?? '') : [when.date, when.time].filter(Boolean).join(' ')
      }
      function TranscriptSplitPane({
        t,
        title,
        dateLabel,
        wordCount,
        tags,
        turns,
        captions,
        status,
        view,
        speakerIds,
        speakers,
        player,
        durationSeconds,
        onCopyTranscript,
        listRef,
        onListScroll,
      }) {
        const body =
          turns.length > 0
            ? turns.map(turn => ({ id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }))
            : captions
        const elapsed = player.active && player.current ? player.current.t0 : 0
        const total = durationSeconds ?? (captions.length > 0 ? captions[captions.length - 1].t1 : 0)
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } },
          h(
            'div',
            {
              style: {
                padding: `${space2.md}px ${space2.lg}px ${space2.xs}px`,
                borderBottom: `1px solid ${T2.border1}`,
              },
            },
            h('div', { style: serifTitle(type2.lg, { lineHeight: 1.3 }) }, title),
            h(
              'div',
              {
                style: {
                  ...label22(),
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: `${space2.xs}px ${space2.md}px`,
                  marginTop: space2.xs,
                  alignItems: 'center',
                },
              },
              h('span', null, dateLabel),
              h('span', null, t('wordCount', { n: wordCount, m: Math.max(1, Math.round(wordCount / 500)) })),
              ...(tags || []).map(tag => h('span', { key: tag, style: chip2() }, tag)),
            ),
          ),
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space2.sm,
                padding: `${space2.xs}px ${space2.md}px ${space2.xs}px ${space2.lg}px`,
                borderBottom: `1px solid ${T2.border1}`,
              },
            },
            view.search
              ? h(MeetingSearchBox, {
                  t,
                  search: view.search,
                  query: view.query,
                  occurrences: view.occurrences,
                  safeMatchIndex: view.safeMatchIndex,
                  onSearch: view.updateSearch,
                  onStep: view.stepMatch,
                })
              : null,
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: { ...textButton2(), color: T2.label2 },
                onClick: () => void onCopyTranscript(),
              },
              t('copyTranscript'),
            ),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: `${space2.sm}px ${space2.lg}px`,
                fontSize: type2.md,
                lineHeight: 1.6,
              },
              ref: listRef,
              onScroll: onListScroll,
            },
            turns.length > 0
              ? h(DialogueView, {
                  t,
                  turns,
                  captions,
                  status,
                  query: view.query,
                  highlight: view.highlight,
                  playingId: view.playingId,
                  onPlay: view.playCaption,
                })
              : h(TranscriptView, {
                  t,
                  captions,
                  status,
                  query: view.query,
                  highlight: view.highlight,
                  currentMatchId: view.currentMatchId,
                  playingId: view.playingId,
                  speakerIds,
                  renaming: speakers.renaming,
                  showRefined: view.showRefined,
                  openRefined: view.openRefined,
                  onPlay: view.playCaption,
                  onRenameInput: speakers.renameInput,
                  onRenameCommit: speakers.commitRename,
                  onRenameCancel: speakers.cancelRename,
                  onOpenSpeakerMenu: speakers.openSpeakerMenu,
                  onToggleRefined: view.toggleRefined,
                }),
          ),
          // The player bar: play or pause, the time inside the record, a progress
          // line, and the speed.
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space2.sm,
                padding: `${space2.xs}px ${space2.lg}px`,
                borderTop: `1px solid ${T2.border1}`,
              },
            },
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                'aria-label': player.active ? t('pause') : t('play'),
                onClick: player.toggle,
                disabled: body.length === 0,
                style: {
                  ...btnPrimary2(),
                  width: 32,
                  height: 32,
                  padding: 0,
                  borderRadius: 16,
                  ...(body.length === 0 ? disabledStyle2 : {}),
                },
              },
              player.active ? '❚❚' : '▶',
            ),
            h('span', { style: { ...mono2, fontSize: type2.sm, color: T2.label2 } }, fmtTime(elapsed)),
            h(
              'div',
              { style: { flex: 1, height: 3, borderRadius: 2, background: T2.bgLayer2, overflow: 'hidden' } },
              h('div', {
                style: {
                  width: `${total > 0 ? Math.min(100, (elapsed / total) * 100) : 0}%`,
                  height: '100%',
                  background: ACCENT2,
                },
              }),
            ),
            h('span', { style: { ...mono2, fontSize: type2.sm, color: T2.label2 } }, fmtTime(total)),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                style: { ...textButton2(), ...mono2, color: T2.label2 },
                onClick: player.cycleRate,
                'aria-label': t('playSpeed'),
              },
              `${player.rate}x`,
            ),
          ),
        )
      }
      function MinutesPane({ t, minutes, audit, viewing, onJump }) {
        const source = viewing ? viewing.minutes : minutes
        if (source === null)
          return h('div', { style: { ...label22(), padding: space2.xl, textAlign: 'center' } }, t('loading'))
        if (!source.trim()) {
          return h(
            'div',
            { style: { padding: space2.lg, fontSize: type2.sm, lineHeight: 1.7, color: T2.label2 } },
            h('div', { style: serifTitle(type2.lg, { marginBottom: space2.sm }) }, t('minutesEmptyTitle')),
            h('div', { style: { marginBottom: space2.md } }, t('minutesEmpty')),
            h(
              'div',
              { style: { ...card2(), fontFamily: SERIF2, fontSize: type2.sm, lineHeight: 1.7, color: T2.label } },
              t('minutesHint'),
            ),
          )
        }
        return h(
          'div',
          { style: { padding: `${space2.xs}px ${space2.xs}px ${space2.xl}px`, fontSize: type2.md, lineHeight: 1.7 } },
          h(MinutesAuditNotice, { t, audit }),
          renderMarkdown(source, onJump),
        )
      }
      const EXPORT_FORMATS = [
        ['md', 'exportMd'],
        ['json', 'exportJson'],
        ['srt', 'exportSrt'],
        ['txt', 'exportTxt'],
      ]
      function LibraryFilters({ t, filter, onFilter, facets, searching, count }) {
        const tags = facets?.tags ?? []
        const dateField = (key, label) =>
          h(
            'label',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: type2.xs, color: T2.label2 } },
            label,
            h('input', {
              type: 'date',
              value: filter[key] ?? '',
              'aria-label': label,
              onChange: event => onFilter({ ...filter, [key]: event.target.value }),
              style: { ...field(), height: 26, fontSize: type2.xs, padding: '0 6px' },
            }),
          )
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: space2.sm, marginBottom: space2.md } },
          h(
            'div',
            { style: { display: 'flex', gap: space2.sm, alignItems: 'center', flexWrap: 'wrap' } },
            h('input', {
              type: 'search',
              value: filter.q ?? '',
              placeholder: t('librarySearchPlaceholder'),
              'aria-label': t('librarySearchPlaceholder'),
              onChange: event => onFilter({ ...filter, q: event.target.value }),
              style: { ...field(), flex: '1 1 180px', height: 30 },
            }),
            h(
              'span',
              { style: { ...label22(), ...mono2, whiteSpace: 'nowrap' } },
              searching ? t('loading') : t('libraryCount', { n: count }),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: space2.sm, alignItems: 'center', flexWrap: 'wrap' } },
            h(
              'select',
              {
                value: filter.project ?? '',
                'aria-label': t('libraryProject'),
                title: t('libraryProject'),
                onChange: event => onFilter({ ...filter, project: event.target.value }),
                style: { ...field(), maxWidth: 160 },
              },
              h('option', { value: '', style: optionStyle2 }, t('libraryProjectAll')),
              (facets?.projects ?? []).map(project =>
                h('option', { key: project, value: project, style: optionStyle2 }, project),
              ),
            ),
            dateField('from', t('libraryFrom')),
            dateField('to', t('libraryTo')),
            hasLibraryFilter(filter)
              ? actionButton(t('libraryReset'), () => onFilter({ q: '', project: '', tag: '', from: '', to: '' }), {
                  key: 'libraryReset',
                })
              : null,
          ),
          tags.length > 0
            ? h(
                'div',
                { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                h('span', { style: label22() }, t('libraryTags')),
                ...tags.map(tag =>
                  h(
                    'button',
                    {
                      key: tag,
                      type: 'button',
                      'aria-pressed': filter.tag === tag ? 'true' : 'false',
                      onClick: () => onFilter(toggleTag(filter, tag)),
                      className: 'dshm-btn',
                      style: { ...chip2(filter.tag === tag ? 'accent' : 'idle'), cursor: 'pointer', font: 'inherit' },
                    },
                    `#${tag}`,
                  ),
                ),
              )
            : null,
        )
      }
      function LibraryRow({
        t,
        item,
        snippet,
        query,
        selected,
        onToggleSelected,
        onOpen,
        onEdit,
        exportOpen,
        onToggleExport,
        onExport,
        locale,
      }) {
        const info = item.info ?? {}
        const title = meetingTitleOf(item, t('untitled'))
        const when = meetingDateLabel(item.id, item.startedAt, locale)
        const badges = []
        if (item.minutes || item.recutMinutes) {
          badges.push([t('badgeMinutes'), !item.minutes && item.recutMinutes ? t('badgeMinutesRecut') : void 0])
        }
        if (item.refined) badges.push([t('badgeRefined')])
        if (item.recutId || item.recutOf) badges.push([t('badgeRecut')])
        if (item.diarization) badges.push([t('badgeSpeaker')])
        if (item.importedFrom) badges.push([t('badgeImported'), item.importedFrom])
        if (item.translated === true) badges.push([t('badgeTranslated')])
        const tags = Array.isArray(info.tags) ? info.tags : []
        return h(
          'div',
          {
            key: item.id,
            className: 'dshm-hover-soft',
            style: { borderBottom: `1px solid ${T2.border1}`, padding: `${space2.md}px ${space2.xs}px` },
          },
          h(
            'div',
            {
              style: {
                display: 'grid',
                gridTemplateColumns: `auto minmax(0, 1fr) auto`,
                columnGap: space2.sm + 2,
                alignItems: 'start',
              },
            },
            h('input', {
              type: 'checkbox',
              checked: Boolean(selected),
              'aria-label': t('selectMeeting'),
              onChange: event => onToggleSelected(item.id, event.target.checked),
              style: { marginTop: 5, accentColor: T2.brand },
            }),
            h(
              'div',
              { style: { minWidth: 0 } },
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => onOpen(item.id),
                  title,
                  className: 'dshm-btn',
                  style: {
                    display: 'block',
                    maxWidth: '100%',
                    textAlign: 'left',
                    border: 'none',
                    background: 'transparent',
                    padding: 0,
                    cursor: 'pointer',
                    font: 'inherit',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    ...serifTitle(type2.lg, { textAlign: 'left' }),
                  },
                },
                title,
              ),
              h(
                'div',
                {
                  style: {
                    ...label22(),
                    ...mono2,
                    marginTop: 2,
                    display: 'flex',
                    gap: space2.sm,
                    flexWrap: 'wrap',
                    alignItems: 'baseline',
                  },
                },
                h('span', null, when.fallback ? when.date : `${when.date} ${when.time}`),
                // The same clock as the masthead: 12:34, or 1:02:03 past an hour.
                item.durationSeconds ? h('span', null, fmtElapsed(item.durationSeconds)) : null,
                h('span', null, t('segments', { n: item.captions })),
                info.project ? h('span', { style: { color: T2.label } }, info.project) : null,
              ),
              badges.length > 0 || tags.length > 0
                ? h(
                    'div',
                    { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
                    ...badges.map(([label, note]) =>
                      h('span', { key: label, title: note, style: chip2('solid') }, label),
                    ),
                    ...tags.map(tag => h('span', { key: `tag-${tag}`, style: chip2() }, `#${tag}`)),
                  )
                : null,
              snippet
                ? h(
                    'div',
                    {
                      style: {
                        ...label22(),
                        marginTop: 6,
                        padding: `${space2.xs}px ${space2.sm}px`,
                        borderLeft: `2px solid ${COLORS2.accentLine}`,
                        color: T2.label,
                        lineHeight: 1.6,
                      },
                    },
                    highlightMatches(snippet, query),
                  )
                : null,
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 } },
              actionButton(t('editInfo'), () => onEdit(item), { key: domKey('edit', item.id) }),
              actionButton(t('exportMenu'), () => onToggleExport(item.id), {
                key: domKey('export', item.id),
                title: t('exportMenu'),
                expanded: exportOpen ? 'true' : 'false',
                controls: domKey('export-menu', item.id),
              }),
            ),
          ),
          exportOpen
            ? h(
                'div',
                // A disclosure, not a menu: the toggle carries aria-expanded/aria-controls.
                {
                  id: domKey('export-menu', item.id),
                  role: 'group',
                  'aria-label': t('exportMenu'),
                  style: {
                    display: 'flex',
                    gap: 6,
                    flexWrap: 'wrap',
                    padding: `${space2.xs}px 0 ${space2.xs}px ${space2.xl + space2.xs}px`,
                  },
                },
                ...EXPORT_FORMATS.map(([format, key]) =>
                  h(
                    'button',
                    {
                      key: format,
                      type: 'button',
                      className: 'dshm-btn',
                      onClick: () => onExport(item, format),
                      style: { ...btnSecondary2(), fontSize: type2.xs },
                    },
                    t(key),
                  ),
                ),
              )
            : null,
        )
      }
      function LibraryPane({
        t,
        rows,
        snippets,
        query,
        filter,
        onFilter,
        facets,
        searching,
        searchFailed,
        loaded,
        selected,
        onToggleSelected,
        onOpen,
        onEdit,
        exportMenuId,
        onToggleExport,
        onExport,
        editor,
        locale,
      }) {
        const rowWithEditor = item =>
          h(
            React.Fragment,
            { key: item.id },
            h(LibraryRow, {
              t,
              item,
              locale,
              snippet: snippets.get(item.id) ?? null,
              query,
              selected: selected[item.id],
              onToggleSelected,
              onOpen,
              onEdit,
              exportOpen: exportMenuId === item.id,
              onToggleExport,
              onExport,
            }),
            editor && editor.item && editor.item.id === item.id ? h(MeetingInfoEditor, { t, ...editor }) : null,
          )
        return h(
          'div',
          null,
          h(LibraryFilters, {
            t,
            filter,
            onFilter,
            facets,
            searching,
            count: rows?.length ?? 0,
          }),
          searchFailed
            ? h(
                'div',
                { role: 'alert', style: { ...label22(), color: T2.error, padding: space2.md, textAlign: 'center' } },
                t('librarySearchFailed'),
              )
            : // A search in flight with nothing to show yet is still loading, not "no match".
              !loaded || (searching && rows.length === 0)
              ? h('div', { style: { ...label22(), padding: space2.xl, textAlign: 'center' } }, t('loading'))
              : rows.length === 0
                ? h(
                    'div',
                    { style: { ...label22(), padding: space2.xl, textAlign: 'center', lineHeight: 1.7 } },
                    hasLibraryFilter(filter) ? t('libraryNoMatch') : t('libraryEmpty'),
                  )
                : rows.map(rowWithEditor),
        )
      }
      function MeetingInfoEditor({ t, item, draft, saving, onDraft, onAddTag, onRemoveTag, onSave, onClose }) {
        const fieldStyle = { ...field(), width: '100%' }
        return h(
          'div',
          {
            id: EDITOR_ID,
            role: 'group',
            'aria-label': t('editInfo'),
            style: {
              ...card2(),
              margin: `${space2.sm}px 0 ${space2.md}px`,
              display: 'flex',
              flexDirection: 'column',
              gap: space2.sm,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: space2.sm } },
            h('span', { style: serifTitle(type2.md) }, t('editInfo')),
            h('span', { style: { flex: 1 } }),
            actionButton(t('cancel'), onClose, { key: 'infoCancel' }),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                onClick: onSave,
                'aria-disabled': saving ? 'true' : void 0,
                style: { ...btnPrimary2(), ...(saving ? disabledStyle2 : {}) },
              },
              saving ? t('saving') : t('save'),
            ),
          ),
          h(
            'label',
            { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type2.xs, color: T2.label2 } },
            t('infoTitle'),
            h('input', {
              type: 'text',
              value: draft.title,
              placeholder: t('infoTitlePlaceholder'),
              onChange: event => onDraft({ title: event.target.value }),
              style: { ...fieldStyle, color: T2.label, fontFamily: SERIF2, fontSize: type2.md },
            }),
          ),
          h(
            'label',
            { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type2.xs, color: T2.label2 } },
            t('infoProject'),
            h('input', {
              type: 'text',
              value: draft.project,
              placeholder: t('infoProjectPlaceholder'),
              onChange: event => onDraft({ project: event.target.value }),
              style: { ...fieldStyle, color: T2.label },
            }),
          ),
          h(
            'div',
            { role: 'group', 'aria-label': t('infoTags'), style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('span', { style: { fontSize: type2.xs, color: T2.label2 } }, `${t('infoTags')} · ${t('infoTagsHint')}`),
            h(
              'div',
              {
                className: 'dshm-chipbox',
                style: {
                  ...field(),
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 4,
                  height: 'auto',
                  minHeight: 28,
                  padding: '3px 6px',
                  cursor: 'text',
                },
                onClick: event => {
                  const input = event.currentTarget.querySelector('input')
                  if (input) input.focus()
                },
              },
              ...draft.tags.map((tag, index) =>
                h(
                  'span',
                  { key: `${tag}-${index}`, style: { ...chipRemovable2(), alignSelf: 'center', maxWidth: '100%' } },
                  h('span', { style: chipName2() }, tag),
                  h(
                    'button',
                    {
                      type: 'button',
                      title: t('removeName'),
                      'aria-label': `${t('removeName')} ${tag}`,
                      onClick: () => onRemoveTag(index),
                      style: {
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        cursor: 'pointer',
                        font: 'inherit',
                        lineHeight: 1,
                        padding: 0,
                        opacity: 0.7,
                      },
                    },
                    '×',
                  ),
                ),
              ),
              h('input', {
                type: 'text',
                value: draft.tagDraft,
                'aria-label': t('infoTags'),
                placeholder: tagsPlaceholder(t, draft.tags.length),
                onChange: event => onDraft({ tagDraft: event.target.value }),
                onKeyDown: event => {
                  if (event.nativeEvent && event.nativeEvent.isComposing) return
                  if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
                    event.preventDefault()
                    onAddTag()
                  } else if (event.key === 'Backspace' && !draft.tagDraft && draft.tags.length > 0) {
                    onRemoveTag(draft.tags.length - 1)
                  }
                },
                onBlur: () => onAddTag(),
                style: {
                  flex: '1 1 80px',
                  minWidth: 60,
                  height: 22,
                  border: 'none',
                  background: 'transparent',
                  color: T2.label,
                  font: 'inherit',
                  fontSize: type2.sm,
                  padding: '0 2px',
                },
              }),
            ),
          ),
          h(
            'label',
            { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type2.xs, color: T2.label2 } },
            t('infoNotes'),
            h('textarea', {
              value: draft.notes,
              placeholder: t('infoNotesPlaceholder'),
              rows: 3,
              onChange: event => onDraft({ notes: event.target.value }),
              style: { ...textarea(), width: '100%', color: T2.label },
            }),
          ),
        )
      }
      const EDITOR_ID = 'dshm-info-editor'
      const tagsPlaceholder = (t, count) => (count === 0 ? t('infoTagsHint') : t('infoTagsAdd'))
      function SpeakerMenu({ t, menu, speakerIds, lookupSpeakerName, onClose, onAssign, onMerge, onRename }) {
        if (!menu) return null
        const current = menu.key
        const menuSpeakerIds = speakerIds.filter(id => parseSpeakerRef(id).source === menu.source)
        const labelFor = id => speakerRefLabel(t, id, lookupSpeakerName(id))
        const close = onClose
        const menuRow = (label, children) =>
          h(
            'div',
            {
              style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 },
            },
            h('span', { style: label22() }, label),
            ...children,
          )
        const chips = menuSpeakerIds.map(id =>
          smallButton(
            id === current ? `[${labelFor(id)}]` : labelFor(id),
            () => onAssign(menu.id, parseSpeakerRef(id).speaker, menu.source),
            domKey('assign', id),
          ),
        )
        return h(
          React.Fragment,
          null,
          h('div', { style: { position: 'fixed', inset: 0, zIndex: 30 }, onMouseDown: close }),
          h(
            'div',
            {
              role: 'dialog',
              'aria-label': current == null ? t('speakerUnknown') : labelFor(current),
              // Focus lives inside the popover while it is open, so Escape reaches it.
              onKeyDown: event => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  close()
                }
              },
              style: {
                position: 'fixed',
                left: menu.x,
                top: menu.y,
                zIndex: 31,
                width: 250,
                padding: `${space2.sm}px ${space2.md}px ${space2.md}px`,
                borderRadius: radius2.md,
                fontSize: type2.xs,
                lineHeight: 1.5,
                color: T2.label,
                background: T2.bgOverlay,
                border: `1px solid ${T2.border2}`,
                boxShadow: `0 12px 32px ${COLORS2.overlayShadow}`,
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: space2.sm } },
              h('span', { style: serifTitle(type2.md) }, current == null ? t('speakerUnknown') : labelFor(current)),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  type: 'button',
                  title: t('close'),
                  'aria-label': t('close'),
                  autoFocus: true,
                  onClick: close,
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: T2.label2,
                    cursor: 'pointer',
                    fontSize: 14,
                    padding: 0,
                    lineHeight: 1,
                  },
                },
                '×',
              ),
            ),
            current != null
              ? h(
                  'div',
                  { style: { marginTop: space2.xs } },
                  smallButton(
                    t('renameSpeaker'),
                    () => onRename(menu.id, current, lookupSpeakerName(current)),
                    'rename',
                  ),
                )
              : null,
            menuRow(t('speakerAssign'), [
              ...chips,
              smallButton(t('speakerNew'), () => onAssign(menu.id, 'new', menu.source), 'new'),
              current != null
                ? smallButton(t('speakerClear'), () => onAssign(menu.id, 'none', menu.source), 'clear')
                : null,
            ]),
            current != null && menuSpeakerIds.filter(id => id !== current).length > 0
              ? menuRow(
                  t('speakerMerge', { name: labelFor(current) }),
                  menuSpeakerIds
                    .filter(id => id !== current)
                    .map(id => smallButton(labelFor(id), () => onMerge(current, id, menu.source), domKey('merge', id))),
                )
              : null,
          ),
        )
      }
      function MeetingActions({
        t,
        tab,
        state,
        captions,
        recording,
        hasRecut,
        supportsDiarize,
        speakerIds,
        voiceprintCount,
        retranslate,
        retranslateActive,
        targets,
        hasMinutes,
        minutesBusy,
        onDiarize,
        onMatchVoiceprints,
        onAskDeleteDiarization,
        onRefine,
        onRecut,
        recutting,
        onStartRetranslate,
        onCopyTranscript,
        onRequestMinutes,
        onRefreshMinutes,
        onCopyMinutes,
        onBlocked,
      }) {
        const buttons = []
        const btn = (label, onClick, options) => actionButton(label, onClick, { onBlocked, ...options })
        if (tab === 'transcript') {
          const diarizeReason = recording
            ? t('reasonRecording')
            : !supportsDiarize
              ? t('reasonNoDiarization')
              : state.diarizing
                ? t('reasonDiarizing')
                : state.refining
                  ? t('reasonRefining')
                  : null
          buttons.push(
            btn(speakerIds.length > 0 ? t('diarizeAgain') : t('diarizeNow'), onDiarize, {
              key: 'diarize',
              disabled: diarizeReason !== null,
              reason: diarizeReason,
            }),
          )
          const voiceprintReason = !supportsDiarize
            ? t('reasonNoDiarization')
            : speakerIds.length === 0
              ? t('reasonNeedSpeakers')
              : voiceprintCount === 0
                ? t('voiceprintNoProfiles')
                : recording
                  ? t('reasonRecording')
                  : state.diarizing
                    ? t('reasonDiarizing')
                    : state.refining
                      ? t('reasonRefining')
                      : recutting
                        ? t('reasonRecutting')
                        : null
          buttons.push(
            btn(t('matchVoiceprints'), onMatchVoiceprints, {
              key: 'matchVoiceprints',
              disabled: voiceprintReason !== null,
              reason: voiceprintReason,
              title: t('matchVoiceprintsHint'),
            }),
          )
          if (!recording && supportsDiarize && speakerIds.length > 0) {
            buttons.push(
              btn(t('diarizeDelete'), onAskDeleteDiarization, {
                key: 'diarizeDelete',
                disabled: state.diarizing,
                reason: state.diarizing ? t('reasonDiarizing') : void 0,
              }),
            )
          }
          const retranslateReason = retranslateActive
            ? t('retranslateAlready')
            : recording
              ? t('reasonRecording')
              : (targets || []).length === 0
                ? t('retranslateNoTargets')
                : null
          buttons.push(
            btn(
              retranslateActive
                ? t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 })
                : t('retranslate'),
              () => void onStartRetranslate(),
              {
                key: 'retranslate',
                disabled: retranslateReason !== null,
                reason: retranslateReason,
                title: t('retranslateHint'),
              },
            ),
          )
          buttons.push(
            btn(t('copyTranscript'), onCopyTranscript, {
              key: 'copyTranscript',
              disabled: captions.length === 0,
              reason: captions.length === 0 ? t('reasonNoCaptions') : void 0,
            }),
          )
        } else if (tab === 'minutes') {
          const generatingMinutes = minutesBusy === true || state.minutesGenerating === true
          buttons.push(
            btn(generatingMinutes ? t('minutesGenerating') : t('generateMinutes'), onRequestMinutes, {
              key: 'generate',
              disabled: generatingMinutes,
              reason: generatingMinutes ? t('reasonGenerating') : void 0,
            }),
          )
          buttons.push(btn(t('refresh'), onRefreshMinutes, { key: 'refresh' }))
          buttons.push(
            btn(t('copyMinutes'), onCopyMinutes, {
              key: 'copyMinutes',
              disabled: !hasMinutes,
              reason: !hasMinutes ? t('reasonNoMinutes') : void 0,
            }),
          )
        }
        return buttons
      }
      const NOTICE_STYLE = {
        progress: { color: T2.brand },
        success: { color: T2.success },
        info: { color: T2.label2 },
        warning: { color: T2.warn },
        error: { color: T2.error },
        confirm: {
          color: T2.error,
          padding: `${space2.xs + 2}px ${space2.md}px`,
          borderRadius: radius2.sm,
          background: COLORS2.errorBg,
          border: `1px solid ${COLORS2.annotationBorder}`,
        },
      }
      function NoticeItem({ t, notice, onDismiss }) {
        const canDismiss = notice.dismissible !== false && notice.tone !== 'progress' && notice.tone !== 'confirm'
        return h(
          'span',
          {
            key: notice.key,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              maxWidth: 520,
              ...NOTICE_STYLE[notice.tone],
            },
          },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' }, title: notice.title }, notice.text),
          ...(notice.actions || []).map(action =>
            actionButton(action.label, action.onClick, { key: action.key ?? action.label, size: 'small' }),
          ),
          canDismiss
            ? h(
                'button',
                {
                  type: 'button',
                  title: t('dismissNotice'),
                  'aria-label': t('dismissNotice'),
                  onClick: () => onDismiss(notice),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    fontSize: 14,
                    lineHeight: 1,
                    padding: 0,
                    opacity: 0.7,
                  },
                },
                '×',
              )
            : null,
        )
      }
      function StatusStrip({ t, notices, onDismiss }) {
        if (notices.length === 0) return null
        return h(
          'div',
          {
            role: 'status',
            'aria-live': 'polite',
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space2.sm + 2,
              rowGap: 4,
              flexWrap: 'wrap',
              padding: `${space2.xs + 2}px ${space2.lg}px`,
              borderBottom: `1px solid ${T2.border1}`,
              background: T2.bgLayer1,
              fontSize: type2.xs,
              lineHeight: 1.6,
            },
          },
          ...notices.map(notice => h(NoticeItem, { key: notice.key, t, notice, onDismiss })),
        )
      }
      function MeetingActionBar({ context, actions, search }) {
        return h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: space2.xs + 2,
              flexWrap: 'wrap',
              padding: `${space2.xs + 2}px ${space2.lg}px`,
              borderBottom: `1px solid ${T2.border1}`,
            },
          },
          ...context,
          // `actions` is one element (a tab's action component) or an array (the
          // library batch), so it is rendered as a child rather than spread.
          context.length > 0 && actions ? divider() : null,
          actions,
          h('span', { style: { flex: 1 } }),
          search,
        )
      }
      function MeetingSearchBox({ t, search, query, occurrences, safeMatchIndex, onSearch, onStep }) {
        return h(
          React.Fragment,
          null,
          h('input', {
            type: 'search',
            value: search,
            placeholder: t('searchPlaceholder'),
            'aria-label': t('searchPlaceholder'),
            onChange: event => onSearch(event.target.value),
            onKeyDown: event => {
              if (event.nativeEvent && event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                onStep(event.shiftKey ? -1 : 1)
              }
              if (event.key === 'Escape') onSearch('')
            },
            style: { ...field(), width: 200, height: 26 },
          }),
          query
            ? h(
                'span',
                { style: { ...label22(), ...mono2 } },
                occurrences.length > 0 ? `${safeMatchIndex + 1}/${occurrences.length}` : t('searchNoMatch'),
              )
            : null,
          query
            ? actionButton('◀', () => onStep(-1), {
                key: 'prev',
                size: 'small',
                title: t('searchPrev'),
                ariaLabel: t('searchPrev'),
              })
            : null,
          query
            ? actionButton('▶', () => onStep(1), {
                key: 'next',
                size: 'small',
                title: t('searchNext'),
                ariaLabel: t('searchNext'),
              })
            : null,
          query
            ? actionButton('×', () => onSearch(''), {
                key: 'clear',
                size: 'small',
                title: t('searchClear'),
                ariaLabel: t('searchClear'),
              })
            : null,
        )
      }
      const mastheadChip = (label, title) => h('span', { title, style: chip2() }, label)
      const PAGE_TABS = ['transcript', 'minutes', 'notes', 'library']
      const SETTINGS_TABS = ['general', 'minutes', 'translate', 'speakers', 'audio']
      function MeetingMasthead({
        t,
        tab,
        onSelectTab,
        recording,
        elapsed,
        statusText,
        statusTone,
        title,
        titleNote,
        tracks,
        captionCount,
        engineBadge,
        hasRefined,
        showRefined,
        onSetShowRefined,
        onStart,
        onStop,
        startReason,
        stopReason,
        onBlocked,
        onOpenSettings,
        settingsButtonRef,
        importProgress,
        onImport,
        tabs = PAGE_TABS,
        split = false,
      }) {
        const blocked = recording ? stopReason !== null : startReason !== null
        const reason = blocked ? (recording ? stopReason : startReason) : null
        const reasonId = reason ? 'dshm-reason-record' : void 0
        return h(
          'div',
          {
            style: {
              padding: `${space2.md}px ${space2.lg}px 0`,
              borderBottom: `1px solid ${T2.border1}`,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: space2.sm,
                fontSize: type2.xs,
                color: T2.label2,
                lineHeight: 1.6,
              },
            },
            statusDot(recording ? ACCENT2 : statusTone === 'error' ? T2.error : T2.idle, recording),
            h('span', { style: { color: recording ? COLORS2.accentText : T2.label2 } }, statusText),
            recording && elapsed != null ? h('span', { style: { ...mono2, color: T2.label } }, elapsed) : null,
            h('span', { style: { flex: 1 } }),
            // The refined-text switch exists only once there is refined text to show.
            hasRefined
              ? h(
                  'button',
                  {
                    type: 'button',
                    'aria-pressed': showRefined ? 'true' : 'false',
                    title: t('showRefined'),
                    onClick: () => onSetShowRefined(!showRefined),
                    className: 'dshm-btn',
                    style: {
                      ...chip2(showRefined ? 'accent' : 'idle'),
                      cursor: 'pointer',
                      font: 'inherit',
                      height: 22,
                    },
                  },
                  t('showRefined'),
                )
              : null,
            h(
              'button',
              {
                type: 'button',
                ref: settingsButtonRef,
                className: 'dshm-btn',
                title: t('settings'),
                onClick: onOpenSettings,
                style: textButton2(),
              },
              t('settings'),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'flex-start', gap: space2.md, marginTop: space2.xs } },
            h(
              'h2',
              {
                title,
                style: {
                  display: 'block',
                  margin: 0,
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  ...serifTitle(type2.lg),
                },
              },
              title,
            ),
            // An imported recording goes through the same pipeline as the microphone;
            // while one streams in, the masthead says so instead of offering Start.
            importProgress
              ? h(
                  'span',
                  { style: { ...label22(), marginRight: space2.sm } },
                  t('importing', {
                    index: importProgress.index ?? 1,
                    count: importProgress.count ?? 1,
                    name: importProgress.name,
                    pct: Math.round((importProgress.sent / Math.max(1, importProgress.total)) * 100),
                  }),
                )
              : recording
                ? null
                : h(
                    'label',
                    {
                      className: 'dshm-btn',
                      title: t('importHint'),
                      style: {
                        ...btnSecondary2(),
                        height: 32,
                        display: 'inline-flex',
                        alignItems: 'center',
                        cursor: 'pointer',
                        marginRight: space2.sm,
                      },
                    },
                    t('importAudio'),
                    h('input', {
                      type: 'file',
                      multiple: true,
                      accept: 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac',
                      style: { display: 'none' },
                      'aria-label': t('importAudio'),
                      onChange: event => {
                        const files = event.target.files ? Array.from(event.target.files) : []
                        event.target.value = ''
                        if (files.length > 0 && onImport) void onImport(files)
                      },
                    }),
                  ),
            h(
              'button',
              {
                type: 'button',
                className: 'dshm-btn',
                title: reason ?? void 0,
                'aria-disabled': blocked ? 'true' : void 0,
                'aria-describedby': reasonId,
                onClick: blocked
                  ? reason && onBlocked
                    ? () => onBlocked(reason)
                    : void 0
                  : recording
                    ? onStop
                    : onStart,
                style: recording
                  ? { ...btnSecondary2(), height: 32, borderColor: COLORS2.accentLine, color: COLORS2.accentText }
                  : { ...btnPrimary2(), height: 32 },
              },
              // Start carries a filled dot; Stop an outlined one with the accent dot inside.
              h('span', {
                'aria-hidden': true,
                style: {
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  boxSizing: 'border-box',
                  background: recording ? ACCENT2 : 'currentColor',
                },
              }),
              t(recording ? 'stop' : 'start'),
              reasonId ? h('span', { id: reasonId, style: visuallyHidden }, reason) : null,
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: space2.xs } },
            titleNote ? mastheadChip(titleNote) : null,
            ...(tracks || []).map(track =>
              mastheadChip(
                t(track === 'mic' ? 'sourceMic' : 'audioSystem'),
                t(track === 'mic' ? 'trackMicTitle' : 'trackSystemTitle'),
              ),
            ),
            mastheadChip(t('segments', { n: captionCount })),
            engineBadge ? mastheadChip(engineBadge.label, engineBadge.title) : null,
          ),
          h(
            'div',
            {
              role: 'tablist',
              'aria-label': t('meetingTitle'),
              onKeyDown: tablistKeys(PAGE_TABS, onSelectTab),
              style: { display: 'flex', marginTop: space2.sm },
            },
            ...tabs.map(value =>
              pageTabButton({
                label: t(split && value === 'transcript' ? 'tabMeeting' : value),
                value,
                active: tab === value,
                onSelect: onSelectTab,
              }),
            ),
          ),
        )
      }
      function PageFooter({ t, state, settings }) {
        return h(
          'div',
          {
            style: {
              padding: `${space2.xs + 2}px ${space2.lg}px`,
              borderTop: `1px solid ${T2.border1}`,
              fontSize: type2.xs,
              color: T2.label2,
              display: 'flex',
              gap: space2.md,
              background: T2.sidebarFill,
              ...mono2,
            },
          },
          h('span', null, t('engineLabel', { port: PORT })),
          state.dir
            ? h(
                'span',
                { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                String(state.dir).split(/[\\/]/).pop(),
              )
            : null,
          h(
            'span',
            { style: { marginLeft: 'auto' } },
            t(settings?.overlayEnabled === false ? 'overlayOff' : 'overlayOn'),
          ),
        )
      }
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
        lookupSpeakerName,
        speakerCountText,
        onMergeSpeaker,
        onRememberVoice,
        voiceprintProfiles,
        modelInstalled,
        recognitionTest,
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
              padding: space2.md,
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
                background: T2.bgOverlay,
                color: T2.label,
                border: `1px solid ${T2.border2}`,
                borderRadius: radius2.lg,
                boxShadow: `0 16px 40px ${COLORS2.overlayShadow}`,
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
                  gap: space2.md,
                  padding: `${space2.lg}px ${space2.xl}px ${space2.sm}px`,
                },
              },
              h('span', { style: serifTitle(type2.xl) }, t('settings')),
              h('span', { style: { flex: 1 } }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dshm-btn',
                  autoFocus: true,
                  onClick: onClose,
                  style: btnSecondary2(),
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
                  padding: `0 ${space2.xl}px`,
                  borderBottom: `1px solid ${T2.border1}`,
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
                  padding: `${space2.xs}px ${space2.xl}px ${space2.xl}px`,
                  overflowY: 'auto',
                  minHeight: 280,
                  fontSize: type2.sm,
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
                    onTestRecognition,
                    targets,
                    onToggleTarget,
                  })
                : null,
              settingsTab === 'recognition'
                ? h(
                    React.Fragment,
                    null,
                    h(SettingsRecognition, { t, settings, state, onPatch, recognitionTest, onTestRecognition }),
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
      const radioRow = (name, value, checked, label, note, onPick) =>
        h(
          'label',
          {
            key: value,
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: space2.sm,
              marginBottom: space2.sm,
              padding: `${space2.sm}px ${space2.md}px`,
              cursor: 'pointer',
              borderRadius: radius2.sm,
              border: `1px solid ${checked ? COLORS2.accentLine : T2.border1}`,
              background: checked ? COLORS2.accentTint : 'transparent',
            },
          },
          h('input', {
            type: 'radio',
            name,
            value,
            checked,
            onChange: () => onPick(value),
            style: { marginTop: 3, accentColor: T2.brand },
          }),
          h(
            'span',
            { style: { minWidth: 0 } },
            h('span', { style: { display: 'block', color: T2.label } }, label),
            note ? h('span', { style: { display: 'block', ...label22() } }, note) : null,
          ),
        )
      function SettingsRecognition({ t, settings, state, onPatch, recognitionTest, onTestRecognition }) {
        const engine = settings.asrEngine === 'openai-http' ? 'openai-http' : 'sensevoice'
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
          radioRow(
            'asrEngine',
            'sensevoice',
            engine === 'sensevoice',
            t('engineLocal'),
            t('engineLocalHint'),
            value => void onPatch({ asrEngine: value }),
          ),
          radioRow(
            'asrEngine',
            'openai-http',
            engine === 'openai-http',
            t('engineHttp'),
            t('engineHttpHint'),
            value => void onPatch({ asrEngine: value }),
          ),
          statusText
            ? h(
                'div',
                {
                  role: 'status',
                  style: {
                    ...label22(),
                    margin: `${space2.xs}px 0 ${space2.sm}px ${space2.xl}px`,
                    color: status.ready ? T2.success : T2.warn,
                  },
                },
                t('recognitionStatus', { status: statusText }),
              )
            : null,
          engine === 'openai-http'
            ? h(
                React.Fragment,
                null,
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
                    style: { ...field(), width: '100%', color: T2.label },
                  }),
                  { hint: t('engineBaseUrlHint') },
                ),
                settingRow(
                  t('engineModel'),
                  h('input', {
                    id: 'dshm-asr-model',
                    type: 'text',
                    defaultValue: settings.asrModel ?? '',
                    placeholder: t('engineModelPlaceholder'),
                    'aria-label': t('engineModel'),
                    spellCheck: false,
                    onBlur: event => void onPatch({ asrModel: event.target.value.trim() }),
                    style: { ...field(), width: '100%', color: T2.label },
                  }),
                ),
                settingRow(
                  t('engineTimeout'),
                  numberInput(
                    settings.asrTimeoutSeconds ?? 60,
                    5,
                    5,
                    600,
                    value => void onPatch({ asrTimeoutSeconds: value }),
                  ),
                  { hint: t('engineTimeoutHint') },
                ),
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: space2.sm, marginBottom: space2.xs } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dshm-btn',
                      'aria-disabled': testing ? 'true' : void 0,
                      onClick: testing
                        ? void 0
                        : () =>
                            onTestRecognition(
                              fieldValue('dshm-asr-base-url', settings.asrBaseUrl),
                              fieldValue('dshm-asr-model', settings.asrModel),
                            ),
                      style: { ...btnSecondary2(), ...(testing ? disabledStyle2 : {}) },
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
                          ...card2(),
                          marginTop: space2.xs,
                          marginBottom: space2.md,
                          fontSize: type2.xs,
                          lineHeight: 1.6,
                          borderColor: test.ok ? COLORS2.verifiedBorder : COLORS2.annotationBorder,
                        },
                      },
                      test.ok
                        ? h(
                            React.Fragment,
                            null,
                            h(
                              'div',
                              { style: { color: T2.success, fontWeight: 600 } },
                              test.picked
                                ? t('testOk', { ms: test.ms, model: test.picked })
                                : t('testOkNoPick', { ms: test.ms }),
                            ),
                            // The server's catalogue as chips; the one that would be picked is accented.
                            (test.models ?? []).length > 0
                              ? h(
                                  'div',
                                  { style: { marginTop: space2.xs } },
                                  h('div', { style: label22() }, t('testModels')),
                                  h(
                                    'div',
                                    { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 } },
                                    ...test.models.map(model =>
                                      h(
                                        'span',
                                        {
                                          key: model.id,
                                          title: model.model_type || void 0,
                                          'data-picked': model.id === test.picked ? 'true' : void 0,
                                          style: chip2(model.id === test.picked ? 'accent' : 'idle'),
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
                            h('div', { style: { color: T2.error, fontWeight: 600 } }, t('testFailed')),
                            // The raw error stays visible: it is what the server actually said.
                            h(
                              'div',
                              { style: { ...label22(), ...mono2, marginTop: 2, wordBreak: 'break-word' } },
                              test.error,
                            ),
                          ),
                    )
                  : null,
              )
            : null,
        )
      }
      function SettingsRecognitionMore({ t, settings, onPatch }) {
        return h(
          React.Fragment,
          null,
          section(t('refineSection')),
          toggleRow(t('refineLabel'), settings.refine === true, value => void onPatch({ refine: value })),
          h('div', { style: { ...label22(), marginLeft: space2.xl, marginBottom: space2.sm } }, t('refineSettingHint')),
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
                { style: { ...label22(), ...mono2, marginTop: space2.sm } },
                `${t('downloading')} ${state.download.label || ''} ${progress}`,
              )
            : null,
          downloadNote
            ? h(
                'div',
                { role: 'alert', style: { fontSize: type2.xs, color: T2.error, marginTop: space2.xs } },
                downloadNote,
              )
            : null,
        )
      }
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
            const AudioContextClass =
              typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
            const Offline = typeof window !== 'undefined' && window.OfflineAudioContext
            if (!AudioContextClass || !Offline) throw new Error('this page cannot decode audio')
            const context = new AudioContextClass()
            let samples
            try {
              const decoded = await context.decodeAudioData(await file.arrayBuffer())
              const offline = new Offline(1, Math.max(1, Math.ceil(decoded.duration * 16e3)), 16e3)
              const source = offline.createBufferSource()
              source.buffer = decoded
              source.connect(offline.destination)
              source.start(0)
              samples = (await offline.startRendering()).getChannelData(0)
            } finally {
              void context.close()
            }
            await startMeeting()
            const token = await getEngineToken()
            const socket = new WebSocket(`${WS_ORIGIN}/ingest?token=${encodeURIComponent(token)}`)
            await new Promise((resolve, reject) => {
              socket.onopen = resolve
              socket.onerror = () => reject(new Error('the engine refused the audio stream'))
            })
            socket.send(JSON.stringify({ type: 'meta', name: file.name }))
            const chunk = 16e3
            const bytes = new Int16Array(chunk)
            for (let at = 0; at < samples.length; at += chunk) {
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
              await new Promise(resolve => setTimeout(resolve, 1e3))
            }
          }
          setProgress(null)
        }
        return { progress, run }
      }
      function SettingsGeneral({
        t,
        settings,
        state,
        onPatch,
        recognitionTest,
        onTestRecognition,
        targets,
        onToggleTarget,
      }) {
        const pickFolder = async () => {
          const picker = hostCtx && hostCtx.uiWorkspace && hostCtx.uiWorkspace.pickDirectory
          if (typeof picker !== 'function') return
          const picked = await picker.call(hostCtx.uiWorkspace)
          if (typeof picked === 'string' && picked) void onPatch({ minutesDir: picked })
        }
        return h(
          React.Fragment,
          null,
          h(SettingsSources, { t, settings, state, onPatch }),
          h(SettingsRecognition, { t, settings, state, onPatch, recognitionTest, onTestRecognition }),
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
          h('div', { style: hint2() }, t('meetingLanguageHint')),
          section(t('minutesSection')),
          toggleRow(t('autoMinutes'), settings.autoMinutes !== false, value => void onPatch({ autoMinutes: value }), {
            margin: `${space2.sm}px 0`,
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
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', margin: `${space2.sm}px 0` } },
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
                    ...chip2(on ? 'accent' : 'idle'),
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
            t('minutesDirLabel'),
            h(
              'div',
              { style: { display: 'flex', gap: space2.xs, alignItems: 'center', flex: 1, minWidth: 0 } },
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
                { type: 'button', className: 'dshm-btn', style: btnSecondary2(), onClick: () => void pickFolder() },
                t('pickDirectory'),
              ),
            ),
          ),
          h('div', { style: hint2() }, t('minutesDirHint')),
          toggleRow(
            t('autoClassifyLabel'),
            settings.autoClassify !== false,
            value => void onPatch({ autoClassify: value }),
            {
              margin: `${space2.sm}px 0 0`,
            },
          ),
          h('div', { style: hint2() }, t('autoClassifyHint')),
        )
      }
      function SettingsMinutes({ t, settings, state, onPatch }) {
        return h(
          React.Fragment,
          null,
          toggleRow(t('autoMinutes'), settings.autoMinutes !== false, value => void onPatch({ autoMinutes: value }), {
            margin: `${space2.sm}px 0 ${space2.md}px`,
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
            margin: `${space2.sm}px 0 ${space2.xs}px`,
          }),
          h('div', { style: { ...label22(), marginLeft: space2.xl, marginBottom: space2.md } }, t('aiCorrectHint')),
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
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: space2.sm } },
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
                    ...chip2(on ? 'accent' : 'idle'),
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
                h('div', { style: { ...label22(), marginBottom: space2.sm } }, t('retranslateHint')),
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
                    settings.retranslateBudget ?? 8e3,
                    500,
                    500,
                    32e3,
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
          h(
            'div',
            { style: { ...label22(), marginLeft: space2.xl, marginBottom: space2.md } },
            t('overlayEnabledHint'),
          ),
          settingRow(
            t('overlayScaleLabel'),
            numberInput(settings.overlayScale ?? 1, 0.1, 0.6, 1.5, value => void onPatch({ overlayScale: value })),
          ),
          settingRow(
            t('overlayLinesLabel'),
            numberInput(settings.overlayLines ?? 3, 1, 2, 5, value => void onPatch({ overlayLines: value })),
          ),
          toggleRow(
            t('overlayDragLabel'),
            settings.overlayDrag === true,
            value => void onPatch({ overlayDrag: value }),
          ),
          h('div', { style: { ...label22(), marginLeft: space2.xl } }, t('overlayHint')),
        )
      }
      function SettingsSources({ t, settings, state, onPatch }) {
        const systemAudioSupported = !state.support || state.support.systemAudio !== false
        const remoteAudio = state.remoteAudio || null
        const remoteStatus = remoteAudio && remoteAudio.status
        let remoteStatusLine = null
        if (
          remoteStatus &&
          remoteStatus !== 'off' &&
          (settings.remoteMeeting === true || remoteStatus === 'unavailable')
        ) {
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
          const color = remoteStatus === 'ready' ? T2.success : remoteStatus === 'starting' ? T2.warn : T2.error
          remoteStatusLine = h(
            'div',
            { style: { ...label22(), marginLeft: space2.xl, marginTop: space2.xs, color } },
            text,
          )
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
          h('div', { style: { ...label22(), marginLeft: space2.xl } }, t('micSourceHint')),
          toggleRow(t('remoteMeetingLabel'), settings.remoteMeeting === true, value => {
            if (!value && settings.micEnabled === false) return
            void onPatch({ remoteMeeting: value })
          }),
          h('div', { style: { ...label22(), marginLeft: space2.xl } }, t('remoteMeetingHint')),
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
                  style: { ...btnSecondary2(), marginLeft: space2.xl, marginTop: space2.sm },
                },
                t('remoteAudioRetry'),
              )
            : null,
          h('div', { style: { ...label22(), marginLeft: space2.xl, marginTop: space2.xs } }, t('sourceAtLeastOne')),
        )
      }
      function SettingsAudio({ t, settings, state, onPatch }) {
        const [devices, setDevices] = React.useState([])
        React.useEffect(() => {
          const media = navigator.mediaDevices
          if (!media || !media.enumerateDevices) return void 0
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
          h('div', { style: hint2() }, t('sourcesInGeneral')),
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
              h('option', { value: '', style: optionStyle2 }, t('micDeviceDefault')),
              (devices ?? []).map((item, index) =>
                h(
                  'option',
                  { key: item.deviceId || String(index), value: item.deviceId, style: optionStyle2 },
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
              h('option', { value: 'clean', style: optionStyle2 }, t('micProcessingClean')),
              h('option', { value: 'raw', style: optionStyle2 }, t('micProcessingRaw')),
              h('option', { value: 'call', style: optionStyle2 }, t('micProcessingCall')),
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
            tone: ok ? T2.success : T2.warn,
          })
          voiceprintTimer.current = setTimeout(() => setVoiceprintNotice(null), 4e3)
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
            { style: { ...label22(), marginLeft: space2.xl, lineHeight: 1.55, marginBottom: space2.md } },
            t('voiceprintMatchingHint'),
          ),
          voiceprintNotice
            ? h(
                'div',
                {
                  role: 'status',
                  'aria-live': 'polite',
                  style: { fontSize: type2.sm, color: voiceprintNotice.tone, marginBottom: space2.sm },
                },
                voiceprintNotice.text,
              )
            : null,
          section(t('speakerHint')),
          settingRow(
            t('micExpectedSpeakers'),
            numberInput(
              settings.micExpectedSpeakers ?? 0,
              1,
              0,
              20,
              value => void onPatch({ micExpectedSpeakers: value }),
            ),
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
            ? h('span', { style: label22() }, t('speakerEmpty'))
            : speakerIds.map(speaker =>
                h(
                  'div',
                  {
                    key: domKey('sp', speaker),
                    style: {
                      display: 'flex',
                      alignItems: 'center',
                      gap: space2.sm,
                      padding: `${space2.xs}px 0`,
                      fontSize: type2.sm,
                      borderBottom: `1px solid ${T2.border1}`,
                    },
                  },
                  h(
                    'span',
                    { style: { minWidth: 120, color: T2.label } },
                    speakerRefLabel(t, speaker, lookupSpeakerName(speaker)),
                  ),
                  h('span', { style: { ...label22(), ...mono2 } }, speakerCountText(speaker)),
                  h('span', { style: { flex: 1 } }),
                  lookupSpeakerName(speaker) &&
                    hasVoiceprintFor(voiceprintProfiles, lookupSpeakerName(speaker), parseSpeakerRef(speaker).source)
                    ? h(
                        'span',
                        { title: t('voiceprintSavedHint'), style: { ...label22(), color: T2.success } },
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
                  speakerIds.filter(other => parseSpeakerRef(other).source === parseSpeakerRef(speaker).source).length >
                    1
                    ? h(
                        'select',
                        {
                          value: '',
                          'aria-label': t('speakerMerge', {
                            name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker)),
                          }),
                          onChange: event => {
                            if (event.target.value) void onMergeSpeaker(speaker, event.target.value)
                          },
                          style: { ...field(), height: 24, fontSize: type2.xs, maxWidth: 160 },
                        },
                        h(
                          'option',
                          { value: '', style: optionStyle2 },
                          t('speakerMerge', { name: speakerRefLabel(t, speaker, lookupSpeakerName(speaker)) }),
                        ),
                        speakerIds
                          .filter(
                            other =>
                              other !== speaker && parseSpeakerRef(other).source === parseSpeakerRef(speaker).source,
                          )
                          .map(other =>
                            h(
                              'option',
                              { key: other, value: other, style: optionStyle2 },
                              speakerRefLabel(t, other, lookupSpeakerName(other)),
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
              ? h('span', { style: label22() }, t('nameBookEmpty'))
              : nameBook.map(name =>
                  h(
                    'span',
                    { key: name, style: { ...chipRemovable2(), maxWidth: '100%' } },
                    h('span', { style: chipName2() }, name),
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
            return true
          } catch (error) {
            const rollback = {}
            for (const key of Object.keys(patch)) rollback[key] = previous[key]
            setSettings(current => ({ ...current, ...rollback }))
            notices.push(
              eventNotice(
                'settingsNotice',
                t('settingsSaveFailed', { reason: error.message || String(error) }),
                'error',
                {
                  title: String(error.detail ?? error.message ?? error),
                },
              ),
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
            setViewing({ id, loading: true, captions: [], minutes: '', audit: null, info: {}, title: null, tracks: [] })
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
          if (viewing && (deleted.has(viewing.id) || (viewing.recutOf && deleted.has(viewing.recutOf))))
            setViewing(null)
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
            return void 0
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
        const update = React.useCallback(
          patch => setDraft(current => (current ? { ...current, ...patch } : current)),
          [],
        )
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
      function useClock(active) {
        const [now, setNow] = React.useState(() => Date.now())
        React.useEffect(() => {
          if (!active) return void 0
          setNow(Date.now())
          const id = setInterval(() => setNow(Date.now()), 1e3)
          return () => clearInterval(id)
        }, [active])
        return now
      }
      const MINUTES_TIMEOUT_MS = 20 * 60 * 1e3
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
          if (pendingAt === null) return void 0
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
          if (tab !== 'minutes' || !viewing) return void 0
          void loadMeeting(viewing.id)
          if (!state.minutesGenerating) return void 0
          const id = setInterval(() => {
            void loadMeeting(viewing.id)
          }, 2e3)
          return () => clearInterval(id)
        }, [tab, viewing && viewing.id, state.minutesGenerating, loadMeeting])
        React.useEffect(() => {
          if (tab !== 'minutes' || viewing) return void 0
          void loadMinutes()
          const id = setInterval(() => {
            void loadMinutes()
          }, 3e3)
          return () => clearInterval(id)
        }, [tab, loadMinutes, viewing])
        return {
          minutes,
          audit,
          loadMinutes,
          requestMinutes,
          refreshMinutes,
          copyMinutes,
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
            id: viewing ? viewing.id : void 0,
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
      const REFINE_TIMEOUT_MS = 60 * 60 * 1e3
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
          if (refinePendingAt === null) return void 0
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
      function useTranscriptView(t, tab, state, viewing, captions, setTab, rateRef) {
        const [search, setSearch] = React.useState('')
        const [matchIndex, setMatchIndex] = React.useState(0)
        const [highlight, setHighlight] = React.useState(null)
        const [showRefined, setShowRefined] = React.useState(false)
        const [openRefined, setOpenRefined] = React.useState({})
        const [playingId, setPlayingId] = React.useState(null)
        const audioRef = React.useRef(null)
        const jumpTimers = React.useRef([])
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
        const clipMeetingId = () => {
          if (viewing) return viewing.id
          if (!state.dir) return null
          return String(state.dir).split(/[\\/]/).pop() || null
        }
        const stopPlayback = () => {
          const audio = audioRef.current
          if (audio) {
            audio.onended = null
            audio.onerror = null
            try {
              audio.pause()
            } catch {}
            audio.removeAttribute?.('src')
            try {
              audio.load()
            } catch {}
          }
          audioRef.current = null
          setPlayingId(null)
        }
        const playCaption = React.useCallback(
          async caption => {
            if (playingId === caption.id) {
              stopPlayback()
              return
            }
            const id = clipMeetingId()
            if (!id) return
            stopPlayback()
            const token = await getEngineToken()
            const url =
              `${HTTP_ORIGIN}/meetings/${encodeURIComponent(id)}/clip?t0=${encodeURIComponent(caption.t0)}&t1=${encodeURIComponent(caption.t1)}` +
              (sourceOfCaption(caption) ? `&source=${encodeURIComponent(sourceOfCaption(caption))}` : '') +
              `&token=${encodeURIComponent(token)}`
            const audio = new Audio(url)
            audioRef.current = audio
            const rate = Number(rateRef && rateRef.current)
            if (rate > 0) audio.playbackRate = rate
            audio.onended = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingId(null)
              }
            }
            audio.onerror = () => {
              if (audioRef.current === audio) {
                audioRef.current = null
                setPlayingId(null)
              }
            }
            setPlayingId(caption.id)
            const started = audio.play()
            if (started && typeof started.catch === 'function') {
              started.catch(() => {
                if (audioRef.current === audio) {
                  audioRef.current = null
                  setPlayingId(null)
                }
              })
            }
          },
          [playingId, viewing, state.dir, rateRef],
        )
        const jump = segmentId => {
          setTab('transcript')
          setHighlight(segmentId)
          jumpTimers.current.push(
            setTimeout(() => {
              const node = document.getElementById(domKey('mtg', segmentId))
              if (node && node.scrollIntoView) node.scrollIntoView(scrollOptions('center'))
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
          id => setOpenRefined(previous => ({ ...previous, [id]: !previous[id] })),
          [],
        )
        const copyTranscript = () =>
          void writeClipboard(captions.map(c => `[${fmtTime(c.t0)}] ${displayText(c)}`).join('\n'))
        React.useEffect(() => {
          setOpenRefined({})
          stopPlayback()
          return () => {
            const audio = audioRef.current
            if (audio) {
              try {
                audio.pause()
              } catch {}
            }
            audioRef.current = null
          }
        }, [viewing && viewing.id, state.dir])
        React.useEffect(() => {
          const timers = jumpTimers.current
          return () => {
            for (const timer of timers) clearTimeout(timer)
          }
        }, [])
        React.useEffect(() => {
          if (!query || occurrences.length === 0) return
          const node = document.getElementById(domKey('mtg', occurrences[safeMatchIndex].id))
          if (node && node.scrollIntoView) node.scrollIntoView(scrollOptions('center'))
        }, [matchIndex, query])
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
          playingId,
          playCaption,
          stop: stopPlayback,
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
      function useMeetingSession(t, state) {
        const [tab, setTab] = React.useState('transcript')
        const noticeBoard = useNoticeBoard()
        const book = useMeetingBook(t, tab, setTab, noticeBoard)
        const config = useSettings(t, noticeBoard)
        const captions = book.viewing ? book.viewing.captions : state.captions || []
        const turns = book.viewing
          ? Array.isArray(book.viewing.turns)
            ? book.viewing.turns
            : []
          : Array.isArray(state.turns)
            ? state.turns
            : []
        const speakers = useSpeakers(t, book.viewing, book.loadMeeting, noticeBoard, state)
        const pageRef = React.useRef(null)
        const [panelWidth, setPanelWidth] = React.useState(0)
        React.useEffect(() => {
          const node = pageRef.current
          if (!node || typeof ResizeObserver === 'undefined') return void 0
          const observer = new ResizeObserver(entries2 => {
            for (const entry of entries2) setPanelWidth(entry.contentRect.width)
          })
          observer.observe(node)
          return () => observer.disconnect()
        }, [])
        const split = panelWidth >= 760
        const minutes = useMinutes(t, split ? 'minutes' : tab, state, book.viewing, book.loadMeeting, noticeBoard)
        const jobs = useJobs(t, book.viewing, book.loadMeeting, book.loadHistory, config.targets, state, noticeBoard)
        const rateRef = React.useRef(1)
        const view = useTranscriptView(t, tab, state, book.viewing, captions, setTab, rateRef)
        const playerItems =
          turns.length > 0
            ? turns.map(turn => ({ id: turn.captionIds[0], t0: turn.t0, t1: turn.t1, source: turn.source }))
            : captions
        const player = usePlayer(playerItems, view.playingId, view.playCaption, view.stop)
        const panel = usePanel(t, state)
        const library = useLibrary(book.history)
        const editor = useInfoEditor(book, noticeBoard)
        const recognitionTest = useRecognitionTest()
        const recording = state.status === 'recording'
        const now = useClock(recording)
        const elapsed =
          recording && state.startedAt ? fmtElapsed((now - new Date(state.startedAt).getTime()) / 1e3) : null
        const currentMeetingId = book.viewing ? book.viewing.id : meetingKeyOf(state.dir)
        const onScreenId = currentMeetingId
        const liveId = meetingKeyOf(state.dir)
        const onLiveMeeting = !book.viewing || book.viewing.id === liveId
        const currentSummary = book.viewing || (book.history || []).find(meeting => meeting.id === currentMeetingId)
        const recutPair =
          book.viewing && book.viewing.recutOf
            ? { id: book.viewing.recutOf, label: t('openOriginal') }
            : currentSummary && currentSummary.recutId
              ? { id: currentSummary.recutId, label: t('openRecut') }
              : null
        const hasRecut = Boolean(
          book.viewing ? book.viewing.recutOf || book.viewing.recutId : currentSummary && currentSummary.recutId,
        )
        const speakerIds = React.useMemo(() => {
          const ids = /* @__PURE__ */ new Set()
          for (const caption of captions) {
            const key = speakerKeyOf(caption)
            if (key) ids.add(key)
          }
          const rank = source => (source === 'mic' ? 0 : source === 'remote' ? 1 : 0)
          return [...ids].sort((a, b) => {
            const left = parseSpeakerRef(a)
            const right = parseSpeakerRef(b)
            return rank(left.source) - rank(right.source) || left.speaker - right.speaker
          })
        }, [captions])
        const speakerIndex = /* @__PURE__ */ new Map()
        for (const caption of captions) {
          if (caption.speaker == null) continue
          const key = speakerKeyOf(caption)
          const entry = speakerIndex.get(key) ?? { name: '', count: 0 }
          entry.count += 1
          if (!entry.name && caption.speakerName) entry.name = caption.speakerName
          speakerIndex.set(key, entry)
        }
        const lookupSpeakerName = speaker => speakerIndex.get(speaker)?.name ?? ''
        const speakerCountText = speaker => t('segments', { n: speakerIndex.get(speaker)?.count ?? 0 })
        const supportsDiarize = state.diarizationRev !== void 0 && state.diarization !== false
        const modelInstalled = name => state.models?.[name] === true
        const translation = state.translation && typeof state.translation === 'object' ? state.translation : null
        const failedTranslations = translation && typeof translation.failed === 'number' ? translation.failed : 0
        const failedDetail = translation && Array.isArray(translation.failedItems) ? translation.failedItems : []
        const statusTargets = Array.isArray(state.translateTo) ? state.translateTo : config.targets
        const pendingTranslations =
          !recording && !book.viewing && statusTargets.length > 0
            ? translation && typeof translation.waiting === 'number'
              ? translation.waiting
              : (state.captions || []).reduce((count, caption) => {
                  const map = caption.translations || {}
                  const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
                  return count + (missing ? 1 : 0)
                }, 0)
            : 0
        const retranslate = state.retranslate && typeof state.retranslate === 'object' ? state.retranslate : null
        const retranslateActive = Boolean(retranslate && retranslate.active)
        const countMissing = list =>
          (Array.isArray(list) ? list : []).reduce((count, caption) => {
            const map = caption.translations || {}
            const missing = statusTargets.some(lang => lang !== caption.lang && !map[lang])
            return count + (missing ? 1 : 0)
          }, 0)
        const missingTranslations =
          book.viewing || !translation
            ? countMissing(captions)
            : typeof translation.missing === 'number'
              ? translation.missing
              : countMissing(captions)
        const startMeeting = async () => {
          noticeBoard.clear('startNotice')
          const result = await postControl('/start')
          if (!result.ok) {
            const reason = statusReason(t, result.data && result.data.error, result.status)
            noticeBoard.push(
              eventNotice('startNotice', t('startFailed', { reason }), 'error', {
                title: String((result.data && result.data.error) || `HTTP ${result.status}`),
              }),
            )
            return
          }
          book.setViewing(null)
          setTab('transcript')
        }
        const importer = useImport(t, startMeeting, message =>
          noticeBoard.push(eventNotice('importNotice', message, 'error')),
        )
        const stopMeeting = () => {
          noticeBoard.clear('startNotice')
          void control('stop')
        }
        const recognition = state.recognition
        const recognitionMissing = recognition
          ? recognition.ready === false
            ? recognition.reason === 'no-vad'
              ? t('reasonNoVadModel')
              : recognition.reason === 'no-url'
                ? t('reasonNoAsrUrl')
                : t('reasonNoCoreModel')
            : null
          : state.models && state.models.core === false
            ? t('reasonNoCoreModel')
            : null
        const runningJob = state.refining
          ? t('reasonRefining')
          : state.diarizing
            ? t('reasonDiarizing')
            : state.recutting
              ? t('reasonRecutting')
              : null
        const startReason =
          state.status === 'offline'
            ? t('reasonOffline')
            : runningJob
              ? runningJob
              : config.settings.micEnabled === false && config.settings.remoteMeeting !== true
                ? t('reasonNoSource')
                : recognitionMissing
                  ? recognitionMissing
                  : null
        const stopReason = state.status === 'offline' ? t('reasonOffline') : null
        const offline = state.status === 'offline'
        const locale = uiLocale()
        const statusText = recording
          ? t('recording')
          : offline
            ? t('reasonOffline')
            : runningJob
              ? runningJob
              : recognitionMissing
                ? recognitionMissing
                : state.dir
                  ? t('statusReady')
                  : t('statusIdle')
        const statusTone = offline || recognitionMissing ? 'error' : 'idle'
        const reportBlocked = reason => noticeBoard.push(eventNotice('blockedAction', reason, 'info'))
        const pushEvent = (key, text, tone = 'info', title) => noticeBoard.push(eventNotice(key, text, tone, { title }))
        const liveSummary = (book.history || []).find(meeting => meeting.id === liveId)
        const titleSource =
          book.viewing || liveSummary || (state.dir ? { id: liveId, startedAt: state.startedAt } : null)
        const mastheadTitle = titleSource
          ? meetingTitleOf(
              titleSource,
              meetingFallbackTitle(titleSource.id, titleSource.startedAt ?? state.startedAt, locale),
            ) || t('untitled')
          : t('meetingTitle')
        const hasRefined = captions.some(caption => Boolean(caption && caption.refined))
        const titleNote = book.viewing ? t('viewingHistory') : null
        const tracks = book.viewing ? book.viewing.tracks : state.tracks || []
        const engineBadge = recognition
          ? {
              label:
                recognition.engine === 'openai-http'
                  ? t('engineBadgeHttp', {
                      model: recognition.model || config.settings.asrModel || t('engineModelAuto'),
                    })
                  : 'SenseVoice',
              title: recognition.baseUrl || void 0,
            }
          : null
        const missingModelBanner = !recognition
          ? state.models && state.models.core === false
            ? { kind: 'core', text: t('missingCore'), hint: t('missingCoreHint') }
            : null
          : recognition.ready !== false
            ? null
            : recognition.reason === 'no-vad'
              ? { kind: 'vad', text: t('missingVad'), hint: t('missingVadHint') }
              : recognition.reason === 'no-model'
                ? { kind: 'core', text: t('missingCore'), hint: t('missingCoreHint') }
                : null
        React.useEffect(() => {
          if (!book.viewing || !retranslate) return
          if (retranslate.meetingId !== book.viewing.id) return
          void book.loadMeeting(book.viewing.id)
        }, [
          retranslate && retranslate.rev,
          retranslate && retranslate.active,
          book.viewing && book.viewing.id,
          book.loadMeeting,
        ])
        const lastDiarizationRev = React.useRef(state.diarizationRev ?? 0)
        React.useEffect(() => {
          const rev = state.diarizationRev ?? 0
          if (rev === lastDiarizationRev.current) return
          lastDiarizationRev.current = rev
          if (book.viewing) void book.loadMeeting(book.viewing.id)
          void book.loadHistory()
        }, [state.diarizationRev, book.viewing, book.loadMeeting, book.loadHistory])
        React.useEffect(() => {
          book.setConfirming(false)
          speakers.setConfirmDiarizeDelete(false)
        }, [tab, onScreenId])
        const wasGeneratingMinutes = React.useRef(state.minutesGenerating === true)
        React.useEffect(() => {
          const generating = state.minutesGenerating === true
          if (wasGeneratingMinutes.current && !generating) void book.loadHistory()
          wasGeneratingMinutes.current = generating
        }, [state.minutesGenerating, book.loadHistory])
        const entries = []
        const diarizeId = meetingKeyOf(state.diarizeDir)
        const refineId = meetingKeyOf(state.refineDir)
        const retranslateId = retranslate ? retranslate.meetingId || meetingKeyOf(retranslate.dir) : null
        if (state.diarizing) {
          const progress = state.diarizeProgress
          const percent =
            progress && progress.total > 0 ? Math.min(99, Math.round((progress.done / progress.total) * 100)) : null
          const stageKeys = {
            segmentation: 'diarizeStageSegmentation',
            features: 'diarizeStageFeatures',
            embedding: 'diarizeStageEmbedding',
            clustering: 'diarizeStageClustering',
            reconstruction: 'diarizeStageReconstruction',
            done: 'diarizeStageDone',
          }
          const stageKey = stageKeys[progress?.stage]
          const progressText =
            percent === null
              ? t('diarizing')
              : stageKey
                ? t('diarizingStage', { n: percent, stage: t(stageKey) })
                : t('diarizingProgress', { n: percent })
          entries.push({
            key: 'diarizing',
            tone: 'progress',
            text: progressText + (diarizeId && diarizeId !== onScreenId ? ` · ${diarizeId}` : ''),
            actions: [
              {
                key: 'cancelDiarize',
                label: t('cancel'),
                onClick: async () => {
                  const result = await postJson('/diarize/cancel', {})
                  if (result.ok && result.data.stopped) {
                    noticeBoard.push(eventNotice('speakerNotice', t('diarizeCancelled'), 'info'))
                  }
                },
              },
            ],
          })
        }
        if (
          !state.diarizing &&
          state.speakerQuality &&
          state.speakerQuality.rejected &&
          (!diarizeId || diarizeId === onScreenId)
        ) {
          entries.push({
            key: 'rejected',
            tone: 'warning',
            text: t('diarizeRejected'),
            signature: `rejected:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(state.speakerQuality)}`,
          })
        }
        if (
          !state.diarizing &&
          state.speakerQuality &&
          state.speakerQuality.timedOut &&
          (!diarizeId || diarizeId === onScreenId)
        ) {
          entries.push({
            key: 'diarizeTimeout',
            tone: 'warning',
            text: t('diarizeTimedOut'),
            signature: `timeout:${state.diarizeRev ?? 0}:${diarizeId || ''}`,
          })
        }
        if (!state.diarizing && state.speakerTracks && (!diarizeId || diarizeId === onScreenId)) {
          for (const source of ['mic', 'remote']) {
            const quality = state.speakerTracks[source]?.quality
            if (!quality || !quality.rejected) continue
            entries.push({
              key: `rejected-${source}`,
              tone: 'warning',
              text: t('diarizeRejectedTrack', { track: t(source === 'mic' ? 'sourceMic' : 'sourceRemote') }),
              signature: `rejected:${source}:${state.diarizeRev ?? 0}:${diarizeId || ''}:${JSON.stringify(quality)}`,
            })
          }
        }
        if (!state.diarizing && (!diarizeId || diarizeId === onScreenId)) {
          const addDiarizeDetail = (key, quality, source) => {
            if (!quality || quality.rejected) return
            const units = Math.max(0, Number(quality.units) || 0)
            const hasAssigned = typeof quality.assigned === 'number' && Number.isFinite(quality.assigned)
            const assigned = hasAssigned ? Math.max(0, Math.min(units, quality.assigned)) : units
            const unknown = hasAssigned ? Math.max(0, units - assigned) : 0
            const mixed = Math.max(0, Number(quality.mixed) || 0)
            const track = source ? `${t(source === 'mic' ? 'sourceMic' : 'sourceRemote')} · ` : ''
            if (unknown > 0 || mixed > 0) {
              entries.push({
                key: `diarizeDetail-${key}`,
                tone: 'info',
                text: t('diarizeDetailHint', { track, assigned, units, unknown, mixed }),
                title: t('diarizeDetailTitle'),
                ttl: 2e4,
                signature: `diarize-detail:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${assigned}:${units}:${unknown}:${mixed}`,
              })
            }
            if (quality.speakerCountMatches === false && Number(quality.requestedSpeakers) > 1) {
              entries.push({
                key: `diarizeCount-${key}`,
                tone: 'info',
                text: t('diarizeCountMismatch', {
                  track,
                  actual: quality.speakers,
                  requested: quality.requestedSpeakers,
                }),
                ttl: 2e4,
                signature: `diarize-count:${key}:${state.diarizationRev ?? 0}:${diarizeId || ''}:${quality.speakers}:${quality.requestedSpeakers}`,
              })
            }
          }
          if (state.speakerQuality) addDiarizeDetail('legacy', state.speakerQuality, null)
          if (state.speakerTracks) {
            for (const source of ['mic', 'remote'])
              addDiarizeDetail(source, state.speakerTracks[source]?.quality, source)
          }
        }
        if (
          recording &&
          state.remoteMeeting === true &&
          state.remoteAudio &&
          (state.remoteAudio.status === 'failed' || state.remoteAudio.status === 'unavailable')
        ) {
          const remote = state.remoteAudio
          entries.push({
            key: 'remoteAudioDown',
            tone: 'warning',
            text:
              remote.status === 'unavailable'
                ? t('remoteAudioMissing')
                : t('remoteAudioFailed', { reason: remote.reason || 'unknown' }),
            signature: `remote-audio:${remote.status}:${remote.reason ?? ''}`,
          })
        }
        if (jobs.recutting) {
          const percent = (state.recutProgress && state.recutProgress.percent) || 0
          entries.push({ key: 'recutting', tone: 'progress', text: `${t('recutting')} ${percent}%` })
        }
        if (state.refining) {
          const percent = (state.progress && state.progress.percent) || 0
          entries.push({
            key: 'refining',
            tone: 'progress',
            text:
              refineId && refineId !== onScreenId
                ? t('refiningOn', { id: refineId, n: percent })
                : t('refiningProgress', { n: percent }),
          })
        }
        const skipped = state.skipped && state.skipped.code !== 'off' ? state.skipped : null
        if (skipped && (!skipped.dir || meetingKeyOf(skipped.dir) === onScreenId)) {
          entries.push({
            key: 'skipped',
            tone: skipped.code === 'failed' ? 'error' : 'info',
            text: t('skipped', { reason: skippedReason(t, skipped) }),
            signature: `skipped:${skipped.code}:${skipped.minutes ?? ''}:${skipped.max ?? ''}:${skipped.dir ?? ''}:${state.refineRev ?? 0}`,
          })
        }
        if (!recording && onLiveMeeting && failedTranslations > 0) {
          entries.push({
            key: 'failedTranslations',
            tone: 'error',
            text: t('translatingFailed', { n: failedTranslations }),
            title: failedDetail
              .map(
                item =>
                  `${item.id}${item.langs && item.langs.length ? ` (${item.langs.join('/')})` : ''}: ${item.reason || ''}`,
              )
              .join('\n'),
            actions: [{ label: t('retryTranslate'), onClick: jobs.retryTranslations }],
            signature: `failed-translations:${failedTranslations}:${translation.retry ?? 0}:${onScreenId || ''}`,
          })
        }
        if (!recording && onLiveMeeting && pendingTranslations > 0) {
          entries.push({
            key: 'pendingTranslations',
            tone: 'progress',
            text: t('translatingPending', { n: pendingTranslations }),
          })
        }
        if (retranslateActive) {
          entries.push({
            key: 'retranslateRunning',
            tone: 'progress',
            text:
              t('retranslateRunning', { done: retranslate.done || 0, total: retranslate.total || 0 }) +
              (retranslateId && retranslateId !== onScreenId ? ` · ${retranslateId}` : ''),
            actions: [{ label: t('retranslateCancel'), onClick: jobs.cancelRetranslate }],
          })
        }
        if (!retranslateActive && missingTranslations > 0) {
          entries.push({
            key: 'missingTranslations',
            tone: 'info',
            text: t('retranslateMissing', { n: missingTranslations }),
            signature: `missing-translations:${missingTranslations}:${onScreenId || ''}`,
          })
        }
        if (
          !retranslateActive &&
          retranslate &&
          (retranslate.failed || 0) > 0 &&
          (!retranslateId || retranslateId === onScreenId)
        ) {
          entries.push({
            key: 'retranslateFailed',
            tone: 'error',
            text: t('retranslateFailed', { n: retranslate.failed }),
            title: (retranslate.failedItems || []).map(item => `${item.id}: ${item.reason || ''}`).join('\n'),
            signature: `retranslate-failed:${retranslate.failed}:${retranslate.rev}`,
          })
        }
        for (const event of noticeBoard.events) {
          if (event.key === 'minutesHint' && tab !== 'minutes' && !split) continue
          if (event.meetingId && event.meetingId !== onScreenId) continue
          entries.push(event)
        }
        const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
        if (book.confirming && pickedCount > 0) {
          entries.push({
            key: 'confirmDeleteMeetings',
            tone: 'confirm',
            text: t('deleteConfirm', { n: pickedCount }),
            actions: [
              { label: t('confirm'), onClick: () => void book.deleteSelected() },
              { label: t('cancel'), onClick: () => book.setConfirming(false) },
            ],
            signature: `confirm-delete:${pickedCount}`,
          })
        }
        if (speakers.confirmDiarizeDelete) {
          entries.push({
            key: 'confirmDiarizeDelete',
            tone: 'confirm',
            text: t('diarizeDeleteConfirm'),
            actions: [
              { label: t('confirm'), onClick: () => void speakers.deleteDiarization() },
              { label: t('cancel'), onClick: () => speakers.setConfirmDiarizeDelete(false) },
            ],
            signature: 'confirm-diarize-delete',
          })
        }
        const noticeView = useNoticeLifecycle(entries, onScreenId)
        const minutesText = book.viewing ? book.viewing.minutes : minutes.minutes
        const hasMinutes = Boolean(minutesText && String(minutesText).trim())
        return {
          tab,
          setTab,
          captions,
          turns,
          recording,
          recutPair,
          hasRecut,
          speakerIds,
          lookupSpeakerName,
          speakerCountText,
          supportsDiarize,
          modelInstalled,
          failedTranslations,
          failedDetail,
          pendingTranslations,
          retranslate,
          retranslateActive,
          missingTranslations,
          startMeeting,
          stopMeeting,
          importProgress: importer.progress,
          importAudio: importer.run,
          player,
          pageRef,
          split,
          titleSource,
          currentMeetingId,
          copyTranscript: view.copyTranscript,
          startReason,
          stopReason,
          notices: noticeView.notices,
          dismissNotice: noticeView.dismiss,
          hasMinutes,
          elapsed,
          statusText,
          statusTone,
          mastheadTitle,
          titleNote,
          tracks,
          engineBadge,
          hasRefined,
          missingModelBanner,
          locale,
          book,
          config,
          minutes,
          speakers,
          jobs,
          view,
          panel,
          library,
          editor,
          recognitionTest,
          reportBlocked,
          pushEvent,
        }
      }
      function MeetingPage(props) {
        const t = tr(props)
        const state = useEngineState()
        const session = useMeetingSession(t, state)
        const {
          tab,
          setTab,
          captions,
          turns,
          recording,
          recutPair,
          hasRecut,
          speakerIds,
          lookupSpeakerName,
          speakerCountText,
          supportsDiarize,
          modelInstalled,
          retranslate,
          retranslateActive,
          startMeeting,
          stopMeeting,
          importProgress,
          importAudio,
          player,
          pageRef,
          split,
          titleSource,
          currentMeetingId,
          copyTranscript,
          startReason,
          stopReason,
          notices,
          dismissNotice,
          hasMinutes,
          elapsed,
          statusText,
          statusTone,
          mastheadTitle,
          titleNote,
          tracks,
          engineBadge,
          hasRefined,
          missingModelBanner,
          locale,
          book,
          config,
          minutes,
          speakers,
          jobs,
          view,
          panel,
          library,
          editor,
          recognitionTest,
          reportBlocked,
          pushEvent,
        } = session
        const notesMeetingId = book.viewing ? book.viewing.id : null
        const meetingNotes = book.viewing ? (book.viewing.notes ?? '') : (state.notes ?? '')
        const meetingQa = book.viewing ? (book.viewing.qa ?? []) : (state.qa ?? [])
        const saveNotes = async text => {
          const result = await postJson('/notes', notesMeetingId ? { id: notesMeetingId, text } : { text })
          return result.ok
        }
        const askAi = async question => {
          await postJson('/ask', notesMeetingId ? { id: notesMeetingId, question } : { question })
        }
        const listRef = React.useRef(null)
        const settingsButtonRef = React.useRef(null)
        const pinnedRef = React.useRef(true)
        const [exportMenuId, setExportMenuId] = React.useState(null)
        React.useEffect(() => {
          if (typeof document === 'undefined' || !document.head) return void 0
          if (document.getElementById(PULSE_ID)) return void 0
          const style = document.createElement('style')
          style.id = PULSE_ID
          style.textContent = CSS
          document.head.appendChild(style)
          return () => {
            if (style.parentNode) style.parentNode.removeChild(style)
          }
        }, [])
        const onListScroll = event => {
          const node = event.currentTarget
          pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
        }
        const meetingKey = book.viewing ? book.viewing.id : state.dir
        const lastAnchor = React.useRef({ tab, meetingKey })
        React.useEffect(() => {
          const node = listRef.current
          if (!node || tab !== 'transcript') return
          if (lastAnchor.current.tab !== tab || lastAnchor.current.meetingKey !== meetingKey) {
            lastAnchor.current = { tab, meetingKey }
            pinnedRef.current = true
          }
          if (view.query || !pinnedRef.current) return
          node.scrollTop = node.scrollHeight
        }, [captions.length, tab, meetingKey])
        const editingId = editor.item ? editor.item.id : null
        React.useEffect(() => {
          if (!editingId || typeof document === 'undefined') return
          const node = document.getElementById(EDITOR_ID)
          if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView(scrollOptions('nearest'))
        }, [editingId])
        const closeSettings = () => {
          const active = typeof document !== 'undefined' ? document.activeElement : null
          if (active && typeof active.blur === 'function') active.blur()
          panel.setShowSettings(false)
          const button = settingsButtonRef.current
          if (button && typeof button.focus === 'function') button.focus()
        }
        const openSettings = settingsTab => {
          if (settingsTab && !SETTINGS_TABS.includes(settingsTab)) settingsTab = 'general'
          if (settingsTab) panel.setSettingsTab(settingsTab)
          panel.setShowSettings(true)
        }
        const rowVisible =
          tab === 'library' ? (library.rows?.length ?? 0) > 0 : Boolean(book.viewing) || captions.length > 0
        const pickedCount = Object.keys(book.selected).filter(id => book.selected[id]).length
        const historyCount = library.rows?.length ?? 0
        const context = []
        if (book.viewing) {
          context.push(
            h(
              'span',
              { key: 'viewing', style: { ...label22(), ...mono2 } },
              `${t('viewingHistory')} ${book.viewing.id}`,
            ),
          )
          context.push(actionButton(t('backToCurrent'), () => book.setViewing(null), { key: 'backToCurrent' }))
        }
        if (recutPair) {
          context.push(
            actionButton(recutPair.label, () => void book.loadMeeting(recutPair.id), {
              key: 'recutPair',
              title: t('recutHint'),
            }),
          )
        }
        if (recording && state.remoteMeeting === true) {
          const remote = state.remoteAudio
          const remoteReady = remote ? remote.status === 'ready' : Boolean(state.remoteAudioPort)
          const remoteInUse = Array.isArray(state.tracks) && state.tracks.includes('remote')
          if (remoteReady && remoteInUse) {
            context.push(
              h(
                'span',
                { key: 'remote', style: { ...chip2(), color: T2.brand, borderColor: 'transparent', paddingLeft: 0 } },
                t('remoteMeetingOn'),
              ),
            )
          } else if (remote && remote.status !== 'off') {
            context.push(
              h(
                'span',
                { key: 'remote', style: { ...chip2(), color: T2.warn, borderColor: 'transparent', paddingLeft: 0 } },
                t('remoteAudioFallback'),
              ),
            )
          }
        }
        const actions =
          tab === 'transcript' || tab === 'minutes'
            ? h(MeetingActions, {
                t,
                tab,
                state,
                captions,
                recording,
                hasRecut,
                supportsDiarize,
                speakerIds,
                voiceprintCount: speakers.voiceprintCount,
                retranslate,
                retranslateActive,
                targets: config.targets,
                hasMinutes,
                minutesBusy: minutes.busy,
                onDiarize: speakers.diarizeNow,
                onMatchVoiceprints: speakers.matchVoiceprints,
                onAskDeleteDiarization: () => speakers.setConfirmDiarizeDelete(true),
                onRefine: jobs.refineNow,
                onRecut: jobs.recutNow,
                recutting: jobs.recutting,
                onStartRetranslate: jobs.startRetranslate,
                onCopyTranscript: view.copyTranscript,
                onRequestMinutes: minutes.requestMinutes,
                onRefreshMinutes: minutes.refreshMinutes,
                onCopyMinutes: minutes.copyMinutes,
                onBlocked: reportBlocked,
              })
            : [
                actionButton(
                  historyCount > 0 && pickedCount === historyCount ? t('selectNone') : t('selectAll'),
                  book.toggleAll,
                  {
                    key: 'selectAll',
                    disabled: historyCount === 0,
                    reason: historyCount === 0 ? t('libraryEmpty') : void 0,
                    onBlocked: reportBlocked,
                  },
                ),
                actionButton(t('refreshHistory'), () => void book.loadHistory(), { key: 'refreshHistory' }),
                actionButton(
                  `${t('deleteSelected')}${pickedCount > 0 ? ` (${pickedCount})` : ''}`,
                  () => book.setConfirming(true),
                  {
                    key: 'deleteSelected',
                    disabled: pickedCount === 0,
                    reason: pickedCount === 0 ? t('reasonSelectMeetings') : void 0,
                    onBlocked: reportBlocked,
                  },
                ),
                historyCount > 0
                  ? actionButton(
                      t('syncMinutes'),
                      () =>
                        void book.syncMinutes().then(result => {
                          if (!result) return
                          const text =
                            result.ok && result.count > 0
                              ? t('syncMinutesDone', { n: result.count, dir: result.dir })
                              : t('syncMinutesNone')
                          pushEvent('syncNotice', text, result.ok ? 'info' : 'error', result.ok ? void 0 : result.error)
                        }),
                      {
                        key: 'syncMinutes',
                        title: t('syncMinutesHint', { n: pickedCount > 0 ? pickedCount : historyCount }),
                      },
                    )
                  : null,
              ]
        const search = view.showSearch
          ? h(MeetingSearchBox, {
              t,
              search: view.search,
              query: view.query,
              occurrences: view.occurrences,
              safeMatchIndex: view.safeMatchIndex,
              onSearch: view.updateSearch,
              onStep: view.stepMatch,
            })
          : null
        const toggleSelected = (id, checked) => book.setSelected(previous => ({ ...previous, [id]: checked }))
        const toggleExport = id => setExportMenuId(current => (current === id ? null : id))
        const exportRow = (item, format) => {
          setExportMenuId(null)
          void book.exportOne(item, format)
        }
        const viewingLoading = Boolean(book.viewing && book.viewing.loading)
        const content = [
          h(MeetingMasthead, {
            t,
            tab: split && tab === 'minutes' ? 'transcript' : tab,
            onSelectTab: setTab,
            tabs: split ? ['transcript', 'library'] : PAGE_TABS,
            split,
            recording,
            elapsed,
            statusText,
            statusTone,
            title: mastheadTitle,
            titleNote,
            tracks,
            captionCount: captions.length,
            engineBadge,
            hasRefined,
            showRefined: view.showRefined,
            onSetShowRefined: view.setShowRefined,
            onStart: startMeeting,
            onStop: stopMeeting,
            importProgress,
            onImport: importAudio,
            startReason,
            stopReason,
            onBlocked: reportBlocked,
            onOpenSettings: () => openSettings(),
            settingsButtonRef,
          }),
          // Second row: the object this tab works on, its actions, and the search.
          rowVisible && !viewingLoading ? h(MeetingActionBar, { context, actions, search }) : null,
          h(StatusStrip, { t, notices, onDismiss: dismissNotice }),
          missingModelBanner
            ? h(
                'div',
                {
                  role: 'status',
                  style: {
                    margin: `${space2.md}px ${space2.lg}px 0`,
                    padding: `${space2.sm}px ${space2.md}px`,
                    borderRadius: radius2.md,
                    border: `1px solid ${COLORS2.annotationBorder}`,
                    background: COLORS2.warnBg,
                    fontSize: type2.sm,
                    lineHeight: 1.6,
                    display: 'flex',
                    alignItems: 'center',
                    gap: space2.sm,
                    flexWrap: 'wrap',
                  },
                },
                h(
                  'div',
                  { style: { flex: '1 1 160px', minWidth: 0 } },
                  h('span', { style: { fontWeight: 600, color: T2.label } }, missingModelBanner.text),
                  ' ',
                  h('span', { style: label22() }, missingModelBanner.hint),
                ),
                // The banner offers the way out: fetch whatever is missing.
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshm-btn',
                    onClick: () => panel.downloadPart('core'),
                    style: btnSecondary2(),
                  },
                  t('downloadMissing'),
                ),
              )
            : null,
          h(
            'datalist',
            { id: NAME_LIST_ID },
            speakers.nameBook.map(name => h('option', { key: name, value: name })),
          ),
          h(
            'div',
            {
              style: {
                flex: 1,
                minHeight: 0,
                ...(split && tab !== 'library'
                  ? { display: 'flex', overflow: 'hidden' }
                  : { overflowY: 'auto', padding: `${space2.sm}px ${space2.lg}px ${space2.xl}px` }),
                fontSize: type2.md,
                lineHeight: 1.6,
              },
              ref: split && tab !== 'library' ? void 0 : listRef,
              onScroll: split && tab !== 'library' ? void 0 : onListScroll,
            },
            split && tab !== 'library'
              ? viewingLoading
                ? h('div', { style: { ...label22(), padding: space2.xl, textAlign: 'center', flex: 1 } }, t('loading'))
                : h(
                    'div',
                    { style: { display: 'flex', flex: 1, minHeight: 0, minWidth: 0 } },
                    h(TranscriptSplitPane, {
                      t,
                      title: mastheadTitle,
                      dateLabel: dateLabelText(
                        meetingDateLabel(
                          titleSource?.id ?? currentMeetingId,
                          titleSource?.startedAt ?? state.startedAt,
                          locale,
                        ),
                      ),
                      wordCount: captions.reduce((sum, caption) => sum + String(caption.text ?? '').length, 0),
                      tags: titleSource?.info?.tags ?? [],
                      turns,
                      captions,
                      status: state.status,
                      view,
                      speakerIds,
                      speakers,
                      player,
                      durationSeconds: titleSource?.durationSeconds ?? null,
                      onCopyTranscript: copyTranscript,
                      listRef,
                      onListScroll,
                    }),
                    h('div', { style: { width: 1, flex: '0 0 1px', background: T2.border1 } }),
                    h(MeetingRightPane, {
                      t,
                      minutesProps: {
                        t,
                        minutes: minutes.minutes,
                        audit: book.viewing ? book.viewing.audit : minutes.audit,
                        viewing: book.viewing,
                        onJump: view.jump,
                        onCopy: text => void writeClipboard(text),
                        busy: minutes.busy,
                        onGenerate: () => void minutes.requestMinutes(),
                      },
                      notesProps: {
                        t,
                        meetingKey,
                        meetingId: notesMeetingId,
                        notes: meetingNotes,
                        qa: meetingQa,
                        onSaveNotes: saveNotes,
                        onAsk: askAi,
                      },
                    }),
                  )
              : viewingLoading
                ? h('div', { style: { ...label22(), padding: space2.xl, textAlign: 'center' } }, t('loading'))
                : tab === 'transcript'
                  ? turns.length > 0
                    ? h(DialogueView, {
                        t,
                        turns,
                        captions,
                        status: state.status,
                        query: view.query,
                        highlight: view.highlight,
                        playingId: view.playingId,
                        onPlay: view.playCaption,
                      })
                    : h(TranscriptView, {
                        t,
                        captions,
                        status: state.status,
                        query: view.query,
                        highlight: view.highlight,
                        currentMatchId: view.currentMatchId,
                        playingId: view.playingId,
                        speakerIds,
                        renaming: speakers.renaming,
                        showRefined: view.showRefined,
                        openRefined: view.openRefined,
                        onPlay: view.playCaption,
                        onRenameInput: speakers.renameInput,
                        onRenameCommit: speakers.commitRename,
                        onRenameCancel: speakers.cancelRename,
                        onOpenSpeakerMenu: speakers.openSpeakerMenu,
                        onToggleRefined: view.toggleRefined,
                      })
                  : tab === 'minutes'
                    ? h(MinutesPane, {
                        t,
                        minutes: minutes.minutes,
                        audit: book.viewing ? book.viewing.audit : minutes.audit,
                        viewing: book.viewing,
                        onJump: view.jump,
                      })
                    : tab === 'notes'
                      ? h(NotesQaPane, {
                          key: meetingKey,
                          t,
                          meetingId: notesMeetingId,
                          notes: meetingNotes,
                          qa: meetingQa,
                          onSaveNotes: saveNotes,
                          onAsk: askAi,
                        })
                      : h(LibraryPane, {
                          t,
                          rows: library.rows,
                          snippets: library.snippets,
                          query: library.query,
                          filter: library.filter,
                          onFilter: library.setFilter,
                          facets: library.facets,
                          searching: library.searching,
                          searchFailed: library.searchFailed,
                          loaded: library.active || book.history !== null,
                          selected: book.selected,
                          onToggleSelected: toggleSelected,
                          onOpen: book.openMeeting,
                          onEdit: editor.open,
                          exportMenuId,
                          onToggleExport: toggleExport,
                          onExport: exportRow,
                          locale,
                          editor: editor.item
                            ? {
                                item: editor.item,
                                draft: editor.draft,
                                saving: editor.saving,
                                onDraft: editor.update,
                                onAddTag: editor.addTag,
                                onRemoveTag: editor.removeTag,
                                onSave: () => void editor.save(),
                                onClose: editor.close,
                              }
                            : null,
                        }),
          ),
          h(PageFooter, { t, state, settings: config.settings }),
        ]
        return h(
          'div',
          {
            className: PAGE_CLASS,
            ref: pageRef,
            style: { height: '100%', position: 'relative', display: 'flex', flexDirection: 'column' },
          },
          // While the dialog is open the page behind it is inert, so focus and
          // pointer events cannot wander behind the modal (the dialog also wraps Tab).
          h(
            'div',
            {
              inert: panel.showSettings ? true : void 0,
              style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 },
            },
            ...content,
          ),
          panel.showSettings
            ? h(SettingsDialog, {
                t,
                settings: config.settings,
                settingsTab: panel.settingsTab,
                onSelectTab: panel.setSettingsTab,
                onClose: closeSettings,
                state,
                targets: config.targets,
                onToggleTarget: config.toggleTarget,
                onPatch: config.patchSettings,
                downloadNote: panel.downloadNote,
                onDownload: panel.downloadPart,
                nameBook: speakers.nameBook,
                onRemoveName: speakers.removeName,
                speakerIds,
                lookupSpeakerName,
                speakerCountText,
                onMergeSpeaker: speakers.mergeSpeaker,
                onRememberVoice: speakers.rememberVoiceprint,
                voiceprintProfiles: speakers.voiceprintProfiles,
                modelInstalled,
                recognitionTest,
                onTestRecognition: (baseUrl, model) => void recognitionTest.run(baseUrl, model),
              })
            : null,
          h(SpeakerMenu, {
            t,
            menu: speakers.speakerMenu,
            speakerIds,
            lookupSpeakerName,
            onClose: () => speakers.setSpeakerMenu(null),
            onAssign: speakers.assignSpeaker,
            onMerge: speakers.mergeSpeaker,
            onRename: speakers.startRename,
          }),
        )
      }
      return {
        inject: ['slots', 'locale'],
        apply(ctx) {
          hostCtx = ctx
          ctx.effect(() => ctx.locale.register(NS, DICT), 'meeting: dictionaries')
          const t = ctx.locale.bind(NS)
          ctx.effect(
            () =>
              ctx.slots.register(
                {
                  name: 'shell.overlay',
                  id: 'dsh-meeting-mic',
                  order: 60,
                },
                MicrophoneKeeper,
              ),
            'meeting: microphone keeper',
          )
          ctx.effect(
            () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: 'meeting',
                  order: 20,
                  locale: NS,
                  label: () => t('title'),
                },
                MeetingIcon,
              ),
            'meeting: sidebar entry',
          )
          ctx.effect(
            () =>
              ctx.slots.register(
                {
                  name: 'main',
                  key: 'meeting',
                  locale: NS,
                },
                MeetingPage,
              ),
            'meeting: page',
          )
        },
      }
    },
  })
})()
