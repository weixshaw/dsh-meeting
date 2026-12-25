/**
 * Transcript and minutes text rendering helpers. React and the design values
 * are supplied by the client entry so this module stays browser- and
 * test-friendly; nothing here reads the DOM or a theme at runtime.
 */
import { displayText } from './format.js'

// Keep navigation and highlighting in sync with the three generated review labels.
const minuteTokens = () => /\[([^\]]+)\]\(#([^)]+)\)|〔(?:待核实：|Needs review:|確認待ち：)[^〕\n]+〕/g
export function pendingAnnotations(markdown) {
  const offsets = []
  for (const match of markdown.matchAll(minuteTokens())) {
    if (match[1] === undefined) offsets.push(match.index)
  }
  return offsets
}

/**
 * @param {{h: Function, LANGS: object[], LANG_TAGS: object, domKey: Function, stripAnchors: Function,
 *          theme: object, type: object, serif: string}} deps
 */
export function createTextView({ h, LANGS, LANG_TAGS, domKey, stripAnchors, theme, type, serif }) {
  /** Engine skip codes, said in the page's language. */
  const skippedReason = (t, skipped) => {
    if (!skipped) return ''
    if (skipped.code === 'off') return t('reasonOff')
    if (skipped.code === 'no-model') return t('reasonNoModel')
    if (skipped.code === 'too-long') return t('reasonTooLong', { minutes: skipped.minutes, max: skipped.max })
    return t('reasonFailed')
  }

  /** The translations of one caption, tagged and in a stable language order. */
  const translationLines = caption => {
    const map = caption.translations || {}
    const order = LANGS.map(lang => lang.code)
    return Object.keys(map)
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map(lang =>
        h(
          'div',
          {
            key: domKey('t', lang),
            style: { fontSize: type.sm, lineHeight: 1.5, color: theme.translation, marginTop: 2 },
          },
          h(
            'span',
            { style: { fontSize: type.xs, fontWeight: 600, marginRight: 4, opacity: 0.8 } },
            LANG_TAGS[lang] || lang,
          ),
          map[lang],
        ),
      )
  }

  /** Wrap every occurrence of `query` in a highlight, keeping the text intact. */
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
            key: domKey('m', key++),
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

  /**
   * Raw plus AI revision as a coloured diff. Deletions are struck-through in the
   * error tone and insertions in the success tone, so the final wording stays
   * readable without hiding what the recognizer originally produced.
   */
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
              key: domKey('d', index),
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
              key: domKey('d', index),
              style: { color: theme.ins, background: theme.insBg, fontWeight: 600 },
            },
            content,
          ),
        )
      } else {
        out.push(h('span', { key: domKey('d', index) }, content))
      }
    }
    return out.length > 0 ? out : displayText(caption)
  }

  /**
   * Inline markdown: generated minutes anchors become jump buttons, and
   * generated verification annotations get a warning treatment. Model text is
   * escaped before it reaches this function, so corner brackets here are ours.
   * `marks` (when given) numbers the annotations document-wide and gives the
   * current one its highlight and scroll target; without it nothing changes.
   */
  const inline = (text, onJump, marks) => {
    text = stripAnchors(text)
    const parts = []
    const pattern = minuteTokens()
    let last = 0
    let match
    let index = 0
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > last) parts.push(text.slice(last, match.index))
      if (match[1] !== undefined) {
        const label = match[1]
        const target = match[2]
        parts.push(
          h(
            'button',
            {
              key: domKey('a', index++),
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
        // `marks.count` follows the render order, which is the reading order
        // the minutes navigator counts. The ordinal is document-wide so a
        // single section still points at the same annotation as the full text.
        const annotation = marks ? (marks.offset ?? 0) + marks.count++ : null
        const active = annotation !== null && annotation === marks.current
        parts.push(
          h(
            'span',
            {
              key: domKey('a', index++),
              ...(annotation === null ? {} : { id: domKey('mtn', annotation) }),
              'data-minutes-annotation': annotation === null ? undefined : active ? 'current' : 'pending',
              'aria-current': active ? 'true' : undefined,
              style: {
                color: 'inherit',
                background: active ? theme.mark : theme.annotationBg,
                border: `1px solid ${theme.annotationBorder}`,
                ...(active ? { boxShadow: `0 0 0 2px ${theme.annotationBorder}`, fontWeight: 600 } : {}),
                borderRadius: 4,
                padding: '0 3px',
                fontSize: '0.92em',
                scrollMarginTop: 72,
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

  /** Render the markdown subset the engine writes: headings, tables, bullets. */
  const renderMarkdown = (markdown, onJump, annotationMarks = null) => {
    const lines = markdown.split('\n')
    const out = []
    let key = 0
    let table = null
    const marks = annotationMarks
      ? { offset: annotationMarks.offset ?? 0, current: annotationMarks.current ?? null, count: 0 }
      : null
    const cellStyle = { padding: '5px 8px', fontSize: type.sm, lineHeight: 1.55, minWidth: 0 }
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
              cells.map((cell, cellIndex) =>
                h('span', { key: cellIndex, style: cellStyle }, inline(cell, onJump, marks)),
              ),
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
      const line = stripAnchors(raw).replace(/^\s+/, '').trimEnd()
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
      // Real heading elements, one level down from the page's own title.
      if (line.startsWith('# '))
        out.push(
          h(
            'h2',
            { key: key++, style: heading(type.xl, 700, '4px 0 10px', 1.3) },
            inline(line.slice(2), onJump, marks),
          ),
        )
      else if (line.startsWith('## '))
        out.push(
          h(
            'h3',
            { key: key++, style: heading(type.lg, 600, '20px 0 8px', 1.35) },
            inline(line.slice(3), onJump, marks),
          ),
        )
      else if (line.startsWith('### '))
        out.push(
          h(
            'h4',
            { key: key++, style: heading(type.md, 600, '14px 0 4px', 1.4) },
            inline(line.slice(4), onJump, marks),
          ),
        )
      else if (line.startsWith('> '))
        out.push(
          h(
            'div',
            {
              key: key++,
              style: {
                color: theme.translation,
                fontSize: type.sm,
                lineHeight: 1.6,
                margin: '2px 0 10px',
                paddingLeft: 10,
                borderLeft: `2px solid ${theme.border2}`,
              },
            },
            inline(line.slice(2), onJump, marks),
          ),
        )
      else if (line.startsWith('- '))
        out.push(
          h(
            'div',
            { key: key++, style: { display: 'flex', gap: 8, margin: '3px 0', lineHeight: 1.7 } },
            h('span', { style: { opacity: 0.5 } }, '•'),
            h('span', { style: { minWidth: 0 } }, inline(line.slice(2), onJump, marks)),
          ),
        )
      else if (line.startsWith('---'))
        out.push(h('div', { key: key++, style: { borderTop: `1px solid ${theme.border1}`, margin: '16px 0' } }))
      else out.push(h('div', { key: key++, style: { margin: '4px 0', lineHeight: 1.7 } }, inline(line, onJump, marks)))
    }
    flushTable()
    return out
  }

  return { skippedReason, translationLines, highlightMatches, renderCaptionText, renderMarkdown }
}
