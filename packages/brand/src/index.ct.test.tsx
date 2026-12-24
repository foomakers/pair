import { expect, test } from '../playwright/a11y-fixture'
import { DashboardSelect, DashboardSurface, Drawer, SegmentedTabs } from './index'

test('#881 AC6: dashboard surface updates for a theme switch', async ({
  mount,
  page,
  checkA11y,
}) => {
  const surface = await mount(
    <DashboardSurface>
      <h2>Recent runs</h2>
    </DashboardSurface>,
  )

  const color = () => surface.evaluate(element => getComputedStyle(element).backgroundColor)
  const light = await color()
  expect(light).not.toBe('rgba(0, 0, 0, 0)')
  await checkA11y()

  await page.locator('html').evaluate(element => element.classList.add('dark'))
  const dark = await color()
  expect(dark).not.toBe('rgba(0, 0, 0, 0)')
  expect(dark).not.toBe(light)
  await checkA11y()
})

for (const theme of ['light', 'dark']) {
  test.describe(`#881 AC6: dashboard in ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page
        .locator('html')
        .evaluate((element, theme) => element.classList.toggle('dark', theme === 'dark'), theme)
    })

    for (const { label, variant, all, option, key } of [
      {
        label: 'Repository',
        variant: 'repository',
        all: 'All repositories',
        option: { value: 'demo', label: 'foomakers/demo' },
        key: 'f',
      },
      {
        label: 'Run status',
        variant: undefined,
        all: 'All runs',
        option: { value: 'blocked', label: 'Blocked' },
        key: 'b',
      },
    ] as const) {
      test(`${label} keeps native keyboard selection and visible focus`, async ({
        mount,
        page,
        checkA11y,
      }) => {
        await mount(
          <DashboardSelect
            label={label}
            variant={variant}
            options={[{ value: 'all', label: all }, option]}
            defaultValue='all'
          />,
        )
        const select = page.getByRole('combobox', { name: label })

        await page.keyboard.press('Tab')
        await expect(select).toBeFocused()
        await expect(select).toHaveCSS('outline-style', 'solid')
        await expect(select).toHaveCSS('color-scheme', theme)
        expect(await select.evaluate(element => element instanceof HTMLSelectElement)).toBe(true)

        await page.keyboard.press(key)
        await expect(select).toHaveValue(option.value)
        await expect(select).toBeFocused()
        await checkA11y()
      })
    }

    test('segments follow arrow keys with visible selection and focus', async ({
      mount,
      page,
      checkA11y,
    }) => {
      const component = await mount(
        <SegmentedTabs
          label='Card details'
          tabs={[
            { id: 'summary', label: 'Summary', content: 'Card summary' },
            { id: 'runs', label: 'Runs', content: 'Linked runs' },
          ]}
        />,
      )
      const tabs = component.getByRole('tablist', { name: 'Card details' })
      const summary = tabs.getByRole('tab', { name: 'Summary' })
      const runs = tabs.getByRole('tab', { name: 'Runs' })

      await page.keyboard.press('Tab')
      await expect(summary).toBeFocused()
      await expect(summary).toHaveAttribute('aria-selected', 'true')

      await page.keyboard.press('ArrowRight')
      await expect(runs).toBeFocused()
      await expect(runs).toHaveCSS('outline-style', 'solid')
      await expect(runs).toHaveAttribute('aria-selected', 'true')
      await expect(summary).toHaveAttribute('aria-selected', 'false')
      const unselected = await summary.evaluate(
        element => getComputedStyle(element).backgroundColor,
      )
      await expect(runs).not.toHaveCSS('background-color', unselected)
      await expect(component.getByRole('tabpanel', { name: 'Runs' })).toBeVisible()
      await checkA11y()
    })

    test('Escape closes the inspected card and returns visible focus to its trigger', async ({
      mount,
      page,
      checkA11y,
    }) => {
      await mount(
        <Drawer title='Card 881' trigger='Inspect card'>
          <p>Fleet brand kit</p>
        </Drawer>,
      )
      const trigger = page.getByRole('button', { name: 'Inspect card' })

      await page.keyboard.press('Tab')
      await expect(trigger).toBeFocused()
      await page.keyboard.press('Enter')

      const drawer = page.getByRole('dialog', { name: 'Card 881' })
      await expect(drawer.getByText('Fleet brand kit')).toBeVisible()
      await expect(drawer.getByRole('button', { name: /^Close/ })).toBeFocused()
      await checkA11y()

      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      await expect(trigger).toBeFocused()
      await expect(trigger).toHaveCSS('outline-style', 'solid')
    })
  })
}
