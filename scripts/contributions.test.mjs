import assert from "node:assert/strict";
import test from "node:test";
import { computeStats, parseContributionHtml } from "./contributions.mjs";

test("reads exact counts in date order regardless of cell attribute order", () => {
  const days = parseContributionHtml(`
    <td id="c" data-date="2026-12-13" data-level="4"></td>
    <td data-date="2026-12-11" id="a" data-level="0"></td>
    <td data-level="1" id="b" data-date="2026-12-12"></td>
    <td data-count="19" data-date="2026-12-14"></td>
    <tool-tip for="a">No contributions on December 11th.</tool-tip>
    <tool-tip for="b">1 contribution on December 12th.</tool-tip>
    <tool-tip for="c">1,234 contributions on December 13th.</tool-tip>
  `);
  assert.deepEqual(days.map(day => day.count), [0, 1, 1234, 19]);
  assert.deepEqual(computeStats(days), {
    total: 1254, activeDays: 3, longestStreak: 3, peak: 1234, latestDate: "2026-12-14",
  });
});

test("never infers counts from color levels or unknown tooltip text", () => {
  const cell = '<td id="a" data-date="2026-12-12" data-level="4"></td>';
  assert.throws(() => parseContributionHtml(cell), /count for 2026-12-12/);
  assert.throws(() => parseContributionHtml(cell + '<tool-tip for="a">Unknown</tool-tip>'), /count for 2026-12-12/);
});

test("a zero count breaks the streak across a leap day", () => {
  const days = [
    { date: "2024-02-28", count: 3 },
    { date: "2024-02-29", count: 0 },
    { date: "2024-03-01", count: 2 },
  ];
  assert.equal(computeStats(days, 5).longestStreak, 1);
  assert.equal(computeStats([days[1]], 0).total, 0);
});

test("rejects incomplete or invalid calendars before rendering", () => {
  const day = { date: "2026-12-12", count: 19 };
  assert.throws(() => computeStats([]), /No contribution days/);
  assert.throws(() => computeStats([day, day]), /duplicate/);
  assert.throws(() => computeStats([day, { date: "2026-12-14", count: 1 }]), /Missing/);
  assert.throws(() => computeStats([{ date: "2026-02-30", count: 1 }]), /Invalid contribution date/);
  assert.throws(() => computeStats([{ ...day, count: -1 }]), /Invalid contribution count/);
  assert.throws(() => computeStats([day], 0), /do not match/);
});
