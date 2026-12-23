import { readFileSync } from "node:fs"
import { act, renderHook } from "@testing-library/react"
import { expect, it } from "vitest"
import { useFloatingPreviewChat } from "@/hooks/use-floating-preview-chat"

it("floats only a measured narrow split after the divider is released", () => {
  const { result, rerender } = renderHook(useFloatingPreviewChat, {
    initialProps: true,
  })
  const measure = (width: number) => {
    const probe = document.createElement("div")
    Object.defineProperty(probe, "clientWidth", { value: width })
    act(() => result.current.measureSplit(probe))
  }
  expect(result.current.floatingChat).toBe(false)
  act(() => result.current.setDragging(true))
  measure(359)
  expect(result.current.floatingChat).toBe(false)
  act(() => result.current.setDragging(false))
  expect(result.current.floatingChat).toBe(true)
  rerender(false)
  expect(result.current.floatingChat).toBe(false)
  rerender(true)
  expect(result.current.floatingChat).toBe(true)
  measure(360)
  expect(result.current.floatingChat).toBe(false)
})

it("keeps the chat above the full-width preview without a resize handle", () => {
  const layout = readFileSync("src/app/workspace/layout.tsx", "utf8")
  expect(layout).toMatch(
    /useFloatingPreviewChat\(\s*mode === "fusion" && !filesMaximized/
  )
  expect(layout).toContain("fullWidthFiles = filesMaximized || floatingChat")
  expect(layout).toMatch(/floatingChat &&\s*"absolute inset-x-3 bottom-3 z-40/)
  expect(layout).toMatch(/fullWidthFiles &&\s*"absolute inset-0 z-30/)
  expect(layout).toContain('disabled={mode !== "fusion" || fullWidthFiles}')
})
