import {
  AGENT_LABELS,
  type AgentType,
  CLAUDE_MODELS,
  claudeModelLabel,
  EFFORT_LEVELS,
  type EffortLevel,
  type ModelOption,
} from '@batonstand/protocol'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown } from 'lucide-react'

const DEFAULT = 'default'
/** How many models stand in a column before the list carries on in the next one. */
const MODELS_PER_COLUMN = 8

export interface ModelChoice {
  /** Unset: Claude Code's own default. */
  model?: string
  effort?: EffortLevel
  /** Plan mode (⇧Tab): Claude plans and asks for approval before changing anything. */
  planMode?: boolean
}

/** Effort levels as they're said. */
export const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
}

/** "Default", with the model it stands for when that's known. */
const defaultLabel = (
  prefix: string,
  defaultModel: string | undefined,
  label: (id: string) => string,
) => (defaultModel ? `${prefix} (${label(defaultModel)})` : prefix)

const ITEM =
  'relative flex cursor-default items-center rounded py-1 pr-7 pl-2 text-sm outline-none select-none data-[highlighted]:bg-fg/10'

function Radio({ value, label }: { value: string; label: string }) {
  return (
    <Menu.RadioItem value={value} className={ITEM}>
      <Menu.ItemIndicator className="absolute right-2">
        <Check className="size-3.5" aria-hidden />
      </Menu.ItemIndicator>
      {label}
    </Menu.RadioItem>
  )
}

/**
 * The composer's model and effort picker: the trigger reads
 * "<model> · <effort>". A chat has one agent, so there's no agent submenu: `agent` says whose
 * models are listed (Copilot's come from `copilotModels`, as its account offers them).
 */
export function ModelPicker({
  value,
  onChange,
  defaultModel,
  agent = 'claude',
  copilotModels = [],
  onAgentChange,
  disabled,
  container,
  open,
  onOpenChange,
}: {
  value: ModelChoice
  onChange: (value: ModelChoice) => void
  /** The model Claude Code uses when none is chosen, when known. */
  defaultModel?: string
  /** Whose models to offer (default Claude Code). */
  agent?: AgentType
  /** The models a Copilot account offers, for `agent` `copilot`. */
  copilotModels?: readonly ModelOption[]
  /**
   * Given when the other agent's models are offered too: picking one calls this, in place of
   * `onChange`, with that agent and the choice (model and effort) that results.
   */
  onAgentChange?: (agent: AgentType, choice: ModelChoice) => void
  disabled?: boolean
  /** Where the menu opens (default: the end of the page). */
  container?: HTMLElement | null
  /** Whether the menu shows, to open it from elsewhere; left out, it looks after itself. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  // The chat's agent, and the other when it may still change.
  const listed: AgentType[] = onAgentChange ? ['claude', 'copilot'] : [agent]
  const label = (id: string) =>
    agent === 'copilot'
      ? (copilotModels.find((model) => model.id === id)?.label ?? id)
      : claudeModelLabel(id)
  // Each agent's models stand in as many columns as they need; effort below wraps into the same
  // number, on the same grid, so everything lines up.
  const columnsOf = (which: AgentType) =>
    Math.ceil(
      ((which === 'copilot' ? copilotModels : CLAUDE_MODELS).length + 1) / MODELS_PER_COLUMN,
    )
  const columns = listed.reduce((sum, which) => sum + columnsOf(which), 0)
  const efforts = EFFORT_LEVELS.length + 1
  const grid = { gridTemplateColumns: `repeat(${columns}, minmax(10rem, 1fr))` }
  const shown = [
    value.model ? label(value.model) : defaultLabel('Default model', defaultModel, label),
    ...(value.effort ? [EFFORT_LABELS[value.effort]] : []),
  ].join(' · ')
  return (
    // Not modal: a modal menu locks scrolling with an injected <style>, which the CSP blocks.
    <Menu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <Menu.Trigger
        disabled={disabled}
        aria-label={`Model and effort: ${shown}`}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-fg/10 hover:text-fg disabled:opacity-50"
      >
        {shown}
        <ChevronDown className="size-3" aria-hidden />
      </Menu.Trigger>
      <Menu.Portal container={container ?? undefined}>
        <Menu.Content
          side="top"
          align="start"
          sideOffset={4}
          className="z-50 min-w-44 rounded-md border border-border bg-bg-elevated p-1 text-fg shadow-lg"
        >
          {/* One column per agent; a long list carries on in another column beside it. */}
          <div className="grid items-start gap-x-1" style={grid}>
            {listed.map((which) => {
              const mine = which === agent
              const options = which === 'copilot' ? copilotModels : CLAUDE_MODELS
              const defaulted =
                which === 'claude' && mine
                  ? defaultLabel('Default', defaultModel, label)
                  : 'Default'
              return (
                <div key={which} style={{ gridColumn: `span ${columnsOf(which)}` }}>
                  <Menu.Label className="px-2 py-1 text-xs text-fg-muted">
                    {onAgentChange ? AGENT_LABELS[which] : 'Model'}
                  </Menu.Label>
                  <div
                    className="grid grid-flow-col gap-x-1"
                    style={{
                      gridTemplateColumns: `repeat(${columnsOf(which)}, minmax(0, 1fr))`,
                      gridTemplateRows: `repeat(${MODELS_PER_COLUMN}, auto)`,
                    }}
                  >
                    {mine ? (
                      <Menu.RadioGroup
                        className="contents"
                        value={value.model ?? DEFAULT}
                        onValueChange={(model) =>
                          onChange({ ...value, model: model === DEFAULT ? undefined : model })
                        }
                      >
                        <Radio value={DEFAULT} label={defaulted} />
                        {options.map((model) => (
                          <Radio key={model.id} value={model.id} label={model.label} />
                        ))}
                      </Menu.RadioGroup>
                    ) : (
                      [{ id: DEFAULT, label: defaulted }, ...options].map((model) => (
                        <Menu.Item
                          key={model.id}
                          onSelect={() => {
                            onAgentChange?.(which, {
                              ...value,
                              model: model.id === DEFAULT ? undefined : model.id,
                            })
                          }}
                          className={ITEM}
                        >
                          {model.label}
                        </Menu.Item>
                      ))
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <Menu.Separator className="my-1 h-px bg-border" />
          <Menu.Label className="px-2 py-1 text-xs text-fg-muted">Effort</Menu.Label>
          <Menu.RadioGroup
            className="grid grid-flow-col gap-x-1"
            style={{
              ...grid,
              gridTemplateRows: `repeat(${Math.ceil(efforts / Math.min(efforts, columns))}, auto)`,
            }}
            value={value.effort ?? DEFAULT}
            onValueChange={(effort) =>
              onChange({
                ...value,
                effort: effort === DEFAULT ? undefined : (effort as EffortLevel),
              })
            }
          >
            <Radio value={DEFAULT} label="Default" />
            {EFFORT_LEVELS.map((effort) => (
              <Radio key={effort} value={effort} label={EFFORT_LABELS[effort]} />
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  )
}
