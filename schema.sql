-- Run once in Supabase: SQL Editor > New query > Run
create table if not exists users(id uuid primary key default gen_random_uuid(), name text not null, name_lc text not null unique,
  pass_hash text not null, is_admin boolean not null default false, last_ip text, created_at timestamptz default now());
create table if not exists rooms(code text primary key, name text not null, owner text not null, created_at timestamptz default now());
create table if not exists members(room_code text references rooms(code) on delete cascade, user_name text, primary key(room_code, user_name));
create table if not exists messages(id bigserial primary key, room_code text references rooms(code) on delete cascade, user_name text not null,
  body text not null, deleted boolean not null default false, created_at timestamptz default now());
create index if not exists messages_room_idx on messages(room_code, id desc);
create table if not exists bans(ip text primary key, user_name text, reason text, by text, created_at timestamptz default now());
-- Only the server (service role key) may touch data: RLS on, no policies.
alter table users enable row level security; alter table rooms enable row level security;
alter table members enable row level security; alter table messages enable row level security; alter table bans enable row level security;
