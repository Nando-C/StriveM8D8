import { expect, test } from './test.js'
import { PHONE, bubbles, composer, chat, createGroup, guests, joinAsGuest, log, openApp, person, send, signedInAs, twoGuests, unique } from './helpers.js'

/** The row of the message whose own words are exactly these (not one that merely quotes them). */
const row = (page, text) => log(page).getByRole('listitem').filter({ has: page.locator('p', { hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
/** A finger on a phone's screen (the suite's browsers have no gestures of their own). */
const touching = async page => {
    const session = await page.context().newCDPSession(page)
    const touch = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
    const middle = async locator => {
        const box = await locator.boundingBox()
        return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }
    }
    return {
        /** Rests on it for longer than a tap. */
        hold: async locator => {
            const at = await middle(locator)
            await touch('touchStart', [at])
            await page.waitForTimeout(650)
            await touch('touchEnd', [])
        },
        /** Drags it, in steps as a finger would, and lets go. */
        pull: async (locator, dx, dy = 0) => {
            const at = await middle(locator)
            await touch('touchStart', [at])
            for (let step = 1; step <= 8; step++) {
                await touch('touchMove', [{ x: at.x + Math.round(dx * step / 8), y: at.y + Math.round(dy * step / 8) }])
                await page.waitForTimeout(16)
            }
            await touch('touchEnd', [])
        },
    }
}
const reactions = (page, text) => row(page, text).locator('[data-reaction]')
const reactWith = async (page, text, name) => {
    await row(page, text).getByRole('button', { name: 'React to this message' }).click()
    await page.getByRole('group', { name: 'React with' }).getByRole('button', { name, exact: true }).click()
}

test('reacting: everyone sees it at once, one each, and it can be taken back', async ({ browser }) => {
    const { ana, ben, anaName, benName } = await twoGuests(browser)
    await person(ana, benName).click()
    await send(ana, 'dinner at eight?')
    await chat(ben, anaName).click()

    await reactWith(ben, 'dinner at eight?', 'Thumbs up')
    await expect(reactions(ben, 'dinner at eight?')).toHaveText(['👍'])
    await expect(reactions(ana, 'dinner at eight?')).toHaveText(['👍'])
    await expect(row(ana, 'dinner at eight?').getByRole('button', { name: `Thumbs up, 1: ${benName}` })).toBeVisible()

    // Pressing someone's reaction gives the same one.
    await reactions(ana, 'dinner at eight?').click()
    await expect(reactions(ben, 'dinner at eight?')).toHaveText(['👍2'])
    // Another choice replaces one's own; choosing it again takes it back.
    await reactWith(ben, 'dinner at eight?', 'Heart')
    await expect(reactions(ana, 'dinner at eight?')).toHaveText(['👍', '❤️'])
    await reactWith(ben, 'dinner at eight?', 'Heart')
    await expect(reactions(ana, 'dinner at eight?')).toHaveText(['👍'])

    // Still there after a reload: it is stored with the message.
    await ana.reload()
    await chat(ana, benName).click()
    await expect(reactions(ana, 'dinner at eight?')).toHaveText(['👍'])
    // Nothing about it reads as a new message.
    await expect(ana).toHaveTitle('Strive Chat')
    expect(ana.consoleErrors).toEqual([])
    expect(ben.consoleErrors).toEqual([])
})

test('replying: the answer carries what it answers, leads back to it, and loses its words if that is deleted', async ({ browser }) => {
    const { ana, ben, anaName, benName } = await twoGuests(browser)
    await person(ana, benName).click()
    await send(ana, 'which film tonight?')
    // (As many as the server takes from one person in ten seconds, less the one above.)
    for (let index = 1; index <= 8; index++) await send(ana, `filler ${index}`)
    await chat(ben, anaName).click()
    await expect(bubbles(ben)).toHaveCount(9)

    await row(ben, 'which film tonight?').getByRole('button', { name: 'Reply to this message' }).click()
    const bar = ben.getByRole('group', { name: 'Reply' })
    await expect(bar).toContainText(`Replying to ${anaName}`)
    await expect(bar).toContainText('which film tonight?')
    await expect(composer(ben)).toBeFocused()
    await send(ben, 'the short one')
    await expect(bar).toBeHidden()

    for (const page of [ana, ben]) {
        const answer = row(page, 'the short one')
        await expect(answer.locator('[data-quote]')).toHaveText('which film tonight?')
        await expect(answer).toContainText(page === ana ? 'In reply to You' : `In reply to ${anaName}`)
    }
    // A reaction under the newest message makes the conversation taller: someone reading at its end still is.
    await ana.setViewportSize({ width: 900, height: 360 })
    const fromEnd = () => ana.locator('[data-slot=scroll-area-viewport]').filter({ has: log(ana) }).evaluate(
        scroller => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
    )
    await expect.poll(fromEnd).toBeLessThan(2)
    await reactWith(ben, 'the short one', 'Thumbs up')
    await expect(reactions(ana, 'the short one')).toHaveText(['👍'])
    await expect.poll(fromEnd).toBeLessThan(2)

    // Pressing the quote brings the message it is of back on screen.
    await expect(row(ana, 'which film tonight?')).not.toBeInViewport()
    await row(ana, 'the short one').getByRole('button', { name: /^In reply to You/ }).click()
    await expect(row(ana, 'which film tonight?')).toBeInViewport()

    // Given up with Escape: the next message answers nothing.
    await row(ben, 'filler 8').getByRole('button', { name: 'Reply to this message' }).click()
    await composer(ben).press('Escape')
    await expect(bar).toBeHidden()
    await send(ben, 'plain')
    await expect(row(ben, 'plain').locator('[data-quote]')).toHaveCount(0)

    // Ana deletes what was answered: its words go from the answer too, on both screens, and stay gone.
    await row(ana, 'which film tonight?').getByRole('button', { name: 'Delete this message' }).click()
    await ana.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
    for (const page of [ana, ben]) await expect(row(page, 'the short one').locator('[data-quote]')).toHaveText('Deleted message')
    await ben.reload()
    await chat(ben, anaName).click()
    await expect(row(ben, 'the short one').locator('[data-quote]')).toHaveText('Deleted message')
    await expect(log(ben)).not.toContainText('which film tonight?')
    expect(ana.consoleErrors).toEqual([])
    expect(ben.consoleErrors).toEqual([])
})

test('in a group, on a phone: reactions say who, and a reply names whose message it answers', async ({ browser }) => {
    const [ana, ben] = await guests(browser, 'ana', 'ben')
    const calName = unique('cal')
    const cal = await openApp(browser, PHONE)
    await joinAsGuest(cal, calName)
    await signedInAs(cal, calName)
    await createGroup(ana.page, 'Trip', ben.name, calName)
    await send(ana.page, 'who brings the map?')
    await chat(ben.page, 'Trip').click()
    await chat(cal, 'Trip').tap()
    // Opening a conversation on a phone does not bring the keyboard up.
    await expect(log(cal)).toBeVisible()
    await expect(composer(cal)).not.toBeFocused()

    // On the phone there are no buttons beside a message: it is held down for its menu…
    const theirs = row(cal, 'who brings the map?').locator('[data-bubble]')
    await expect(row(cal, 'who brings the map?').getByRole('button', { name: 'Reply to this message' })).not.toBeInViewport()
    const finger = await touching(cal)
    await finger.hold(theirs)
    await cal.getByRole('group', { name: 'React with' }).getByRole('button', { name: 'Thumbs up', exact: true }).tap()
    await expect(cal.getByRole('group', { name: 'React with' })).toBeHidden()
    await reactWith(ben.page, 'who brings the map?', 'Thumbs up')
    await expect(reactions(ana.page, 'who brings the map?')).toHaveText(['👍2'])
    await expect(reactions(ana.page, 'who brings the map?')).toHaveAttribute('title', new RegExp(`^(${calName}, ${ben.name}|${ben.name}, ${calName})$`))

    // Only one menu at a time: holding another message while one is open closes it, and opens no second.
    await send(ana.page, 'and the tent?')
    const other = row(cal, 'and the tent?').locator('[data-bubble]')
    await expect(other).toBeVisible()
    // (The lower message first: its menu opens beneath it, and leaves the one above in reach.)
    await finger.hold(other)
    await expect(cal.getByRole('group', { name: 'React with' })).toHaveCount(1)
    await finger.hold(theirs)
    await expect(cal.getByRole('group', { name: 'React with' })).toHaveCount(0)
    await expect(composer(cal)).not.toBeFocused()

    // …and pulled to the right to answer it. A short pull, or scrolling past it, answers nothing.
    const bar = cal.getByRole('group', { name: 'Reply' })
    await finger.pull(theirs, 30)
    await finger.pull(theirs, 0, 80)
    await expect(bar).toBeHidden()
    await finger.pull(theirs, 110)
    await expect(bar).toContainText(`Replying to ${ana.name}`)
    await expect(theirs).toHaveCSS('transform', /none|matrix\(1, 0, 0, 1, 0, 0\)/)
    await composer(cal).fill('I do')
    await cal.getByRole('button', { name: 'Send', exact: true }).tap()
    await expect(row(ben.page, 'I do')).toContainText(`In reply to ${ana.name}`)
    await expect(row(ben.page, 'I do').locator('[data-quote]')).toHaveText('who brings the map?')
    // Her own message, held: it can be deleted from the same menu, after being asked.
    const hers = row(cal, 'I do').locator('[data-bubble]')
    await finger.hold(hers)
    await expect(cal.getByRole('button', { name: 'Copy text' })).toBeVisible()
    await cal.getByRole('button', { name: 'Delete', exact: true }).tap()
    await expect(cal.getByText('Delete this message for everyone?')).toBeVisible()
    await cal.getByRole('button', { name: 'Delete', exact: true }).tap()
    await expect(bubbles(ben.page).last()).toHaveText(`${calName} deleted a message`)
    await expect(bubbles(cal).last()).toHaveText('You deleted a message')
    // Nothing is wider than the phone.
    expect(await cal.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(cal.consoleErrors).toEqual([])
})
