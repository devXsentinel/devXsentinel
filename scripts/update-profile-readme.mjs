import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PERSONAL_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(PERSONAL_DIR, 'assets');
const AVATAR_CACHE_PATH = path.join(__dirname, 'avatar-pixels.json');

const USERNAME = (process.env.GITHUB_USERNAME || process.env.GITHUB_REPOSITORY_OWNER || 'devXsentinel')
  .trim()
  .replace(/^@/, '');
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

const LANG_COLORS = {
  TypeScript: '#3178c6',
  HTML: '#e34c26',
  Python: '#3572a5',
  JavaScript: '#f1e05a',
  CSS: '#7c5cff',
  Go: '#00add8',
  Rust: '#dea584',
  Java: '#b07219',
  'C++': '#f34b7d',
  Shell: '#89e051',
};

function ghHeaders(accept = 'application/vnd.github+json') {
  const h = {
    Accept: accept,
    'User-Agent': `${USERNAME}-readme-auto-updater`,
  };
  if (GITHUB_TOKEN) h.Authorization = `Bearer ${GITHUB_TOKEN}`;
  return h;
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} for ${url}: ${txt || res.statusText}`);
  }
  return res.json();
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapLines(text, maxChars, maxLines = 2) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length <= maxChars) {
      cur = (cur + ' ' + w).trim();
    } else {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, maxChars - 1).trimEnd() + '…';
  }
  return lines;
}

function formatLocation(loc) {
  return String(loc || 'Earth').replace(/,\s*([a-z])/g, (_, ch) => ', ' + ch.toUpperCase());
}

async function fetchWeather(location) {
  const fallback = { tempC: 22, isDay: true };
  if (!location) return fallback;
  try {
    const city = String(location).split(',')[0].trim();
    const geo = await fetchJson(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`
    );
    const hit = geo?.results?.[0];
    if (!hit) return fallback;
    const w = await fetchJson(
      `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}&current_weather=true`
    );
    if (w?.current_weather) {
      return {
        tempC: Math.round(w.current_weather.temperature),
        isDay: w.current_weather.is_day === 1,
      };
    }
  } catch {
    // Keep fallback weather if geocoding/weather API fails
  }
  return fallback;
}

async function fetchContributions(username, repoCount) {
  try {
    const res = await fetch(`https://github.com/users/${encodeURIComponent(username)}/contributions`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (res.ok) {
      const html = await res.text();
      const totalMatch = html.match(/([\d,]+)\s+contributions?\s+in\s+the\s+last\s+year/i);
      const levels = [...html.matchAll(/data-level="(\d)"/g)].map((m) => Number(m[1]));
      let curStreak = 0;
      let bestStreak = 0;
      let run = 0;
      for (const l of levels) {
        if (l > 0) {
          run++;
          if (run > bestStreak) bestStreak = run;
        } else {
          run = 0;
        }
      }
      for (let i = levels.length - 1; i >= 0; i--) {
        if (levels[i] > 0) curStreak++;
        else if (curStreak > 0) break;
      }
      return {
        totalContributions: totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : levels.filter((l) => l > 0).length * 2,
        currentStreak: curStreak,
        bestStreak,
        levels,
      };
    }
  } catch {
    // Fall back below
  }
  return {
    totalContributions: Math.max(40, repoCount * 10),
    currentStreak: 1,
    bestStreak: 1,
    levels: Array(140).fill(0),
  };
}

function deterministicAvatarGrid(seed) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h = (h * 1664525 + 1013904223) >>> 0;
    return h / 4294967296;
  };
  const palette = ['#1e293b', '#38bdf8', '#60a5fa', '#e2e8f0', '#39d353'];
  const pixels = [];
  for (let r = 0; r < 24; r++) {
    const row = [];
    for (let c = 0; c < 12; c++) {
      row.push(rand() > 0.45 ? palette[Math.floor(rand() * (palette.length - 1)) + 1] : palette[0]);
    }
    pixels.push([...row, ...row.slice().reverse()]);
  }
  return pixels;
}

async function getAvatarPixels(avatarUrl, username) {
  let cached = null;
  if (fs.existsSync(AVATAR_CACHE_PATH)) {
    try {
      cached = JSON.parse(fs.readFileSync(AVATAR_CACHE_PATH, 'utf8'));
    } catch {}
  }
  if (cached && cached.avatarUrl === avatarUrl && Array.isArray(cached.pixels)) {
    return cached.pixels;
  }

  // Try re-pixelating via Python Pillow if the avatar URL changed on GitHub Actions / local machine
  if (avatarUrl) {
    try {
      const pyScript = `
import io, json, urllib.request
from PIL import Image
raw = urllib.request.urlopen(${JSON.stringify(avatarUrl + '&s=128')}).read()
im = Image.open(io.BytesIO(raw)).convert('RGB').resize((24, 24), Image.Resampling.BILINEAR)
px = im.load()
grid = [[f'#{px[x,y][0]:02x}{px[x,y][1]:02x}{px[x,y][2]:02x}' for x in range(24)] for y in range(24)]
print(json.dumps(grid))
`;
      const out = execFileSync('python3', ['-c', pyScript], { encoding: 'utf8', timeout: 8000 });
      const pixels = JSON.parse(out);
      fs.writeFileSync(AVATAR_CACHE_PATH, JSON.stringify({ avatarUrl, size: 24, pixels }), 'utf8');
      return pixels;
    } catch {
      // Fallback to existing cache or deterministic grid
    }
  }

  return cached?.pixels || deterministicAvatarGrid(username);
}

function getTheme(mode) {
  if (mode === 'light') {
    return {
      card: '#f6f8fa',
      inset: '#eaeef2',
      border: '#d0d7de',
      text: '#1f2328',
      muted: '#57606a',
      green: '#1a7f37',
      heat: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
      wall1: '#232838',
      wall2: '#282e40',
    };
  }
  return {
    card: '#121722',
    inset: '#0d121b',
    border: '#242c3c',
    text: '#f0f6fc',
    muted: '#8b949e',
    green: '#39d353',
    heat: ['#1b2230', '#0e4429', '#006d32', '#26a641', '#39d353'],
    wall1: '#181c28',
    wall2: '#1d2230',
  };
}

function buildPixelRoomSvg(data, mode) {
  const t = getTheme(mode);
  const w = 880;
  const h = 420;
  const stripes = Array.from({ length: 44 }, (_, i) => {
    const fill = i % 2 === 0 ? t.wall1 : t.wall2;
    return `<rect x="${i * 20}" y="0" width="20" height="332" fill="${fill}" />`;
  }).join('');

  const langColors = data.languages.map(([lang]) => LANG_COLORS[lang] || '#58a6ff');
  while (langColors.length < 5) langColors.push('#38bdf8', '#f1e05a');
  const books = langColors
    .slice(0, 6)
    .map((c, idx) => {
      const bh = idx % 2 === 0 ? 44 : 38;
      return `<rect x="${630 + idx * 16}" y="${152 - bh}" width="13" height="${bh}" fill="${c}" stroke="#0d1117" stroke-width="1" />`;
    })
    .join('');

  const commitLines = (data.commits.length ? data.commits : [`${data.user.login}: building software`])
    .slice(0, 10)
    .map((msg, idx) => {
      const short = msg.length > 34 ? msg.slice(0, 33) + '…' : msg;
      return `<text x="352" y="${126 + idx * 16}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10.5" fill="${idx % 2 === 0 ? '#7ee787' : '#a5d6ff'}">${esc(short)}</text>`;
    })
    .join('');

  const nameUpper = (data.user.name || data.user.login).toUpperCase();

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges" role="img" aria-label="${esc(data.user.name)} Pixel Studio">
  <title>${esc(data.user.name)} — Pixel Studio</title>
  <defs>
    <clipPath id="screenClip"><rect x="344" y="108" width="212" height="122" rx="2" /></clipPath>
    <clipPath id="roomClip"><rect x="0" y="0" width="${w}" height="${h}" rx="16" /></clipPath>
  </defs>
  <g clip-path="url(#roomClip)">
    ${stripes}
    <rect x="0" y="330" width="${w}" height="10" fill="#2c221c" />
    <rect x="0" y="340" width="${w}" height="80" fill="#462d1b" />
    <rect x="0" y="358" width="${w}" height="3" fill="#362113" />
    <rect x="0" y="382" width="${w}" height="3" fill="#362113" />
    <rect x="0" y="404" width="${w}" height="3" fill="#362113" />

    <rect x="74" y="64" width="166" height="156" fill="#3b2618" />
    <rect x="82" y="72" width="150" height="140" fill="${data.weather.isDay ? '#7cc0ff' : '#101b38'}" />
    ${
      data.weather.isDay
        ? `<rect x="102" y="96" width="38" height="12" fill="#ffffff" /><rect x="172" y="128" width="42" height="14" fill="#ffffff" />`
        : `<circle cx="196" cy="98" r="10" fill="#fde68a" /><circle cx="200" cy="95" r="8" fill="#101b38" />
           <rect x="104" y="94" width="4" height="4" fill="#fef08a" /><rect x="134" y="122" width="4" height="4" fill="#ffffff" />
           <rect x="184" y="150" width="4" height="4" fill="#fef08a" /><rect x="116" y="176" width="4" height="4" fill="#ffffff" />`
    }
    <rect x="153" y="72" width="8" height="140" fill="#3b2618" />
    <rect x="82" y="138" width="150" height="8" fill="#3b2618" />
    <rect x="66" y="218" width="182" height="12" fill="#593a24" />
    <rect x="86" y="196" width="48" height="16" rx="3" fill="#0d1117" opacity="0.72" />
    <text x="110" y="208" text-anchor="middle" font-family="ui-monospace, monospace" font-size="10" fill="#e6edf3">${data.weather.tempC}°C</text>

    <rect x="330" y="28" width="240" height="48" fill="#0f131c" />
    <rect x="336" y="34" width="228" height="36" fill="#ebe5d5" />
    <text x="450" y="59" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="20" font-weight="800" letter-spacing="2" fill="#181c28">${esc(nameUpper)}</text>

    <circle cx="712" cy="70" r="24" fill="#0f131c" />
    <circle cx="712" cy="70" r="20" fill="#ebe5d5" />
    <line x1="712" y1="70" x2="712" y2="56" stroke="#181c28" stroke-width="3" />
    <line x1="712" y1="70" x2="723" y2="74" stroke="#181c28" stroke-width="2.5" />

    <rect x="612" y="152" width="160" height="12" fill="#5c3c24" />
    ${books}

    <rect x="612" y="246" width="160" height="12" fill="#5c3c24" />
    <rect x="646" y="226" width="14" height="18" fill="#f59e0b" />
    <rect x="649" y="242" width="8" height="4" fill="#b45309" />
    <rect x="682" y="226" width="14" height="18" fill="#f59e0b" />
    <rect x="685" y="242" width="8" height="4" fill="#b45309" />
    <rect x="718" y="226" width="14" height="18" fill="#f59e0b" />
    <rect x="721" y="242" width="8" height="4" fill="#b45309" />

    <rect x="336" y="100" width="228" height="138" fill="#0a0e14" stroke="#2d3648" stroke-width="3" />
    <rect x="344" y="108" width="212" height="122" fill="#0b1410" />
    <g clip-path="url(#screenClip)">
      <g>
        ${commitLines}
        <animateTransform attributeName="transform" type="translate" values="0,12; 0,-96; 0,12" dur="14s" repeatCount="indefinite" />
      </g>
      <rect x="344" y="210" width="212" height="20" fill="#0b1410" opacity="0.92" />
      <text x="352" y="224" font-family="ui-monospace, monospace" font-size="10.5" fill="#39d353">$ git log --oneline</text>
    </g>
    <rect x="440" y="238" width="20" height="24" fill="#1e2430" />
    <rect x="416" y="258" width="68" height="6" fill="#2d3648" />

    <rect x="278" y="176" width="44" height="18" fill="#2b3344" />
    <polygon points="282,194 318,194 334,258 266,258" fill="#fbbf24" opacity="0.11" />
    <rect x="294" y="194" width="6" height="68" fill="#374151" />
    <rect x="282" y="258" width="32" height="6" fill="#1f2937" />

    <rect x="242" y="264" width="380" height="14" fill="#6b4426" />
    <rect x="256" y="278" width="14" height="72" fill="#4f311b" />
    <rect x="592" y="278" width="14" height="72" fill="#4f311b" />

    <rect x="540" y="240" width="20" height="24" fill="#ebe5d5" />
    <rect x="560" y="246" width="6" height="12" fill="#ebe5d5" />
    <path d="M546 234 L546 226 M554 234 L554 224" stroke="#cbd5e1" stroke-width="2" opacity="0.65">
      <animateTransform attributeName="transform" type="translate" values="0,0; 0,-6; 0,0" dur="3s" repeatCount="indefinite" />
    </path>

    <rect x="486" y="220" width="14" height="78" fill="#374151" />
    <rect x="458" y="290" width="54" height="12" fill="#4b5563" />
    <rect x="480" y="302" width="10" height="46" fill="#1f2937" />
    <rect x="466" y="346" width="38" height="6" fill="#1f2937" />

    <rect x="176" y="314" width="36" height="36" fill="#8b4513" />
    <rect x="172" y="308" width="44" height="8" fill="#a0522d" />
    <rect x="190" y="266" width="8" height="42" fill="#16a34a" />
    <rect x="170" y="272" width="20" height="12" fill="#22c55e" />
    <rect x="198" y="284" width="22" height="12" fill="#22c55e" />
    <rect x="178" y="256" width="18" height="10" fill="#4ade80" />

    <rect x="656" y="336" width="52" height="18" fill="#e08e36" />
    <rect x="700" y="324" width="22" height="22" fill="#e08e36" />
    <rect x="702" y="318" width="6" height="6" fill="#e08e36" />
    <rect x="714" y="318" width="6" height="6" fill="#e08e36" />
    <rect x="634" y="346" width="22" height="8" fill="#c77624" />
    <text x="724" y="296" font-family="ui-monospace, monospace" font-size="14" font-weight="700" fill="#94a3b8">Z
      <animate attributeName="opacity" values="0.2;1;0.2" dur="2.6s" repeatCount="indefinite" />
    </text>
    <text x="736" y="280" font-family="ui-monospace, monospace" font-size="11" font-weight="700" fill="#94a3b8">z
      <animate attributeName="opacity" values="1;0.2;1" dur="2.6s" repeatCount="indefinite" />
    </text>
  </g>
</svg>`;
}

function buildAboutSvg(data, pixels, mode) {
  const t = getTheme(mode);
  const w = 880;
  const h = 210;
  const pxSize = 5.5;
  const ax = 708;
  const ay = 36;
  const avatarRects = pixels
    .flatMap((row, r) =>
      row.map(
        (hex, c) =>
          `<rect x="${(ax + c * pxSize).toFixed(1)}" y="${(ay + r * pxSize).toFixed(1)}" width="${pxSize}" height="${pxSize}" fill="${hex}" />`
      )
    )
    .join('');

  const bioClean = String(data.user.bio || 'Building software on GitHub.').replace(/\s+/g, ' ').trim();
  const bioLines = wrapLines(bioClean, 62, 2);
  const topRepo = data.topRepos[0]?.name || data.user.login;
  const metaParts = [
    formatLocation(data.user.location),
    data.user.company,
    `${data.user.followers} followers`,
    `${data.user.public_repos} repositories`,
  ].filter(Boolean);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="About ${esc(data.user.name)}">
  <title>About ${esc(data.user.name)}</title>
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.card}" stroke="${t.border}" />
  <text x="32" y="44" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" font-weight="700" fill="${t.green}">&gt; ABOUT</text>
  <text x="32" y="84" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="28" font-weight="800" fill="${t.text}">${esc(data.user.name)}</text>
  <text x="32" y="116" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="15" fill="${t.text}">${esc(bioLines[0] || '')}</text>
  <text x="32" y="138" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="15" fill="${t.text}">${esc((bioLines[1] ? bioLines[1] + ' ' : '') + 'Working on ' + topRepo + ' right now.')}</text>
  <text x="32" y="176" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12.5" fill="${t.muted}">${esc(metaParts.join(' · '))}</text>
  <rect x="${ax - 4}" y="${ay - 4}" width="${24 * pxSize + 8}" height="${24 * pxSize + 8}" rx="8" fill="${t.inset}" stroke="${t.border}" stroke-width="2" />
  <g shape-rendering="crispEdges">${avatarRects}</g>
</svg>`;
}

function buildHudStatsSvg(data, mode) {
  const t = getTheme(mode);
  const w = 880;
  const h = 104;
  const items = [
    { val: String(data.totalContributions), label: 'COMMITS' },
    { val: String(data.user.public_repos), label: 'REPOS' },
    { val: String(data.totalStars), label: 'STARS' },
    { val: `${data.bestStreak}D`, label: 'BEST STREAK' },
  ];
  const cols = items
    .map((it, idx) => {
      const x = 44 + idx * 208;
      return `
      <text x="${x}" y="52" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="30" font-weight="800" fill="${t.text}">${esc(it.val)}</text>
      <text x="${x}" y="76" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12" letter-spacing="1.2" fill="${t.muted}">${esc(it.label)}</text>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(data.user.name)} GitHub Stats">
  <title>${esc(data.user.name)} GitHub Stats</title>
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.card}" stroke="${t.border}" />
  ${cols}
</svg>`;
}

function buildProjectCardSvg(repo, mode) {
  const t = getTheme(mode);
  const w = 432;
  const h = 152;
  const descLines = wrapLines(repo.description || 'Open-source repository on GitHub.', 36, 2);
  const langColor = LANG_COLORS[repo.language] || '#58a6ff';

  let seed = 17;
  for (let i = 0; i < repo.name.length; i++) seed = (seed * 31 + repo.name.charCodeAt(i)) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const iconRects = [];
  const pSize = 10;
  const ix = 30;
  const iy = 38;
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 4; c++) {
      const v = rand();
      if (v > 0.42) {
        const fill = v > 0.78 ? '#60a5fa' : v > 0.58 ? '#3b82f6' : '#1d4ed8';
        iconRects.push(`<rect x="${ix + c * pSize}" y="${iy + r * pSize}" width="${pSize}" height="${pSize}" fill="${fill}" />`);
        if (c < 3) {
          iconRects.push(`<rect x="${ix + (6 - c) * pSize}" y="${iy + r * pSize}" width="${pSize}" height="${pSize}" fill="${fill}" />`);
        }
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(repo.name)}">
  <title>${esc(repo.name)}</title>
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.card}" stroke="${t.border}" />
  <rect x="18" y="26" width="94" height="94" rx="10" fill="${t.inset}" stroke="${t.border}" />
  <g shape-rendering="crispEdges">${iconRects.join('')}</g>
  <text x="130" y="42" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="16" font-weight="800" fill="${t.text}">${esc(repo.name)}</text>
  <text x="130" y="68" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="12.5" fill="${t.muted}">${esc(descLines[0] || '')}</text>
  <text x="130" y="86" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="12.5" fill="${t.muted}">${esc(descLines[1] || '')}</text>
  <text x="130" y="122" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="${t.green}">★ ${repo.stars}</text>
  <circle cx="288" cy="117" r="4.5" fill="${langColor}" />
  <text x="299" y="122" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="12.5" fill="${t.muted}">${esc(repo.language || 'Code')}</text>
</svg>`;
}

function buildActivitySvg(data, mode) {
  const t = getTheme(mode);
  const w = 880;
  const h = 196;
  const recent = data.levels.slice(-140);
  while (recent.length < 140) recent.unshift(0);

  const cell = 15;
  const gap = 4;
  const startX = 32;
  const startY = 58;
  const cells = [];
  for (let wk = 0; wk < 20; wk++) {
    for (let day = 0; day < 7; day++) {
      const idx = wk * 7 + day;
      const lvl = Math.min(4, Math.max(0, recent[idx] || 0));
      const x = startX + wk * (cell + gap);
      const y = startY + day * (cell + gap);
      const anim = lvl >= 2
        ? `<animate attributeName="opacity" values="0.7;1;0.7" dur="2.6s" begin="${((wk * 0.1) % 2).toFixed(1)}s" repeatCount="indefinite" />`
        : '';
      cells.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3" fill="${t.heat[lvl]}">${anim}</rect>`);
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(data.user.name)} Contribution Activity">
  <title>${esc(data.user.name)} Contribution Activity</title>
  <rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.card}" stroke="${t.border}" />
  <text x="32" y="38" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" font-weight="700" fill="${t.green}">&gt; ACTIVITY</text>
  ${cells.join('')}
  <text x="488" y="64" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11.5" letter-spacing="1" fill="${t.muted}">CURRENT STREAK</text>
  <text x="488" y="88" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="22" font-weight="800" fill="${t.text}">${data.currentStreak} days</text>
  <text x="488" y="114" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11.5" letter-spacing="1" fill="${t.muted}">BEST STREAK</text>
  <text x="488" y="138" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="22" font-weight="800" fill="${t.text}">${data.bestStreak} days</text>
  <text x="488" y="164" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11.5" letter-spacing="1" fill="${t.muted}">THIS YEAR</text>
  <text x="488" y="186" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="22" font-weight="800" fill="${t.text}">${data.totalContributions}</text>
</svg>`;
}

async function main() {
  const user = await fetchJson(`https://api.github.com/users/${encodeURIComponent(USERNAME)}`, ghHeaders());
  const reposRaw = await fetchJson(
    `https://api.github.com/users/${encodeURIComponent(USERNAME)}/repos?per_page=100&sort=updated`,
    ghHeaders()
  );
  const repos = Array.isArray(reposRaw) ? reposRaw : [];

  const events = await fetchJson(
    `https://api.github.com/users/${encodeURIComponent(USERNAME)}/events/public?per_page=30`,
    ghHeaders()
  ).catch(() => []);

  const commits = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (ev.type === 'PushEvent' && ev.payload?.commits) {
      const repoName = (ev.repo?.name || '').split('/')[1] || ev.repo?.name;
      for (const c of ev.payload.commits) {
        commits.push(`${repoName}: ${(c.message || '').split('\n')[0]}`);
      }
    }
  }
  if (commits.length === 0) {
    const pushedRepos = [...repos].sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at));
    for (const r of pushedRepos.slice(0, 5)) {
      try {
        const rc = await fetchJson(`https://api.github.com/repos/${r.full_name}/commits?per_page=3`, ghHeaders());
        if (Array.isArray(rc)) {
          for (const c of rc) {
            commits.push(`${r.name}: ${(c.commit?.message || '').split('\n')[0]}`);
          }
        }
      } catch {}
    }
  }

  const FAVORITE_REPOS = ['cake-studio', 'my-snap', 'ruledsheet-studio', 'fashion'];
  const repoByName = new Map(repos.map((r) => [String(r.name || '').toLowerCase(), r]));
  const picked = [];
  const used = new Set();
  for (const fav of FAVORITE_REPOS) {
    const match = repoByName.get(fav.toLowerCase());
    if (match) {
      picked.push(match);
      used.add(match.name.toLowerCase());
    }
  }
  const rest = [...repos]
    .filter((r) => !r.fork && !used.has(String(r.name || '').toLowerCase()))
    .sort((a, b) => (b.stargazers_count - a.stargazers_count) || (new Date(b.pushed_at) - new Date(a.pushed_at)));

  const topRepos = [...picked, ...rest]
    .slice(0, 4)
    .map((r) => ({
      name: r.name,
      url: r.html_url,
      description: r.description || 'Open-source repository on GitHub.',
      stars: r.stargazers_count || 0,
      language: r.language || 'Code',
    }));

  const langMap = {};
  for (const r of repos) {
    if (r.language) langMap[r.language] = (langMap[r.language] || 0) + 1;
  }

  const contrib = await fetchContributions(user.login || USERNAME, repos.length);
  const weather = await fetchWeather(user.location);
  const avatarPixels = await getAvatarPixels(user.avatar_url, user.login || USERNAME);

  const data = {
    user: {
      login: user.login || USERNAME,
      name: user.name || user.login || USERNAME,
      bio: user.bio || '',
      avatar_url: user.avatar_url || '',
      location: user.location || 'Earth',
      company: user.company || '',
      blog: user.blog ? (/^https?:\/\//i.test(user.blog) ? user.blog : `https://${user.blog}`) : user.html_url,
      followers: user.followers ?? 0,
      public_repos: user.public_repos ?? repos.length,
      html_url: user.html_url,
    },
    totalStars: repos.reduce((s, r) => s + (r.stargazers_count || 0), 0),
    ...contrib,
    languages: Object.entries(langMap).sort((a, b) => b[1] - a[1]),
    topRepos,
    commits: commits.slice(0, 12),
    weather,
  };

  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  for (const mode of ['dark', 'light']) {
    fs.writeFileSync(path.join(ASSETS_DIR, `pixel-room-${mode}.svg`), buildPixelRoomSvg(data, mode), 'utf8');
    fs.writeFileSync(path.join(ASSETS_DIR, `about-${mode}.svg`), buildAboutSvg(data, avatarPixels, mode), 'utf8');
    fs.writeFileSync(path.join(ASSETS_DIR, `hud-stats-${mode}.svg`), buildHudStatsSvg(data, mode), 'utf8');
    fs.writeFileSync(path.join(ASSETS_DIR, `activity-${mode}.svg`), buildActivitySvg(data, mode), 'utf8');
    topRepos.forEach((repo, i) => {
      fs.writeFileSync(path.join(ASSETS_DIR, `project-${i}-${mode}.svg`), buildProjectCardSvg(repo, mode), 'utf8');
    });
  }

  const projectRows = [];
  for (let i = 0; i < topRepos.length; i += 2) {
    const pair = topRepos.slice(i, i + 2).map(
      (repo, offset) =>
        `  <a href="${repo.url}"><picture><source media="(prefers-color-scheme: light)" srcset="./assets/project-${i + offset}-light.svg" /><img src="./assets/project-${i + offset}-dark.svg" width="49%" alt="${esc(repo.name)}: ${esc(repo.description)}" /></picture></a>`
    );
    projectRows.push(`<p>\n${pair.join('\n')}\n</p>`);
  }

  const websiteLink = data.user.blog && data.user.blog !== data.user.html_url
    ? ` ·\n  <a href="${data.user.blog}">Website</a>`
    : '';

  const readme = `<picture>
  <source media="(prefers-color-scheme: light)" srcset="./assets/pixel-room-light.svg" />
  <img src="./assets/pixel-room-dark.svg" width="100%" alt="${esc(data.user.name)} Pixel Studio" />
</picture>

<p>
  <a href="${data.user.html_url}">GitHub</a>${websiteLink}
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./assets/about-light.svg" />
  <img src="./assets/about-dark.svg" width="100%" alt="About ${esc(data.user.name)}" />
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./assets/hud-stats-light.svg" />
  <img src="./assets/hud-stats-dark.svg" width="100%" alt="${esc(data.user.name)} GitHub stats" />
</picture>

### \`> PROJECTS\`

${projectRows.join('\n')}

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./assets/activity-light.svg" />
  <img src="./assets/activity-dark.svg" width="100%" alt="${esc(data.user.name)} GitHub activity" />
</picture>

<sub>Pixel Studio · ${esc(data.user.name)} (@${esc(data.user.login)})</sub>
`;

  fs.writeFileSync(path.join(PERSONAL_DIR, 'README.md'), readme, 'utf8');
  console.log(`Updated README.md and ${2 * (4 + topRepos.length)} SVGs for @${data.user.login}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
