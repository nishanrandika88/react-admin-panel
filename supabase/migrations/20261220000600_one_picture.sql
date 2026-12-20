-- An artwork has one picture (the file given to the print supplier), not up to 12.
create or replace function public.product_images_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_n int; v_next int;
begin
  if tg_op = 'INSERT' then
    if split_part(new.storage_path, '/', 1) <> 'design' or split_part(new.storage_path, '/', 2) <> new.design_id::text then
      raise exception 'That file does not belong to this item.' using errcode = '23514', hint = 'user';
    end if;
    select count(*), coalesce(max(sort_order), -1) + 1 into v_n, v_next from public.product_images
     where archived_at is null and design_id = new.design_id;
    if v_n >= 1 then raise exception 'An artwork has one picture. Remove it first to add another.' using errcode = '23514', hint = 'user'; end if;
    new.sort_order := v_next;
    new.is_cover := true;
    new.archived_at := null; new.created_by := auth.uid();
  else
    if new.storage_path <> old.storage_path or new.design_id is distinct from old.design_id
       or new.mime_type <> old.mime_type or new.size_bytes <> old.size_bytes then
      raise exception 'An image''s file and owner cannot change. Upload a new image instead.' using errcode = '23514', hint = 'user';
    end if;
    if new.archived_at is not null then new.is_cover := false; end if;
    if old.archived_at is not null and new.archived_at is null then raise exception 'A removed image cannot be restored. Upload it again.' using errcode = '23514', hint = 'user'; end if;
  end if;
  return new;
end $$;
