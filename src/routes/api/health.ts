import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const mod = await import("@/lib/agent-ready.server.ts");
        return mod.publicHealthHandler(request);
      },
    },
  },
});
