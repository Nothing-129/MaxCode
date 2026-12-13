"use client"

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import type { Components } from "streamdown"
import { ImageOff, Loader2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { useNearViewport } from "@/hooks/use-near-viewport"
import { readFileBase64, readWorkspaceFileBase64 } from "@/lib/api"
import {
  createLocalImageLoader,
  resolveLocalImage,
  resolveExternalImage,
} from "@/lib/markdown-local-image"
import {
  ImageActions,
  useImageActions,
} from "@/components/message/image-actions"
import { ImagePreviewDialog } from "@/components/ui/image-preview-dialog"

type ImageScope = {
  root: string
  load: ReturnType<typeof createLocalImageLoader>
  loadExternal: ReturnType<typeof createLocalImageLoader>
}
const LocalImageContext = createContext<ImageScope | null>(null)

/** Scope belongs to this transcript, never the globally active folder. */
export function MarkdownImageProvider({
  rootPath,
  children,
}: {
  rootPath: string | null
  children: ReactNode
}) {
  const scope = useMemo(
    () =>
      rootPath
        ? {
            root: rootPath,
            load: createLocalImageLoader(rootPath, readWorkspaceFileBase64),
            // Explicit absolute image paths load automatically outside the root too.
            loadExternal: createLocalImageLoader(
              rootPath,
              (_, path, max, thumbnail) =>
                thumbnail
                  ? readFileBase64(path, max, true)
                  : readFileBase64(path, max)
            ),
          }
        : null,
    [rootPath]
  )
  return (
    <LocalImageContext.Provider value={scope}>
      {children}
    </LocalImageContext.Provider>
  )
}

/** Resolve local previews against the transcript that contains them. */
export function useTranscriptRoot(): string | null {
  return useContext(LocalImageContext)?.root ?? null
}

function LocalMarkdownImage({
  source,
  alt,
  linked,
}: {
  source: string
  alt: string
  linked: boolean
}) {
  const scope = useContext(LocalImageContext)
  const local = scope && resolveLocalImage(source, scope.root)
  const target = local ?? (scope && resolveExternalImage(source, scope.root))
  const label = alt || target?.name || source
  if (!scope || !target) {
    return (
      <span
        role="img"
        aria-label={label}
        className="inline-flex items-center gap-1.5 text-muted-foreground"
      >
        <ImageOff aria-hidden="true" className="size-4 shrink-0" />
        <span className="wrap-anywhere">{label}</span>
      </span>
    )
  }
  return (
    <ResolvedMarkdownImage
      key={JSON.stringify([scope.root, target.path])}
      target={target}
      label={label}
      linked={linked}
      load={local ? scope.load : scope.loadExternal}
    />
  )
}

function ResolvedMarkdownImage({
  target,
  label,
  linked,
  load,
}: {
  target: NonNullable<ReturnType<typeof resolveLocalImage>>
  label: string
  linked: boolean
  load: ImageScope["load"]
}) {
  const { path, mime, name } = target
  const t = useTranslations("Folder.chat.messageList")
  const { canCopy, copy, download } = useImageActions()
  const [placeholder, setPlaceholder] = useState<HTMLSpanElement | null>(null)
  const near = useNearViewport(placeholder)
  const [attempt, setAttempt] = useState(0)
  const [inline, setInline] = useState<string | null>()
  const [open, setOpen] = useState(false)
  const [original, setOriginal] = useState<string | null>(null)

  useEffect(() => {
    if (!near) return
    let active = true
    void load(path, true).then((result) => {
      if (active) setInline(result)
    })
    return () => {
      active = false
    }
  }, [near, load, path, attempt])

  // Small images, animations and older servers return the original base64.
  // A resized response carries the thumbnail's own data URL.
  const thumbnail = inline?.startsWith("data:image/") === true
  const originalError = t("localImageFailed")
  useEffect(() => {
    if (!open || !thumbnail || original) return
    let active = true
    void load(path).then((result) => {
      if (!active) return
      if (result) setOriginal(result)
      else {
        setOpen(false)
        toast.error(originalError)
      }
    })
    return () => {
      active = false
    }
  }, [open, thumbnail, original, load, path, originalError])

  if (inline === null) {
    return (
      <span className="inline-flex max-w-full flex-col items-start gap-1 text-muted-foreground">
        <span
          role="img"
          aria-label={label}
          className="inline-flex items-center gap-1.5"
        >
          <ImageOff aria-hidden="true" className="size-4 shrink-0" />
          {label}
        </span>
        <span className="text-xs">{t("localImageFailed")}</span>
        <code className="max-w-full wrap-anywhere text-xs">{path}</code>
        <button
          type="button"
          className="cursor-pointer text-sm underline underline-offset-4"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setInline(undefined)
            setAttempt((value) => value + 1)
          }}
        >
          {t("retryLocalImage")}
        </button>
      </span>
    )
  }
  if (!inline) {
    return (
      <span
        ref={setPlaceholder}
        role="status"
        className="inline-flex aspect-video w-96 max-w-full items-center justify-center gap-1.5 text-muted-foreground"
      >
        {near && (
          <Loader2
            aria-hidden="true"
            className="size-4 shrink-0 animate-spin"
          />
        )}
        <span className="wrap-anywhere">{label}</span>
      </span>
    )
  }

  const image = {
    name,
    mime_type: mime,
    data: thumbnail ? (original ?? "") : inline,
    uri: null,
  }
  const readOriginal =
    thumbnail && !original
      ? async () => {
          const data = await load(path)
          if (!data) throw new Error(t("localImageFailed"))
          return data
        }
      : undefined
  const src = thumbnail ? inline : `data:${mime};base64,${inline}`
  const picture = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={label}
      decoding="async"
      className="h-auto max-h-96 max-w-full object-contain"
      onError={() => setInline(null)}
      onContextMenu={(event) => {
        // Plain HTTP relies on the browser's native image menu. Open the
        // original before letting that menu save or copy pixels from it.
        if (thumbnail && !canCopy) {
          event.preventDefault()
          setOpen(true)
        }
      }}
    />
  )
  return (
    <>
      <ImageActions
        image={image}
        readOriginal={readOriginal}
        as="span"
        className="inline-block max-w-full align-middle"
      >
        {linked ? (
          picture
        ) : (
          <button
            type="button"
            className="inline-block max-w-full cursor-zoom-in"
            aria-label={label}
            onClick={() => setOpen(true)}
          >
            {picture}
          </button>
        )}
      </ImageActions>
      <ImagePreviewDialog
        src={original ? `data:${mime};base64,${original}` : src}
        alt={label}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setOriginal(null)
        }}
        onDownload={() => void download(image, readOriginal)}
        onCopy={canCopy ? () => void copy(image, readOriginal) : undefined}
        copyLabel={t("copyImage")}
        downloadLabel={t("downloadImage")}
        renderImage={(preview) => (
          <ImageActions image={image} readOriginal={readOriginal}>
            {preview}
          </ImageActions>
        )}
      />
    </>
  )
}

function MarkdownImageSpan({
  // The parser node is not a DOM attribute.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  node: _node,
  children,
  ...props
}: ComponentProps<"span"> & {
  node?: unknown
  "data-maxcode-local-image"?: string
  "data-maxcode-image-linked"?: string
}) {
  // Non-empty, not merely present: `remarkLocalImages` only ever emits a
  // destination it already parsed, so a valueless attribute can only come from
  // author-written raw HTML — leave that span as the plain text it is instead
  // of decorating it with a broken-image icon.
  const source = props["data-maxcode-local-image"]
  if (source) {
    return (
      <LocalMarkdownImage
        source={source}
        alt={typeof children === "string" ? children : ""}
        linked={props["data-maxcode-image-linked"] === "true"}
      />
    )
  }
  return <span {...props}>{children}</span>
}

export const markdownLocalImageComponents: Components = {
  span: MarkdownImageSpan as Components["span"],
}
