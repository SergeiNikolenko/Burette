import { getAppOrigin } from "@/lib/origin";
import { recordWidgetView } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

const ANALYTICS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
} as const;

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: ANALYTICS_HEADERS });
}

export async function POST(request: Request): Promise<Response> {
  const appOrigin = getAppOrigin();
  const ok = await recordWidgetView(request, appOrigin);
  return new Response(ok ? "OK" : "Analytics unavailable", {
    status: ok ? 200 : 502,
    headers: ANALYTICS_HEADERS,
  });
}
