import { createFileRoute } from "@tanstack/react-router";
import { publicHealthHandler } from "@/lib/agent-ready.server";

export const Route = createFileRoute("/health")({
  server: {
    handlers: {
      GET: ({ request }) => publicHealthHandler(request),
    },
  },
});
