import { expect, test } from './test.js'
import { bubbles, chat, createAccount, createGroup, joinAsGuest, menuButton, openApp, person, send, signedInAs, unique } from './helpers.js'

// Notifications, as far as a browser under test can go: the app is installable, an
// account is offered them and a guest is not, a conversation can be muted, and the
// address a tapped notification opens leads to its conversation. A push itself needs a
// real push service and a real device: that is checked by hand.

// A browser under test refuses notifications outright, whatever it is told. For what
// the app shows someone who has not been asked yet, it is made to say so.
const notAskedYet = async page => {
    await page.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'default' }))
    await page.reload()
}
const muteButton = page => page.getByRole('button', { name: /^(Mute notifications|Notifications are muted)$/ })

/** An account and a guest, with one message from the guest to the account. */
const accountAndGuest = async (browser, prepare = async () => {}) => {
    const [name, friendName] = [unique('ana'), unique('ben')]
    const ana = await openApp(browser)
    await prepare(ana)
    await createAccount(ana, name)
    const ben = await openApp(browser)
    await joinAsGuest(ben, friendName)
    await person(ben, name).click()
    await send(ben, 'hello ana')
    await expect(chat(ana, friendName)).toContainText('hello ana')
    return { ana, ben, name, friendName }
}

test('the app can be installed: it has a manifest, icons and a service worker at its root', async ({ browser }) => {
    const page = await openApp(browser)

    const href = await page.locator('link[rel="manifest"]').getAttribute('href')
    const manifest = await (await page.request.get(href)).json()
    expect(manifest).toMatchObject({ name: 'Strive Chat', display: 'standalone', start_url: '/' })
    expect(manifest.icons.map(icon => icon.sizes)).toEqual(['192x192', '512x512', '512x512'])
    for (const icon of [...manifest.icons.map(each => each.src), await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')]) {
        const response = await page.request.get(icon)
        expect(response.ok()).toBe(true)
        expect(response.headers()['content-type']).toBe('image/png')
    }
    const worker = await page.request.get('/sw.js')
    expect(worker.ok()).toBe(true)
    expect(worker.headers()['content-type']).toMatch(/javascript/)
    expect(page.consoleErrors).toEqual([])
})

test('an account is offered notifications for its device — after its first message, and in its menu — and a guest is not', async ({ browser }) => {
    const { ana, ben, name, friendName } = await accountAndGuest(browser, notAskedYet)
    const offer = ana.getByRole('region', { name: 'Notifications' })

    // Not as the page loads, nor on opening a conversation: once a message has been sent.
    await chat(ana, friendName).click()
    await expect(bubbles(ana)).toHaveText(['hello ana'])
    await expect(offer).toBeHidden()
    await send(ana, 'hello ben')
    await expect(offer).toContainText('Get notified when someone writes to you?')
    await offer.getByRole('button', { name: 'Not now' }).click()
    await expect(offer).toBeHidden()
    // Waved away for good: not there after a reload and another message.
    await ana.reload()
    await signedInAs(ana, name)
    await chat(ana, friendName).click()
    await send(ana, 'still here')
    await expect(bubbles(ana)).toHaveText(['hello ana', 'hello ben', 'still here'])
    await expect(offer).toBeHidden()

    // The setting itself stays in the account menu.
    await menuButton(ana, name).click()
    await expect(ana.getByRole('menuitem', { name: /^Notifications/ })).toContainText('Off')
    await ana.getByRole('menuitem', { name: /^Notifications/ }).click()
    const dialog = ana.getByRole('dialog', { name: 'Notifications' })
    await expect(dialog.getByRole('button', { name: 'Turn on notifications' })).toBeEnabled()
    await ana.keyboard.press('Escape')

    // The guest has sent a message too, and is offered nothing.
    await expect(ben.getByRole('region', { name: 'Notifications' })).toBeHidden()
    await menuButton(ben, friendName).click()
    await expect(ben.getByRole('menuitem', { name: 'Leave' })).toBeVisible()
    await expect(ben.getByRole('menuitem', { name: /^Notifications/ })).toHaveCount(0)
    await expect(muteButton(ben)).toHaveCount(0)
    expect(ana.consoleErrors).toEqual([])
    expect(ben.consoleErrors).toEqual([])
})

test('a browser that refuses notifications is told where that can be changed', async ({ browser }) => {
    const name = unique('ana')
    // (As a browser under test does.)
    const ana = await openApp(browser)
    await createAccount(ana, name)

    await menuButton(ana, name).click()
    await expect(ana.getByRole('menuitem', { name: /^Notifications/ })).toContainText('Blocked')
    await ana.getByRole('menuitem', { name: /^Notifications/ }).click()

    const dialog = ana.getByRole('dialog', { name: 'Notifications' })
    await expect(dialog).toContainText('Notifications are blocked for this site in the browser’s settings.')
    await expect(dialog.getByRole('button', { name: /Turn on/ })).toHaveCount(0)
    expect(ana.consoleErrors).toEqual([])
})

test('in a group, an account chooses to be told only of what names it, and the choice is kept', async ({ browser }) => {
    const { ana, name, friendName } = await accountAndGuest(browser)
    const group = unique('Rome')
    await createGroup(ana, group, friendName)
    await chat(ana, group).click()

    await muteButton(ana).click()
    await expect(ana.getByRole('menuitemradio', { name: 'All messages' })).toBeChecked()
    await ana.getByRole('menuitemradio', { name: 'Only @mentions of me' }).click()

    await muteButton(ana).click()
    await expect(ana.getByRole('menuitemradio', { name: 'Only @mentions of me' })).toBeChecked()
    await ana.keyboard.press('Escape')
    await ana.reload()
    await signedInAs(ana, name)
    await chat(ana, group).click()
    await muteButton(ana).click()
    await expect(ana.getByRole('menuitemradio', { name: 'Only @mentions of me' })).toBeChecked()
    await ana.keyboard.press('Escape')

    // Between two people there is no such choice.
    await chat(ana, friendName).click()
    await muteButton(ana).click()
    await expect(ana.getByRole('menuitem', { name: 'For 1 hour' })).toBeVisible()
    await expect(ana.getByRole('menuitemradio')).toHaveCount(0)
    expect(ana.consoleErrors).toEqual([])
})

test('a conversation is muted and unmuted, on every device of the account, and stays so after a reload', async ({ browser }) => {
    const { ana, name, friendName } = await accountAndGuest(browser)
    const phone = await openApp(browser)
    await phone.getByRole('tab', { name: 'Sign in' }).click()
    await phone.getByLabel('Username').fill(name)
    await phone.getByLabel('Password').fill('correct horse battery staple')
    await phone.getByRole('button', { name: 'Sign in' }).click()
    await signedInAs(phone, name)

    await chat(ana, friendName).click()
    await expect(muteButton(ana)).toHaveAccessibleName('Mute notifications')
    await muteButton(ana).click()
    await ana.getByRole('menuitem', { name: 'For 8 hours' }).click()

    await expect(muteButton(ana)).toHaveAccessibleName('Notifications are muted')
    await expect(chat(ana, friendName)).toContainText('Muted')
    // The other device shows it without being asked.
    await expect(chat(phone, friendName)).toContainText('Muted')
    await ana.reload()
    await signedInAs(ana, name)
    await expect(chat(ana, friendName)).toContainText('Muted')

    await chat(ana, friendName).click()
    await muteButton(ana).click()
    await expect(ana.getByRole('menu')).toContainText(/Muted until/)
    await ana.getByRole('menuitem', { name: 'Unmute' }).click()

    await expect(muteButton(ana)).toHaveAccessibleName('Mute notifications')
    await expect(chat(phone, friendName)).not.toContainText('Muted')
    expect(ana.consoleErrors).toEqual([])
    expect(phone.consoleErrors).toEqual([])
})

test('the address a tapped notification opens leads to its conversation, and is tidied away', async ({ browser }) => {
    const { ana, name, friendName } = await accountAndGuest(browser)
    // What the server calls the conversation: read from what it tells this browser.
    const conversationId = new Promise(resolve => {
        ana.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
            const found = /"conversations":\[\{"id":"([^"]+)"/.exec(String(payload))
            if (found) resolve(found[1])
        }))
    })
    await ana.reload()
    await signedInAs(ana, name)
    await expect(ana.getByRole('log')).toHaveCount(0)

    await ana.goto(`/?c=${encodeURIComponent(await conversationId)}`)

    await expect(bubbles(ana)).toHaveText(['hello ana'])
    await expect(ana.getByRole('heading', { name: friendName })).toBeVisible()
    expect(new URL(ana.url()).search).toBe('')

    // An address that names nothing of theirs opens nothing.
    await ana.goto('/?c=dm:nobody::nowhere')
    await signedInAs(ana, name)
    expect(new URL(ana.url()).search).toBe('')
    await expect(ana.getByRole('log')).toHaveCount(0)
    expect(ana.consoleErrors).toEqual([])
})
