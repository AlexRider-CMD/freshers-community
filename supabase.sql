create extension if not exists pgcrypto;

create type public.app_role as enum ('member', 'admin');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '' check (char_length(name) <= 80),
  college text not null default '' check (char_length(college) <= 120),
  skills text[] not null default '{}' check (cardinality(skills) <= 20),
  avatar_url text,
  avatar_path text,
  role public.app_role not null default 'member',
  banned boolean not null default false,
  created_at timestamptz not null default now()
);

create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'admin' and not banned
  );
$$;

create function public.is_banned(user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select banned from public.profiles where id = user_id), false);
$$;

create function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, name)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      split_part(coalesce(new.email, ''), '@', 1)
    )
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

create function public.protect_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() = old.id and not (select public.is_admin())
    and (new.role is distinct from old.role or new.banned is distinct from old.banned) then
    raise exception 'Members cannot change their role or moderation status';
  end if;
  return new;
end;
$$;

create trigger protect_profile_privileges
  before update on public.profiles
  for each row execute function public.protect_profile_privileges();

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 3000),
  link_url text check (link_url is null or (char_length(link_url) <= 2048 and link_url ~* '^https?://')),
  image_url text,
  image_path text,
  created_at timestamptz not null default now(),
  constraint posts_have_content check (char_length(trim(body)) > 0 or link_url is not null or image_url is not null)
);

create table public.post_likes (
  post_id uuid not null references public.posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table public.comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);

create table public.group_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);

create table public.admin_messages (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.profiles(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 4000),
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create function public.validate_admin_message_participants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sender_role public.app_role;
  member_role public.app_role;
begin
  select role into sender_role from public.profiles where id = new.sender_id;
  select role into member_role from public.profiles where id = new.member_id;
  if sender_role = 'admin' then
    if member_role <> 'member' then
      raise exception 'Admin messages must be addressed to a member';
    end if;
  elsif new.sender_id <> new.member_id or member_role <> 'member' then
    raise exception 'Members may only message the admin';
  end if;
  return new;
end;
$$;

create trigger validate_admin_message_participants
  before insert or update of member_id, sender_id on public.admin_messages
  for each row execute function public.validate_admin_message_participants();

create function public.protect_admin_message_content()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.member_id is distinct from old.member_id
    or new.sender_id is distinct from old.sender_id
    or new.body is distinct from old.body
    or new.created_at is distinct from old.created_at then
    raise exception 'Conversation messages cannot be edited';
  end if;
  return new;
end;
$$;

create trigger protect_admin_message_content
  before update on public.admin_messages
  for each row execute function public.protect_admin_message_content();

create index posts_created_at_idx on public.posts (created_at desc);
create index comments_post_created_idx on public.comments (post_id, created_at);
create index group_messages_created_at_idx on public.group_messages (created_at);
create index admin_messages_member_created_idx on public.admin_messages (member_id, created_at);
create index admin_messages_unread_idx on public.admin_messages (read_at) where read_at is null;

alter table public.profiles enable row level security;
alter table public.posts enable row level security;
alter table public.post_likes enable row level security;
alter table public.comments enable row level security;
alter table public.group_messages enable row level security;
alter table public.admin_messages enable row level security;

create policy "Profiles are visible to signed-in members"
  on public.profiles for select to authenticated
  using (not (select public.is_banned()) or id = (select auth.uid()) or (select public.is_admin()));
create policy "Members update their own profile"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()) and not (select public.is_banned()))
  with check (id = (select auth.uid()));
create policy "Admins update member moderation state"
  on public.profiles for update to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy "Signed-in members read posts"
  on public.posts for select to authenticated using (not (select public.is_banned()));
create policy "Members create their own posts"
  on public.posts for insert to authenticated with check (author_id = (select auth.uid()) and not (select public.is_banned()));
create policy "Authors and admins delete posts"
  on public.posts for delete to authenticated using (author_id = (select auth.uid()) or (select public.is_admin()));
create policy "Authors update own posts"
  on public.posts for update to authenticated
  using (author_id = (select auth.uid()) and not (select public.is_banned()))
  with check (author_id = (select auth.uid()));

create policy "Signed-in members read likes"
  on public.post_likes for select to authenticated using (not (select public.is_banned()));
create policy "Members like posts as themselves"
  on public.post_likes for insert to authenticated with check (user_id = (select auth.uid()) and not (select public.is_banned()));
create policy "Members remove own likes"
  on public.post_likes for delete to authenticated using (user_id = (select auth.uid()) or (select public.is_admin()));

create policy "Signed-in members read comments"
  on public.comments for select to authenticated using (not (select public.is_banned()));
create policy "Members comment as themselves"
  on public.comments for insert to authenticated with check (author_id = (select auth.uid()) and not (select public.is_banned()));
create policy "Authors and admins delete comments"
  on public.comments for delete to authenticated using (author_id = (select auth.uid()) or (select public.is_admin()));

create policy "Signed-in members read group chat"
  on public.group_messages for select to authenticated using (not (select public.is_banned()));
create policy "Members send group messages"
  on public.group_messages for insert to authenticated with check (sender_id = (select auth.uid()) and not (select public.is_banned()));
create policy "Authors and admins delete group messages"
  on public.group_messages for delete to authenticated using (sender_id = (select auth.uid()) or (select public.is_admin()));

create policy "Members and admins read admin conversations"
  on public.admin_messages for select to authenticated
  using ((member_id = (select auth.uid()) and not (select public.is_banned())) or (select public.is_admin()));
create policy "Members contact the admin"
  on public.admin_messages for insert to authenticated
  with check (sender_id = (select auth.uid()) and member_id = (select auth.uid()) and not (select public.is_banned()));
create policy "Admins reply to members"
  on public.admin_messages for insert to authenticated
  with check (sender_id = (select auth.uid()) and (select public.is_admin()) and member_id <> (select auth.uid()));
create policy "Members and admins mark conversations read"
  on public.admin_messages for update to authenticated
  using ((member_id = (select auth.uid()) and sender_id <> (select auth.uid()) and not (select public.is_banned())) or (select public.is_admin()))
  with check ((member_id = (select auth.uid()) and sender_id <> (select auth.uid()) and not (select public.is_banned())) or (select public.is_admin()));
create policy "Admins delete admin messages"
  on public.admin_messages for delete to authenticated using ((select public.is_admin()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('avatars', 'avatars', true, 102400, array['image/webp', 'image/jpeg']),
  ('post-images', 'post-images', true, 1048576, array['image/webp', 'image/jpeg'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "Public can view community images"
  on storage.objects for select to public using (bucket_id in ('avatars', 'post-images'));
create policy "Members upload their own images"
  on storage.objects for insert to authenticated
  with check (bucket_id in ('avatars', 'post-images') and (storage.foldername(name))[1] = (select auth.uid())::text and not (select public.is_banned()));
create policy "Members replace or update their own images"
  on storage.objects for update to authenticated
  using ((storage.foldername(name))[1] = (select auth.uid())::text and not (select public.is_banned()))
  with check ((storage.foldername(name))[1] = (select auth.uid())::text and not (select public.is_banned()));
create policy "Members delete own images and admins moderate"
  on storage.objects for delete to authenticated
  using ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin()));

alter publication supabase_realtime add table public.group_messages;
alter publication supabase_realtime add table public.admin_messages;
