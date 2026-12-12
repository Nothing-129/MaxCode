/// <reference lib="es2021.weakref" />
import type {
  BundledLanguage,
  BundledTheme,
  Highlighter,
  ThemeRegistrationAny,
  TokensResult,
} from "shiki"
import type {
  CodeHighlighterPlugin,
  HighlightOptions,
  ThemeInput,
} from "streamdown"

type HighlightRequest = Omit<HighlightOptions, "language"> & {
  language: string
  signal?: AbortSignal
}
type Callback = (result: TokensResult) => void

export const HIGHLIGHT_LIMITS = {
  cacheBytes: 16 * 1024 * 1024,
  cacheEntries: 128,
  inFlight: 16,
  // Legacy callers without a lifecycle cannot wait indefinitely in bulk.
  detachedWaiters: 128,
  // Same ceilings as the file source view (`SOURCE_VIEW_MAX_BYTES`/`_LINES`),
  // so every file it agrees to show is still highlighted.
  codeLength: 512 * 1024,
  lines: 5_000,
} as const

export const DEFAULT_CODE_THEMES: [ThemeInput, ThemeInput] = [
  "github-light",
  "github-dark",
]

const cache = new Map<string, { result: TokensResult; bytes: number }>()
const pending = new Map<
  string,
  { callbacks: Set<Callback>; cacheResult: boolean; prefetch: boolean }
>()
const loading = new Map<string, Promise<void>>()
// Only mounted subscribers wait here, without token trees or duplicate cache
// keys. Their cleanup removes them when a view unmounts or streaming advances.
const waiting = new Set<() => void>()
let detachedWaiters = 0
let retryScheduled = false
let cacheBytes = 0
let shikiPromise: Promise<typeof import("shiki")> | undefined
let highlighterPromise: Promise<Highlighter> | undefined

function loadShiki() {
  shikiPromise ??= import("shiki").catch((error) => {
    shikiPromise = undefined
    throw error
  })
  return shikiPromise
}

function getHighlighter() {
  // One engine and one copy of each theme, shared by Markdown and tool/file
  // code views. Importing this module does not eagerly load Shiki.
  highlighterPromise ??= loadShiki()
    .then(({ createHighlighter }) =>
      createHighlighter({ langs: [], themes: [] })
    )
    .catch((error) => {
      highlighterPromise = undefined
      throw error
    })
  return highlighterPromise
}

function once(key: string, load: () => Promise<void>) {
  const existing = loading.get(key)
  if (existing) return existing
  const task = load().finally(() => loading.delete(key))
  loading.set(key, task)
  return task
}

function cacheKey({ code, language, themes }: HighlightRequest) {
  // Full content prevents two snippets with equal lengths and ends from
  // incorrectly sharing tokens. The key's storage counts against the budget.
  // The JSON tuple is self-delimiting. Keep the (often very large) source
  // verbatim rather than escaping every quote/newline on every cache lookup.
  return JSON.stringify([language, themes]) + code
}

function read(key: string) {
  const entry = cache.get(key)
  if (!entry) return null
  cache.delete(key)
  cache.set(key, entry)
  return entry.result
}

function remember(key: string, result: TokensResult) {
  let bytes = key.length * 2 + 128
  for (const line of result.tokens) {
    bytes += 24
    for (const token of line) {
      bytes += 192 + token.content.length * 2
      for (const [name, value] of Object.entries(token.htmlStyle ?? {})) {
        bytes += 48 + (name.length + String(value).length) * 2
      }
    }
  }
  // A single large result must not evict the entire cache and then exceed it.
  if (bytes > HIGHLIGHT_LIMITS.cacheBytes) return
  const previous = cache.get(key)
  if (previous) {
    cacheBytes -= previous.bytes
    cache.delete(key)
  }
  while (
    cache.size >= HIGHLIGHT_LIMITS.cacheEntries ||
    cacheBytes + bytes > HIGHLIGHT_LIMITS.cacheBytes
  ) {
    const oldest = cache.entries().next().value
    if (!oldest) break
    cache.delete(oldest[0])
    cacheBytes -= oldest[1].bytes
  }
  cache.set(key, { result, bytes })
  cacheBytes += bytes
}

export function rawCodeTokens(code: string): TokensResult {
  return {
    fg: "inherit",
    bg: "transparent",
    tokens: code
      .split("\n")
      .map((content) =>
        content ? [{ content, color: "inherit", offset: 0 }] : []
      ),
  }
}

function canHighlight(code: string) {
  if (code.length > HIGHLIGHT_LIMITS.codeLength) return false
  let lines = 1
  for (let i = code.indexOf("\n"); i !== -1; i = code.indexOf("\n", i + 1)) {
    if (++lines > HIGHLIGHT_LIMITS.lines) return false
  }
  return true
}

export function getCachedHighlightedCode(options: HighlightRequest) {
  return canHighlight(options.code) ? read(cacheKey(options)) : null
}

type TokenizeOptions = {
  lang: BundledLanguage | "text"
  themes: {
    light: BundledTheme | ThemeRegistrationAny
    dark: BundledTheme | ThemeRegistrationAny
  }
}

// A live fence can grow by a fraction of a line per paint. Keep just one
// opportunistic checkpoint, never a cache of all the source prefixes.
// Collection, edits and switching streams can always fall back to Shiki.
type FenceCheckpoint = {
  prefix: string
  syntax: string
  lines: TokensResult["tokens"]
  state: NonNullable<TokensResult["grammarState"]>
}
// Keep the checkpoint alive while React is displaying the result, without
// keeping either object alive after the view is replaced or unmounted.
const liveResults = new WeakMap<TokensResult, FenceCheckpoint>()
let lastResult: WeakRef<TokensResult> | undefined

function tokenizeLiveFence(
  highlighter: Highlighter,
  code: string,
  options: TokenizeOptions
): TokensResult {
  const end = code.lastIndexOf("\n") + 1
  if (
    end < 256 ||
    typeof WeakRef === "undefined" ||
    options.lang === "text" ||
    typeof options.themes.light !== "string" ||
    typeof options.themes.dark !== "string" ||
    code.includes("\r")
  ) {
    return highlighter.codeToTokens(code, options)
  }
  const syntax = JSON.stringify(options)
  const visible = lastResult?.deref()
  let previous = visible && liveResults.get(visible)
  if (
    previous &&
    (syntax !== previous.syntax || !code.startsWith(previous.prefix))
  ) {
    previous = undefined
  }
  // Reuse the grammar stack for both themes (including multi-line comments,
  // strings and embedded languages). Shiki's offsets are local to the input.
  function segment(
    start: number,
    stop: number,
    state?: TokensResult["grammarState"]
  ) {
    const result = highlighter.codeToTokens(code.slice(start, stop), {
      ...options,
      grammarState: state,
    })
    if (start) {
      for (const line of result.tokens) {
        for (const token of line) token.offset += start
      }
    }
    return result
  }
  const start = previous?.prefix.length ?? 0
  if (!previous || end > start) {
    // Do not feed the separator itself to Shiki: that adds an empty line.
    const head = segment(start, end - 1, previous?.state)
    if (!head.grammarState) return highlighter.codeToTokens(code, options)
    previous = {
      prefix: code.slice(0, end),
      syntax,
      state: head.grammarState,
      lines: previous ? previous.lines.concat(head.tokens) : head.tokens,
    }
  }
  const tail = segment(end, code.length, previous.state)
  const result = { ...tail, tokens: previous.lines.concat(tail.tokens) }
  liveResults.set(result, previous)
  lastResult = new WeakRef(result)
  return result
}

function requestHighlight(
  options: HighlightRequest,
  callback?: Callback
): TokensResult | null | "busy" {
  if (!canHighlight(options.code)) return rawCodeTokens(options.code)
  const key = cacheKey(options)
  const cached = read(key)
  if (cached) return cached
  const existing = pending.get(key)
  if (existing) {
    if (callback) existing.callbacks.add(callback)
    else existing.prefetch = true
    existing.cacheResult ||= !options.isIncomplete
    return null
  }
  // Bound requests waiting for a cold grammar/engine too, not just results.
  if (pending.size >= HIGHLIGHT_LIMITS.inFlight) {
    return "busy"
  }
  const request = {
    callbacks: new Set(callback ? [callback] : []),
    cacheResult: !options.isIncomplete,
    prefetch: !callback,
  }
  pending.set(key, request)
  void (async () => {
    let result: TokensResult
    try {
      const [shiki, highlighter] = await Promise.all([
        loadShiki(),
        getHighlighter(),
      ])
      const name = options.language.trim().toLowerCase()
      const info = shiki.bundledLanguagesInfo.find(
        (entry) => entry.id === name || entry.aliases?.includes(name)
      )
      const language = info ? (info.id as BundledLanguage) : "text"
      // Streamdown deliberately declares permissive structural theme types;
      // its custom-theme objects are passed through to Shiki at this boundary.
      const themes = options.themes as [
        BundledTheme | ThemeRegistrationAny,
        BundledTheme | ThemeRegistrationAny,
      ]
      await Promise.all([
        ...(language !== "text" &&
        !highlighter.getLoadedLanguages().includes(language)
          ? [
              once(`language:${language}`, () =>
                highlighter.loadLanguage(language)
              ),
            ]
          : []),
        ...themes.map((theme) => {
          if (
            typeof theme === "string" &&
            highlighter.getLoadedThemes().includes(theme)
          ) {
            return undefined
          }
          return once(`theme:${JSON.stringify(theme)}`, () =>
            highlighter.loadTheme(theme)
          )
        }),
      ])
      // A streaming update or unmount can dispose the last subscriber while
      // the engine/grammar is loading. Do not tokenize that obsolete prefix.
      if (!request.prefetch && request.callbacks.size === 0) return
      const tokenizeOptions = {
        lang: language,
        themes: { light: themes[0], dark: themes[1] },
      } satisfies TokenizeOptions
      result = options.isIncomplete
        ? tokenizeLiveFence(highlighter, options.code, tokenizeOptions)
        : highlighter.codeToTokens(options.code, tokenizeOptions)
      // Incomplete blocks are superseded on the next streaming batch. Keeping
      // every prefix turns one growing block into quadratic retained tokens.
      if (request.cacheResult) remember(key, result)
    } catch (error) {
      console.error("Failed to highlight code:", error)
      result = rawCodeTokens(options.code)
    } finally {
      pending.delete(key)
      scheduleRetries()
    }
    for (const listener of request.callbacks) {
      try {
        listener(result)
      } catch (error) {
        console.error("Failed to deliver highlighted code:", error)
      }
    }
    request.callbacks.clear()
  })()
  return null
}

function scheduleRetries() {
  if (retryScheduled || waiting.size === 0) return
  retryScheduled = true
  queueMicrotask(() => {
    retryScheduled = false
    let remaining = HIGHLIGHT_LIMITS.inFlight
    while (
      remaining-- > 0 &&
      pending.size < HIGHLIGHT_LIMITS.inFlight &&
      waiting.size > 0
    ) {
      const retry = waiting.values().next().value!
      waiting.delete(retry)
      try {
        retry()
      } catch (error) {
        console.error("Failed to deliver highlighted code:", error)
      }
    }
    if (pending.size < HIGHLIGHT_LIMITS.inFlight) scheduleRetries()
  })
}

export function highlightCode(
  options: HighlightRequest,
  callback?: Callback
): TokensResult | null {
  return startHighlight(options, callback).result
}

function startHighlight(options: HighlightRequest, callback?: Callback) {
  const signal = options.signal
  if (signal?.aborted) {
    return { result: rawCodeTokens(options.code), cancel: () => {} }
  }
  let active = true
  let detached = false
  const cancel = () => {
    active = false
    waiting.delete(retry)
    if (detached) {
      detachedWaiters--
      detached = false
    }
    signal?.removeEventListener("abort", cancel)
    for (const request of pending.values()) request.callbacks.delete(deliver)
  }
  const deliver: Callback = (result) => {
    if (!active) return
    cancel()
    callback?.(result)
  }
  const retry = () => {
    if (!active) return
    const result = requestHighlight(options, deliver)
    if (result === "busy") {
      waiting.add(retry)
    } else if (result) {
      deliver(result)
    }
  }
  const result = requestHighlight(options, callback ? deliver : undefined)
  if (result === "busy" && callback) {
    // Markdown and code views supply an AbortSignal: one waiter belongs to
    // one live view, removed on streaming replacement/unmount, and no token
    // tree or duplicate key is queued. There is no historical-prefix backlog.
    // Keep callback-only callers bounded too; app views use the lifecycle path.
    if (signal || detachedWaiters < HIGHLIGHT_LIMITS.detachedWaiters) {
      if (!signal) {
        detached = true
        detachedWaiters++
      }
      waiting.add(retry)
    } else {
      cancel()
    }
  }
  if (result !== null && result !== "busy") cancel()
  if (active && callback)
    signal?.addEventListener("abort", cancel, { once: true })
  return {
    result: result === "busy" ? rawCodeTokens(options.code) : result,
    cancel,
  }
}

export function subscribeHighlightedCode(
  options: HighlightRequest,
  callback: Callback
) {
  const abort = new AbortController()
  const onAbort = () => abort.abort()
  options.signal?.addEventListener("abort", onAbort, { once: true })
  if (options.signal?.aborted) abort.abort()
  const subscription = startHighlight(
    { ...options, signal: abort.signal },
    callback
  )
  if (subscription.result && !abort.signal.aborted)
    callback(subscription.result)
  return () => {
    options.signal?.removeEventListener("abort", onAbort)
    abort.abort()
    subscription.cancel()
  }
}

export function getCodeHighlightStats() {
  return {
    entries: cache.size,
    estimatedBytes: cacheBytes,
    inFlight: pending.size,
    waiting: waiting.size,
  }
}

export async function createCodePlugin(): Promise<CodeHighlighterPlugin> {
  const { bundledLanguagesInfo } = await loadShiki()
  const languages = new Set(
    bundledLanguagesInfo.flatMap(({ id, aliases }) => [id, ...(aliases ?? [])])
  )
  return {
    name: "shiki",
    type: "code-highlighter",
    highlight: highlightCode,
    supportsLanguage: (language) =>
      languages.has(language.trim().toLowerCase()),
    getSupportedLanguages: () => bundledLanguagesInfo.map(({ id }) => id),
    getThemes: () => DEFAULT_CODE_THEMES,
  }
}
