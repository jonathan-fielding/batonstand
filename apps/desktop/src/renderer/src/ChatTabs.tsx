import type { Session } from '@batonstand/protocol'
import { CircleAlert, LoaderCircle, Plus, X } from 'lucide-react'
import { useShortcuts } from './shortcuts.ts'

/** What a tab shows beside its name: working, waiting for the user, failed or new. */
function indicator(chat: Session, shown: boolean) {
  if (chat.status === 'running') {
    return { name: 'working', label: 'Working' } as const
  }
  if (chat.status === 'waiting_for_user')
    return { name: 'waiting', label: 'Waiting for you' } as const
  if (chat.status === 'error') return { name: 'error', label: 'Failed' } as const
  if (chat.unread && !shown) return { name: 'unread', label: 'New reply' } as const
  return undefined
}

function Indicator({ name, label }: NonNullable<ReturnType<typeof indicator>>) {
  if (name === 'working') {
    return <LoaderCircle role="img" aria-label={label} className="size-3 shrink-0 animate-spin" />
  }
  if (name === 'error') {
    return <CircleAlert role="img" aria-label={label} className="size-3 shrink-0 text-danger" />
  }
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`size-1.5 shrink-0 rounded-full ${name === 'waiting' ? 'bg-warning' : 'bg-accent'}`}
    />
  )
}

/** A chat's name on its tab: its title, once it has one. */
export const chatName = (chat: Session, among: number) =>
  chat.title ?? (among > 1 ? 'New chat' : 'Chat')

/**
 * The chat tabs: one per open chat, then New chat (⌘T). With no chat yet, a
 * single "Chat" tab holds the message box that starts one.
 */
export function ChatTabs({
  chats,
  selected,
  onSelect,
  onClose,
  onNew,
}: {
  chats: readonly Session[]
  /** The chat on screen; undefined while another tab shows. */
  selected: string | 'none' | undefined
  onSelect: (sessionId: string | undefined) => void
  /** Left out where chats can't change (an archived workspace). */
  onClose?: (chat: Session) => void
  onNew?: () => void
}) {
  const shortcut = useShortcuts()
  return (
    <>
      {chats.length === 0 && (
        <button
          type="button"
          role="tab"
          data-chat=""
          aria-selected={selected === 'none'}
          onClick={() => onSelect(undefined)}
          className={`shrink-0 rounded-md px-2 py-1 ${selected === 'none' ? 'bg-fg/10' : 'text-fg-muted'}`}
        >
          Chat
        </button>
      )}
      {chats.map((chat) => {
        const shown = selected === chat.id
        const name = chatName(chat, chats.length)
        const state = indicator(chat, shown)
        return (
          <span
            key={chat.id}
            className={`flex shrink-0 items-center rounded-md ${shown ? 'bg-fg/10' : 'text-fg-muted'}`}
          >
            <button
              type="button"
              role="tab"
              data-chat={chat.id}
              data-state={state?.name}
              aria-selected={shown}
              title={name}
              onClick={() => onSelect(chat.id)}
              // A middle click closes a tab, as in a browser.
              onAuxClick={(event) => event.button === 1 && onClose?.(chat)}
              className={`flex min-w-0 items-center gap-1.5 py-1 pl-2 ${onClose ? 'pr-1' : 'pr-2'}`}
            >
              {state && <Indicator {...state} />}
              <span
                data-testid={shown && chat.title ? 'session-title' : undefined}
                className="max-w-48 truncate"
              >
                {name}
              </span>
            </button>
            {onClose && (
              <button
                type="button"
                aria-label={`Close ${name}`}
                title={`Close (${shortcut('close-tab')})`}
                onClick={() => onClose(chat)}
                className="mr-1 rounded p-0.5 text-fg-muted hover:bg-fg/10 hover:text-fg"
              >
                <X className="size-3" aria-hidden />
              </button>
            )}
          </span>
        )
      })}
      {onNew && (
        <button
          type="button"
          aria-label="New chat"
          title={`New chat (${shortcut('new-chat')})`}
          onClick={onNew}
          className="shrink-0 rounded-md px-1.5 py-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
        >
          <Plus className="size-4" aria-hidden />
        </button>
      )}
    </>
  )
}
