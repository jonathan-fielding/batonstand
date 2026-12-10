import type { AgentType, ModelOption } from '@batonstand/protocol'
import { Document } from '@tiptap/extension-document'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Text } from '@tiptap/extension-text'
import { Placeholder, UndoRedo } from '@tiptap/extensions'
import { EditorContent, useEditor } from '@tiptap/react'
import { ArrowUp, ClipboardList, Paperclip, Square } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { CommandMenu } from './CommandMenu.tsx'
import type { ListCommands } from './commands.ts'
import { MentionMenu } from './MentionMenu.tsx'
import { Mention } from './MentionNode.ts'
import { type ModelChoice, ModelPicker } from './ModelPicker.tsx'
import {
  isLongPaste,
  type MentionTemplate,
  messageText,
  type SearchMentions,
  textToDoc,
} from './text.ts'
import { useCommandMenu } from './useCommandMenu.ts'
import { type SearchFiles, useMentions } from './useMentions.ts'

export interface ComposerProps {
  /** The keyboard is wanted in the box; `onFocused` once it's there. */
  focusRequested?: boolean
  onFocused?: () => void
  /** The model picker, when it's opened from outside. */
  pickerOpen?: boolean
  onPickerOpenChange?: (open: boolean) => void
  /** The attach button's shortcut, for its tooltip. */
  attachShortcut?: string
  /** The saved draft to start from. Remount the composer (`key`) to switch drafts. */
  initialDraft: string
  onDraftChange: (text: string) => void
  /**
   * Sends the message; resolves true once it's accepted, which clears the editor. `alternate`
   * is set for ⌘↵ while a turn runs: the other follow-up mode.
   */
  onSubmit: (message: string, options: { alternate: boolean }) => Promise<boolean>
  placeholder: string
  /** Why sending isn't possible right now (shown as the button's tooltip), if it isn't. */
  disabledReason?: string
  /**
   * A turn is running: the send button becomes Stop. ↵ then sends as a follow-up when
   * `followUpMode` is set (⌘↵ the other mode), and waits when it isn't.
   */
  running: boolean
  /** What ↵ does with a message while a turn runs (the "Follow-up behavior" setting). */
  followUpMode?: 'queue' | 'steer'
  /**
   * ⌘↵ sends and ↵ starts a new line (the "Send messages with" setting). A message sent while a
   * turn runs then always follows `followUpMode`.
   */
  sendWithCommand?: boolean
  onStop: () => void
  choice: ModelChoice
  onChoiceChange: (choice: ModelChoice) => void
  /** The model Claude Code uses when none is chosen, when known (shown in the picker). */
  defaultModel?: string
  /** The chat's agent (default Claude Code): it decides the models, and whether plan mode is offered. */
  agent?: AgentType
  /** The models a Copilot account offers, for a chat with Copilot. */
  copilotModels?: readonly ModelOption[]
  /** Given when the other agent's models are offered too: see `ModelPicker`. */
  onAgentChange?: (agent: AgentType, choice: ModelChoice) => void
  /** The send button's name, for screen readers and its tooltip (default "Send"). */
  submitLabel?: string
  /** Taller editor (the New workspace dialog). */
  tall?: boolean
  /** Put the cursor in the editor when it appears. */
  autoFocus?: boolean
  /** What will be sent along with the message, shown above the text. */
  attachments?: ReactNode
  /** Sending with nothing typed is fine: there are attachments to send. */
  allowEmpty?: boolean
  /** Enables the `/` menu: the agent's commands. */
  listCommands?: ListCommands
  /** Enables `@` mentions of files: finds those matching what's typed. */
  searchFiles?: SearchFiles
  /** Artifact templates `@` can mention too. */
  templates?: readonly MentionTemplate[]
  /** What `#` searches: extensions' mention providers. Without it, `#` is just a character. */
  searchMentions?: SearchMentions
  /** Files pasted into the editor. */
  onFiles?: (files: File[]) => void
  /** A paste long enough to become a file; without this it's inserted like any other. */
  onLongText?: (text: string) => void
  /** Shows the paperclip button (⌘U). */
  onAttach?: () => void
  /** Where menus open; inside a modal <dialog>, which covers the rest of the page. */
  menuContainer?: HTMLElement | null
}

/**
 * The chat composer: a Tiptap editor with the `/` command menu, `@` file mentions, ↵ to
 * send and ⇧↵ for a new line, attachments, the model and effort picker, and Send / Stop. While a turn runs, ↵ queues or steers
 * (`followUpMode`) and ⌘↵ does the other.
 */
export function Composer(props: ComposerProps) {
  // Editor callbacks are created once: they read the latest props through this ref.
  const latest = useRef(props)
  latest.current = props
  const [empty, setEmpty] = useState(!messageText(props.initialDraft))
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const mentions = useMentions(props.searchFiles, props.templates, props.searchMentions)
  const mentionsRef = useRef(mentions)
  mentionsRef.current = mentions
  const commands = useCommandMenu(props.listCommands)
  const commandsRef = useRef(commands)
  commandsRef.current = commands

  const submit = async (alternate = false) => {
    const { running, followUpMode, disabledReason, onSubmit } = latest.current
    if (!editor || (running && !followUpMode) || sendingRef.current) return
    if (disabledReason && !running) return
    const message = messageText(editor.getText({ blockSeparator: '\n' }))
    if (!message && !latest.current.allowEmpty) return
    sendingRef.current = true
    setSending(true)
    // Nothing can be typed until it's sent: clearing the box afterwards would lose it.
    const focused = editor.isFocused
    editor.setEditable(false)
    try {
      const sent = await onSubmit(message, { alternate: running && alternate })
      // A chat's first message creates its session, which gives the chat a new box: this one
      // is gone by now.
      if (sent && !editor.isDestroyed) editor.commands.clearContent(true)
    } finally {
      sendingRef.current = false
      setSending(false)
      if (!editor.isDestroyed) {
        editor.setEditable(true)
        if (focused) editor.commands.focus()
      }
    }
  }
  const submitRef = useRef(submit)
  submitRef.current = submit

  const editor = useEditor({
    extensions: [
      Document,
      Paragraph,
      Text,
      Mention,
      UndoRedo,
      Placeholder.configure({ placeholder: () => latest.current.placeholder }),
    ],
    // Tiptap's default CSS is an injected <style>, which the CSP blocks; styles.css has it.
    injectCSS: false,
    content: textToDoc(props.initialDraft),
    autofocus: props.autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        'aria-label': 'Message',
        'aria-multiline': 'true',
        role: 'textbox',
        class: `baton-composer ${props.tall ? 'max-h-80 min-h-40' : 'max-h-72 min-h-10'} overflow-y-auto px-3 pt-2.5 text-sm outline-none select-text`,
      },
      handlePaste: (_view, event) => {
        const { onFiles, onLongText } = latest.current
        const files = [...(event.clipboardData?.files ?? [])]
        if (files.length > 0 && onFiles) {
          onFiles(files)
          return true
        }
        const text = event.clipboardData?.getData('text/plain') ?? ''
        if (onLongText && isLongPaste(text)) {
          onLongText(text)
          return true
        }
        return false
      },
      // Dropped files are attached by whatever surrounds the composer, not typed in.
      handleDrop: (_view, event) =>
        Boolean(latest.current.onFiles && event.dataTransfer?.files.length),
      handleKeyDown: (_view, event) => {
        if (commandsRef.current.onKeyDown(event) || mentionsRef.current.onKeyDown(event)) {
          // Esc that dismissed a menu goes no further: around it may be a dialog it closes.
          if (event.key === 'Escape') event.stopPropagation()
          return true
        }
        // ⇧Tab: plan mode on or off.
        if (event.key === 'Tab' && event.shiftKey && !event.metaKey && !event.ctrlKey) {
          const { choice, onChoiceChange, agent } = latest.current
          // Only Claude Code has plan mode.
          if ((agent ?? 'claude') !== 'claude') return false
          onChoiceChange({ ...choice, planMode: !choice.planMode })
          return true
        }
        if (event.key !== 'Enter' || event.isComposing) return false
        // ⌥⌘↵ is the menu's: it forks the chat.
        if (event.altKey && event.metaKey) return false
        if (event.shiftKey) {
          editorRef.current?.commands.splitBlock()
          return true
        }
        if (latest.current.sendWithCommand) {
          if (!(event.metaKey || event.ctrlKey)) return false
          void submitRef.current()
          return true
        }
        if (event.metaKey || event.ctrlKey) {
          if (!latest.current.running || !latest.current.followUpMode) return false
          void submitRef.current(true)
          return true
        }
        if (event.altKey) return false
        void submitRef.current()
        return true
      },
    },
    onUpdate: ({ editor: current }) => {
      const text = current.getText({ blockSeparator: '\n' })
      setEmpty(!messageText(text))
      latest.current.onDraftChange(text)
    },
    // Typing and moving the cursor both come through here.
    onTransaction: ({ editor: current }) => {
      commandsRef.current.watch(current)
      mentionsRef.current.watch(current)
    },
    onBlur: () => {
      commandsRef.current.close()
      mentionsRef.current.close()
    },
  })
  const editorRef = useRef(editor)
  editorRef.current = editor
  const { focusRequested, onFocused } = props
  useEffect(() => {
    if (!focusRequested || !editor) return
    editor.commands.focus()
    onFocused?.()
  }, [focusRequested, editor, onFocused])

  const blocked = Boolean(props.disabledReason) && !props.running
  const nothing = empty && !props.allowEmpty
  return (
    <div
      data-testid="composer"
      data-plan-mode={props.choice.planMode ? 'true' : undefined}
      className={`relative rounded-lg border focus-within:border-accent/60 ${props.choice.planMode ? 'border-accent/60 bg-accent/5' : 'border-border bg-bg-elevated'}`}
    >
      {commands.menu && <CommandMenu {...commands.menu} />}
      {mentions.menu && <MentionMenu {...mentions.menu} />}
      {props.attachments}
      <EditorContent editor={editor} />
      <div className="flex items-center gap-2 px-2 pt-1 pb-2">
        {props.onAttach && (
          <button
            type="button"
            aria-label="Add attachment"
            title={`Add attachment${props.attachShortcut ? ` (${props.attachShortcut})` : ''}`}
            onClick={props.onAttach}
            className="rounded p-1 text-fg-muted hover:bg-fg/10 hover:text-fg"
          >
            <Paperclip className="size-3.5" aria-hidden />
          </button>
        )}
        <ModelPicker
          open={props.pickerOpen}
          onOpenChange={props.onPickerOpenChange}
          value={props.choice}
          onChange={props.onChoiceChange}
          defaultModel={props.defaultModel}
          agent={props.agent}
          copilotModels={props.copilotModels}
          onAgentChange={props.onAgentChange}
          container={props.menuContainer}
        />
        {(props.agent ?? 'claude') === 'claude' && (
          <button
            type="button"
            aria-pressed={Boolean(props.choice.planMode)}
            title="Plan mode (⇧Tab): Claude plans first and asks you to approve the plan"
            onClick={() =>
              props.onChoiceChange({ ...props.choice, planMode: !props.choice.planMode })
            }
            className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-xs ${props.choice.planMode ? 'bg-accent/15 text-accent' : 'text-fg-muted hover:text-fg'}`}
          >
            <ClipboardList className="size-3.5" aria-hidden />
            Plan
          </button>
        )}
        {props.running && props.followUpMode && !nothing && (
          <span data-testid="follow-up-hint" className="ml-auto text-xs text-fg-muted">
            {props.sendWithCommand
              ? `⌘↵ ${props.followUpMode === 'queue' ? 'queue' : 'steer'}`
              : `↵ ${props.followUpMode === 'queue' ? 'queue' : 'steer'} · ⌘↵ ${props.followUpMode === 'queue' ? 'steer' : 'queue'}`}
          </span>
        )}
        {props.running ? (
          <button
            type="button"
            aria-label="Stop"
            title="Stop"
            onClick={props.onStop}
            className={`${props.followUpMode && !nothing ? '' : 'ml-auto'} flex size-7 items-center justify-center rounded-full bg-fg text-bg hover:opacity-80`}
          >
            <Square className="size-3 fill-current" aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            aria-label={props.submitLabel ?? 'Send'}
            title={props.disabledReason ?? `${props.submitLabel ?? 'Send'} (↵)`}
            disabled={blocked || nothing || sending}
            onClick={() => void submit()}
            className="ml-auto flex size-7 items-center justify-center rounded-full bg-accent text-on-accent disabled:opacity-40"
          >
            <ArrowUp className="size-4" aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}
