/*
  W467-5: Release on a held lead must be a real restore, and "Released." must
  appear only after that write succeeds.

  The Queue walk saw "Released." while the stored lead stayed held. The server
  half is proved on real PostgreSQL in
  src/lib/news/lead-lifecycle.postgres.test.ts. This file mounts the real Today
  route with the real desk action hook (`useDeskMutation`) and a recorder for
  the desk server functions, then presses Release through the warning path:
  first answer is the drafted warning, the second is the approved retry.
*/
import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { installDom, moduleUrl, stubUrl } from "./dom-harness.mjs";
import { screenModuleUrl } from "./screen-render-harness.mjs";
import { doorModule, cleanupDoorModules } from "./model-picker-doors.harness.mjs";

const { document, window } = installDom();

const toastRecorderUrl = stubUrl(`
  export const toasts = [];
  export function deskToast(text, options = {}) {
    toasts.push({ text, tone: options.tone ?? "ok", action: options.action ?? null });
  }
  export function dismissDeskToast() {}
  export function deskErrorReason(error, what = "do that") {
    const raw = error && error.message ? String(error.message) : String(error ?? "");
    return raw || "the desk gave no reason for " + what;
  }
`);

const deskActionUrl = await moduleUrl("src/components/desk-action.ts", {
  "@/components/desk-toast": toastRecorderUrl,
  "@/lib/news/refused-answer": await moduleUrl("src/lib/news/refused-answer.ts"),
});

const deskTransportUrl = stubUrl(`
  export async function restoreKilledLead(input) {
    globalThis.releaseCalls.push({ fn: "restoreKilledLead", input });
    return globalThis.releaseAnswer;
  }
  export async function setLeadStatus(input) {
    globalThis.releaseCalls.push({ fn: "setLeadStatus", input });
    return globalThis.releaseAnswer;
  }
  export async function importFinishedStories() { return { ok: true }; }
  export async function listDeskHome() { return globalThis.screenData.leads; }
  export async function listDraftsDesk() { return []; }
  export async function listFollowUpFindings() { return []; }
  export async function listFollowUps() { return []; }
  export async function listLeadSourceUrlsForRun() { return []; }
  export async function listMemory() { return []; }
  export async function listPublishedDesk() { return []; }
  export async function listScans() { return []; }
  export async function listSources() { return []; }
  export async function setSourceStatus() { return { ok: true }; }
`);

const real = [
  "@/lib/news/desk-drafts",
  "@/lib/news/draft-item",
  "@/lib/news/check-gates",
  "@/lib/news/desk-copy",
  "@/lib/news/desk-readers",
  "@/lib/news/story-readiness",
  "@/components/story-readiness-chip",
  "@/components/draft-item-boundary",
  "@/components/check-gates",
];
const realComponents = {
  "@/components/fast-kill": await moduleUrl("src/components/fast-kill.ts", {}),
  "@/components/desk-triage": await moduleUrl("src/components/desk-triage.ts", {}),
  "@/components/desk-lead-status": await moduleUrl("src/components/desk-lead-status.ts", {}),
};
const today = await import(
  await screenModuleUrl(
    "src/routes/desk.index.tsx",
    {
      InkButton: "({ children, onClick, tone }) => h('button', { onClick, 'data-tone': tone }, children)",
      DeskMoreMenu: "() => null",
    },
    real,
    {
      imports: {
        "@/components/desk-action": deskActionUrl,
        "@/lib/news/desk": deskTransportUrl,
        ...realComponents,
      },
    },
  )
);

const heldLead = {
  id: 471,
  headline: "Airport noise complaints rise after runway change",
  why: "Residents filed three complaints this week.",
  topic: "county-region",
  topic_unchosen: false,
  status: "held",
  source_urls: "[]",
  evidence: "[]",
  newsworthiness: 3,
  created_at: "2026-10-11T14:00:00Z",
  investigation_id: null,
  notes_json: null,
  possible_duplicate_of: null,
  possible_duplicate: null,
  meeting_video_id: null,
  meeting_lead_purpose: null,
};

function seed() {
  globalThis.screenData = {
    "my-desk": { role: "owner", newsroomId: 1, claimed: true },
    sources: [],
    leads: {
      rows: [{ id: heldLead.id, headline: heldLead.headline, status: heldLead.status, created_at: heldLead.created_at, article_slug: null }],
      open: [],
      held: [heldLead],
    },
    scans: [],
    "drafts-desk": [],
    "published-desk": [],
    memory: [],
    investigations: [],
    "worth-a-look": [],
    "follow-ups": [],
    "follow-up-findings": [],
  };
}

const freshClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false, gcTime: 0 } },
  });

async function mountToday() {
  seed();
  globalThis.releaseCalls = [];
  globalThis.releaseAnswer = {
    ok: false,
    error: "This lead has a written draft. Changing its status will keep the saved draft.",
    warning: {
      key: "lead-status-drafted",
      sentence: "This lead has a written draft. Changing its status will keep the saved draft.",
    },
  };
  const qc = freshClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(today.Route.component),
      ),
    );
  });
  const heldSegment = [...container.querySelectorAll("button")].find((b) =>
    /^Held · 1$/.test(b.textContent.trim()),
  );
  assert.ok(heldSegment, "the Held segment shows the held lead");
  await React.act(async () => {
    heldSegment.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  return { container, root, qc };
}

test("W467-5 Today: a Release warning does not say Released, and the approved retry calls restore and then says it", async () => {
  const { container, root, qc } = await mountToday();
  const toastModule = await import(toastRecorderUrl);
  toastModule.toasts.length = 0;
  try {
    const release = [...container.querySelectorAll(".today-lead-side button")].find((button) =>
      /^Release/.test(button.textContent.trim()),
    );
    assert.ok(release, "the held row has a Release button");
    await React.act(async () => {
      release.dispatchEvent(new window.Event("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    assert.equal(globalThis.releaseCalls.length, 1, "Release makes one server call");
    assert.equal(globalThis.releaseCalls[0].fn, "restoreKilledLead", "Release uses the restore path, not setLeadStatus");
    assert.equal(globalThis.releaseCalls[0].input.data.id, 471);
    assert.equal(globalThis.releaseCalls[0].input.data.override, undefined);
    assert.equal(
      toastModule.toasts.some((toast) => /^Released\.$/.test(toast.text)),
      false,
      "the warning answer must not announce Released.",
    );
    const warningToast = toastModule.toasts.find((toast) => /written draft/.test(toast.text));
    assert.ok(warningToast, "the drafted warning is shown");
    assert.equal(warningToast.action?.label, "Release anyway");

    globalThis.releaseAnswer = { ok: true, status: "drafted" };
    await React.act(async () => {
      await warningToast.action.run();
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    assert.equal(globalThis.releaseCalls.length, 2, "the approved retry makes the second restore call");
    assert.equal(globalThis.releaseCalls[1].fn, "restoreKilledLead");
    assert.deepEqual(globalThis.releaseCalls[1].input.data, {
      id: 471,
      override: ["lead-status-drafted"],
    });
    assert.ok(
      toastModule.toasts.some((toast) => toast.text === "Released."),
      "Released. appears only after the approved restore succeeds",
    );
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
    qc.clear();
  }
});


/*
  Queue wiring check: the actual release control and the row's More -> Back
  both arrive at the restore call, not the ordinary status write. The real
  desk-action hook's warning behavior is exercised by the Today test above; this
  test replaces it with a recorder so it can inspect the mutation function the
  Queue passes without needing the whole route's React Query provider.
*/
test("W467-5 Queue: Release calls restoreKilledLead and shows the Released banner only after it resolves", async (t) => {
  t.after(cleanupDoorModules);
  globalThis.pickerDoorState = { filter: "held", search: "", sectionFilter: "all", sort: "best", queueShown: 25 };
  globalThis.screenData = {
    "my-desk": { role: "owner", newsroomId: 1, claimed: true },
    sources: [],
    leads: Object.assign([], {
      rows: [{ ...heldLead }],
      total: 1,
      counts: { open: 0, held: 1, killed: 0, all: 1 },
    }),
    scans: [],
    "published-desk": [],
  };
  globalThis.queueReleaseCalls = [];
  globalThis.queueAfterCalls = [];
  const queue = await import(
    await doorModule("src/routes/desk.queue.tsx", [], {
      DeskShell: `({children,lede,actions})=>h("main",{},h("div",{className:"head-acts"},actions),lede,children)`,
      LeadRowView: `({lead,onBack})=>h("div",{className:"lead-row"},h("span",{},lead.headline),lead.status==="held"?h("button",{onClick:onBack},"Release"):null)`,
      createLeadWrites: `()=>({track:(id,write)=>write,settled:async()=>{}})`,
      SEEN_AGAIN_EXPLAINER: `"Came back: not refiled."`,
      TRIAGE_LEGEND: "[]",
      useDeskMutation: `(options) => ({
        mutate: (input) => {
          Promise.resolve(options.mutationFn(input)).then(async (result) => {
            if (result && result.warning) return;
            await options.after?.(result, input);
            globalThis.queueAfterCalls.push(input);
          });
        },
        mutateAsync: async (input) => {
          const result = await options.mutationFn(input);
          if (!result || !result.warning) await options.after?.(result, input);
          return result;
        },
        isPending: false,
        variables: undefined,
      })`,
      restoreKilledLead: `(input) => { globalThis.queueReleaseCalls.push({ fn: "restoreKilledLead", input }); return Promise.resolve({ ok: true, status: "drafted" }); }`,
      setLeadStatus: `(input) => { globalThis.queueReleaseCalls.push({ fn: "setLeadStatus", input }); return Promise.resolve({ ok: true }); }`,
    }),
  );
  const qc = freshClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await React.act(async () => {
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(queue.Route.component),
      ),
    );
  });
  try {
    const release = [...container.querySelectorAll("button")].find((button) =>
      /^Release$/.test(button.textContent.trim()),
    );
    assert.ok(release, "the held Queue row has a Release control");
    await React.act(async () => {
      release.dispatchEvent(new window.Event("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    assert.equal(globalThis.queueReleaseCalls.length, 1, "Release makes one server call");
    assert.equal(globalThis.queueReleaseCalls[0].fn, "restoreKilledLead");
    assert.deepEqual(globalThis.queueReleaseCalls[0].input, { data: { id: heldLead.id, override: undefined } });
    assert.equal(globalThis.queueAfterCalls.length, 1, "the write resolves before the banner is set");
    const banner = container.querySelector(".queue-release-message");
    assert.ok(banner, "the Released banner is drawn after the restore succeeds");
    assert.match(banner.textContent, /^Released\./);
  } finally {
    await React.act(async () => root.unmount());
    container.remove();
    qc.clear();
  }
});
