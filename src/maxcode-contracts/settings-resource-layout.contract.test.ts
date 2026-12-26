import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

const settings = (name: string) => source(`src/components/settings/${name}.tsx`)

describe("resource settings in narrow panes", () => {
  it("keeps agent, provider, and skill names readable beside their actions", () => {
    expect(settings("acp-agent-settings")).toMatch(
      /<h3 className="[^"]*wrap-anywhere[^"]*">\s*\{selectedAgent\.name\}/
    )
    expect(settings("model-provider-settings")).toMatch(
      /className="[^"]*wrap-anywhere[^"]*">\s*\{p\.name\}/
    )
    const skill = settings("skills-settings")
    expect(skill).toContain("@container/detail")
    expect(skill).toMatch(
      /flex-col[^"]*@sm\/detail:flex-row[^"]*">\s*<div[^>]*>\s*<h3 className="[^"]*wrap-anywhere/
    )
  })

  it("sizes the MCP split to the settings pane and scrolls both regions", () => {
    const mcp = settings("mcp-settings")
    expect(mcp).toMatch(
      /grid-rows-\[minmax\(0,2fr\)_minmax\(0,3fr\)\][^"]*@3xl:grid-cols-/
    )
    expect(
      mcp.match(/<section\s+className="[^"]*min-h-0[^"]*overflow-auto/g)
    ).toHaveLength(2)
    expect(source("src/app/globals.css")).toMatch(
      /\[data-settings-surface\] \[data-settings-page\]\s*\{[^}]*container-type:\s*inline-size/
    )
  })

  it("keeps the hub tabs scrollable and unpins narrow matrix columns", () => {
    expect(settings("skill-packs-settings")).toMatch(
      /overflow-x-auto">\s*<TabsList/
    )
    const matrix = settings("skill-agent-matrix")
    expect(matrix).toContain("@container/matrix")
    const labels = matrix.match(
      /<th\b[^>]*className="[^"]*@lg\/matrix:sticky[^"]*"/g
    )
    expect(labels).toHaveLength(2)
    for (const label of labels ?? []) {
      expect(label).not.toMatch(/(?: |")sticky /)
    }
    expect(matrix).toMatch(
      /selectedVisibleIds\.length > 0 && \(\s*<div className="[^"]*flex-wrap/
    )
  })
})
