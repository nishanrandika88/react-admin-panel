-- An order whose delivery failed cannot be marked Completed (it would show Completed with delivery Failed).
create or replace function public.orders_tracks_update() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('app.track_write', true) = 'on' then return new; end if;     -- the track functions manage their own columns

  if new.payment_type <> old.payment_type then
    if old.payment_status not in ('awaiting_verification', 'cod_expected') then
      raise exception 'Payment has already been recorded on this order, so its payment type cannot be changed.' using errcode = '23514', hint = 'user';
    end if;
    new.payment_status := case new.payment_type when 'paid' then 'awaiting_verification' else 'cod_expected' end;
  end if;

  if new.cod_collected_at is distinct from old.cod_collected_at and new.payment_type = 'cod' then
    if old.payment_status = 'cod_remitted' then
      raise exception 'The courier has already paid this COD amount to you, so it cannot be un-collected.' using errcode = '23514', hint = 'user';
    end if;
    new.payment_status := case when new.cod_collected_at is null then 'cod_expected' else 'cod_collected' end;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'dispatched' then
      if new.payment_type = 'paid' and new.payment_status <> 'paid' then
        raise exception 'Verify the bank transfer before dispatching this order.' using errcode = '23514', hint = 'user';
      end if;
      new.delivery_status := 'in_transit'; new.delivered_at := null;
    elsif new.status = 'completed' and new.delivery_status = 'failed' then
      raise exception 'The delivery failed. Try the delivery again, or open a return, before completing this order.' using errcode = '23514', hint = 'user';
    elsif new.status = 'completed' and new.delivery_status = 'in_transit' then
      new.delivery_status := 'delivered'; new.delivered_at := now();
    end if;
  end if;
  return new;
end $$;
