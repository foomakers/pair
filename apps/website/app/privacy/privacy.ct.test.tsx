import { test, expect } from '../../playwright/a11y-fixture'
import PrivacyPage from './page'

test('renders Privacy Policy heading', async ({ mount }) => {
  const component = await mount(<PrivacyPage />)
  await expect(component.locator('h1')).toContainText('Privacy Policy')
})

test('mentions PostHog', async ({ mount }) => {
  const component = await mount(<PrivacyPage />)
  await expect(component).toContainText('PostHog')
})

test('has opt out section', async ({ mount }) => {
  const component = await mount(<PrivacyPage />)
  await expect(component.locator('h2').filter({ hasText: 'Opt out' })).toBeVisible()
})

test.describe('a11y', () => {
  test('privacy page a11y', async ({ mount, checkA11y }) => {
    await mount(<PrivacyPage />)
    await checkA11y()
  })
})
