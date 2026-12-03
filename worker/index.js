// Cloudflare Worker entry: serves the Vite build from `dist` (static assets
// binding) and handles the dynamic /api/* routes that used to live in api/*.js
// on Vercel. Configured in wrangler.toml.

import { buildAlbumsFromPaths } from '../shared/albums.js';

const PHOTOS_REPO = 'isaiahscape/private-photos';
const USER_AGENT = 'shenanigans-v3';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const HTML_ESCAPES = {
  '&': '&#38;',
  '<': '&#60;',
  '>': '&#62;',
  '"': '&#34;',
  "'": '&#39;',
};

const CONTENT_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.jfif': 'image/jpeg',
};

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function photosToken(env) {
  return env.GITHUB_PHOTOS_TOKEN || env.GITHUB_TOKEN || '';
}

async function handleContact(request, env) {
  if (request.method !== 'POST') {
    return json({ error: 'Method Not Allowed' }, 405, { Allow: 'POST' });
  }

  try {
    const raw = await request.text();
    if (raw.length > 64 * 1024) {
      return json({ error: 'Payload too large.' }, 413);
    }
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }

    const { name, email, message } = body || {};
    if (!isNonEmptyString(name) || !isNonEmptyString(email) || !isNonEmptyString(message)) {
      return json({ error: 'Missing required fields: name, email, message.' }, 400);
    }

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedMessage = message.trim();

    if (!EMAIL_RE.test(trimmedEmail)) {
      return json({ error: 'Please provide a valid return email address.' }, 400);
    }

    // Recipient and API key come from Worker secrets (see wrangler.toml).
    if (!env.RESEND_API_KEY || !env.CONTACT_TO_ADDRESS) {
      return json({ error: 'Email delivery is not configured.' }, 503);
    }

    const fromAddress = env.RESEND_FROM_ADDRESS || "Leonardo's Terrace <onboarding@resend.dev>";

    const html = `
      <div style="font-family: ui-sans-serif, system-ui, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #18181b;">
        <h2 style="margin: 0 0 16px 0; font-size: 18px;">New message from Leonardo's Terrace</h2>
        <p style="margin: 0 0 12px 0;"><strong>Name:</strong> ${escapeHtml(trimmedName)}</p>
        <p style="margin: 0 0 12px 0;"><strong>Reply-to:</strong> ${escapeHtml(trimmedEmail)}</p>
        <hr style="border: none; border-top: 1px solid #e4e4e7; margin: 16px 0;" />
        <p style="white-space: pre-wrap; line-height: 1.6; margin: 0;">${escapeHtml(trimmedMessage)}</p>
      </div>
    `;

    const resendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [env.CONTACT_TO_ADDRESS],
        reply_to: trimmedEmail,
        subject: `New contact form message from ${trimmedName}`,
        html,
      }),
    });

    const data = await resendRes.json().catch(() => ({}));
    if (!resendRes.ok) {
      const upstreamError =
        (typeof data?.message === 'string' && data.message) ||
        (typeof data?.error === 'string' && data.error) ||
        'Failed to deliver your message.';
      return json({ error: upstreamError }, resendRes.status || 502);
    }

    return json(data);
  } catch (error) {
    console.error('[api/contact] Failed to send email:', error);
    return json({ error: 'Something went wrong while delivering your message.' }, 500);
  }
}

async function handleGallery(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'Method Not Allowed' }, 405, { Allow: 'GET, HEAD' });
  }

  const cacheHeaders = { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=120' };
  const token = photosToken(env);

  if (token) {
    try {
      const treeRes = await fetch(`https://api.github.com/repos/${PHOTOS_REPO}/git/trees/HEAD?recursive=1`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': USER_AGENT,
        },
      });

      if (treeRes.ok) {
        const data = await treeRes.json();
        const tree = Array.isArray(data.tree) ? data.tree : [];
        const paths = tree.filter((node) => node.type === 'blob' && Boolean(node.path)).map((node) => node.path);
        return json({ source: 'github', albums: buildAlbumsFromPaths(paths) }, 200, cacheHeaders);
      }
      console.warn('[api/gallery] GitHub tree request failed:', treeRes.status);
    } catch (err) {
      console.warn('[api/gallery] GitHub fetch failed:', err);
    }
  }

  return json({ source: 'fallback', albums: null }, 200, cacheHeaders);
}

function decodeSegment(seg) {
  let decoded = seg;
  try {
    while (decoded.includes('%')) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
  } catch {
    // Ignore malformed URI sequences
  }
  return decoded;
}

async function handlePhoto(request, env, ctx, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  const segments = url.pathname
    .replace(/^\/api\/photos\/?/, '')
    .split('/')
    .filter(Boolean)
    .map(decodeSegment);

  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..' || s.includes('\\') || s.includes('/'))) {
    return new Response('Invalid photo path', { status: 400 });
  }

  // Cache photos at the edge: the GitHub fetches carry an Authorization
  // header, so Cloudflare would not cache them on its own.
  const cache = caches.default;
  const cacheKey = new Request(url.origin + url.pathname, { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === 'HEAD' ? new Response(null, cached) : cached;
  }

  const token = photosToken(env);
  if (!token) {
    return new Response('Photo not found', { status: 404 });
  }

  const filename = segments[segments.length - 1];
  const dot = filename.lastIndexOf('.');
  const ext = dot > 0 ? filename.slice(dot).toLowerCase() : '';
  const githubPath = segments.map((s) => encodeURIComponent(s)).join('/');

  const sources = [
    {
      url: `https://raw.githubusercontent.com/${PHOTOS_REPO}/HEAD/${githubPath}`,
      accept: 'application/vnd.github.v3.raw',
    },
    {
      url: `https://api.github.com/repos/${PHOTOS_REPO}/contents/${githubPath}?ref=HEAD`,
      accept: 'application/vnd.github.raw+json',
    },
  ];

  for (const source of sources) {
    const upstream = await fetch(source.url, {
      headers: { Authorization: `Bearer ${token}`, Accept: source.accept, 'User-Agent': USER_AGENT },
    });
    if (!upstream.ok) continue;

    const response = new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400, s-maxage=31536000, stale-while-revalidate=86400',
      },
    });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }

  return new Response('Photo not found', { status: 404 });
}

// The frontend (src/lib/imagePreview.ts) asks for resized previews through
// Vercel's optimizer URL shape, /_vercel/image?url=/path&w=..&q=.., in
// production. On Cloudflare the Images binding does the same job: fetch the
// original (static asset or private GitHub photo), resize and re-encode it,
// then cache the result at the edge.
//
// Widths and qualities are limited to the same allow-list as vercel.json so a
// visitor can't run up unique (billable) transformations with arbitrary values.
const PREVIEW_WIDTHS = [640, 750, 828, 1080, 1200];
const PREVIEW_QUALITIES = [65, 75];
// Animated GIFs and vector SVGs are passed through untouched.
const TRANSFORMABLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/bmp']);

function vercelImageTarget(url) {
  const target = url.searchParams.get('url') || '';
  if (!target.startsWith('/') || target.startsWith('//') || target.startsWith('/_vercel/')) return null;
  const resolved = new URL(target, url.origin);
  return resolved.origin === url.origin ? resolved : null;
}

function pickOutputFormat(request) {
  const accept = request.headers.get('Accept') || '';
  if (accept.includes('image/avif')) return 'image/avif';
  if (accept.includes('image/webp')) return 'image/webp';
  return 'image/jpeg';
}

async function handlePreviewImage(request, env, ctx, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  const target = vercelImageTarget(url);
  const width = Number(url.searchParams.get('w'));
  const quality = Number(url.searchParams.get('q') || 75);
  if (!target || !PREVIEW_WIDTHS.includes(width) || !PREVIEW_QUALITIES.includes(quality)) {
    return new Response('Invalid image request', { status: 400 });
  }

  const format = pickOutputFormat(request);
  const cache = caches.default;
  const cacheKey = new Request(
    `${url.origin}/_vercel/image?url=${encodeURIComponent(target.pathname)}&w=${width}&q=${quality}&f=${format}`,
    { method: 'GET' }
  );
  const cached = await cache.match(cacheKey);
  if (cached) {
    return request.method === 'HEAD' ? new Response(null, cached) : cached;
  }

  const originalRequest = new Request(target, { method: 'GET', headers: request.headers });
  const original = target.pathname.startsWith('/api/photos/')
    ? await handlePhoto(originalRequest, env, ctx, target)
    : await env.ASSETS.fetch(originalRequest);

  const sourceType = (original.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!original.ok || !original.body || !env.IMAGES || !TRANSFORMABLE_TYPES.has(sourceType)) {
    return original;
  }

  // Read the original once so it can still be served if the transform fails.
  const originalBytes = await original.arrayBuffer();
  let response;
  try {
    const result = await env.IMAGES.input(new Blob([originalBytes]).stream())
      .transform({ width, fit: 'scale-down' })
      .output({ format, quality });
    response = new Response(result.image(), {
      status: 200,
      headers: {
        'Content-Type': result.contentType(),
        'Cache-Control': 'public, max-age=86400, s-maxage=31536000, stale-while-revalidate=86400',
        Vary: 'Accept',
      },
    });
  } catch (err) {
    console.warn('[images] Transform failed, serving original:', err);
    return new Response(originalBytes, { status: 200, headers: original.headers });
  }

  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return request.method === 'HEAD' ? new Response(null, response) : response;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (pathname === '/_vercel/image') return await handlePreviewImage(request, env, ctx, url);
      if (pathname === '/api/contact') return await handleContact(request, env);
      if (pathname === '/api/gallery') return await handleGallery(request, env);
      if (pathname.startsWith('/api/photos/')) return await handlePhoto(request, env, ctx, url);
      if (pathname.startsWith('/api/')) return json({ error: 'Not Found' }, 404);
    } catch (err) {
      console.error('[worker] Unhandled error:', err);
      return new Response('Internal Server Error', { status: 500 });
    }

    // Everything else is a static asset; SPA fallback comes from the assets config.
    return env.ASSETS.fetch(request);
  },
};
