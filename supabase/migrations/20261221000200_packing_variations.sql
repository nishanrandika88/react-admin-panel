-- Packing items that come in sizes (zip lock bags 10x14 / 12x16, courier bags, ...).
--
-- Each size is still its own packing item, so it keeps its own price, stock, low-stock alert, supplier cost and order snapshot.
-- Two new fields describe it: `group_name` (the item, "Zip lock bag") and `variant` (the size, "10 x 14").
-- `name` stays the one full name every other screen reads; it is now built here: "Zip lock bag · 10 x 14", or just the item when there is no size.
-- Older code that only sets `name` keeps working: the item then takes that name.
alter table public.packing_items
  add column group_name text check (group_name is null or char_length(btrim(group_name)) between 1 and 50),
  add column variant    text check (variant is null or char_length(btrim(variant)) between 1 and 25);
-- a backfill, not a change anyone made: keep it out of the audit log
alter table public.packing_items disable trigger packing_items_audit;
update public.packing_items set group_name = name;
alter table public.packing_items enable trigger packing_items_audit;

create function public.packing_items_build_name() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.group_name := nullif(btrim(coalesce(new.group_name, '')), '');
  new.variant    := nullif(btrim(coalesce(new.variant, '')), '');
  if new.group_name is null then
    new.group_name := nullif(btrim(coalesce(new.name, '')), '');        -- older callers set only the name
    new.variant := null;
  end if;
  new.name := case when new.variant is null then new.group_name else new.group_name || ' · ' || new.variant end;
  return new;
end $$;
create trigger packing_items_a_name before insert or update on public.packing_items
  for each row execute function public.packing_items_build_name();
alter table public.packing_items alter column group_name set not null;
revoke all on function public.packing_items_build_name() from public, anon, authenticated;
