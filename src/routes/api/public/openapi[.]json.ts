import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/openapi.json")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const mod = await import("@/lib/agent-ready.server.ts");
        return mod.publicOpenApiHandler(request);
      },
    },
  },
});
