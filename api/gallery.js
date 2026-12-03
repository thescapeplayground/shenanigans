import fs from 'fs';
import path from 'path';
import { buildAlbumsFromPaths } from '../shared/albums.js';

function scanLocalPhotos(baseDir, prefix = '') {
  if (!baseDir || !fs.existsSync(baseDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...scanLocalPhotos(full, rel));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const token = process.env.GITHUB_PHOTOS_TOKEN || process.env.GITHUB_TOKEN;
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120');

  if (token) {
    try {
      const treeRes = await fetch(
        'https://api.github.com/repos/isaiahscape/private-photos/git/trees/HEAD?recursive=1',
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'shenanigans-v3',
          },
        }
      );

      if (treeRes.ok) {
        const data = await treeRes.json();
        const tree = Array.isArray(data.tree) ? data.tree : [];
        const paths = tree
          .filter((node) => node.type === 'blob' && Boolean(node.path))
          .map((node) => node.path);
        const albums = buildAlbumsFromPaths(paths);
        return res.status(200).json({ source: 'github', albums });
      }
    } catch (err) {
      console.warn('[api/gallery] GitHub fetch failed, trying fallback:', err);
    }
  }

  try {
    const localBasePath = path.join(process.env.USERPROFILE || '', 'Downloads', 'private-photos');
    const localPaths = scanLocalPhotos(localBasePath);
    if (localPaths.length > 0) {
      const albums = buildAlbumsFromPaths(localPaths);
      return res.status(200).json({ source: 'local', albums });
    }
  } catch (err) {
    console.warn('[api/gallery] Local scan failed:', err);
  }

  return res.status(200).json({ source: 'fallback', albums: null });
}
