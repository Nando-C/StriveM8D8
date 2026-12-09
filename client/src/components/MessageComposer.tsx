import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react'
import { Paperclip, SendHorizontal } from 'lucide-react'
import { DraftFiles } from '@/components/files/DraftFiles'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { useDraftFiles } from '@/hooks/useDraftFiles'
import { isHandheld } from '@/lib/call/devices'
import type { Attachment } from '@/types/protocol'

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
  onSend: (text: string, attachments: Attachment[]) => void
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

export function MessageComposer({ recipient, canSend, blockedReason, onSend, files }: MessageComposerProps) {
  const [text, setText] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const trimmed = text.trim()
  const drafts = files?.drafts ?? []
  // Words, or files — and every file chosen has to have arrived.
  const sendable = canSend && (drafts.length === 0 ? trimmed !== '' : files?.ready === true)

  useLayoutEffect(() => {
    if (box.current !== null) fit(box.current)
  }, [text])
  // The same words take more lines in a narrower window or a phone turned on its side, and a
  // keyboard coming up leaves less room.
  useEffect(() => {
    const again = () => {
      if (box.current !== null) fit(box.current)
    }
    window.addEventListener('resize', again)
    window.visualViewport?.addEventListener('resize', again)
    return () => {
      window.removeEventListener('resize', again)
      window.visualViewport?.removeEventListener('resize', again)
    }
  }, [])

  const send = () => {
    if (!sendable) return
    onSend(trimmed, files?.attachments ?? [])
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
  // to be had, so there Enter begins a line and the button sends.
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || isHandheld()) return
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
          autoFocus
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
