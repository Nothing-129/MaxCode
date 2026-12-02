import { describe, expect, it } from "vitest"
import { source } from "./contract-source"

const viewer = source("src/components/settings/logs-settings.tsx")

describe("settings log viewer", () => {
  it("gives the message its own line until the viewer can fit all columns", () => {
    expect(viewer).toContain("@container/logs")
    expect(viewer).toMatch(/flex-wrap[^"]*@xl\/logs:flex-nowrap/)
    expect(viewer).toMatch(/basis-full[^"]*@xl\/logs:flex-1/)
    expect(viewer).toMatch(/min-w-0 flex-1 truncate[^"]*@xl\/logs:max-w-48/)
  })

  it("allows long diagnostic keys and values to wrap inside the detail row", () => {
    expect(viewer).toMatch(
      /grid-cols-\[fit-content\(45%\)_minmax\(0,1fr\)\][^"]*wrap-anywhere/
    )
  })
})
