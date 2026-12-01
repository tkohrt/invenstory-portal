-- 0107 A longer statement timeout for the portal's own server calls
-- (patch B1, 1 December 2026).
--
-- PostgREST runs every request under an 8-second statement timeout (the
-- authenticator role's setting). The RFP candidate pull reads every open
-- notice's description and takes 3 to 6 seconds, so it timed out on a busy
-- moment. Only the service role gets more time: browsers and signed-in users
-- (anon, authenticated) keep 8 seconds. The service role is used only by the
-- portal's server and its workers, never by a browser.
--
-- Changes a role setting, no table or row. Safe to run again.
alter role service_role set statement_timeout = '60s';
notify pgrst, 'reload config';
