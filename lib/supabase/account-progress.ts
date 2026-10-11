import type { SupabaseClient } from "@supabase/supabase-js";

const fields = new Set([
  "user_id", "problem_id", "solved", "hints_revealed", "attempts",
  "wrong_attempts", "aops_viewed", "medal", "medal_at", "solved_at", "first_seen_at",
]);
const timestamps = new Set(["medal_at", "solved_at", "first_seen_at"]);

/** Called only after Clerk has verified the request's session on the server. */
export async function accountProgress(
  request: Request,
  userId: string,
  client: SupabaseClient
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const fail = () => Response.json({ message: "Invalid progress request" }, { status: 400 });
  if (params.get("user_id") !== `eq.${userId}` && request.method === "GET") return fail();

  if (request.method === "GET") {
    if ([...params.keys()].some((key) => !["select", "user_id", "problem_id", "medal"].includes(key))) return fail();
    const columns = params.get("select") ?? "";
    if (!columns || columns.split(",").some((column) => !fields.has(column))) return fail();
    let query = client.from("user_progress").select(columns).eq("user_id", userId);
    const problem = params.get("problem_id");
    if (problem?.startsWith("eq.")) query = query.eq("problem_id", problem.slice(3));
    else if (problem?.startsWith("in.(") && problem.endsWith(")")) {
      const ids = problem.slice(4, -1).split(",").map((id) => id.replace(/^"|"$/g, ""));
      if (ids.some((id) => !/^[a-z0-9-]+$/.test(id))) return fail();
      query = query.in("problem_id", ids);
    } else if (problem) return fail();
    if (params.has("medal")) {
      if (params.get("medal") !== "not.is.null") return fail();
      query = query.not("medal", "is", null);
    }
    // Page explicitly: Supabase's default row cap must not truncate a transfer.
    const rows = [];
    for (let start = 0; ; start += 500) {
      const { data, error } = await query.order("problem_id").range(start, start + 499);
      if (error) return Response.json({ message: "Could not load account progress" }, { status: 503 });
      rows.push(...(data ?? []));
      if (!data || data.length < 500) break;
    }
    return Response.json(rows);
  }

  if (request.method !== "POST") return new Response(null, { status: 405 });
  if ([...params.keys()].some((key) => !["on_conflict", "columns"].includes(key)) || params.get("on_conflict") !== "user_id,problem_id") return fail();
  if (params.has("columns") && params.get("columns")!.split(",").some((column) => !fields.has(column.replace(/^"|"$/g, "")))) return fail();
  let body: unknown;
  try { body = await request.json(); } catch { return fail(); }
  const rows = Array.isArray(body) ? body : [body];
  if (!rows.length || rows.length > 2000) return fail();
  for (const row of rows) {
    if (!row || typeof row !== "object" || row.user_id !== userId || typeof row.problem_id !== "string" || !/^[a-z0-9-]+$/.test(row.problem_id)) return fail();
    for (const [key, value] of Object.entries(row)) {
      if (!fields.has(key)) return fail();
      if (["solved", "aops_viewed"].includes(key) && typeof value !== "boolean") return fail();
      if (["hints_revealed", "attempts", "wrong_attempts"].includes(key) && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) return fail();
      if (key === "medal" && value !== null && !["gold", "silver", "bronze"].includes(value as string)) return fail();
      if (timestamps.has(key) && value !== null && (typeof value !== "string" || !Number.isFinite(Date.parse(value)))) return fail();
      if (key === "first_seen_at" && value === null) return fail();
    }
  }
  const { error } = await client.from("user_progress").upsert(rows.map((row) => ({ ...row, user_id: userId })), { onConflict: "user_id,problem_id" });
  return error
    ? Response.json({ message: "Could not save account progress" }, { status: 503 })
    : new Response(null, { status: 204 });
}
