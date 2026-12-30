-- Reservierungsbuch auf Supabase.
-- Gäste haben keinen direkten Zugriff auf die Datenbank: Online-Buchungen laufen über den Server (Edge Function „api“).
-- Angemeldete Mitarbeiter sehen nur die Daten ihres eigenen Betriebs.

create table public.tenants (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{1,30}$'),
  name text not null,
  active boolean not null default true,
  tz text not null default 'Europe/Berlin',
  layout jsonb not null,
  cfg jsonb not null,
  phone text not null default '',
  created bigint not null default 0,
  trial boolean not null default false,
  trial_code text
);

create table public.members (
  tenant text not null references public.tenants (slug) on delete cascade,
  uid uuid not null references auth.users (id) on delete cascade,
  email text not null default '',
  role text not null check (role in ('owner', 'staff')),
  device boolean not null default false,
  code boolean not null default false,
  label text not null default '',
  added bigint not null default 0,
  primary key (tenant, uid)
);
create index members_uid on public.members (uid);

-- Reservierungen. doc enthält den ganzen Eintrag wie in der App (t, p, n, ph, em, msg, s, tb, tm, tx, c, a).
create table public.bookings (
  tenant text not null references public.tenants (slug) on delete cascade,
  id text not null check (length(id) between 1 and 80),
  d text not null check (d ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  doc jsonb not null,
  primary key (tenant, id),
  check (jsonb_typeof(doc -> 't') = 'string' and doc ->> 't' ~ '^[0-9]{2}:[0-9]{2}$'),
  check (jsonb_typeof(doc -> 'p') = 'number' and (doc ->> 'p')::numeric between 1 and 500 and (doc ->> 'p')::numeric = floor((doc ->> 'p')::numeric)),
  check (jsonb_typeof(doc -> 'n') = 'string' and length(doc ->> 'n') <= 300),
  check (pg_column_size(doc) < 8000)
);
create index bookings_day on public.bookings (tenant, d);

-- Anfragen für Gruppen und ganze Räume
create table public.requests (
  tenant text not null references public.tenants (slug) on delete cascade,
  id text not null check (length(id) between 1 and 80),
  d text not null check (d ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  doc jsonb not null,
  mailed boolean not null default false, -- Antwort-Mail an den Gast ist verschickt oder vorgemerkt
  primary key (tenant, id),
  check (pg_column_size(doc) < 8000)
);
create index requests_day on public.requests (tenant, d);

-- Nur für den Server
create table public.mail (
  id bigint generated always as identity primary key,
  "to" text not null, tenant text not null, "from" text not null default '', reply_to text not null default '',
  subject text not null, body text not null, state text not null default 'neu', err text not null default '',
  c bigint not null, sent bigint
);
create table public.trials (
  code text primary key, label text not null default '', created bigint not null, used boolean not null default false,
  used_at bigint, tenant text, tenant_name text, email text
);
create table public.ratelimits (id text primary key, n int not null, exp timestamptz not null);

-- Mitgliedschaft prüfen, ohne dass die Regeln der Tabelle members sich selbst aufrufen
create function public.is_member(t text) returns boolean language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.members m where m.tenant = t and m.uid = (select auth.uid())) $$;
create function public.is_owner(t text) returns boolean language sql stable security definer set search_path = ''
  as $$ select exists (select 1 from public.members m where m.tenant = t and m.uid = (select auth.uid()) and m.role = 'owner') $$;
revoke execute on function public.is_member(text), public.is_owner(text) from public, anon;
grant execute on function public.is_member(text), public.is_owner(text) to authenticated, service_role;

alter table public.tenants enable row level security;
alter table public.members enable row level security;
alter table public.bookings enable row level security;
alter table public.requests enable row level security;
alter table public.mail enable row level security;
alter table public.trials enable row level security;
alter table public.ratelimits enable row level security;

-- Rechte: Gäste (anon) bekommen nichts. Angemeldete nur, was die Regeln unten erlauben.
revoke all on public.tenants, public.members, public.bookings, public.requests, public.mail, public.trials, public.ratelimits from anon, authenticated;
grant select on public.tenants, public.members to authenticated;
grant update (cfg, layout) on public.tenants to authenticated; -- Name und Status ändert nur der Betreiber
grant select, insert, update, delete on public.bookings to authenticated;
grant select, update (doc, d), delete on public.requests to authenticated;
grant all on public.tenants, public.members, public.bookings, public.requests, public.mail, public.trials, public.ratelimits to service_role;
grant usage, select on all sequences in schema public to service_role;

create policy tenants_read on public.tenants for select to authenticated using (public.is_member(slug));
create policy tenants_owner on public.tenants for update to authenticated using (public.is_owner(slug)) with check (public.is_owner(slug));

create policy members_read on public.members for select to authenticated using (uid = (select auth.uid()) or public.is_owner(tenant));

create policy bookings_read on public.bookings for select to authenticated using (public.is_member(tenant));
create policy bookings_add on public.bookings for insert to authenticated with check (public.is_member(tenant));
create policy bookings_change on public.bookings for update to authenticated using (public.is_member(tenant)) with check (public.is_member(tenant));
create policy bookings_remove on public.bookings for delete to authenticated using (public.is_member(tenant));

create policy requests_read on public.requests for select to authenticated using (public.is_member(tenant));
create policy requests_change on public.requests for update to authenticated using (public.is_member(tenant)) with check (public.is_member(tenant));
create policy requests_remove on public.requests for delete to authenticated using (public.is_owner(tenant));

-- Live-Abgleich zwischen den Geräten
alter publication supabase_realtime add table public.tenants, public.members, public.bookings, public.requests;

-- ---- Hilfsfunktionen nur für den Server (service_role) ----
-- Reservierungen eines Tages samt Prüfsumme. Mit der Prüfsumme trägt book_if_unchanged nur ein, wenn sich seit dem Lesen nichts geändert hat.
create function public.day_fp(t text, day text) returns text language sql stable set search_path = ''
  as $$ select coalesce(md5(string_agg(b.id || b.doc::text, '|' order by b.id)), '') from public.bookings b where b.tenant = t and b.d = day $$;
create function public.day_bookings(t text, day text) returns jsonb language sql stable set search_path = ''
  as $$ select jsonb_build_object('fp', public.day_fp(t, day), 'rows', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'd', b.d, 'doc', b.doc)) from public.bookings b where b.tenant = t and b.d = day), '[]'::jsonb)) $$;
create function public.book_if_unchanged(t text, day text, fp text, new_id text, new_doc jsonb) returns boolean language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(t || '|' || day, 0));
  if public.day_fp(t, day) is distinct from fp then return false; end if;
  insert into public.bookings (tenant, id, d, doc) values (t, new_id, day, new_doc);
  return true;
end $$;
-- Zählt einen Zugriff und meldet, ob die Grenze schon erreicht war
create function public.rate_hit(key text, lim int, until timestamptz) returns boolean language plpgsql set search_path = '' as $$
declare cur int;
begin
  delete from public.ratelimits where exp < now() - interval '1 day';
  insert into public.ratelimits as r (id, n, exp) values (key, 1, until) on conflict (id) do update set n = r.n + 1 returning r.n into cur;
  return cur <= lim;
end $$;
create function public.uid_by_email(e text) returns uuid language sql stable security definer set search_path = ''
  as $$ select u.id from auth.users u where lower(u.email) = lower(e) limit 1 $$;
create function public.claim_trial(c text, at bigint) returns boolean language plpgsql set search_path = '' as $$
declare hit int;
begin update public.trials set used = true, used_at = at where code = c and not used; get diagnostics hit = row_count; return hit = 1; end $$;
-- Merkt vor, dass die Antwort-Mail zu einer Anfrage verschickt wird. Liefert die Anfrage nur beim ersten Mal.
create function public.claim_request_mail(t text, rid text) returns jsonb language plpgsql set search_path = '' as $$
declare r jsonb;
begin
  update public.requests set mailed = true where tenant = t and id = rid and not mailed and doc ->> 'st' in ('angenommen', 'abgelehnt') returning doc into r;
  return r;
end $$;
revoke execute on function public.day_fp(text, text), public.day_bookings(text, text), public.book_if_unchanged(text, text, text, text, jsonb), public.rate_hit(text, int, timestamptz), public.uid_by_email(text), public.claim_trial(text, bigint), public.claim_request_mail(text, text) from public, anon, authenticated;
grant execute on function public.day_fp(text, text), public.day_bookings(text, text), public.book_if_unchanged(text, text, text, text, jsonb), public.rate_hit(text, int, timestamptz), public.uid_by_email(text), public.claim_trial(text, bigint), public.claim_request_mail(text, text) to service_role;

-- Wird eine Anfrage wieder geöffnet, darf die nächste Antwort erneut eine Mail auslösen
create function public.requests_reopen() returns trigger language plpgsql set search_path = '' as $$
begin if new.doc ->> 'st' = 'offen' then new.mailed := false; end if; return new; end $$;
create trigger requests_reopen before update on public.requests for each row execute function public.requests_reopen();
