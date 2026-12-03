-- Investigation artifact, NOT a migration. Not executed.
-- Run only if phase2-catalog-audit.sql reports BOTH cron catalogs present.
-- Use postgres/the actual cron owner. cron RLS can hide other owners' jobs;
-- a partial view must not be reported as complete. No cron.* function is called.
-- No command/return_message output: both may contain secrets.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

WITH jobs AS (
  SELECT j.jobid,j.jobname,j.database,j.username,j.schedule,j.active,
    encode(sha256(convert_to(j.command,'UTF8')),'hex') AS command_sha256,
    trim(j.command)='SELECT public.auto_expire_free_status();' AS exact_expected_expiry_command
  FROM cron.job j
), runs AS (
  SELECT jobid,count(*) AS runs_last_7_days,
    count(*) FILTER (WHERE status='succeeded') AS succeeded,
    count(*) FILTER (WHERE status='failed') AS failed,
    max(start_time) AS last_start,max(end_time) AS last_end,
    max(end_time) FILTER (WHERE status='succeeded') AS last_success
  FROM cron.job_run_details WHERE start_time>=transaction_timestamp()-interval '7 days'
  GROUP BY jobid
), last_run AS (
  SELECT DISTINCT ON (jobid) jobid,status,start_time,end_time
  FROM cron.job_run_details ORDER BY jobid,runid DESC
)
SELECT current_user AS observer,j.*,r.runs_last_7_days,r.succeeded,r.failed,
  r.last_start,r.last_end,r.last_success,l.status AS latest_status,
  l.start_time AS latest_start,l.end_time AS latest_end,
  count(*) OVER (PARTITION BY j.jobname) AS same_name_count,
  current_setting('cron.log_run',true) AS cron_log_run,
  current_setting('cron.timezone',true) AS cron_timezone
FROM jobs j LEFT JOIN runs r USING(jobid) LEFT JOIN last_run l USING(jobid)
ORDER BY j.jobid;
ROLLBACK;

-- Expected expiry job: auto-expire-free-status, * * * * *, active, postgres,
-- current database, expected command, no duplicate/alternate expiry job.
-- A different command hash requires private inspection; do not paste command text.
-- No run history may mean disabled logging/retention, not proof of no execution.
-- If only cron.job exists, select only the jobs CTE in a READ ONLY transaction;
-- report run history as unavailable rather than creating/installing anything.
