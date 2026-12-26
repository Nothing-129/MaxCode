import { AgentIcon } from "@/components/agent-icon"
import { Checkbox } from "@/components/ui/checkbox"
import type { AgentType } from "@/lib/types"

export function McpAgentChoices<T extends AgentType>({
  options,
  isSelected,
  onChange,
}: {
  options: { value: T; label: string }[]
  isSelected: (id: T) => boolean
  onChange: (id: T, checked: boolean) => void
}) {
  return (
    <div className="@container/agents">
      <div className="grid grid-cols-1 gap-x-2 @min-[18rem]/agents:grid-cols-2 @md/agents:gap-x-4 @min-[35rem]/agents:grid-cols-3">
        {options.map(({ value, label }) => (
          <label
            key={value}
            className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-2 text-[0.8125rem] hover:bg-interaction-hover @md/agents:gap-2.5 @md/agents:px-2 @md/agents:text-sm"
          >
            <Checkbox
              aria-label={label}
              checked={isSelected(value)}
              onCheckedChange={(checked) => onChange(value, checked === true)}
            />
            <span aria-hidden className="flex shrink-0">
              <AgentIcon agentType={value} className="size-4" />
            </span>
            <span className="min-w-0 wrap-anywhere">{label}</span>
          </label>
        ))}
      </div>
    </div>
  )
}
