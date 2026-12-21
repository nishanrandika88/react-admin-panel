-- Create a customer together with their other numbers in one step: all of it is saved, or none of it.
-- (A number that belongs to another customer, a bad number, or more than 5 stops the whole thing with a message that says why.)
-- SECURITY INVOKER: the customer insert runs under the caller's own row-level security; each extra number goes through add_customer_phone.
create function public.create_customer(p_name text, p_phone text, p_email text, p_address text, p_notes text, p_phones jsonb default '[]'::jsonb) returns uuid
language plpgsql set search_path = '' as $$
declare v_id uuid; e jsonb;
begin
  if p_phones is null or jsonb_typeof(p_phones) <> 'array' then raise exception 'The other numbers are not valid.' using errcode = '22023', hint = 'user'; end if;
  insert into public.customers (name, phone, email, address, notes)
  values (btrim(p_name), btrim(p_phone), nullif(btrim(coalesce(p_email, '')), ''), btrim(coalesce(p_address, '')), nullif(btrim(coalesce(p_notes, '')), ''))
  returning id into v_id;
  for e in select value from jsonb_array_elements(p_phones) loop
    perform public.add_customer_phone(v_id, e ->> 'phone', e ->> 'label');
  end loop;
  return v_id;
end $$;
revoke all on function public.create_customer(text, text, text, text, text, jsonb) from public, anon;
grant execute on function public.create_customer(text, text, text, text, text, jsonb) to authenticated, service_role;
