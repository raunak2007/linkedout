import type { ReactNode } from 'react'

export const metadata = {
  title: 'LinkedOut',
  description: 'Kill LinkedIn Premium over iMessage. Keiki + Monid.',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: '64px auto', maxWidth: 560, padding: '0 24px', lineHeight: 1.5 }}>
        {children}
      </body>
    </html>
  )
}
