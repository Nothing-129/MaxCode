import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, describe, expect, it, vi } from "vitest"
import messages from "@/i18n/messages/en.json"
import { ComposerImageThumbnails } from "@/components/chat/composer/composer-image-thumbnails"
import { useComposerAttachments } from "@/components/chat/composer/use-composer-attachments"
import { blobToBase64 } from "@/components/chat/composer/attachment-files"
import { uploadAttachment } from "@/lib/api"

vi.mock("@/components/chat/composer/attachment-files", async (original) => ({
  ...(await original<
    typeof import("@/components/chat/composer/attachment-files")
  >()),
  blobToBase64: vi.fn(),
}))
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  uploadAttachment: vi.fn(),
}))

function Composer() {
  const attach = useComposerAttachments({
    editorRef: { current: null },
    promptCapabilities: { image: true, embedded_context: false },
  })
  return (
    <>
      <button onClick={attach.handleUploadLocalFiles}>Choose</button>
      <button
        disabled={attach.hasUploadingImage}
        data-images={attach.imageAttachments.length}
      >
        Send
      </button>
      <ComposerImageThumbnails
        attachments={attach.imageAttachments}
        onRemove={attach.removeAttachment}
      />
    </>
  )
}

function chooseFiles(...files: File[]) {
  let selection!: Promise<unknown>
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
    this: HTMLInputElement
  ) {
    Object.defineProperty(this, "files", { value: files })
    selection = Promise.resolve(this.onchange!.call(this, new Event("change")))
  })
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <Composer />
    </NextIntlClientProvider>
  )
  fireEvent.click(screen.getByRole("button", { name: "Choose" }))
  return selection
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  vi.restoreAllMocks()
})

describe("returning from the system file picker", () => {
  it("waits to read the image until the returning chat is visible", async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    const image = new File(["bytes"], "hidden.jpg", { type: "image/jpeg" })
    vi.mocked(blobToBase64).mockResolvedValue("Ynl0ZXM=")
    vi.mocked(uploadAttachment).mockResolvedValue({
      path: "/uploads/hidden.jpg",
      name: image.name,
      size: image.size,
      mimeType: image.type,
    })
    try {
      const selection = chooseFiles(image)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1800)
      })
      expect(screen.getByText(image.name)).toBeInTheDocument()
      expect(blobToBase64).not.toHaveBeenCalled()
      hidden.mockReturnValue(false)
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"))
        await vi.advanceTimersByTimeAsync(500)
        await selection
      })
      expect(screen.getByRole("img", { name: image.name })).toBeVisible()
    } finally {
      vi.useRealTimers()
    }
  })

  it("shows a removable image before reading its bytes and keeps it removed when the read finishes", async () => {
    let finishRead!: (data: string) => void
    vi.mocked(blobToBase64).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishRead = resolve
        })
    )
    vi.mocked(uploadAttachment).mockResolvedValue({
      path: "/uploads/screen.jpg",
      name: "screen.jpg",
      size: 5,
      mimeType: "image/jpeg",
    })
    const file = new File(["bytes"], "screen.jpg", { type: "image/jpeg" })
    const selection = chooseFiles(file)
    expect(screen.getByText("screen.jpg")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()
    expect(blobToBase64).not.toHaveBeenCalled()
    expect(screen.queryByRole("img")).not.toBeInTheDocument()
    await waitFor(() => expect(blobToBase64).toHaveBeenCalledWith(file))
    fireEvent.click(screen.getByRole("button", { name: "Remove screen.jpg" }))
    await act(async () => {
      finishRead("Ynl0ZXM=")
      await selection
    })
    await waitFor(() =>
      expect(screen.queryByText("screen.jpg")).not.toBeInTheDocument()
    )
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
  })

  it("keeps the readable image when another selected file cannot be read", async () => {
    const broken = new File(["broken"], "broken.jpg", { type: "image/jpeg" })
    const good = new File(["bytes"], "good.jpg", { type: "image/jpeg" })
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(blobToBase64).mockImplementation(async (file) => {
      if (file === broken) throw new Error("File unavailable")
      return "Ynl0ZXM="
    })
    vi.mocked(uploadAttachment).mockResolvedValue({
      path: "/uploads/good.jpg",
      name: good.name,
      size: good.size,
      mimeType: good.type,
    })
    const selection = chooseFiles(broken, good)
    expect(screen.getByText(broken.name)).toBeInTheDocument()
    expect(screen.getByText(good.name)).toBeInTheDocument()
    await act(async () => {
      await selection
    })
    await waitFor(() =>
      expect(screen.queryByText(broken.name)).not.toBeInTheDocument()
    )
    expect(screen.getByRole("img", { name: good.name })).toBeVisible()
    expect(uploadAttachment).toHaveBeenCalledExactlyOnceWith(good, null)
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
  })

  it("previews the original Electron file and starts uploading before the draft read finishes", async () => {
    vi.stubGlobal("maxcodeElectron", { platform: "darwin" })
    const revoke = vi.fn()
    const create = vi.fn(() => "blob:original")
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = create
        static revokeObjectURL = revoke
      }
    )
    const file = new File(["bytes"], "original.png", { type: "image/png" })
    let finish!: (s: string) => void
    vi.mocked(blobToBase64).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    vi.mocked(uploadAttachment).mockResolvedValue({
      path: "/uploads/original.png",
      name: file.name,
      size: file.size,
      mimeType: file.type,
    })
    const selected = chooseFiles(file)
    expect(create).toHaveBeenCalledWith(file)
    expect(screen.getByRole("img")).toHaveAttribute("src", "blob:original")
    expect(uploadAttachment).toHaveBeenCalledExactlyOnceWith(file, null)
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled()
    await act(async () => {
      finish("Ynl0ZXM=")
      await selected
    })
    expect(revoke).toHaveBeenCalledWith("blob:original")
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "data:image/png;base64,Ynl0ZXM="
    )
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
  })

  it("discards an Electron upload failure even if the preview was readable", async () => {
    vi.stubGlobal("maxcodeElectron", { platform: "darwin" })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const file = new File(["bytes"], "failed.png", { type: "image/png" })
    vi.mocked(blobToBase64).mockResolvedValue("Ynl0ZXM=")
    vi.mocked(uploadAttachment).mockRejectedValue(new Error("Upload failed"))
    const selection = chooseFiles(file)
    await act(async () => {
      await selection
    })
    expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute(
      "data-images",
      "0"
    )
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled()
  })
})

it("lets the Electron tray paint before reading pasted PNG bytes and defers encoding until send", async () => {
  const saveClipboardPng = vi.fn(async () => "/uploads/chat/image.png")
  vi.stubGlobal("maxcodeElectron", { saveClipboardPng })
  const file = new File(["png"], "image.png", { type: "image/png" })
  const bytes = new Uint8Array([112, 110, 103])
  const read = vi.fn(async () => bytes.buffer)
  Object.defineProperty(file, "arrayBuffer", { value: read })
  const encode = vi.fn(() => "cG5n")
  const original = Object.getOwnPropertyDescriptor(
    Uint8Array.prototype,
    "toBase64"
  )
  Object.defineProperty(Uint8Array.prototype, "toBase64", {
    configurable: true,
    value: encode,
  })
  try {
    const { result } = renderHook(
      () =>
        useComposerAttachments({
          editorRef: { current: null },
          attachmentTabId: "chat",
          promptCapabilities: { image: true, embedded_context: false },
        }),
      {
        wrapper: ({ children }) => (
          <NextIntlClientProvider locale="en" messages={messages}>
            {children}
          </NextIntlClientProvider>
        ),
      }
    )
    act(() => {
      result.current.handlePasteFiles({
        clipboardData: { files: [file] },
      } as unknown as ClipboardEvent)
    })
    expect(result.current.imageAttachments[0].previewFile).toBe(file)
    expect(result.current.hasUploadingImage).toBe(true)
    expect(read).not.toHaveBeenCalled()
    await waitFor(() => expect(result.current.hasUploadingImage).toBe(false))
    expect(read).toHaveBeenCalledOnce()
    expect(saveClipboardPng).toHaveBeenCalledExactlyOnceWith(bytes, "chat")
    expect(uploadAttachment).not.toHaveBeenCalled()
    expect(blobToBase64).not.toHaveBeenCalled()
    expect(result.current.hasUploadingImage).toBe(false)
    expect(result.current.imageAttachments[0].previewFile).toBe(file)
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ComposerImageThumbnails
          attachments={result.current.imageAttachments}
          onRemove={vi.fn()}
        />
      </NextIntlClientProvider>
    )
    expect(screen.getByRole("button", { name: "image.png" })).toBeEnabled()
    expect(encode).not.toHaveBeenCalled()
    expect(result.current.imagePromptBlocks()[0]).toMatchObject({
      type: "image",
      data: "cG5n",
      uri: "file:///uploads/chat/image.png",
    })
    result.current.imagePromptBlocks()
    expect(encode).toHaveBeenCalledOnce()
  } finally {
    if (original)
      Object.defineProperty(Uint8Array.prototype, "toBase64", original)
    else Reflect.deleteProperty(Uint8Array.prototype, "toBase64")
  }
})
