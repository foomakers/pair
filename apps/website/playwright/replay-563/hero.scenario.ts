import { expect, test } from '@playwright/test'

test('PR #563 shows the inline install command only at head', async ({ page }) => {
  const side = process.env['PAIR_CAPTURE_SIDE']
  const path = process.env['PAIR_CAPTURE_IMAGE']
  if ((side !== 'base' && side !== 'head') || !path) {
    throw new Error('Run this scenario with replay.sh')
  }

  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-hydrated', 'true')
  const hero = page.getByRole('region', { name: 'Hero' })
  await expect(hero.getByRole('heading', { level: 1 })).toBeVisible()

  const installCommand = hero.getByText('npm install -g @foomakers/pair-cli', { exact: true })
  if (side === 'head') {
    await expect(installCommand).toBeVisible()
  } else {
    await expect(installCommand).toHaveCount(0)
  }

  await page.screenshot({
    path,
    animations: 'disabled',
    scale: 'css',
  })
})
