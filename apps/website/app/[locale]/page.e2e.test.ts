import { expect, test } from '@playwright/test'

const languages = [
  { code: 'en', prefix: '', section: 'Getting Started', whatsNew: "What's new" },
  { code: 'it', prefix: '/it', section: 'Primi passi', whatsNew: 'Novità' },
  { code: 'es', prefix: '/es', section: 'Primeros pasos', whatsNew: 'Novedades' },
  { code: 'fr', prefix: '/fr', section: 'Premiers pas', whatsNew: 'Nouveautés' },
  { code: 'de', prefix: '/de', section: 'Erste Schritte', whatsNew: 'Neuigkeiten' },
]

for (const { code, prefix, section, whatsNew } of languages) {
  test(`${code} landing and core docs open in the selected language`, async ({ page }) => {
    await page.goto(`${prefix}/`)
    await expect(page.locator('html')).toHaveAttribute('lang', code)
    await expect(page.locator(`a[href="${prefix}/docs/whats-new"]`).first()).toBeVisible()

    await page.goto(`${prefix}/docs/getting-started/quickstart`)
    await expect(page.locator('html')).toHaveAttribute('lang', code)
    await expect(page.locator('main h1')).toBeVisible()
    await expect(page.getByText(section, { exact: true }).first()).toBeVisible()
    await expect(
      page.locator(`main a[href="${prefix}/docs/getting-started/bootstrap-quick-mode"]`).first(),
    ).toBeVisible()

    await page.goto(`${prefix}/docs/whats-new`)
    await expect(page.locator('main h1')).toHaveText(whatsNew)
    await expect(
      page.locator('main h2').getByRole('link', { name: 'v0.6', exact: true }),
    ).toBeVisible()

    await page.goto(`${prefix}/docs/workflows/run#from-the-terminal`)
    await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', code)
    const terminal = page.locator('#from-the-terminal')
    await expect(terminal).toBeVisible()
    if (code !== 'en') await expect(terminal).not.toContainText('From the terminal')

    await page.goto(`${prefix}/docs/guides/quality-gates#choose-when-a-gate-runs`)
    await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', code)
    await expect(page.locator('#choose-when-a-gate-runs')).toBeVisible()

    await page.goto(`${prefix}/docs/workflows/telemetry#optimize-a-configuration`)
    await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', code)
    await expect(page.locator('#optimize-a-configuration')).toBeVisible()

    const recipe = '#build-a-pr-with-codex-and-review-it-with-claude'
    await page.goto(`${prefix}/docs/tutorials/workflow-recipes${recipe}`)
    await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', code)
    await expect(page.locator(recipe)).toBeVisible()

    await page.goto(`${prefix}/docs/reference/workflow-yaml#kind-options`)
    await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', code)
    await expect(page.locator('#kind-options')).toBeVisible()

    await page.goto(`${prefix}/docs/reference/workflow-configuration-yaml#supervisor-settings`)
    await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', code)
    await expect(page.locator('#supervisor-settings')).toBeVisible()
  })
}

test('changing language preserves the docs page, query and heading', async ({ page }) => {
  const trigger = page.locator('summary[aria-label="Language: English"]:visible')
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
  await expect(trigger.locator('svg').first()).toBeInViewport()
  await expect(trigger).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  expect((await trigger.boundingBox())!.width).toBeLessThanOrEqual(40)
  await trigger.click()
  const options = page.locator('details[open]:visible').filter({ has: trigger }).locator('button')
  await expect(options.locator('svg')).toHaveCount(5)
  await expect(options.locator('span[lang]')).toHaveText([
    'English',
    'Italiano',
    'Español',
    'Français',
    'Deutsch',
  ])
  await expect(options.last()).toBeInViewport({ ratio: 1 })
  await page.locator('main').click({ position: { x: 220, y: 180 } })
  await expect(options).toHaveCount(0)

  await page.goto('/docs/guides/external-kb?from=pair#steps')
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
  await expect(trigger).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 1280, height: 800 })
  await trigger.press('Enter')
  const menuBackground = await options
    .first()
    .locator('..')
    .evaluate(node => getComputedStyle(node).backgroundColor)
  await expect(page.locator('#nd-sidebar')).toHaveCSS('background-color', menuBackground)
  await page.keyboard.press('Tab')
  await expect(options.first()).toBeFocused()
  await expect(options.first()).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Escape')
  await expect(options).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(options.nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL('/it/docs/guides/external-kb?from=pair#steps')
  await expect(page.locator('summary[aria-label="Lingua: Italiano"]:visible')).toBeVisible()
  await expect(page.locator('main h1')).toHaveAttribute('lang', 'it')
  await expect(page.locator('main div.prose[lang]')).toHaveAttribute('lang', 'it')
  await expect(page.locator('#steps')).toBeVisible()
})

test('search results open within the selected docs locale', async ({ page }) => {
  await page.goto('/it/docs/getting-started/quickstart')
  const title = await page.locator('main h1').innerText()
  await page.goto('/it/docs')
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
  await page.keyboard.press('Meta+k')
  const dialog = page.getByRole('dialog')
  await dialog.locator('input').fill(title)
  const result = dialog.locator('.border-t > button').filter({ hasText: title }).first()
  await expect(result).toBeVisible()
  await result.click()
  await expect(page).toHaveURL(/\/it\/docs\/getting-started\/quickstart(?:#.*)?$/)
})
