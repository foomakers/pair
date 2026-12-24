import { expect, test } from '../../playwright/a11y-fixture'
import { TreeNode } from '../index'

for (const { expand, collapse } of [
  { expand: 'Enter', collapse: 'Enter' },
  { expand: 'ArrowRight', collapse: 'ArrowLeft' },
]) {
  test(`#881 AC4: expands with ${expand}, reaches the child, and collapses with ${collapse}`, async ({
    mount,
    page,
    checkA11y,
  }) => {
    const component = await mount(
      <ul>
        <TreeNode label='Fleet control plane'>
          <TreeNode label='Extend brand kit' />
        </TreeNode>
      </ul>,
    )
    const parent = component.getByRole('button', { name: 'Fleet control plane' })
    const child = component.getByText('Extend brand kit', { exact: true })

    await page.keyboard.press('Tab')
    await expect(parent).toBeFocused()
    await expect(parent).toHaveAttribute('aria-expanded', 'false')
    await expect(child).toBeHidden()

    await page.keyboard.press(expand)
    await expect(parent).toBeFocused()
    await expect(parent).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    await expect(page.locator(':focus')).toHaveText('Extend brand kit')
    await checkA11y()

    await page.keyboard.press('Shift+Tab')
    await expect(parent).toBeFocused()
    await page.keyboard.press(collapse)
    await expect(parent).toHaveAttribute('aria-expanded', 'false')
    await expect(child).toBeHidden()
  })
}
