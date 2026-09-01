// Inbound rich messages (Bot API 10.1) carry no `text` field. Before the
// rich_message handler they matched nothing and were dropped in silence, so
// these cover the flattening that brings their content back.
import { readFileSync, writeFileSync } from 'fs'

const EXTRACTED = '/tmp/tg-rich-extracted.ts'
const src = readFileSync(new URL('../server.ts', import.meta.url), 'utf8')

function grab(header: string): string {
  const start = src.indexOf(header)
  if (start < 0) throw new Error(`missing: ${header}`)
  const open = src.lastIndexOf('{', src.indexOf('\n', start))
  let depth = 0
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1)
  }
  throw new Error(`unbalanced: ${header}`)
}

writeFileSync(EXTRACTED, [
  grab('function richTextToMarkdown('),
  grab('function richBlocksToMarkdown('),
  'export { richTextToMarkdown, richBlocksToMarkdown }',
].join('\n\n'))

const { richTextToMarkdown, richBlocksToMarkdown } = await import(EXTRACTED)
const md = (blocks: unknown) => (richBlocksToMarkdown(blocks) as string[]).join('\n')

let fails = 0
const ok = (cond: boolean, msg: string) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!cond) fails++
}

// --- inline text ------------------------------------------------------------
ok(richTextToMarkdown('plain') === 'plain', 'a bare string passes through')
ok(richTextToMarkdown(['a', 'b']) === 'ab', 'an array concatenates')
ok(richTextToMarkdown({ type: 'bold', text: 'x' }) === '**x**', 'bold')
ok(richTextToMarkdown({ type: 'italic', text: 'x' }) === '*x*', 'italic')
ok(richTextToMarkdown({ type: 'code', text: 'x' }) === '`x`', 'inline code')
ok(richTextToMarkdown({ type: 'spoiler', text: 'x' }) === '||x||', 'spoiler')
ok(richTextToMarkdown({ type: 'strikethrough', text: 'x' }) === '~~x~~', 'strikethrough')
ok(
  richTextToMarkdown({ type: 'url', text: 'site', url: 'https://t.me' }) === '[site](https://t.me)',
  'a link keeps its target',
)
ok(
  richTextToMarkdown({ type: 'custom_emoji', alternative_text: '🔥' }) === '🔥',
  'a custom emoji falls back to its alt text',
)
ok(
  richTextToMarkdown([{ type: 'bold', text: 'a' }, ' and ', { type: 'italic', text: 'b' }]) ===
    '**a** and *b*',
  'nested inline runs compose',
)
ok(richTextToMarkdown(undefined) === '' && richTextToMarkdown(null) === '', 'missing text is empty, not a crash')
ok(richTextToMarkdown({ type: 'something_new', text: 'x' }) === 'x', 'an unknown inline type keeps its text')

// --- the exact repro from the upstream issue --------------------------------
// "same word + 2-item numbered list" — previously lost entirely.
const numbered = md([
  { type: 'paragraph', text: 'Steps:' },
  {
    type: 'list',
    items: [
      { label: '1.', blocks: [{ type: 'paragraph', text: 'first' }] },
      { label: '2.', blocks: [{ type: 'paragraph', text: 'second' }] },
    ],
  },
])
ok(numbered === 'Steps:\n1. first\n2. second', `numbered list survives (${JSON.stringify(numbered)})`)

// "same word + 2x2 table" — previously lost entirely.
const table = md([
  {
    type: 'table',
    cells: [
      [{ text: 'a', is_header: true }, { text: 'b', is_header: true }],
      [{ text: '1' }, { text: '2' }],
    ],
  },
])
ok(
  table === '| a | b |\n| --- | --- |\n| 1 | 2 |',
  `table becomes a Markdown table (${JSON.stringify(table)})`,
)

ok(
  md([{ type: 'table', cells: [[{ text: 'a|b' }]] }]) === '| a\\|b |',
  'a pipe inside a cell is escaped so the table survives',
)

// --- remaining block types --------------------------------------------------
ok(md([{ type: 'heading', size: 3, text: 'T' }]) === '### T', 'heading uses its level')
ok(md([{ type: 'heading', text: 'T' }]) === '# T', 'heading without a size defaults to h1')
ok(md([{ type: 'heading', size: 99, text: 'T' }]) === '###### T', 'an out-of-range level clamps to h6')
ok(
  md([{ type: 'pre', language: 'python', text: 'x = 1' }]) === '```python\nx = 1\n```',
  'preformatted keeps its language',
)
ok(md([{ type: 'divider' }]) === '---', 'divider')
ok(md([{ type: 'mathematical_expression', text: 'x^2' }]) === '$x^2$', 'formula')
ok(
  md([{ type: 'blockquote', blocks: [{ type: 'paragraph', text: 'q' }], credit: 'me' }]) ===
    '> q\n> — me',
  'blockquote keeps its credit',
)
ok(
  md([{ type: 'expandable_blockquote', blocks: [{ type: 'paragraph', text: 'q' }] }]) === '> q',
  'expandable blockquote is treated as a quote',
)
ok(
  md([
    {
      type: 'list',
      items: [
        { label: '-', has_checkbox: true, is_checked: true, blocks: [{ type: 'paragraph', text: 'done' }] },
        { label: '-', has_checkbox: true, blocks: [{ type: 'paragraph', text: 'todo' }] },
      ],
    },
  ]) === '- [x] done\n- [ ] todo',
  'checkbox items keep their state',
)
ok(
  md([{ type: 'details', summary: 'more', blocks: [{ type: 'paragraph', text: 'hidden' }] }]) ===
    '<details><summary>more</summary>\nhidden\n</details>',
  'details round-trips to the same syntax we send',
)

// --- robustness -------------------------------------------------------------
ok(md([]) === '' && md(undefined) === '' && md(null) === '', 'no blocks yields nothing, not a crash')
ok(
  md([{ type: 'photo' }]) === '(photo)',
  'a media block leaves a visible placeholder rather than vanishing',
)
ok(
  md([{ type: 'photo', caption: 'a cat' }]) === 'a cat',
  'a media caption is preferred over the placeholder',
)
ok(
  md([{ type: 'block_type_from_the_future' }]) === '(block_type_from_the_future)',
  'an unknown block type is still visible',
)
ok(md([null, { type: 'paragraph', text: 'x' }]) === 'x', 'an empty block is skipped, not rendered as a placeholder')

console.log(fails ? `\n${fails} FAILURE(S)` : '\nall green')
process.exit(fails ? 1 : 0)
