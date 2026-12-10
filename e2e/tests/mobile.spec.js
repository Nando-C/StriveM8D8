import { expect, test } from './test.js'
import { PHONE, bubbles, chat, chats, composer, joinAsGuest, menuButton, openApp, people, person, send, signedInAs, unique } from './helpers.js'

// The same app on a phone: the list and the conversation are separate screens.
const phone = PHONE

test('on a phone, the list and the conversation take turns on screen', async ({ browser }) => {
    const [anaName, benName] = [unique('ana'), unique('ben')]
    const ana = await openApp(browser, phone)
    await joinAsGuest(ana, anaName)
    await signedInAs(ana, anaName)
    const ben = await openApp(browser)
    await joinAsGuest(ben, benName)

    // The list fills the screen; there is no conversation beside it.
    await expect(people(ana)).toBeVisible()
    await expect(ana.getByRole('heading', { name: 'Your conversations' })).toBeHidden()

    await person(ana, benName).tap()
    await expect(people(ana)).toBeHidden()
    await expect(composer(ana)).toBeVisible()
    // On a phone Enter begins a line; the button is what sends, and the keyboard's place stays in the box.
    await composer(ana).fill('from')
    await composer(ana).press('Enter')
    await composer(ana).pressSequentially('my phone')
    await expect(bubbles(ana)).toHaveCount(0)
    await ana.getByRole('button', { name: 'Send', exact: true }).tap()
    await expect(bubbles(ana)).toHaveText(['from\nmy phone'], { useInnerText: true })
    await expect(composer(ana)).toBeFocused()

    await ana.getByRole('button', { name: 'Back to chats' }).tap()
    await expect(composer(ana)).toBeHidden()
    await expect(chat(ana, benName)).toContainText('You: from my phone')

    // A reply arrives while the list is showing: a badge there, then the message inside.
    await chat(ben, anaName).click()
    await send(ben, 'got it')
    await expect(chat(ana, benName)).toContainText('1 unread message')
    await chat(ana, benName).tap()
    await expect(bubbles(ana)).toHaveText(['from my phone', 'got it'])  // (as text content: a line break reads as nothing)
    await expect(chats(ana)).toBeHidden()

    // Nothing is wider than the screen.
    const overflow = await ana.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    expect(ana.consoleErrors).toEqual([])
})

test('on a phone, a keyboard takes its room from the conversation, never from the top of the page', async ({ browser }) => {
    const [anaName, benName] = [unique('ana'), unique('ben')]
    const ana = await openApp(browser, phone)
    await joinAsGuest(ana, anaName)
    await signedInAs(ana, anaName)
    const ben = await openApp(browser)
    await joinAsGuest(ben, benName)
    await person(ana, benName).tap()
    const say = async text => {
        await composer(ana).fill(text)
        await ana.getByRole('button', { name: 'Send', exact: true }).tap()
        await expect(composer(ana)).toHaveValue('')
    }
    const box = element => element.evaluate(node => {
        const { top, bottom } = node.getBoundingClientRect()
        return { top, bottom }
    })
    // (No keyboard comes up in this browser. What the app does about one is to hold the height that
    // is left — useVisibleHeight, tested with the client — and this is what the page makes of it.)
    const keyboard = up => ana.evaluate(left => {
        if (left === null) document.documentElement.style.removeProperty('--visible-height')
        else document.documentElement.style.setProperty('--visible-height', `${left}px`)
    }, up ? LEFT : null)
    const LEFT = 480

    // A couple of messages: with the keyboard up they are all still there, under the header.
    await say('one')
    await say('two')
    const back = ana.getByRole('button', { name: 'Back to chats' })
    const before = await box(bubbles(ana).first())
    await keyboard(true)
    expect((await box(composer(ana))).bottom).toBeLessThanOrEqual(LEFT)
    expect((await box(back)).top).toBeGreaterThanOrEqual(0)
    expect(Math.abs((await box(bubbles(ana).first())).top - before.top)).toBeLessThan(1)
    expect((await box(bubbles(ana).last())).bottom).toBeLessThan((await box(composer(ana))).top)
    expect(await ana.evaluate(() => window.scrollY)).toBe(0)
    // Where the browser slides what is seen instead (an iPhone), the app goes with it.
    await ana.evaluate(() => document.documentElement.style.setProperty('--visible-top', '120px'))
    expect((await box(back)).top).toBeGreaterThanOrEqual(120)
    expect((await box(composer(ana))).bottom).toBeLessThanOrEqual(LEFT + 120)
    await ana.evaluate(() => document.documentElement.style.removeProperty('--visible-top'))
    await keyboard(false)
    // The page behind the app has nothing in it: there is nothing to drag up and down.
    expect(await ana.evaluate(() => document.scrollingElement.scrollHeight <= window.innerHeight)).toBe(true)

    // More than fits: the newest message stays in sight, the oldest go under the header.
    const tall = Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join('\n')
    for (const name of ['three', 'four', 'five']) await say(`${name}\n${tall}`)
    await expect(bubbles(ana).last()).toBeInViewport({ ratio: 1 })
    await keyboard(true)
    await expect.poll(async () => (await box(bubbles(ana).last())).bottom).toBeLessThan((await box(composer(ana))).top + 1)
    expect((await box(back)).top).toBeGreaterThanOrEqual(0)

    // And so it does while the message box grows.
    await composer(ana).fill(tall)
    await expect.poll(async () => (await box(bubbles(ana).last())).bottom).toBeLessThan((await box(composer(ana))).top + 1)
    expect((await box(composer(ana))).bottom).toBeLessThanOrEqual(LEFT)
    expect(ana.consoleErrors).toEqual([])
})

test('on a phone, the entry screen and the account menu fit and work', async ({ browser }) => {
    const name = unique('cal')
    const cal = await openApp(browser, phone)

    await cal.getByRole('tab', { name: 'Create account' }).tap()
    await expect(cal.getByLabel('Password')).toBeVisible()
    await cal.getByRole('tab', { name: 'Guest' }).tap()
    await joinAsGuest(cal, name)
    await signedInAs(cal, name)

    await menuButton(cal, name).tap()
    await expect(cal.getByRole('menuitem', { name: 'Create an account to keep this name' })).toBeInViewport()
    await expect(cal.getByRole('menuitem', { name: 'Leave' })).toBeInViewport()
})
