export function parseContributionHtml(html) {
  const tooltips = new Map();
  for (const [, id, text] of html.matchAll(/<tool-tip\b[^>]*\sfor=["']([^"']+)["'][^>]*>([\s\S]*?)<\/tool-tip>/gi)) {
    tooltips.set(id, text.trim());
  }

  const days = [];
  for (const [cell, date] of html.matchAll(/<td\b[^>]*\sdata-date=["']([^"']*)["'][^>]*>/gi)) {
    const id = cell.match(/\sid=["']([^"']+)["']/i)?.[1];
    const exact = cell.match(/\sdata-count=["'](\d+)["']/i)?.[1];
    // GitHub's data-level is a color bucket, not a contribution count.
    const text = tooltips.get(id);
    const value = exact ?? text?.match(/^(No|\d+|\d{1,3}(?:,\d{3})+)\s+contributions?\b/i)?.[1];
    if (value === undefined) {
      throw new Error("Missing or unrecognized contribution count for " + date);
    }
    const count = value.toLowerCase() === "no" ? 0 : Number(value.replaceAll(",", ""));
    days.push({ date, count });
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

export function computeStats(days, totalFromApi) {
  if (!days.length) throw new Error("No contribution days returned.");

  let total = 0;
  let activeDays = 0;
  let longestStreak = 0;
  let curStreak = 0;
  let peak = 0;
  let previous;

  for (const { date, count } of days) {
    const time = Date.parse(date);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) {
      throw new Error("Invalid contribution date: " + date);
    }
    if (previous !== undefined && time - previous !== 86400000) {
      throw new Error("Missing or duplicate contribution day at " + date);
    }
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("Invalid contribution count for " + date);
    }
    previous = time;
    total += count;
    if (count > 0) {
      activeDays++;
      curStreak++;
      longestStreak = Math.max(longestStreak, curStreak);
      peak = Math.max(peak, count);
    } else {
      curStreak = 0;
    }
  }
  if (totalFromApi !== undefined && totalFromApi !== total) {
    throw new Error("Daily counts do not match the GitHub contribution total.");
  }
  return { total, activeDays, longestStreak, peak, latestDate: days.at(-1).date };
}
