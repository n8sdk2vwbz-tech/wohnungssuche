-- Wohnungssuche: Tabelle + Zugriffsregeln (jede Person sieht nur ihre eigenen Daten)
create table if not exists public.wohnungen (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  data jsonb not null,
  geaendert bigint,
  primary key (user_id, id)
);
alter table public.wohnungen enable row level security;
drop policy if exists "eigene Wohnungen" on public.wohnungen;
create policy "eigene Wohnungen" on public.wohnungen
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Speicher für Exposés (privat, Ordner = eigene Nutzer-ID)
insert into storage.buckets (id, name, public, file_size_limit)
values ('exposes', 'exposes', false, 52428800)
on conflict (id) do nothing;
drop policy if exists "eigene Exposes" on storage.objects;
create policy "eigene Exposes" on storage.objects
  for all to authenticated
  using (bucket_id = 'exposes' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'exposes' and (storage.foldername(name))[1] = auth.uid()::text);

-- Rechte (neue Projekte vergeben sie nicht automatisch)
grant select, insert, update, delete on public.wohnungen to authenticated;
revoke all on public.wohnungen from anon;
