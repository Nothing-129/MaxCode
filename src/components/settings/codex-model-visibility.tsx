"use client"

import { useState } from "react"
import { ChevronDown, Eye, RotateCcw, Search } from "lucide-react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Switch } from "@/components/ui/switch"
import {
  saveHiddenCodexModels,
  useHiddenCodexModels,
} from "@/lib/codex-model-visibility"
import { isModelConfigOption } from "@/lib/model-config-groups"
import { getCachedSelectors } from "@/lib/selectors-cache-storage"
import type { CodexModelConfig } from "@/lib/types"
import { CodexModelName } from "./codex-model-name"
import { useCodexCatalog } from "./codex-model-list-editor"

export function CodexModelVisibility({
  config,
}: {
  config?: CodexModelConfig
}) {
  const t = useTranslations("CodexModelEditor")
  const picker = useTranslations("Folder.chat.messageInput")
  const [query, setQuery] = useState("")
  const [failed, setFailed] = useState(false)
  const hidden = useHiddenCodexModels()
  const kind =
    getCachedSelectors("codex")?.configOptions?.find(isModelConfigOption)?.kind
  const options = kind?.type === "select" ? kind.options : []
  const { catalog } = useCodexCatalog(!options.length)
  const models = new Map<string, string>()
  // Prefer what the session actually offered, including provider-specific IDs.
  if (options.length) {
    for (const item of options) models.set(item.value, item.name)
  } else {
    for (const item of catalog) {
      if (
        (item.visibility ?? "list") === "list" &&
        !config?.excludedOfficials?.includes(item.slug)
      )
        models.set(item.slug, item.display_name || item.slug)
    }
  }
  for (const item of config?.customs ?? []) {
    if (item.slug && !models.has(item.slug))
      models.set(item.slug, item.displayName || item.slug)
  }
  // A model missing from the latest session must still be possible to unhide.
  for (const id of hidden) if (!models.has(id)) models.set(id, id)

  const save = (next: Set<string>) => setFailed(!saveHiddenCodexModels(next))

  const term = query.trim().toLowerCase()
  const matches = [...models].filter(
    ([id, name]) =>
      id.toLowerCase().includes(term) || name.toLowerCase().includes(term)
  )

  return (
    <details className="group/visibility @container/visibility border-y border-border/70">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring">
        <Eye aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 font-medium wrap-anywhere">
          {t("visibilityTitle")}
        </span>
        <span
          aria-live="polite"
          className="rounded-md bg-muted px-2 py-1 text-xs tabular-nums text-muted-foreground"
        >
          {t("visibilityCount", {
            shown: models.size - hidden.size,
            total: models.size,
          })}
        </span>
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open/visibility:rotate-180"
        />
      </summary>
      <div className="space-y-3 pb-3">
        <p className="text-xs leading-5 text-muted-foreground">
          {t("visibilityHint")}
        </p>
        {models.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <InputGroup className="min-w-[min(100%,8rem)] flex-1 rounded-lg bg-background @lg/visibility:max-w-xs">
              <InputGroupAddon>
                <Search aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={picker("searchModel")}
                aria-label={picker("searchModelAria")}
                className="text-sm"
              />
            </InputGroup>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="px-2 text-xs"
              disabled={!hidden.size}
              onClick={() => save(new Set())}
            >
              <RotateCcw aria-hidden />
              {t("visibilityReset")}
            </Button>
          </div>
        )}
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t("visibilityError")}
          </p>
        )}
        {matches.length ? (
          <ul className="grid grid-cols-1 gap-x-8 @xl/visibility:grid-cols-2">
            {matches.map(([id, name]) => (
              <li key={id} className="min-w-0 border-t border-border/60">
                <label className="flex h-full min-h-11 cursor-pointer items-center gap-3 py-2 hover:bg-interaction-hover has-[[aria-checked=false]]:text-muted-foreground">
                  <CodexModelName id={id} name={name} />
                  <Switch
                    aria-label={name === id ? id : `${name} (${id})`}
                    checked={!hidden.has(id)}
                    onCheckedChange={(checked) => {
                      const next = new Set(hidden)
                      if (checked) next.delete(id)
                      else next.add(id)
                      save(next)
                    }}
                  />
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p
            role="status"
            className="py-4 text-center text-sm text-muted-foreground"
          >
            {models.size ? picker("noModels") : t("officialsEmpty")}
          </p>
        )}
      </div>
    </details>
  )
}
