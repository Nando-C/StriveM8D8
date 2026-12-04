import { useState } from 'react'
import { Shell } from '@/components/account/AccountDialogs'
import { Busy, FormError } from '@/components/account/fields'
import { Button } from '@/components/ui/button'
import type { Push } from '@/hooks/usePush'

interface NotificationsDialogProps {
  push: Push
  /** Requests need a logged-in connection. */
  online: boolean
  onClose: () => void
}

/** Notifications on this device: whether they are on, turning them on or off, and trying one. */
export function NotificationsDialog({ push, online, onClose }: NotificationsDialogProps) {
  const [tested, setTested] = useState(false)
  const { state, busy } = push
  const unable = busy || !online

  const test = async () => {
    setTested(false)
    setTested(await push.test())
  }

  return (
    <Shell
      title="Notifications"
      description="For this device only: each device you use is asked separately."
      onClose={onClose}
    >
      <div className="flex flex-col gap-4 text-sm">
        {state === 'on' && (
          <>
            <p role="status">Notifications are on for this device.</p>
            <p className="text-muted-foreground">
              You get one when someone writes to you and Strive Chat is not in front of you — not while you have asked
              not to be disturbed, and not from a conversation you have muted.
            </p>
            {tested && <p role="status" className="text-muted-foreground">Sent — it should arrive in a moment.</p>}
          </>
        )}
        {state === 'off' && (
          <p>Get a notification on this device when someone writes to you and Strive Chat is not in front of you.</p>
        )}
        {state === 'blocked' && (
          <>
            <p role="status">Notifications are blocked for this site in the browser’s settings.</p>
            <p className="text-muted-foreground">
              Only you can change that: open the site’s settings (usually the icon beside the address), allow
              notifications, then come back here.
            </p>
          </>
        )}
        {state === 'ios-tab' && (
          <>
            <p role="status">Add Strive Chat to your Home Screen first.</p>
            <p className="text-muted-foreground">An iPhone or iPad sends notifications only to apps on the Home Screen:</p>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-muted-foreground">
              <li>Tap the Share button in the browser’s toolbar.</li>
              <li>Choose “Add to Home Screen”.</li>
            </ol>
            <p className="text-muted-foreground">Then open Strive Chat from the Home Screen, sign in, and turn notifications on there.</p>
          </>
        )}
        {state === 'unsupported' && <p role="status">This browser cannot show notifications.</p>}
        <FormError message={push.error} />
        {state === 'on' && (
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button className="flex-1" disabled={unable} onClick={() => void test()}>
              <Busy busy={busy}>Send a test notification</Busy>
            </Button>
            <Button variant="outline" className="flex-1" disabled={unable} onClick={() => void push.disable()}>
              Turn off
            </Button>
          </div>
        )}
        {state === 'off' && (
          // (The browser asks for permission only in answer to a tap: this one.)
          <Button disabled={unable} onClick={() => void push.enable()}>
            <Busy busy={busy}>Turn on notifications</Busy>
          </Button>
        )}
      </div>
    </Shell>
  )
}
