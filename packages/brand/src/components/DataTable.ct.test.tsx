import { expect, test } from '../../playwright/a11y-fixture'
import { DataTable, StatusBadge } from '../index'

test('#881 AC4: reaches both data rows by keyboard', async ({ mount, page, checkA11y }) => {
  const component = await mount(
    <div>
      <DataTable
        caption='Runs'
        columns={[
          { id: 'run', header: 'Run' },
          { id: 'status', header: 'Status' },
        ]}
        rows={[
          { id: 'verify', cells: ['Verify brand', <StatusBadge state='running' />] },
          { id: 'publish', cells: ['Publish docs', <StatusBadge state='done' />] },
        ]}
        empty='No matching runs'
      />
    </div>,
  )
  const table = component.getByRole('table', { name: 'Runs' })

  await page.keyboard.press('Tab')
  await expect(table.getByRole('row', { name: /Verify brand/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(table.getByRole('row', { name: /Publish docs/ })).toBeFocused()
  await expect(table.getByText('No matching runs')).toHaveCount(0)
  await checkA11y()
})

test('#881 AC4: exposes custom empty content in the semantic table', async ({
  mount,
  page,
  checkA11y,
}) => {
  await mount(
    <DataTable
      caption='Runs'
      columns={[
        { id: 'run', header: 'Run' },
        { id: 'status', header: 'Status' },
      ]}
      rows={[]}
      empty={<span>No matching runs</span>}
    />,
  )

  const table = page.getByRole('table', { name: 'Runs' })
  await expect(table.getByRole('cell', { name: 'No matching runs' })).toBeVisible()
  await checkA11y()
})
