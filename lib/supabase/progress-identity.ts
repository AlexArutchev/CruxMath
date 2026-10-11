"use client";

import { useAuth } from "@clerk/nextjs";
import { useCallback, useState } from "react";
import { ensureDeviceUser, supabaseBrowser, supabaseForClerk } from "./client";
import type { SupabaseClient } from "@supabase/supabase-js";

type ProgressRow = {
  problem_id: string;
  solved: boolean;
  hints_revealed: number;
  attempts: number;
  wrong_attempts: number;
  aops_viewed: boolean;
  medal: "gold" | "silver" | "bronze" | null;
  medal_at: string | null;
  solved_at: string | null;
  first_seen_at: string;
};

export type ProgressIdentity = {
  userId: string;
  client: SupabaseClient;
};

const medalRank: Record<NonNullable<ProgressRow["medal"]>, number> = {
  gold: 3,
  silver: 2,
  bronze: 1,
};

export function mergeRow(anonymous: ProgressRow, account?: ProgressRow): ProgressRow {
  if (!account) return anonymous;

  const anonymousRank = anonymous.medal ? medalRank[anonymous.medal] : 0;
  const accountRank = account.medal ? medalRank[account.medal] : 0;
  const medalFromAnonymous = anonymousRank > accountRank;
  const medal = medalFromAnonymous ? anonymous.medal : account.medal;
  const medal_at = medalFromAnonymous
    ? anonymous.medal_at
    : accountRank > anonymousRank
    ? account.medal_at
    : (anonymous.medal_at ?? "") > (account.medal_at ?? "")
    ? anonymous.medal_at
    : account.medal_at;

  return {
    problem_id: anonymous.problem_id,
    solved: anonymous.solved || account.solved,
    hints_revealed: Math.max(anonymous.hints_revealed, account.hints_revealed),
    attempts: Math.max(anonymous.attempts, account.attempts),
    wrong_attempts: Math.max(anonymous.wrong_attempts, account.wrong_attempts),
    aops_viewed: anonymous.aops_viewed || account.aops_viewed,
    medal,
    medal_at,
    solved_at:
      !anonymous.solved_at || (account.solved_at && account.solved_at < anonymous.solved_at)
        ? account.solved_at
        : anonymous.solved_at,
    first_seen_at:
      anonymous.first_seen_at < account.first_seen_at
        ? anonymous.first_seen_at
        : account.first_seen_at,
  };
}

/**
 * Copy a browser's anonymous progress into an account when it changes. The source
 * rows are never deleted: signing out still returns the browser to its local,
 * anonymous record. If an account already has the same problem, we preserve the
 * stronger medal and the furthest state reached on either device.
 */
async function copyAnonymousProgress(
  anonymousId: string,
  accountId: string,
  accountClient: SupabaseClient
) {
  if (typeof window === "undefined") return;
  const marker = `cruxmath-clerk-merged:${accountId}:${anonymousId}`;

  const anonymousClient = supabaseBrowser();
  const source: ProgressRow[] = [];
  const columns = "problem_id, solved, hints_revealed, attempts, wrong_attempts, aops_viewed, medal, medal_at, solved_at, first_seen_at";
  for (let start = 0; ; start += 500) {
    const { data, error } = await anonymousClient.from("user_progress")
      .select(columns).eq("user_id", anonymousId).order("problem_id").range(start, start + 499);
    if (error) throw error;
    source.push(...((data ?? []) as ProgressRow[]));
    if (!data || data.length < 500) break;
  }
  // Re-transfer when this browser earns more progress while signed out.
  // A permanent boolean marker silently skipped all subsequent work.
  const snapshot = JSON.stringify(source.slice().sort((a, b) => a.problem_id.localeCompare(b.problem_id)));
  if (window.localStorage.getItem(marker) === snapshot) return;
  if (!source.length) {
    window.localStorage.setItem(marker, snapshot);
    return;
  }

  for (let start = 0; start < source.length; start += 100) {
    const batch = source.slice(start, start + 100);
    const { data: accountRows, error: accountError } = await accountClient
      .from("user_progress").select(columns).eq("user_id", accountId)
      .in("problem_id", batch.map((row) => row.problem_id));
    if (accountError) throw accountError;

    const accountByProblem = new Map(
      ((accountRows ?? []) as ProgressRow[]).map((row) => [row.problem_id, row])
    );
    const merged = batch.map((row) => ({
      user_id: accountId,
      ...mergeRow(row, accountByProblem.get(row.problem_id)),
    }));
    const { error: writeError } = await accountClient
      .from("user_progress").upsert(merged, { onConflict: "user_id,problem_id" });
    if (writeError) throw writeError;
  }

  window.localStorage.setItem(marker, snapshot);
}

const transfers = new Map<string, Promise<void>>();
function mergeAnonymousProgress(anonymousId: string, accountId: string, client: SupabaseClient) {
  const key = `${accountId}:${anonymousId}`;
  const active = transfers.get(key);
  if (active) return active;
  const transfer = copyAnonymousProgress(anonymousId, accountId, client).finally(() => transfers.delete(key));
  transfers.set(key, transfer);
  return transfer;
}

/**
 * Select the identity that owns progress. Anonymous Supabase auth remains the
 * default. After account sync and transfer succeed, Clerk's stable user id
 * takes over and the current browser's saved work is merged into that account.
 */
export function useProgressIdentity() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const [notice, setNotice] = useState<string | null>(null);

  const resolve = useCallback(async (): Promise<ProgressIdentity | null> => {
    if (!isLoaded) return null;
    if (!isSignedIn || !userId) {
      setNotice(null);
      const anonymousId = await ensureDeviceUser();
      return anonymousId ? { userId: anonymousId, client: supabaseBrowser() } : null;
    }

    const client = supabaseForClerk();
    const anonymousId = await ensureDeviceUser();
    try {
      // Prove the account read works even when there are no rows to merge.
      const { error } = await client.from("user_progress").select("problem_id")
        .eq("user_id", userId).eq("problem_id", "sync-check");
      if (error) throw error;
      if (anonymousId) {
        await mergeAnonymousProgress(anonymousId, userId, client);
      }
      setNotice(null);
      return { userId, client };
    } catch (error) {
      console.warn("[cruxmath] account sync unavailable:", (error as Error).message);
      setNotice("Account sync is unavailable. Progress is saved on this browser. Reload to retry syncing.");
      return anonymousId ? { userId: anonymousId, client: supabaseBrowser() } : null;
    }
  }, [isLoaded, isSignedIn, userId]);

  return { isLoaded, resolve, notice };
}
