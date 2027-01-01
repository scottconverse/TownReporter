// guards: the desk must open while the model-name lookup is still unanswered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { screenModule } from "./screen-render-harness.mjs";

const screen = await screenModule(
  "src/routes/desk.tsx",
  {
    createFileRoute: "()=>options=>options",
    useCurrentUserState: "()=>({user:{id:'u1'},isPending:false})",
    useQuery:
      "({queryKey})=>globalThis.pendingRead===queryKey[0]?{isPending:true,isError:false}:{data:globalThis.screenData[queryKey[0]],isPending:false,isError:false}",
    PaperProvider: "({children})=>children",
    editorPaperIdentity: "(data)=>data",
    Outlet: "()=>'THE DESK PAGE'",
  },
  ["@/lib/desk/first-paint"],
);

const draw = (pendingRead) => {
  globalThis.pendingRead = pendingRead;
  globalThis.screenData = { "my-desk": { ok: true, claimed: true }, "paper-config-for-setup": {} };
  return renderToStaticMarkup(createElement(screen.Route.component));
};

test("the desk draws its page while the model names are still being read", () => {
  assert.match(draw("resolved-models"), /THE DESK PAGE/);
});

test("the reads the shell needs still hold the first paint", () => {
  assert.doesNotMatch(draw("drafts-desk"), /THE DESK PAGE/);
});
