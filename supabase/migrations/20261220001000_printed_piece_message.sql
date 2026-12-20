-- The refusal for a printed piece now mentions keeping it as a ready-made piece.
create or replace function public._return_assert_restock(p_line public.return_lines) returns void
language plpgsql set search_path = '' as $$
begin
  if p_line.printed or p_line.stock_key is null then
    raise exception 'A printed piece cannot go back on the shelf as a blank garment. Keep it as a ready-made piece, hold it or scrap it.' using errcode = '23514', hint = 'user';
  end if;
end $$;
