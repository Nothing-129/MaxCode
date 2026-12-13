import { render, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { replace, desktop, token, redirect } = vi.hoisted(() => ({
  replace: vi.fn(),
  desktop: vi.fn(),
  token: vi.fn(),
  redirect: vi.fn(),
}))

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }))
vi.mock("@/lib/platform", () => ({ isNativeDesktop: desktop }))
vi.mock("@/lib/transport/web-auth", () => ({
  getMaxCodeToken: token,
  redirectToMaxCodeLogin: redirect,
}))

import Page from "@/app/page"
import { source } from "./contract-source"

describe("MaxCode contract: browser entry recovers from expired login", () => {
  const health = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    desktop.mockReturnValue(false)
    token.mockReturnValue("stored-test-token")
    vi.stubGlobal("fetch", health)
  })

  afterEach(() => vi.unstubAllGlobals())

  it("loads a new document and replaces the expired history entry", () => {
    expect(source("src/lib/transport/web-auth.ts")).toContain(
      'window.location.replace("/login")'
    )
  })

  it("uses full login navigation when there is no browser token", () => {
    token.mockReturnValue("")
    render(<Page />)
    expect(redirect).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
    expect(health).not.toHaveBeenCalled()
  })

  it("uses full login navigation when the server rejects the stored token", async () => {
    health.mockResolvedValue(new Response(null, { status: 401 }))
    render(<Page />)
    await waitFor(() => expect(redirect).toHaveBeenCalledOnce())
    expect(replace).not.toHaveBeenCalled()
  })

  it("enters the workspace when the backend is temporarily unavailable", async () => {
    health.mockResolvedValue(new Response(null, { status: 503 }))
    render(<Page />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/workspace"))
    expect(redirect).not.toHaveBeenCalled()
  })

  it("uses desktop-managed login without probing a browser token", () => {
    desktop.mockReturnValue(true)
    render(<Page />)
    expect(replace).toHaveBeenCalledWith("/workspace")
    expect(redirect).not.toHaveBeenCalled()
    expect(token).not.toHaveBeenCalled()
  })
})
