import { expect, test } from '../../playwright/a11y-fixture'
import { Progress } from '../index'

for (const { done, total, count } of [
  { done: 3, total: 8, count: '3/8' },
  { done: 2, total: 0, count: '0/0' },
]) {
  test(`#881 AC3: displays ${count} and passes accessibility checks`, async ({
    mount,
    checkA11y,
  }) => {
    const component = await mount(
      <div>
        <Progress done={done} total={total} />
      </div>,
    )

    await expect(component.getByText(count, { exact: true })).toBeVisible()
    await checkA11y()
  })
}
