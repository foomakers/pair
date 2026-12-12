import { expect, test } from '@playwright/test'

const languages = [
  { code: 'en', prefix: '', section: 'Getting Started' },
  { code: 'it', prefix: '/it', section: 'Primi passi' },
  { code: 'es', prefix: '/es', section: 'Primeros pasos' },
  { code: 'fr', prefix: '/fr', section: 'Premiers pas' },
  { code: 'de', prefix: '/de', section: 'Erste Schritte' },
]

for (const { code, prefix, section } of languages) {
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
    await expect(page.locator('main h1')).toContainText('v0.6.0-pre.2')
  })
}

test('changing language preserves the docs page and shows the English fallback', async ({
  page,
}) => {
  await page.goto('/docs/guides/external-kb')
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
  const selector = page.getByRole('combobox', { name: 'Language' })
  await selector.selectOption('it')
  await expect(page).toHaveURL(/\/it\/docs\/guides\/external-kb$/)
  await expect(page.getByText('Questa pagina è disponibile solo in inglese.')).toBeVisible()
  await expect(page.locator('main h1')).toHaveAttribute('lang', 'en')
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
