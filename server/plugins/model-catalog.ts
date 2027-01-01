import { refreshResolvedModels } from "../../src/lib/news/model-catalog.server.ts";

/**
 * Learn the newest models at boot and keep them current, so unattended runs use
 * them without anyone opening the desk. A static, relative import for the same
 * reason as `unattended-clock.ts`.
 */
export default function modelCatalog() {
  void refreshResolvedModels();
  setInterval(() => void refreshResolvedModels(), 10 * 60_000).unref?.();
}
