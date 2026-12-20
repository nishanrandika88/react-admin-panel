-- Supplier codes and costs are remembered automatically when a purchase order is placed, so the separate
-- "Supplier items" tab is no longer needed. The saved entries still fill in new purchase order lines.
create or replace function public.place_purchase_order(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.purchase_orders; l public.purchase_lines;
begin
  if not public.is_admin() then raise exception 'Only an administrator can place a purchase order.' using errcode = '42501', hint = 'user'; end if;
  select * into r from public.purchase_orders where id = p_id for update;
  if not found then raise exception 'That purchase order does not exist.' using errcode = 'P0002', hint = 'user'; end if;
  if r.status <> 'draft' then raise exception 'This purchase order is already %.', replace(r.status, '_', ' ') using errcode = '23514', hint = 'user'; end if;
  if not exists (select 1 from public.purchase_lines where purchase_id = p_id) then raise exception 'Add at least one item before placing the order.' using errcode = '23514', hint = 'user'; end if;
  perform public._assert_active('suppliers', r.supplier_id, 'supplier');
  update public.purchase_orders set status = 'ordered', placed_at = now() where id = p_id;
  -- remember what was agreed: update the supplier's saved entry for the item, or add one
  for l in select * from public.purchase_lines where purchase_id = p_id loop
    update public.supplier_items set unit_cost_minor = l.unit_cost_minor, supplier_code = coalesce(l.supplier_code, supplier_code)
     where supplier_id = r.supplier_id and stock_key = l.stock_key and archived_at is null;
    if not found then
      insert into public.supplier_items (supplier_id, kind, variant_id, color_id, gsm_id, fabric_id, size_id, design_id, print_size_id, packing_item_id, supplier_code, unit_cost_minor)
      values (r.supplier_id, l.kind, l.variant_id, l.color_id, l.gsm_id, l.fabric_id, l.size_id, l.design_id, l.print_size_id, l.packing_item_id, l.supplier_code, l.unit_cost_minor);
    end if;
  end loop;
end $$;
