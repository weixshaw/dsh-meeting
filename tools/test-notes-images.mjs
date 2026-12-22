/** Images pasted into notes: Markdown references, insertion at the caret. */
import assert from 'node:assert/strict'
import { PASTE_IMAGE_TYPES, imageMarkdown, insertAtSelection, noteImages } from '../src/client/notes-images.js'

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

console.log('notes images: all checks passed')
