import { cleanup, fireEvent, render, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TokensResult } from "shiki"
import { Streamdown, type HighlightOptions } from "streamdown"
import { createCodePlugin, highlightCode } from "@/lib/code-highlighter"
import { markdownTableComponents } from "@/components/ai-elements/markdown-table"
import {
  StreamingBlock,
  StreamingTableBody,
} from "@/components/ai-elements/streaming-table"
import {
  streamingTextComponents,
  rehypeStreamingText,
} from "@/components/ai-elements/streaming-text"
import { defaultRehypePlugins } from "streamdown"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))

afterEach(cleanup)

const themes: [string, string] = ["github-light", "github-dark"]
function highlight(
  code: string,
  isIncomplete: boolean,
  language = "ts",
  styles = themes
) {
  return new Promise<TokensResult>((resolve) => {
    const ready = highlightCode(
      { code, isIncomplete, language, themes: styles },
      resolve
    )
    if (ready) resolve(ready)
  })
}

describe("live Markdown work stays proportional to the changing tail", () => {
  it("continues real Shiki grammars across partial and completed lines without moving any token", async () => {
    const prefix = "const 变量 = '😀'\n".repeat(20)
    const parts = [
      prefix + "/* begin\n  open",
      prefix + "/* begin\n  open text\n\n",
      prefix + "/* begin\n  open text\n\nend */ const item = 1",
      prefix +
        "/* begin\n  open text\n\nend */ const item = 1\n\nconst name = '文本'",
    ]
    const a = await highlight(parts[0], true)
    const b = await highlight(parts[1], true)
    expect(b.tokens[0]).toBe(a.tokens[0])
    for (const code of [
      ...parts,
      prefix + "// corrected\nreturn true",
      parts[2].replace(/\n/g, "\r\n"),
    ]) {
      expect((await highlight(code, true)).tokens).toEqual(
        (await highlight(code, false)).tokens
      )
    }
    for (const [language, styles] of [
      ["python", themes],
      ["ts", ["nord", "github-dark"]],
    ] as const) {
      const code = prefix + "# A comment\nprint(1)"
      const live = await highlight(code, true, language, [...styles])
      const final = await highlight(code, false, language, [...styles])
      expect(live.tokens).toEqual(final.tokens)
    }
  }, 20000)
  it("keeps embedded scripts and multiline strings identical to a full highlight", async () => {
    for (const [language, start, finish] of [
      ["html", "<script>\n/* a comment\n", "*/\nconst x = 42\n</script>"],
      ["python", 's = """\nfirst line\n', 'last line\n"""\nprint(s)'],
      ["tsx", "const view = (\n  <div>\n", "    你好\n  </div>\n)"],
    ]) {
      const prefix = "\n".repeat(260) + start
      await highlight(prefix, true, language)
      const live = await highlight(prefix + finish, true, language)
      const final = await highlight(prefix + finish, false, language)
      expect(live.tokens).toEqual(final.tokens)
    }
  }, 20000)
  it("recognizes growing code from the real Streamdown block component", async () => {
    const plugin = await createCodePlugin()
    const onHighlight = vi.fn((options: HighlightOptions) =>
      plugin.highlight(options)
    )
    const code = { ...plugin, highlight: onHighlight }
    const view = render(
      <Streamdown
        mode="streaming"
        isAnimating
        codeBlockMaxHeight={0}
        plugins={{ code }}
      >
        {"~~~typescript\nconst test=1\n"}
      </Streamdown>
    )
    await waitFor(() => expect(onHighlight).toHaveBeenCalled())
    expect(onHighlight.mock.lastCall?.[0].isIncomplete).toBe(true)
    view.rerender(
      <Streamdown
        mode="streaming"
        isAnimating
        codeBlockMaxHeight={0}
        plugins={{ code }}
      >
        {"~~~typescript\nconst test=1\n~~~"}
      </Streamdown>
    )
    await waitFor(() =>
      expect(onHighlight.mock.lastCall?.[0].isIncomplete).toBe(false)
    )
  })
  const header = "| 标题 | 对齐 |\n|:---|---:|\n"
  function table(count: number) {
    return (
      header +
      Array.from(
        { length: count },
        (_, i) => "| 第 " + i + " 行 | **检查** " + i + " |"
      ).join("\n")
    )
  }
  const originalComponents = {
    ...markdownTableComponents,
    ...streamingTextComponents,
  }
  const components = {
    ...originalComponents,
    tbody: StreamingTableBody,
  }
  const rehypePlugins = [
    ...Object.values(defaultRehypePlugins),
    rehypeStreamingText,
  ]
  const markdown = (text: string, batched = true) => (
    <Streamdown
      mode="streaming"
      isAnimating
      components={batched ? components : originalComponents}
      rehypePlugins={rehypePlugins}
      BlockComponent={batched ? StreamingBlock : undefined}
    >
      {text}
    </Streamdown>
  )
  it("keeps a single scrolling table and preserves earlier text spans as rows are appended", () => {
    const view = render(markdown(table(8)))
    const first = view.container.querySelector("td [data-sd-animate]")
    expect(first).toBeTruthy()
    view.rerender(markdown(table(19)))
    const body = view.container.querySelector("tbody")!
    expect(view.container.querySelectorAll("table")).toHaveLength(1)
    expect(view.container.querySelectorAll("tbody")).toHaveLength(1)
    expect(body.rows).toHaveLength(19)
    expect(body.querySelector("td [data-sd-animate]")).toBe(first)
    const tenth = body.rows[9]
    view.rerender(markdown(table(26)))
    expect(body.rows).toHaveLength(26)
    expect(body.rows[9]).toBe(tenth)
    expect(body.rows[25].textContent).toContain("检查 25")
    view.rerender(markdown(table(17)))
    expect(body.rows.length).toBe(17)
  })
  it("reparses only the unfinished row and additions, including duplicate rows", () => {
    const parsed: string[] = []
    function trackTableInput() {
      return (_: unknown, file: { value: unknown }) => {
        parsed.push(String(file.value))
      }
    }
    const plugins = [...rehypePlugins, trackTableInput]
    const show = (text: string) => (
      <Streamdown
        mode="streaming"
        isAnimating
        components={components}
        rehypePlugins={plugins}
        BlockComponent={StreamingBlock}
      >
        {text}
      </Streamdown>
    )
    const view = render(show(table(20)))
    const first = view.container.querySelector("tr")
    expect(parsed.some((part) => part.includes("第 0 行"))).toBe(true)
    parsed.length = 0
    view.rerender(show(table(22)))
    expect(parsed.join("")).not.toContain("第 0 行")
    expect(parsed.join("")).toContain("第 21 行")
    expect(view.container.querySelector("tr")).toBe(first)
    const duplicate = "\n| same | same |"
    for (let index = 1; index <= 5; index++) {
      view.rerender(show(table(22) + duplicate.repeat(index)))
      expect(view.container.querySelectorAll("tbody tr")).toHaveLength(
        22 + index
      )
    }
    view.rerender(show(table(22).replace("第 1 行", "已更正")))
    expect(view.container.textContent).toContain("已更正")
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(22)
  })
  it("follows duplicate rows until the reader scrolls up in the table", async () => {
    const same = "\n| same | same |"
    const view = render(markdown(table(20) + same))
    const viewport = view.container.querySelector("table")!.parentElement!
    let height = 600
    Object.defineProperties(viewport, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 200 },
    })
    await waitFor(() => expect(viewport.scrollTop).toBe(height))
    height += 30
    view.rerender(markdown(table(20) + same.repeat(2)))
    await waitFor(() => expect(viewport.scrollTop).toBe(height))
    viewport.scrollTop = 100
    fireEvent.scroll(viewport)
    height += 30
    view.rerender(markdown(table(20) + same.repeat(3)))
    await new Promise(requestAnimationFrame)
    expect(viewport.scrollTop).toBe(100)
    viewport.scrollTop = height - viewport.clientHeight
    fireEvent.scroll(viewport)
    height += 30
    view.rerender(markdown(table(20) + same.repeat(4)))
    await waitFor(() => expect(viewport.scrollTop).toBe(height))
  })
  it("matches the original parser for table alignment, partial rows, links, escapes and subsequent prose", () => {
    const view = render(markdown(""))
    const original = render(markdown("", false))
    for (const suffix of [
      "",
      "\n| partial | **bold",
      "\n| one cell |\n| a | b | extra |\n| end |",
      "\n| a | $x^2$ |\n| b | **bold** |",
      "\n| x | a \\| b |",
      "\n| [link](https://example.org) | text |",
      "\n\n# Next",
      "\n| <b>x</b> | ok |",
      "\n| x | \u0060a\u0060 |",
      "\nnot a pipe",
    ]) {
      const text = table(21) + suffix
      view.rerender(markdown(text))
      original.rerender(markdown(text, false))
      expect(view.container.querySelector("tbody")!.innerHTML).toBe(
        original.container.querySelector("tbody")!.innerHTML
      )
      expect(view.container.textContent).toBe(original.container.textContent)
    }
  })
})
