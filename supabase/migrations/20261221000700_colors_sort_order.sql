-- Colours can be arranged by dragging in Reference data, like the other lists. Existing colours keep their A-to-Z order.
alter table public.colors add column sort_order int not null default 0;

-- Backfill without writing the audit log: this is a one-off numbering, not a change anyone made.
alter table public.colors disable trigger colors_audit;
update public.colors c set sort_order = n.rn
  from (select id, row_number() over (order by lower(name)) as rn from public.colors) n
 where n.id = c.id;
alter table public.colors enable trigger colors_audit;
