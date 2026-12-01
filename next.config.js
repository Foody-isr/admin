const { withSentryConfig } = require('@sentry/nextjs/config');

/** @type {import('next').NextConfig} */
const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), usb=()" },
  { key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'" },
];

const loginRevision = process.env.VERCEL_GIT_COMMIT_SHA || '';
const uploadSourcemaps = Boolean(loginRevision && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT && process.env.SENTRY_AUTH_TOKEN);
const loginHeaders = loginRevision ? [{
  source: '/login',
  headers: [{ key: 'X-Foody-Login-Revision', value: loginRevision }],
}] : [];

const nextConfig = {
  env: { NEXT_PUBLIC_FOODY_LOGIN_REVISION: loginRevision, NEXT_PUBLIC_FOODY_RELEASE: loginRevision },
  poweredByHeader: false,
  webpack(config, { dev }) {
    // Isolated UI verification can run without a persistent webpack disk cache.
    if (dev && process.env.FOODY_PREVIEW_LOW_DISK === '1') config.cache = false;
    return config;
  },
  async redirects() {
    return [
      { source: "/:restaurantId/reels", destination: "/:restaurantId/settings/stories", permanent: false },
      { source: "/:restaurantId/website", destination: "/:restaurantId/website-v3", permanent: false },
      { source: "/:restaurantId/website-v2", destination: "/:restaurantId/website-v3", permanent: false },
    ];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }, ...loginHeaders, {
      source: '/courier-route',
      headers: [
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    }];
  },
};

module.exports = withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  telemetry: false,
  sourcemaps: { disable: !uploadSourcemaps, deleteSourcemapsAfterUpload: true },
  release: { name: loginRevision ? `foodyadmin@${loginRevision}` : undefined, create: uploadSourcemaps, finalize: uploadSourcemaps },
});
