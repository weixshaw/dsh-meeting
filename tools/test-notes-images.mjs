/** Images pasted into notes: Markdown references, insertion at the caret. */
import assert from 'node:assert/strict'
import {
  PASTE_IMAGE_TYPES,
  appendNote,
  imageMarkdown,
  insertAtSelection,
  noteImageEntries,
  noteImages,
  timestampedImageMarkdown,
  timestampedNote,
} from '../src/client/notes-images.js'

assert.deepEqual(PASTE_IMAGE_TYPES, ['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const note =
  '要点：\n![图片](notes-assets/abc-1.png)\n再看这张 ![截图](notes-assets/def.jpg)\n和一个链接 [文档](https://example.com/a.png) 以及 ![远程](https://example.com/x.png)'
assert.deepEqual(
  noteImages(note),
  ['notes-assets/abc-1.png', 'notes-assets/def.jpg'],
  'only local notes-assets images are collected, once each',
)
assert.deepEqual(noteImages('没有图片'), [])
assert.deepEqual(noteImages(null), [])
assert.equal(imageMarkdown('notes-assets/abc.png'), '![图片](notes-assets/abc.png)')

// At the caret, on its own line.
assert.equal(insertAtSelection('第一行', '![图片](a.png)', 3, 3), '第一行\n![图片](a.png)')
assert.equal(insertAtSelection('前文\n后文', '![图片](a.png)', 3, 3), '前文\n![图片](a.png)\n后文')
assert.equal(insertAtSelection('', '![图片](a.png)', 0, 0), '![图片](a.png)')
// A selection is replaced by the pasted image.
assert.equal(insertAtSelection('删掉这里吧', '![图片](a.png)', 0, 5), '![图片](a.png)')
// Out-of-range offsets are clamped to the text.
assert.equal(insertAtSelection('abc', 'X', 99, 99), 'abc\nX')
assert.equal(insertAtSelection('abc', 'X', -5, 0), 'X\nabc')
assert.equal(insertAtSelection('abc', 'X'), 'abc\nX')

// Timestamped notes: relative meeting time, stable Markdown, legacy lines untouched.
assert.equal(timestampedNote('  先记下   这一点  ', 65.9), '- [01:05] 先记下 这一点')
assert.equal(timestampedNote('   ', 12), '', 'blank notes are not inserted')
assert.equal(timestampedNote('late', 3730), '- [1:02:10] late', 'hours are kept')
assert.equal(timestampedImageMarkdown('notes-assets/pic.png', 125), '- [02:05] ![图片](notes-assets/pic.png)')
assert.equal(appendNote('旧笔记', '- [00:12] 新笔记'), '旧笔记\n- [00:12] 新笔记')
assert.equal(appendNote('', '- [00:12] 新笔记'), '- [00:12] 新笔记')
assert.deepEqual(
  noteImageEntries('旧图\n- [00:08] ![图片](notes-assets/a.png)\n- [01:10] 文字\n![图片](notes-assets/b.png)'),
  [
    { name: 'notes-assets/a.png', time: '00:08' },
    { name: 'notes-assets/b.png', time: null },
  ],
  'new images carry times; old plain image links remain readable',
)

console.log('notes images: all checks passed')
