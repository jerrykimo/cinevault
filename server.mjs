import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const PUBLIC_DIR = path.join(__dirname, 'public');
const VAULT_FILE = path.join(__dirname, 'vault.json');
const AUTH_FILE = path.join(__dirname, 'auth.json');
const BOOKMARKS_FILE = path.join(__dirname, 'bookmarks.json');
const SERIES_META_FILE = path.join(__dirname, 'series-meta.json');
const HISTORY_FILE = path.join(__dirname, 'history.json');

// Lightweight .env loader (no external dependency required)
const ENV_FILE = path.join(__dirname, '.env');
if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const PORT = Number(process.env.PORT || 8098);
const JELLYFIN_URL = (process.env.JELLYFIN_URL || 'http://127.0.0.1:8096').replace(/\/$/, '');
const JELLYFIN_USER = process.env.JELLYFIN_USER || '';
const JELLYFIN_PASS = process.env.JELLYFIN_PASS || '';
const PRIVATE_MEDIA_DIR = process.env.PRIVATE_MEDIA_DIR || '';
const HIDE_PATTERNS = (process.env.HIDE_MOVIE_PATTERNS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => new RegExp(s, 'i'));
const VAULT_TTL_MS = 30 * 60 * 1000;
const AUTH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const CLIENT_AUTH =
  'MediaBrowser Client="CineVault", Device="LAN-BFF", DeviceId="cinevault-bff-1", Version="1.0.0"';

// ---- Vault persistence & crypto ----
function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPin(pin, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const derived = crypto.scryptSync(String(pin), salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function loadVault() {
  if (!fs.existsSync(VAULT_FILE)) {
    const defaultPin = process.env.CINEVAULT_DEFAULT_PIN || '8888';
    const initial = {
      pinHash: hashPin(defaultPin),
      isDefaultPin: defaultPin === '8888',
      privateLibraryNames: ['Private'],
      lockedItems: [],
    };
    fs.writeFileSync(VAULT_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  const data = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf-8'));
  data.privateLibraryNames ||= ['Private'];
  data.lockedItems ||= [];
  return data;
}

function saveVault(vault) {
  fs.writeFileSync(VAULT_FILE, JSON.stringify(vault, null, 2), 'utf-8');
}

let vaultData = loadVault();
const vaultSessions = new Map(); // token -> expiresAt
const failedAttempts = new Map(); // ip -> { count, until }
const loginFailedAttempts = new Map(); // ip -> { count, until }

function loadAuth() {
  if (!fs.existsSync(AUTH_FILE)) {
    const defaultUser = process.env.CINEVAULT_DEFAULT_USER || 'admin';
    const defaultPass = process.env.CINEVAULT_DEFAULT_PASS || '8888';
    const initial = {
      username: defaultUser,
      passwordHash: hashPin(defaultPass),
      isDefaultPassword: defaultPass === '8888',
      sessionSecret: crypto.randomBytes(32).toString('hex'),
    };
    fs.writeFileSync(AUTH_FILE, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  return JSON.parse(fs.readFileSync(AUTH_FILE, 'utf-8'));
}

function saveAuth(auth) {
  fs.writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), 'utf-8');
}

let authData = loadAuth();

function signAuthCookie(username, expMs) {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: expMs })).toString('base64url');
  const sig = crypto.createHmac('sha256', authData.sessionSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function getSiteAuth(req) {
  const cookies = parseCookies(req);
  const raw = cookies.lc_auth;
  if (!raw || !raw.includes('.')) return null;
  const [payload, sig] = raw.split('.');
  const expected = crypto.createHmac('sha256', authData.sessionSecret).update(payload).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    if (!data.exp || Date.now() > data.exp) return null;
    if (data.u !== authData.username) return null;
    return data;
  } catch {
    return null;
  }
}

function loadBookmarks() {
  if (!fs.existsSync(BOOKMARKS_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(BOOKMARKS_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveBookmarks(bm) {
  fs.writeFileSync(BOOKMARKS_FILE, JSON.stringify(bm, null, 2), 'utf-8');
}

let bookmarksData = loadBookmarks();

function loadSeriesMeta() {
  if (!fs.existsSync(SERIES_META_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(SERIES_META_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveSeriesMeta(m) {
  fs.writeFileSync(SERIES_META_FILE, JSON.stringify(m, null, 2), 'utf-8');
}

let seriesMetaCache = loadSeriesMeta();

function loadHistory() {
  if (!fs.existsSync(HISTORY_FILE)) return [];
  try {
    const arr = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveHistory(arr) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(arr, null, 2), 'utf-8');
}

let historyData = loadHistory();

async function recordHistory(itemId, positionSec) {
  if (!itemId) return;
  try {
    const item = await getItemForCheck(itemId);
    const pos = Math.max(0, Math.floor(Number(positionSec || 0)));
    const runtimeSec = item?.RunTimeTicks ? Math.round(item.RunTimeTicks / 10000000) : 0;
    const entry = {
      id: itemId,
      name: item?.Name || itemId,
      path: item?.Path || '',
      positionSec: pos,
      runtimeSec,
      playedAt: new Date().toISOString(),
    };
    historyData = [entry, ...historyData.filter((x) => x.id !== itemId)].slice(0, 100);
    saveHistory(historyData);
  } catch {}
}

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.ts', '.m4v', '.webm', '.rmvb']);

function isPathLocked(targetPath) {
  if (!targetPath) return false;
  const { paths } = getLockedSets();
  for (const p of paths) {
    if (isPathUnder(targetPath, p)) return true;
  }
  return false;
}

function slugSeriesKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[._-]+/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function resolveSeriesMeta(rawTitle) {
  const cleanTitle = rawTitle.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const key = slugSeriesKey(cleanTitle);
  if (!key) return null;
  if (seriesMetaCache[key]) return { key, ...seriesMetaCache[key] };

  try {
    const candidates = await jfJson('/Items/RemoteSearch/Series', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ SearchInfo: { Name: cleanTitle } }),
    });
    const pick =
      (candidates || []).find(
        (c) =>
          c.ProductionYear &&
          c.ImageUrl &&
          c.Overview &&
          !/specials|podcast|特辑/i.test(c.Name || '')
      ) ||
      (candidates || []).find((c) => c.ProductionYear && c.ImageUrl) ||
      (candidates || [])[0];

    const entry = {
      title: pick?.Name || cleanTitle,
      originalTitle: cleanTitle,
      year: pick?.ProductionYear || null,
      overview: pick?.Overview || '',
      remoteImageUrl: pick?.ImageUrl || '',
    };
    seriesMetaCache[key] = entry;
    saveSeriesMeta(seriesMetaCache);
    return { key, ...entry };
  } catch {
    return {
      key,
      title: cleanTitle,
      originalTitle: cleanTitle,
      year: null,
      overview: '',
      remoteImageUrl: '',
    };
  }
}

function parseEpisodeInfo(it, knownSeriesDirs) {
  const p = it.Path || '';
  const base = path.basename(p);
  // 1) Standard SxxEyy in filename
  const m = base.match(/^(.*?)[.\s_-]+S(\d{1,2})E(\d{1,3})\b/i);
  if (m) {
    const rawTitle = m[1].replace(/[._]+/g, ' ').trim();
    const seasonNum = Number(m[2]);
    const epNum = Number(m[3]);
    return {
      rawTitle,
      key: slugSeriesKey(rawTitle),
      seasonNum,
      seasonLabel: `第 ${seasonNum} 季`,
      epNum,
      epLabel: `S${String(seasonNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`,
      displayName: base.replace(/\.[^.]+$/, ''),
    };
  }

  // 2) Subfolder inside a known series directory (e.g. House_of_the_Dragon\4K 内嵌字幕版 MP4\01.mp4)
  const norm = normalizeWinPath(p);
  for (const [dirNorm, info] of knownSeriesDirs.entries()) {
    if (norm.startsWith(dirNorm + '\\')) {
      const rel = p.slice(dirNorm.length + 1);
      const parts = rel.split(/[\\/]/);
      const subLabel = parts.length > 1 ? parts[0] : '正片';
      const numMatch = base.match(/^(\d{1,3})(?:\((\d+)\))?/);
      const epNum = numMatch ? Number(numMatch[1]) : 999;
      return {
        rawTitle: info.rawTitle,
        key: info.key,
        seasonNum: 99,
        seasonLabel: subLabel,
        epNum,
        epLabel: numMatch ? `E${String(epNum).padStart(2, '0')}${numMatch[2] ? ` (${numMatch[2]})` : ''}` : base,
        displayName: base.replace(/\.[^.]+$/, ''),
      };
    }
  }
  return null;
}

async function groupSeriesAndMovies(cinemaItems) {
  // Pass 1: discover parent folders of SxxEyy files (excluding library root itself)
  const knownSeriesDirs = new Map();
  for (const it of cinemaItems) {
    const p = it.path || '';
    const base = path.basename(p);
    const m = base.match(/^(.*?)[.\s_-]+S(\d{1,2})E(\d{1,3})\b/i);
    if (m) {
      const dir = path.dirname(p);
      const dirName = path.basename(dir);
      const rawTitle = m[1].replace(/[._]+/g, ' ').trim();
      const key = slugSeriesKey(rawTitle);
      if (dirName && slugSeriesKey(dirName) === key) {
        knownSeriesDirs.set(normalizeWinPath(dir), { rawTitle, key });
      }
    }
  }

  // Pass 2: split into series buckets and standalone movies
  const buckets = new Map(); // key -> { rawTitle, items: [] }
  const movies = [];
  for (const it of cinemaItems) {
    const epInfo = parseEpisodeInfo({ Path: it.path }, knownSeriesDirs);
    if (epInfo && epInfo.key) {
      if (!buckets.has(epInfo.key)) {
        buckets.set(epInfo.key, { rawTitle: epInfo.rawTitle, items: [] });
      }
      buckets.get(epInfo.key).items.push({ ...it, epInfo });
    } else {
      movies.push(it);
    }
  }

  const seriesList = [];
  for (const [key, bucket] of buckets.entries()) {
    // Only form a series if there are >= 2 episodes (single episode stays as normal card)
    if (bucket.items.length < 2) {
      movies.push(...bucket.items);
      continue;
    }
    const meta = await resolveSeriesMeta(bucket.rawTitle);
    const seasonMap = new Map();
    for (const ep of bucket.items) {
      const sKey = `${ep.epInfo.seasonNum}:${ep.epInfo.seasonLabel}`;
      if (!seasonMap.has(sKey)) {
        seasonMap.set(sKey, {
          seasonNum: ep.epInfo.seasonNum,
          label: ep.epInfo.seasonLabel,
          episodes: [],
        });
      }
      seasonMap.get(sKey).episodes.push({
        ...ep,
        epLabel: ep.epInfo.epLabel,
        epNum: ep.epInfo.epNum,
        name: ep.epInfo.displayName,
      });
    }
    const seasons = Array.from(seasonMap.values())
      .sort((a, b) => a.seasonNum - b.seasonNum)
      .map((s) => ({
        ...s,
        episodes: s.episodes.sort((a, b) => a.epNum - b.epNum || a.name.localeCompare(b.name)),
      }));

    const firstWithSize = bucket.items[0];
    seriesList.push({
      id: `series:${key}`,
      key,
      isSeries: true,
      name: meta?.title || bucket.rawTitle,
      originalTitle: meta?.originalTitle || bucket.rawTitle,
      year: meta?.year || firstWithSize?.year || null,
      overview: meta?.overview || '',
      posterUrl: meta?.remoteImageUrl ? `/api/series-poster/${encodeURIComponent(key)}` : null,
      episodeCount: bucket.items.length,
      seasonCount: seasons.length,
      badges: ['剧集', `${seasons.length} 组`, `${bucket.items.length} 集`],
      seasons,
    });
  }

  return { series: seriesList, movies };
}

function normalizeWinPath(p) {
  if (!p) return '';
  return p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

function isPathUnder(targetPath, prefixPath) {
  const t = normalizeWinPath(targetPath);
  const p = normalizeWinPath(prefixPath);
  if (!t || !p) return false;
  return t === p || t.startsWith(p + '\\');
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function getVaultSession(req) {
  const cookies = parseCookies(req);
  const token = cookies.lc_vault;
  if (!token) return null;
  const exp = vaultSessions.get(token);
  if (!exp) return null;
  if (Date.now() > exp) {
    vaultSessions.delete(token);
    return null;
  }
  return { token, expiresAt: exp };
}

function isVaultUnlocked(req) {
  return Boolean(getVaultSession(req));
}

function getLockedSets() {
  const ids = new Set(vaultData.lockedItems.map((x) => x.id));
  const paths = vaultData.lockedItems.map((x) => x.path).filter(Boolean);
  if (PRIVATE_MEDIA_DIR) paths.push(PRIVATE_MEDIA_DIR);
  return { ids, paths };
}

function isItemLocked(item) {
  if (!item) return false;
  const { ids, paths } = getLockedSets();
  if (item.Id && ids.has(item.Id)) return true;
  if (item.ParentId && ids.has(item.ParentId)) return true;
  if (item.Name && vaultData.privateLibraryNames.includes(item.Name) && item.Type === 'CollectionFolder') {
    return true;
  }
  if (item.Path) {
    for (const p of paths) {
      if (isPathUnder(item.Path, p)) return true;
    }
  }
  return false;
}

// ---- Jellyfin client ----
let jfSession = null; // { token, userId }

async function jfAuth() {
  if (!JELLYFIN_USER) {
    throw new Error('Missing JELLYFIN_USER in environment or .env');
  }
  const resp = await fetch(`${JELLYFIN_URL}/Users/AuthenticateByName`, {
    method: 'POST',
    headers: {
      Authorization: CLIENT_AUTH,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ Username: JELLYFIN_USER, Pw: JELLYFIN_PASS }),
  });
  if (!resp.ok) {
    throw new Error(`Jellyfin auth failed: ${resp.status}`);
  }
  const data = await resp.json();
  jfSession = { token: data.AccessToken, userId: data.User.Id };
  return jfSession;
}

async function ensureJf() {
  if (!jfSession) await jfAuth();
  return jfSession;
}

async function jfFetch(apiPath, opts = {}, retry = true) {
  const s = await ensureJf();
  const headers = {
    Authorization: `${CLIENT_AUTH}, Token="${s.token}"`,
    ...(opts.headers || {}),
  };
  const resp = await fetch(`${JELLYFIN_URL}${apiPath}`, { ...opts, headers });
  if (resp.status === 401 && retry) {
    jfSession = null;
    return jfFetch(apiPath, opts, false);
  }
  return resp;
}

async function jfJson(apiPath, opts = {}) {
  const resp = await jfFetch(apiPath, opts);
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    const err = new Error(`Jellyfin ${apiPath} -> ${resp.status}: ${txt.slice(0, 200)}`);
    err.status = resp.status;
    throw err;
  }
  const text = await resp.text();
  return text ? JSON.parse(text) : null;
}

// Item cache for fast vault check on streaming/images
const itemCheckCache = new Map(); // id -> { item, ts }
async function getItemForCheck(id) {
  const cleanId = id.replace(/-/g, '');
  const hit = itemCheckCache.get(cleanId);
  if (hit && Date.now() - hit.ts < 15000) return hit.item;
  const s = await ensureJf();
  try {
    const item = await jfJson(`/Users/${s.userId}/Items/${cleanId}?Fields=Path`);
    itemCheckCache.set(cleanId, { item, ts: Date.now() });
    return item;
  } catch {
    return null;
  }
}

async function ensureItemAllowed(req, id) {
  if (isVaultUnlocked(req)) return true;
  const cleanId = id.replace(/-/g, '');
  const { ids } = getLockedSets();
  if (ids.has(cleanId)) return false;
  const item = await getItemForCheck(cleanId);
  if (!item) return true;
  return !isItemLocked(item);
}

// ---- Helpers ----
function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > 1024 * 1024) throw new Error('Body too large');
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw ? JSON.parse(raw) : {};
}

function formatItem(it) {
  const ms = it.MediaSources?.[0];
  const streams = ms?.MediaStreams || [];
  const v = streams.find((s) => s.Type === 'Video');
  const a = streams.find((s) => s.Type === 'Audio');
  const hasSubs = streams.some((s) => s.Type === 'Subtitle');
  const runtimeSec = it.RunTimeTicks ? Math.round(it.RunTimeTicks / 10000000) : 0;
  const resumeSec = it.UserData?.PlaybackPositionTicks
    ? Math.round(it.UserData.PlaybackPositionTicks / 10000000)
    : 0;

  let resLabel = '';
  if (v?.Height >= 2000 || v?.Width >= 3800) resLabel = '4K';
  else if (v?.Height >= 1000 || v?.Width >= 1900) resLabel = '1080p';
  else if (v?.Height >= 700) resLabel = '720p';

  const badges = [];
  if (resLabel) badges.push(resLabel);
  if (v?.VideoRangeType && v.VideoRangeType !== 'SDR') badges.push(v.VideoRangeType.replace('DOVIWithHDR10', 'DV · HDR').replace('DOVI', 'DV'));
  if (v?.Codec) badges.push(v.Codec.toUpperCase());
  if (a?.Codec) badges.push(a.Codec.toUpperCase());
  if (hasSubs) badges.push('SUB');

  const sizeBytes = ms?.Size || 0;
  let displayName = it.Name;
  if (/^(new folder|新建文件夹)$/i.test(displayName || '') && it.Path) {
    displayName = path.basename(it.Path, path.extname(it.Path));
  }
  return {
    id: it.Id,
    name: displayName,
    originalTitle: it.OriginalTitle || '',
    type: it.Type,
    isFolder: Boolean(it.IsFolder),
    year: it.ProductionYear || null,
    overview: it.Overview || '',
    path: it.Path || '',
    parentId: it.ParentId || null,
    rating: it.CommunityRating ? Number(it.CommunityRating.toFixed(1)) : null,
    genres: it.Genres || [],
    people: (it.People || [])
      .filter((p) => p.Type === 'Director' || p.Type === 'Actor')
      .slice(0, 6)
      .map((p) => ({ name: p.Name, role: p.Type === 'Director' ? '导演' : p.Role || '演员' })),
    runtimeSec,
    resumeSec,
    played: Boolean(it.UserData?.Played),
    sizeBytes,
    badges,
    hasPoster: Boolean(it.ImageTags?.Primary),
    hasBackdrop: Boolean(it.BackdropImageTags?.length || it.ImageTags?.Thumb),
    hasLogo: Boolean(it.ImageTags?.Logo),
    posterUrl: it.ImageTags?.Primary ? `/jf/Items/${it.Id}/Images/Primary?maxWidth=480&quality=90` : null,
    backdropUrl: it.BackdropImageTags?.length
      ? `/jf/Items/${it.Id}/Images/Backdrop/0?maxWidth=1600&quality=88`
      : it.ImageTags?.Thumb
      ? `/jf/Items/${it.Id}/Images/Thumb?maxWidth=1280&quality=88`
      : null,
    logoUrl: it.ImageTags?.Logo ? `/jf/Items/${it.Id}/Images/Logo?maxWidth=600` : null,
    locked: isItemLocked(it),
    seriesName: it.SeriesName || null,
    seasonName: it.SeasonName || null,
    indexNumber: it.IndexNumber ?? null,
    parentIndexNumber: it.ParentIndexNumber ?? null,
  };
}

function isCinemaFeature(item) {
  if (HIDE_PATTERNS.some((re) => re.test(item.path || ''))) {
    return false;
  }
  // Real movies / episodes / feature-length files
  if (item.sizeBytes >= 450 * 1024 * 1024) return true; // >= 450MB
  if (item.runtimeSec >= 2400) return true; // >= 40 mins
  return false;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// ---- Proxy helpers ----
async function proxyJellyfinImage(req, res, urlObj) {
  const match = urlObj.pathname.match(/^\/jf\/Items\/([^/]+)\/Images\/(.+)$/);
  if (!match) return sendJson(res, 404, { error: 'Bad image path' });
  const [, itemId, rest] = match;
  if (!(await ensureItemAllowed(req, itemId))) {
    return sendJson(res, 403, { error: 'Locked' });
  }
  const upstream = await jfFetch(`/Items/${itemId}/Images/${rest}${urlObj.search}`);
  if (!upstream.ok) {
    res.writeHead(upstream.status);
    return res.end();
  }
  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'image/jpeg',
    'Cache-Control': isVaultUnlocked(req) ? 'no-store' : 'public, max-age=3600',
  });
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.end(buf);
}

async function proxyJellyfinVideo(req, res, urlObj) {
  const match = urlObj.pathname.match(/^\/jf\/videos\/([^/]+)\/(.+)$/i);
  if (!match) return sendJson(res, 404, { error: 'Bad video path' });
  const [, itemId] = match;
  if (!(await ensureItemAllowed(req, itemId))) {
    return sendJson(res, 403, { error: 'Vault locked' });
  }

  // Strip /jf prefix and forward cleanly; server injects X-Emby-Token
  const upstreamPath = urlObj.pathname.replace(/^\/jf/, '') + urlObj.search;
  const reqHeaders = {};
  if (req.headers.range) reqHeaders.Range = req.headers.range;

  const s = await ensureJf();
  const upstreamUrl = `${JELLYFIN_URL}${upstreamPath}`;
  const upResp = await fetch(upstreamUrl, {
    method: req.method,
    headers: {
      Authorization: `${CLIENT_AUTH}, Token="${s.token}"`,
      ...reqHeaders,
    },
  });

  const ctype = upResp.headers.get('content-type') || '';
  // Rewrite m3u8 playlists to strip ApiKey if Jellyfin emits absolute/apiKey references
  if (urlObj.pathname.endsWith('.m3u8') || ctype.includes('mpegurl')) {
    let text = await upResp.text();
    text = text
      .replace(/^\/videos\//gim, '/jf/videos/')
      .replace(/([?&])ApiKey=[^&\r\n]+(&?)/gi, (_, p1, p2) => (p1 === '?' && p2 ? '?' : ''))
      .replace(/[?&]$/gm, '');
    res.writeHead(upResp.status, {
      'Content-Type': ctype || 'application/vnd.apple.mpegurl',
      'Cache-Control': 'no-store',
    });
    return res.end(text);
  }

  const outHeaders = { 'Cache-Control': 'no-store' };
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const val = upResp.headers.get(h);
    if (val) outHeaders[h] = val;
  }
  res.writeHead(upResp.status, outHeaders);
  if (!upResp.body) return res.end();

  const reader = upResp.body.getReader();
  const pump = async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (res.destroyed) {
          reader.cancel().catch(() => {});
          break;
        }
        if (!res.write(value)) {
          await new Promise((r) => res.once('drain', r));
        }
      }
      if (!res.destroyed) res.end();
    } catch {
      if (!res.destroyed) res.destroy();
    }
  };
  pump();
}

// ---- HTTP Server ----
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = urlObj.pathname;

    // ---- Site Auth endpoints (public) ----
    if (p === '/api/auth/status' && req.method === 'GET') {
      const sess = getSiteAuth(req);
      return sendJson(res, 200, {
        authenticated: Boolean(sess),
        username: sess ? authData.username : null,
        isDefaultPassword: Boolean(authData.isDefaultPassword),
      });
    }

    if (p === '/api/auth/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || 'local';
      const rec = loginFailedAttempts.get(ip);
      if (rec && Date.now() < rec.until) {
        const waitSec = Math.ceil((rec.until - Date.now()) / 1000);
        return sendJson(res, 429, { error: `尝试过多，请 ${waitSec} 秒后再试` });
      }
      const { username, password } = await readBody(req);
      const uOk = String(username || '').trim().toLowerCase() === authData.username.toLowerCase();
      const pOk = verifyPin(password || '', authData.passwordHash);
      if (!uOk || !pOk) {
        const nextCount = (rec?.count || 0) + 1;
        loginFailedAttempts.set(ip, {
          count: nextCount,
          until: nextCount >= 6 ? Date.now() + 30000 : 0,
        });
        return sendJson(res, 401, { error: '账号或密码错误' });
      }
      loginFailedAttempts.delete(ip);
      const exp = Date.now() + AUTH_TTL_MS;
      const cookieVal = signAuthCookie(authData.username, exp);
      return sendJson(
        res,
        200,
        { ok: true, username: authData.username, isDefaultPassword: Boolean(authData.isDefaultPassword) },
        { 'Set-Cookie': `lc_auth=${cookieVal}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(AUTH_TTL_MS / 1000)}` }
      );
    }

    if (p === '/api/auth/logout' && req.method === 'POST') {
      const vs = getVaultSession(req);
      if (vs) vaultSessions.delete(vs.token);
      return sendJson(
        res,
        200,
        { ok: true },
        {
          'Set-Cookie': [
            'lc_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
            'lc_vault=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
          ],
        }
      );
    }

    // Require site auth for all /api/* and /jf/* routes
    const isProtectedRoute = p.startsWith('/api/') || p.startsWith('/jf/');
    if (isProtectedRoute && !getSiteAuth(req)) {
      return sendJson(res, 401, { error: '需要登录', needLogin: true });
    }

    if (p === '/api/auth/change-password' && req.method === 'POST') {
      const { currentPassword, newPassword, newUsername } = await readBody(req);
      if (!verifyPin(currentPassword || '', authData.passwordHash)) {
        return sendJson(res, 401, { error: '当前密码不正确' });
      }
      if (!newPassword || String(newPassword).trim().length < 4) {
        return sendJson(res, 400, { error: '新密码至少 4 位' });
      }
      if (newUsername && String(newUsername).trim()) {
        authData.username = String(newUsername).trim();
      }
      authData.passwordHash = hashPin(String(newPassword).trim());
      authData.isDefaultPassword = false;
      saveAuth(authData);
      const exp = Date.now() + AUTH_TTL_MS;
      const cookieVal = signAuthCookie(authData.username, exp);
      return sendJson(
        res,
        200,
        { ok: true, username: authData.username },
        { 'Set-Cookie': `lc_auth=${cookieVal}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(AUTH_TTL_MS / 1000)}` }
      );
    }

    if (p.startsWith('/jf/Items/') && p.includes('/Images/')) {
      return await proxyJellyfinImage(req, res, urlObj);
    }
    if (/^\/jf\/videos\//i.test(p)) {
      return await proxyJellyfinVideo(req, res, urlObj);
    }

    if (p === '/api/status' && req.method === 'GET') {
      const sess = getVaultSession(req);
      let jellyfinOk = false;
      try {
        const r = await fetch(`${JELLYFIN_URL}/health`);
        jellyfinOk = r.ok;
      } catch {}
      return sendJson(res, 200, {
        vaultUnlocked: Boolean(sess),
        vaultExpiresAt: sess?.expiresAt || null,
        isDefaultPin: Boolean(vaultData.isDefaultPin),
        lockedCount: vaultData.lockedItems.length,
        jellyfinOk,
      });
    }

    if (p === '/api/vault/unlock' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || 'local';
      const rec = failedAttempts.get(ip);
      if (rec && Date.now() < rec.until) {
        const waitSec = Math.ceil((rec.until - Date.now()) / 1000);
        return sendJson(res, 429, { error: `尝试过多，请 ${waitSec} 秒后再试` });
      }
      const { pin } = await readBody(req);
      if (!verifyPin(pin || '', vaultData.pinHash)) {
        const nextCount = (rec?.count || 0) + 1;
        failedAttempts.set(ip, {
          count: nextCount,
          until: nextCount >= 5 ? Date.now() + 30000 : 0,
        });
        return sendJson(res, 401, { error: '密码不正确' });
      }
      failedAttempts.delete(ip);
      const token = crypto.randomBytes(24).toString('hex');
      const expiresAt = Date.now() + VAULT_TTL_MS;
      vaultSessions.set(token, expiresAt);
      return sendJson(
        res,
        200,
        { ok: true, expiresAt },
        { 'Set-Cookie': `lc_vault=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(VAULT_TTL_MS / 1000)}` }
      );
    }

    if (p === '/api/vault/lock' && req.method === 'POST') {
      const sess = getVaultSession(req);
      if (sess) vaultSessions.delete(sess.token);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': 'lc_vault=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
      );
    }

    if (p === '/api/vault/change-pin' && req.method === 'POST') {
      const { currentPin, newPin } = await readBody(req);
      if (!newPin || String(newPin).trim().length < 4) {
        return sendJson(res, 400, { error: '新密码至少 4 位' });
      }
      if (!verifyPin(currentPin || '', vaultData.pinHash)) {
        return sendJson(res, 401, { error: '当前密码不正确' });
      }
      vaultData.pinHash = hashPin(String(newPin).trim());
      vaultData.isDefaultPin = false;
      saveVault(vaultData);
      return sendJson(res, 200, { ok: true });
    }

    if (p.startsWith('/api/series-poster/') && req.method === 'GET') {
      const key = decodeURIComponent(p.split('/')[3] || '');
      const meta = seriesMetaCache[key];
      if (!meta?.remoteImageUrl) {
        res.writeHead(404);
        return res.end();
      }
      const imgResp = await fetch(meta.remoteImageUrl);
      if (!imgResp.ok) {
        res.writeHead(imgResp.status);
        return res.end();
      }
      res.writeHead(200, {
        'Content-Type': imgResp.headers.get('content-type') || 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
      });
      return res.end(Buffer.from(await imgResp.arrayBuffer()));
    }

    if (p === '/api/vault/lock-item' && req.method === 'POST') {
      const { id, fsPath, name } = await readBody(req);
      if (fsPath) {
        const s = await ensureJf();
        const vf = await jfJson('/Library/VirtualFolders');
        const roots = (vf || []).flatMap((v) => v.Locations || []);
        if (!roots.some((r) => isPathUnder(fsPath, r))) {
          return sendJson(res, 403, { error: '非法路径' });
        }
        const norm = normalizeWinPath(fsPath);
        const fsId = 'fs:' + crypto.createHash('sha1').update(norm).digest('hex').slice(0, 16);
        if (!vaultData.lockedItems.some((x) => normalizeWinPath(x.path) === norm)) {
          vaultData.lockedItems.push({
            id: fsId,
            name: name || path.basename(fsPath),
            path: fsPath,
            type: 'Folder',
            isFolder: true,
            addedAt: new Date().toISOString(),
          });
          saveVault(vaultData);
          itemCheckCache.clear();
        }
        return sendJson(res, 200, { ok: true, lockedCount: vaultData.lockedItems.length });
      }

      if (!id) return sendJson(res, 400, { error: 'Missing id' });
      const s = await ensureJf();
      const item = await jfJson(`/Users/${s.userId}/Items/${id}?Fields=Path`);
      if (!vaultData.lockedItems.some((x) => x.id === item.Id)) {
        vaultData.lockedItems.push({
          id: item.Id,
          name: item.Name,
          path: item.Path || '',
          type: item.Type,
          isFolder: Boolean(item.IsFolder),
          addedAt: new Date().toISOString(),
        });
        saveVault(vaultData);
        itemCheckCache.clear();
      }
      return sendJson(res, 200, { ok: true, lockedCount: vaultData.lockedItems.length });
    }

    if (p === '/api/vault/unlock-item' && req.method === 'POST') {
      if (!isVaultUnlocked(req)) return sendJson(res, 403, { error: '需要先解锁保险箱' });
      const { id, fsPath } = await readBody(req);
      const norm = fsPath ? normalizeWinPath(fsPath) : '';
      vaultData.lockedItems = vaultData.lockedItems.filter(
        (x) => x.id !== id && (!norm || normalizeWinPath(x.path) !== norm)
      );
      saveVault(vaultData);
      itemCheckCache.clear();
      return sendJson(res, 200, { ok: true, lockedCount: vaultData.lockedItems.length });
    }

    if (p === '/api/home' && req.method === 'GET') {
      const s = await ensureJf();
      const unlocked = isVaultUnlocked(req);
      const [viewsRes, resumeRes, allRes] = await Promise.all([
        jfJson(`/Users/${s.userId}/Views`),
        jfJson(`/Users/${s.userId}/Items/Resume?Limit=16&Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio,Genres,People`),
        jfJson(`/Users/${s.userId}/Items?Recursive=true&IncludeItemTypes=Movie,Episode,Video&Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio,Genres,People&SortBy=DateCreated,SortName&SortOrder=Descending&Limit=1000`),
      ]);

      const views = (viewsRes?.Items || []).filter(
        (v) => unlocked || !vaultData.privateLibraryNames.includes(v.Name)
      );

      const filterAllowed = (arr) =>
        (arr || []).filter((it) => unlocked || !isItemLocked(it)).map(formatItem);

      const resume = filterAllowed(resumeRes?.Items);
      const allItems = filterAllowed(allRes?.Items);
      const rawCinema = allItems
        .filter(isCinemaFeature)
        .sort((a, b) => Number(b.hasPoster) - Number(a.hasPoster) || Number(b.hasBackdrop) - Number(a.hasBackdrop) || (b.year || 0) - (a.year || 0));

      const { series, movies } = await groupSeriesAndMovies(rawCinema);
      const featured = movies.filter((x) => x.hasBackdrop && x.hasPoster).slice(0, 5);

      return sendJson(res, 200, {
        libraries: views.map((v) => ({
          id: v.Id,
          name: v.Name,
          collectionType: v.CollectionType || 'mixed',
        })),
        featured,
        resume,
        series,
        cinema: movies,
        totalPublicCount: allItems.length,
        vaultUnlocked: unlocked,
      });
    }

    if (p === '/api/folders' && req.method === 'GET') {
      const s = await ensureJf();
      const unlocked = isVaultUnlocked(req);
      const fsPath = urlObj.searchParams.get('fsPath');
      const vfolders = await jfJson('/Library/VirtualFolders');
      const allowedLibs = (vfolders || []).filter(
        (v) => (unlocked || !vaultData.privateLibraryNames.includes(v.Name)) && v.Locations?.length
      );

      if (!fsPath) {
        const roots = allowedLibs.map((v) => ({
          id: v.ItemId || v.Name,
          name: v.Name,
          fsPath: v.Locations[0],
          type: 'CollectionFolder',
          isFolder: true,
          path: v.Locations[0],
          locked: vaultData.privateLibraryNames.includes(v.Name),
          badges: [v.Locations[0]],
        }));
        return sendJson(res, 200, { parent: null, items: roots });
      }

      const isAllowedRoot = allowedLibs.some((v) =>
        v.Locations.some((loc) => isPathUnder(fsPath, loc))
      );
      if (!isAllowedRoot || (!unlocked && isPathLocked(fsPath))) {
        return sendJson(res, 403, { error: '保险箱已锁定或路径无权限' });
      }
      if (!fs.existsSync(fsPath)) {
        return sendJson(res, 404, { error: '目录不存在' });
      }

      const allRes = await jfJson(
        `/Users/${s.userId}/Items?Recursive=true&IncludeItemTypes=Movie,Episode,Video&Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio,Genres&Limit=500`
      );
      const pathMap = new Map();
      for (const raw of allRes?.Items || []) {
        if (raw.Path) pathMap.set(normalizeWinPath(raw.Path), raw);
      }

      const dirents = fs.readdirSync(fsPath, { withFileTypes: true });
      const dirs = [];
      const files = [];
      for (const d of dirents) {
        if (d.name.startsWith('.') || d.name === '$RECYCLE.BIN' || d.name === 'System Volume Information') continue;
        const full = path.join(fsPath, d.name);
        if (d.isDirectory()) {
          const locked = isPathLocked(full);
          if (!unlocked && locked) continue;
          dirs.push({
            id: 'fs:' + crypto.createHash('sha1').update(normalizeWinPath(full)).digest('hex').slice(0, 16),
            name: d.name,
            fsPath: full,
            path: full,
            type: 'Folder',
            isFolder: true,
            locked,
            badges: ['文件夹'],
          });
        } else if (d.isFile()) {
          const ext = path.extname(d.name).toLowerCase();
          if (!VIDEO_EXTS.has(ext)) continue;
          const jfRaw = pathMap.get(normalizeWinPath(full));
          const locked = isPathLocked(full) || (jfRaw && isItemLocked(jfRaw));
          if (!unlocked && locked) continue;

          if (jfRaw) {
            const formatted = formatItem(jfRaw);
            files.push({
              ...formatted,
              name: d.name, // Always show real filename in Folder view
              fsPath: full,
              isFolder: false,
              locked,
            });
          } else {
            let sizeBytes = 0;
            try {
              sizeBytes = fs.statSync(full).size;
            } catch {}
            files.push({
              id: null,
              name: d.name,
              fsPath: full,
              path: full,
              type: 'Video',
              isFolder: false,
              sizeBytes,
              runtimeSec: 0,
              locked,
              badges: [ext.slice(1).toUpperCase(), '未扫库'],
            });
          }
        }
      }

      dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      return sendJson(res, 200, {
        parent: { name: path.basename(fsPath) || fsPath, fsPath },
        items: [...dirs, ...files],
      });
    }

    if (p === '/api/search' && req.method === 'GET') {
      const q = (urlObj.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 200, { items: [] });
      const s = await ensureJf();
      const unlocked = isVaultUnlocked(req);
      const resData = await jfJson(
        `/Users/${s.userId}/Items?Recursive=true&SearchTerm=${encodeURIComponent(
          q
        )}&IncludeItemTypes=Movie,Series,Episode,Video,Folder&Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio,Genres&Limit=80`
      );
      const items = (resData?.Items || [])
        .filter((it) => unlocked || !isItemLocked(it))
        .map(formatItem);
      return sendJson(res, 200, { items });
    }

    if (p === '/api/vault/items' && req.method === 'GET') {
      if (!isVaultUnlocked(req)) return sendJson(res, 403, { error: '保险箱已锁定' });
      const s = await ensureJf();
      const viewsRes = await jfJson(`/Users/${s.userId}/Views`);
      const privateLib = (viewsRes?.Items || []).find((v) =>
        vaultData.privateLibraryNames.includes(v.Name)
      );

      let privateItems = [];
      if (privateLib) {
        const privRes = await jfJson(
          `/Users/${s.userId}/Items?ParentId=${privateLib.Id}&Recursive=true&IncludeItemTypes=Movie,Video,Episode&Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio&Limit=200`
        );
        privateItems = (privRes?.Items || []).map(formatItem);
      }

      // Also include individually locked items/folders
      const lockedEntries = [];
      for (const entry of vaultData.lockedItems) {
        if (String(entry.id || '').startsWith('fs:')) {
          lockedEntries.push({
            id: entry.id,
            name: entry.name,
            fsPath: entry.path,
            path: entry.path,
            type: 'Folder',
            isFolder: true,
            badges: ['已加锁目录'],
            locked: true,
          });
          continue;
        }
        try {
          const it = await jfJson(`/Users/${s.userId}/Items/${entry.id}?Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio`);
          lockedEntries.push(formatItem(it));
        } catch {
          lockedEntries.push({
            id: entry.id,
            name: entry.name,
            path: entry.path,
            type: entry.type || 'Video',
            isFolder: Boolean(entry.isFolder),
            badges: ['已移出/离线'],
            locked: true,
          });
        }
      }

      const seen = new Set();
      const combined = [];
      for (const it of [...lockedEntries, ...privateItems]) {
        if (!seen.has(it.id)) {
          seen.add(it.id);
          combined.push(it);
        }
      }
      return sendJson(res, 200, {
        privatePath: PRIVATE_MEDIA_DIR || '未配置（可在 .env 中设置 PRIVATE_MEDIA_DIR）',
        privateLibraryId: privateLib?.Id || null,
        items: combined,
      });
    }

    if (p === '/api/rescan' && req.method === 'POST') {
      await jfFetch('/Library/Refresh', { method: 'POST' });
      itemCheckCache.clear();
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/vault/rescan' && req.method === 'POST') {
      if (!isVaultUnlocked(req)) return sendJson(res, 403, { error: '需要先解锁保险箱' });
      await jfFetch('/Library/Refresh', { method: 'POST' });
      return sendJson(res, 200, { ok: true });
    }

    if (p.startsWith('/api/refresh-item/') && req.method === 'POST') {
      const id = p.split('/')[3];
      if (!(await ensureItemAllowed(req, id))) {
        return sendJson(res, 403, { error: '保险箱已锁定' });
      }
      await jfFetch(
        `/Items/${id}/Refresh?Recursive=true&ImageRefreshMode=FullRefresh&MetadataRefreshMode=FullRefresh&ReplaceAllMetadata=false&ReplaceAllImages=false`,
        { method: 'POST' }
      );
      itemCheckCache.delete(id.replace(/-/g, ''));
      return sendJson(res, 200, { ok: true });
    }

    if (p.startsWith('/api/item/') && req.method === 'GET') {
      const id = p.split('/')[3];
      if (!(await ensureItemAllowed(req, id))) {
        return sendJson(res, 403, { error: '保险箱已锁定' });
      }
      const s = await ensureJf();
      const it = await jfJson(
        `/Users/${s.userId}/Items/${id}?Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio,Genres,People`
      );
      const ms = it.MediaSources?.[0];
      const audioTracks = [];
      const subtitleTracks = [];
      for (const st of ms?.MediaStreams || []) {
        if (st.Type === 'Audio') {
          audioTracks.push({
            index: st.Index,
            title: st.DisplayTitle || `${st.Language || '未知'} (${st.Codec || ''})`,
            codec: st.Codec,
            language: st.Language,
            isDefault: Boolean(st.IsDefault),
          });
        } else if (st.Type === 'Subtitle') {
          subtitleTracks.push({
            index: st.Index,
            title: st.DisplayTitle || `${st.Language || '未知'} (${st.Codec || ''})`,
            codec: st.Codec,
            language: st.Language,
            isDefault: Boolean(st.IsDefault),
          });
        }
      }
      return sendJson(res, 200, {
        ...formatItem(it),
        container: ms?.Container || '',
        bitrate: ms?.Bitrate || 0,
        audioTracks,
        subtitleTracks,
        bookmarks: (bookmarksData[id] || []).slice().sort((a, b) => a.timeSec - b.timeSec),
      });
    }

    if (p.startsWith('/api/bookmarks/')) {
      const parts = p.split('/').filter(Boolean); // ['api', 'bookmarks', itemId, bmId?]
      const itemId = parts[2];
      const bmId = parts[3];
      if (!itemId) return sendJson(res, 400, { error: 'Missing itemId' });
      if (!(await ensureItemAllowed(req, itemId))) {
        return sendJson(res, 403, { error: '保险箱已锁定' });
      }

      if (req.method === 'GET') {
        const list = (bookmarksData[itemId] || []).slice().sort((a, b) => a.timeSec - b.timeSec);
        return sendJson(res, 200, { bookmarks: list });
      }

      if (req.method === 'POST') {
        const { timeSec, note } = await readBody(req);
        const list = bookmarksData[itemId] || [];
        const entry = {
          id: crypto.randomBytes(6).toString('hex'),
          timeSec: Math.max(0, Math.floor(Number(timeSec || 0))),
          note: String(note || '').trim().slice(0, 80),
          createdAt: new Date().toISOString(),
        };
        list.push(entry);
        list.sort((a, b) => a.timeSec - b.timeSec);
        bookmarksData[itemId] = list;
        saveBookmarks(bookmarksData);
        return sendJson(res, 200, { ok: true, bookmarks: list });
      }

      if (req.method === 'DELETE' && bmId) {
        const list = (bookmarksData[itemId] || []).filter((b) => b.id !== bmId);
        if (list.length) bookmarksData[itemId] = list;
        else delete bookmarksData[itemId];
        saveBookmarks(bookmarksData);
        return sendJson(res, 200, { ok: true, bookmarks: list });
      }
    }

    if (p.startsWith('/api/playback/') && req.method === 'POST') {
      const id = p.split('/')[3];
      if (!(await ensureItemAllowed(req, id))) {
        return sendJson(res, 403, { error: '保险箱已锁定' });
      }
      const body = await readBody(req);
      const mode = body.mode || 'auto'; // 'auto' | 'direct' | 'transcode'
      const maxBitrate = Number(body.maxBitrate || 40000000);
      const audioStreamIndex = body.audioIndex ?? null;
      const subtitleStreamIndex = body.subtitleIndex ?? null;
      const s = await ensureJf();

      const item = await jfJson(`/Users/${s.userId}/Items/${id}?Fields=Path,MediaSources`);
      const ms = item.MediaSources?.[0];
      if (!ms) return sendJson(res, 404, { error: 'No media source found' });

      const v = ms.MediaStreams?.find((x) => x.Type === 'Video');
      const a = ms.MediaStreams?.find((x) => x.Type === 'Audio');
      const containers = (ms.Container || '')
        .toLowerCase()
        .split(',')
        .map((c) => c.trim());
      const noSubtitleBurnIn =
        subtitleStreamIndex === null ||
        subtitleStreamIndex === undefined ||
        Number(subtitleStreamIndex) < 0;
      const canBrowserDirect =
        containers.some((c) => ['mp4', 'm4v', 'mov', 'webm'].includes(c)) &&
        ['h264', 'avc', 'hevc', 'vp9', 'av1'].includes((v?.Codec || '').toLowerCase()) &&
        (!a || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes((a.Codec || '').toLowerCase()));

      if (mode === 'direct' || (mode === 'auto' && canBrowserDirect && noSubtitleBurnIn)) {
        return sendJson(res, 200, {
          kind: 'direct',
          url: `/jf/videos/${id}/stream?static=true&MediaSourceId=${ms.Id}`,
          playSessionId: `direct-${Date.now()}`,
          mediaSourceId: ms.Id,
        });
      }

      const pbPayload = {
        DeviceProfile: {
          MaxStreamingBitrate: maxBitrate,
          DirectPlayProfiles: [],
          TranscodingProfiles: [
            {
              Container: 'ts',
              Type: 'Video',
              VideoCodec: 'h264',
              AudioCodec: 'aac',
              Protocol: 'hls',
              Context: 'Streaming',
              MaxAudioChannels: '2',
            },
          ],
          SubtitleProfiles: [{ Format: 'ass', Method: 'Encode' }, { Format: 'srt', Method: 'Encode' }, { Format: 'subrip', Method: 'Encode' }, { Format: 'pgssub', Method: 'Encode' }],
        },
        AutoOpenLiveStream: true,
        EnableDirectPlay: false,
        EnableDirectStream: false,
        EnableTranscoding: true,
      };
      if (audioStreamIndex !== null && audioStreamIndex !== undefined) {
        pbPayload.AudioStreamIndex = Number(audioStreamIndex);
      }
      if (subtitleStreamIndex !== null && subtitleStreamIndex !== undefined) {
        pbPayload.SubtitleStreamIndex = Number(subtitleStreamIndex);
      }

      const pb = await jfJson(`/Items/${id}/PlaybackInfo?UserId=${s.userId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pbPayload),
      });
      const source = pb.MediaSources?.[0];
      let transcodeUrl = source?.TranscodingUrl || '';
      if (transcodeUrl) {
        transcodeUrl = transcodeUrl.replace(/([?&])ApiKey=[^&]+/gi, '$1').replace(/[?&]$/, '');
        if (!transcodeUrl.startsWith('/')) transcodeUrl = '/' + transcodeUrl;
        transcodeUrl = `/jf${transcodeUrl}`;
      }
      return sendJson(res, 200, {
        kind: 'hls',
        url: transcodeUrl,
        playSessionId: pb.PlaySessionId || '',
        mediaSourceId: source?.Id || ms.Id,
      });
    }

    if (p === '/api/history' && req.method === 'GET') {
      const unlocked = isVaultUnlocked(req);
      const s = await ensureJf();
      const out = [];
      for (const h of historyData) {
        try {
          const raw = await jfJson(`/Users/${s.userId}/Items/${h.id}?Fields=Path,MediaSources,Overview,PrimaryImageAspectRatio,Genres`);
          if (!unlocked && isItemLocked(raw)) continue;
          const formatted = formatItem(raw);
          out.push({
            ...formatted,
            positionSec: h.positionSec || formatted.resumeSec || 0,
            playedAt: h.playedAt,
          });
        } catch {
          // If item no longer exists in Jellyfin, skip or ignore
        }
      }
      return sendJson(res, 200, { items: out });
    }

    if (p === '/api/history' && req.method === 'DELETE') {
      const unlocked = isVaultUnlocked(req);
      if (unlocked) {
        historyData = [];
      } else {
        // Keep locked items untouched when vault is locked
        historyData = historyData.filter((h) => isPathLocked(h.path) || getLockedSets().ids.has(h.id));
      }
      saveHistory(historyData);
      return sendJson(res, 200, { ok: true });
    }

    if (p.startsWith('/api/history/') && req.method === 'DELETE') {
      const id = p.split('/')[3];
      if (!(await ensureItemAllowed(req, id))) {
        return sendJson(res, 403, { error: '保险箱已锁定' });
      }
      historyData = historyData.filter((h) => h.id !== id);
      saveHistory(historyData);
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/progress' && req.method === 'POST') {
      const { itemId, mediaSourceId, playSessionId, positionSec, state } = await readBody(req);
      if (!(await ensureItemAllowed(req, itemId))) {
        return sendJson(res, 403, { error: 'Locked' });
      }
      recordHistory(itemId, positionSec);
      const ticks = Math.max(0, Math.round(Number(positionSec || 0) * 10000000));
      const endpoint =
        state === 'start'
          ? '/Sessions/Playing'
          : state === 'stop'
          ? '/Sessions/Playing/Stopped'
          : '/Sessions/Playing/Progress';
      await jfFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ItemId: itemId,
          MediaSourceId: mediaSourceId || itemId,
          PlaySessionId: playSessionId || '',
          PositionTicks: ticks,
          IsPaused: state === 'pause',
        }),
      }).catch(() => {});
      return sendJson(res, 200, { ok: true });
    }

    // ---- Static files (dist/ and public/) ----
    const cleanRel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const candidates = [path.join(DIST_DIR, cleanRel), path.join(PUBLIC_DIR, cleanRel)];
    for (const filePath of candidates) {
      if (
        (filePath.startsWith(DIST_DIR) || filePath.startsWith(PUBLIC_DIR)) &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).isFile()
      ) {
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        return fs.createReadStream(filePath).pipe(res);
      }
    }

    // SPA fallback
    const indexHtml = path.join(DIST_DIR, 'index.html');
    if (fs.existsSync(indexHtml)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(indexHtml).pipe(res);
    }
    return sendJson(res, 404, { error: 'Frontend not built yet. Run npm run build.' });
  } catch (err) {
    console.error('Server error:', err);
    return sendJson(res, err.status || 500, { error: err.message || 'Internal error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CineVault LAN server listening on http://0.0.0.0:${PORT} -> Jellyfin ${JELLYFIN_URL}`);
});
