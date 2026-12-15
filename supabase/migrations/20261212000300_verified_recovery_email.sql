-- Password-reset emails go only to a VERIFIED recovery email: an invited user's address becomes
-- verified (auth.users.email_confirmed_at) when they accept the invite link. Until then no reset is sent.
create or replace function public.resolve_account_email(p_identifier text, p_allow_email boolean default false)
returns text
language sql stable security definer set search_path = '' as $$
  select u.email::text
    from auth.users u
    join public.profiles p on p.id = u.id
   where p.is_active
     and u.email_confirmed_at is not null
     and (p.username::text = lower(btrim(p_identifier))
          or (p_allow_email and lower(u.email::text) = lower(btrim(p_identifier))))
   limit 1
$$;
