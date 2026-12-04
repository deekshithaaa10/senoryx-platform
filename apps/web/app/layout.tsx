import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { ToastProvider } from '@/components/ui';
import { themeScript } from '@/components/theme';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Senoryx Hiring', template: '%s · Senoryx Hiring' }, description: 'Jobs, candidates and interviews in one place.', robots: { index: false },
  icons: { icon: '/brand/favicon-32.png', apple: '/brand/apple-touch-icon.png' }, referrer: 'same-origin',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" data-theme="dark" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body><ToastProvider>{children}</ToastProvider></body>
    </html>
  );
}
