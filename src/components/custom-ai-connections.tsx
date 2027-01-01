import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Field, InkButton } from "./desk-chrome";
import { inputClass } from "./desk-chrome-utils";
import type {
  CustomAiConnectionInput,
  PublicCustomAiConnection,
  ConnectionProbeResult,
} from "@/lib/news/custom-ai-settings";
import {
  capabilityStatus,
  connectionSaveMessage,
  managementActionsLocked,
} from "@/lib/news/custom-ai-settings";
import { isGeminiOpenAiEndpoint } from "@/lib/news/provider-model-id";
import { setupFieldHelp } from "@/lib/news/models-help-copy";

type Props = {
  connections: PublicCustomAiConnection[];
  /**
   * Whether to draw the component's own "Add your own AI API" heading. The
   * Models screen supplies its own group heading instead (unit BG) and passes
   * false; every other caller gets it.
   */
  showHeading?: boolean;
  /**
   * Open the form already editing this saved connection.
   *
   * The Models screen's cards each carry a Settings button, and the form behind
   * it is this one -- so the card hands the form an id and the form arrives in
   * the same state the card's old inline Edit button produced. Undefined means
   * "as before": the blank form.
   */
  initialEditId?: string;
  onSave(input: CustomAiConnectionInput & { id?: string }): Promise<PublicCustomAiConnection>;
  onDiscover(id: string): Promise<string[]>;
  onTest(id: string): Promise<ConnectionProbeResult>;
  onEnable(id: string, enabled: boolean): Promise<void>;
  onDelete(id: string): Promise<void>;
};

export function CustomAiConnections({
  connections,
  showHeading = true,
  initialEditId,
  onSave,
  onDiscover,
  onTest,
  onEnable,
  onDelete,
}: Props) {
  const [form, setForm] = useState<CustomAiConnectionInput>({
    name: "",
    baseUrl: "",
    apiKey: "",
    modelId: "",
  });
  const [editingId, setEditingId] = useState<string | undefined>();
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const locked = managementActionsLocked(busy, busyAction);
  /*
    Each field's label names its input by id, so the label takes Field's
    `htmlFor` shape (desk-chrome.tsx, "TWO SHAPES, ONE FIELD"). Without it the
    help sentence sits inside the wrapping <label> and a browser builds the
    accessible name out of all of it -- "Connection name A name for you to
    recognize it by, such as Gemini or My server." -- so an exact
    `getByLabel("Connection name")` finds nothing. The help stays on screen;
    it just stops being part of the name, and the inline sentences stay
    attached to their input as its description.
  */
  const field = useId();
  /*
    `initialEditId`, applied once per id.

    The ref is what makes "once" true: the effect's other dependency is the
    connections list, which is refetched after every save and after every
    Delete -- without the guard, saving an edit would push the freshly-typed
    form back to the stored values a second later. The id is remembered rather
    than a boolean so that a second card's Settings (a remount, in practice)
    still seeds.
  */
  const seeded = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!initialEditId || seeded.current === initialEditId) return;
    const row = connections.find((item) => item.id === initialEditId);
    if (!row) return;
    seeded.current = initialEditId;
    setEditingId(row.id);
    setModels([]);
    setForm({
      name: row.name,
      baseUrl: row.baseUrl,
      apiKey: "",
      modelId: row.modelId || "",
    });
    setResult("Editing this connection. Leave API key blank to keep the stored key.");
  }, [initialEditId, connections]);
  async function act(key: string, work: () => Promise<void>) {
    setBusyAction(key);
    setResult(null);
    try {
      await work();
    } catch (e) {
      setResult(e instanceof Error ? e.message : "That action could not be completed.");
    } finally {
      setBusyAction(null);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const saved = await onSave({ ...form, id: editingId });
      setEditingId(undefined);
      setModels([]);
      setForm({ name: "", baseUrl: "", apiKey: "", modelId: "" });
      setResult(connectionSaveMessage(saved));
    } catch (e) {
      setResult(e instanceof Error ? e.message : "Connection could not be saved.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      /*
        Unit CX: `/desk/ops#custom-ai-connections` is gone -- the Server page
        draws no connections panel, and the two doors it does draw ("Assign
        models to jobs…", "All connections") lead to the Models screen, which
        owns this list now. The anchor stays on the panel itself rather than on
        either screen, so the walks (and any bookmark) that used to scroll to
        `#custom-ai-connections` still land on the same component wherever it is
        mounted.
      */
      id="custom-ai-connections"
      aria-labelledby={showHeading ? "custom-ai-heading" : undefined}
      className="grid gap-4"
    >
      {/*
        Unit BG: the Models screen draws these same cards under its own group
        heading ("Frontier · API key"), and two stacked headings for one list of
        cards reads as two lists. Unit CX leaves `showHeading={false}` the only
        live call: the Models dialog already says "Add a connection" in its own
        title, and the Server page no longer mounts this panel at all. The
        paragraph below stays either way: "Saving does not call a model" is the
        sentence that makes the form safe to use.
      */}
      {showHeading ? <h2 id="custom-ai-heading">Add your own AI API</h2> : null}
      {showHeading ? (
        <p className="meta">
          Connect an OpenAI-compatible endpoint, including LiteLLM. Saving does not call a model,
          spend provider credit, or change the desk default.
        </p>
      ) : null}
      <div>
        <InkButton
          tone="ghost"
          type="button"
          onClick={() => {
            setEditingId(undefined);
            setModels([]);
            setResult(
              "Gemini preset loaded. Add your API key and save; it will then be ready in the writing model picker.",
            );
            setForm({
              name: "Gemini",
              baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
              apiKey: "",
              modelId: "gemini-flash-latest",
            });
          }}
        >
          Set up Gemini
        </InkButton>
      </div>
      <p className="meta">{setupFieldHelp("litellm")}</p>
      <p className="meta">
        Using LiteLLM?{" "}
        <a
          href="https://docs.litellm.ai/docs/proxy/quick_start"
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          Open the official setup guide (new tab)
        </a>
        . LiteLLM is optional and runs separately from TownReporter.
      </p>
      <form onSubmit={save} className="grid gap-4">
        <Field label="Connection name" htmlFor={`${field}-name`}>
          <input
            id={`${field}-name`}
            aria-describedby={`${field}-name-help`}
            className={inputClass}
            required
            maxLength={80}
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          <span id={`${field}-name-help`} className="meta">{setupFieldHelp("connectionName")}</span>
        </Field>
        <Field label="Base URL" htmlFor={`${field}-base-url`}>
          <input
            id={`${field}-base-url`}
            aria-describedby={`${field}-base-url-help`}
            className={inputClass}
            required
            type="url"
            placeholder="http://127.0.0.1:4000/v1"
            value={form.baseUrl}
            onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
          />
          <span id={`${field}-base-url-help`} className="meta">
            {setupFieldHelp("baseUrl")} {setupFieldHelp("openaiCompatible")}
          </span>
        </Field>
        <Field
          htmlFor={`${field}-api-key`}
          label={isGeminiOpenAiEndpoint(form.baseUrl) ? "Gemini API key" : "API key (optional)"}
          hint={
            isGeminiOpenAiEndpoint(form.baseUrl)
              ? editingId
                ? "Stored encrypted on the server. Leave blank to keep the existing key."
                : "Required and stored encrypted on the server. It is never shown again."
              : "Stored encrypted on the server. It is never shown again."
          }
        >
          <input
            id={`${field}-api-key`}
            aria-describedby={`${field}-api-key-help`}
            className={inputClass}
            type="password"
            autoComplete="new-password"
            required={isGeminiOpenAiEndpoint(form.baseUrl) && !editingId}
            value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value, removeApiKey: false })}
          />
          <span id={`${field}-api-key-help`} className="meta">{setupFieldHelp("apiKey")}</span>
        </Field>
        {editingId && (
          <label className="meta">
            <input
              type="checkbox"
              checked={form.removeApiKey === true}
              onChange={(e) =>
                setForm({
                  ...form,
                  removeApiKey: e.target.checked,
                  apiKey: e.target.checked ? "" : form.apiKey,
                })
              }
            />{" "}
            Remove the stored API key
          </label>
        )}
        <Field
          htmlFor={`${field}-model-id`}
          label={isGeminiOpenAiEndpoint(form.baseUrl) ? "Gemini model id" : "Model id (optional)"}
          hint={
            isGeminiOpenAiEndpoint(form.baseUrl)
              ? "Required. Google's name for its newest Flash model is prefilled; replace it if your Google account supports a different model."
              : undefined
          }
        >
          <input
            id={`${field}-model-id`}
            aria-describedby={`${field}-model-id-help`}
            className={inputClass}
            required={isGeminiOpenAiEndpoint(form.baseUrl)}
            value={form.modelId}
            onChange={(e) => setForm({ ...form, modelId: e.target.value })}
          />
          <span id={`${field}-model-id-help`} className="meta">{setupFieldHelp("modelId")}</span>
        </Field>
        {!!models.length && (
          <Field label="Discovered models">
            <select
              className={inputClass}
              value={form.modelId}
              onChange={(e) => setForm({ ...form, modelId: e.target.value })}
            >
              <option value="">Choose a model</option>
              {models.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="flex flex-wrap gap-2">
          <InkButton disabled={locked} type="submit">
            {busy ? "Saving…" : editingId ? "Save changes" : "Save connection"}
          </InkButton>
          {editingId && (
            <InkButton
              tone="ghost"
              disabled={locked}
              onClick={() => {
                setEditingId(undefined);
                setModels([]);
                setForm({ name: "", baseUrl: "", apiKey: "", modelId: "" });
              }}
            >
              Cancel edit
            </InkButton>
          )}
        </div>
      </form>
      {result && <p role="status">{result}</p>}
      {!connections.length && <p className="meta">No custom connections saved.</p>}
      {connections.map((row) => (
        <article key={row.id} className="border border-rule p-4 grid gap-3">
          <h3>{row.name}</h3>
          <p className="meta break-all">
            {row.baseUrl} · {row.modelId || "model not chosen"} ·{" "}
            {row.hasApiKey ? "key stored" : "no key"}
          </p>
          <div className="flex flex-wrap gap-2">
            <InkButton
              small
              tone="ghost"
              disabled={locked}
              onClick={() => {
                setEditingId(row.id);
                setModels([]);
                setForm({
                  name: row.name,
                  baseUrl: row.baseUrl,
                  apiKey: "",
                  modelId: row.modelId || "",
                });
                setResult("Editing this connection. Leave API key blank to keep the stored key.");
              }}
            >
              Edit
            </InkButton>
            <InkButton
              small
              tone="ghost"
              disabled={locked}
              onClick={() =>
                act(`discover-${row.id}`, async () => {
                  const found = await onDiscover(row.id);
                  setEditingId(row.id);
                  setModels(found);
                  setForm({
                    name: row.name,
                    baseUrl: row.baseUrl,
                    apiKey: "",
                    modelId: row.modelId || "",
                  });
                  setResult(
                    found.length
                      ? "Choose a discovered model, then save changes."
                      : "No models were reported; enter the model id manually.",
                  );
                })
              }
            >
              {busyAction === `discover-${row.id}` ? "Discovering…" : "Discover models"}
            </InkButton>
            <InkButton
              small
              tone="ghost"
              disabled={locked}
              onClick={() => {
                if (
                  !confirm(
                    "Testing sends a small prompt to this provider and may incur a charge. Continue?",
                  )
                )
                  return;
                void act(`test-${row.id}`, async () => {
                  const r = await onTest(row.id);
                  setResult(
                    `${r.ok ? "Success" : "Test failed"}: ${r.message} Chat completions: ${capabilityStatus(r.capabilities.chatCompletions)}; responses: ${capabilityStatus(r.capabilities.responses)}; model discovery: ${capabilityStatus(r.capabilities.modelDiscovery)}. (${r.latencyMs} ms)`,
                  );
                });
              }}
            >
              {busyAction === `test-${row.id}` ? "Testing…" : "Test connection"}
            </InkButton>
            <InkButton
              small
              tone="ghost"
              disabled={locked}
              onClick={() =>
                act(`enable-${row.id}`, async () => {
                  await onEnable(row.id, !row.enabled);
                  setResult(`${row.name} ${row.enabled ? "disabled" : "enabled"}.`);
                })
              }
            >
              {busyAction === `enable-${row.id}` ? "Saving…" : row.enabled ? "Disable" : "Enable"}
            </InkButton>
            <InkButton
              small
              tone="quiet-danger"
              disabled={locked}
              onClick={() => {
                if (confirm(`Delete ${row.name}? This cannot be undone.`))
                  void act(`delete-${row.id}`, async () => {
                    await onDelete(row.id);
                    setResult(`${row.name} deleted.`);
                  });
              }}
            >
              {busyAction === `delete-${row.id}` ? "Deleting…" : "Delete"}
            </InkButton>
          </div>
        </article>
      ))}
    </section>
  );
}
