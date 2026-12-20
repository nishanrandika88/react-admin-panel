-- "In progress" was an extra click with no meaning of its own (no stock, payment or price effect).
-- An order can now go New -> Ready once every item is Done, and back from Ready to New to change it.
-- The In progress moves stay allowed so orders already in that state can carry on.
create or replace function public.order_transition_allowed(p_from public.order_status, p_to public.order_status) returns boolean
language sql immutable set search_path = '' as $$
  select (p_from, p_to) in (
    ('new', 'in_progress'), ('new', 'ready'), ('new', 'cancelled'),
    ('in_progress', 'ready'), ('in_progress', 'cancelled'),
    ('ready', 'in_progress'), ('ready', 'new'), ('ready', 'dispatched'), ('ready', 'cancelled'),
    ('dispatched', 'completed'), ('dispatched', 'cancelled'))
$$;
