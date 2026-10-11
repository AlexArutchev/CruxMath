import { auth } from "@clerk/nextjs/server";
import { createClient } from "@supabase/supabase-js";
import { accountProgress } from "@/lib/supabase/account-progress";

async function handle(request: Request) {
  // Cookie-authenticated writes must originate from this app.
  if (request.method === "POST" && request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ message: "Forbidden" }, { status: 403 });
  }
  const { userId } = await auth();
  if (!userId) return Response.json({ message: "Sign in to sync progress" }, { status: 401 });
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return Response.json({ message: "Account sync is temporarily unavailable" }, { status: 503 });
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const response = await accountProgress(request, userId, client);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const GET = handle;
export const POST = handle;
