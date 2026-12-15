"use client"

import { useState } from "react"
import { MessageSquareText, Plus, Trash2 } from "lucide-react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { SettingsGroup } from "@/components/shared/settings-group"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { getTransport } from "@/lib/transport"
import {
  DEFAULT_PREDICTION_PROMPT,
  readPredictionSettings,
  savePredictionSettings,
} from "@/lib/prediction-model"

type Row = { id: number; key: string; value: string }
let nextId = 0
function rows(values: Record<string, unknown> = {}, headers = false): Row[] {
  return Object.entries(values).map(([key, value]) => ({
    key,
    value:
      typeof value === "string" && (headers || parse(value) === value)
        ? value
        : JSON.stringify(value),
    id: nextId++,
  }))
}
function parse(value: string) {
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}
function Fields({
  headers,
  items,
  onChange,
}: {
  headers?: boolean
  items: Row[]
  onChange: (v: Row[]) => void
}) {
  const t = useTranslations("SystemSettings")
  const title = headers ? t("predictionHeaders") : t("titleModelRequestParams")
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {title}
        </span>
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={() =>
            onChange([...items, { id: nextId++, key: "", value: "" }])
          }
        >
          <Plus />
          {headers ? t("predictionAddHeader") : t("titleModelAddRequestParam")}
        </Button>
      </div>
      {items.map((row, i) => (
        <div className="flex gap-2" key={row.id}>
          {(["key", "value"] as const).map((field) => (
            <Input
              key={field}
              className="min-w-0 flex-1"
              type={headers && field === "value" ? "password" : "text"}
              autoComplete="off"
              aria-label={title + " " + (i + 1) + " " + field}
              placeholder={
                headers
                  ? field === "key"
                    ? "X-API-Key"
                    : "••••••"
                  : t(
                      field === "key"
                        ? "titleModelRequestParamKey"
                        : "titleModelRequestParamValue"
                    )
              }
              value={row[field]}
              onChange={(e) =>
                onChange(
                  items.map((x) =>
                    x === row ? { ...row, [field]: e.target.value } : x
                  )
                )
              }
            />
          ))}
          <Button
            variant="ghost"
            size="icon"
            type="button"
            aria-label={title + " " + (i + 1) + " ×"}
            onClick={() => onChange(items.filter((x) => x !== row))}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
    </div>
  )
}

export function PredictionModelSettings() {
  const t = useTranslations("SystemSettings")
  const [initial] = useState(readPredictionSettings)
  const [enabled, setEnabled] = useState(initial?.enabled ?? false)
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "")
  const [model, setModel] = useState(initial?.model ?? "")
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? "")
  const [prompt, setPrompt] = useState(
    initial?.prompt ?? DEFAULT_PREDICTION_PROMPT
  )
  const [headers, setHeaders] = useState(() => rows(initial?.headers, true))
  const [params, setParams] = useState(() => rows(initial?.params))
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState("")
  const [error, setError] = useState(false)
  const reset = () => {
    setResult("")
    setError(false)
  }
  async function submit(test: boolean) {
    reset()
    const url = baseUrl.trim().replace(/\/+$/, "")
    const invalidRows = (list: Row[], header: boolean) => {
      const keys = list.map((x) =>
        header ? x.key.trim().toLowerCase() : x.key.trim()
      )
      return (
        new Set(keys).size !== keys.length ||
        keys.some(
          (k) =>
            !k ||
            (header
              ? !/^[\w-]+$/.test(k) ||
                [
                  "host",
                  "connection",
                  "upgrade",
                  "content-length",
                  "transfer-encoding",
                  "proxy-authorization",
                ].includes(k)
              : [
                  "model",
                  "prompt",
                  "instructions",
                  "messages",
                  "input",
                  "stream",
                  "store",
                  "previous_response_id",
                  "conversation",
                  "tools",
                  "functions",
                  "tool_choice",
                ].includes(k))
        )
      )
    }
    if (
      (test || enabled) &&
      (!/^https?:\/\//i.test(url) ||
        !URL.canParse(url) ||
        !!new URL(url).username ||
        !!new URL(url).password ||
        !!new URL(url).search ||
        !!new URL(url).hash ||
        !model.trim() ||
        !prompt.trim() ||
        invalidRows(headers, true) ||
        invalidRows(params, false))
    ) {
      setError(true)
      return
    }
    setBusy(true)
    try {
      const clientId = Array.from(
        crypto.getRandomValues(new Uint32Array(4))
      ).join("-")
      const config = {
        clientId,
        baseUrl: url,
        model: model.trim(),
        prompt,
        apiKey: apiKey.trim(),
        headers: Object.fromEntries(
          headers.map((r) => [r.key.trim(), r.value.trim()])
        ),
        params: Object.fromEntries(
          params.map((r) => [r.key.trim(), parse(r.value)])
        ),
      }
      if (test) {
        const start = performance.now()
        const title = await getTransport().call<string>(
          "test_prediction_model",
          config
        )
        setResult(
          t("titleModelTestResult", {
            title,
            latency: Math.round(performance.now() - start),
          })
        )
      } else {
        savePredictionSettings({ ...config, enabled })
        toast.success(t("predictionSaved"))
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <SettingsGroup
      heading={
        <div className="flex items-center gap-2">
          <MessageSquareText className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">{t("predictionTitle")}</h2>
        </div>
      }
    >
      <fieldset disabled={busy} className="min-w-0 space-y-4" onChange={reset}>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="prediction-enabled" className="text-sm">
            {t("predictionEnable")}
          </label>
          <Switch
            id="prediction-enabled"
            checked={enabled}
            onCheckedChange={(v) => {
              setEnabled(v)
              reset()
            }}
          />
        </div>
        <p className="text-2xs leading-5 text-muted-foreground">
          {t("predictionHint")}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-2 text-xs font-medium text-muted-foreground sm:col-span-2">
            {t("titleModelBaseUrl")}
            <Input
              id="prediction-url"
              type="url"
              value={baseUrl}
              onChange={(e) => {
                const next = e.target.value
                if (
                  URL.canParse(baseUrl) &&
                  (!URL.canParse(next) ||
                    new URL(next).origin !== new URL(baseUrl).origin)
                ) {
                  setApiKey("")
                  setHeaders((current) =>
                    current.map((row) => ({ ...row, value: "" }))
                  )
                }
                setBaseUrl(next)
              }}
            />
          </label>
          <label className="space-y-2 text-xs font-medium text-muted-foreground">
            {t("titleModelName")}
            <Input
              id="prediction-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </label>
          <label className="space-y-2 text-xs font-medium text-muted-foreground">
            {t("titleModelApiKey")}
            <Input
              id="prediction-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              placeholder={t("titleModelApiKeyOptional")}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>
        </div>
        <Fields
          headers
          items={headers}
          onChange={(v) => {
            reset()
            setHeaders(v)
          }}
        />
        <Fields
          items={params}
          onChange={(v) => {
            reset()
            setParams(v)
          }}
        />
        <p className="text-2xs text-muted-foreground">
          {t("titleModelRequestParamsHint")}
        </p>
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label
              htmlFor="prediction-prompt"
              className="text-xs font-medium text-muted-foreground"
            >
              {t("predictionPrompt")}
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={prompt === DEFAULT_PREDICTION_PROMPT}
              onClick={() => {
                reset()
                setPrompt(DEFAULT_PREDICTION_PROMPT)
              }}
            >
              {t("predictionReset")}
            </Button>
          </div>
          <Textarea
            className="field-sizing-fixed h-36 resize-y leading-relaxed"
            id="prediction-prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {t("predictionError")}
          </p>
        )}
        {result && (
          <p role="status" className="text-xs text-emerald-500">
            {result}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void submit(true)}
          >
            {busy ? t("titleModelTesting") : t("titleModelTest")}
          </Button>
          <Button type="button" size="sm" onClick={() => void submit(false)}>
            {t("save")}
          </Button>
        </div>
      </fieldset>
    </SettingsGroup>
  )
}
