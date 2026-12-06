-- 0108 RFP tips (Underdogs sprint, patch C, 5 December 2026).
--
-- For Granted's procurement registrations (OpenGov, BidNet Direct Ohio,
-- OhioBuys, Cuyahoga, Cincinnati, Bonfire, B2Gnow, Public Purchase, Summit
-- County, Bid Express, Butler County) send their alerts to rfp@forgranted.com,
-- which forwards a copy to the signals inbox. Patch C reads those alerts, and
-- the RFP pages For Granted watches, into tips filed in the shared RFP index
-- under this one source row. Every client's RFP scan then meets them.
--
-- The nightly fg-rfp-ingest worker still owns every other source; the portal
-- writes rfp_notice rows for this source only.
--
-- Additive and safe to run again: one seed row, and a relabel of senders that
-- are still waiting for approval. No table or column changes.

insert into public.rfp_source (key, kind, name, access_route, license_class) values
  ('fg_signals', 'watchlist', 'For Granted''s registrations and watched RFP pages',
   'Alert emails to rfp@forgranted.com (forwarded to the signals inbox) and RFP pages on the Sources tab, read by the portal (lib/server/rfp-tips.ts)',
   'public_record')
on conflict (key) do nothing;

-- The registration senders whose first mail arrived before patch C were filed
-- as "Aggregator or sector news". They are procurement platforms: put them on
-- the RFP lane ("RFPs and procurement") while they still wait for approval,
-- so approving one sends its alerts to the RFP index, not the grants queue.
-- From now on the inbox labels a sender itself when its mail comes to rfp@.
update public.signal_source
   set category = 'rfp'
 where kind = 'email' and origin = 'inbox' and active = false and category <> 'rfp'
   and (split_part(address, '@', 2) in (
          'opengov.com', 'bidnet.com', 'bidnetdirect.com', 'infor.com', 'cincinnati-oh.gov',
          'gobonfire.com', 'bonfirehub.com', 'revize.com', 'gob2g.com', 'diversitysoftware.com',
          'identity.tylerportico.com', 'munis.summitoh.net', 'infotechexpress.com', 'bidexpress.com',
          'publicpurchase.com', 'ohio.gov')
        or split_part(address, '@', 2) like '%.gob2g.com'
        or split_part(address, '@', 2) like '%.bonfirehub.com');
