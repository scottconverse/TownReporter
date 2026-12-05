// guards: a batch pool that fails to load never tells the editor their
// selected leads are gone, nor shrinks Start's count to 0.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { doorModule, cleanupDoorModules } from "./model-picker-doors.harness.mjs";
import { availabilityStub } from "./model-picker-render.harness.mjs";

const local = { baseUrl: "http://127.0.0.1:1234/v1", id: "fixture-local-32b" };
const catalog = {
  servers: [
    {
      kind: "lmstudio",
      baseUrl: local.baseUrl,
      reachable: true,
      status: "running",
      models: [{ id: local.id, loaded: true }],
    },
  ],
  defaultModel: local,
  checkedAt: 1,
};

const lead = (id) => ({
  id,
  headline: `Fixture story ${id}`,
  topic: "council",
  status: "new",
});

const queueOverrides = {
  TRIAGE_LEGEND: "[]",
};

/*
  The door harness hands every "leads" query the same value. This override
  makes the batch pool's own read fail, the way the live server did when its
  response exceeded the output limit.
*/
const poolError = {
  useQuery: `({queryKey})=>{
    if (queryKey[0]==="leads" && queryKey[1]==="batch-pool")
      return {data:undefined,isPending:false,isError:true};
    return {data: globalThis.screenData?.[queryKey[0]], isPending:false, isError:false};
  }`,
};

const poolLoaded = {
  useQuery: `({queryKey})=>{
    if (queryKey[0]==="leads" && queryKey[1]==="batch-pool")
      return {data:globalThis.screenData?.[queryKey[0]], isPending:false, isError:false};
    return {data: globalThis.screenData?.[queryKey[0]], isPending:false, isError:false};
  }`,
};

after(cleanupDoorModules);

function renderQueue(overrides) {
  availabilityStub.__setAvailability({});
  availabilityStub.__setLocalChoice({ override: local, catalog });
  availabilityStub.__setConnections([]);
  globalThis.screenData = {
    "my-desk": { role: "owner", newsroomId: 1, claimed: true },
    sources: [],
    leads: Object.assign([lead(22), lead(23)], { rows: [lead(22), lead(23)] }),
    scans: [],
  };
  globalThis.pickerDoorState = {
    panel: "batch",
    batchLeadIds: [22, 23],
    selectedDeleteLeadIds: [22, 23],
  };
  return doorModule("src/routes/desk.queue.tsx", [], { ...queueOverrides, ...overrides }).then(
    (url) => import(url),
  );
}

test("a failed batch pool keeps the editor's selection and never says the leads are gone", async () => {
  const queueModule = await renderQueue(poolError);
  const markup = renderToStaticMarkup(createElement(queueModule.Route.component));
  const doc = parseHTML(markup).document;
  const text = doc.documentElement.textContent.replace(/\s+/g, " ");
  assert.match(text, /2 selected/, "both ticked leads are still in the batch");
  assert.doesNotMatch(text, /not on the desk any more/, "a failed read cannot claim the leads are gone");
});

test("a loaded batch pool still drops a lead it does not hold", async () => {
  const queueModule = await renderQueue(poolLoaded);
  globalThis.pickerDoorState.batchLeadIds = [22, 999];
  const doc = parseHTML(renderToStaticMarkup(createElement(queueModule.Route.component))).document;
  const text = doc.documentElement.textContent.replace(/\s+/g, " ");

  assert.match(text, /1 selected/, "the missing lead left the batch");
  assert.match(text, /not on the desk any more/, "and the dialog says so");
});
