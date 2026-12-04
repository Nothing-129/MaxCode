import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, it, expect } from "vitest"

const fileTabBar = readFileSync(
  resolve(process.cwd(), "src/components/files/file-workspace-tab-bar.tsx"),
  "utf8"
)

describe("tab trackpad click vs drag", () => {
  it("never lets Motion's pointer listener arm a drag on click", () => {
    // dragListener={!isCoarsePointer} started a reorder after ~3px, which a
    // Mac trackpad click routinely exceeds — the tab lifts and the close
    // button's click is swallowed. Both strips must own activation themselves.
    expect(fileTabBar).toContain("dragListener={false}")
    expect(fileTabBar).toMatch(
      /onPointerDown=\{\(event\) => \{\s*event\.stopPropagation\(\)/
    )
  })
})

describe("file tab open in VS Code", () => {
  it("offers the existing openInCode host action from the tab menu", () => {
    expect(fileTabBar).toContain('openInCodeText={t("openInCode")}')
    expect(fileTabBar).toMatch(/openInCode\(path\)/)
    expect(fileTabBar).toContain("openInCodeFailed")
    expect(fileTabBar).toContain("VSCodeIcon")
  })
})
