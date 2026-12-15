"use client"

import type { ComponentProps, MouseEvent } from "react"
import { useCallback, useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import {
  Check,
  Copy,
  FileText,
  Globe,
  Mail,
  Phone,
  type LucideIcon,
} from "lucide-react"
import type { Components, LinkSafetyModalProps } from "streamdown"

import { ReferenceBadge } from "@/components/chat/composer/badges/reference-badge"
import {
  parseMaxCodeReferenceUri,
  parseFilePathReferenceUri,
} from "@/components/chat/composer/reference-uri"
import { FileReferenceActions } from "@/components/message/file-reference-actions"
import { BrowserLink } from "@/components/ui/browser-link"
import type { ReferenceAttrs } from "@/components/chat/composer/types"
import { classifyResourceKind, type ResourceKind } from "@/lib/resource-kind"
import { cn, copyTextToClipboard } from "@/lib/utils"
import {
  FilePathLink,
  openExternalTab,
  openLinkWithSafety,
  parseLocalFileTarget,
  useStreamdownLinkSafety,
} from "./link-safety"

import {
  SharedFileLink,
  useSharedFile,
} from "@/components/conversations/shared-file"
import { CodexFollowup, decodeCodexFollowup } from "./codex-followup"
import { markdownNodeText as nodeText } from "./markdown-node-text"

const RESOURCE_KIND_ICON: Record<ResourceKind, LucideIcon> = {
  file: FileText,
  web: Globe,
  email: Mail,
  phone: Phone,
}

// Streamdown swaps the href of a not-yet-closed markdown link with this
// sentinel while the message is still streaming.
const INCOMPLETE_LINK = "streamdown:incomplete-link"
const PUBLIC_EXTERNAL_PROTOCOL = /^(?:https?:|mailto:|tel:)/i

type MarkdownLinkProps = ComponentProps<"a"> & {
  // react-markdown passes the originating hast node; it must not reach the DOM.
  node?: unknown
}

/**
 * Anchor override for markdown rendered by `<Streamdown>` (chat messages and
 * reasoning blocks). It mirrors Streamdown's built-in link element — a
 * `<button>` whose clicks are routed through the shared link-safety config
 * (file → workspace panel, http(s) → browser, mailto/tel → OS handler) plus
 * its modal hook — and additionally prepends a small type icon so users can
 * tell at a glance whether an address is a file, a web link, an email, or a
 * phone number.
 *
 * Overriding `components.a` is the right layer for this: the icon is a React
 * node, so it must be injected after rehype-sanitize (which would strip an
 * element/attribute added upstream in a remark/rehype plugin).
 */
export function MarkdownLink({
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  node,
  href,
  children,
  className,
  ...rest
}: MarkdownLinkProps) {
  const linkSafety = useStreamdownLinkSafety()
  const [modalOpen, setModalOpen] = useState(false)

  const isIncomplete = href === INCOMPLETE_LINK

  // Deliberately NOT async: `openLinkWithSafety` opens the tab inside this
  // handler's own call stack, because awaiting the (synchronous) safety verdict
  // costs the user gesture that WebKit's popup blocker requires — see #410.
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (!href || isIncomplete) return
      event.preventDefault()
      openLinkWithSafety(href, linkSafety, () => setModalOpen(true))
    },
    [href, isIncomplete, linkSafety]
  )

  // No usable href: render an inert anchor, matching Streamdown's fallback.
  if (!href) {
    return (
      <a
        className={cn(
          "wrap-anywhere font-medium text-primary underline",
          className
        )}
        {...rest}
      >
        {children}
      </a>
    )
  }

  // A maxcode:// reference link renders as an inline badge, mirroring the
  // composer's reference chips for commits and agents, plus the inert
  // `maxcode://embedded/…` badge a path-less pasted attachment serializes to (its
  // bytes travel out of band, so it has no openable target). The same parser the
  // editor uses on draft restore recovers refType/id/meta from the uri; the link
  // text is the label.
  if (!isIncomplete && /^(?:maxcode|codeg):/i.test(href)) {
    // A path-bearing `maxcode://file/…` reference — an autolinked plain-text
    // path (remark-autolink-local-paths). Same chip look as the file badges
    // below, but the click routes through FilePathLink, which resolves
    // folder-relative / `~` / `./` paths the way tool-call paths resolve; a
    // plain href cannot carry those forms through Streamdown's URL
    // normalization unharmed. The menu takes the decoded path directly.
    const filePath = parseFilePathReferenceUri(href)
    if (filePath !== null) {
      const fileData: ReferenceAttrs = {
        refType: "file",
        id: filePath,
        label: nodeText(children) || filePath,
        uri: href,
        meta: { fileKind: "file" },
      }
      return (
        <FileReferenceActions path={filePath}>
          <FilePathLink
            filePath={filePath}
            title={filePath}
            className="inline max-w-full align-baseline"
          >
            <ReferenceBadge data={fileData} appearance="file-link" />
          </FilePathLink>
        </FileReferenceActions>
      )
    }

    const label = nodeText(children)
    const reference = parseMaxCodeReferenceUri(href, label)
    if (reference?.refType === "session") {
      return <span>{label ? children : reference.label}</span>
    }
    if (reference) return <ReferenceBadge data={reference} />
  }

  const kind = isIncomplete ? null : classifyResourceKind(href)
  const Icon = kind ? RESOURCE_KIND_ICON[kind] : null

  const modalProps: LinkSafetyModalProps = {
    url: href,
    isOpen: modalOpen,
    onClose: () => setModalOpen(false),
    onConfirm: () => openExternalTab(href),
  }

  // A file reference — a `file://` uri (rewritten to a local path by
  // remark-file-uri-links before it reaches us) or a bare local path — renders
  // as an inline file badge, visually matching the composer's `@`-file chips and
  // the inline commit/agent badges above, while staying clickable: the
  // same link-safety flow (`handleClick` → modal → `useOpenLinkOrFile`) opens it
  // in the workspace file panel.
  //
  // Keep link text on the prose baseline. Image glyphs align independently;
  // translating the whole button also moves/rasterizes its text off baseline.
  if (kind === "file") {
    // Hover text shows the path the opener will actually use, not the raw
    // sanitized href — a Windows path reaches us percent-encoded and
    // slash-prefixed (`/C:%5Crepo%5Ca.png`), which reads as a broken path.
    // `ReferenceBadge` renders `uri` as its own title and uses it for nothing
    // else, so both tooltips resolve from the same value. The `:line` suffix is
    // re-appended because the parser splits it off into its own field.
    const target = parseLocalFileTarget(href)
    const displayPath = target
      ? `${target.path}${target.line ? `:${target.line}` : ""}`
      : href
    const fileData: ReferenceAttrs = {
      refType: "file",
      id: href,
      label: nodeText(children) || href,
      uri: displayPath,
      meta: { fileKind: "file" },
    }
    return (
      <>
        {/* Right-clicking the badge opens its actions (reveal in file manager /
            copy paths); a left click still opens the file. */}
        <FileReferenceActions target={href}>
          <button
            type="button"
            data-resource-kind="file"
            title={displayPath}
            onClick={handleClick}
            className="inline max-w-full cursor-pointer appearance-none align-baseline text-left leading-[inherit] hover:opacity-80"
          >
            <ReferenceBadge data={fileData} appearance="file-link" />
          </button>
        </FileReferenceActions>
        {linkSafety.renderModal ? linkSafety.renderModal(modalProps) : null}
      </>
    )
  }

  const link = (
    <button
      type="button"
      data-incomplete={isIncomplete}
      data-streamdown="link"
      aria-label={nodeText(children) || undefined}
      data-resource-kind={kind ?? undefined}
      title={isIncomplete ? undefined : href}
      onClick={handleClick}
      className={cn(
        "wrap-anywhere appearance-none text-left font-medium text-primary underline",
        !isIncomplete && "cursor-pointer",
        className
      )}
    >
      {Icon ? (
        <Icon
          aria-hidden="true"
          className="mr-0.5 inline size-[1em] align-[-0.15em] opacity-80"
        />
      ) : null}
      {children}
    </button>
  )
  return (
    <>
      {kind === "web" ? (
        <span className="inline-flex max-w-full items-baseline align-baseline">
          {link}
          <WebLinkCopyIcon key={href} href={href} />
        </span>
      ) : (
        link
      )}
      {linkSafety.renderModal ? linkSafety.renderModal(modalProps) : null}
    </>
  )
}

function WebLinkCopyIcon({ href }: { href: string }) {
  const t = useTranslations("Folder.chat.linkSafety")
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const Icon = copied ? Check : Copy
  const label = t(copied ? "copied" : "copyLink")
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className="ms-0.5 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center self-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onClick={async (event) => {
        event.stopPropagation()
        const url = href.trim()
        const target = url.startsWith("//")
          ? window.location.protocol + url
          : url
        if (await copyTextToClipboard(target)) setCopied(true)
        else toast.error(t("copyFailed"))
      }}
    >
      <Icon aria-hidden="true" className="size-3.5" />
    </button>
  )
}

function publicExternalHref(href: string | undefined): string | null {
  const value = href?.trim()
  if (!value || value === INCOMPLETE_LINK) return null
  if (value.startsWith("//")) return `https:${value}`
  return PUBLIC_EXTERNAL_PROTOCOL.test(value) ? value : null
}

/**
 * Link renderer for the unauthenticated, read-only conversation share.
 *
 * The normal MarkdownLink deliberately reaches into WorkspaceProvider so
 * local paths can open in the editor. A public share has no workspace (and
 * must not gain one merely to render transcript prose), so only genuine
 * external links remain interactive here. Local paths, MaxCode references,
 * relative URLs and incomplete streaming links stay visible but inert.
 */
export function PublicMarkdownLink(props: MarkdownLinkProps) {
  const { href, children, className } = props
  const file = useSharedFile(href)
  if (file)
    return (
      <SharedFileLink file={file} label={nodeText(children)}>
        {children}
      </SharedFileLink>
    )
  const externalHref = publicExternalHref(href)
  if (!externalHref) {
    return (
      <span className={cn("wrap-anywhere", className)} title={href}>
        {children}
      </span>
    )
  }

  const kind = classifyResourceKind(externalHref)
  const Icon = kind ? RESOURCE_KIND_ICON[kind] : null

  return (
    <BrowserLink
      href={externalHref}
      data-streamdown="link"
      aria-label={nodeText(children) || undefined}
      data-resource-kind={kind ?? undefined}
      title={externalHref}
      className={cn(
        "wrap-anywhere font-medium text-primary underline",
        className
      )}
    >
      {Icon ? (
        <Icon
          aria-hidden="true"
          className="mr-0.5 inline size-[1em] align-[-0.15em] opacity-80"
        />
      ) : null}
      {children}
    </BrowserLink>
  )
}

function FollowupMarkdownLink(props: MarkdownLinkProps) {
  const prompt = decodeCodexFollowup(props.href)
  return prompt === null ? (
    <MarkdownLink {...props} />
  ) : (
    <CodexFollowup prompt={prompt} readOnly={false}>
      {props.children}
    </CodexFollowup>
  )
}

function PublicFollowupMarkdownLink(props: MarkdownLinkProps) {
  const prompt = decodeCodexFollowup(props.href)
  return prompt === null ? (
    <PublicMarkdownLink {...props} />
  ) : (
    <CodexFollowup prompt={prompt} readOnly>
      {props.children}
    </CodexFollowup>
  )
}

// react-markdown's `Components` map carries a string index signature that forces
// every element override to accept `Record<string, unknown>` props, which is
// incompatible with MarkdownLink's precise anchor props. The cast bridges that
// gap — MarkdownLink receives exactly the props react-markdown passes for `a`.
export const markdownLinkComponents: Components = {
  a: FollowupMarkdownLink as Components["a"],
}

export const publicMarkdownLinkComponents: Components = {
  a: PublicFollowupMarkdownLink as Components["a"],
}
