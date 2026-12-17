const REGEX_CR = /\r\n?/g
const REGEX_EOL = /\r\n|\r|\n/g
const REGEX_WS_ONLY = /^\s*$/
const REGEX_WS_ALL = /^\s+$/
// 代码标识符、数字、中文单字、连续空白、其余按单个字符切分
const REGEX_TOKEN = /[A-Za-z_$][A-Za-z0-9_$]*|\d+(?:\.\d+)?|[\u3400-\u9fff]|\s+|[^\s]/gu

const MAX_MYERS_D = 1200
const MAX_MYERS_WORK = 1_000_000
const MAX_INLINE_WORK = 200_000
const MAX_ANCHOR_DEPTH = 32

export function normalizeOptions(options) {
  return {
    ignoreWhitespace: Boolean(options?.ignoreWhitespace),
    ignoreCase: Boolean(options?.ignoreCase),
    ignoreBlankLines: Boolean(options?.ignoreBlankLines)
  }
}

/* ---------------- 文本解析 ---------------- */

export function detectLineEndings(raw) {
  const text = String(raw ?? '')
  const endings = text.match(REGEX_EOL)
  let style = 'NONE'
  if (endings) {
    let crlf = false
    let lf = false
    let cr = false
    for (const ending of endings) {
      if (ending === '\r\n') crlf = true
      else if (ending === '\n') lf = true
      else cr = true
    }
    const kinds = (crlf ? 1 : 0) + (lf ? 1 : 0) + (cr ? 1 : 0)
    if (kinds > 1) style = 'MIXED'
    else style = crlf ? 'CRLF' : lf ? 'LF' : 'CR'
  }
  return {
    style,
    hasNewline: Boolean(endings),
    trailingNewline: text.endsWith('\n') || text.endsWith('\r')
  }
}

/**
 * 把文本拆成真正的行列表：末尾换行不会多出一条空行，
 * 同时保留原始换行符风格与“末尾是否有换行”，供替换时原样还原。
 */
export function parseText(text) {
  const raw = String(text ?? '')
  if (raw === '') {
    return { raw, lines: [], trailingNewline: false, eolChar: '\n', eolStyle: 'NONE' }
  }
  const endings = detectLineEndings(raw)
  const normalized = raw.replace(REGEX_CR, '\n')
  const trailingNewline = normalized.endsWith('\n')
  const body = trailingNewline ? normalized.slice(0, -1) : normalized
  const firstEnding = raw.match(/\r\n|\r|\n/)
  return {
    raw,
    lines: body.split('\n'),
    trailingNewline,
    eolChar: firstEnding ? firstEnding[0] : '\n',
    eolStyle: endings.style
  }
}

export function countLines(text) {
  const raw = String(text ?? '')
  if (raw === '') return 0
  const normalized = raw.replace(REGEX_CR, '\n')
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return body.split('\n').length
}

/* ---------------- Myers 行级差异 ---------------- */

function myers(a, b) {
  const n = a.length
  const m = b.length
  if (n === 0) return b.map((_, i) => ({ type: 'insert', b: i }))
  if (m === 0) return a.map((_, i) => ({ type: 'delete', a: i }))

  const limit = Math.min(n + m, MAX_MYERS_D)
  const offset = limit + 1
  const v = new Int32Array(2 * limit + 3)
  const trace = []
  let finalD = -1

  outer: for (let d = 0; d <= limit; d += 1) {
    if (d > 0) {
      trace[d] = { minK: -(d - 1), vals: v.slice(offset - d + 1, offset + d) }
    }
    for (let k = -d; k <= d; k += 2) {
      let x
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        finalD = d
        break outer
      }
    }
  }

  // 差异规模超过上限时交给上层用锚点或分块兜底，避免内存失控
  if (finalD < 0) return null

  const ops = []
  let x = n
  let y = m
  for (let d = finalD; d > 0; d -= 1) {
    const snap = trace[d]
    const at = (diag) => snap.vals[diag - snap.minK]
    const k = x - y
    let prevK
    if (k === -d || (k !== d && at(k - 1) < at(k + 1))) prevK = k + 1
    else prevK = k - 1
    const prevX = at(prevK)
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      ops.push({ type: 'equal', a: x - 1, b: y - 1 })
      x -= 1
      y -= 1
    }
    if (x === prevX) {
      ops.push({ type: 'insert', b: y - 1 })
      y -= 1
    } else {
      ops.push({ type: 'delete', a: x - 1 })
      x -= 1
    }
  }
  while (x > 0 && y > 0) {
    ops.push({ type: 'equal', a: x - 1, b: y - 1 })
    x -= 1
    y -= 1
  }
  while (x > 0) {
    ops.push({ type: 'delete', a: x - 1 })
    x -= 1
  }
  while (y > 0) {
    ops.push({ type: 'insert', b: y - 1 })
    y -= 1
  }
  return ops.reverse()
}

function coarseOps(n, m) {
  const ops = []
  for (let i = 0; i < n; i += 1) ops.push({ type: 'delete', a: i })
  for (let j = 0; j < m; j += 1) ops.push({ type: 'insert', b: j })
  return ops
}

function mapOps(ops, offsetA, offsetB) {
  return ops.map((op) => {
    if (op.type === 'equal') return { type: 'equal', a: offsetA + op.a, b: offsetB + op.b }
    if (op.type === 'delete') return { type: 'delete', a: offsetA + op.a }
    return { type: 'insert', b: offsetB + op.b }
  })
}

/**
 * 大文件兜底：找出两侧都只出现一次的行，取最长递增子序列作为锚点，
 * 再对锚点之间的片段递归比对；完全没有唯一行时才整块替换。
 */
function findAnchors(a, b) {
  const mapA = new Map()
  for (let i = 0; i < a.length; i += 1) {
    const key = a[i]
    const entry = mapA.get(key)
    if (entry) entry.count += 1
    else mapA.set(key, { count: 1, index: i })
  }
  const mapB = new Map()
  for (let j = 0; j < b.length; j += 1) {
    const key = b[j]
    const entry = mapB.get(key)
    if (entry) entry.count += 1
    else mapB.set(key, { count: 1, index: j })
  }

  const pairs = []
  for (const [key, entryA] of mapA) {
    if (entryA.count !== 1) continue
    const entryB = mapB.get(key)
    if (entryB && entryB.count === 1) pairs.push({ ai: entryA.index, bi: entryB.index })
  }
  if (pairs.length === 0) return []
  pairs.sort((x, y) => x.ai - y.ai)

  const tails = []
  const prev = new Array(pairs.length).fill(-1)
  for (let i = 0; i < pairs.length; i += 1) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]].bi < pairs[i].bi) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) prev[i] = tails[lo - 1]
    if (lo === tails.length) tails.push(i)
    else tails[lo] = i
  }

  const anchors = []
  let cursor = tails.length ? tails[tails.length - 1] : -1
  while (cursor !== -1) {
    anchors.push(pairs[cursor])
    cursor = prev[cursor]
  }
  return anchors.reverse()
}

function diffMiddle(a, b, depth = 0) {
  const n = a.length
  const m = b.length
  if (n === 0) return b.map((_, i) => ({ type: 'insert', b: i }))
  if (m === 0) return a.map((_, i) => ({ type: 'delete', a: i }))

  if (n * m <= MAX_MYERS_WORK) {
    const exact = myers(a, b)
    if (exact) return exact
  }
  if (depth >= MAX_ANCHOR_DEPTH) return coarseOps(n, m)

  const anchors = findAnchors(a, b)
  if (anchors.length === 0) return coarseOps(n, m)

  const ops = []
  let prevA = 0
  let prevB = 0
  for (const anchor of anchors) {
    ops.push(...mapOps(diffMiddle(a.slice(prevA, anchor.ai), b.slice(prevB, anchor.bi), depth + 1), prevA, prevB))
    ops.push({ type: 'equal', a: anchor.ai, b: anchor.bi })
    prevA = anchor.ai + 1
    prevB = anchor.bi + 1
  }
  ops.push(...mapOps(diffMiddle(a.slice(prevA), b.slice(prevB), depth + 1), prevA, prevB))
  return ops
}

export function diffLines(a, b) {
  let start = 0
  const minLen = Math.min(a.length, b.length)
  while (start < minLen && a[start] === b[start]) start += 1

  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const ops = []
  for (let i = 0; i < start; i += 1) ops.push({ type: 'equal', a: i, b: i })

  const midOps = diffMiddle(a.slice(start, endA), b.slice(start, endB))
  ops.push(...mapOps(midOps, start, start))

  for (let i = 0; i < a.length - endA; i += 1) {
    ops.push({ type: 'equal', a: endA + i, b: endB + i })
  }
  return ops
}

/* ---------------- 行内精确差异 ---------------- */

function diffTokens(a, b) {
  if (a.length === 0) return b.map((_, i) => ({ type: 'insert', b: i }))
  if (b.length === 0) return a.map((_, i) => ({ type: 'delete', a: i }))

  let start = 0
  const minLen = Math.min(a.length, b.length)
  while (start < minLen && a[start] === b[start]) start += 1

  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  let midOps = null
  if (midA.length * midB.length <= MAX_INLINE_WORK) {
    midOps = myers(midA, midB)
  }
  if (!midOps) midOps = coarseOps(midA.length, midB.length)

  const ops = []
  for (let i = 0; i < start; i += 1) ops.push({ type: 'equal', a: i, b: i })
  ops.push(...mapOps(midOps, start, start))
  for (let i = 0; i < a.length - endA; i += 1) {
    ops.push({ type: 'equal', a: endA + i, b: endB + i })
  }
  return ops
}

function pushSegment(list, text, changed) {
  if (!text) return
  const last = list[list.length - 1]
  if (last && last.changed === changed) {
    last.text += text
    last.space = REGEX_WS_ALL.test(last.text)
  } else {
    list.push({ text, changed, space: changed && REGEX_WS_ALL.test(text) })
  }
}

function buildSegments(tokens, flags) {
  const segments = []
  for (let i = 0; i < tokens.length; i += 1) {
    pushSegment(segments, tokens[i], flags[i])
  }
  return segments
}

export function buildInlineDiff(leftText, rightText, rawOptions = {}) {
  const options = normalizeOptions(rawOptions)
  const leftTokens = String(leftText ?? '').match(REGEX_TOKEN) || []
  const rightTokens = String(rightText ?? '').match(REGEX_TOKEN) || []

  const leftIncluded = []
  const rightIncluded = []
  const a = []
  const b = []
  leftTokens.forEach((token, index) => {
    if (options.ignoreWhitespace && REGEX_WS_ALL.test(token)) return
    leftIncluded.push(index)
    a.push(options.ignoreCase ? token.toLowerCase() : token)
  })
  rightTokens.forEach((token, index) => {
    if (options.ignoreWhitespace && REGEX_WS_ALL.test(token)) return
    rightIncluded.push(index)
    b.push(options.ignoreCase ? token.toLowerCase() : token)
  })

  const leftFlags = new Array(leftTokens.length).fill(false)
  const rightFlags = new Array(rightTokens.length).fill(false)
  const ops = diffTokens(a, b)
  for (const op of ops) {
    if (op.type === 'delete') leftFlags[leftIncluded[op.a]] = true
    else if (op.type === 'insert') rightFlags[rightIncluded[op.b]] = true
  }

  return {
    left: buildSegments(leftTokens, leftFlags),
    right: buildSegments(rightTokens, rightFlags)
  }
}

function wholeSegments(text) {
  const value = String(text ?? '')
  if (value === '') return []
  return [{ text: value, changed: true, space: REGEX_WS_ALL.test(value) }]
}

/* ---------------- 行对齐模型 ---------------- */

function normalizeLine(line, options) {
  let value = line
  if (options.ignoreWhitespace) value = value.trim().replace(/\s+/g, ' ')
  if (options.ignoreCase) value = value.toLowerCase()
  return value
}

function buildEntries(lines, options) {
  const entries = []
  for (let rawIndex = 0; rawIndex < lines.length; rawIndex += 1) {
    const rawLine = lines[rawIndex]
    if (options.ignoreBlankLines && REGEX_WS_ONLY.test(rawLine)) continue
    entries.push({ rawIndex, rawLine, key: normalizeLine(rawLine, options) })
  }
  return entries
}

function buildBlocks(rows) {
  const blocks = []
  let equalSeq = 0
  let cursor = 0
  while (cursor < rows.length) {
    const isHunkBlock = Boolean(rows[cursor].hunk)
    let end = cursor + 1
    while (end < rows.length && Boolean(rows[end].hunk) === isHunkBlock) end += 1
    const hunk = isHunkBlock ? rows[cursor].hunk : null
    const block = {
      kind: isHunkBlock ? 'hunk' : 'equal',
      id: hunk ? `hunk-${hunk.id}` : `eq-${++equalSeq}`,
      startRow: cursor,
      rowCount: end - cursor,
      hunk
    }
    blocks.push(block)
    for (let i = cursor; i < end; i += 1) rows[i].blockId = block.id
    cursor = end
  }
  return blocks
}

function createModel(left, right, options, withInline) {
  const leftEntries = buildEntries(left.lines, options)
  const rightEntries = buildEntries(right.lines, options)
  const ops = diffLines(
    leftEntries.map((entry) => entry.key),
    rightEntries.map((entry) => entry.key)
  )

  const rows = []
  const hunks = []
  let prevEqualLeftRaw = -1
  let prevEqualRightRaw = -1
  let cursor = 0

  while (cursor < ops.length) {
    const op = ops[cursor]
    if (op.type === 'equal') {
      const le = leftEntries[op.a]
      const re = rightEntries[op.b]
      rows.push({
        index: rows.length,
        type: 'equal',
        leftNo: le.rawIndex + 1,
        rightNo: re.rawIndex + 1,
        leftText: le.rawLine,
        rightText: re.rawLine,
        leftSegments: null,
        rightSegments: null,
        hunk: null,
        hunkStart: false,
        hunkEnd: false
      })
      prevEqualLeftRaw = le.rawIndex
      prevEqualRightRaw = re.rawIndex
      cursor += 1
      continue
    }

    const dels = []
    const ins = []
    while (cursor < ops.length && ops[cursor].type !== 'equal') {
      if (ops[cursor].type === 'delete') dels.push(leftEntries[ops[cursor].a])
      else ins.push(rightEntries[ops[cursor].b])
      cursor += 1
    }

    const leftStart = dels.length ? dels[0].rawIndex : prevEqualLeftRaw + 1
    const leftLast = dels.length ? dels[dels.length - 1].rawIndex : prevEqualLeftRaw
    const leftCount = dels.length ? leftLast - leftStart + 1 : 0
    const rightStart = ins.length ? ins[0].rawIndex : prevEqualRightRaw + 1
    const rightLast = ins.length ? ins[ins.length - 1].rawIndex : prevEqualRightRaw
    const rightCount = ins.length ? rightLast - rightStart + 1 : 0

    const hunk = {
      id: hunks.length + 1,
      type: leftCount === 0 ? 'insert' : rightCount === 0 ? 'delete' : 'change',
      leftStart,
      leftCount,
      rightStart,
      rightCount,
      leftFrom: leftCount === 0 ? leftStart : leftStart + 1,
      rightFrom: rightCount === 0 ? rightStart : rightStart + 1,
      rowStart: rows.length,
      rowEnd: rows.length - 1,
      rowCount: 0
    }

    const count = Math.max(dels.length, ins.length)
    for (let k = 0; k < count; k += 1) {
      const l = k < dels.length ? dels[k] : null
      const r = k < ins.length ? ins[k] : null
      const type = l && r ? 'change' : l ? 'delete' : 'insert'
      let leftSegments = null
      let rightSegments = null
      if (withInline) {
        if (type === 'delete') leftSegments = wholeSegments(l.rawLine)
        else if (type === 'insert') rightSegments = wholeSegments(r.rawLine)
        else {
          const inline = buildInlineDiff(l.rawLine, r.rawLine, options)
          leftSegments = inline.left
          rightSegments = inline.right
        }
      }
      rows.push({
        index: rows.length,
        type,
        leftNo: l ? l.rawIndex + 1 : null,
        rightNo: r ? r.rawIndex + 1 : null,
        leftText: l ? l.rawLine : '',
        rightText: r ? r.rawLine : '',
        leftSegments,
        rightSegments,
        hunk,
        hunkStart: k === 0,
        hunkEnd: k === count - 1
      })
    }
    hunk.rowEnd = rows.length - 1
    hunk.rowCount = count
    hunks.push(hunk)
  }

  const leftChanged = hunks.reduce((sum, hunk) => sum + hunk.leftCount, 0)
  const rightChanged = hunks.reduce((sum, hunk) => sum + hunk.rightCount, 0)
  const unchanged = rows.reduce((sum, row) => sum + (row.type === 'equal' ? 1 : 0), 0)
  const blocks = buildBlocks(rows)

  return {
    rows,
    hunks,
    blocks,
    leftChanged,
    rightChanged,
    unchanged,
    identical: hunks.length === 0,
    options
  }
}

/**
 * 把左右文本对齐成逐行视图：连续增删改合并为一个差异块（hunk），
 * 差异行附带行内 token 级高亮片段。
 */
export function buildDiffModel(leftText, rightText, rawOptions = {}) {
  const options = normalizeOptions(rawOptions)
  return createModel(parseText(leftText), parseText(rightText), options, true)
}

/* ---------------- 双向替换 ---------------- */

function joinParsed(lines, template) {
  if (lines.length === 0) return ''
  return lines.join(template.eolChar) + (template.trailingNewline ? template.eolChar : '')
}

/**
 * direction 为 'right-to-left' 时左侧采用右侧差异块；'left-to-right' 时右侧采用左侧。
 * 结果沿用目标一侧原本的换行符与末尾换行习惯。
 */
export function applyHunk(leftText, rightText, hunk, direction) {
  if (!hunk) return direction === 'right-to-left' ? String(leftText ?? '') : String(rightText ?? '')
  const targetIsLeft = direction === 'right-to-left'
  const target = parseText(targetIsLeft ? leftText : rightText)
  const source = parseText(targetIsLeft ? rightText : leftText)
  const targetStart = targetIsLeft ? hunk.leftStart : hunk.rightStart
  const targetCount = targetIsLeft ? hunk.leftCount : hunk.rightCount
  const sourceStart = targetIsLeft ? hunk.rightStart : hunk.leftStart
  const sourceCount = targetIsLeft ? hunk.rightCount : hunk.leftCount

  const replacement = source.lines.slice(sourceStart, sourceStart + sourceCount)
  const nextLines = target.lines.slice()
  nextLines.splice(targetStart, targetCount, ...replacement)
  return joinParsed(nextLines, target)
}

/* ---------------- 统一补丁导出 ---------------- */

function cleanPatchName(name, fallback) {
  const value = String(name ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim()
  return value || fallback
}

function formatRange(from, count) {
  return count === 1 ? `${from}` : `${from},${count}`
}

function emitPatchLine(out, prefix, text, side, lineIndex) {
  out.push(`${prefix}${text}`)
  if (!side.trailingNewline && lineIndex === side.lines.length - 1) {
    out.push('\\ No newline at end of file')
  }
}

/**
 * 生成可从左侧应用到右侧的标准 unified diff。
 * 补丁始终基于原始文本计算，不受“忽略空白/大小写/空行”等展示规则影响。
 */
export function buildUnifiedPatch(leftText, rightText, names = {}) {
  const left = parseText(leftText)
  const right = parseText(rightText)
  const model = createModel(left, right, normalizeOptions({}), false)
  if (model.hunks.length === 0) return ''

  const { rows } = model
  const context = 3
  const groups = []
  for (const hunk of model.hunks) {
    const start = Math.max(0, hunk.rowStart - context)
    const end = Math.min(rows.length - 1, hunk.rowEnd + context)
    const last = groups[groups.length - 1]
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end)
      last.hunks.push(hunk)
    } else {
      groups.push({ start, end, hunks: [hunk] })
    }
  }

  const leftFile = cleanPatchName(names.leftName, 'left.txt')
  const rightFile = cleanPatchName(names.rightName, 'right.txt')
  const out = [`--- a/${leftFile}`, `+++ b/${rightFile}`]

  for (const group of groups) {
    const first = group.hunks[0]
    const contextBefore = first.rowStart - group.start
    const leftStartRaw = Math.max(0, first.leftStart - contextBefore)
    const rightStartRaw = Math.max(0, first.rightStart - contextBefore)
    let leftCount = 0
    let rightCount = 0
    for (let i = group.start; i <= group.end; i += 1) {
      const row = rows[i]
      if (row.type === 'equal') {
        leftCount += 1
        rightCount += 1
      } else if (row.type === 'delete') {
        leftCount += 1
      } else if (row.type === 'insert') {
        rightCount += 1
      } else {
        leftCount += 1
        rightCount += 1
      }
    }
    const leftFrom = leftCount ? leftStartRaw + 1 : leftStartRaw
    const rightFrom = rightCount ? rightStartRaw + 1 : rightStartRaw
    out.push(`@@ -${formatRange(leftFrom, leftCount)} +${formatRange(rightFrom, rightCount)} @@`)

    for (let i = group.start; i <= group.end; i += 1) {
      const row = rows[i]
      if (row.type === 'equal') {
        out.push(` ${row.leftText}`)
      } else if (row.type === 'delete') {
        emitPatchLine(out, '-', row.leftText, left, row.leftNo - 1)
      } else if (row.type === 'insert') {
        emitPatchLine(out, '+', row.rightText, right, row.rightNo - 1)
      } else {
        emitPatchLine(out, '-', row.leftText, left, row.leftNo - 1)
        emitPatchLine(out, '+', row.rightText, right, row.rightNo - 1)
      }
    }
  }

  return `${out.join('\n')}\n`
}
