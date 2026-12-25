alter table public.family_members
  alter column user_id drop not null,
  add constraint family_members_first_parent_signed_in
    check (parent = 2 or user_id is not null);
