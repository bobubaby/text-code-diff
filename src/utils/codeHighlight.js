const EMPTY_SET = new Set()
const REGEX_NUMBER =
  /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]+)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?)/
const REGEX_IDENT = /^[A-Za-z_$][\w$]*/
const REGEX_OPERATOR = /^[+\-*/%=!<>&|^~?:]+/
const REGEX_CSS_NUMBER =
  /^(?:\d+\.\d+|\.\d+|\d+)(?:e[+-]?\d+)?(?:px|em|rem|ex|ch|vw|vh|vmin|vmax|svw|svh|lvw|lvh|dvw|dvh|%|s|ms|deg|rad|grad|turn|fr|pt|pc|cm|mm|in|q)?/i

const REGEX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'instanceof',
  'in',
  'of',
  'delete',
  'void',
  'yield',
  'await',
  'else',
  'do',
  'new'
])
const REGEX_PREV_CHARS = '([{=,:;!&|?+-*%^~'

function words(value) {
  return new Set(String(value || '').trim().split(/\s+/).filter(Boolean))
}

function union(...sets) {
  const out = new Set()
  for (const set of sets) {
    if (!set) continue
    for (const value of set) out.add(value)
  }
  return out
}

export const LANGUAGE_LABELS = {
  js: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  tsx: 'TSX',
  vue: 'Vue',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'SCSS',
  json: 'JSON',
  python: 'Python',
  java: 'Java',
  kotlin: 'Kotlin',
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  go: 'Go',
  rust: 'Rust',
  php: 'PHP',
  ruby: 'Ruby',
  sql: 'SQL',
  shell: 'Shell',
  yaml: 'YAML',
  markdown: 'Markdown'
}

const EXT_TO_LANG = {
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  ts: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'tsx',
  vue: 'vue',
  svelte: 'vue',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  xsl: 'xml',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'scss',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  py: 'python',
  pyw: 'python',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  hxx: 'cpp',
  cs: 'csharp',
  go: 'go',
  rs: 'rust',
  php: 'php',
  rb: 'ruby',
  sql: 'sql',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ksh: 'shell',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown'
}

/* ---------------- 词表与小工具 ---------------- */

function pushToken(tokens, text, type) {
  if (!text) return
  const last = tokens[tokens.length - 1]
  if (last && last.type === type) last.text += text
  else tokens.push({ text, type })
}

function pushAllTokens(tokens, list) {
  for (const token of list) pushToken(tokens, token.text, token.type)
}

function scanQuoted(line, start, quote) {
  let i = start + 1
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\') {
      i += 2
      continue
    }
    if (ch === quote) {
      i += 1
      return { text: line.slice(start, i), end: i }
    }
    i += 1
  }
  return { text: line.slice(start), end: line.length }
}

function findTripleClose(line, from, quote) {
  let i = from
  while (i <= line.length - 3) {
    if (line[i] === '\\') {
      i += 2
      continue
    }
    if (line.startsWith(quote, i)) return i
    i += 1
  }
  return -1
}

function findBacktickClose(line, from) {
  for (let i = from; i < line.length; i += 1) {
    if (line[i] === '\\') {
      i += 1
      continue
    }
    if (line[i] === '`') return i
  }
  return -1
}

function scanRegexLiteral(line, start) {
  let inClass = false
  for (let i = start + 1; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '[') inClass = true
    else if (ch === ']') inClass = false
    else if (ch === '/' && !inClass) {
      let end = i + 1
      while (end < line.length && /[a-z]/i.test(line[end])) end += 1
      return end
    }
  }
  return -1
}

function canStartRegex(prevSig, prevWord) {
  if (prevSig === '') return true
  if (prevWord && REGEX_KEYWORDS.has(prevWord)) return true
  return REGEX_PREV_CHARS.includes(prevSig)
}

/* ---------------- 通用代码词法分析 ---------------- */

const JS_KEYWORDS = words(`
  async await break case catch class const continue debugger default delete do else export extends
  finally for from function get if import in instanceof let new of return set static super switch this
  throw try typeof var void while with yield
`)
const TS_KEYWORDS = words(`
  abstract any as asserts bigint boolean declare enum implements infer interface is keyof namespace
  never number object override private protected public readonly satisfies string symbol type unique unknown
`)
const JS_LITERALS = words('true false null undefined NaN Infinity')
const JS_BUILTINS = words(`
  Array ArrayBuffer BigInt Boolean console Date Error EvalError Float32Array Float64Array Function
  Int8Array Int16Array Int32Array Intl JSON Map Math module Number Object Promise Proxy RangeError
  ReferenceError Reflect RegExp Set String Symbol SyntaxError TypeError Uint8Array Uint8ClampedArray
  Uint16Array Uint32Array URIError URL URLSearchParams WeakMap WeakSet window document navigator
  location localStorage sessionStorage fetch Request Response Headers FormData AbortController
  AbortSignal Event CustomEvent MutationObserver ResizeObserver IntersectionObserver setTimeout
  clearTimeout setInterval clearInterval queueMicrotask requestAnimationFrame cancelAnimationFrame
  structuredClone globalThis process Buffer require exports __dirname __filename
`)
const JS_CONFIG = {
  keywords: JS_KEYWORDS,
  literals: JS_LITERALS,
  builtins: JS_BUILTINS,
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"', "'"],
  template: true,
  regex: true,
  decorators: true
}
const TS_CONFIG = { ...JS_CONFIG, keywords: union(JS_KEYWORDS, TS_KEYWORDS) }

const JSON_CONFIG = {
  keywords: EMPTY_SET,
  literals: words('true false null'),
  builtins: EMPTY_SET,
  quotes: ['"'],
  jsonKeys: true
}

const PYTHON_KEYWORDS = words(`
  and as assert async await break class continue def del elif else except finally for from global if
  import in is lambda nonlocal not or pass raise return try while with yield match case
`)
const PYTHON_BUILTINS = words(`
  abs all any bool bytes callable chr classmethod dict dir divmod enumerate eval exec filter float
  format frozenset getattr hasattr hash help hex id input int isinstance issubclass iter len list map
  max min next object oct open ord pow print property range repr reversed round set setattr slice
  sorted staticmethod str sum super tuple type vars zip Exception BaseException ValueError TypeError
  KeyError IndexError RuntimeError OSError FileNotFoundError StopIteration self cls
`)
const PYTHON_CONFIG = {
  keywords: PYTHON_KEYWORDS,
  literals: words('True False None'),
  builtins: PYTHON_BUILTINS,
  lineComments: ['#'],
  quotes: ['"', "'"],
  triple: true,
  decorators: true
}

const JAVA_KEYWORDS = words(`
  abstract assert break byte case catch char class const continue default do double else enum extends
  final finally float for goto if implements import instanceof int interface long native new package
  private protected public return short static strictfp super switch synchronized this throw throws
  transient try var void volatile while record sealed permits yield
`)
const JAVA_CONFIG = {
  keywords: JAVA_KEYWORDS,
  literals: words('true false null'),
  builtins: words(`
    String Integer Long Double Float Boolean Character Byte Short Object List Map Set ArrayList HashMap
    HashSet Optional Stream System Math Thread Runnable Exception RuntimeException
  `),
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"', "'"],
  decorators: true
}

const KOTLIN_CONFIG = {
  keywords: words(`
    as break class continue do else for fun if in interface is object package return super this throw
    try typealias val var when while by catch constructor delegate dynamic field file finally get import
    init param property receiver set setparam where actual abstract annotation companion const
    crossinline data enum expect external final infix inline inner internal lateinit noinline open
    operator out override private protected public reified sealed suspend tailrec vararg
  `),
  literals: words('true false null'),
  builtins: words(`
    Any Array Boolean Byte Char Double Float Int Long List Map MutableList MutableMap Nothing Pair Set
    String Unit Triple println
  `),
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"', "'"],
  decorators: true
}

const C_CONFIG = {
  keywords: words(`
    auto break case char const continue default do double else enum extern float for goto if inline int
    long register restrict return short signed sizeof static struct switch typedef union unsigned void
    volatile while _Bool _Complex _Imaginary
  `),
  literals: words('NULL true false'),
  builtins: words(`
    size_t ssize_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t FILE printf scanf
    malloc free memcpy memset
  `),
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"', "'"],
  preprocessor: true
}
const CPP_CONFIG = {
  ...C_CONFIG,
  keywords: words(`
    alignas alignof and and_eq asm auto bitand bitor bool break case catch char class compl concept
    const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype
    default delete do double dynamic_cast else enum explicit export extern false float for friend goto
    if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private
    protected public register reinterpret_cast requires restrict return short signed sizeof static
    static_assert static_cast struct switch template this thread_local throw true try typedef typeid
    typename union unsigned using virtual void volatile wchar_t while xor xor_eq override final
  `),
  builtins: words(`
    std string wstring vector map set unordered_map unordered_set unique_ptr shared_ptr weak_ptr cout
    cin cerr endl array pair tuple optional variant size_t
  `)
}

const CSHARP_CONFIG = {
  keywords: words(`
    abstract as base bool break byte case catch char checked class const continue decimal default
    delegate do double else enum event explicit extern false finally fixed float for foreach goto if
    implicit in int interface internal is lock long namespace new null object operator out override
    params private protected public readonly ref return sbyte sealed short sizeof stackalloc static
    string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual
    void volatile while async await var dynamic record init get set value nameof when where yield
    partial
  `),
  literals: words('true false null'),
  builtins: words(`
    Console Math DateTime Task List Dictionary IEnumerable Exception String Int32 Int64 Boolean Double
    Decimal Guid
  `),
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"', "'"],
  preprocessor: true,
  decorators: true
}

const GO_CONFIG = {
  keywords: words(`
    break default func interface select case defer go map struct chan else goto package switch const
    fallthrough if range type continue for import return var
  `),
  literals: words('true false nil iota'),
  builtins: words(`
    bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint
    uint8 uint16 uint32 uint64 uintptr any append cap close complex copy delete imag len make new panic
    print println real recover
  `),
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"', "'"],
  template: true
}

const RUST_CONFIG = {
  keywords: words(`
    as async await break const continue crate dyn else enum extern false fn for if impl in let loop
    match mod move mut pub ref return self Self static struct super trait true type unsafe use where
    while
  `),
  literals: words('true false'),
  builtins: words(`
    i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result
    Box Rc Arc HashMap HashSet Some None Ok Err println format vec panic assert matches todo
  `),
  lineComments: ['//'],
  blockComments: true,
  quotes: ['"']
}

const PHP_CONFIG = {
  keywords: words(`
    abstract and array as break callable case catch class clone const continue declare default die do
    echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends
    final finally fn for foreach function global goto if implements include include_once instanceof
    insteadof interface isset list match namespace new or print private protected public readonly
    require require_once return static switch throw trait try unset use var while xor yield
  `),
  literals: words('true false null'),
  builtins: words(`
    int float string bool array object mixed void never iterable count strlen strpos explode implode
    array_map json_encode json_decode sprintf printf var_dump
  `),
  caseInsensitive: true,
  lineComments: ['//', '#'],
  blockComments: true,
  quotes: ['"', "'"],
  dollarVar: true,
  phpTag: true
}

const RUBY_CONFIG = {
  keywords: words(`
    alias and begin break case class def defined? do else elsif end ensure false for if in module next
    nil not or redo rescue retry return self super then true undef unless until when while yield
    require require_relative attr_accessor attr_reader attr_writer include extend raise puts print p
    lambda proc
  `),
  literals: words('true false nil'),
  builtins: words('String Integer Float Array Hash Symbol Range Proc Class Module Exception StandardError'),
  lineComments: ['#'],
  quotes: ['"', "'"],
  sigilVar: true,
  symbols: true
}

const SQL_CONFIG = {
  keywords: words(`
    select from where insert into values update set delete create table alter drop index view join inner
    left right full outer on as and or not null is in like between exists group by order having limit
    offset union all distinct case when then else end primary key foreign references default unique
    check constraint int integer varchar char text date timestamp boolean decimal numeric float double
    bigint smallint add column rename to with recursive returning if replace truncate begin commit
    rollback transaction grant revoke procedure function trigger cascade asc desc
  `),
  literals: words('true false null'),
  builtins: words(`
    count sum avg min max coalesce now date_format substring concat cast convert lower upper length trim
  `),
  caseInsensitive: true,
  lineComments: ['--'],
  blockComments: true,
  quotes: ["'", '"', '`']
}

const SHELL_CONFIG = {
  keywords: words(`
    if then else elif fi for while until do done case esac in function select time coproc return exit
    break continue local export readonly declare typeset set unset shift source alias unalias test
  `),
  literals: words('true false'),
  builtins: words(`
    echo printf cd pwd read eval exec trap wait kill jobs bg fg command type hash umask ulimit
    chmod chown mkdir rm cp mv ln cat grep sed awk find sort uniq head tail cut tr xargs curl wget
  `),
  lineComments: ['#'],
  hashNeedsSpace: true,
  quotes: ['"', "'", '`'],
  dollarVar: true
}

const LUA_CONFIG = {
  keywords: words(`
    and break do else elseif end false for function goto if in local nil not or repeat return then true
    until while
  `),
  literals: words('true false nil'),
  builtins: words('print pairs ipairs tonumber tostring table string math io os require type setmetatable'),
  lineComments: ['--'],
  quotes: ['"', "'"]
}

function createCodeState() {
  return { block: false, template: false, triple: null }
}

function createCodeTokenizer(config) {
  const keywords = config.keywords || EMPTY_SET
  const literals = config.literals || EMPTY_SET
  const builtins = config.builtins || EMPTY_SET
  const lineComments = config.lineComments || []
  const quotes = config.quotes || []

  return function tokenizeCodeLine(line, state) {
    if (!state.block) state.block = false
    if (!state.template) state.template = false
    if (!state.triple) state.triple = null

    const tokens = []
    const push = (text, type) => pushToken(tokens, text, type)
    const n = line.length
    let i = 0
    let prevSig = ''
    let prevWord = ''
    const markWord = (word) => {
      prevWord = word
      prevSig = word[word.length - 1] || ''
    }
    const markChar = (ch) => {
      prevWord = ''
      prevSig = ch
    }

    if (
      config.preprocessor &&
      !state.block &&
      !state.template &&
      !state.triple &&
      /^\s*#/.test(line)
    ) {
      const lead = /^\s*/.exec(line)[0]
      if (lead) push(lead, 'plain')
      push(line.slice(lead.length), 'meta')
      return tokens
    }

    while (i < n) {
      if (state.block) {
        const end = line.indexOf('*/', i)
        if (end === -1) {
          push(line.slice(i), 'com')
          i = n
          continue
        }
        push(line.slice(i, end + 2), 'com')
        i = end + 2
        state.block = false
        markChar('/')
        continue
      }
      if (state.triple) {
        const close = findTripleClose(line, i, state.triple)
        if (close === -1) {
          push(line.slice(i), 'str')
          i = n
          continue
        }
        push(line.slice(i, close + 3), 'str')
        i = close + 3
        markChar(state.triple[0])
        state.triple = null
        continue
      }
      if (state.template) {
        const close = findBacktickClose(line, i)
        if (close === -1) {
          push(line.slice(i), 'str')
          i = n
          continue
        }
        push(line.slice(i, close + 1), 'str')
        i = close + 1
        state.template = false
        markChar('`')
        continue
      }

      const ch = line[i]
      const rest = line.slice(i)

      if (/\s/.test(ch)) {
        let j = i + 1
        while (j < n && /\s/.test(line[j])) j += 1
        push(line.slice(i, j), 'plain')
        i = j
        continue
      }

      if (config.phpTag && (rest.startsWith('<?php') || rest.startsWith('<?='))) {
        const tag = rest.startsWith('<?php') ? '<?php' : '<?='
        push(tag, 'meta')
        i += tag.length
        continue
      }

      let lineComment = ''
      for (const prefix of lineComments) {
        if (!rest.startsWith(prefix)) continue
        if (prefix === '#' && config.hashNeedsSpace && i > 0 && !/\s/.test(line[i - 1])) {
          continue
        }
        lineComment = prefix
        break
      }
      if (lineComment) {
        push(rest, 'com')
        i = n
        continue
      }

      if (config.blockComments && rest.startsWith('/*')) {
        const end = line.indexOf('*/', i + 2)
        if (end === -1) {
          push(rest, 'com')
          state.block = true
          i = n
          continue
        }
        push(line.slice(i, end + 2), 'com')
        i = end + 2
        markChar('/')
        continue
      }

      if (config.decorators && ch === '@') {
        const match = /^@[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(rest)
        if (match) {
          push(match[0], 'meta')
          i += match[0].length
          markWord(match[0])
          continue
        }
      }

      if (config.symbols && ch === ':' && /^:[A-Za-z_]\w*/.test(rest)) {
        const match = /^:[A-Za-z_]\w*/.exec(rest)
        push(match[0], 'lit')
        i += match[0].length
        markWord(match[0])
        continue
      }

      if (config.dollarVar && ch === '$') {
        const match = /^\$(?:\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*|\d+|[@#?$!*-])/.exec(rest)
        if (match) {
          push(match[0], 'var')
          i += match[0].length
          markWord(match[0])
          continue
        }
      }

      if (config.sigilVar && (ch === '@' || ch === '$')) {
        const match = /^@{1,2}[A-Za-z_]\w*|^\$[A-Za-z_]\w*/.exec(rest)
        if (match) {
          push(match[0], 'var')
          i += match[0].length
          markWord(match[0])
          continue
        }
      }

      if (config.triple && (rest.startsWith('"""') || rest.startsWith("'''"))) {
        const quote = rest.slice(0, 3)
        const close = findTripleClose(line, i + 3, quote)
        if (close === -1) {
          push(rest, 'str')
          state.triple = quote
          i = n
          continue
        }
        push(line.slice(i, close + 3), 'str')
        i = close + 3
        markChar(quote[0])
        continue
      }

      if (config.template && ch === '`') {
        const close = findBacktickClose(line, i + 1)
        if (close === -1) {
          push(rest, 'str')
          state.template = true
          i = n
          continue
        }
        push(line.slice(i, close + 1), 'str')
        i = close + 1
        markChar('`')
        continue
      }

      if (quotes.includes(ch)) {
        const quoted = scanQuoted(line, i, ch)
        let type = 'str'
        if (config.jsonKeys) {
          let j = quoted.end
          while (j < n && /\s/.test(line[j])) j += 1
          if (line[j] === ':') type = 'prop'
        }
        push(quoted.text, type)
        i = quoted.end
        markChar(ch)
        continue
      }

      if (config.regex && ch === '/' && canStartRegex(prevSig, prevWord)) {
        const end = scanRegexLiteral(line, i)
        if (end > i + 1) {
          push(line.slice(i, end), 'str')
          i = end
          markChar('/')
          continue
        }
      }

      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(line[i + 1] || ''))) {
        const match = REGEX_NUMBER.exec(rest)
        if (match) {
          push(match[0], 'num')
          i += match[0].length
          markChar(match[0][match[0].length - 1])
          continue
        }
      }

      if (/[A-Za-z_$]/.test(ch)) {
        const word = REGEX_IDENT.exec(rest)[0]
        const lookup = config.caseInsensitive ? word.toLowerCase() : word
        let type = 'plain'
        if (keywords.has(lookup)) type = 'kw'
        else if (literals.has(lookup)) type = 'lit'
        else if (builtins.has(lookup)) type = 'typ'
        else {
          let j = i + word.length
          while (j < n && (line[j] === ' ' || line[j] === '\t')) j += 1
          if (line[j] === '(') type = 'fn'
          else if (/^[A-Z]/.test(word) && word.length > 1) type = 'typ'
        }
        if (type === 'plain') {
          if (
            prevWord === 'class' ||
            prevWord === 'interface' ||
            prevWord === 'type' ||
            prevWord === 'enum' ||
            prevWord === 'struct' ||
            prevWord === 'trait' ||
            prevWord === 'namespace'
          ) {
            type = 'typ'
          } else if (
            prevWord === 'function' ||
            prevWord === 'def' ||
            prevWord === 'fn' ||
            prevWord === 'func'
          ) {
            type = 'fn'
          }
        }
        push(word, type)
        i += word.length
        markWord(word)
        continue
      }

      if (/[+\-*/%=!<>&|^~?:]/.test(ch)) {
        const match = REGEX_OPERATOR.exec(rest)
        push(match[0], 'op')
        i += match[0].length
        markChar(match[0][match[0].length - 1])
        continue
      }

      push(ch, 'plain')
      i += 1
      markChar(ch)
    }
    return tokens
  }
}

/* ---------------- CSS / SCSS ---------------- */

function createCssState() {
  return { block: false }
}

function createCssTokenizer(config = {}) {
  const isScss = Boolean(config.scss)

  return function tokenizeCssLine(line, state) {
    if (!state.block) state.block = false
    const tokens = []
    const push = (text, type) => pushToken(tokens, text, type)
    const n = line.length
    let i = 0

    while (i < n) {
      if (state.block) {
        const end = line.indexOf('*/', i)
        if (end === -1) {
          push(line.slice(i), 'com')
          i = n
          continue
        }
        push(line.slice(i, end + 2), 'com')
        i = end + 2
        state.block = false
        continue
      }

      const ch = line[i]
      const rest = line.slice(i)

      if (/\s/.test(ch)) {
        let j = i + 1
        while (j < n && /\s/.test(line[j])) j += 1
        push(line.slice(i, j), 'plain')
        i = j
        continue
      }

      if (isScss && rest.startsWith('//')) {
        push(rest, 'com')
        i = n
        continue
      }

      if (rest.startsWith('/*')) {
        const end = line.indexOf('*/', i + 2)
        if (end === -1) {
          push(rest, 'com')
          state.block = true
          i = n
          continue
        }
        push(line.slice(i, end + 2), 'com')
        i = end + 2
        continue
      }

      if (ch === '"' || ch === "'") {
        const quoted = scanQuoted(line, i, ch)
        push(quoted.text, 'str')
        i = quoted.end
        continue
      }

      if (ch === '@') {
        const match = /^@[\w-]+/.exec(rest)
        if (match) {
          push(match[0], 'kw')
          i += match[0].length
          continue
        }
      }

      if (isScss && ch === '$') {
        const match = /^\$[\w-]+/.exec(rest)
        if (match) {
          push(match[0], 'var')
          i += match[0].length
          continue
        }
      }

      if (ch === '#') {
        const match = /^#[0-9a-fA-F]{3,8}(?![\w-])/.exec(rest)
        if (match) {
          push(match[0], 'num')
          i += match[0].length
          continue
        }
      }

      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(line[i + 1] || ''))) {
        const match = REGEX_CSS_NUMBER.exec(rest)
        if (match) {
          push(match[0], 'num')
          i += match[0].length
          continue
        }
      }

      if (rest.startsWith('!important')) {
        push('!important', 'kw')
        i += 10
        continue
      }

      if (ch === '.' && /^\.[A-Za-z_-][\w-]*/.test(rest)) {
        const match = /^\.[A-Za-z_-][\w-]*/.exec(rest)
        push(match[0], 'tag')
        i += match[0].length
        continue
      }

      if (/[A-Za-z_-]/.test(ch)) {
        const match = /^(?:--|-?[A-Za-z_])[\w-]*/.exec(rest)
        if (!match) {
          push(ch, 'plain')
          i += 1
          continue
        }
        const word = match[0]
        let j = i + word.length
        while (j < n && /\s/.test(line[j])) j += 1
        let p = i - 1
        while (p >= 0 && /\s/.test(line[p])) p -= 1
        const prev = p < 0 ? '' : line[p]
        let type = 'plain'
        if (word.startsWith('--')) type = 'prop'
        else if (line[j] === '(') type = 'fn'
        else if (line[j] === ':' && (p < 0 || prev === '{' || prev === ';')) type = 'prop'
        push(word, type)
        i += word.length
        continue
      }

      if ('>+~'.includes(ch)) {
        push(ch, 'op')
        i += 1
        continue
      }

      push(ch, 'plain')
      i += 1
    }
    return tokens
  }
}

/* ---------------- HTML / XML / Vue ---------------- */

function createMarkupState(useScriptBlocks) {
  return {
    comment: false,
    sub: null,
    jsState: useScriptBlocks ? createCodeState() : null,
    cssState: useScriptBlocks ? createCssState() : null
  }
}

function createMarkupTokenizer(useScriptBlocks) {
  const jsTok = useScriptBlocks ? createCodeTokenizer(TS_CONFIG) : null
  const cssTok = useScriptBlocks ? createCssTokenizer({ scss: false }) : null

  function tokenizeMarkupBody(line, state) {
    const tokens = []
    const push = (text, type) => pushToken(tokens, text, type)
    const pushList = (list) => pushAllTokens(tokens, list)
    const n = line.length
    let i = 0

    while (i < n) {
      if (state.comment) {
        const end = line.indexOf('-->', i)
        if (end === -1) {
          push(line.slice(i), 'com')
          i = n
          continue
        }
        push(line.slice(i, end + 3), 'com')
        i = end + 3
        state.comment = false
        continue
      }

      const rest = line.slice(i)
      const ch = line[i]

      if (rest.startsWith('<!--')) {
        const end = line.indexOf('-->', i + 4)
        if (end === -1) {
          push(rest, 'com')
          state.comment = true
          i = n
        } else {
          push(line.slice(i, end + 3), 'com')
          i = end + 3
        }
        continue
      }

      if (rest.startsWith('<?')) {
        const end = line.indexOf('?>', i + 2)
        if (end === -1) {
          push(rest, 'meta')
          i = n
        } else {
          push(line.slice(i, end + 2), 'meta')
          i = end + 2
        }
        continue
      }

      if (rest.startsWith('<!')) {
        const end = line.indexOf('>', i + 2)
        if (end === -1) {
          push(rest, 'meta')
          i = n
        } else {
          push(line.slice(i, end + 1), 'meta')
          i = end + 1
        }
        continue
      }

      if (ch === '<') {
        const closeMatch = /^<\/\s*(?:[A-Za-z][\w:.-]*)?/.exec(rest)
        if (closeMatch) {
          const block = closeMatch[0]
          const inner = block.slice(2)
          const nameMatch = /^(\s*)([A-Za-z][\w:.-]*)?$/.exec(inner)
          push('</', 'op')
          if (nameMatch && nameMatch[1]) push(nameMatch[1], 'plain')
          if (nameMatch && nameMatch[2]) push(nameMatch[2], 'tag')
          i += block.length
          const end = line.indexOf('>', i)
          if (end === -1) {
            if (i < n) push(line.slice(i), 'plain')
            i = n
          } else {
            if (end > i) push(line.slice(i, end), 'plain')
            push('>', 'op')
            i = end + 1
          }
          continue
        }

        const openMatch = /^<([A-Za-z][\w:.-]*)/.exec(rest)
        if (openMatch) {
          const tagName = openMatch[1]
          const lower = tagName.toLowerCase()
          push('<', 'op')
          push(tagName, 'tag')
          i += 1 + tagName.length
          let closed = false
          let selfClosed = false

          while (i < n) {
            const wsMatch = /^\s+/.exec(line.slice(i))
            if (wsMatch) {
              push(wsMatch[0], 'plain')
              i += wsMatch[0].length
              continue
            }
            const r2 = line.slice(i)
            if (r2.startsWith('/>')) {
              push('/>', 'op')
              i += 2
              closed = true
              selfClosed = true
              break
            }
            if (line[i] === '>') {
              push('>', 'op')
              i += 1
              closed = true
              break
            }
            if (line[i] === '=') {
              push('=', 'op')
              i += 1
              continue
            }
            if (line[i] === '"' || line[i] === "'") {
              const quoted = scanQuoted(line, i, line[i])
              push(quoted.text, 'str')
              i = quoted.end
              continue
            }
            const attrMatch = /^[^\s"'=<>/]+/.exec(r2)
            if (attrMatch) {
              push(attrMatch[0], 'attr')
              i += attrMatch[0].length
              continue
            }
            push(line[i], 'plain')
            i += 1
          }

          if (
            useScriptBlocks &&
            closed &&
            !selfClosed &&
            (lower === 'script' || lower === 'style')
          ) {
            const tok = lower === 'script' ? jsTok : cssTok
            const subState = lower === 'script' ? state.jsState : state.cssState
            const closeRe = lower === 'script' ? /<\/script\b/i : /<\/style\b/i
            const remainder = line.slice(i)
            const match = closeRe.exec(remainder)
            if (match) {
              const content = remainder.slice(0, match.index)
              if (content) pushList(tok(content, subState))
              i += match.index
            } else {
              if (remainder) pushList(tok(remainder, subState))
              state.sub = lower
              i = n
            }
          }
          continue
        }

        push('<', 'plain')
        i += 1
        continue
      }

      if (useScriptBlocks && rest.startsWith('{{')) {
        const end = line.indexOf('}}', i + 2)
        if (end !== -1) {
          push('{{', 'op')
          const inner = line.slice(i + 2, end)
          if (inner) pushList(jsTok(inner, createCodeState()))
          push('}}', 'op')
          i = end + 2
          continue
        }
      }

      let next = n
      const lt = line.indexOf('<', i)
      if (lt !== -1) next = lt
      if (useScriptBlocks) {
        const mustache = line.indexOf('{{', i)
        if (mustache !== -1 && mustache < next) next = mustache
      }
      if (next === i) {
        push(line.slice(i, i + 2), 'plain')
        i += 2
        continue
      }
      push(line.slice(i, next), 'plain')
      i = next
    }
    return tokens
  }

  return function tokenizeMarkupLine(line, state) {
    if (useScriptBlocks && (state.sub === 'script' || state.sub === 'style')) {
      const closeRe = state.sub === 'script' ? /<\/script\b/i : /<\/style\b/i
      const tok = state.sub === 'script' ? jsTok : cssTok
      const subState = state.sub === 'script' ? state.jsState : state.cssState
      const match = closeRe.exec(line)
      if (!match) return tok(line, subState)
      const tokens = []
      const prefix = line.slice(0, match.index)
      if (prefix) pushAllTokens(tokens, tok(prefix, subState))
      state.sub = null
      pushAllTokens(tokens, tokenizeMarkupBody(line.slice(match.index), state))
      return tokens
    }
    return tokenizeMarkupBody(line, state)
  }
}

/* ---------------- YAML ---------------- */

function tokenizeYamlScalar(text, push) {
  const n = text.length
  let i = 0
  while (i < n) {
    const ch = text[i]
    const rest = text.slice(i)

    if (/\s/.test(ch)) {
      let j = i + 1
      while (j < n && /\s/.test(text[j])) j += 1
      push(text.slice(i, j), 'plain')
      i = j
      continue
    }

    if (ch === "'") {
      let j = i + 1
      while (j < n) {
        if (text[j] === "'") {
          if (text[j + 1] === "'") {
            j += 2
            continue
          }
          j += 1
          break
        }
        j += 1
      }
      push(text.slice(i, j), 'str')
      i = j
      continue
    }

    if (ch === '"') {
      const quoted = scanQuoted(text, i, '"')
      push(quoted.text, 'str')
      i = quoted.end
      continue
    }

    if ((ch === '&' || ch === '*') && /^[&*][\w.-]+/.test(rest)) {
      const match = /^[&*][\w.-]+/.exec(rest)
      push(match[0], 'op')
      i += match[0].length
      continue
    }

    if (ch === '!' && /^![\w!.:-]*/.test(rest)) {
      const match = /^![\w!.:-]*/.exec(rest)
      push(match[0], 'meta')
      i += match[0].length
      continue
    }

    if ((ch === '|' || ch === '>') && /^[|>][+-]?\d*\s*$/.test(rest)) {
      push(rest, 'meta')
      i = n
      continue
    }

    let j = i
    while (j < n && !/[\s,[\]{}]/.test(text[j])) j += 1
    if (j === i) {
      push(ch, 'plain')
      i += 1
      continue
    }
    const word = text.slice(i, j)
    let type = 'plain'
    if (/^(?:true|false|null|~|yes|no|on|off)$/i.test(word)) type = 'lit'
    else if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(word)) type = 'num'
    else if (/^[a-z][\w+.-]*:\/\//i.test(word)) type = 'str'
    push(word, type)
    i = j
  }
}

function tokenizeYamlLine(line) {
  const tokens = []
  const push = (text, type) => pushToken(tokens, text, type)
  if (!line) return tokens
  if (/^\s*#/.test(line)) {
    push(line, 'com')
    return tokens
  }

  let commentAt = -1
  let quote = ''
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          i += 1
          continue
        }
        quote = ''
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      commentAt = i
      break
    }
  }

  const body = commentAt >= 0 ? line.slice(0, commentAt) : line
  const comment = commentAt >= 0 ? line.slice(commentAt) : ''
  const lead = /^\s*/.exec(body)[0]
  if (lead) push(lead, 'plain')
  let i = lead.length

  if (i < body.length) {
    const rawRest = body.slice(i)
    if (/^(?:---|\.\.\.)\s*$/.test(rawRest)) {
      push(rawRest, 'meta')
    } else {
      while (body[i] === '-' && (i + 1 >= body.length || /\s/.test(body[i + 1]))) {
        push('-', 'op')
        i += 1
        const ws = /^\s+/.exec(body.slice(i))
        if (ws) {
          push(ws[0], 'plain')
          i += ws[0].length
        }
      }
      const rest = body.slice(i)
      const keyMatch =
        /^((?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s:[\]{},#"'*&!|>][^:[\]{},]*?))(\s*)(:)(?=\s|$)/.exec(rest)
      if (keyMatch) {
        push(keyMatch[1], 'prop')
        if (keyMatch[2]) push(keyMatch[2], 'plain')
        push(':', 'op')
        i += keyMatch[0].length
        tokenizeYamlScalar(body.slice(i), push)
      } else if (rest) {
        tokenizeYamlScalar(rest, push)
      }
    }
  }

  if (comment) push(comment, 'com')
  return tokens
}

/* ---------------- Markdown ---------------- */

function tokenizeMarkdownInline(text, push) {
  let i = 0
  let buffer = ''
  const flush = () => {
    if (buffer) {
      push(buffer, 'plain')
      buffer = ''
    }
  }
  const n = text.length
  while (i < n) {
    const rest = text.slice(i)

    if (rest[0] === '\\' && i + 1 < n) {
      buffer += text.slice(i, i + 2)
      i += 2
      continue
    }

    if (rest[0] === '`') {
      const match = /^(`+)([^`]+?)\1/.exec(rest)
      if (match) {
        flush()
        push(match[0], 'str')
        i += match[0].length
        continue
      }
    }

    if (rest.startsWith('**') || rest.startsWith('__')) {
      const mark = rest.slice(0, 2)
      const end = rest.indexOf(mark, 2)
      if (end > 2) {
        flush()
        push(mark, 'op')
        push(rest.slice(2, end), 'heading')
        push(mark, 'op')
        i += end + 2
        continue
      }
    }

    if (rest[0] === '[') {
      const match = /^\[([^\]]+)\]\(([^)]+)\)/.exec(rest)
      if (match) {
        flush()
        push('[', 'plain')
        push(match[1], 'fn')
        push('](', 'plain')
        push(match[2], 'str')
        push(')', 'plain')
        i += match[0].length
        continue
      }
    }

    if (rest[0] === '*' && rest[1] && !/\s/.test(rest[1])) {
      const match = /^\*([^*\n]+?)\*/.exec(rest)
      if (match) {
        flush()
        push('*', 'op')
        push(match[1], 'heading')
        push('*', 'op')
        i += match[0].length
        continue
      }
    }

    buffer += text[i]
    i += 1
  }
  flush()
}

function tokenizeMarkdownLine(line, state) {
  const tokens = []
  const push = (text, type) => pushToken(tokens, text, type)
  if (!state.fence) state.fence = ''

  const trimmed = line.trimStart()
  const indent = line.slice(0, line.length - trimmed.length)
  const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)

  if (state.fence) {
    if (trimmed.startsWith(state.fence)) {
      if (indent) push(indent, 'plain')
      push(trimmed, 'meta')
      state.fence = ''
    } else {
      push(line, 'str')
    }
    return tokens
  }

  if (fenceMatch) {
    if (indent) push(indent, 'plain')
    push(trimmed, 'meta')
    state.fence = fenceMatch[1]
    return tokens
  }

  const headingMatch = /^(\s{0,3})(#{1,6})(\s+)(.*)$/.exec(line)
  if (headingMatch) {
    push(headingMatch[1], 'plain')
    push(headingMatch[2], 'meta')
    push(headingMatch[3], 'plain')
    push(headingMatch[4], 'heading')
    return tokens
  }

  if (/^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) {
    push(line, 'meta')
    return tokens
  }

  let i = 0
  const quoteMatch = /^\s{0,3}(?:>\s?)+/.exec(line)
  if (quoteMatch) {
    push(quoteMatch[0], 'com')
    i = quoteMatch[0].length
  }
  const listMatch = /^(\s*)(?:([-*+])|(\d+[.)]))(\s+)/.exec(line.slice(i))
  if (listMatch) {
    push(listMatch[1], 'plain')
    push(listMatch[2] || listMatch[3], 'op')
    push(listMatch[4], 'plain')
    i += listMatch[0].length
  }
  tokenizeMarkdownInline(line.slice(i), push)
  return tokens
}

/* ---------------- 语言识别 ---------------- */

function sniffLanguage(text) {
  const sample = text.slice(0, 4000)
  const trimmed = sample.trimStart()
  if (!trimmed) return 'plain'

  if (/^#!.*\bpython[0-9.]*\b/.test(trimmed)) return 'python'
  if (/^#!.*\b(?:node|deno|bun)\b/.test(trimmed)) return 'js'
  if (/^#!.*\b(?:ba|z|k)?sh\b/.test(trimmed)) return 'shell'
  if (/^<\?php\b/i.test(trimmed)) return 'php'
  if (/^<!doctype\s+html|^<html\b/i.test(trimmed)) return 'html'
  if (/^<\?xml\b/i.test(trimmed)) return 'xml'
  if (/^<template[\s>]/i.test(trimmed) && /<script[\s>]/i.test(text.slice(0, 30000))) return 'vue'

  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && text.length <= 200000) {
    try {
      JSON.parse(text)
      return 'json'
    } catch {
      // 不是合法 JSON，继续按代码规则推断
    }
  }

  if (
    /(?:^|\n)\s*(?:def|class)\s+\w+.*:\s*(?:\n|$)/.test(sample) &&
    /(?:^|\n)\s*(?:import|from)\s+\w+|print\(|if\s+__name__/.test(sample)
  ) {
    return 'python'
  }
  if (/^package\s+main\b/m.test(sample) && /\bfunc\s+/.test(sample)) return 'go'
  if (/\bfn\s+\w+\s*\(/.test(sample) && /\blet\s+mut\b|\buse\s+\w+::/.test(sample)) return 'rust'
  if (/#include\s*[<"]|\bstd::/.test(sample)) return 'cpp'
  if (
    /\b(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?(?:void|class|interface)\b/.test(
      sample
    )
  ) {
    return 'java'
  }
  if (/\busing\s+System\b|\bConsole\.WriteLine\b|\bnamespace\s+\w+/.test(sample)) return 'csharp'
  if (
    /\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\b/i.test(sample) &&
    /\b(?:FROM|INTO|SET|TABLE)\b/i.test(sample)
  ) {
    return 'sql'
  }
  if (
    /\binterface\s+\w+|\btype\s+\w+\s*=|\bimport\s+type\b|:\s*(?:string|number|boolean)\b/.test(
      sample
    )
  ) {
    return 'ts'
  }
  if (
    /\b(?:function|const|let|var)\s+\w+[\s(=]|=>|\bconsole\.(?:log|error)\(|\bimport\s+.*\bfrom\b|\bexport\s+/.test(
      sample
    )
  ) {
    return 'js'
  }
  if (/^#{1,6}\s+\S/m.test(sample) && /^(?:#{1,6}\s|[-*+]\s+\S|>\s+\S)/m.test(sample)) {
    return 'markdown'
  }
  if (
    /(?:^|\n)\s*(?:fi|esac|done)\b/.test(sample) ||
    /^(?:echo|printf|export)\s/.test(trimmed)
  ) {
    return 'shell'
  }
  if (/^[\w.-]+:\s+\S/m.test(sample) && !/[{};]/.test(sample.slice(0, 400))) return 'yaml'
  return 'plain'
}

export function detectLanguage(name, text) {
  const raw = String(text ?? '')
  const base = String(name ?? '')
    .trim()
    .toLowerCase()
    .split(/[\\/]/)
    .pop()
  if (base) {
    const dot = base.lastIndexOf('.')
    const ext = dot > 0 ? base.slice(dot + 1) : ''
    if (ext && EXT_TO_LANG[ext]) return EXT_TO_LANG[ext]
  }
  return sniffLanguage(raw)
}

/* ---------------- 对外入口 ---------------- */

const codeTokenizer = createCodeTokenizer(JS_CONFIG)
const jsxTokenizer = codeTokenizer
const tsTokenizer = createCodeTokenizer(TS_CONFIG)
const tsxTokenizer = tsTokenizer
const jsonTokenizer = createCodeTokenizer(JSON_CONFIG)
const pythonTokenizer = createCodeTokenizer(PYTHON_CONFIG)
const javaTokenizer = createCodeTokenizer(JAVA_CONFIG)
const kotlinTokenizer = createCodeTokenizer(KOTLIN_CONFIG)
const cTokenizer = createCodeTokenizer(C_CONFIG)
const cppTokenizer = createCodeTokenizer(CPP_CONFIG)
const csharpTokenizer = createCodeTokenizer(CSHARP_CONFIG)
const goTokenizer = createCodeTokenizer(GO_CONFIG)
const rustTokenizer = createCodeTokenizer(RUST_CONFIG)
const phpTokenizer = createCodeTokenizer(PHP_CONFIG)
const rubyTokenizer = createCodeTokenizer(RUBY_CONFIG)
const sqlTokenizer = createCodeTokenizer(SQL_CONFIG)
const shellTokenizer = createCodeTokenizer(SHELL_CONFIG)
const luaTokenizer = createCodeTokenizer(LUA_CONFIG)
const cssTokenizer = createCssTokenizer({ scss: false })
const scssTokenizer = createCssTokenizer({ scss: true })
const htmlTokenizer = createMarkupTokenizer(true)
const xmlTokenizer = createMarkupTokenizer(false)
const yamlTokenizer = (line) => tokenizeYamlLine(line)
const markdownTokenizer = (line, state) => tokenizeMarkdownLine(line, state)

const TOKENIZERS = {
  js: codeTokenizer,
  jsx: jsxTokenizer,
  ts: tsTokenizer,
  tsx: tsxTokenizer,
  vue: htmlTokenizer,
  html: htmlTokenizer,
  xml: xmlTokenizer,
  css: cssTokenizer,
  scss: scssTokenizer,
  json: jsonTokenizer,
  python: pythonTokenizer,
  java: javaTokenizer,
  kotlin: kotlinTokenizer,
  c: cTokenizer,
  cpp: cppTokenizer,
  csharp: csharpTokenizer,
  go: goTokenizer,
  rust: rustTokenizer,
  php: phpTokenizer,
  ruby: rubyTokenizer,
  sql: sqlTokenizer,
  shell: shellTokenizer,
  yaml: yamlTokenizer,
  markdown: markdownTokenizer,
  lua: luaTokenizer
}

function createLineState(language) {
  if (language === 'html' || language === 'vue') return createMarkupState(true)
  if (language === 'xml') return createMarkupState(false)
  if (language === 'css' || language === 'scss') return createCssState()
  if (language === 'markdown') return { fence: '' }
  if (language === 'yaml') return {}
  return createCodeState()
}

/**
 * 把文本逐行切分为带类型的 token；未识别语言或超出大小限制时返回 null，由调用方按纯文本渲染。
 * 返回的 lines 与 text.split(/\r\n|\r|\n/) 一一对应（末尾换行会多出一个空行）。
 */
export function highlightText(text, language, options = {}) {
  const lang = language && TOKENIZERS[language] ? language : ''
  if (!lang) return null
  const raw = String(text ?? '')
  const maxLength = options.maxLength || 0
  if (maxLength && raw.length > maxLength) return null
  if (raw === '') return { language: lang, lines: [] }
  const tokenizer = TOKENIZERS[lang]
  const state = createLineState(lang)
  const rawLines = raw.split(/\r\n|\r|\n/)
  const lines = rawLines.map((line) => {
    if (line === '') return []
    try {
      return tokenizer(line, state)
    } catch {
      return [{ text: line, type: 'plain' }]
    }
  })
  return { language: lang, lines }
}
