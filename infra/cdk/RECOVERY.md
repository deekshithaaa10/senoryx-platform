# Database recovery (C1 AC-3)

Targets: lose at most **5 minutes** of data (RPO) and be serving again within **4 hours** (RTO).

Aurora keeps a continuous backup (7 days in staging, 35 in production), so the database can be restored to
any second inside that window, usually up to about 5 minutes ago. A restore always makes a **new** cluster;
the old one is not touched.

## Rehearsal (staging, at least once before launch and then every quarter)

You need the AWS CLI signed in to the account, and a recent deploy of staging.

1. Write a mark into the staging database. The command prints the time.
   ```powershell
   npm run c1:rehearse -- --mark
   ```
2. Wait at least 5 minutes. Then restore staging to its latest point and check the mark is in the copy:
   ```powershell
   npm run c1:rehearse -- --restore
   ```
   This prints the copy's name, whether the mark was found, how much data could have been lost, and how
   long the copy took to be usable. It exits with an error if any target is missed.
3. Write the results in the log below.
4. Delete the copy (it costs money while it runs). Use the name that step 2 printed:
   ```powershell
   npm run c1:rehearse -- --cleanup <copy name>
   ```

Add `--dry-run` to any of these to see the AWS commands without running them.

The rehearsal stops at a usable restored database. Pointing a whole environment at it is the extra step
below; in a rehearsal, skip it.

## A real recovery (production)

1. Decide the time to restore to (just before the incident). Tell the team that writes after it are lost.
2. Restore to that time as a new cluster: in the RDS console, choose the cluster, **Actions → Restore to
   point in time**. Use the same subnet group, security group and KMS key as the old cluster, then add one
   `db.serverless` instance.
3. Check the data on the copy (the migration function can reach it: `--readMarkFrom` in the rehearsal script
   shows how).
4. Point the app at the copy: set `DB_HOST` on the API, worker and migration functions to the copy's
   endpoint, then check `<ApiUrl>/health`. Afterwards, change the stack so the copy is the managed cluster,
   with deletion protection on.
5. Keep the old cluster until the team agrees it is no longer needed.

## Log

| Date | Environment | Mark found | Data that could be lost | Time to a working copy | Done by |
|---|---|---|---|---|---|
| | staging | | | | |
