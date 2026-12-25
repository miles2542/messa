#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const BUILT_IN_THEMES = new Map([
  ['/__fixture/themes/teams.css', path.join(REPO_ROOT, 'src-tauri', 'themes', 'teams.css')],
  ['/__fixture/themes/whatsapp.css', path.join(REPO_ROOT, 'src-tauri', 'themes', 'whatsapp.css')],
  ['/__fixture/themes/zalo.css', path.join(REPO_ROOT, 'src-tauri', 'themes', 'zalo.css')],
]);

const CSP_HEADER =
  "default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; connect-src 'self' http://ipc.localhost https://ipc.localhost;";

const AVATAR_SVG = (color, letter) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="80" height="80"><rect width="80" height="80" rx="40" fill="${color}"/><text x="40" y="42" dominant-baseline="central" text-anchor="middle" font-family="system-ui,sans-serif" font-size="34" font-weight="600" fill="#ffffff">${letter}</text></svg>`;

const SAMPLE_PHOTO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1d3557"/>
      <stop offset="100%" stop-color="#457b9d"/>
    </linearGradient>
    <linearGradient id="sun" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#ffb703"/>
      <stop offset="100%" stop-color="#fb8500"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="800" fill="url(#sky)"/>
  <circle cx="880" cy="240" r="110" fill="url(#sun)"/>
  <polygon points="0,800 320,380 620,660 880,430 1200,800" fill="#2a4a6a"/>
  <polygon points="220,800 540,460 920,800" fill="#1b263b"/>
  <rect x="60" y="60" width="340" height="84" rx="14" fill="rgba(0,0,0,0.4)"/>
  <text x="88" y="114" font-family="system-ui,sans-serif" font-size="34" font-weight="600" fill="#f1faee">Synthetic Photo 1200×800</text>
</svg>`;

const STATIC_ASSETS = new Map([
  ['/__fixture/app.css', { file: 'app.css', type: 'text/css; charset=utf-8' }],
  ['/__fixture/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
]);

const AVATARS = new Map([
  ['/__fixture/assets/avatar-alice.svg', AVATAR_SVG('#3b82f6', 'A')],
  ['/__fixture/assets/avatar-bob.svg', AVATAR_SVG('#10b981', 'B')],
  ['/__fixture/assets/avatar-carol.svg', AVATAR_SVG('#f59e0b', 'C')],
  ['/__fixture/assets/avatar-dave.svg', AVATAR_SVG('#ef4444', 'D')],
  ['/__fixture/assets/avatar-eve.svg', AVATAR_SVG('#8b5cf6', 'E')],
]);

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#0866ff"/></svg>`;

const OG_TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAPElEQVR4nO3QsQkAQAgEwRMM7L8WC3y+go3MdhDTg61kJ7m7/u9SO0BMhEyETIRMhEyETIRMhEyETBTyAPsgAyIvzdxNAAAAAElFTkSuQmCC',
  'base64',
);
const OG_TEST_WEBP = Buffer.from(
  'UklGRqYAAABXRUJQVlA4IJoAAACwBQCdASogACAAPkkQjkUikNCN+CgEhLYATplCOBvFvx0/ICsKAefF5E8gclC05Q15ko189AAA/v5aWQqHUT47xlQtZhKMGf/dkFIRV8LyS33sIawlOMl0vyyX90a/sXQ2Lvp6YvmJbpogW9YUwKiwnz9zGuTXBCHQCCPfgdT3cRqv1CEQ7Qtf2QrRm6wvpV9+t+k5CmPKAAAA',
  'base64',
);
const OG_TEST_HTML = `<!doctype html><html><head><meta property="og:title" content="Synthetic OG Page"><meta property="og:description" content="Fixture Open Graph subtitle"><meta property="og:image" content="/og-test.png"></head><body>ok</body></html>`;
const OG_TEST_WEBP_HTML = `<!doctype html><html><head><meta property="og:title" content="Synthetic WebP OG"><meta property="og:description" content="Fixture WebP subtitle"><meta property="og:image" content="/og-test.webp"></head><body>ok</body></html>`;

function isAppRoute(pathname) {
  return (
    pathname === '/messages/' ||
    pathname === '/messages' ||
    /^\/messages\/(?:e2ee\/)?t\/\d+\/?$/.test(pathname) ||
    /^\/messages\/(?:archived|requests|filtered|marketplace|spam|new)\/?$/.test(pathname) ||
    /^\/messenger_media\/?/.test(pathname)
  );
}

function send(res, status, contentType, body) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Security-Policy': CSP_HEADER,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export async function startFixtureServer({ port = 0, host = '127.0.0.1' } = {}) {
  if (host !== '127.0.0.1') {
    throw new Error(`fixture server must bind strictly to 127.0.0.1, got ${host}`);
  }

  const html = fs.readFileSync(path.join(__dirname, 'app.html'), 'utf8');
  const assetCache = new Map();
  for (const [route, meta] of STATIC_ASSETS) {
    assetCache.set(route, {
      type: meta.type,
      body: fs.readFileSync(path.join(__dirname, meta.file)),
    });
  }
  const themeCache = new Map();
  for (const [route, filePath] of BUILT_IN_THEMES) {
    if (fs.existsSync(filePath)) {
      themeCache.set(route, fs.readFileSync(filePath));
    }
  }

  const stats = {
    requests: 0,
    unexpectedRequests: [],
    paths: {},
  };

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    let pathname = '/';
    try {
      pathname = new URL(rawUrl, `http://${host}`).pathname;
    } catch {
      pathname = rawUrl;
    }

    stats.requests += 1;
    stats.paths[pathname] = (stats.paths[pathname] || 0) + 1;

    if (pathname === '/__fixture/stats') {
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify(stats));
      return;
    }

    if (pathname === '/__fixture/stats/reset' && req.method === 'POST') {
      stats.requests = 0;
      stats.unexpectedRequests.length = 0;
      stats.paths = {};
      send(res, 200, 'application/json; charset=utf-8', JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/favicon.ico') {
      send(res, 200, 'image/svg+xml', FAVICON_SVG);
      return;
    }

    if (pathname === '/og-test') {
      send(res, 200, 'text/html; charset=utf-8', OG_TEST_HTML);
      return;
    }

    if (pathname === '/og-test-webp') {
      send(res, 200, 'text/html; charset=utf-8', OG_TEST_WEBP_HTML);
      return;
    }

    if (pathname === '/og-test.png') {
      send(res, 200, 'image/png', OG_TEST_PNG);
      return;
    }

    if (pathname === '/og-test.webp') {
      send(res, 200, 'image/webp', OG_TEST_WEBP);
      return;
    }

    if (pathname === '/__fixture/assets/sample-photo.svg') {
      send(res, 200, 'image/svg+xml', SAMPLE_PHOTO_SVG);
      return;
    }

    if (AVATARS.has(pathname)) {
      send(res, 200, 'image/svg+xml', AVATARS.get(pathname));
      return;
    }

    if (assetCache.has(pathname)) {
      const asset = assetCache.get(pathname);
      send(res, 200, asset.type, asset.body);
      return;
    }

    if (themeCache.has(pathname)) {
      send(res, 200, 'text/css; charset=utf-8', themeCache.get(pathname));
      return;
    }

    if (isAppRoute(pathname)) {
      send(res, 200, 'text/html; charset=utf-8', html);
      return;
    }

    stats.unexpectedRequests.push({
      method: req.method || 'GET',
      path: pathname,
      at: Date.now(),
    });
    send(res, 404, 'text/plain; charset=utf-8', `Unexpected fixture path: ${pathname}`);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const origin = `http://${host}:${actualPort}`;

  return {
    server,
    host,
    port: actualPort,
    origin,
    url: `${origin}/messages/`,
    stats,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// Standalone CLI entry point.
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  let port = 0;
  for (let i = 2; i < process.argv.length; i += 1) {
    if (process.argv[i] === '--port' && process.argv[i + 1]) {
      port = Number(process.argv[i + 1]);
      i += 1;
    }
  }
  const fixture = await startFixtureServer({ port });
  console.log(JSON.stringify({ url: fixture.url, origin: fixture.origin, port: fixture.port }));
  const shutdown = async () => {
    await fixture.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
