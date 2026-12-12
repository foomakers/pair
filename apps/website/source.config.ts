import { defineDocs, defineConfig } from 'fumadocs-mdx/config'

export const docs = defineDocs({
  dir: 'content/docs',
})

export default defineConfig()

// Keep localized pages outside the English CLI and llms.txt content tree.
export const translations = defineDocs({ dir: 'content/translations' })
