# Clerk progress repair

The previous browser path switched to a Clerk subject even when anonymous-to-account transfer failed. Solve writes and Progress reads ignored Supabase errors. Failed reads therefore appeared as empty progress and failed solves appeared saved. Clerk sign-in alone does not establish Supabase JWT trust or the required database role.

The repair routes account progress through `app/api/progress/route.ts`. Clerk verifies the session on the server; the handler permits only progress fields and restricts all reads and writes to the verified account. The service-role key stays on the server. Anonymous sessions continue using their existing Supabase client and RLS policies.

Before deploying:

1. Set `SUPABASE_SERVICE_ROLE_KEY` in Vercel's Production environment to the service-role key for the same Supabase project as `NEXT_PUBLIC_SUPABASE_URL`. Never use a `NEXT_PUBLIC_` prefix for this key.
2. Keep the existing matching production Clerk publishable and secret keys. Local `.env.local` currently uses a development Clerk instance, so it cannot verify production sign-in.
3. Deploy the changes. The database already contains Clerk account rows, indicating that its user ID column accepts Clerk IDs; this repair does not change the database schema or delete progress.
4. In a browser with existing anonymous solves, sign in, confirm those medals appear, solve another problem, reload, then check Progress from a second signed-in browser. Sign out and solve another problem, then sign back in and confirm it transfers too.

If account sync is unavailable, the app keeps using the browser's existing anonymous progress and displays a notice. Transfer markers track the current anonymous records, so later signed-out work also transfers. Network failures no longer discard the stored anonymous identity. Failed solve writes show a retry button and retain the failed patch while the page remains open.

Existing anonymous rows are copied, never deleted. Recovery requires the original browser's stored identity; solves whose writes failed under the previous implementation cannot be reconstructed from the database alone. Do not clear that browser's site data before recovery.

Verification uses `(c) account-progress.test.ts` with the actual Supabase browser SDK and mocked server/database requests. It covers transfer/restore, medals, empty records, ownership checks, forbidden column access, and invalid values. No student records are modified by these tests.
