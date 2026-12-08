import { useEffect, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { formatDay, formatTime } from '@/lib/format'
import { ask } from '@/lib/request'
import { isMutedNow, type Muted } from '@/lib/chatSelectors'
import { useLapse } from '@/lib/useLapse'

/** How long a refusal stays on screen. */
const ERROR_SHOWN_MS = 6000

interface MuteMenuProps {
  conversationId: string
  /** Until when it is muted (`until: null` — until unmuted); `null` if it is not. */
  muted: Muted | null
  /** In a group, what the user is notified of; `null` between two people, where there is no such choice. */
  about: 'all' | 'mentions' | null
  online: boolean
}

const CHOICES: { label: string; forMinutes: number | null }[] = [
  { label: 'For 1 hour', forMinutes: 60 },
  { label: 'For 8 hours', forMinutes: 8 * 60 },
  { label: 'Until I turn it back on', forMinutes: null },
]

const untilLabel = (until: number | null, now = Date.now()) => {
  if (until === null) return 'Muted'
  const day = formatDay(until, new Date(now))
  return `Muted until ${day === 'Today' ? '' : `${day}, `}${formatTime(until)}`
}

/**
 * Notifications from one conversation: off for a while, off until turned back on, or on
 * again — and, in a group, for everything or only for what names the user. Nothing is
 * changed here in advance — the server's answer arrives as the
 * conversation itself, on every device.
 */
export function MuteMenu({ conversationId, muted, about, online }: MuteMenuProps) {
  const [error, setError] = useState<string | null>(null)
  // (A mute for a while ends by itself: shown as over when it is.)
  useLapse([muted?.until])
  const on = isMutedNow(muted)
  useEffect(() => {
    if (error === null) return
    const timer = setTimeout(() => setError(null), ERROR_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [error])

  const said = (answer: { ok: true } | { ok: false; message: string }) => {
    if (!answer.ok) setError(answer.message)
  }
  const set = async (payload: { mute: boolean; forMinutes?: number | null }) => {
    setError(null)
    said(await ask('muteConversation', { conversationId, ...payload }))
  }
  const notifyAbout = async (chosen: string) => {
    if (chosen !== 'all' && chosen !== 'mentions') return
    setError(null)
    said(await ask('notifyAbout', { conversationId, about: chosen }))
  }

  const label = on ? 'Notifications are muted' : 'Mute notifications'
  return (
    <div className="relative">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" disabled={!online} title={label}>
            {on ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
            <span className="sr-only">{label}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>{on ? untilLabel(muted!.until) : 'Mute notifications'}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {on && (
            <DropdownMenuItem onSelect={() => void set({ mute: false })}>
              <Bell aria-hidden="true" /> Unmute
            </DropdownMenuItem>
          )}
          {CHOICES.map(choice => (
            <DropdownMenuItem key={choice.label} onSelect={() => void set({ mute: true, forMinutes: choice.forMinutes })}>
              {choice.label}
            </DropdownMenuItem>
          ))}
          {about !== null && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Notify me about</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={about} onValueChange={chosen => void notifyAbout(chosen)}>
                <DropdownMenuRadioItem value="all">All messages</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="mentions">Only @mentions of me</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Nothing was changed in advance, so a refusal would otherwise look like nothing at all. */}
      {error !== null && (
        <p role="alert" className="absolute top-full right-0 z-20 mt-1 w-max max-w-64 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-destructive shadow-md">
          {error}
        </p>
      )}
    </div>
  )
}
