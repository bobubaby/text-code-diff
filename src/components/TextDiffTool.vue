<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ConfirmDialog from './ConfirmDialog.vue'
import UiIcon from './UiIcon.vue'
import {
  applyHunk,
  buildDiffModel,
  buildUnifiedPatch,
  countLines,
  detectLineEndings
} from '../utils/textDiff'
import { detectLanguage, highlightText } from '../utils/codeHighlight'

const STORAGE_KEY = 'text-diff.draft'
const LEFT_FALLBACK = '左侧代码'
const RIGHT_FALLBACK = '右侧代码'
const FOLD_THRESHOLD = 8
const MAX_HISTORY = 40
const MAX_FILE_BYTES = 5 * 1024 * 1024
const DIFF_HIGHLIGHT_LIMIT = 300000
const EDITOR_HIGHLIGHT_LIMIT = 50000
const TOKEN_TYPES = new Set([
  'kw',
  'str',
  'num',
  'com',
  'lit',
  'typ',
  'fn',
  'tag',
  'attr',
  'prop',
  'op',
  'var',
  'meta',
  'heading'
])

const EMPTY_MODEL = {
  rows: [],
  hunks: [],
  blocks: [],
  leftChanged: 0,
  rightChanged: 0,
  unchanged: 0,
  identical: true,
  options: {}
}

const SAMPLE = {
  leftName: 'orderService.v1.ts',
  rightName: 'orderService.v2.ts',
  leftText: `import { db } from './db'
import { logger } from './logger'

export async function createOrder(userId, items) {
  const total = items.reduce((sum, item) => sum + item.price * item.qty, 0)

  logger.info('creating order', { userId, total })
  const order = await db.orders.insert({
    userId,
    items,
    total,
    status: 'pending',
    createdAt: Date.now()
  })

  if (!order) {
    throw new Error('创建订单失败')
  }

  // 后续接入库存服务
  return order
}
`,
  rightText: `import { db } from './db'
import { logger } from './logger'
import { validateItems } from './validator'

export async function createOrder(userId, items, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('订单商品不能为空')
  }

  validateItems(items)
  const total = items.reduce((sum, item) => sum + item.price * item.qty, 0)

  logger.info('creating order', { userId, total, items: items.length })
  const order = await db.orders.insert({
    userId,
    items,
    total,
    currency: 'CNY',
    status: 'pending',
    createdAt: Date.now()
  }, { timeout: 5000 })

  if (!order) throw new Error('创建订单失败')

  return order
}
`
}

/* ---------------- 草稿读取 ---------------- */

function readSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function savedText(data, key) {
  return typeof data[key] === 'string' ? data[key] : ''
}

function savedBool(data, key, fallback) {
  return typeof data[key] === 'boolean' ? data[key] : fallback
}

const saved = readSaved()
const defaultView =
  typeof window !== 'undefined' && window.innerWidth <= 760 ? 'unified' : 'split'
const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '')
const modKey = isMac ? '⌘' : 'Ctrl'

/* ---------------- 状态 ---------------- */

const leftName = ref(savedText(saved, 'leftName'))
const rightName = ref(savedText(saved, 'rightName'))
const leftText = ref(savedText(saved, 'leftText'))
const rightText = ref(savedText(saved, 'rightText'))
const mode = ref(leftText.value !== '' || rightText.value !== '' ? 'diff' : 'edit')
const view = ref(saved.view === 'split' || saved.view === 'unified' ? saved.view : defaultView)
const ignoreWhitespace = ref(savedBool(saved, 'ignoreWhitespace', false))
const ignoreCase = ref(savedBool(saved, 'ignoreCase', false))
const ignoreBlankLines = ref(savedBool(saved, 'ignoreBlankLines', false))
const syncScroll = ref(savedBool(saved, 'syncScroll', true))
const wrapLines = ref(savedBool(saved, 'wrapLines', true))
const collapseSame = ref(savedBool(saved, 'collapseSame', true))

const activeHunkIndex = ref(-1)
const expandedEqual = ref(new Set())
const dragSide = ref('')
const openMenu = ref('')
const dialog = ref('')

const undoStack = ref([])
const redoStack = ref([])
const localToast = ref({ show: false, text: '', kind: 'info', actionLabel: '', action: null })

const toolEl = ref(null)
const unifiedWrap = ref(null)
const leftBody = ref(null)
const rightBody = ref(null)
const unifiedBody = ref(null)
const leftGutter = ref(null)
const rightGutter = ref(null)
const leftHighlight = ref(null)
const rightHighlight = ref(null)
const leftArea = ref(null)
const rightArea = ref(null)
const leftFileInput = ref(null)
const rightFileInput = ref(null)

/* ---------------- 派生数据 ---------------- */

const leftLabel = computed(() => leftName.value.trim() || LEFT_FALLBACK)
const rightLabel = computed(() => rightName.value.trim() || RIGHT_FALLBACK)
const leftLineCount = computed(() => countLines(leftText.value))
const rightLineCount = computed(() => countLines(rightText.value))
const leftEol = computed(() => detectLineEndings(leftText.value))
const rightEol = computed(() => detectLineEndings(rightText.value))

const hasAnyText = computed(() => leftText.value !== '' || rightText.value !== '')
const hasAnything = computed(
  () =>
    hasAnyText.value ||
    leftName.value.trim() !== '' ||
    rightName.value.trim() !== ''
)
const rawIdentical = computed(() => leftText.value === rightText.value)

const options = computed(() => ({
  ignoreWhitespace: ignoreWhitespace.value,
  ignoreCase: ignoreCase.value,
  ignoreBlankLines: ignoreBlankLines.value
}))

const model = computed(() =>
  mode.value === 'diff' ? buildDiffModel(leftText.value, rightText.value, options.value) : EMPTY_MODEL
)

const activeHunk = computed(() => model.value.hunks[activeHunkIndex.value] || null)
const activeHunkId = computed(() => activeHunk.value?.id ?? null)
const canUndo = computed(() => undoStack.value.length > 0)
const canRedo = computed(() => redoStack.value.length > 0)

function eolLabel(info) {
  if (!info.hasNewline) return '无换行'
  if (info.style === 'MIXED') return '混合换行'
  return info.style
}

const leftMeta = computed(
  () =>
    `${leftLineCount.value} 行${
      leftText.value && leftEol.value.hasNewline ? ` · ${eolLabel(leftEol.value)}` : ''
    }`
)
const rightMeta = computed(
  () =>
    `${rightLineCount.value} 行${
      rightText.value && rightEol.value.hasNewline ? ` · ${eolLabel(rightEol.value)}` : ''
    }`
)

const lineEndingNote = computed(() => {
  if (!leftText.value || !rightText.value) return ''
  const l = leftEol.value
  const r = rightEol.value
  const styleDiff = l.hasNewline && r.hasNewline && l.style !== r.style
  const trailingDiff = l.trailingNewline !== r.trailingNewline
  if (styleDiff && trailingDiff) {
    return `换行符不同（左 ${eolLabel(l)} / 右 ${eolLabel(r)}），且文件末尾换行不同`
  }
  if (styleDiff) return `换行符不同：左 ${eolLabel(l)} / 右 ${eolLabel(r)}`
  if (trailingDiff) {
    return `文件末尾换行不同：左${l.trailingNewline ? '有' : '无'} / 右${
      r.trailingNewline ? '有' : '无'
    }`
  }
  return ''
})

const leftEditorLines = computed(() => {
  const normalized = leftText.value.replace(/\r\n?/g, '\n')
  return normalized === '' ? 1 : normalized.split('\n').length
})
const rightEditorLines = computed(() => {
  const normalized = rightText.value.replace(/\r\n?/g, '\n')
  return normalized === '' ? 1 : normalized.split('\n').length
})

const leftLanguage = computed(() => detectLanguage(leftName.value, leftText.value))
const rightLanguage = computed(() => detectLanguage(rightName.value, rightText.value))
const leftSyntax = computed(() =>
  highlightText(leftText.value, leftLanguage.value, { maxLength: DIFF_HIGHLIGHT_LIMIT })
)
const rightSyntax = computed(() =>
  highlightText(rightText.value, rightLanguage.value, { maxLength: DIFF_HIGHLIGHT_LIMIT })
)
const leftEditorRich = computed(
  () =>
    leftText.value !== '' &&
    leftText.value.length <= EDITOR_HIGHLIGHT_LIMIT &&
    Boolean(leftSyntax.value)
)
const rightEditorRich = computed(
  () =>
    rightText.value !== '' &&
    rightText.value.length <= EDITOR_HIGHLIGHT_LIMIT &&
    Boolean(rightSyntax.value)
)

function tokenClass(type) {
  return TOKEN_TYPES.has(type) ? `diff-tok--${type}` : ''
}

function mergeLineTokens(syntaxTokens, segments) {
  if (!syntaxTokens) return null
  if (!segments || !segments.length) {
    return syntaxTokens.map((tok) => ({
      text: tok.text,
      type: tok.type,
      changed: false,
      space: false
    }))
  }
  const out = []
  const push = (text, type, changed, space) => {
    if (!text) return
    const last = out[out.length - 1]
    if (last && last.type === type && last.changed === changed && last.space === space) {
      last.text += text
    } else {
      out.push({ text, type, changed, space })
    }
  }
  let si = 0
  let ti = 0
  let sPos = 0
  let tPos = 0
  while (si < segments.length && ti < syntaxTokens.length) {
    const seg = segments[si]
    const tok = syntaxTokens[ti]
    const sRemain = seg.text.length - sPos
    const tRemain = tok.text.length - tPos
    const take = Math.min(sRemain, tRemain)
    if (take > 0) {
      const changed = Boolean(seg.changed)
      push(
        seg.text.slice(sPos, sPos + take),
        tok.type,
        changed,
        changed && Boolean(seg.space)
      )
      sPos += take
      tPos += take
      if (sPos >= seg.text.length) {
        si += 1
        sPos = 0
      }
      if (tPos >= tok.text.length) {
        ti += 1
        tPos = 0
      }
    } else if (sRemain === 0) {
      si += 1
      sPos = 0
    } else if (tRemain === 0) {
      ti += 1
      tPos = 0
    } else {
      break
    }
  }
  for (; si < segments.length; si += 1) {
    const seg = segments[si]
    const rest = seg.text.slice(sPos)
    sPos = 0
    const changed = Boolean(seg.changed)
    push(rest, 'plain', changed, changed && Boolean(seg.space))
  }
  for (; ti < syntaxTokens.length; ti += 1) {
    const tok = syntaxTokens[ti]
    const rest = tok.text.slice(tPos)
    tPos = 0
    push(rest, tok.type, false, false)
  }
  return out
}

function lineTokens(syntax, lineNo, segments) {
  if (!syntax) return null
  if (lineNo === null || lineNo === undefined) return []
  const tokens = syntax.lines[lineNo - 1]
  if (!tokens) return null
  return mergeLineTokens(tokens, segments)
}

const dialogConfig = computed(() => {
  if (dialog.value === 'left-from-right') {
    return {
      title: '用右侧覆盖左侧',
      body: `左侧「${leftLabel.value}」的全部内容会被右侧「${rightLabel.value}」覆盖，包括被忽略规则隐藏的细微差异。覆盖后可在工具栏撤销。`,
      confirmText: '覆盖左侧'
    }
  }
  if (dialog.value === 'right-from-left') {
    return {
      title: '用左侧覆盖右侧',
      body: `右侧「${rightLabel.value}」的全部内容会被左侧「${leftLabel.value}」覆盖，包括被忽略规则隐藏的细微差异。覆盖后可在工具栏撤销。`,
      confirmText: '覆盖右侧'
    }
  }
  if (dialog.value === 'clear') {
    return {
      title: '清空两侧代码',
      body: '左右两侧的代码都会被清空，已设置的名称会保留。清空后可以立即撤销。',
      confirmText: '清空'
    }
  }
  return null
})

/* ---------------- 比对 / 折叠视图 ---------------- */

const displayRows = computed(() => {
  if (mode.value !== 'diff') return []
  const current = model.value
  const result = []
  for (const block of current.blocks) {
    const fold =
      block.kind === 'equal' &&
      collapseSame.value &&
      !current.identical &&
      block.rowCount > FOLD_THRESHOLD &&
      !expandedEqual.value.has(block.id)
    if (fold) {
      result.push({ kind: 'fold', key: `fold:${block.id}`, blockId: block.id, count: block.rowCount })
      continue
    }
    for (let i = block.startRow; i < block.startRow + block.rowCount; i += 1) {
      const row = current.rows[i]
      result.push({
        ...row,
        kind: 'row',
        key: `row:${row.index}`,
        leftTokens: lineTokens(leftSyntax.value, row.leftNo, row.leftSegments),
        rightTokens: lineTokens(rightSyntax.value, row.rightNo, row.rightSegments)
      })
    }
  }
  return result
})

const unifiedRows = computed(() => {
  if (mode.value !== 'diff') return []
  const result = []
  for (const item of displayRows.value) {
    if (item.kind === 'fold') {
      result.push(item)
      continue
    }
    if (item.type === 'equal') {
      result.push({
        kind: 'line',
        key: `u-e-${item.index}`,
        tone: 'equal',
        leftNo: item.leftNo,
        rightNo: item.rightNo,
        mark: '',
        text: item.leftText,
        segments: null,
        tokens: item.leftTokens || item.rightTokens || null,
        side: 'left',
        hunkId: null
      })
      continue
    }
    if (item.hunkStart) {
      result.push({
        kind: 'hunk',
        key: `u-h-${item.hunk.id}`,
        hunk: item.hunk
      })
    }
    const hunkId = item.hunk ? item.hunk.id : null
    if (item.type === 'delete' || item.type === 'change') {
      result.push({
        kind: 'line',
        key: `u-${item.index}-l`,
        tone: 'del',
        leftNo: item.leftNo,
        rightNo: null,
        mark: '−',
        text: item.leftText,
        segments: item.leftSegments,
        tokens: item.leftTokens,
        side: 'left',
        hunkId
      })
    }
    if (item.type === 'insert' || item.type === 'change') {
      result.push({
        kind: 'line',
        key: `u-${item.index}-r`,
        tone: 'ins',
        leftNo: null,
        rightNo: item.rightNo,
        mark: '+',
        text: item.rightText,
        segments: item.rightSegments,
        tokens: item.rightTokens,
        side: 'right',
        hunkId
      })
    }
  }
  return result
})

function leftRowClasses(row) {
  return {
    'is-del': row.type === 'delete' || row.type === 'change',
    'is-placeholder': row.leftNo === null,
    'is-hunk-start': row.hunkStart,
    'is-active-hunk': Boolean(row.hunk && row.hunk.id === activeHunkId.value)
  }
}

function rightRowClasses(row) {
  return {
    'is-ins': row.type === 'insert' || row.type === 'change',
    'is-placeholder': row.rightNo === null,
    'is-hunk-start': row.hunkStart,
    'is-active-hunk': Boolean(row.hunk && row.hunk.id === activeHunkId.value)
  }
}

function leftMark(row) {
  if (row.leftNo === null) return ''
  return row.type === 'delete' || row.type === 'change' ? '−' : ''
}

function rightMark(row) {
  if (row.rightNo === null) return ''
  return row.type === 'insert' || row.type === 'change' ? '+' : ''
}

function rangeText(from, count) {
  return count === 1 ? `${from}` : `${from},${count}`
}

function hunkRange(hunk) {
  return `@@ -${rangeText(hunk.leftFrom, hunk.leftCount)} +${rangeText(
    hunk.rightFrom,
    hunk.rightCount
  )} @@`
}

function hunkKindText(hunk) {
  if (hunk.type === 'insert') return '新增'
  if (hunk.type === 'delete') return '删除'
  return '修改'
}

function hunkSummary(hunk) {
  if (hunk.type === 'insert') return `右侧新增 ${hunk.rightCount} 行`
  if (hunk.type === 'delete') return `右侧删去 ${hunk.leftCount} 行`
  return `左 ${hunk.leftCount} 行 → 右 ${hunk.rightCount} 行`
}

function leftActionTitle(hunk) {
  if (hunk.type === 'insert') return `把右侧「${rightLabel.value}」新增的 ${hunk.rightCount} 行插入到左侧`
  if (hunk.type === 'delete') return `右侧在此处没有内容，采用后会删除左侧这 ${hunk.leftCount} 行`
  return `用右侧「${rightLabel.value}」的 ${hunk.rightCount} 行替换左侧这 ${hunk.leftCount} 行`
}

function rightActionTitle(hunk) {
  if (hunk.type === 'insert') return `左侧在此处没有内容，采用后会删除右侧这 ${hunk.rightCount} 行`
  if (hunk.type === 'delete') return `把左侧「${leftLabel.value}」的这 ${hunk.leftCount} 行插入到右侧`
  return `用左侧「${leftLabel.value}」的 ${hunk.leftCount} 行替换右侧这 ${hunk.rightCount} 行`
}

/* ---------------- 提示条 ---------------- */

let toastTimer = 0

function showLocalToast(text, kind = 'info', action = null) {
  clearTimeout(toastTimer)
  localToast.value = {
    show: true,
    text,
    kind,
    actionLabel: action?.label || '',
    action: action?.run || null
  }
  toastTimer = setTimeout(() => {
    localToast.value.show = false
  }, action ? 6000 : 3200)
}

function hideLocalToast() {
  clearTimeout(toastTimer)
  if (localToast.value.show) localToast.value.show = false
}

function runToastAction() {
  const run = localToast.value.action
  hideLocalToast()
  run?.()
}

function undoActionForTop() {
  const top = undoStack.value[undoStack.value.length - 1]
  if (!top) return null
  return {
    label: '撤销',
    run: () => {
      if (undoStack.value[undoStack.value.length - 1]?.id === top.id) undo()
    }
  }
}

/* ---------------- 撤销 / 重做 ---------------- */

let historySeq = 0

function makeSnapshot(label, withNames) {
  historySeq += 1
  return {
    id: historySeq,
    label,
    withNames,
    leftText: leftText.value,
    rightText: rightText.value,
    leftName: leftName.value,
    rightName: rightName.value
  }
}

function pushHistory(label, { withNames = false } = {}) {
  undoStack.value.push(makeSnapshot(label, withNames))
  if (undoStack.value.length > MAX_HISTORY) undoStack.value.shift()
  redoStack.value = []
  return undoStack.value[undoStack.value.length - 1].id
}

function applySnapshot(entry) {
  leftText.value = entry.leftText
  rightText.value = entry.rightText
  if (entry.withNames) {
    leftName.value = entry.leftName
    rightName.value = entry.rightName
  }
}

function afterRestore() {
  expandedEqual.value = new Set()
  if (!hasAnyText.value) {
    mode.value = 'edit'
    activeHunkIndex.value = -1
    return
  }
  if (mode.value !== 'diff') return
  nextTick(() => {
    const total = model.value.hunks.length
    if (!total) {
      activeHunkIndex.value = -1
    } else {
      const index = activeHunkIndex.value < 0 ? 0 : Math.min(activeHunkIndex.value, total - 1)
      activeHunkIndex.value = index
      scrollToActive('auto')
    }
    syncRowHeights()
  })
}

function undo() {
  const entry = undoStack.value.pop()
  if (!entry) return
  redoStack.value.push(makeSnapshot(entry.label, entry.withNames))
  applySnapshot(entry)
  afterRestore()
  showLocalToast(`已撤销：${entry.label}`)
}

function redo() {
  const entry = redoStack.value.pop()
  if (!entry) return
  undoStack.value.push(makeSnapshot(entry.label, entry.withNames))
  applySnapshot(entry)
  afterRestore()
  showLocalToast(`已重做：${entry.label}`)
}

function onManualInput() {
  undoStack.value = []
  redoStack.value = []
  hideLocalToast()
}

/* ---------------- 模式切换 ---------------- */

function resetExpanded() {
  expandedEqual.value = new Set()
}

function clampActiveHunk() {
  if (mode.value !== 'diff') {
    activeHunkIndex.value = -1
    return
  }
  const total = model.value.hunks.length
  if (!total) {
    activeHunkIndex.value = -1
    return
  }
  if (activeHunkIndex.value < 0) activeHunkIndex.value = 0
  else if (activeHunkIndex.value >= total) activeHunkIndex.value = total - 1
}

function startCompare() {
  if (!hasAnyText.value) return
  openMenu.value = ''
  resetExpanded()
  mode.value = 'diff'
  activeHunkIndex.value = model.value.hunks.length ? 0 : -1
  nextTick(() => {
    syncRowHeights()
    if (activeHunk.value) scrollToActive('auto')
  })
}

function editText() {
  openMenu.value = ''
  mode.value = 'edit'
  activeHunkIndex.value = -1
  nextTick(syncEditorGutters)
}

/* ---------------- 差异导航 ---------------- */

function scrollToActive(behavior = 'smooth') {
  const hunk = activeHunk.value
  if (!hunk || mode.value !== 'diff') return
  const reduce =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const animate = reduce ? 'auto' : behavior
  nextTick(() => {
    if (view.value === 'split') {
      for (const body of [leftBody.value, rightBody.value]) {
        if (!body) continue
        const row = body.querySelector(`[data-hunk-id="${hunk.id}"]`)
        if (!row) continue
        const top = Math.max(0, row.offsetTop - Math.min(84, body.clientHeight * 0.2))
        body.scrollTo({ top, behavior: animate })
      }
    } else {
      const body = unifiedBody.value
      const head = body?.querySelector(`[data-uni-hunk="${hunk.id}"]`)
      if (body && head) {
        body.scrollTo({ top: Math.max(0, head.offsetTop - 12), behavior: animate })
      }
    }
  })
}

function goHunk(step) {
  const total = model.value.hunks.length
  if (!total) return
  const current = activeHunkIndex.value < 0 ? 0 : activeHunkIndex.value
  activeHunkIndex.value = (current + step + total) % total
  scrollToActive('smooth')
}

function expandBlock(blockId) {
  const next = new Set(expandedEqual.value)
  next.add(blockId)
  expandedEqual.value = next
}

/* ---------------- 双向替换 ---------------- */

function adoptMessage(hunk, direction) {
  if (direction === 'right-to-left') {
    if (hunk.type === 'insert') return '已把右侧内容插入左侧'
    if (hunk.type === 'delete') return '已删除左侧对应的差异行'
    return '已用右侧内容替换左侧'
  }
  if (hunk.type === 'insert') return '已删除右侧对应的差异行'
  if (hunk.type === 'delete') return '已把左侧内容插入右侧'
  return '已用左侧内容替换右侧'
}

function adoptHunk(hunk, direction) {
  if (!hunk || mode.value !== 'diff') return
  const current = model.value
  const live = current.hunks.find((entry) => entry.id === hunk.id) || hunk
  const index = current.hunks.findIndex((entry) => entry.id === live.id)
  const targetIsLeft = direction === 'right-to-left'
  const message = adoptMessage(live, direction)
  pushHistory(targetIsLeft ? '采用右侧内容' : '采用左侧内容')
  if (targetIsLeft) leftText.value = applyHunk(leftText.value, rightText.value, live, direction)
  else rightText.value = applyHunk(leftText.value, rightText.value, live, direction)
  openMenu.value = ''
  nextTick(() => {
    if (mode.value !== 'diff') return
    const remaining = model.value.hunks.length
    if (remaining > 0) {
      activeHunkIndex.value = Math.min(index < 0 ? 0 : index, remaining - 1)
      scrollToActive('smooth')
      showLocalToast(`${message} · 可撤销`, 'success')
    } else {
      activeHunkIndex.value = -1
      const sameRaw = leftText.value === rightText.value
      showLocalToast(sameRaw ? '替换完成，两侧内容现已一致' : '替换完成，行内容现已一致', 'success')
    }
    syncRowHeights()
  })
}

function adoptRight(hunk) {
  adoptHunk(hunk, 'right-to-left')
}

function adoptLeft(hunk) {
  adoptHunk(hunk, 'left-to-right')
}

function toggleMenu(name) {
  openMenu.value = openMenu.value === name ? '' : name
}

function askReplace(direction) {
  openMenu.value = ''
  if (rawIdentical.value) return
  dialog.value = direction
}

function runDialogAction() {
  const action = dialog.value
  dialog.value = ''
  if (action === 'left-from-right') {
    if (rawIdentical.value) return
    pushHistory('用右侧覆盖左侧')
    leftText.value = rightText.value
    resetExpanded()
    activeHunkIndex.value = -1
    nextTick(() => {
      syncRowHeights()
      showLocalToast('已用右侧整份覆盖左侧 · 可撤销', 'success')
    })
  } else if (action === 'right-from-left') {
    if (rawIdentical.value) return
    pushHistory('用左侧覆盖右侧')
    rightText.value = leftText.value
    resetExpanded()
    activeHunkIndex.value = -1
    nextTick(() => {
      syncRowHeights()
      showLocalToast('已用左侧整份覆盖右侧 · 可撤销', 'success')
    })
  } else if (action === 'clear') {
    if (!hasAnyText.value) return
    pushHistory('清空两侧内容')
    leftText.value = ''
    rightText.value = ''
    mode.value = 'edit'
    activeHunkIndex.value = -1
    resetExpanded()
    nextTick(() => {
      showLocalToast('已清空两侧代码，名称已保留', 'info', undoActionForTop())
    })
  }
}

/* ---------------- 交换 / 示例 / 单侧操作 ---------------- */

function swapSides() {
  if (!hasAnything.value) return
  pushHistory('交换左右两侧', { withNames: true })
  const nextLeftName = rightName.value
  const nextRightName = leftName.value
  const nextLeftText = rightText.value
  const nextRightText = leftText.value
  leftName.value = nextLeftName
  rightName.value = nextRightName
  leftText.value = nextLeftText
  rightText.value = nextRightText
  openMenu.value = ''
  resetExpanded()
  if (mode.value === 'diff') {
    nextTick(() => {
      clampActiveHunk()
      if (activeHunk.value) scrollToActive('smooth')
      syncRowHeights()
      showLocalToast('已交换左右两侧 · 可撤销', 'success')
    })
  } else {
    nextTick(() => {
      syncEditorGutters()
      showLocalToast('已交换左右两侧', 'success', undoActionForTop())
    })
  }
}

function loadSample() {
  openMenu.value = ''
  pushHistory('载入示例代码', { withNames: true })
  leftName.value = SAMPLE.leftName
  rightName.value = SAMPLE.rightName
  leftText.value = SAMPLE.leftText
  rightText.value = SAMPLE.rightText
  resetExpanded()
  mode.value = 'diff'
  activeHunkIndex.value = model.value.hunks.length ? 0 : -1
  nextTick(() => {
    syncRowHeights()
    if (activeHunk.value) scrollToActive('auto')
    showLocalToast('示例已载入，可以逐处尝试双向替换', 'success')
  })
}

function clearSide(side) {
  const isLeft = side === 'left'
  const value = isLeft ? leftText.value : rightText.value
  if (!value) return
  const sideLabel = isLeft ? '左侧' : '右侧'
  pushHistory(`清空${sideLabel}代码`)
  if (isLeft) leftText.value = ''
  else rightText.value = ''
  openMenu.value = ''
  resetExpanded()
  if (mode.value === 'diff' && !hasAnyText.value) mode.value = 'edit'
  nextTick(() => {
    if (mode.value === 'diff') {
      clampActiveHunk()
      syncRowHeights()
    }
  })
  showLocalToast(`已清空${sideLabel}代码`, 'info', undoActionForTop())
}

/* ---------------- 剪贴板 / 下载 ---------------- */

async function writeClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 非安全上下文或权限被拒绝时走兜底 */
  }
  try {
    const helper = document.createElement('textarea')
    helper.value = text
    helper.setAttribute('readonly', '')
    helper.style.position = 'fixed'
    helper.style.top = '-9999px'
    helper.style.opacity = '0'
    document.body.appendChild(helper)
    helper.select()
    const ok = document.execCommand('copy')
    helper.remove()
    return ok
  } catch {
    return false
  }
}

async function copySide(side) {
  const isLeft = side === 'left'
  const text = isLeft ? leftText.value : rightText.value
  const label = isLeft ? leftLabel.value : rightLabel.value
  if (!text) return
  const ok = await writeClipboard(text)
  showLocalToast(
    ok ? `已复制「${label}」的代码` : '复制失败，请手动选择代码后复制',
    ok ? 'success' : 'error'
  )
}

async function copyPatch() {
  openMenu.value = ''
  const patch = buildUnifiedPatch(leftText.value, rightText.value, {
    leftName: leftLabel.value,
    rightName: rightLabel.value
  })
  if (!patch) {
    showLocalToast('两侧没有可生成补丁的行级差异', 'error')
    return
  }
  const ok = await writeClipboard(patch)
  showLocalToast(ok ? '已复制统一补丁' : '复制失败，请改用下载补丁', ok ? 'success' : 'error')
}

function sanitizeFileName(name, fallback) {
  let value = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!value) return fallback
  if (!/\.[A-Za-z0-9]{1,10}$/.test(value)) value += '.txt'
  return value.slice(0, 80)
}

function stripExtension(name) {
  const stripped = name.replace(/\.[^.]+$/, '')
  return stripped || name
}

function downloadText(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function downloadSide(side) {
  openMenu.value = ''
  const isLeft = side === 'left'
  const text = isLeft ? leftText.value : rightText.value
  const label = isLeft ? leftLabel.value : rightLabel.value
  if (!text) {
    showLocalToast(`${isLeft ? '左侧' : '右侧'}为空，没有可下载的内容`, 'error')
    return
  }
  const filename = sanitizeFileName(
    isLeft ? leftName.value : rightName.value,
    isLeft ? 'left.txt' : 'right.txt'
  )
  downloadText(filename, text)
  showLocalToast(`已开始下载「${label}」`, 'success')
}

function downloadPatch() {
  openMenu.value = ''
  const patch = buildUnifiedPatch(leftText.value, rightText.value, {
    leftName: leftLabel.value,
    rightName: rightLabel.value
  })
  if (!patch) {
    showLocalToast('两侧没有可导出的行级差异（仅换行符差异时不会生成补丁）', 'error')
    return
  }
  const leftBase = stripExtension(
    sanitizeFileName(leftName.value, 'left.txt')
  )
  const rightBase = stripExtension(
    sanitizeFileName(rightName.value, 'right.txt')
  )
  const filename = `${leftBase}-vs-${rightBase}.patch`.slice(0, 120)
  downloadText(filename, patch)
  showLocalToast(`已导出补丁「${filename}」`, 'success')
}

/* ---------------- 文件载入 ---------------- */

async function decodeFile(file) {
  const buffer = await file.arrayBuffer()
  const bytes = new Uint8Array(buffer)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16 LE' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16 BE' }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' }
  } catch {
    /* 继续尝试中文环境常见的 GB18030 */
  }
  try {
    return { text: new TextDecoder('gb18030', { fatal: true }).decode(bytes), encoding: 'GB18030' }
  } catch {
    return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'UTF-8' }
  }
}

async function loadFileInto(side, file) {
  if (!file) return false
  const fileLabel = String(file.name || '未命名文件')
  if (file.size > MAX_FILE_BYTES) {
    showLocalToast(`「${fileLabel}」超过 5 MB，暂不支持直接载入`, 'error')
    return false
  }
  let decoded
  try {
    decoded = await decodeFile(file)
  } catch {
    showLocalToast(`无法读取「${fileLabel}」`, 'error')
    return false
  }
  if (decoded.text.includes('\u0000')) {
    showLocalToast(`「${fileLabel}」看起来是二进制文件，无法按文本比对`, 'error')
    return false
  }

  const isLeft = side === 'left'
  const sideLabel = isLeft ? '左侧' : '右侧'
  pushHistory(`载入${sideLabel}文件「${fileLabel}」`, { withNames: true })
  const nextName = fileLabel.slice(0, 60)
  if (isLeft) {
    leftText.value = decoded.text
    leftName.value = nextName
  } else {
    rightText.value = decoded.text
    rightName.value = nextName
  }
  openMenu.value = ''
  resetExpanded()
  if (mode.value === 'diff') {
    nextTick(() => {
      clampActiveHunk()
      syncRowHeights()
      if (activeHunk.value) scrollToActive('auto')
    })
  } else {
    nextTick(syncEditorGutters)
  }
  const encNote = decoded.encoding === 'UTF-8' ? '' : `（${decoded.encoding}）`
  showLocalToast(
    `已把「${fileLabel}」载入${sideLabel}${encNote}`,
    'success',
    mode.value === 'edit' ? undoActionForTop() : null
  )
  return true
}

async function loadFiles(files, primarySide) {
  const list = Array.from(files || []).filter(Boolean)
  if (!list.length) return
  if (list.length === 1) {
    await loadFileInto(primarySide, list[0])
    return
  }
  const otherSide = primarySide === 'left' ? 'right' : 'left'
  await loadFileInto(primarySide, list[0])
  await loadFileInto(otherSide, list[1])
}

function pickFile(side) {
  const input = side === 'left' ? leftFileInput.value : rightFileInput.value
  input?.click()
}

function onFileChange(event, side) {
  const file = event.target?.files?.[0]
  if (event.target) event.target.value = ''
  if (file) loadFiles([file], side)
}

function hasFiles(event) {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes('Files')
}

function onPaneDragOver(event, side) {
  if (!hasFiles(event)) return
  dragSide.value = side
}

function onPaneDragLeave(event) {
  const current = event.currentTarget
  if (current && event.relatedTarget && current.contains(event.relatedTarget)) return
  dragSide.value = ''
}

function onPaneDrop(event, side) {
  dragSide.value = ''
  loadFiles(event.dataTransfer?.files, side)
}

function onUnifiedDragOver(event) {
  if (!hasFiles(event)) return
  const rect = unifiedWrap.value?.getBoundingClientRect()
  if (!rect) return
  dragSide.value = event.clientX < rect.left + rect.width / 2 ? 'left' : 'right'
}

function onUnifiedDragLeave(event) {
  const current = event.currentTarget
  if (current && event.relatedTarget && current.contains(event.relatedTarget)) return
  dragSide.value = ''
}

function onUnifiedDrop(event) {
  const side = dragSide.value === 'right' ? 'right' : 'left'
  dragSide.value = ''
  loadFiles(event.dataTransfer?.files, side)
}

function onRootDrop(event) {
  const files = Array.from(event.dataTransfer?.files || [])
  dragSide.value = ''
  if (!files.length) return
  if (files.length >= 2) {
    loadFiles(files.slice(0, 2), 'left')
    return
  }
  const target = !leftText.value ? 'left' : !rightText.value ? 'right' : ''
  if (target) {
    loadFileInto(target, files[0])
  } else {
    showLocalToast('请把文件拖到左侧或右侧的代码区域', 'error')
  }
}

/* ---------------- 滚动同步 ---------------- */

const SCROLL_EPSILON = 1.5
const pendingScroll = { left: null, right: null }

function ratioSync(value, sourceRange, targetRange) {
  if (sourceRange <= 0 || targetRange <= 0) return 0
  const mapped = (value / sourceRange) * targetRange
  return Math.min(targetRange, Math.max(0, mapped))
}

function consumePendingScroll(side, el) {
  const pending = pendingScroll[side]
  if (!pending) return false
  pendingScroll[side] = null
  return (
    Math.abs(el.scrollTop - pending.top) <= SCROLL_EPSILON &&
    Math.abs(el.scrollLeft - pending.left) <= SCROLL_EPSILON
  )
}

function applyScrollSync(source, target, targetSide) {
  const sourceTopRange = Math.max(0, source.scrollHeight - source.clientHeight)
  const sourceLeftRange = Math.max(0, source.scrollWidth - source.clientWidth)
  const targetTopRange = Math.max(0, target.scrollHeight - target.clientHeight)
  const targetLeftRange = Math.max(0, target.scrollWidth - target.clientWidth)
  const top = ratioSync(source.scrollTop, sourceTopRange, targetTopRange)
  const left = ratioSync(source.scrollLeft, sourceLeftRange, targetLeftRange)
  pendingScroll[targetSide] = { top, left }
  target.scrollTop = top
  target.scrollLeft = left
}

function clearPendingScroll() {
  pendingScroll.left = null
  pendingScroll.right = null
}

/* ---------------- 编辑器交互 ---------------- */

function syncEditorDecor(side) {
  const area = side === 'left' ? leftArea.value : rightArea.value
  const gutter = side === 'left' ? leftGutter.value : rightGutter.value
  const highlight = side === 'left' ? leftHighlight.value : rightHighlight.value
  if (!area) return
  if (gutter) gutter.scrollTop = area.scrollTop
  if (highlight) {
    const width = `${area.clientWidth}px`
    const height = `${area.clientHeight}px`
    if (highlight.style.width !== width) highlight.style.width = width
    if (highlight.style.height !== height) highlight.style.height = height
    highlight.scrollTop = area.scrollTop
    highlight.scrollLeft = area.scrollLeft
  }
}

function syncEditorScroll(side) {
  syncEditorDecor(side)
  if (!syncScroll.value || mode.value !== 'edit') return
  const source = side === 'left' ? leftArea.value : rightArea.value
  const otherSide = side === 'left' ? 'right' : 'left'
  const target = otherSide === 'left' ? leftArea.value : rightArea.value
  if (!source || !target) return
  if (consumePendingScroll(side, source)) return
  applyScrollSync(source, target, otherSide)
  syncEditorDecor(otherSide)
}

function syncEditorGutters() {
  syncEditorDecor('left')
  syncEditorDecor('right')
}

function alignEditors() {
  const left = leftArea.value
  const right = rightArea.value
  if (!left || !right) return
  clearPendingScroll()
  applyScrollSync(left, right, 'right')
  syncEditorGutters()
}

function setAreaValue(el, value, selectionStart, selectionEnd) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (setter) setter.call(el, value)
  else el.value = value
  el.setSelectionRange(selectionStart, selectionEnd)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function handleTab(event) {
  const el = event.target
  if (!(el instanceof HTMLTextAreaElement)) return
  const value = el.value
  const start = el.selectionStart
  const end = el.selectionEnd
  const hasSelection = start !== end
  const multiLine = hasSelection && value.slice(start, end).includes('\n')

  if (!event.shiftKey && !multiLine) {
    if (typeof document.execCommand === 'function') {
      const before = el.value
      const ok = document.execCommand('insertText', false, '  ')
      if (ok && el.value !== before) return
    }
    const next = value.slice(0, start) + '  ' + value.slice(end)
    setAreaValue(el, next, start + 2, start + 2)
    return
  }

  const blockStart = value.lastIndexOf('\n', start - 1) + 1
  let blockEnd = multiLine && value[end - 1] === '\n' ? end - 1 : end
  const nextLineBreak = value.indexOf('\n', blockEnd)
  if (nextLineBreak !== -1) blockEnd = nextLineBreak
  const block = value.slice(blockStart, blockEnd)
  const lines = block.split('\n')
  const changedLines = event.shiftKey
    ? lines.map((line) => line.replace(/^( {1,2}|\t)/, ''))
    : lines.map((line) => `  ${line}`)
  const changed = changedLines.join('\n')
  if (changed === block) return

  const next = value.slice(0, blockStart) + changed + value.slice(blockEnd)
  let selStart
  let selEnd
  if (hasSelection && multiLine) {
    selStart = blockStart
    selEnd = blockStart + changed.length
  } else if (!hasSelection) {
    const removed = block.length - changed.length
    selStart = Math.max(blockStart, start - Math.max(0, removed))
    selEnd = selStart
  } else {
    selStart = blockStart
    selEnd = blockStart + changed.length
  }
  setAreaValue(el, next, selStart, selEnd)
}

function onEditorKeydown(event) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    startCompare()
    return
  }
  if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    handleTab(event)
  }
}

/* ---------------- 分栏行高对齐 / 同步滚动 ---------------- */

let resizeObserver = null
let observedBody = null
let editorResizeObserver = null
let observedAreas = []

function observeEditorAreas() {
  if (!editorResizeObserver && typeof ResizeObserver !== 'undefined') {
    editorResizeObserver = new ResizeObserver(() => syncEditorGutters())
  }
  if (!editorResizeObserver) return
  for (const el of observedAreas) editorResizeObserver.unobserve(el)
  observedAreas = [leftArea.value, rightArea.value].filter(Boolean)
  for (const el of observedAreas) editorResizeObserver.observe(el)
}

function ensureResizeObserver() {
  if (!resizeObserver && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => syncRowHeights())
  }
}

function observeBody(el) {
  ensureResizeObserver()
  if (!resizeObserver) return
  if (observedBody === el) return
  if (observedBody) resizeObserver.unobserve(observedBody)
  observedBody = el
  if (el) resizeObserver.observe(el)
}

function syncRowHeights() {
  if (mode.value !== 'diff' || view.value !== 'split') return
  const lBody = leftBody.value
  const rBody = rightBody.value
  if (!lBody || !rBody) return
  const lRows = lBody.querySelectorAll('.diff-row')
  const rRows = rBody.querySelectorAll('.diff-row')
  const count = Math.min(lRows.length, rRows.length)
  if (!count) return
  const heights = new Array(count)
  for (let i = 0; i < count; i += 1) {
    lRows[i].style.minHeight = ''
    rRows[i].style.minHeight = ''
  }
  for (let i = 0; i < count; i += 1) {
    heights[i] = Math.max(lRows[i].offsetHeight, rRows[i].offsetHeight)
  }
  for (let i = 0; i < count; i += 1) {
    const px = `${heights[i]}px`
    lRows[i].style.minHeight = px
    rRows[i].style.minHeight = px
  }
}

function handleScroll(side) {
  if (mode.value !== 'diff' || view.value !== 'split' || !syncScroll.value) return
  const source = side === 'left' ? leftBody.value : rightBody.value
  const otherSide = side === 'left' ? 'right' : 'left'
  const target = otherSide === 'left' ? leftBody.value : rightBody.value
  if (!source || !target) return
  if (consumePendingScroll(side, source)) return
  applyScrollSync(source, target, otherSide)
}

function alignSplitScroll() {
  if (mode.value !== 'diff' || view.value !== 'split') return
  const left = leftBody.value
  const right = rightBody.value
  if (!left || !right) return
  clearPendingScroll()
  applyScrollSync(left, right, 'right')
}

/* ---------------- 草稿保存 ---------------- */

let saveTimer = 0
let storageWarned = false

function saveState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        leftName: leftName.value,
        rightName: rightName.value,
        leftText: leftText.value,
        rightText: rightText.value,
        ignoreWhitespace: ignoreWhitespace.value,
        ignoreCase: ignoreCase.value,
        ignoreBlankLines: ignoreBlankLines.value,
        syncScroll: syncScroll.value,
        wrapLines: wrapLines.value,
        collapseSame: collapseSame.value,
        view: view.value
      })
    )
  } catch {
    if (!storageWarned) {
      storageWarned = true
      showLocalToast(
        '代码较大，草稿超出浏览器存储上限；当前比对不受影响，请及时下载保存',
        'error'
      )
    }
  }
}

/* ---------------- 全局事件 ---------------- */

function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function onDocumentPointerDown(event) {
  if (!openMenu.value) return
  if (event.target instanceof Element && event.target.closest('[data-menu-root]')) return
  openMenu.value = ''
}

function onGlobalKeydown(event) {
  if (event.key === 'Escape') {
    if (openMenu.value) {
      openMenu.value = ''
      return
    }
  }
  if (dialog.value) return

  const mod = event.ctrlKey || event.metaKey
  const key = String(event.key || '').toLowerCase()
  if (mod && (key === 'z' || key === 'y')) {
    const editable = isEditableTarget(event.target)
    const textArea = event.target instanceof HTMLTextAreaElement
    if (editable && (!textArea || mode.value === 'diff')) return
    if (key === 'y' || event.shiftKey) {
      if (!canRedo.value) return
      event.preventDefault()
      redo()
      return
    }
    if (!canUndo.value) return
    event.preventDefault()
    undo()
    return
  }
  if (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    mode.value === 'diff' &&
    model.value.hunks.length
  ) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      goHunk(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      goHunk(-1)
    }
  }
}

/* ---------------- 监听与生命周期 ---------------- */

watch(
  [
    leftName,
    rightName,
    leftText,
    rightText,
    ignoreWhitespace,
    ignoreCase,
    ignoreBlankLines,
    syncScroll,
    wrapLines,
    collapseSame,
    view
  ],
  () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(saveState, 300)
  }
)

watch([leftText, rightText, ignoreWhitespace, ignoreCase, ignoreBlankLines], () => {
  resetExpanded()
})

watch(
  model,
  (next) => {
    if (mode.value !== 'diff') return
    if (!next.hunks.length) {
      activeHunkIndex.value = -1
      return
    }
    if (activeHunkIndex.value < 0) activeHunkIndex.value = 0
    else if (activeHunkIndex.value >= next.hunks.length) {
      activeHunkIndex.value = next.hunks.length - 1
    }
  },
  { flush: 'post' }
)

watch(
  [displayRows, view, wrapLines, mode],
  () => {
    nextTick(() => {
      if (mode.value !== 'diff' || view.value !== 'split') return
      syncRowHeights()
      if (syncScroll.value) alignSplitScroll()
    })
  },
  { flush: 'post' }
)

watch(
  [leftText, rightText, leftSyntax, rightSyntax, mode],
  () => {
    if (mode.value !== 'edit') return
    nextTick(syncEditorGutters)
  },
  { flush: 'post' }
)

watch([view, collapseSame], async () => {
  if (mode.value !== 'diff') return
  await nextTick()
  syncRowHeights()
  if (syncScroll.value) alignSplitScroll()
  if (activeHunk.value) scrollToActive('auto')
})

watch(
  syncScroll,
  (on) => {
    clearPendingScroll()
    nextTick(() => {
      if (mode.value === 'diff' && view.value === 'split') {
        syncRowHeights()
        if (on) alignSplitScroll()
      } else if (mode.value === 'edit') {
        if (on) alignEditors()
        else syncEditorGutters()
      }
    })
  }
)

watch(leftBody, observeBody, { flush: 'post' })
watch([mode, leftArea, rightArea], observeEditorAreas, { flush: 'post' })

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onGlobalKeydown)
  observeBody(leftBody.value)
  observeEditorAreas()
  if (mode.value === 'diff') {
    if (model.value.hunks.length && activeHunkIndex.value < 0) activeHunkIndex.value = 0
    nextTick(() => {
      syncRowHeights()
      if (activeHunk.value) scrollToActive('auto')
      if (syncScroll.value) alignSplitScroll()
    })
  } else {
    nextTick(syncEditorGutters)
  }
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      if (mode.value === 'diff') {
        syncRowHeights()
        if (syncScroll.value) alignSplitScroll()
      } else {
        syncEditorGutters()
      }
    })
  }
})

onBeforeUnmount(() => {
  clearTimeout(saveTimer)
  clearTimeout(toastTimer)
  saveState()
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onGlobalKeydown)
  resizeObserver?.disconnect()
  resizeObserver = null
  editorResizeObserver?.disconnect()
  editorResizeObserver = null
})
</script>

<template>
  <section
    class="diff-tool"
    ref="toolEl"
    @dragenter.prevent
    @dragover.prevent
    @drop.prevent="onRootDrop"
  >
    <header class="diff-head">
      <div class="diff-head__copy">
        <span class="eyebrow">Text &amp; Code Diff</span>
        <h1 class="diff-head__title">文本代码比对</h1>
        <p class="diff-head__lede">
          逐行对齐两份代码，行内精确到每个词与字符；每一处差异都可以向左或向右采用，整份覆盖同样支持撤销。粘贴、拖入文件或导出统一补丁，全部在浏览器本地完成。
        </p>
      </div>
      <div class="diff-head__trust">
        <UiIcon name="shield" :size="15" />
        <span><b>本地比对</b> · 代码不会上传服务器</span>
      </div>
    </header>

    <div class="diff-shell">
      <!-- 主命令栏 -->
      <div class="diff-command">
        <div class="diff-command__status">
          <template v-if="mode === 'edit'">
            <span class="diff-mode-pill">编辑代码</span>
            <span class="diff-command__hint">粘贴代码或拖入文件，然后开始比对</span>
          </template>
          <template v-else>
            <template v-if="model.identical">
              <span class="diff-stat-main is-clean">
                <UiIcon name="check" :size="15" />
                {{ rawIdentical ? '两侧代码完全一致' : '按当前规则比对，两侧内容一致' }}
              </span>
              <span class="diff-count diff-count--same">共 {{ model.unchanged }} 行</span>
            </template>
            <template v-else>
              <span class="diff-stat-main">
                <i aria-hidden="true" />
                {{ model.hunks.length }} 处差异
              </span>
              <span class="diff-count diff-count--ins" title="右侧相对左侧新增或改写的行数">
                +{{ model.rightChanged }}
              </span>
              <span class="diff-count diff-count--del" title="左侧相对右侧多出或被改写的行数">
                −{{ model.leftChanged }}
              </span>
              <span class="diff-count diff-count--same">{{ model.unchanged }} 行相同</span>
            </template>
            <span v-if="lineEndingNote" class="diff-eol" :title="lineEndingNote">
              <UiIcon name="alert" :size="13" />
              <span class="diff-eol__text">{{ lineEndingNote }}</span>
            </span>
          </template>
        </div>

        <div class="diff-command__actions">
          <template v-if="mode === 'edit'">
            <button
              class="diff-btn"
              type="button"
              :disabled="!hasAnything"
              title="交换左右两侧的代码与名称"
              @click="swapSides"
            >
              <UiIcon name="swap" :size="15" />
              交换两侧
            </button>
            <button
              class="diff-btn"
              type="button"
              title="载入一段示例代码，演示各种差异与双向替换"
              @click="loadSample"
            >
              <UiIcon name="sample" :size="15" />
              填入示例
            </button>
            <button
              class="diff-btn"
              type="button"
              :disabled="!hasAnyText"
              @click="dialog = 'clear'"
            >
              <UiIcon name="trash" :size="15" />
              清空
            </button>
            <button
              class="btn btn-primary btn-sm diff-compare-btn"
              type="button"
              :disabled="!hasAnyText"
              :title="`开始比对（${modKey} + Enter）`"
              @click="startCompare"
            >
              <UiIcon name="compare" :size="15" />
              比对差异
              <kbd>{{ modKey }} ↵</kbd>
            </button>
          </template>

          <template v-else>
            <div v-if="model.hunks.length" class="diff-nav">
              <button
                class="diff-nav__btn"
                type="button"
                title="上一处差异（Alt + ↑）"
                aria-label="上一处差异"
                @click="goHunk(-1)"
              >
                <UiIcon name="arrowUp" :size="15" />
              </button>
              <span class="diff-nav__label" aria-live="polite">
                {{ activeHunkIndex >= 0 ? activeHunkIndex + 1 : 0 }} / {{ model.hunks.length }}
              </span>
              <button
                class="diff-nav__btn"
                type="button"
                title="下一处差异（Alt + ↓）"
                aria-label="下一处差异"
                @click="goHunk(1)"
              >
                <UiIcon name="arrowDown" :size="15" />
              </button>
            </div>

            <button
              class="diff-btn"
              type="button"
              :disabled="!hasAnything"
              title="交换左右两侧的代码与名称"
              @click="swapSides"
            >
              <UiIcon name="swap" :size="14" />
              交换
            </button>

            <div class="diff-command__group">
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!canUndo"
                :title="`撤销（${modKey} + Z）`"
                aria-label="撤销"
                @click="undo"
              >
                <UiIcon name="undo" :size="16" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!canRedo"
                :title="`重做（${modKey} + Shift + Z）`"
                aria-label="重做"
                @click="redo"
              >
                <UiIcon name="redo" :size="16" />
              </button>
            </div>

            <div class="diff-menu" data-menu-root>
              <button
                class="diff-btn diff-btn--line"
                type="button"
                :disabled="rawIdentical"
                :aria-expanded="openMenu === 'replace'"
                aria-haspopup="menu"
                title="用一侧的整份内容覆盖另一侧"
                @click="toggleMenu('replace')"
              >
                整份替换
                <UiIcon name="chevron" :size="13" />
              </button>
              <div v-if="openMenu === 'replace'" class="diff-menu__pop" role="menu" aria-label="整份替换">
                <button
                  class="diff-menu__item"
                  type="button"
                  role="menuitem"
                  @click="askReplace('left-from-right')"
                >
                  <UiIcon name="arrowLeft" :size="15" />
                  用右侧覆盖左侧
                </button>
                <button
                  class="diff-menu__item"
                  type="button"
                  role="menuitem"
                  @click="askReplace('right-from-left')"
                >
                  <UiIcon name="arrowRight" :size="15" />
                  用左侧覆盖右侧
                </button>
              </div>
            </div>

            <div class="diff-menu" data-menu-root>
              <button
                class="diff-btn diff-btn--line"
                type="button"
                :aria-expanded="openMenu === 'export'"
                aria-haspopup="menu"
                @click="toggleMenu('export')"
              >
                <UiIcon name="download" :size="14" />
                导出
                <UiIcon name="chevron" :size="13" />
              </button>
              <div v-if="openMenu === 'export'" class="diff-menu__pop" role="menu" aria-label="导出与复制">
                <div class="diff-menu__head">下载</div>
                <button
                  class="diff-menu__item"
                  type="button"
                  role="menuitem"
                  :disabled="!leftText"
                  @click="downloadSide('left')"
                >
                  <UiIcon name="download" :size="15" />
                  下载左侧代码
                </button>
                <button
                  class="diff-menu__item"
                  type="button"
                  role="menuitem"
                  :disabled="!rightText"
                  @click="downloadSide('right')"
                >
                  <UiIcon name="download" :size="15" />
                  下载右侧代码
                </button>
                <button
                  class="diff-menu__item"
                  type="button"
                  role="menuitem"
                  :disabled="rawIdentical || !hasAnyText"
                  @click="downloadPatch"
                >
                  <UiIcon name="compare" :size="15" />
                  导出统一补丁 (.patch)
                </button>
                <div class="diff-menu__sep" />
                <button
                  class="diff-menu__item"
                  type="button"
                  role="menuitem"
                  :disabled="rawIdentical || !hasAnyText"
                  @click="copyPatch"
                >
                  <UiIcon name="copy" :size="15" />
                  复制统一补丁
                </button>
              </div>
            </div>

            <button class="btn btn-secondary btn-sm diff-edit-btn" type="button" @click="editText">
              <UiIcon name="edit" :size="14" />
              编辑代码
            </button>
          </template>
        </div>
      </div>

      <!-- 规则与视图选项 -->
      <div class="diff-options">
        <div class="diff-options__group">
          <span class="diff-options__label">比对规则</span>
          <button
            class="diff-pill"
            :class="{ 'is-on': ignoreWhitespace }"
            type="button"
            :aria-pressed="ignoreWhitespace"
            title="忽略缩进、行首尾空白以及连续空格的差异"
            @click="ignoreWhitespace = !ignoreWhitespace"
          >
            忽略空白
          </button>
          <button
            class="diff-pill"
            :class="{ 'is-on': ignoreCase }"
            type="button"
            :aria-pressed="ignoreCase"
            title="忽略英文字母大小写差异"
            @click="ignoreCase = !ignoreCase"
          >
            忽略大小写
          </button>
          <button
            class="diff-pill"
            :class="{ 'is-on': ignoreBlankLines }"
            type="button"
            :aria-pressed="ignoreBlankLines"
            title="不把空行（含仅含空白的行）计为差异"
            @click="ignoreBlankLines = !ignoreBlankLines"
          >
            忽略空行
          </button>
        </div>

        <div v-if="mode === 'diff'" class="diff-options__group diff-options__group--end">
          <div class="diff-segment" role="group" aria-label="比对视图">
            <button
              type="button"
              :class="{ 'is-active': view === 'split' }"
              :aria-pressed="view === 'split'"
              title="左右分栏并排查看差异"
              @click="view = 'split'"
            >
              <UiIcon name="columns" :size="13" />
              分栏
            </button>
            <button
              type="button"
              :class="{ 'is-active': view === 'unified' }"
              :aria-pressed="view === 'unified'"
              title="在单栏中依次显示删除与新增行"
              @click="view = 'unified'"
            >
              <UiIcon name="unified" :size="13" />
              统一
            </button>
          </div>
          <button
            class="diff-pill"
            :class="{ 'is-on': collapseSame }"
            type="button"
            :aria-pressed="collapseSame"
            title="折叠超过 8 行的连续相同区域，点击可随时展开"
            @click="collapseSame = !collapseSame"
          >
            折叠相同
          </button>
          <button
            class="diff-pill"
            :class="{ 'is-on': wrapLines }"
            type="button"
            :aria-pressed="wrapLines"
            title="关闭后长代码行不换行，可横向滚动查看"
            @click="wrapLines = !wrapLines"
          >
            自动换行
          </button>
          <button
            v-if="view === 'split'"
            class="diff-pill"
            :class="{ 'is-on': syncScroll }"
            type="button"
            :aria-pressed="syncScroll"
            title="左右两栏滚动时保持行对齐"
            @click="syncScroll = !syncScroll"
          >
            同步滚动
          </button>
        </div>

        <div v-else class="diff-options__group diff-options__group--end">
          <button
            class="diff-pill"
            :class="{ 'is-on': syncScroll }"
            type="button"
            :aria-pressed="syncScroll"
            title="左右两栏滚动时保持同步（纵向与横向）"
            @click="syncScroll = !syncScroll"
          >
            同步滚动
          </button>
          <span class="diff-options__tip">
            <span><kbd>Tab</kbd> 缩进</span>
            <span><kbd>{{ modKey }}</kbd> + <kbd>Enter</kbd> 开始比对</span>
          </span>
        </div>
      </div>

      <!-- 编辑模式 -->
      <div v-if="mode === 'edit'" class="diff-board diff-board--edit">
        <section
          class="diff-pane diff-pane--left"
          :class="{ 'is-dragover': dragSide === 'left' }"
          aria-label="左侧代码"
          @dragover.prevent="onPaneDragOver($event, 'left')"
          @dragleave="onPaneDragLeave"
          @drop.stop.prevent="onPaneDrop($event, 'left')"
        >
          <header class="diff-pane__head">
            <span class="diff-pane__badge" aria-hidden="true">左</span>
            <input
              v-model="leftName"
              class="diff-name"
              type="text"
              maxlength="60"
              placeholder="为左侧代码命名（如 old.ts）"
              aria-label="左侧代码名称"
              :title="`当前名称：${leftLabel}，点击可修改`"
            />
            <span class="diff-pane__meta">{{ leftMeta }}</span>
            <div class="diff-pane__tools">
              <button
                class="diff-iconbtn"
                type="button"
                title="打开本地文件到左侧（也可直接拖入）"
                aria-label="打开本地文件到左侧"
                @click="pickFile('left')"
              >
                <UiIcon name="folder" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!leftText"
                title="复制左侧代码"
                aria-label="复制左侧代码"
                @click="copySide('left')"
              >
                <UiIcon name="copy" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!leftText"
                title="清空左侧代码"
                aria-label="清空左侧代码"
                @click="clearSide('left')"
              >
                <UiIcon name="trash" :size="15" />
              </button>
            </div>
          </header>
          <div class="diff-editor" :class="{ 'diff-editor--rich': leftEditorRich }">
            <div ref="leftGutter" class="diff-editor__gutter" aria-hidden="true">
              <span v-for="n in leftEditorLines" :key="n">{{ n }}</span>
            </div>
            <div class="diff-editor__stage">
              <pre
                v-if="leftEditorRich"
                ref="leftHighlight"
                class="diff-editor__highlight"
                aria-hidden="true"
              ><code><template v-for="(line, li) in leftSyntax.lines" :key="li"><span v-for="(tok, ti) in line" :key="ti" :class="tokenClass(tok.type)">{{ tok.text }}</span><template v-if="li < leftSyntax.lines.length - 1">{{ '\n' }}</template></template><template v-if="leftSyntax.lines.length && leftSyntax.lines[leftSyntax.lines.length - 1].length === 0">{{ ' ' }}</template></code></pre>
              <textarea
                ref="leftArea"
                v-model="leftText"
                class="diff-editor__area"
                spellcheck="false"
                wrap="off"
                autocomplete="off"
                autocapitalize="off"
                placeholder="// 在这里粘贴左侧代码，或把文件拖进来…"
                :aria-label="`${leftLabel}（左侧代码）`"
                @scroll="syncEditorScroll('left')"
                @keydown="onEditorKeydown"
                @input="onManualInput"
              />
            </div>
          </div>
          <div v-if="dragSide === 'left'" class="diff-dropmask">
            <UiIcon name="upload" :size="26" />
            <strong>松开以载入到左侧</strong>
            <span>支持常见代码与文本文件，最大 5 MB</span>
          </div>
        </section>

        <section
          class="diff-pane diff-pane--right"
          :class="{ 'is-dragover': dragSide === 'right' }"
          aria-label="右侧代码"
          @dragover.prevent="onPaneDragOver($event, 'right')"
          @dragleave="onPaneDragLeave"
          @drop.stop.prevent="onPaneDrop($event, 'right')"
        >
          <header class="diff-pane__head">
            <span class="diff-pane__badge" aria-hidden="true">右</span>
            <input
              v-model="rightName"
              class="diff-name"
              type="text"
              maxlength="60"
              placeholder="为右侧代码命名（如 new.ts）"
              aria-label="右侧代码名称"
              :title="`当前名称：${rightLabel}，点击可修改`"
            />
            <span class="diff-pane__meta">{{ rightMeta }}</span>
            <div class="diff-pane__tools">
              <button
                class="diff-iconbtn"
                type="button"
                title="打开本地文件到右侧（也可直接拖入）"
                aria-label="打开本地文件到右侧"
                @click="pickFile('right')"
              >
                <UiIcon name="folder" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!rightText"
                title="复制右侧代码"
                aria-label="复制右侧代码"
                @click="copySide('right')"
              >
                <UiIcon name="copy" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!rightText"
                title="清空右侧代码"
                aria-label="清空右侧代码"
                @click="clearSide('right')"
              >
                <UiIcon name="trash" :size="15" />
              </button>
            </div>
          </header>
          <div class="diff-editor" :class="{ 'diff-editor--rich': rightEditorRich }">
            <div ref="rightGutter" class="diff-editor__gutter" aria-hidden="true">
              <span v-for="n in rightEditorLines" :key="n">{{ n }}</span>
            </div>
            <div class="diff-editor__stage">
              <pre
                v-if="rightEditorRich"
                ref="rightHighlight"
                class="diff-editor__highlight"
                aria-hidden="true"
              ><code><template v-for="(line, li) in rightSyntax.lines" :key="li"><span v-for="(tok, ti) in line" :key="ti" :class="tokenClass(tok.type)">{{ tok.text }}</span><template v-if="li < rightSyntax.lines.length - 1">{{ '\n' }}</template></template><template v-if="rightSyntax.lines.length && rightSyntax.lines[rightSyntax.lines.length - 1].length === 0">{{ ' ' }}</template></code></pre>
              <textarea
                ref="rightArea"
                v-model="rightText"
                class="diff-editor__area"
                spellcheck="false"
                wrap="off"
                autocomplete="off"
                autocapitalize="off"
                placeholder="// 在这里粘贴右侧代码，或把文件拖进来…"
                :aria-label="`${rightLabel}（右侧代码）`"
                @scroll="syncEditorScroll('right')"
                @keydown="onEditorKeydown"
                @input="onManualInput"
              />
            </div>
          </div>
          <div v-if="dragSide === 'right'" class="diff-dropmask">
            <UiIcon name="upload" :size="26" />
            <strong>松开以载入到右侧</strong>
            <span>支持常见代码与文本文件，最大 5 MB</span>
          </div>
        </section>
      </div>

      <!-- 分栏比对 -->
      <div v-else-if="view === 'split'" class="diff-board diff-board--split">
        <section
          class="diff-pane diff-pane--left diff-pane--diff"
          :class="{ 'is-dragover': dragSide === 'left' }"
          aria-label="左侧比对结果"
          @dragover.prevent="onPaneDragOver($event, 'left')"
          @dragleave="onPaneDragLeave"
          @drop.stop.prevent="onPaneDrop($event, 'left')"
        >
          <header class="diff-pane__head">
            <span class="diff-pane__badge" aria-hidden="true">左</span>
            <input
              v-model="leftName"
              class="diff-name"
              type="text"
              maxlength="60"
              placeholder="为左侧代码命名（如 old.ts）"
              aria-label="左侧代码名称"
              :title="`当前名称：${leftLabel}，点击可修改`"
            />
            <span class="diff-pane__meta">{{ leftMeta }}</span>
            <div class="diff-pane__tools">
              <button
                class="diff-iconbtn"
                type="button"
                title="打开本地文件到左侧（也可直接拖入）"
                aria-label="打开本地文件到左侧"
                @click="pickFile('left')"
              >
                <UiIcon name="folder" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!leftText"
                title="复制左侧代码"
                aria-label="复制左侧代码"
                @click="copySide('left')"
              >
                <UiIcon name="copy" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!leftText"
                title="清空左侧代码"
                aria-label="清空左侧代码"
                @click="clearSide('left')"
              >
                <UiIcon name="trash" :size="15" />
              </button>
            </div>
          </header>
          <div
            ref="leftBody"
            class="diff-body"
            :class="{ 'is-nowrap': !wrapLines }"
            role="region"
            :aria-label="`${leftLabel} 比对结果`"
            @scroll.passive="handleScroll('left')"
          >
            <template v-for="item in displayRows" :key="item.key">
              <button
                v-if="item.kind === 'fold'"
                class="diff-fold"
                type="button"
                :title="`展开这 ${item.count} 行相同内容`"
                @click="expandBlock(item.blockId)"
              >
                <UiIcon name="unfold" :size="14" />
                展开 {{ item.count }} 行相同内容
              </button>
              <div
                v-else
                class="diff-row"
                :class="leftRowClasses(item)"
                :data-hunk-id="item.hunkStart ? item.hunk.id : null"
              >
                <span class="diff-row__no">{{ item.leftNo ?? '' }}</span>
                <span class="diff-row__mark" aria-hidden="true">{{ leftMark(item) }}</span>
                <span class="diff-row__text">
                  <template v-if="item.leftTokens">
                    <span
                      v-for="(tok, i) in item.leftTokens"
                      :key="i"
                      class="diff-seg"
                      :class="[tokenClass(tok.type), { 'diff-seg--del': tok.changed, 'is-space': tok.space }]"
                      >{{ tok.text }}</span
                    >
                  </template>
                  <template v-else-if="item.leftSegments">
                    <span
                      v-for="(seg, i) in item.leftSegments"
                      :key="i"
                      class="diff-seg"
                      :class="{ 'diff-seg--del': seg.changed, 'is-space': seg.space }"
                      >{{ seg.text }}</span
                    >
                  </template>
                  <template v-else>{{ item.leftText }}</template>
                </span>
                <button
                  v-if="item.hunkStart"
                  class="diff-row__apply"
                  type="button"
                  :title="leftActionTitle(item.hunk)"
                  :aria-label="leftActionTitle(item.hunk)"
                  @click="adoptRight(item.hunk)"
                >
                  <UiIcon name="arrowLeft" :size="12" />
                  <span>采用右侧</span>
                </button>
              </div>
            </template>
            <div v-if="!displayRows.length" class="diff-empty">
              当前规则下没有可显示的行。
            </div>
          </div>
          <div v-if="dragSide === 'left'" class="diff-dropmask">
            <UiIcon name="upload" :size="26" />
            <strong>松开以载入到左侧</strong>
            <span>会替换左侧当前代码，可撤销</span>
          </div>
        </section>

        <section
          class="diff-pane diff-pane--right diff-pane--diff"
          :class="{ 'is-dragover': dragSide === 'right' }"
          aria-label="右侧比对结果"
          @dragover.prevent="onPaneDragOver($event, 'right')"
          @dragleave="onPaneDragLeave"
          @drop.stop.prevent="onPaneDrop($event, 'right')"
        >
          <header class="diff-pane__head">
            <span class="diff-pane__badge" aria-hidden="true">右</span>
            <input
              v-model="rightName"
              class="diff-name"
              type="text"
              maxlength="60"
              placeholder="为右侧代码命名（如 new.ts）"
              aria-label="右侧代码名称"
              :title="`当前名称：${rightLabel}，点击可修改`"
            />
            <span class="diff-pane__meta">{{ rightMeta }}</span>
            <div class="diff-pane__tools">
              <button
                class="diff-iconbtn"
                type="button"
                title="打开本地文件到右侧（也可直接拖入）"
                aria-label="打开本地文件到右侧"
                @click="pickFile('right')"
              >
                <UiIcon name="folder" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!rightText"
                title="复制右侧代码"
                aria-label="复制右侧代码"
                @click="copySide('right')"
              >
                <UiIcon name="copy" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!rightText"
                title="清空右侧代码"
                aria-label="清空右侧代码"
                @click="clearSide('right')"
              >
                <UiIcon name="trash" :size="15" />
              </button>
            </div>
          </header>
          <div
            ref="rightBody"
            class="diff-body"
            :class="{ 'is-nowrap': !wrapLines }"
            role="region"
            :aria-label="`${rightLabel} 比对结果`"
            @scroll.passive="handleScroll('right')"
          >
            <template v-for="item in displayRows" :key="item.key">
              <button
                v-if="item.kind === 'fold'"
                class="diff-fold"
                type="button"
                :title="`展开这 ${item.count} 行相同内容`"
                @click="expandBlock(item.blockId)"
              >
                <UiIcon name="unfold" :size="14" />
                展开 {{ item.count }} 行相同内容
              </button>
              <div
                v-else
                class="diff-row"
                :class="rightRowClasses(item)"
                :data-hunk-id="item.hunkStart ? item.hunk.id : null"
              >
                <span class="diff-row__no">{{ item.rightNo ?? '' }}</span>
                <span class="diff-row__mark" aria-hidden="true">{{ rightMark(item) }}</span>
                <span class="diff-row__text">
                  <template v-if="item.rightTokens">
                    <span
                      v-for="(tok, i) in item.rightTokens"
                      :key="i"
                      class="diff-seg"
                      :class="[tokenClass(tok.type), { 'diff-seg--ins': tok.changed, 'is-space': tok.space }]"
                      >{{ tok.text }}</span
                    >
                  </template>
                  <template v-else-if="item.rightSegments">
                    <span
                      v-for="(seg, i) in item.rightSegments"
                      :key="i"
                      class="diff-seg"
                      :class="{ 'diff-seg--ins': seg.changed, 'is-space': seg.space }"
                      >{{ seg.text }}</span
                    >
                  </template>
                  <template v-else>{{ item.rightText }}</template>
                </span>
                <button
                  v-if="item.hunkStart"
                  class="diff-row__apply"
                  type="button"
                  :title="rightActionTitle(item.hunk)"
                  :aria-label="rightActionTitle(item.hunk)"
                  @click="adoptLeft(item.hunk)"
                >
                  <span>采用左侧</span>
                  <UiIcon name="arrowRight" :size="12" />
                </button>
              </div>
            </template>
            <div v-if="!displayRows.length" class="diff-empty">
              当前规则下没有可显示的行。
            </div>
          </div>
          <div v-if="dragSide === 'right'" class="diff-dropmask">
            <UiIcon name="upload" :size="26" />
            <strong>松开以载入到右侧</strong>
            <span>会替换右侧当前代码，可撤销</span>
          </div>
        </section>
      </div>

      <!-- 统一视图 -->
      <div
        v-else
        ref="unifiedWrap"
        class="diff-unified"
        @dragover.prevent="onUnifiedDragOver"
        @dragleave="onUnifiedDragLeave"
        @drop.stop.prevent="onUnifiedDrop"
      >
        <div class="diff-unified__heads">
          <div class="diff-unified__source diff-unified__source--left">
            <span class="diff-pane__badge" aria-hidden="true">左</span>
            <input
              v-model="leftName"
              class="diff-name"
              type="text"
              maxlength="60"
              placeholder="为左侧代码命名（如 old.ts）"
              aria-label="左侧代码名称"
              :title="`当前名称：${leftLabel}，点击可修改`"
            />
            <span class="diff-pane__meta">{{ leftMeta }}</span>
            <div class="diff-pane__tools">
              <button
                class="diff-iconbtn"
                type="button"
                title="打开本地文件到左侧"
                aria-label="打开本地文件到左侧"
                @click="pickFile('left')"
              >
                <UiIcon name="folder" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!leftText"
                title="复制左侧代码"
                aria-label="复制左侧代码"
                @click="copySide('left')"
              >
                <UiIcon name="copy" :size="15" />
              </button>
            </div>
          </div>
          <div class="diff-unified__source diff-unified__source--right">
            <span class="diff-pane__badge" aria-hidden="true">右</span>
            <input
              v-model="rightName"
              class="diff-name"
              type="text"
              maxlength="60"
              placeholder="为右侧代码命名（如 new.ts）"
              aria-label="右侧代码名称"
              :title="`当前名称：${rightLabel}，点击可修改`"
            />
            <span class="diff-pane__meta">{{ rightMeta }}</span>
            <div class="diff-pane__tools">
              <button
                class="diff-iconbtn"
                type="button"
                title="打开本地文件到右侧"
                aria-label="打开本地文件到右侧"
                @click="pickFile('right')"
              >
                <UiIcon name="folder" :size="15" />
              </button>
              <button
                class="diff-iconbtn"
                type="button"
                :disabled="!rightText"
                title="复制右侧代码"
                aria-label="复制右侧代码"
                @click="copySide('right')"
              >
                <UiIcon name="copy" :size="15" />
              </button>
            </div>
          </div>
        </div>

        <div
          ref="unifiedBody"
          class="diff-unified__body"
          :class="{ 'is-nowrap': !wrapLines }"
          role="region"
          aria-label="统一差异视图"
        >
          <template v-for="item in unifiedRows" :key="item.key">
            <button
              v-if="item.kind === 'fold'"
              class="diff-fold"
              type="button"
              :title="`展开这 ${item.count} 行相同内容`"
              @click="expandBlock(item.blockId)"
            >
              <UiIcon name="unfold" :size="14" />
              展开 {{ item.count }} 行相同内容
            </button>

            <div
              v-else-if="item.kind === 'hunk'"
              class="uni-hunk"
              :class="{ 'is-active': activeHunkId === item.hunk.id }"
              :data-uni-hunk="item.hunk.id"
            >
              <span class="uni-hunk__range">{{ hunkRange(item.hunk) }}</span>
              <span class="uni-hunk__kind">{{ hunkKindText(item.hunk) }}</span>
              <span class="uni-hunk__summary">{{ hunkSummary(item.hunk) }}</span>
              <div class="uni-hunk__actions">
                <button
                  class="uni-hunk__btn"
                  type="button"
                  :title="leftActionTitle(item.hunk)"
                  :aria-label="leftActionTitle(item.hunk)"
                  @click="adoptRight(item.hunk)"
                >
                  <UiIcon name="arrowLeft" :size="12" />
                  采用右侧
                </button>
                <button
                  class="uni-hunk__btn"
                  type="button"
                  :title="rightActionTitle(item.hunk)"
                  :aria-label="rightActionTitle(item.hunk)"
                  @click="adoptLeft(item.hunk)"
                >
                  采用左侧
                  <UiIcon name="arrowRight" :size="12" />
                </button>
              </div>
            </div>

            <div
              v-else
              class="uni-row"
              :class="[
                `is-${item.tone}`,
                { 'is-active-hunk': item.hunkId && item.hunkId === activeHunkId }
              ]"
            >
              <span class="uni-no">{{ item.leftNo ?? '' }}</span>
              <span class="uni-no">{{ item.rightNo ?? '' }}</span>
              <span class="uni-mark" aria-hidden="true">{{ item.mark }}</span>
              <span class="uni-text">
                <template v-if="item.tokens">
                  <span
                    v-for="(tok, i) in item.tokens"
                    :key="i"
                    class="diff-seg"
                    :class="[
                      tokenClass(tok.type),
                      {
                        'diff-seg--del': tok.changed && item.tone === 'del',
                        'diff-seg--ins': tok.changed && item.tone === 'ins',
                        'is-space': tok.space
                      }
                    ]"
                    >{{ tok.text }}</span
                  >
                </template>
                <template v-else-if="item.segments">
                  <span
                    v-for="(seg, i) in item.segments"
                    :key="i"
                    class="diff-seg"
                    :class="{
                      'diff-seg--del': seg.changed && item.tone === 'del',
                      'diff-seg--ins': seg.changed && item.tone === 'ins',
                      'is-space': seg.space
                    }"
                    >{{ seg.text }}</span
                  >
                </template>
                <template v-else>{{ item.text }}</template>
              </span>
            </div>
          </template>
          <div v-if="!unifiedRows.length" class="diff-empty">当前规则下没有可显示的行。</div>
        </div>

        <div v-if="dragSide" class="diff-dropmask">
          <UiIcon name="upload" :size="26" />
          <strong>松开以载入到{{ dragSide === 'left' ? '左侧' : '右侧' }}</strong>
          <span>按落点位置决定载入到哪一侧，可撤销</span>
        </div>
      </div>
    </div>

    <input
      ref="leftFileInput"
      class="diff-file-input"
      type="file"
      tabindex="-1"
      aria-hidden="true"
      @change="onFileChange($event, 'left')"
    />
    <input
      ref="rightFileInput"
      class="diff-file-input"
      type="file"
      tabindex="-1"
      aria-hidden="true"
      @change="onFileChange($event, 'right')"
    />

    <Transition name="diff-toast">
      <div
        v-if="localToast.show"
        class="diff-toast"
        :class="{ 'diff-toast--error': localToast.kind === 'error' }"
        role="status"
        aria-live="polite"
      >
        <i class="diff-toast__dot" aria-hidden="true" />
        <span class="diff-toast__text">{{ localToast.text }}</span>
        <button
          v-if="localToast.actionLabel"
          class="diff-toast__action"
          type="button"
          @click="runToastAction"
        >
          {{ localToast.actionLabel }}
        </button>
        <button
          class="diff-toast__close"
          type="button"
          aria-label="关闭提示"
          @click="hideLocalToast"
        >
          <UiIcon name="close" :size="13" />
        </button>
      </div>
    </Transition>

    <ConfirmDialog
      :open="!!dialogConfig"
      :title="dialogConfig?.title || ''"
      :body="dialogConfig?.body || ''"
      :confirm-text="dialogConfig?.confirmText || '确认'"
      @confirm="runDialogAction"
      @cancel="dialog = ''"
    />
  </section>
</template>
