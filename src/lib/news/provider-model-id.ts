/** Whether this is Google's OpenAI-compatible Gemini endpoint. */
export function isGeminiOpenAiEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return (
      url.protocol === "https:" &&
      url.hostname === "generativelanguage.googleapis.com" &&
      url.pathname.replace(/\/+$/, "") === "/v1beta/openai"
    );
  } catch {
    return false;
  }
}

/** Normalize provider-specific model resource names at an OpenAI boundary. */
export function normalizeProviderModelId(baseUrl: string, id: string): string {
  return isGeminiOpenAiEndpoint(baseUrl) && id.startsWith("models/")
    ? id.slice("models/".length)
    : id;
}

/**
 * Google's endpoint lists every version of a model. A saved or discovered
 * numbered Flash id reads as Google's own alias for the newest Flash, so a
 * connection does not stay on, or show, an old one.
 */
export function currentProviderModelId(baseUrl: string, id: string): string {
  return isGeminiOpenAiEndpoint(baseUrl) && /^gemini-\d+(?:\.\d+)?-flash$/i.test(id)
    ? "gemini-flash-latest"
    : id;
}
