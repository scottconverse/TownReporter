// guards: Today could invite the editor to finish and print a killed story.
import assert from "node:assert/strict";
import { test } from "node:test";
import { installDom, moduleUrl, transpileToUrl } from "./dom-harness.mjs";

const window = installDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
// Navigation is recorded because linkedom has no default anchor action.
const { TodayInProgress } = await import(await moduleUrl("src/components/today-in-progress.tsx", {
  "@tanstack/react-router": transpileToUrl(`import React from "react"; export const Link=({children,params,className})=><a className={className} href={'#'+params?.leadId} onClick={()=>{window.location.hash='#'+params?.leadId}}>{children}</a>;`, "router.tsx"),
  "./desk-chrome": transpileToUrl(`import React from "react"; export const SecHead=({title})=><h2>{title}</h2>;`, "chrome.tsx"),
  "../lib/news/today-in-progress": await moduleUrl("src/lib/news/today-in-progress.ts"),
  "../lib/news/job-progress": transpileToUrl("export {};", "types.ts"),
}));

test("Today In progress shows open drafts and omits killed and published stories", async (t) => {
  // The strip takes /desk/drafts' own rows as its allow-list (Dec 5 2026 walk):
  // only lead 23 is still a draft; 22 is published and 440/437/415 are killed.
  const drafts = [{ lead_id: 23 }];
  const jobs = [440, 437, 415, 22, 23].map(id => ({ id, leadId: id, kind: "draft", status: "completed", headline: "Story " + id }));
  function Desk() {
    const [today, setToday] = React.useState(false);
    return React.createElement(React.Fragment, null,
      React.createElement("button", { onClick: () => setToday(true) }, "Today"),
      today && React.createElement(TodayInProgress, { jobs, drafts, isError: false, isPending: false, refetch() {} }));
  }
  const container = document.getElementById("root"), root = createRoot(container);
  t.after(async () => { await React.act(async () => root.unmount()); });
  await React.act(async () => root.render(React.createElement(Desk)));
  const click = async node => { assert.ok(node); await React.act(async () => node.dispatchEvent(new window.Event("click", { bubbles: true }))); };
  await click(container.querySelector("button"));
  const strip = container.querySelector('section[aria-label="In progress"]');
  assert.deepEqual([...strip.querySelectorAll("h3")].map(node => node.textContent), ["Story 23"]);
  await click(strip.querySelector("a.btn"));
  assert.equal(window.location.hash, "#23");
});
