import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { TreeNode } from '../index'

it('#881 AC4: exposes the disclosure and reveals its child on activation', () => {
  render(
    <ul>
      <TreeNode label='Fleet control plane'>
        <TreeNode label='Extend brand kit' />
      </TreeNode>
    </ul>,
  )

  const parent = screen.getByRole('button', { name: 'Fleet control plane' })
  expect(parent).toHaveAttribute('aria-expanded', 'false')
  expect(screen.queryByText('Extend brand kit')).not.toBeVisible()

  fireEvent.click(parent)

  expect(parent).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText('Extend brand kit')).toBeVisible()
})
