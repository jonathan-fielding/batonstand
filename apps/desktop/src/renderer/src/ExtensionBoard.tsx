import {
  type BoardCardDetails,
  type BoardData,
  type ProtocolError,
  unwrap,
  type Workspace,
} from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { CardDetails } from './CardDetails.tsx'
import { CardCount, COLUMN_WIDTH, draggableCard, KanbanCell, KanbanColumn } from './Kanban.tsx'
import { useSelection } from './selection.ts'
import { rowStatus } from './sidebar-model.ts'
import { BUTTON, ICON_BUTTON } from './ui.tsx'
import { CONTEXT_ITEM, CONTEXT_MENU } from './WorkspaceStatusMenu.tsx'
import { StatusIcon } from './workspace-bits.tsx'
import { useArchivedWorkspaces, useWorkspaces } from './workspaces.ts'

type Card = BoardData['cards'][number]
type Lane = BoardData['lanes'][number]

const SELECT =
  'max-w-56 truncate rounded-md border border-border bg-bg-elevated px-2 py-1 text-sm disabled:opacity-50'

/** The cards' lanes, in order: those given, then one for cards in none of them. */
function lanesOf({ lanes, cards }: Pick<BoardData, 'lanes' | 'cards'>) {
  const known = new Set(lanes.map((lane) => lane.id))
  const rows = lanes.map((lane) => ({
    lane,
    cards: cards.filter((card) => card.laneId === lane.id),
  }))
  const rest = cards.filter((card) => card.laneId === undefined || !known.has(card.laneId))
  return rest.length > 0
    ? [...rows, { lane: { id: '', title: 'Other' } as Lane, cards: rest }]
    : rows
}

/** The board as rows, one for each lane, under one heading of its columns. */
function Swimlanes({
  data,
  onDrop,
  onLaneAction,
  running,
  children,
}: {
  data: BoardData
  onDrop?: (cardId: string, columnId: string) => void
  onLaneAction: (laneId: string, actionId: string) => void
  /** The lane's button that's being carried out; the others wait for it. */
  running: { laneId: string; actionId: string } | undefined
  children: (card: Card) => ReactNode
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string) =>
    setClosed((before) => {
      const after = new Set(before)
      if (!after.delete(id)) after.add(id)
      return after
    })
  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
      <div className="flex min-w-fit flex-col gap-1">
        <div className="sticky top-0 z-10 flex gap-3 bg-bg pt-4 pb-1">
          {data.columns.map((column) => (
            <h2
              key={column.id}
              className={`${COLUMN_WIDTH} flex items-center justify-between gap-2 px-3 text-xs font-medium text-fg-muted`}
            >
              <span className="truncate">{column.title}</span>
              <CardCount
                count={data.cards.filter((card) => card.columnId === column.id).length}
                limit={column.wipLimit}
              />
            </h2>
          ))}
        </div>
        {lanesOf(data).map(({ lane, cards }) => {
          const open = !closed.has(lane.id)
          return (
            <section key={lane.id} aria-label={lane.title} data-lane={lane.id}>
              <div className="sticky left-0 flex w-fit max-w-full items-center gap-2">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggle(lane.id)}
                  className="flex min-w-0 items-center gap-1.5 rounded px-1 py-1.5 text-left text-sm hover:bg-fg/5"
                >
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                  )}
                  <span className="truncate font-medium">{lane.title}</span>
                  {lane.subtitle && (
                    <span className="shrink-0 text-xs text-fg-muted">{lane.subtitle}</span>
                  )}
                  <span className="shrink-0 text-xs text-fg-muted">
                    {cards.length === 1 ? '1 card' : `${cards.length} cards`}
                  </span>
                </button>
                {lane.actions?.map((action) => {
                  const busy = running?.laneId === lane.id && running.actionId === action.id
                  return (
                    <button
                      key={action.id}
                      type="button"
                      aria-label={`${action.title} in ${lane.title}`}
                      aria-busy={busy}
                      disabled={running !== undefined}
                      onClick={() => onLaneAction(lane.id, action.id)}
                      className="flex shrink-0 items-center gap-1 rounded border border-border px-2 py-0.5 text-xs text-fg-muted hover:bg-fg/5 hover:text-fg disabled:opacity-50"
                    >
                      {busy ? (
                        <LoaderCircle className="size-3 animate-spin" aria-hidden />
                      ) : (
                        <Plus className="size-3" aria-hidden />
                      )}
                      {action.title}
                    </button>
                  )
                })}
              </div>
              {open && (
                <div className="flex gap-3">
                  {data.columns.map((column) => (
                    <KanbanCell
                      key={column.id}
                      id={column.id}
                      label={`${column.title}, ${lane.title}`}
                      cards={cards.filter((card) => card.columnId === column.id)}
                      onDrop={onDrop && ((cardId) => onDrop(cardId, column.id))}
                    >
                      {children}
                    </KanbanCell>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

export const boardKey = ['extension-board'] as const

interface Choices {
  board: BoardData
  card: Card
  workspace: Workspace | undefined
  onMove: (columnId: string) => void
  onAction: (actionId: string) => void
  /** Shows what the card holds; without it, a click opens its workspace or link. */
  onOpen?: () => void
}

/** What a card offers: the same entries from its button and from a right click. */
function CardMenu({ Menu, ...choices }: Choices & { Menu: typeof DropdownMenu }) {
  const { board, card, workspace, onMove, onAction } = choices
  const select = useSelection((state) => state.select)
  return (
    <>
      {choices.onOpen && (
        <Menu.Item className={CONTEXT_ITEM} onSelect={choices.onOpen}>
          Show details
        </Menu.Item>
      )}
      {board.actions.map((action) => (
        <Menu.Item key={action.id} className={CONTEXT_ITEM} onSelect={() => onAction(action.id)}>
          {action.title}
        </Menu.Item>
      ))}
      {board.movable && (
        <Menu.Sub>
          <Menu.SubTrigger className={CONTEXT_ITEM}>
            Move to
            <ChevronRight className="ml-auto size-3.5" aria-hidden />
          </Menu.SubTrigger>
          <Menu.Portal>
            <Menu.SubContent className={CONTEXT_MENU}>
              {board.columns.map((column) => (
                <Menu.Item
                  key={column.id}
                  className={CONTEXT_ITEM}
                  disabled={column.id === card.columnId}
                  onSelect={() => onMove(column.id)}
                >
                  {column.title}
                  {column.id === card.columnId && (
                    <Check className="ml-auto size-3.5" aria-hidden />
                  )}
                </Menu.Item>
              ))}
            </Menu.SubContent>
          </Menu.Portal>
        </Menu.Sub>
      )}
      {workspace && (
        <Menu.Item
          className={CONTEXT_ITEM}
          onSelect={() => select({ kind: 'workspace', id: workspace.id })}
        >
          Open workspace
        </Menu.Item>
      )}
      {card.url && (
        <Menu.Item className={CONTEXT_ITEM} title={card.url} onSelect={() => window.open(card.url)}>
          Open link
        </Menu.Item>
      )}
    </>
  )
}

function BoardCard({ busy, ...choices }: Choices & { busy: boolean }) {
  const { board, card, workspace, onOpen } = choices
  const select = useSelection((state) => state.select)
  const offers = board.actions.length > 0 || board.movable || !!workspace || !!card.url
  const open = () => {
    if (onOpen) onOpen()
    else if (workspace) select({ kind: 'workspace', id: workspace.id })
    else if (card.url) window.open(card.url)
  }
  return (
    <li
      data-card={card.id}
      aria-busy={busy}
      className="group relative"
      {...(board.movable && draggableCard(card.id))}
    >
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger asChild disabled={!offers}>
          <button
            type="button"
            onClick={open}
            title={onOpen ? undefined : workspace ? `Open ${workspace.name}` : card.url}
            className="flex w-full flex-col gap-1 rounded-md border border-border bg-bg-elevated p-2 text-left text-sm hover:border-fg/30"
          >
            <span className="w-full pr-5 break-words">{card.title}</span>
            {card.subtitle && (
              <span className="w-full truncate text-xs text-fg-muted">{card.subtitle}</span>
            )}
            {(card.badges?.length || card.assignee) && (
              <span className="flex w-full flex-wrap items-center gap-1 text-xs text-fg-muted">
                {card.badges?.map((badge, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two badges may read alike
                  <span key={i} className="rounded bg-fg/10 px-1.5">
                    {badge}
                  </span>
                ))}
                {card.assignee && <span className="ml-auto truncate">{card.assignee}</span>}
              </span>
            )}
            {workspace && (
              <span data-testid="card-workspace" className="flex items-center gap-1.5 text-xs">
                <StatusIcon status={rowStatus(workspace)} />
                <span className="truncate text-fg-muted">{workspace.name}</span>
              </span>
            )}
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTEXT_MENU}>
            {/* The two menus' parts take the same props. */}
            <CardMenu Menu={ContextMenu as unknown as typeof DropdownMenu} {...choices} />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {busy && (
        <LoaderCircle
          role="img"
          aria-label="Working"
          className="absolute top-2.5 right-2 size-3.5 animate-spin text-fg-muted"
        />
      )}
      {!busy && offers && (
        <DropdownMenu.Root modal={false}>
          <DropdownMenu.Trigger
            aria-label={`Options for ${card.title}`}
            className={`${ICON_BUTTON} absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100`}
          >
            <Ellipsis className="size-3.5" aria-hidden />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={4} className={CONTEXT_MENU}>
              <CardMenu Menu={DropdownMenu} {...choices} />
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </li>
  )
}

/**
 * An extension's board, drawn by the app from what its provider gives. Moving a
 * card and its actions are carried out by the extension.
 */
export function ExtensionBoard({
  name,
  page,
  version,
}: {
  name: string
  page: string
  version: string
}) {
  const queryClient = useQueryClient()
  const key = [...boardKey, name, page, version]
  const board = useQuery<BoardData, ProtocolError>({
    queryKey: key,
    queryFn: async () => unwrap(await window.api.invoke('extensions.board', { name, page })),
    retry: false,
  })
  const workspaces = useWorkspaces()
  const archived = useArchivedWorkspaces()
  const select = useSelection((state) => state.select)
  /** The card whose details are shown. */
  const [opened, setOpened] = useState<string>()
  const detailsKey = ['extension-card', name, page, version, opened]
  const details = useQuery<BoardCardDetails | null, ProtocolError>({
    queryKey: detailsKey,
    queryFn: async () =>
      unwrap(
        await window.api.invoke('extensions.cardDetails', { name, page, cardId: opened ?? '' }),
      ).details,
    enabled: opened !== undefined,
    retry: false,
  })
  const settled = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: key }),
      // What it holds may have changed with it, such as its status.
      queryClient.invalidateQueries({ queryKey: ['extension-card', name, page, version] }),
    ])
  const move = useMutation<void, ProtocolError, { cardId: string; columnId: string }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('extensions.moveCard', { name, page, ...input }))
    },
    // Shown where it was put while the extension moves it.
    onMutate: async ({ cardId, columnId }) => {
      await queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData<BoardData>(
        key,
        (data) =>
          data && {
            ...data,
            cards: data.cards.map((c) => (c.id === cardId ? { ...c, columnId } : c)),
          },
      )
    },
    onSettled: settled,
  })
  const action = useMutation<void, ProtocolError, { cardId: string; actionId: string }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('extensions.cardAction', { name, page, ...input }))
    },
    onSettled: settled,
  })
  const lane = useMutation<void, ProtocolError, { laneId: string; actionId: string }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('extensions.laneAction', { name, page, ...input }))
    },
    onSettled: settled,
  })
  const choose = useMutation<void, ProtocolError, { optionId: string; value: string }>({
    mutationFn: async (input) => {
      unwrap(await window.api.invoke('extensions.setBoardOption', { name, page, ...input }))
    },
    // Shown chosen while the extension reads the board again.
    onMutate: async ({ optionId, value }) => {
      await queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData<BoardData>(
        key,
        (data) =>
          data && {
            ...data,
            options: data.options.map((o) => (o.id === optionId ? { ...o, value } : o)),
          },
      )
    },
    onSettled: settled,
  })
  const configure = useMutation<void, ProtocolError>({
    mutationFn: async () => {
      unwrap(await window.api.invoke('extensions.openBoardSettings', { name, page }))
    },
    onSettled: settled,
  })
  const everything = [...(workspaces.data ?? []), ...(archived.data ?? [])]
  const data = board.data
  // What failed last time is no longer news once something else is tried.
  const moveTo = (cardId: string, columnId: string) => {
    const card = data?.cards.find((c) => c.id === cardId)
    if (!card || card.columnId === columnId) return
    action.reset()
    lane.reset()
    move.mutate({ cardId, columnId })
  }
  const run = (cardId: string, actionId: string) => {
    move.reset()
    lane.reset()
    action.mutate({ cardId, actionId })
  }
  const runOnLane = (laneId: string, actionId: string) => {
    move.reset()
    action.reset()
    lane.mutate({ laneId, actionId })
  }
  const failed =
    board.error ?? move.error ?? action.error ?? lane.error ?? choose.error ?? configure.error
  const drawCard = (shown: BoardData, card: Card) => (
    <BoardCard
      key={card.id}
      board={shown}
      card={card}
      workspace={everything.find((w) => w.id === card.linkedWorkspaceId)}
      busy={action.isPending && action.variables.cardId === card.id}
      onMove={(columnId) => moveTo(card.id, columnId)}
      onAction={(actionId) => run(card.id, actionId)}
      onOpen={shown.detailed ? () => open(card.id) : undefined}
    />
  )
  const open = (cardId: string) => {
    move.reset()
    action.reset()
    lane.reset()
    setOpened(cardId)
  }
  const openedCard = opened === undefined ? undefined : data?.cards.find((c) => c.id === opened)
  const openedWorkspace = everything.find((w) => w.id === openedCard?.linkedWorkspaceId)

  return (
    <div data-testid="extension-board" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 px-6 pt-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {data?.options.map((option) => (
            <label key={option.id} className="flex items-center gap-1.5 text-xs text-fg-muted">
              {option.title}
              <select
                aria-label={option.title}
                value={option.value}
                disabled={choose.isPending}
                onChange={(event) => {
                  move.reset()
                  action.reset()
                  lane.reset()
                  choose.mutate({ optionId: option.id, value: event.target.value })
                }}
                className={SELECT}
              >
                {option.choices.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <p role="alert" className="min-w-0 text-sm text-danger select-text">
            {failed?.message}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {data?.configurable && (
            <button
              type="button"
              disabled={configure.isPending}
              onClick={() => {
                move.reset()
                action.reset()
                lane.reset()
                choose.reset()
                configure.mutate()
              }}
              className={`${BUTTON} flex items-center gap-1.5`}
            >
              <Settings className="size-3.5" aria-hidden />
              Board settings
            </button>
          )}
          <button
            type="button"
            disabled={board.isFetching}
            onClick={() => {
              move.reset()
              action.reset()
              lane.reset()
              choose.reset()
              configure.reset()
              void board.refetch()
            }}
            className={`${BUTTON} flex items-center gap-1.5`}
          >
            <RefreshCw
              className={`size-3.5 ${board.isFetching ? 'animate-spin' : ''}`}
              aria-hidden
            />
            Refresh
          </button>
        </div>
      </div>
      {data && openedCard && (
        <CardDetails
          key={openedCard.id}
          board={data}
          card={openedCard}
          details={details.data}
          loading={details.isFetching}
          error={details.error ?? move.error ?? action.error}
          workspace={openedWorkspace}
          moving={move.isPending && move.variables.cardId === openedCard.id}
          running={
            action.isPending && action.variables.cardId === openedCard.id
              ? action.variables.actionId
              : undefined
          }
          onMove={(columnId) => moveTo(openedCard.id, columnId)}
          onAction={(actionId) => run(openedCard.id, actionId)}
          onOpenWorkspace={() => {
            if (!openedWorkspace) return
            setOpened(undefined)
            select({ kind: 'workspace', id: openedWorkspace.id })
          }}
          onClose={() => setOpened(undefined)}
        />
      )}
      {!data && board.isPending && <p className="m-auto text-sm text-fg-muted">Loading…</p>}
      {data && data.columns.length === 0 && (
        <p className="m-auto text-sm text-fg-muted">This board has no columns.</p>
      )}
      {data && data.columns.length > 0 && data.lanes.length > 0 && (
        <Swimlanes
          data={data}
          onDrop={data.movable ? moveTo : undefined}
          onLaneAction={runOnLane}
          running={lane.isPending ? lane.variables : undefined}
        >
          {(card) => drawCard(data, card)}
        </Swimlanes>
      )}
      {data && data.columns.length > 0 && data.lanes.length === 0 && (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
          {data.columns.map((column) => (
            <KanbanColumn
              key={column.id}
              id={column.id}
              title={column.title}
              limit={column.wipLimit}
              cards={data.cards.filter((card) => card.columnId === column.id)}
              onDrop={data.movable ? (cardId) => moveTo(cardId, column.id) : undefined}
            >
              {(card) => drawCard(data, card)}
            </KanbanColumn>
          ))}
        </div>
      )}
    </div>
  )
}
