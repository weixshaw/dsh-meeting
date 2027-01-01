/**
 * The meeting library: filters, rows, the pane and the metadata editor.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import {
  btnPrimary,
  btnSecondary,
  card,
  chip,
  chipName,
  chipRemovable,
  COLORS,
  disabledStyle,
  field,
  label2,
  mono,
  optionStyle,
  READ_WIDTH,
  SERIF,
  space,
  T,
  textarea,
  type,
} from './design.js'
import { hasLibraryFilter, meetingTitleOf, toggleTag } from './metadata.js'
import { domKey, fmtElapsed, meetingDateLabel } from './format.js'

/** @param {{React, actionButton, h, highlightMatches, serifTitle}} deps */
export function createLibrary({ React, actionButton, h, highlightMatches, serifTitle }) {
  const EXPORT_FORMATS = [
    ['md', 'exportMd'],
    ['json', 'exportJson'],
    ['srt', 'exportSrt'],
    ['txt', 'exportTxt'],
  ]

  function LibraryFilters({ t, filter, onFilter, facets, searching, count }) {
    const tags = facets?.tags ?? []
    const selectedTag = String(filter.tag ?? '')
    const allTags = selectedTag && !tags.includes(selectedTag) ? [selectedTag, ...tags] : tags
    const dayKey = date =>
      String(date.getFullYear()) +
      '-' +
      String(date.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(date.getDate()).padStart(2, '0')
    const today = new Date()
    const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)
    const todayKey = dayKey(today)
    const quickRanges = [
      { key: 'today', label: t('libraryToday'), from: todayKey, to: todayKey },
      {
        key: 'last7',
        label: t('libraryLast7'),
        from: dayKey(weekStart),
        to: todayKey,
        title: t('libraryLast7Hint'),
      },
    ]
    const from = String(filter.from ?? '').trim()
    const to = String(filter.to ?? '').trim()
    const setDates = (nextFrom, nextTo) => onFilter({ ...filter, from: nextFrom, to: nextTo })
    const quickDate = range => {
      const active = from === range.from && to === range.to
      return h(
        'button',
        {
          key: 'library-date-' + range.key,
          type: 'button',
          className: 'dshm-btn',
          'aria-pressed': active ? 'true' : 'false',
          title: range.title,
          onClick: () => setDates(active ? '' : range.from, active ? '' : range.to),
          style: {
            ...chip(active ? 'accent' : 'idle'),
            cursor: 'pointer',
            font: 'inherit',
            fontWeight: active ? 600 : 400,
          },
        },
        range.label,
      )
    }
    const dateField = (key, label) =>
      h(
        'label',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            minWidth: 0,
            maxWidth: '100%',
            fontSize: type.xs,
            color: T.label2,
          },
        },
        label,
        h('input', {
          type: 'date',
          min: key === 'to' && from ? from : undefined,
          max: key === 'from' && to ? to : undefined,
          'aria-invalid': Boolean(from && to && from > to),
          value: filter[key] ?? '',
          'aria-label': label,
          onChange: event => onFilter({ ...filter, [key]: event.target.value }),
          style: {
            ...field(),
            height: 26,
            fontSize: type.xs,
            padding: '0 6px',
            flex: '1 1 100px',
            minWidth: 0,
            maxWidth: '100%',
          },
        }),
      )
    const TAG_FOLD_LIMIT = 8
    const tagsExpanded = filter.tagsExpanded === true
    const folded = allTags.length > TAG_FOLD_LIMIT
    const firstTags = allTags.slice(
      0,
      selectedTag && !allTags.slice(0, TAG_FOLD_LIMIT).includes(selectedTag) ? TAG_FOLD_LIMIT - 1 : TAG_FOLD_LIMIT,
    )
    const collapsedTags = selectedTag && !firstTags.includes(selectedTag) ? [...firstTags, selectedTag] : firstTags
    const shownTags = tagsExpanded ? allTags : collapsedTags
    const hiddenTagCount = allTags.length - collapsedTags.length
    const tagsId = 'dshm-library-tags'
    const tagChip = tag => {
      const active = filter.tag === tag
      return h(
        'button',
        {
          key: tag,
          type: 'button',
          'aria-pressed': active ? 'true' : 'false',
          title: '#' + tag,
          onClick: () => onFilter(toggleTag(filter, tag)),
          className: 'dshm-btn',
          style: {
            ...chip(active ? 'accent' : 'idle'),
            cursor: 'pointer',
            font: 'inherit',
            fontWeight: active ? 600 : 400,
            minWidth: 0,
          },
        },
        '#' + tag,
      )
    }
    return h(
      'div',
      {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: space.sm,
          marginBottom: space.md,
          minWidth: 0,
        },
      },
      h(
        'div',
        { style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 } },
        h('input', {
          type: 'search',
          value: filter.q ?? '',
          placeholder: t('librarySearchPlaceholder'),
          'aria-label': t('librarySearchPlaceholder'),
          onChange: event => onFilter({ ...filter, q: event.target.value }),
          style: { ...field(), flex: '1 1 160px', minWidth: 0, height: 30 },
        }),
        h(
          'span',
          { style: { ...label2(), ...mono, whiteSpace: 'nowrap' } },
          searching ? t('loading') : t('libraryCount', { n: count }),
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 } },
        h(
          'select',
          {
            value: filter.project ?? '',
            'aria-label': t('libraryProject'),
            title: t('libraryProject'),
            onChange: event => onFilter({ ...filter, project: event.target.value }),
            style: { ...field(), flex: '1 1 140px', minWidth: 0, maxWidth: 180 },
          },
          h('option', { value: '', style: optionStyle }, t('libraryProjectAll')),
          (facets?.projects ?? []).map(project =>
            h('option', { key: project, value: project, style: optionStyle }, project),
          ),
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: space.sm,
              alignItems: 'center',
              flexWrap: 'wrap',
              flex: '1 1 280px',
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              role: 'group',
              'aria-label': t('libraryQuickDates'),
              style: { display: 'flex', gap: space.sm, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 },
            },
            ...quickRanges.map(quickDate),
          ),
          dateField('from', t('libraryFrom')),
          dateField('to', t('libraryTo')),
          from || to
            ? actionButton(t('libraryClearDates'), () => setDates('', ''), { key: 'libraryClearDates' })
            : null,
        ),
        hasLibraryFilter(filter)
          ? actionButton(t('libraryReset'), () => onFilter({ q: '', project: '', tag: '', from: '', to: '' }), {
              key: 'libraryReset',
            })
          : null,
      ),
      allTags.length > 0
        ? h(
            'div',
            {
              style: {
                display: 'flex',
                gap: 6,
                flexWrap: 'wrap',
                alignItems: 'flex-start',
                minWidth: 0,
                maxWidth: '100%',
              },
            },
            h('span', { style: { ...label2(), paddingTop: 2 } }, t('libraryTags')),
            h(
              'div',
              {
                id: tagsId,
                style: {
                  display: 'flex',
                  gap: 6,
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  flex: '1 1 160px',
                  minWidth: 0,
                  maxWidth: '100%',
                },
              },
              ...shownTags.map(tagChip),
            ),
            folded
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dshm-btn',
                    'aria-expanded': tagsExpanded ? 'true' : 'false',
                    'aria-controls': tagsId,
                    onClick: () => onFilter({ ...filter, tagsExpanded: !tagsExpanded }),
                    style: { ...chip('idle'), cursor: 'pointer', font: 'inherit' },
                  },
                  tagsExpanded ? t('libraryTagsLess') : t('libraryTagsMore', { n: hiddenTagCount }),
                )
              : null,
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
      badges.push([t('badgeMinutes'), !item.minutes && item.recutMinutes ? t('badgeMinutesRecut') : undefined])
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
        style: { borderBottom: `1px solid ${T.border1}`, padding: `${space.md}px ${space.xs}px` },
      },
      h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: `auto minmax(0, 1fr) auto`,
            columnGap: space.sm + 2,
            alignItems: 'start',
          },
        },
        h('input', {
          type: 'checkbox',
          checked: Boolean(selected),
          'aria-label': t('selectMeeting'),
          onChange: event => onToggleSelected(item.id, event.target.checked),
          style: { marginTop: 5, accentColor: T.brand },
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
                ...serifTitle(type.lg, { textAlign: 'left' }),
              },
            },
            title,
          ),
          h(
            'div',
            {
              style: {
                ...label2(),
                ...mono,
                marginTop: 2,
                display: 'flex',
                gap: space.sm,
                flexWrap: 'wrap',
                alignItems: 'baseline',
              },
            },
            h('span', null, when.fallback ? when.date : `${when.date} ${when.time}`),
            // The same clock as the masthead: 12:34, or 1:02:03 past an hour.
            item.durationSeconds ? h('span', null, fmtElapsed(item.durationSeconds)) : null,
            h('span', null, t('segments', { n: item.captions })),
            info.project ? h('span', { style: { color: T.label } }, info.project) : null,
          ),
          badges.length > 0 || tags.length > 0
            ? h(
                'div',
                { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
                ...badges.map(([label, note]) => h('span', { key: label, title: note, style: chip('solid') }, label)),
                ...tags.map(tag => h('span', { key: `tag-${tag}`, style: chip() }, `#${tag}`)),
              )
            : null,
          snippet
            ? h(
                'div',
                {
                  style: {
                    ...label2(),
                    marginTop: 6,
                    padding: `${space.xs}px ${space.sm}px`,
                    borderLeft: `2px solid ${COLORS.accentLine}`,
                    color: T.label,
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
                padding: `${space.xs}px 0 ${space.xs}px ${space.xl + space.xs}px`,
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
                  style: { ...btnSecondary(), fontSize: type.xs },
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
      // One centred sheet: search, filters and rows share a reading width, so
      // a row's actions stay near its title in a wide main panel.
      { style: { width: '100%', maxWidth: READ_WIDTH, marginInline: 'auto' } },
      h(LibraryFilters, {
        t,
        filter,
        onFilter,
        facets,
        searching,
        count: rows?.length ?? 0,
      }),
      filter.from && filter.to && filter.from > filter.to
        ? h('div', { role: 'alert', style: { ...label2(), color: T.error, padding: space.md } }, t('libraryDateOrder'))
        : searchFailed
          ? h(
              'div',
              { role: 'alert', style: { ...label2(), color: T.error, padding: space.md, textAlign: 'center' } },
              t('librarySearchFailed'),
            )
          : // A search in flight with nothing to show yet is still loading, not "no match".
            !loaded || (searching && rows.length === 0)
            ? h('div', { style: { ...label2(), padding: space.xl, textAlign: 'center' } }, t('loading'))
            : rows.length === 0
              ? h(
                  'div',
                  { style: { ...label2(), padding: space.xl, textAlign: 'center', lineHeight: 1.7 } },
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
          ...card(),
          margin: `${space.sm}px 0 ${space.md}px`,
          display: 'flex',
          flexDirection: 'column',
          gap: space.sm,
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: space.sm } },
        h('span', { style: serifTitle(type.md) }, t('editInfo')),
        h('span', { style: { flex: 1 } }),
        actionButton(t('cancel'), onClose, { key: 'infoCancel' }),
        h(
          'button',
          {
            type: 'button',
            className: 'dshm-btn',
            onClick: onSave,
            'aria-disabled': saving ? 'true' : undefined,
            style: { ...btnPrimary(), ...(saving ? disabledStyle : {}) },
          },
          saving ? t('saving') : t('save'),
        ),
      ),
      h(
        'label',
        { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type.xs, color: T.label2 } },
        t('infoTitle'),
        h('input', {
          type: 'text',
          value: draft.title,
          placeholder: t('infoTitlePlaceholder'),
          onChange: event => onDraft({ title: event.target.value }),
          style: { ...fieldStyle, color: T.label, fontFamily: SERIF, fontSize: type.md },
        }),
      ),
      h(
        'label',
        { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type.xs, color: T.label2 } },
        t('infoProject'),
        h('input', {
          type: 'text',
          value: draft.project,
          placeholder: t('infoProjectPlaceholder'),
          onChange: event => onDraft({ project: event.target.value }),
          style: { ...fieldStyle, color: T.label },
        }),
      ),
      h(
        'div',
        { role: 'group', 'aria-label': t('infoTags'), style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('span', { style: { fontSize: type.xs, color: T.label2 } }, `${t('infoTags')} · ${t('infoTagsHint')}`),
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
              { key: `${tag}-${index}`, style: { ...chipRemovable(), alignSelf: 'center', maxWidth: '100%' } },
              h('span', { style: chipName() }, tag),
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
              color: T.label,
              font: 'inherit',
              fontSize: type.sm,
              padding: '0 2px',
            },
          }),
        ),
      ),
      h(
        'label',
        { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: type.xs, color: T.label2 } },
        t('infoNotes'),
        h('textarea', {
          value: draft.notes,
          placeholder: t('infoNotesPlaceholder'),
          rows: 3,
          onChange: event => onDraft({ notes: event.target.value }),
          style: { ...textarea(), width: '100%', color: T.label },
        }),
      ),
    )
  }

  const EDITOR_ID = 'dshm-info-editor'

  const tagsPlaceholder = (t, count) => (count === 0 ? t('infoTagsHint') : t('infoTagsAdd'))

  return { EDITOR_ID, LibraryPane }
}
