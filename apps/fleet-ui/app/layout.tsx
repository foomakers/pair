import type { ReactNode } from 'react'
import './globals.css'

export const metadata = { title: 'Fleet · pair' }

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang='en'>
      <body>{children}</body>
    </html>
  )
}
