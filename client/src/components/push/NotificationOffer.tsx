import { Bell, X } from 'lucide-react'
import { Busy } from '@/components/account/fields'
import { Button } from '@/components/ui/button'
import type { Push } from '@/hooks/usePush'

interface NotificationOfferProps {
  push: Push
  online: boolean
  /** Opens the notification settings: where an iPhone's two steps are explained. */
  onShowHow: () => void
}

/**
 * The offer to turn notifications on, made once: after the user has sent a message, when
 * it makes sense to them — never as the page loads. Whatever they answer, it is not
 * made again; the account menu has the setting from then on.
 */
export function NotificationOffer({ push, online, onShowHow }: NotificationOfferProps) {
  const onPhoneBrowser = push.state === 'ios-tab'
  return (
    <div role="region" aria-label="Notifications" className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm sm:px-4">
      <Bell aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0 flex-1">
        {onPhoneBrowser ? 'Add Strive Chat to your Home Screen to get notifications.' : 'Get notified when someone writes to you?'}
      </p>
      {onPhoneBrowser ? (
        <Button
          size="sm"
          onClick={() => {
            push.dismissOffer()
            onShowHow()
          }}
        >
          Show me how
        </Button>
      ) : (
        <Button size="sm" disabled={push.busy || !online} onClick={() => void push.enable()}>
          <Busy busy={push.busy}>Turn on</Busy>
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" onClick={push.dismissOffer}>
        <X aria-hidden="true" />
        <span className="sr-only">Not now</span>
      </Button>
    </div>
  )
}
