import { join } from 'node:path';
import type { NextConfig } from 'next';

const api = process.env.API_URL ?? 'http://127.0.0.1:4000';
const dev = process.env.NODE_ENV === 'development';
const csp = [
  "default-src 'self'", `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`, "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self' data:", `connect-src 'self'${dev ? ' ws:' : ''}`, "media-src 'self' blob:", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
].join('; ');

export default {
  poweredByHeader: false,
  outputFileTracingRoot: join(import.meta.dirname, '../..'),
  devIndicators: false,
  // The browser only ever talks to this site; API calls are passed on to the backend.
  rewrites: async () => [{ source: '/api/:path*', destination: `${api}/v1/:path*` }],
  headers: async () => [{
    source: '/:path*',
    headers: [
      { key: 'Content-Security-Policy', value: csp }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'same-origin' },
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), display-capture=(self), geolocation=()' },
    ],
  }],
} satisfies NextConfig;
