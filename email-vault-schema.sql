begin;

create table public.email_vault_captures (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  capture_id text not null check (capture_id ~ '^[a-zA-Z0-9:-]{1,100}$'),
  revision bigint not null default 1,
  payload jsonb,
  is_deleted boolean not null default false,
  primary key (owner_id, capture_id),
  constraint valid_capture_payload check (
    case when is_deleted then payload is null
         else payload is not null and jsonb_typeof(payload) = 'object'
              and (payload ->> 'id' = capture_id) is true
    end
  )
);

alter table public.email_vault_captures enable row level security;
revoke all on public.email_vault_captures from public, anon, authenticated;
grant select on public.email_vault_captures to authenticated;
grant insert (capture_id, payload, is_deleted) on public.email_vault_captures to authenticated;
grant update (payload, is_deleted) on public.email_vault_captures to authenticated;

create policy read_own_captures on public.email_vault_captures
  for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy insert_own_captures on public.email_vault_captures
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

create policy update_own_captures on public.email_vault_captures
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create function public.email_vault_increment_revision()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  new.revision := old.revision + 1;
  return new;
end;
$function$;

create trigger email_vault_increment_revision
before update on public.email_vault_captures
for each row execute function public.email_vault_increment_revision();

revoke all on function public.email_vault_increment_revision() from public, anon, authenticated;

commit;
