import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/v1/$")({
  server: {
    handlers: {
      ANY: async ({ request }) => {
        const mod = await import("@/lib/agent-ready.server.ts");
        return mod.publicArticlesApiHandler(request);
      },
    },
  },
});
