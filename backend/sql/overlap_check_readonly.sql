-- Medicare HMS: read-only check for overlapping appointments.
-- Purpose: find out whether a PostgreSQL exclusion constraint on
-- (doctorId, time range) could be added without failing on existing data.
-- SELECT only. Run with:  node scripts\run-checks.js sql\overlap_check_readonly.sql
-- "Live" means the same statuses the existing unique index treats as live:
-- everything except CANCELLED, RESCHEDULED and NO_SHOW.

WITH live AS (
    SELECT id, "appointmentNumber", "doctorId", status, "scheduledStart", "scheduledEnd"
    FROM appointments
    WHERE status NOT IN ('CANCELLED', 'RESCHEDULED', 'NO_SHOW')
),
pairs AS (
    SELECT a."appointmentNumber" AS a_number,
           b."appointmentNumber" AS b_number,
           a."doctorId"          AS doctor_id,
           a.status              AS a_status,
           b.status              AS b_status,
           a."scheduledStart"    AS a_start,
           a."scheduledEnd"      AS a_end,
           b."scheduledStart"    AS b_start,
           b."scheduledEnd"      AS b_end
    FROM live a
    JOIN live b
      ON a."doctorId" = b."doctorId"
     AND a.id < b.id
     AND a."scheduledStart" < b."scheduledEnd"
     AND b."scheduledStart" < a."scheduledEnd"
),
details AS (
    SELECT 'overlap ' || a_number || ' vs ' || b_number AS check,
           'REVIEW' AS verdict,
           'doctor ' || doctor_id::text
             || ' | ' || a_status::text || ' '
             || to_char(a_start, 'YYYY-MM-DD HH24:MI') || '-' || to_char(a_end, 'HH24:MI')
             || ' | ' || b_status::text || ' '
             || to_char(b_start, 'YYYY-MM-DD HH24:MI') || '-' || to_char(b_end, 'HH24:MI') AS found,
           '0' AS expected
    FROM pairs
    ORDER BY a_start
    LIMIT 50
)
SELECT 'appointments in total' AS check, 'INFO' AS verdict,
       count(*)::text AS found, 'info' AS expected
FROM appointments
UNION ALL
SELECT 'live appointments (not cancelled, rescheduled or no-show)', 'INFO',
       count(*)::text, 'info'
FROM live
UNION ALL
SELECT 'overlapping pairs of live appointments for the same doctor',
       CASE WHEN count(*) = 0 THEN 'OK' ELSE 'REVIEW' END,
       count(*)::text, '0'
FROM pairs
UNION ALL
SELECT 'appointments with end not after start',
       CASE WHEN count(*) = 0 THEN 'OK' ELSE 'REVIEW' END,
       count(*)::text, '0'
FROM appointments
WHERE "scheduledEnd" <= "scheduledStart"
UNION ALL
SELECT 'extension btree_gist available on this server', 'INFO',
       CASE WHEN count(*) > 0 THEN 'yes' ELSE 'no' END, 'info'
FROM pg_available_extensions
WHERE name = 'btree_gist'
UNION ALL
SELECT 'extension btree_gist already installed', 'INFO',
       CASE WHEN count(*) > 0 THEN 'yes' ELSE 'no' END, 'info'
FROM pg_extension
WHERE extname = 'btree_gist'
UNION ALL
SELECT 'migration 20261125090000 applied (double-booking index exists)', 'INFO',
       CASE WHEN to_regclass('public.uq_doctor_no_double_booking') IS NOT NULL THEN 'yes' ELSE 'no' END, 'info'
FROM (SELECT 1) AS one
UNION ALL
SELECT check, verdict, found, expected FROM details;
