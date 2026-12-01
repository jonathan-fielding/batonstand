import { type BoardData, type ProtocolError, unwrap, type Workspace } from '@batonstand/protocol'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Ellipsis, LoaderCircle, RefreshCw } from 'lucide-react'
import { draggableCard, KanbanColumn } from './Kanban.tsx'
import { useSelection } from './selection.ts'
import { rowStatus } from './sidebar-model.ts'
import { BUTTON, ICON_BUTTON } from './ui.tsx'
import { CONTEXT_ITEM, CONTEXT_MENU } from './WorkspaceStatusMenu.tsx'
import { StatusIcon } from './workspace-bits.tsx'
import { useArchivedWorkspaces, useWorkspaces } from './workspaces.ts'

type Card = BoardData['cards'][number]

export const boardKey = ['extension-board'] as const

interface Choices {
  board: BoardData
  card: Card
  workspace: Workspace | undefined
  onMove: (columnId: string) => void
  onAction: (actionId: string) => void
}

/** What a card offers: the same entries from its button and from a right click. */
function CardMenu({
  Menu,
  board,
  card,
  workspace,
  onMove,
  onAction,
}: Choices & { Menu: typeof DropdownMenu }) {
  const select = useSelection((state) => state.select)
  return (
    <>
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
  const { board, card, workspace } = choices
  const select = useSelection((state) => state.select)
  const offers = board.actions.length > 0 || board.movable || !!workspace || !!card.url
  const open = () => {
    if (workspace) select({ kind: 'workspace', id: workspace.id })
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
            title={workspace ? `Open ${workspace.name}` : card.url}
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
  const settled = () => queryClient.invalidateQueries({ queryKey: key })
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
  const everything = [...(workspaces.data ?? []), ...(archived.data ?? [])]
  const data = board.data
  // What failed last time is no longer news once something else is tried.
  const moveTo = (cardId: string, columnId: string) => {
    const card = data?.cards.find((c) => c.id === cardId)
    if (!card || card.columnId === columnId) return
    action.reset()
    move.mutate({ cardId, columnId })
  }
  const run = (cardId: string, actionId: string) => {
    move.reset()
    action.mutate({ cardId, actionId })
  }
  const failed = board.error ?? move.error ?? action.error

  return (
    <div data-testid="extension-board" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 px-6 pt-3">
        <p role="alert" className="min-w-0 text-sm text-danger select-text">
          {failed?.message}
        </p>
        <button
          type="button"
          disabled={board.isFetching}
          onClick={() => {
            move.reset()
            action.reset()
            void board.refetch()
          }}
          className={`${BUTTON} flex items-center gap-1.5`}
        >
          <RefreshCw className={`size-3.5 ${board.isFetching ? 'animate-spin' : ''}`} aria-hidden />
          Refresh
        </button>
      </div>
      {!data && board.isPending && <p className="m-auto text-sm text-fg-muted">Loading…</p>}
      {data && data.columns.length === 0 && (
        <p className="m-auto text-sm text-fg-muted">This board has no columns.</p>
      )}
      {data && data.columns.length > 0 && (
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
              {(card) => (
                <BoardCard
                  key={card.id}
                  board={data}
                  card={card}
                  workspace={everything.find((w) => w.id === card.linkedWorkspaceId)}
                  busy={action.isPending && action.variables.cardId === card.id}
                  onMove={(columnId) => moveTo(card.id, columnId)}
                  onAction={(actionId) => run(card.id, actionId)}
                />
              )}
            </KanbanColumn>
          ))}
        </div>
      )}
    </div>
  )
}
