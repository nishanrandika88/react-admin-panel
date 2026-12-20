-- A returned piece that is printed and in good condition can be kept as a ready-made piece and sold again (next migration).
alter type public.disposition add value if not exists 'resell';
