import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react'
import { Paperclip, SendHorizontal, X } from 'lucide-react'
import { DraftFiles } from '@/components/files/DraftFiles'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { useDraftFiles } from '@/hooks/useDraftFiles'
import { isHandheld } from '@/lib/call/devices'
import { quoteLine } from '@/lib/messages'
import type { Attachment, Quote } from '@/types/protocol'

/** The files being attached to the message, and what can be done with them (see useDraftFiles). */
export type ComposerFiles = ReturnType<typeof useDraftFiles> & {
  /** Why files cannot be attached by this user, if they cannot: shown on the button. `null`: they can. */
  unavailable: string | null
}

interface MessageComposerProps {
  recipient: string
  /** Logged in, connected, and the recipient is online. */
  canSend: boolean
  /** Why sending is not possible right now; shown in place of the placeholder. */
  blockedReason: string | null
  onSend: (text: string, attachments: Attachment[], replyTo: Quote | null) => void
  /** The message being answered, shown above the box until it is sent or given up. */
  replyingTo: Quote | null
  /** Who wrote it, as the user reads it ("yourself" for their own). */
  replyingToName: string
  onCancelReply: () => void
  /** Absent where the deployment has no file sharing: then there is nothing about files here. */
  files?: ComposerFiles
}

const MOST_LINES = 12
const FEWEST_LINES_AT_MOST = 3
/** How much of what can be seen of the page the box may take: the conversation is what it is about. */
const SHARE_OF_SCREEN = 0.4

/**
 * The box is as tall as what is written in it: one line to begin with, twelve at most — and never
 * more than two fifths of what is left of the screen, which on a phone with its keyboard up is five
 * or six. Past that it scrolls. (What is left of the screen is the visual viewport: a keyboard
 * covers the page without making it any shorter, so no CSS length knows about it.)
 */
const fit = (box: HTMLTextAreaElement) => {
  const style = getComputedStyle(box)
  const line = parseFloat(style.lineHeight)
  if (Number.isNaN(line)) return
  // (scrollHeight has the padding in it but not the border, and the height set includes both.)
  const border = box.offsetHeight - box.clientHeight
  const around = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + border
  const seen = window.visualViewport?.height ?? window.innerHeight
  const most = Math.min(MOST_LINES * line + around, Math.max(FEWEST_LINES_AT_MOST * line + around, SHARE_OF_SCREEN * seen))
  box.style.height = 'auto'
  const wanted = box.scrollHeight + border
  box.style.height = `${Math.min(wanted, most)}px`
  // (No bar beside a box that shows everything: some browsers leave room for one otherwise.)
  box.style.overflowY = wanted > most ? 'auto' : 'hidden'
}

export function MessageComposer({
  recipient, canSend, blockedReason, onSend, files, replyingTo, replyingToName, onCancelReply,
}: MessageComposerProps) {
  const [text, setText] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const refit = useCallback(() => {
    if (box.current !== null) fit(box.current)
  }, [])
  const trimmed = text.trim()
  const drafts = files?.drafts ?? []
  // Words, or files — and every file chosen has to have arrived.
  const sendable = canSend && (drafts.length === 0 ? trimmed !== '' : files?.ready === true)

  useLayoutEffect(refit, [refit, text])
  // The same words take more lines in a narrower window or a phone turned on its side, and a
  // keyboard coming up leaves less room.
  useEffect(() => {
    window.addEventListener('resize', refit)
    window.visualViewport?.addEventListener('resize', refit)
    return () => {
      window.removeEventListener('resize', refit)
      window.visualViewport?.removeEventListener('resize', refit)
    }
  }, [refit])

  // Choosing a message to answer is the start of writing the answer.
  const answering = replyingTo?.id
  useEffect(() => {
    if (answering !== undefined) box.current?.focus()
  }, [answering])

  const send = () => {
    if (!sendable) return
    onSend(trimmed, files?.attachments ?? [], replyingTo)
    onCancelReply()
    files?.sent()
    setText('')
    // Pressing the button took the cursor out of the box (and, on a phone, the keyboard away).
    box.current?.focus()
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    send()
  }

  // With a keyboard, Enter sends and Shift+Enter begins a line. On a phone there is no Shift+Enter
  // to be had, so there Enter begins a line and the button sends — or Ctrl+Enter (⌘ on a Mac's keyboard).
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && replyingTo !== null) {
      event.preventDefault()
      onCancelReply()
      return
    }
    // (Enter that accepts a suggestion while composing Japanese, Chinese or Korean is not Enter. Safari
    // says so only through the old key code: by then it no longer calls it composing.)
    const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
    if (event.key !== 'Enter' || composing) return
    // (With Ctrl or ⌘ it sends anywhere: a phone or tablet may have a keyboard attached, and nothing says so.)
    const sends = event.ctrlKey || event.metaKey || !(event.shiftKey || isHandheld())
    if (!sends) return
    event.preventDefault()
    send()
  }

  // A picture copied from somewhere, or files copied in a file manager, pasted into the message.
  const paste = (event: ClipboardEvent) => {
    const pasted = [...event.clipboardData.files]
    if (pasted.length === 0 || files === undefined || files.unavailable !== null) return
    event.preventDefault()
    files.add(pasted)
  }

  return (
    <form onSubmit={submit} className="border-t p-3 sm:p-4">
      {drafts.length > 0 && files !== undefined && (
        <DraftFiles drafts={drafts} onRemove={files.remove} onRestart={files.restart} />
      )}
      {replyingTo !== null && (
        <div
          role="group"
          aria-label="Reply"
          className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 rounded-lg border-l-3 border-primary/60 bg-muted py-1.5 pr-1 pl-2.5 text-xs"
        >
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium">Replying to {replyingToName}</span>
            <span className="truncate text-muted-foreground">{quoteLine(replyingTo)}</span>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" onClick={onCancelReply}>
            <X aria-hidden="true" />
            <span className="sr-only">Cancel reply</span>
          </Button>
        </div>
      )}
      {files?.notice != null && (
        <p role="status" className="mx-auto w-full max-w-3xl pb-2 text-xs text-muted-foreground">{files.notice}</p>
      )}
      <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
        {files !== undefined && (
          <>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              aria-label="Choose files to send"
              onChange={event => {
                files.add([...(event.target.files ?? [])])
                // (So that choosing the same file again is still a change.)
                event.target.value = ''
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="size-10"
              disabled={!canSend || files.unavailable !== null || files.full}
              title={files.unavailable ?? (files.full ? 'No room for another file in this message' : undefined)}
              onClick={() => picker.current?.click()}
            >
              <Paperclip aria-hidden="true" />
              <span className="sr-only">{files.unavailable ?? 'Attach files'}</span>
            </Button>
          </>
        )}
        <Textarea
          ref={box}
          rows={1}
          enterKeyHint={isHandheld() ? 'enter' : 'send'}
          aria-label={`Message ${recipient}`}
          aria-describedby={blockedReason === null ? undefined : 'composer-blocked'}
          placeholder={blockedReason ?? `Message ${recipient}`}
          autoComplete="off"
          // (Not on a phone: there the focus brings the keyboard up over a conversation only just opened.)
          autoFocus={!isHandheld()}
          maxLength={2000}
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={key}
          onPaste={paste}
          disabled={!canSend}
          className="min-h-10 resize-none leading-6"
        />
        <Button type="submit" size="icon-lg" className="size-10" disabled={!sendable}>
          <SendHorizontal aria-hidden="true" />
          <span className="sr-only">Send</span>
        </Button>
      </div>
      {blockedReason !== null && (
        <p id="composer-blocked" className="sr-only">
          You cannot send messages right now: {blockedReason}
        </p>
      )}
    </form>
  )
}
