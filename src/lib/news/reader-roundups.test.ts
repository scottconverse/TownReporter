import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isRoutineRoundupChannel,
  latestRoundups,
  type RoundupCandidate,
} from "./reader-roundups.ts";
import { paperLocalDate } from "./events-week.ts";

const row = (
  id: number,
  channel: string,
  publishedAt: string,
  overrides: Partial<RoundupCandidate> = {},
): RoundupCandidate => ({
  id,
  slug: `roundup-${id}`,
  headline: `Roundup ${id}`,
  dek: `Dek ${id}`,
  publishedAt,
  channel,
  ...overrides,
});

test("the routine-channel predicate accepts only the three published edition channels", () => {
  for (const channel of ["today", "weekend", "deadlines"]) {
    assert.equal(isRoutineRoundupChannel(channel), true);
  }
  for (const channel of ["news", "opinion", "", null, undefined, 1]) {
    assert.equal(isRoutineRoundupChannel(channel), false);
  }
});

test("roundups take the newest published story in each routine channel", () => {
  const chosen = latestRoundups([
    row(1, "today", "2026-10-20T12:00:00Z"),
    row(2, "today", "2026-10-30T12:00:00Z"),
    row(3, "weekend", "2026-10-25T12:00:00Z"),
    row(4, "weekend", "2026-10-27T12:00:00Z"),
    row(5, "deadlines", "2026-10-29T12:00:00Z"),
  ]);
  assert.deepEqual(
    chosen.map((roundup) => [roundup.channel, roundup.slug]),
    [
      ["today", "roundup-2"],
      ["weekend", "roundup-4"],
      ["deadlines", "roundup-5"],
    ],
  );
});

test("roundups ignore unknown channels, blank headlines, and a repeated story", () => {
  const chosen = latestRoundups([
    row(1, "news", "2026-10-30T12:00:00Z"),
    row(2, "today", "2026-10-30T12:00:00Z", { headline: "   " }),
    row(3, "today", "2026-10-29T12:00:00Z"),
    row(4, "weekend", "2026-10-31T12:00:00Z", { slug: "roundup-3" }),
    row(5, "deadlines", "2026-10-28T12:00:00Z"),
  ]);
  assert.deepEqual(
    chosen.map((roundup) => [roundup.channel, roundup.slug]),
    [
      ["today", "roundup-3"],
      ["deadlines", "roundup-5"],
    ],
  );
});

test("roundups never exceed one card per routine channel", () => {
  const chosen = latestRoundups([
    ...Array.from({ length: 5 }, (_, index) =>
      row(index + 1, "today", `2026-10-${String(20 + index).padStart(2, "0")}T12:00:00Z`),
    ),
    ...Array.from({ length: 5 }, (_, index) =>
      row(index + 6, "weekend", `2026-10-${String(20 + index).padStart(2, "0")}T12:00:00Z`),
    ),
    ...Array.from({ length: 5 }, (_, index) =>
      row(index + 11, "deadlines", `2026-10-${String(20 + index).padStart(2, "0")}T12:00:00Z`),
    ),
  ]);
  assert.equal(chosen.length, 3);
  assert.deepEqual(
    chosen.map((roundup) => roundup.channel),
    ["today", "weekend", "deadlines"],
  );
});

test("the weekend link shows only from its Friday through that Sunday, in the paper's zone", () => {
  /* The Friday 2026-12-11 weekend edition, with today/deadlines rows that must never age out. */
  const edition = (issueDate: string) => [
    row(1, "today", "2026-10-30T12:00:00Z", { issueDate: "2026-10-30" }),
    row(2, "weekend", "2026-12-11T12:00:00Z", { issueDate }),
    row(3, "deadlines", "2026-10-29T12:00:00Z", { issueDate: "2026-10-31" }),
  ];
  const channelsOn = (today: string, issueDate = "2026-12-11") =>
    latestRoundups(edition(issueDate), today).map((roundup) => roundup.channel);

  /* Friday: shown. */
  assert.deepEqual(channelsOn("2026-12-11"), ["today", "weekend", "deadlines"]);
  /* Sunday: still shown. */
  assert.deepEqual(channelsOn("2026-12-13"), ["today", "weekend", "deadlines"]);
  /* Monday: hidden, while today and deadlines stay. */
  assert.deepEqual(channelsOn("2026-12-14"), ["today", "deadlines"]);
  /* The previous week's edition: hidden on the following Saturday. */
  assert.deepEqual(channelsOn("2026-12-12", "2026-12-04"), ["today", "deadlines"]);

  /*
    Zone edge: Sunday 11 pm in Denver is already Monday 06:30 UTC. The paper's
    local date is what decides, so the link is still shown on that Sunday.
  */
  const sundayNight = new Date("2026-12-14T06:30:00Z");
  assert.equal(sundayNight.toISOString().slice(0, 10), "2026-12-14", "UTC really is Monday");
  assert.equal(paperLocalDate(sundayNight, "America/Denver"), "2026-12-13");
  assert.deepEqual(channelsOn(paperLocalDate(sundayNight, "America/Denver")), [
    "today",
    "weekend",
    "deadlines",
  ]);
});
