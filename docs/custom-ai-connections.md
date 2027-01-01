# Add your own AI API

TownReporter can use a saved OpenAI-compatible API connection for a specific
Daily Scan, Scan, Story draft, Opinion, Dark Desk or Queue batch run. The connection is an optional
operator setting: it does not install or manage a provider, change
**Automatic** (DeepSeek v4.1 Flash 1214, the loaded Local model, Codex Sol balanced, Gemini Neon, Gemini Helium, Claude Sonnet), or change any existing default or fallback behavior. A saved connection appears in the same shared model picker as every other model, and the run record names it as the model that ran.

## Add a connection

Open **Models** (`/desk/models`), choose the **Connections** tab, and find **Add your own AI API**. Only the owner can save, edit, disable or delete a connection.

1. Enter a **Connection name** so editors can recognize it in the model picker.
2. Enter the provider's **Base URL**. It must be an HTTP or HTTPS URL without
   credentials, query parameters, or a fragment. An OpenAI-compatible server
   commonly uses a URL ending in `/v1`, such as
   `http://127.0.0.1:4000/v1`.
3. Enter an **API key** only if the server requires one. The key is encrypted
   and stored on the server; it is not returned to the browser and is never
   shown again. TownReporter sends it as a Bearer credential when it calls the
   saved endpoint.
4. Choose a **Model id**. The connection's **Discover models** action reads
   the endpoint's `/models` response after the initial save and presents the
   returned ids. If discovery is unsupported or returns nothing, enter the
   model id manually and save the changes. A saved connection without a model
   cannot appear as an available writing-model choice.
5. Select **Save connection** (or **Save changes** while editing).

The endpoint must support the OpenAI-compatible `/chat/completions` protocol.
(This is the separate API-key Gemini connection. The named picks Gemini Neon and Gemini Helium use the signed-in Gemini program `agy` instead, need no key, and are not affected by anything here.)
For Gemini by API key, the **Set up Gemini** button fills the connection name, Google AI
Studio OpenAI-compatible base URL, and `gemini-flash-latest`, Google's name for
its newest Flash model. Add the key and
save the connection. It is then ready to choose in the writing-model picker;
use **Discover models** if you want to choose another model, and use **Test
connection** before the first real newsroom run.
On upgrade, migration 0061 repairs the exact Google OpenAI-compatible preset
when an existing connection has a stored encrypted key but no model: it
preserves the key and fills a Flash model. A saved numbered Flash model on
this Google endpoint is read as `gemini-flash-latest`. Other endpoints and
other model choices are unchanged.
The URL is validated when saved, but saving itself does not call a model.

## Test and manage it

Each saved connection shows its base URL, selected model (or “model not
chosen”), and whether a key is stored.

- **Discover models** calls `/models`; the connection must be enabled.
- **Test connection** sends a small prompt to the saved model after a
  confirmation. It may incur provider charges. The result reports latency and
  the chat-completions capability directly exercised by this test. Responses
  API and model discovery are shown as not tested; discovery is a separate
  action, and an untested capability is not necessarily unsupported.
- **Edit** changes the name, base URL, or model. Leave the key field blank to
  retain the stored key. While editing, select **Remove the stored API key** to
  clear it explicitly.
- **Disable** keeps the saved record but makes it unavailable to model pickers,
  discovery, testing, and runs.
- **Enable** makes a disabled record usable again.
- **Delete** permanently removes the saved connection and cannot be undone.

Connection management does not invoke a model except for **Test connection**.
It also does not switch the desk's current model choice.

## Use it for a run

After the connection has an enabled model, it appears by its saved name in the
model picker. Select that named connection explicitly for the desk operation,
then start the operation. The selected connection is pinned to the queued job.

Daily Scan and Queue batch drafting also accept a saved Custom AI connection.
The batch records the selected connection and model as the requested first
runtime for every chosen lead. The API key is
resolved on the server only when each job runs; it is never copied into the
batch record.

- **Scan** is queued with the selected custom endpoint as the requested first
  runtime. If it is later disabled, deleted, or has no model, or a recognized
  technical failure occurs during the call, TownReporter may retry only the
  unfinished call on the next ready runtime and records requested and actual
  model and effort. A content refusal remains terminal.
- **Opinion** is queued and uses the selected custom endpoint for its one-pass
  editorial call. The configured editorial voice is read on the server and
  sent as the request's private system message to the selected endpoint first.
  If a recognized technical failure authorizes an unfinished-call retry, the
  same voice accompanies that recorded destination; a content refusal does not
  trigger a retry. The voice file
  must be outside the public repository and configured with
  `TOWNREPORTER_VOICE_FILE` as described in the [Opinion voice setup guide](setup.md#the-opinion-voice).
- Custom Opinion is an OpenAI-compatible one-pass path. Unlike the Claude
  Opinion path, it does not run Claude Code's separate WebSearch/WebFetch
  research loop; it writes from the subject, pointers, and supplied newsroom
  context available to the queued request.

The model picker labels a custom choice as the preferred runtime for that run.
TownReporter can move only an unfinished call after a recognized technical
failure and records the destination; a provider refusal remains terminal.
Provider usage charges and retention policies still belong to each endpoint
operator.

## Google Gemini

Google's Gemini API provides an OpenAI-compatible endpoint. Create the key in
Google AI Studio, then enter it only in TownReporter's authenticated **Models** →
**Connections** → **Add your own AI API** form:

| Field           | Value                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------- |
| Connection name | A clear editor label such as `Gemini Flash`                                                       |
| Base URL        | `https://generativelanguage.googleapis.com/v1beta/openai`                                         |
| API key         | The Gemini API key from Google AI Studio                                                          |
| Model id        | `gemini-flash-latest` is prefilled; use **Discover models** to choose another supported Gemini model |

Save the connection, then use **Test connection**. If you want another model,
use **Discover models**, choose it, and save the change. Finally select that named connection
for a Story, Daily Scan, Scan, Opinion, Dark Desk or Queue batch run. The key stays encrypted in
TownReporter's database and is not written to source code, documentation or a
batch job. See Google's [official OpenAI compatibility
guide](https://ai.google.dev/gemini-api/docs/openai).

Google Antigravity is a managed research agent using Google's separate
Interactions API. It is not a Gemini chat model and does not use this
OpenAI-compatible connection form.

## Optional LiteLLM example

LiteLLM is one possible separately operated gateway; it is not required. For
example, a gateway might expose:

| Field           | Example                                             |
| --------------- | --------------------------------------------------- |
| Connection name | `Newsroom LiteLLM`                                  |
| Base URL        | `http://127.0.0.1:4000/v1`                          |
| API key         | a LiteLLM virtual key, if authentication is enabled |
| Model id        | `newsroom-writer` (your configured alias)           |

Configure and start LiteLLM separately, then save these values in TownReporter
and test the connection. See LiteLLM's [official proxy setup guide](https://docs.litellm.ai/docs/proxy/quick_start).
No LiteLLM installation is needed when another provider already exposes the
required compatible API. Keep a gateway bound to a trusted interface and
follow its authentication and TLS guidance.

## Backups and key recovery

The encrypted key depends on the server's `BETTER_AUTH_SECRET`. Backups that
restore the database must preserve that secret too. If the secret is changed
or lost, saved keys cannot be decrypted; enter them again through **Edit**.
