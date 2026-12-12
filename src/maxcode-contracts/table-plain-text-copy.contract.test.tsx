import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import { Streamdown } from "streamdown"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  markdownTableComponents,
  tableDataToPlainText,
} from "@/components/ai-elements/markdown-table"
import zh from "@/i18n/messages/zh-CN.json"
import { source } from "./contract-source"

const markdown = `| 日期 / 版本 | 主要变化 |
| --- | --- |
| **10/23** | 新增 \`/presets\`，支持 [链接](https://example.com) |
| 10/15 | 普通文本 |`

function renderTable(props = {}, content = markdown) {
  return render(
    <NextIntlClientProvider
      locale="zh-CN"
      messages={{ MarkdownTable: zh.MarkdownTable }}
    >
      <Streamdown mode="static" components={markdownTableComponents} {...props}>
        {content}
      </Streamdown>
    </NextIntlClientProvider>
  )
}

function openCopyMenu() {
  fireEvent.keyDown(
    screen.getAllByRole("button", { name: "Copy table" }).slice(-1)[0],
    {
      key: "Enter",
      ctrlKey: false,
      pointerType: "mouse",
    }
  )
}

async function copyPlainText() {
  openCopyMenu()
  fireEvent.click(await screen.findByRole("menuitem", { name: "纯文本" }))
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("table plain text copy contract", () => {
  it("highlights copyable headers on hover without showing an icon", () => {
    renderTable()
    for (const button of screen.getAllByRole("button", { name: /复制单列/ })) {
      expect(button).toBeEmptyDOMElement()
      expect(button).toHaveClass("cursor-pointer", "hover:bg-foreground/5")
      expect(button).not.toHaveClass("cursor-copy")
    }
  })

  it("joins cells with spaces, preserves empty columns and flattens cell line breaks", () => {
    expect(
      tableDataToPlainText({
        headers: ["A", "B", "C"],
        rows: [
          ["one\ntwo", "", "end"],
          ["x", "y", "z"],
        ],
      })
    ).toBe("A   B   C\none two      end\nx   y   z")
  })

  it("copies rendered labels as plain text and retains the existing formats", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const write = vi.fn()
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText, write },
    })
    renderTable()
    await copyPlainText()
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "日期 / 版本   主要变化\n10/23   新增 /presets，支持 链接\n10/15   普通文本"
      )
    )
    expect(write).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole("button", { name: "Copy table" }), {
      key: "Enter",
      ctrlKey: false,
    })
    const menu = await screen.findByRole("menu")
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent)
    ).toEqual(["纯文本", "Markdown", "CSV", "TSV"])
  })

  it("opens CSV and Markdown from a separate download button", () => {
    renderTable()
    fireEvent.click(screen.getByRole("button", { name: "Download table" }))
    expect(screen.getByRole("button", { name: "CSV" })).toBeVisible()
    expect(screen.getByRole("button", { name: "Markdown" })).toBeVisible()
    expect(screen.queryByText("纯文本")).toBeNull()
  })

  it("honors independent controls and hides an empty toolbar", () => {
    const view = renderTable({ controls: { table: { download: false } } })
    expect(screen.queryByRole("button", { name: "Download table" })).toBeNull()
    expect(screen.getByRole("button", { name: "Copy table" })).toBeVisible()
    view.unmount()
    const empty = renderTable({
      controls: { table: { copy: false, download: false, fullscreen: false } },
    })
    expect(empty.container.querySelector("[data-table-actions]")).toBeNull()
  })

  it("keeps the heading controls out of the rich whole-table clipboard payload", async () => {
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(readonly entries: Record<string, Blob>) {}
      }
    )
    const write = vi
      .fn<(items: { entries: Record<string, Blob> }[]) => Promise<void>>()
      .mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write },
    })
    renderTable()
    openCopyMenu()
    fireEvent.click(await screen.findByRole("menuitem", { name: "CSV" }))
    await waitFor(() => expect(write).toHaveBeenCalledOnce())
    const html = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(write.mock.calls[0][0][0].entries["text/html"])
    })
    const table = new DOMParser().parseFromString(html, "text/html")
    expect(
      Array.from(table.querySelectorAll("th"), (cell) => cell.innerHTML)
    ).toEqual(["日期 / 版本", "主要变化"])
    expect(table.querySelectorAll("td")).toHaveLength(4)
  })

  it("offers plain text in fullscreen too", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    renderTable()
    fireEvent.click(screen.getByRole("button", { name: "View fullscreen" }))
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    await copyPlainText()
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce())
  })

  it.each([false, true])(
    "clicking the heading copies only its column body in fullscreen=%s",
    async (fullscreen) => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      const write = vi.fn()
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText, write },
      })
      renderTable()
      if (fullscreen) {
        fireEvent.click(screen.getByRole("button", { name: "View fullscreen" }))
        expect(await screen.findByRole("dialog")).toBeInTheDocument()
      }
      fireEvent.click(
        await screen.findByRole("button", { name: "复制单列 主要变化" })
      )
      await waitFor(() => {
        expect(writeText).toHaveBeenCalledExactlyOnceWith(
          "新增 /presets，支持 链接\n普通文本"
        )
      })
      expect(write).not.toHaveBeenCalled()
      expect(screen.queryByRole("menu")).toBeNull()
    }
  )

  it("distinguishes duplicate and blank headings and keeps empty rows in the copied column", async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    renderTable(
      {},
      `| 名称 | 名称 | |
| --- | --- | --- |
| A | B | C |
| D | | E |
| F | G | H |`
    )
    const headings = screen.getAllByRole("columnheader")
    expect(
      within(headings[2]).getByRole("button", { name: "复制单列" })
    ).toBeInTheDocument()
    const target = within(headings[1]).getByRole("button", {
      name: "复制单列 名称",
    })
    target.focus()
    await user.keyboard("{Enter}")
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith("B\n\nG")
    )
    expect(target).toHaveFocus()
  })

  it("copies a column from a fullscreen heading over HTTP", async () => {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")
    const legacy = Object.getOwnPropertyDescriptor(document, "execCommand")
    const selectedText = vi.fn()
    const execCommand = vi.fn(() => {
      const textarea = document.activeElement as HTMLTextAreaElement
      selectedText(textarea.value, textarea.closest('[role="dialog"]'))
      return true
    })
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    })
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    })
    try {
      renderTable()
      fireEvent.click(screen.getByRole("button", { name: "View fullscreen" }))
      const dialog = await screen.findByRole("dialog")
      fireEvent.click(
        await within(dialog).findByRole("button", {
          name: "复制单列 日期 / 版本",
        })
      )
      await waitFor(() => {
        expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy")
        expect(selectedText).toHaveBeenCalledExactlyOnceWith(
          "10/23\n10/15",
          dialog
        )
      })
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard)
      if (legacy) Object.defineProperty(document, "execCommand", legacy)
      else Reflect.deleteProperty(document, "execCommand")
    }
  })

  it("respects disabled controls and streaming state", () => {
    const view = renderTable({ controls: false })
    expect(screen.queryByRole("button", { name: "Copy table" })).toBeNull()
    expect(screen.queryByRole("button", { name: /复制单列/ })).toBeNull()
    view.unmount()
    const streaming = renderTable({ isAnimating: true })
    expect(screen.getByRole("button", { name: "Copy table" })).toBeDisabled()
    expect(screen.queryByRole("button", { name: /复制单列/ })).toBeNull()
    streaming.unmount()
    renderTable({ controls: { table: { copy: false } } })
    expect(screen.queryByRole("button", { name: /复制单列/ })).toBeNull()
  })

  it("registers the same table renderer for replies and reasoning", () => {
    for (const file of ["message.tsx", "reasoning.tsx"]) {
      expect(source(`src/components/ai-elements/${file}`)).toContain(
        "...markdownTableComponents"
      )
    }
  })
})
