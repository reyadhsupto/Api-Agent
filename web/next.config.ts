import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Content-Security-Policy for app pages. Everything is served from this origin.
 * 'unsafe-inline' scripts cover the theme boot script and Next.js's inline
 * page data; the dev server also needs eval and a websocket for hot reload.
 */
const appCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

/**
 * Content-Security-Policy for the script sandbox page (public/script-sandbox).
 * API Workspace scripts run there in a Worker. The sandbox directive gives the
 * page an opaque origin even if it is opened directly, so it has no cookies or
 * storage; connect-src 'none' leaves scripts no network of their own.
 * 'unsafe-eval' is needed to compile user scripts, and only here.
 */
const scriptSandboxCsp = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval' blob:",
  "worker-src blob:",
  "connect-src 'none'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const commonHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  /** Security headers. API responses are framed by the Tools page, so they allow same-origin framing. */
  async headers() {
    return [
      {
        source: "/((?!api/|script-sandbox/).*)",
        headers: [
          ...commonHeaders,
          { key: "Content-Security-Policy", value: appCsp },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        source: "/script-sandbox/:path*",
        headers: [...commonHeaders, { key: "Content-Security-Policy", value: scriptSandboxCsp }],
      },
      {
        source: "/api/:path*",
        headers: [...commonHeaders, { key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
    ];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    root: process.cwd(),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
