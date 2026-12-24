import { expect, test } from '../../playwright/a11y-fixture'
import { StatusBadge } from '../index'

const states = [
  'running',
  'parked',
  'failed',
  'done',
  'ok',
  'skipped',
  'pending',
  'blocked',
  'needs-decision',
  'exhausted',
  'stale',
  'offline',
]

function luminance([red, green, blue]: number[]) {
  const linear = (channel: number) => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  }

  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

for (const theme of ['light', 'dark']) {
  for (const state of [...states, 'unrecognized-state']) {
    test(`#881 AC2: ${state} has a visible label, icon and AA contrast in ${theme}`, async ({
      mount,
    }) => {
      const component = await mount(
        <div className={theme} style={{ backgroundColor: 'var(--pair-bg)' }}>
          <StatusBadge state={state} />
        </div>,
      )
      const label = state === 'unrecognized-state' ? 'unknown' : state.replace('-', '[- ]')
      const text = component.getByText(new RegExp(`^${label}$`, 'i'))

      await expect(text).toBeVisible()
      await expect(component.locator('svg')).toBeVisible()

      const { foreground, background } = await text.evaluate(element => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Canvas 2D context is unavailable')

        // Composite translucent badge backgrounds over the rendered theme surface.
        const layers = []
        for (let node: Element | null = element; node; node = node.parentElement) {
          layers.unshift(getComputedStyle(node).backgroundColor)
        }
        for (const layer of layers) {
          context.fillStyle = layer
          context.fillRect(0, 0, 1, 1)
        }
        const background = Array.from(context.getImageData(0, 0, 1, 1).data)
        context.fillStyle = getComputedStyle(element).color
        context.fillRect(0, 0, 1, 1)
        const foreground = Array.from(context.getImageData(0, 0, 1, 1).data)

        return { foreground, background }
      })
      const light = Math.max(luminance(foreground), luminance(background))
      const dark = Math.min(luminance(foreground), luminance(background))

      expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5)
    })
  }
}

test('#881 reduced motion: the running badge animation stops', async ({ mount, page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const badge = await mount(<StatusBadge state='running' />)
  const animationCount = () =>
    badge.evaluate(element => element.getAnimations({ subtree: true }).length)

  await expect.poll(animationCount).toBeGreaterThan(0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect.poll(animationCount).toBe(0)
})
