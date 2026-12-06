import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { accountProgress } from "../lib/supabase/account-progress";
import { supabaseForClerk } from "../lib/supabase/client";
import { mergeRow } from "../lib/supabase/progress-identity";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://database.example";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-key";
const account = "user_test";
const rows: Record<string, unknown>[] = [];
let databaseCalls = 0;
const db = createClient("https://database.example", "server-test-key", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: async (input, init) => {
    databaseCalls++;
    const url = new URL(String(input));
    assert.equal(url.searchParams.get("user_id"), init?.method === "POST" ? null : `eq.${account}`);
    if (init?.method === "POST") {
      const written = JSON.parse(String(init.body));
      assert(written.every((row: Record<string, unknown>) => row.user_id === account));
      for (const row of written) {
        const existing = rows.findIndex((r) => r.problem_id === row.problem_id);
        if (existing < 0) rows.push(row); else rows[existing] = { ...rows[existing], ...row };
      }
      return new Response(null, { status: 204 });
    }
    const problem = url.searchParams.get("problem_id");
    const filtered = problem?.startsWith("eq.") ? rows.filter((r) => r.problem_id === problem.slice(3)) : rows;
    return Response.json(filtered);
  } },
});
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input), "https://app.example");
  assert.equal(url.pathname, "/api/progress");
  assert.equal(new Headers(init?.headers).has("apikey"), false);
  return accountProgress(new Request(url, init), account, db);
};

async function run() {
  const old = { problem_id: "2026-aime-ii-1", solved: true, hints_revealed: 0, attempts: 1, wrong_attempts: 0, aops_viewed: false, medal: "gold" as const, medal_at: "2026-10-01T00:00:00Z", solved_at: "2026-10-01T00:00:00Z", first_seen_at: "2026-09-01T00:00:00Z" };
  const prior = { ...old, medal: "bronze" as const, hints_revealed: 3, attempts: 4, wrong_attempts: 2, aops_viewed: true, first_seen_at: "2026-10-01T00:00:00Z" };
  const merged = mergeRow(old, prior);
  assert.equal(merged.medal, "gold");
  assert.equal(merged.first_seen_at, old.first_seen_at);
  assert.equal(merged.hints_revealed, 3);
  assert.equal(merged.attempts, 4);
  assert.equal(merged.aops_viewed, true);
  assert.equal(prior.medal, "bronze", "Transfer must not mutate source records");
  const browser = supabaseForClerk();
  const row = { user_id: account, problem_id: "2026-aime-ii-1", solved: true, medal: "gold", medal_at: "2026-10-11T00:00:00Z" };
  assert.equal((await browser.from("user_progress").upsert([row], { onConflict: "user_id,problem_id" })).error, null);
  const restored = await browser.from("user_progress").select("problem_id,solved,medal").eq("user_id", account).eq("problem_id", row.problem_id).maybeSingle();
  assert.equal(restored.error, null);
  assert.equal(restored.data?.medal, "gold");
  const empty = await browser.from("user_progress").select("medal").eq("user_id", account).eq("problem_id", "missing").maybeSingle();
  assert.equal(empty.error, null);
  assert.equal(empty.data, null);
  const medals = await browser.from("user_progress").select("problem_id,medal,medal_at").eq("user_id", account).not("medal", "is", null);
  assert.equal(medals.error, null);
  assert.equal(medals.data?.length, 1);
  const calls = databaseCalls;
  for (const query of [
    browser.from("user_progress").select("medal").eq("user_id", "user_other"),
    browser.from("user_progress").select("*,problems(answer)").eq("user_id", account),
    browser.from("user_progress").upsert({ ...row, user_id: "user_other" }, { onConflict: "user_id,problem_id" }),
    browser.from("user_progress").upsert({ ...row, attempts: -1 }, { onConflict: "user_id,problem_id" }),
    browser.from("user_progress").upsert({ ...row, updated_at: "2026-10-11" }, { onConflict: "user_id,problem_id" }),
  ]) assert.equal((await query).status, 400);
  assert.equal(databaseCalls, calls, "Invalid requests must not reach the privileged database client");
  console.log("PASS: account transfer, solve restore, empty records, medal listing, cross-account isolation, field and value validation");
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
