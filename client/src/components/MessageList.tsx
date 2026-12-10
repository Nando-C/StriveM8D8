import { Fragment, createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useMotionValue, useTransform } from 'motion/react'
import { Check, CheckCheck, CircleAlert, Copy, LoaderCircle, Reply, SmilePlus, Trash2 } from 'lucide-react'
import { Attachments } from '@/components/files/Attachments'
import { MediaViewer } from '@/components/files/MediaViewer'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { UserAvatar } from '@/components/UserAvatar'
import type { Thread } from '@/lib/chatState'
import { isHandheld } from '@/lib/call/devices'
import { isMedia } from '@/lib/files'
import { describeGroupEvent } from '@/lib/groupEvents'
import { deletedLine, eventLine, isSaid, isToRead, quoteLine, quoteOf, type LocalMessage } from '@/lib/messages'
import { REACTIONS, countReactions, reactionName } from '@/lib/reactions'
import { comparePositions, positionOf } from '@/lib/positions'
import { ask } from '@/lib/request'
import { useRequest } from '@/lib/useRequest'
import { TICK_LABELS, receiptsOf, tickOf, type Tick } from '@/lib/ticks'
import { formatDay, formatTime, isSameDay } from '@/lib/format'
import { DURATION, EASE, fade, messageIn } from '@/lib/motion'
import { SCROLL_AREA_ROWS, cn } from '@/lib/utils'
import type { Quote, Reaction } from '@/types/protocol'

interface MessageListProps {
  /** What the conversation is called: the other person, or the group. */
  title: string
  thread: Thread
  /** The logged-in user, to work out how far their own messages have got. */
  ownUserId: string | null
  /** A group: messages say who wrote them, and what happened to the group is shown in line. */
  group?: boolean
  /** The user was added to the group after it began. */
  joinedLater?: boolean
  /** Whether the server can be asked for anything right now — a reaction, deleting a message: connected and logged in. */
  online?: boolean
  /** The user wants to answer this message: it is shown above the box they write in. */
  onReply: (quote: Quote) => void
  /** Ask for the messages before the oldest one shown. */
  onLoadEarlier: () => void
  /** Whether the end of the conversation is on screen — the newest message can be read. */
  onAtEndChange: (atEnd: boolean) => void
}

// One tick: saved. Two: on the other person's device. Two, coloured: seen. The number of
// ticks carries the difference as well as the colour, and each has its name for screen readers.
function Ticks({ tick }: { tick: Tick }) {
  const Icon = tick === 'sent' ? Check : CheckCheck
  return (
    <>
      <Icon aria-hidden="true" data-tick={tick} className={cn('size-3.5', tick === 'seen' && 'text-sky-500')} />
      <span className="sr-only">{TICK_LABELS[tick]}</span>
    </>
  )
}

/** In a group, who a message has reached: names, already put in a line each. */
interface Receipts {
  seenBy: string
  deliveredTo: string
}

// In a group the ticks speak for everyone at once; pressing them says who.
function GroupTicks({ tick, receipts }: { tick: Tick; receipts: Receipts }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${TICK_LABELS[tick]} — show who has seen this`}
        // (Padded out to something a finger can hit, without moving the icon.)
        className="-m-1.5 flex items-center rounded-sm p-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <Ticks tick={tick} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 text-xs">
        {receipts.seenBy === '' && receipts.deliveredTo === '' ? (
          <p className="text-muted-foreground">Not delivered to anyone yet.</p>
        ) : (
          <dl className="flex flex-col gap-2">
            {receipts.seenBy !== '' && (
              <div>
                <dt className="font-medium">Seen by</dt>
                <dd className="text-muted-foreground">{receipts.seenBy}</dd>
              </div>
            )}
            {receipts.deliveredTo !== '' && (
              <div>
                <dt className="font-medium">Delivered to</dt>
                <dd className="text-muted-foreground">{receipts.deliveredTo}</dd>
              </div>
            )}
          </dl>
        )}
      </PopoverContent>
    </Popover>
  )
}

function MessageStatus({ message, tick, seenBy, deliveredTo }: { message: LocalMessage; tick: Tick } & Partial<Receipts>) {
  if (message.status === 'pending') {
    return (
      <>
        <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
        Sending…
      </>
    )
  }
  if (message.status === 'failed') {
    return (
      <>
        <CircleAlert aria-hidden="true" className="size-3" />
        Not sent — {message.error ?? 'unknown error'}
      </>
    )
  }
  return (
    <>
      <time dateTime={new Date(message.timestamp).toISOString()}>{formatTime(message.timestamp)}</time>
      {message.own &&
        (seenBy === undefined || deliveredTo === undefined ? (
          <Ticks tick={tick} />
        ) : (
          <GroupTicks tick={tick} receipts={{ seenBy, deliveredTo }} />
        ))}
    </>
  )
}

// What sits beside a message's time: small, quiet until pointed at, and big enough under a finger.
const ACTION =
  '-m-1 flex items-center rounded-sm p-1 opacity-60 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-30'

// Whether the server can be asked for anything right now (connected and logged in). Read
// where a reaction is asked for, rather than handed to every row: the rows are not drawn
// again when the connection comes and goes.
const Online = createContext(false)

// The question before a message is deleted, and the deleting: the message turns into its
// marker when the server says so. `onClose`: answered no, or done.
function ConfirmDelete({ id, onClose }: { id: string; onClose: () => void }) {
  const { busy, error, run } = useRequest()
  return (
    <>
      <p className="text-xs">Delete this message for everyone? Its files are deleted too. This cannot be undone.</p>
      {error !== null && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button variant="outline" size="sm" className="flex-1" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          size="sm"
          className="flex-1"
          disabled={busy}
          onClick={() => void run(() => ask('deleteMessage', { id }), onClose)}
        >
          Delete
        </Button>
      </div>
    </>
  )
}

// Taking back one's own message, from the button beside its time.
function DeleteMessage({ id }: { id: string }) {
  const disabled = !useContext(Online)
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="Delete this message" disabled={disabled} className={ACTION}>
        <Trash2 aria-hidden="true" className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-60 flex-col gap-2">
        <ConfirmDelete id={id} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

/** Gives a message the user's reaction, or takes it back if that is the one they gave. Resolves to the server's answer. */
const react = (id: string, emoji: string, own: string | undefined) => ask('react', { id, emoji: own === emoji ? null : emoji })

// The emoji a message can be answered with, in a row; the user's own, if they gave one, is marked.
function EmojiRow({ own, disabled, onPick }: { own: string | undefined; disabled: boolean; onPick: (emoji: string) => void }) {
  return (
    <div role="group" aria-label="React with" className="flex gap-0.5">
      {REACTIONS.map(({ emoji, name }) => (
        <button
          key={emoji}
          type="button"
          aria-label={name}
          aria-pressed={own === emoji}
          disabled={disabled}
          onClick={() => onPick(emoji)}
          className={cn(
            'flex size-10 items-center justify-center rounded-full text-xl outline-none transition-transform duration-150',
            'hover:scale-110 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40 motion-reduce:transition-none motion-reduce:hover:scale-100',
            own === emoji && 'bg-primary/15',
          )}
        >
          <span aria-hidden="true">{emoji}</span>
        </button>
      ))}
    </div>
  )
}

// Answering a message with an emoji: the choice is asked of the server, and shows under
// the message when the server says so — here as on everyone else's screen.
function ReactToMessage({ id, own }: { id: string; own: string | undefined }) {
  const disabled = !useContext(Online)
  const [open, setOpen] = useState(false)
  const { busy, error, run } = useRequest()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger aria-label="React to this message" disabled={disabled} className={ACTION}>
        <SmilePlus aria-hidden="true" className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="center" className="w-auto gap-1.5 p-1.5">
        <EmojiRow own={own} disabled={busy} onPick={emoji => void run(() => react(id, emoji, own), () => setOpen(false))} />
        {error !== null && <p role="alert" className="px-1 text-xs text-destructive">{error}</p>}
      </PopoverContent>
    </Popover>
  )
}

// The reactions a message has, under it: each emoji once, with how many gave it. Pressing
// one gives the same (or takes one's own back).
function Reactions({ id, reactions, ownUserId, className }: {
  id: string; reactions: Reaction[]; ownUserId: string | null; className?: string
}) {
  const disabled = !useContext(Online)
  const { busy, error, run } = useRequest()
  return (
    <div role="group" aria-label="Reactions" className={cn('-mt-2 flex max-w-[80%] flex-wrap items-center gap-1 px-2', className)}>
      {countReactions(reactions, ownUserId).map(({ emoji, count, own, names }) => (
        <button
          key={emoji}
          type="button"
          data-reaction={emoji}
          aria-pressed={own}
          aria-label={`${reactionName(emoji)}, ${count}: ${names}`}
          title={names}
          disabled={disabled || busy}
          onClick={() => void run(() => ask('react', { id, emoji: own ? null : emoji }), () => {})}
          className={cn(
            'flex h-6 items-center gap-1 rounded-full border bg-background px-1.5 text-xs shadow-xs outline-none transition-colors duration-150',
            'hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50',
            own && 'border-primary/50 bg-primary/10 hover:bg-primary/15',
          )}
        >
          <span aria-hidden="true" className="text-sm leading-none">{emoji}</span>
          {count > 1 && <span aria-hidden="true" className="font-medium tabular-nums">{count}</span>}
        </button>
      ))}
      {error !== null && <span role="alert" className="text-xs text-destructive">{error}</span>}
    </div>
  )
}

// The message this one answers, at the top of its bubble. Pressing it goes to that
// message, if it is among those on the page (`onJump`).
function Quoted({ quote, own, ownUserId, onJump }: { quote: Quote; own: boolean; ownUserId: string | null; onJump: ((id: string) => void) | null }) {
  const look = cn(
    'flex w-full flex-col rounded-lg border-l-3 px-2 py-1 text-left text-xs whitespace-normal',
    own ? 'border-primary-foreground/70 bg-primary-foreground/15' : 'border-primary/60 bg-background/70',
  )
  const who = quote.missing === 'unavailable' || quote.fromName === null ? null : quote.from === ownUserId ? 'You' : quote.fromName
  const inside = (
    <>
      <span className="sr-only">In reply to </span>
      {who !== null && <span className="font-medium">{who}</span>}
      <span data-quote="true" className={cn('line-clamp-2 opacity-80', quote.missing !== undefined && 'italic')}>{quoteLine(quote)}</span>
    </>
  )
  // (Nowhere to go: it is gone, or further back than the messages loaded so far.)
  return quote.missing !== undefined || onJump === null ? (
    <span className={look}>{inside}</span>
  ) : (
    <button
      type="button"
      // (Said in one piece: the parts run together when read out from the spans.)
      aria-label={`In reply to ${who ?? 'a message'}: ${quoteLine(quote)}`}
      onClick={() => onJump(quote.id)}
      className={cn(look, 'outline-none focus-visible:ring-3 focus-visible:ring-ring/50')}
    >
      {inside}
    </button>
  )
}

/** What a finger can do to a message: see MessageMenu and TouchBubble. */
interface TouchActions {
  id: string
  /** The words of the message, to copy; empty if it has none. */
  text: string
  /** The reaction the user has given it, if any. */
  ownEmoji: string | undefined
  /** The user's own: it can be deleted. */
  own: boolean
  reply: () => void
}

const MENU_ITEM =
  'flex h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-sm outline-none hover:bg-muted focus-visible:bg-muted disabled:opacity-40'

// What opens when a message is held down on a phone: the reactions, and what else can be
// done with it. Deleting asks first, in the same place.
function MessageMenu({ actions, onClose }: { actions: TouchActions; onClose: () => void }) {
  const online = useContext(Online)
  const [confirming, setConfirming] = useState(false)
  const { busy, error, run } = useRequest()
  const { id, text, ownEmoji, own, reply } = actions
  if (confirming) return <ConfirmDelete id={id} onClose={onClose} />
  return (
    <>
      <EmojiRow own={ownEmoji} disabled={busy || !online} onPick={emoji => void run(() => react(id, emoji, ownEmoji), onClose)} />
      {error !== null && <p role="alert" className="px-1 text-xs text-destructive">{error}</p>}
      <div className="flex flex-col border-t pt-1">
        <button
          type="button"
          className={MENU_ITEM}
          onClick={() => {
            onClose()
            reply()
          }}
        >
          <Reply aria-hidden="true" className="size-4" />
          Reply
        </button>
        {text !== '' && typeof navigator.clipboard?.writeText === 'function' && (
          <button
            type="button"
            className={MENU_ITEM}
            onClick={() => {
              void navigator.clipboard.writeText(text).catch(() => {})
              onClose()
            }}
          >
            <Copy aria-hidden="true" className="size-4" />
            Copy text
          </button>
        )}
        {own && (
          <button type="button" className={cn(MENU_ITEM, 'text-destructive')} disabled={!online} onClick={() => setConfirming(true)}>
            <Trash2 aria-hidden="true" className="size-4" />
            Delete
          </button>
        )}
      </div>
    </>
  )
}

/** How long a finger rests on a message before its menu opens. */
const HOLD_MS = 450
/** How far a resting finger may wander and still be resting, in pixels. */
const HOLD_SLACK = 10
/** How far a message is pulled to the right before letting go means "reply", in pixels. */
const PULL_TO_REPLY = 64

// The one menu that is open, if any: how to close it. (One for the whole page — a press
// anywhere else while it is open closes it, and does nothing more.)
const openMenu: { close: (() => void) | null } = { close: null }

// A message's bubble on a phone, where there is no room for buttons beside every message
// and no pointer to show them to: pulled to the right it is answered, and held down it
// opens a menu. (Sideways only: up and down is still the conversation scrolling.)
function TouchBubble({ words, className, actions, children }: { words: boolean; className: string; actions: TouchActions; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const x = useMotionValue(0)
  const hint = useTransform(x, [0, PULL_TO_REPLY * 0.5], [0, 1])
  const resting = useRef<{ timer: number; x: number; y: number } | null>(null)
  // The menu was opened by the press still under way: the tap that ends it must open nothing else.
  const held = useRef(false)
  const bubble = useRef<HTMLElement | null>(null)
  const letGo = () => {
    if (resting.current !== null) window.clearTimeout(resting.current.timer)
    resting.current = null
  }
  useEffect(() => letGo, [])
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    openMenu.close = close
    return () => {
      if (openMenu.close === close) openMenu.close = null
    }
  }, [open])
  const Bubble = words ? motion.p : motion.div
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Bubble
          data-bubble="message"
          aria-haspopup="menu"
          className={cn(className, 'relative select-none [-webkit-touch-callout:none]')}
          style={{ x }}
          drag="x"
          dragDirectionLock
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={{ left: 0, right: 0.6 }}
          onDragStart={letGo}
          onDragEnd={(_event, info) => {
            if (!held.current && info.offset.x >= PULL_TO_REPLY) actions.reply()
          }}
          onPointerDown={event => {
            // (A finger or a pen. A mouse has a button for menus: see onContextMenu.)
            if (event.pointerType === 'mouse') return
            bubble.current = event.currentTarget
            letGo()
            // A menu is open, this message's or another's: this press closes it, and is nothing
            // else — not the start of a hold, a pull, or a tap on what is under the finger.
            if (openMenu.close !== null) {
              openMenu.close()
              held.current = true
              return
            }
            held.current = false
            const timer = window.setTimeout(() => {
              resting.current = null
              held.current = true
              navigator.vibrate?.(10)
              setOpen(true)
            }, HOLD_MS)
            resting.current = { timer, x: event.clientX, y: event.clientY }
          }}
          onPointerMove={event => {
            const rest = resting.current
            if (rest !== null && Math.hypot(event.clientX - rest.x, event.clientY - rest.y) > HOLD_SLACK) letGo()
          }}
          onPointerUp={letGo}
          onPointerCancel={letGo}
          // The browser's own answer to a long press — a menu, a selection — is not wanted here;
          // from a mouse, or a browser that is quicker to call a press long, it asks for this menu.
          onContextMenu={event => {
            event.preventDefault()
            if (resting.current !== null) held.current = true
            letGo()
            openMenu.close?.()
            setOpen(true)
          }}
          onClickCapture={event => {
            if (!held.current) return
            held.current = false
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          <motion.span
            aria-hidden="true"
            style={{ opacity: hint }}
            className="pointer-events-none absolute top-1/2 -left-7 -translate-y-1/2 text-muted-foreground"
          >
            <Reply className="size-4" />
          </motion.span>
          {children}
        </Bubble>
      </PopoverAnchor>
      <PopoverContent
        align={actions.own ? 'end' : 'start'}
        className="w-auto min-w-56 gap-1.5 p-1.5"
        // Lifting the finger gives the focus to whatever in the bubble was under it — a quote, a
        // picture — which is no reason to close what the same finger has just opened.
        onFocusOutside={event => {
          if (bubble.current?.contains(event.target as Node)) event.preventDefault()
        }}
      >
        <MessageMenu actions={actions} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}

interface MessageProps {
  message: LocalMessage
  /** How far it has got, if it is the user's own. */
  tick: Tick
  /** Arrived while this list was on screen: ease it in. Otherwise it is simply there. */
  animateIn: boolean
  /** Groups, someone else's message: 'named' starts a run of theirs, 'continued' carries one on. */
  sender?: 'named' | 'continued'
  /** Groups, the user's own message: who has seen it and who has only received it. Strings, so the row stays memoised. */
  seenBy?: string
  deliveredTo?: string
  /** What a system message says, in words. */
  line?: string
  /** Opens one of its files in the viewer. The same function for every row. */
  onOpenFile: (fileId: string) => void
  ownUserId: string | null
  /** The same two functions for every row. */
  onReply: (quote: Quote) => void
  onJump: (id: string) => void
  /** Whether the message it answers is among those loaded: then its quote leads there. */
  quoteHeld: boolean
  /** A phone: a message is pulled to answer it and held for its menu, and has no buttons to look at. */
  touch: boolean
}

// Drawn again only when something about this message changes: a conversation can hold
// hundreds, and every event in it (and every change of anyone's presence) reaches the list.
const Message = memo(function Message({
  message, tick, animateIn, sender, seenBy, deliveredTo, line, onOpenFile, ownUserId, onReply, onJump, quoteHeld, touch,
}: MessageProps) {
  // Something that happened to the group: a quiet line across the middle, nobody's bubble.
  if (line !== undefined) {
    return (
      <motion.li
        variants={fade}
        initial={animateIn ? 'hidden' : false}
        animate="visible"
        data-system="true"
        className="py-1 text-center text-xs text-muted-foreground"
      >
        <p data-bubble="system">{line}</p>
      </motion.li>
    )
  }
  const files = message.attachments ?? []
  const look = cn(
    // wrap-anywhere: a long word with no spaces must wrap instead of widening the page.
    'max-w-[80%] rounded-2xl text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap',
    'transition-[opacity,background-color,color] duration-200',
    message.own ? 'rounded-br-md bg-primary text-primary-foreground' : 'rounded-bl-md bg-muted',
    message.status === 'pending' && 'opacity-60',
    message.status === 'failed' && 'bg-destructive/10 text-destructive',
  )
  const quote = message.replyTo
  const reactions = message.reactions ?? []
  const ownEmoji = reactions.find(reaction => reaction.userId === ownUserId)?.emoji
  const saved = message.status === 'sent' && message.id !== null ? message.id : null
  const reply = () => {
    if (saved !== null) onReply(quoteOf({ ...message, id: saved }))
  }
  const words = files.length === 0 && quote === undefined
  // Files, and what is answered, sit closer to the edge of the bubble than words do; the words, if any, go under them.
  const shape = words ? cn(look, 'px-3.5 py-2') : cn(look, 'flex flex-col gap-1.5 p-1.5')
  const inside = words ? message.text : (
    <>
      {quote !== undefined && <Quoted quote={quote} own={message.own} ownUserId={ownUserId} onJump={quoteHeld ? onJump : null} />}
      {files.length > 0 && <Attachments files={files} own={message.own} onOpen={onOpenFile} saved={message.status === 'sent'} />}
      {message.text !== '' && <p data-words="true" className="px-2 pb-0.5">{message.text}</p>}
    </>
  )
  const Bubble = words ? 'p' : 'div'
  const bubble = touch && saved !== null ? (
    <TouchBubble
      words={words}
      className={shape}
      actions={{ id: saved, text: message.text, ownEmoji, own: message.own, reply }}
    >
      {inside}
    </TouchBubble>
  ) : (
    <Bubble data-bubble="message" className={shape}>{inside}</Bubble>
  )
  return (
    <motion.li
      variants={messageIn(message.own)}
      initial={animateIn ? 'hidden' : false}
      animate="visible"
      data-message-id={message.id ?? undefined}
      className={cn(
        'flex flex-col gap-1',
        message.own ? 'items-end' : 'items-start',
        // A run of one person's messages sits closer together.
        sender === 'continued' && '-mt-1.5',
      )}
    >
      <span className="sr-only">{message.own ? 'You' : message.fromName}:</span>
      {sender === 'named' && (
        // (Said for screen readers just above, on every message.)
        <span aria-hidden="true" data-sender="true" className="pl-9 text-xs font-medium text-muted-foreground">
          {message.fromName}
        </span>
      )}
      {sender === undefined ? (
        bubble
      ) : (
        <div className="flex w-full items-end gap-2">
          {sender === 'named' ? (
            <UserAvatar username={message.fromName} className="size-7" />
          ) : (
            <span aria-hidden="true" className="w-7 shrink-0" />
          )}
          {bubble}
        </div>
      )}
      {reactions.length > 0 && saved !== null && (
        <Reactions
          id={saved}
          reactions={reactions}
          ownUserId={ownUserId}
          className={cn(sender !== undefined && 'pl-11')}
        />
      )}
      <p
        className={cn(
          'flex max-w-[80%] items-center gap-1.5 px-1 text-xs',
          sender !== undefined && 'pl-10',
          message.status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        {/* The status line cross-fades as a message goes from sending to sent or failed. */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            // Keyed by what it says, so each step — sending, sent, delivered, seen — fades in.
            // (Not in a group, where the ticks are a button that may be open or focused:
            // there the tick changes in place.)
            key={message.status !== 'sent' ? message.status : seenBy === undefined ? tick : 'ticks'}
            variants={fade}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="flex items-center gap-1"
          >
            <MessageStatus message={message} tick={tick} seenBy={seenBy} deliveredTo={deliveredTo} />
          </motion.span>
        </AnimatePresence>
        {saved !== null && (
          // On a phone these are still there for a screen reader, which cannot pull or hold a message.
          <span className={touch ? 'sr-only' : 'contents'}>
            <ReactToMessage id={saved} own={ownEmoji} />
            <button type="button" aria-label="Reply to this message" className={ACTION} onClick={reply}>
              <Reply aria-hidden="true" className="size-3.5" />
            </button>
            {message.own && <DeleteMessage id={saved} />}
          </span>
        )}
      </p>
    </motion.li>
  )
})

/** How far from the very end of a conversation still counts as being at its end, in pixels. */
const AT_END_SLACK = 48
/** How long after the list has gone to a new message a change in its height is still that message's doing. */
const JUST_PLACED_MS = 100
const atEnd = (scroller: HTMLElement) => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= AT_END_SLACK

export function MessageList({
  title, thread, ownUserId, group = false, joinedLater = false, online = false, onReply, onLoadEarlier, onAtEndChange,
}: MessageListProps) {
  const root = useRef<HTMLDivElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const divider = useRef<HTMLLIElement>(null)
  // Messages that arrive after this moment animate in; history and anything already
  // there when the conversation was opened does not — a long conversation appears as
  // one block, never as a hundred staggered entrances.
  const [openedAt] = useState(() => Date.now())
  const { messages, error, hasMore, loadingEarlier, unreadFrom } = thread
  const newest = messages.at(-1)?.key
  const oldest = messages[0]?.key

  // The first message from someone else after where reading left off gets the
  // "New messages" line above it.
  const firstUnread =
    unreadFrom === undefined
      ? undefined
      : messages.find(
          message =>
            !message.own && isToRead(message) && message.id !== null && comparePositions(positionOf({ id: message.id, timestamp: message.timestamp }), unreadFrom) > 0,
        )?.key

  const viewport = () => root.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]') ?? null

  // Watch whether the end of the conversation is on screen. Scrolled up to read older
  // messages, the newest ones are not being read, however visible the page is.
  useEffect(() => {
    const scroller = viewport()
    if (end.current === null || scroller === null || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      entries => onAtEndChange(entries.some(entry => entry.isIntersecting)),
      // A little slack: a pixel or two short of the very end is still "at the end".
      { root: scroller, rootMargin: `0px 0px ${AT_END_SLACK}px 0px` },
    )
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [onAtEndChange])

  // Less room for the conversation — a phone's keyboard coming up, the message box growing — takes
  // it from the top: someone following the newest messages goes on seeing them.
  // Following is given up only by scrolling back: a smooth scroll towards the end, which is still
  // short of it for a moment, is not that.
  const following = useRef(true)
  const seen = useRef<{ newest?: string; oldest?: string; count: number; height: number }>({ count: 0, height: 0 })
  /** When the list last went somewhere because its messages changed (see the layout effect). */
  const placedAt = useRef(0)
  useEffect(() => {
    const scroller = viewport()
    if (scroller === null || typeof ResizeObserver === 'undefined') return
    let top = scroller.scrollTop
    const scrolled = () => {
      if (atEnd(scroller)) following.current = true
      else if (scroller.scrollTop < top) following.current = false
      top = scroller.scrollTop
    }
    let height = scroller.clientHeight
    let tall = scroller.scrollHeight
    const observer = new ResizeObserver(() => {
      const shorter = scroller.clientHeight < height
      height = scroller.clientHeight
      // The same goes for what is in it getting taller where it stands: a reaction under the
      // newest message, a picture that has loaded. (Not a message arriving: the effect below
      // has just gone to that one, in its own way.)
      const taller = scroller.scrollHeight > tall && performance.now() - placedAt.current > JUST_PLACED_MS
      tall = scroller.scrollHeight
      if ((shorter || taller) && following.current) scroller.scrollTop = scroller.scrollHeight
      // (What "stay where the reader was" measures from, when earlier messages are added.)
      seen.current.height = scroller.scrollHeight
    })
    scroller.addEventListener('scroll', scrolled, { passive: true })
    observer.observe(scroller)
    if (content.current !== null) observer.observe(content.current)
    return () => {
      scroller.removeEventListener('scroll', scrolled)
      observer.disconnect()
    }
  }, [])

  // Where to be after the list changes:
  // - opening, or the first messages arriving: at the "New messages" line if there is one,
  //   otherwise at the newest message;
  // - a new message at the end: follow it (smoothly, if it is just the one);
  // - earlier messages added above: stay exactly where the reader was.
  // A layout effect, so that the last case is corrected before anything is painted.
  useLayoutEffect(() => {
    const before = seen.current
    const scroller = viewport()
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (before.count === 0 && messages.length > 0 && divider.current !== null) {
      divider.current.scrollIntoView({ block: 'center', behavior: 'instant' })
      following.current = scroller === null || atEnd(scroller)
    } else if (newest !== before.newest || before.count === 0) {
      const single = before.count > 0 && messages.length - before.count === 1
      end.current?.scrollIntoView({ block: 'end', behavior: single && !reduceMotion ? 'smooth' : 'instant' })
      following.current = true
    } else if (oldest !== before.oldest && scroller !== null) {
      scroller.scrollTop += scroller.scrollHeight - before.height
    }
    seen.current = { newest, oldest, count: messages.length, height: scroller?.scrollHeight ?? 0 }
    placedAt.current = performance.now()
  }, [newest, oldest, messages.length])

  const touch = isHandheld()

  // Going to the message another one answers: brought to the middle, and marked for a moment.
  const jumpTo = useCallback((id: string) => {
    const row = root.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    if (row == null) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'instant' : 'smooth' })
    const bubble = row.querySelector<HTMLElement>('[data-bubble]')
    if (!reduceMotion && typeof bubble?.animate === 'function') {
      // One dip, in the app's own timing, once the list has had a moment to get there.
      bubble.animate([{ opacity: 1 }, { opacity: 0.35 }, { opacity: 1 }], {
        duration: DURATION.slow * 2 * 1000, delay: DURATION.slow * 1000, easing: `cubic-bezier(${EASE.join(', ')})`,
      })
    }
  }, [])

  // The file open in the viewer, and the pictures and videos its arrows step through.
  const [viewing, setViewing] = useState<string | null>(null)
  const everyFile = useMemo(() => messages.flatMap(message => message.attachments ?? []), [messages])
  const gallery = useMemo(() => everyFile.filter(isMedia), [everyFile])
  const viewed = viewing === null ? undefined : everyFile.find(file => file.id === viewing)

  // What each row is given, worked out when the messages or the members' positions
  // change — not each time something else in the app does (someone's presence, a message
  // in another conversation).
  const { summary } = thread
  const rows = useMemo(
    () => {
      const held = new Set(messages.map(message => message.id))
      return messages.map((message, index) => {
        const previous = messages[index - 1]
        const startsDay = previous === undefined || !isSameDay(previous.timestamp, message.timestamp)
        // A line across the middle rather than anybody's bubble: what happened to a
        // group, a call, and what is left of a message its author deleted.
        const system = !isSaid(message)
        const sameSender =
          !startsDay && previous !== undefined && isSaid(previous) && previous.from === message.from
        const receipts =
          group && message.own && message.status === 'sent' && summary !== null && ownUserId !== null
            ? receiptsOf(message, summary, ownUserId)
            : null
        return {
          message,
          startsDay,
          tick: message.own ? tickOf(message, summary, ownUserId) : ('sent' as const),
          // (A kind this page does not know yet is still a line, worded as an unknown event is.)
          line: !system ? undefined
            : message.kind === 'deleted' ? deletedLine(message)
              : (eventLine(message, ownUserId) ?? describeGroupEvent(message.data, ownUserId)),
          sender: !group || system || message.own ? undefined : sameSender ? ('continued' as const) : ('named' as const),
          seenBy: receipts?.seenBy.join(', '),
          deliveredTo: receipts?.deliveredTo.join(', '),
          quoteHeld: message.replyTo !== undefined && held.has(message.replyTo.id),
        }
      })
    },
    [messages, summary, ownUserId, group],
  )

  return (
    <Online value={online}>
    <ScrollArea ref={root} className={cn('min-h-0 flex-1', SCROLL_AREA_ROWS)}>
      <div ref={content} className="mx-auto flex w-full max-w-3xl flex-col gap-3 p-4">
        {hasMore && (
          <Button variant="ghost" size="sm" className="self-center" onClick={onLoadEarlier} disabled={loadingEarlier}>
            {loadingEarlier && <LoaderCircle aria-hidden="true" className="animate-spin" />}
            {loadingEarlier ? 'Loading…' : 'Load earlier messages'}
          </Button>
        )}
        {error !== null && (
          <Alert variant="destructive">
            <AlertDescription>Could not load earlier messages: {error}</AlertDescription>
          </Alert>
        )}
        {joinedLater && !hasMore && (
          <p className="py-1 text-center text-xs text-muted-foreground">
            You were added to this group here. Earlier messages are not shown.
          </p>
        )}
        {messages.length === 0 && error === null && !joinedLater && (
          <motion.div
            variants={fade}
            initial="hidden"
            animate="visible"
            className="py-16 text-center text-sm text-muted-foreground"
          >
            <p className="font-medium text-foreground">No messages yet</p>
            <p className="mt-1">Say hello to {title} — your conversation is saved, so it will be here next time.</p>
          </motion.div>
        )}
        {/* role="log" makes screen readers announce messages as they are added. */}
        <ul role="log" aria-label={`Conversation with ${title}`} className="flex flex-col gap-3">
          {rows.map(({ message, startsDay, tick, line, sender, seenBy, deliveredTo, quoteHeld }) => {
            return (
              <Fragment key={message.key}>
                {startsDay && (
                  <li aria-hidden="true" className="py-2 text-center text-xs text-muted-foreground">
                    {formatDay(message.timestamp)}
                  </li>
                )}
                {message.key === firstUnread && (
                  <li
                    ref={divider}
                    role="separator"
                    aria-label="New messages"
                    className="flex items-center gap-3 py-1 text-xs font-medium text-primary before:h-px before:flex-1 before:bg-primary/40 after:h-px after:flex-1 after:bg-primary/40"
                  >
                    New messages
                  </li>
                )}
                <Message
                  message={message}
                  tick={tick}
                  animateIn={message.arrivedAt !== null && message.arrivedAt >= openedAt}
                  line={line}
                  sender={sender}
                  seenBy={seenBy}
                  deliveredTo={deliveredTo}
                  onOpenFile={setViewing}
                  ownUserId={ownUserId}
                  onReply={onReply}
                  onJump={jumpTo}
                  quoteHeld={quoteHeld}
                  touch={touch}
                />
              </Fragment>
            )
          })}
        </ul>
        <div ref={end} className="h-px" />
      </div>
      {viewed !== undefined && (
        <MediaViewer file={viewed} gallery={gallery} onShow={setViewing} onClose={() => setViewing(null)} />
      )}
    </ScrollArea>
    </Online>
  )
}
