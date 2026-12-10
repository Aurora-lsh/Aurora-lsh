import fs from "node:fs";
import path from "node:path";

const USER = process.env.GITHUB_USER || "Aurora-lsh";
const TOKEN = process.env.GITHUB_TOKEN || "";
const OUT_DIR = process.env.OUT_DIR || path.resolve(process.cwd(), "dist");
const USE_SAMPLE = process.argv.includes("--sample");

async function fetchViaGraphQL(username, token) {
  const query = `
    query($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                date
                contributionCount
              }
            }
          }
        }
      }
    }
  `;
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "aurora-oscilloscope-generator",
    },
    body: JSON.stringify({ query, variables: { login: username } }),
  });
  if (!res.ok) {
    throw new Error(`GraphQL HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (json.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(json.errors)}`);
  }
  const cal = json.data.user.contributionsCollection.contributionCalendar;
  const days = cal.weeks.flatMap((w) =>
    w.contributionDays.map((d) => ({
      date: d.date,
      count: d.contributionCount,
    }))
  );
  return { total: cal.totalContributions, days };
}

async function fetchViaPublicHtml(username) {
  const res = await fetch(`https://github.com/users/${username}/contributions`, {
    headers: { "User-Agent": "aurora-oscilloscope-generator" },
  });
  if (!res.ok) {
    throw new Error(`HTML fetch HTTP ${res.status}`);
  }
  const html = await res.text();

  // Map tooltip id -> count
  const tooltipCounts = new Map();
  const tipRegex = /<tool-tip[^>]*for="([^"]+)"[^>]*>([^<]+)<\/tool-tip>/g;
  let tm;
  while ((tm = tipRegex.exec(html)) !== null) {
    const id = tm[1];
    const txt = tm[2].trim();
    const numMatch = txt.match(/^(\d+)\s+contribution/i);
    tooltipCounts.set(id, numMatch ? Number(numMatch[1]) : 0);
  }

  const days = [];
  const tdRegex = /<td[^>]*id="([^"]+)"[^>]*data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="(\d+)"[^>]*>/g;
  let m;
  while ((m = tdRegex.exec(html)) !== null) {
    const [, id, date, levelStr] = m;
    const level = Number(levelStr);
    const count = tooltipCounts.has(id) ? tooltipCounts.get(id) : level * 2;
    days.push({ date, count });
  }
  // Also handle reversed attribute order (data-date before id)
  if (days.length === 0) {
    const tdAlt = /<td[^>]*data-date="(\d{4}-\d{2}-\d{2})"[^>]*id="([^"]+)"[^>]*data-level="(\d+)"[^>]*>/g;
    while ((m = tdAlt.exec(html)) !== null) {
      const [, date, id, levelStr] = m;
      const level = Number(levelStr);
      const count = tooltipCounts.has(id) ? tooltipCounts.get(id) : level * 2;
      days.push({ date, count });
    }
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  const total = days.reduce((acc, d) => acc + d.count, 0);
  return { total, days };
}

function buildSampleData() {
  const days = [];
  const now = new Date();
  for (let i = 364; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const date = d.toISOString().slice(0, 10);
    const burst =
      i % 23 === 0 ? 11 :
      i % 13 === 0 ? 6 :
      i % 7 === 0 ? 3 :
      i % 5 === 0 ? 2 :
      i < 4 ? 5 : 0;
    days.push({ date, count: burst });
  }
  const total = days.reduce((a, b) => a + b.count, 0);
  return { total, days };
}

function computeStats(days, totalFromApi) {
  let total = totalFromApi ?? 0;
  let activeDays = 0;
  let longestStreak = 0;
  let curStreak = 0;
  let peak = 0;

  for (const d of days) {
    if (d.count > 0) {
      activeDays++;
      curStreak++;
      if (curStreak > longestStreak) longestStreak = curStreak;
      if (d.count > peak) peak = d.count;
    } else {
      curStreak = 0;
    }
  }
  if (!totalFromApi) {
    total = days.reduce((a, b) => a + b.count, 0);
  }
  const latestDate = days.length > 0 ? days[days.length - 1].date : new Date().toISOString().slice(0, 10);
  return { total, activeDays, longestStreak, peak, latestDate };
}

function buildWaveformPaths(recentDays, vp) {
  // vp: { x0, x1, yTop, yBase, yBot }
  const n = recentDays.length;
  const maxCount = Math.max(4, ...recentDays.map((d) => d.count));
  const maxAmp = vp.yBase - vp.yTop - 8; // headroom above baseline
  const maxDip = vp.yBot - vp.yBase - 4;  // headroom below baseline

  const pts = [];
  const width = vp.x1 - vp.x0;
  const step = width / Math.max(1, n - 1);

  for (let i = 0; i < n; i++) {
    const x = vp.x0 + i * step;
    const c = recentDays[i].count;
    if (c === 0) {
      // Subtle deterministic micro-baseline noise (live oscilloscope probe feel)
      const micro = Math.sin(i * 1.9) * 0.75 + Math.cos(i * 3.7) * 0.45;
      pts.push({ x, y: vp.yBase + micro });
    } else {
      const norm = Math.log1p(c) / Math.log1p(maxCount);
      const amp = Math.max(9, norm * maxAmp);
      const dipPre = Math.min(maxDip * 0.55, amp * 0.14);
      const dipPost = Math.min(maxDip * 0.85, amp * 0.22);

      // Insert crisp sEMG-style biphasic burst around this day's x
      const dx = step * 0.34;
      if (i > 0) {
        pts.push({ x: Math.max(vp.x0, x - dx), y: vp.yBase + dipPre });
      }
      pts.push({ x, y: vp.yBase - amp });
      if (i < n - 1) {
        pts.push({ x: Math.min(vp.x1, x + dx), y: vp.yBase + dipPost });
      }
    }
  }

  // Smooth Catmull-Rom to Cubic Bezier SVG path
  const fmt = (v) => v.toFixed(1);
  let lineD = `M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const tension = 0.22;
    const cp1x = p1.x + (p2.x - p0.x) * tension;
    const cp1y = Math.max(vp.yTop, Math.min(vp.yBot, p1.y + (p2.y - p0.y) * tension));
    const cp2x = p2.x - (p3.x - p1.x) * tension;
    const cp2y = Math.max(vp.yTop, Math.min(vp.yBot, p2.y - (p3.y - p1.y) * tension));
    lineD += ` C ${fmt(cp1x)} ${fmt(cp1y)}, ${fmt(cp2x)} ${fmt(cp2y)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
  }

  const last = pts[pts.length - 1];
  const areaD = `${lineD} L ${fmt(vp.x1)} ${fmt(vp.yBase)} L ${fmt(vp.x0)} ${fmt(vp.yBase)} Z`;
  return { lineD, areaD, tipX: fmt(last.x), tipY: fmt(last.y) };
}

function renderSvg(mode, stats, recentDays) {
  const isDark = mode === "dark";
  const t = isDark
    ? {
        card1: "#0E1420",
        card2: "#131C2E",
        screenBg1: "#070B14",
        screenBg2: "#0B1120",
        screenBorder: "#1E2D45",
        border: "#233047",
        divider: "#1E293B",
        grid: "#182438",
        baseline: "#2B3E5C",
        tick: "#334A6E",
        textPrimary: "#F1F5F9",
        textSecondary: "#94A3B8",
        textMuted: "#64748B",
        a1: "#34D399",
        a2: "#38BDF8",
        a3: "#A78BFA",
        pillBg: "#0D2926",
        pillBorder: "#165249",
        pillText: "#5EEAD4",
        chipBg: "#121B2E",
        chipBorder: "#24344F",
        chipText: "#94A3B8",
        areaOp1: "0.28",
        areaOp2: "0.02",
        haloOp: "0.52",
        scanOp: "0.14",
      }
    : {
        card1: "#FFFFFF",
        card2: "#F8FAFC",
        screenBg1: "#F8FAFC",
        screenBg2: "#F1F6FD",
        screenBorder: "#DBE4F0",
        border: "#E2E8F0",
        divider: "#E2E8F0",
        grid: "#E2E8F0",
        baseline: "#CBD5E1",
        tick: "#94A3B8",
        textPrimary: "#0F172A",
        textSecondary: "#475569",
        textMuted: "#64748B",
        a1: "#059669",
        a2: "#0284C7",
        a3: "#6366F1",
        pillBg: "#ECFDF5",
        pillBorder: "#A7F3D0",
        pillText: "#047857",
        chipBg: "#F1F5F9",
        chipBorder: "#E2E8F0",
        chipText: "#475569",
        areaOp1: "0.20",
        areaOp2: "0.01",
        haloOp: "0.24",
        scanOp: "0.10",
      };

  const fontSans =
    "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";
  const fontMono =
    "'JetBrains Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace";

  // Viewport rect: x=22..838 (width 816), y=48..146 (height 98)
  const vp = { x0: 28, x1: 832, yTop: 54, yBase: 128, yBot: 144 };
  const { lineD, areaD, tipX, tipY } = buildWaveformPaths(recentDays, vp);

  // Graticule lines (10 vertical divisions + 3 horizontal + center baseline ticks)
  let graticule = "";
  const vCount = 10;
  for (let i = 1; i < vCount; i++) {
    const gx = (22 + (816 / vCount) * i).toFixed(1);
    graticule += `<line x1="${gx}" y1="48" x2="${gx}" y2="146" stroke="${t.grid}" stroke-width="0.8"/>`;
  }
  for (const gy of [72, 98, 128]) {
    const isBase = gy === 128;
    graticule += `<line x1="22" y1="${gy}" x2="838" y2="${gy}" stroke="${isBase ? t.baseline : t.grid}" stroke-width="${isBase ? "1" : "0.8"}"${isBase ? ' stroke-dasharray="4 4"' : ""}/>`;
  }
  // Precision scope tick marks along baseline
  for (let i = 0; i <= 40; i++) {
    const tx = (28 + ((832 - 28) / 40) * i).toFixed(1);
    const len = i % 4 === 0 ? 4 : 2;
    graticule += `<line x1="${tx}" y1="${128 - len}" x2="${tx}" y2="${128 + len}" stroke="${t.tick}" stroke-width="0.7" opacity="0.65"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="860" height="196" viewBox="0 0 860 196" fill="none">
  <defs>
    <linearGradient id="osc-bg-${mode}" x1="0" y1="0" x2="860" y2="196" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.card1}"/>
      <stop offset="100%" stop-color="${t.card2}"/>
    </linearGradient>
    <linearGradient id="osc-scr-${mode}" x1="22" y1="48" x2="838" y2="146" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.screenBg1}"/>
      <stop offset="100%" stop-color="${t.screenBg2}"/>
    </linearGradient>
    <linearGradient id="osc-top-${mode}" x1="0" y1="0" x2="860" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.a1}"/>
      <stop offset="50%" stop-color="${t.a2}"/>
      <stop offset="100%" stop-color="${t.a3}"/>
    </linearGradient>
    <linearGradient id="osc-wave-${mode}" x1="28" y1="0" x2="832" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.a1}"/>
      <stop offset="52%" stop-color="${t.a2}"/>
      <stop offset="100%" stop-color="${t.a3}"/>
    </linearGradient>
    <linearGradient id="osc-area-${mode}" x1="0" y1="54" x2="0" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${t.a2}" stop-opacity="${t.areaOp1}"/>
      <stop offset="100%" stop-color="${t.a1}" stop-opacity="${t.areaOp2}"/>
    </linearGradient>
    <linearGradient id="osc-scan-${mode}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${t.a2}" stop-opacity="0"/>
      <stop offset="80%" stop-color="${t.a2}" stop-opacity="${t.scanOp}"/>
      <stop offset="100%" stop-color="${t.a1}" stop-opacity="0.35"/>
    </linearGradient>
    <filter id="osc-glow-${mode}" x="-5%" y="-25%" width="110%" height="150%">
      <feGaussianBlur stdDeviation="3.2"/>
    </filter>
    <clipPath id="osc-clip-${mode}">
      <rect x="0.5" y="0.5" width="859" height="195" rx="14"/>
    </clipPath>
    <clipPath id="osc-scr-clip-${mode}">
      <rect x="22" y="48" width="816" height="98" rx="9"/>
    </clipPath>
  </defs>

  <style>
    .osc-pulse { animation: oscPulse 2.4s ease-in-out infinite; }
    .osc-sweep { animation: oscSweep 8.5s linear infinite; }
    @keyframes oscPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
    @keyframes oscSweep { 0% { transform: translateX(-90px); } 100% { transform: translateX(910px); } }
  </style>

  <g clip-path="url(#osc-clip-${mode})">
    <rect x="0" y="0" width="860" height="196" fill="url(#osc-bg-${mode})"/>
    <rect x="0" y="0" width="860" height="2.2" fill="url(#osc-top-${mode})"/>

    <!-- Top Scope HUD Bar -->
    <rect x="22" y="13" width="54" height="22" rx="11" fill="${t.pillBg}" stroke="${t.pillBorder}" stroke-width="1"/>
    <circle cx="34" cy="24" r="3.2" fill="${t.a1}" class="osc-pulse"/>
    <text x="43" y="27.5" font-family="${fontMono}" font-size="10.5" font-weight="700" fill="${t.pillText}">CH1</text>

    <text x="88" y="28" font-family="${fontSans}" font-size="13.5" font-weight="700" fill="${t.textPrimary}">贡献波形示波器</text>
    <text x="196" y="28" font-family="${fontSans}" font-size="11.5" fill="${t.textMuted}">·  近 120 天实时提交脉冲信号（sEMG 风格）</text>

    <rect x="708" y="13" width="130" height="22" rx="11" fill="${t.chipBg}" stroke="${t.chipBorder}" stroke-width="1"/>
    <text x="773" y="27.5" text-anchor="middle" font-family="${fontSans}" font-size="10.5" font-weight="600" fill="${t.chipText}">每日自动同步 · 实时</text>

    <!-- Recessed Oscilloscope Screen -->
    <g clip-path="url(#osc-scr-clip-${mode})">
      <rect x="22" y="48" width="816" height="98" fill="url(#osc-scr-${mode})"/>
      ${graticule}

      <!-- Subtle Scanning Beam -->
      <rect x="0" y="48" width="84" height="98" fill="url(#osc-scan-${mode})" class="osc-sweep"/>

      <!-- Area Fill + Glowing Halo + Primary Signal Trace -->
      <path d="${areaD}" fill="url(#osc-area-${mode})"/>
      <path d="${lineD}" stroke="url(#osc-wave-${mode})" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" filter="url(#osc-glow-${mode})" opacity="${t.haloOp}"/>
      <path d="${lineD}" stroke="url(#osc-wave-${mode})" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/>

      <!-- Live Signal Tip Dot -->
      <circle cx="${tipX}" cy="${tipY}" r="5.5" fill="${t.a3}" opacity="0.28" class="osc-pulse"/>
      <circle cx="${tipX}" cy="${tipY}" r="2.7" fill="${t.a3}"/>

      <!-- Axis Micro Labels -->
      <text x="30" y="61" font-family="${fontSans}" font-size="9.5" fill="${t.textMuted}" opacity="0.75">峰值</text>
      <text x="30" y="124" font-family="${fontSans}" font-size="9.5" fill="${t.textMuted}" opacity="0.75">基线</text>
    </g>
    <rect x="22.5" y="48.5" width="815" height="97" rx="9" stroke="${t.screenBorder}" stroke-width="1"/>

    <!-- Bottom Telemetry Readout Strip -->
    <g transform="translate(26, 174)">
      <circle cx="4" cy="-4" r="3" fill="${t.a1}"/>
      <text x="14" y="0" font-family="${fontSans}" font-size="11.5" fill="${t.textMuted}">年度提交<tspan dx="8" font-family="${fontMono}" font-size="13" font-weight="700" fill="${t.textPrimary}">${stats.total}</tspan></text>

      <circle cx="154" cy="-4" r="3" fill="${t.a2}"/>
      <text x="164" y="0" font-family="${fontSans}" font-size="11.5" fill="${t.textMuted}">活跃天数<tspan dx="8" font-family="${fontMono}" font-size="13" font-weight="700" fill="${t.textPrimary}">${stats.activeDays}</tspan><tspan dx="3" font-size="11" fill="${t.textMuted}">天</tspan></text>

      <circle cx="316" cy="-4" r="3" fill="${t.a3}"/>
      <text x="326" y="0" font-family="${fontSans}" font-size="11.5" fill="${t.textMuted}">最长连续<tspan dx="8" font-family="${fontMono}" font-size="13" font-weight="700" fill="${t.textPrimary}">${stats.longestStreak}</tspan><tspan dx="3" font-size="11" fill="${t.textMuted}">天</tspan></text>

      <circle cx="478" cy="-4" r="3" fill="${t.a1}"/>
      <text x="488" y="0" font-family="${fontSans}" font-size="11.5" fill="${t.textMuted}">单日峰值<tspan dx="8" font-family="${fontMono}" font-size="13" font-weight="700" fill="${t.textPrimary}">${stats.peak}</tspan><tspan dx="3" font-size="11" fill="${t.textMuted}">次</tspan></text>

      <text x="812" y="0" text-anchor="end" font-family="${fontSans}" font-size="10.5" fill="${t.textMuted}">更新于 <tspan font-family="${fontMono}">${stats.latestDate}</tspan></text>
    </g>
  </g>

  <rect x="0.5" y="0.5" width="859" height="195" rx="14" stroke="${t.border}" stroke-width="1"/>
</svg>`;
}

async function main() {
  let data;
  if (USE_SAMPLE) {
    data = buildSampleData();
  } else if (TOKEN) {
    data = await fetchViaGraphQL(USER, TOKEN);
  } else {
    data = await fetchViaPublicHtml(USER);
  }

  if (!data.days || data.days.length === 0) {
    throw new Error("No contribution days returned.");
  }

  const stats = computeStats(data.days, data.total);
  const recent120 = data.days.slice(-120);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(OUT_DIR, "oscilloscope-cn-dark.svg"),
    renderSvg("dark", stats, recent120),
    "utf8"
  );
  fs.writeFileSync(
    path.join(OUT_DIR, "oscilloscope-cn-light.svg"),
    renderSvg("light", stats, recent120),
    "utf8"
  );

  console.log(
    `Generated oscilloscope SVGs for ${USER}: total=${stats.total}, activeDays=${stats.activeDays}, longestStreak=${stats.longestStreak}, peak=${stats.peak}, latest=${stats.latestDate}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
