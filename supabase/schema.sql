-- Skema "Today" untuk Supabase (PostgreSQL).
-- Jalankan sekali di Supabase: SQL Editor -> New query -> tempel -> Run.
-- Aman dijalankan ulang.
--
-- Setiap tugas punya pemilik (user_id). Row Level Security (RLS) memastikan
-- setiap pemakai hanya bisa membaca dan mengubah tugasnya sendiri.

create table if not exists public.tasks (
  id         text primary key check (char_length(id) between 1 and 64),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title      text not null default '' check (char_length(title) <= 500),
  note       text not null default '' check (char_length(note) <= 5000),
  status     text not null default 'todo' check (status in ('todo', 'progress', 'done')),
  position   integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tasks_user_status_position_idx
  on public.tasks (user_id, status, position);

-- updated_at otomatis diperbarui setiap kali baris diubah.
create or replace function public.tasks_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists tasks_touch_updated_at on public.tasks;
create trigger tasks_touch_updated_at
  before update on public.tasks
  for each row execute function public.tasks_touch_updated_at();

-- Row Level Security: hanya pemilik yang bisa melihat dan mengubah tugasnya.
alter table public.tasks enable row level security;

drop policy if exists "tasks_select_own" on public.tasks;
drop policy if exists "tasks_insert_own" on public.tasks;
drop policy if exists "tasks_update_own" on public.tasks;
drop policy if exists "tasks_delete_own" on public.tasks;

create policy "tasks_select_own" on public.tasks
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "tasks_insert_own" on public.tasks
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "tasks_update_own" on public.tasks
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "tasks_delete_own" on public.tasks
  for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.tasks from anon;
grant select, insert, update, delete on public.tasks to authenticated;

-- Menyimpan urutan dan kolom setelah kartu digeser, dalam satu permintaan.
-- security invoker: RLS tetap berlaku, jadi hanya tugas milik sendiri yang berubah.
create or replace function public.reorder_tasks(items jsonb)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.tasks as t
     set status = i.status, position = i.position
    from jsonb_to_recordset(items) as i(id text, status text, position integer)
   where t.id = i.id
     and (t.status is distinct from i.status or t.position is distinct from i.position);
$$;

revoke execute on function public.reorder_tasks(jsonb) from public, anon;
grant execute on function public.reorder_tasks(jsonb) to authenticated;
