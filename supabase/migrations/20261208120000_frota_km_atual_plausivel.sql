-- km_atual só sobia: um erro de digitação (ex.: 251.251 em vez de 25.281) ficava gravado e virava o "Km atual".
-- 1) Gatilho: só sobe o km_atual se o aumento for plausível (até 1.000 km/dia desde a leitura anterior).
-- 2) Limpa leituras de odômetro claramente erradas (dígito a mais/a menos) e recalcula o km_atual.

create or replace function public.frota_odometro_after_trg()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_ant_data date;
  v_dias     integer;
begin
  select max(data) into v_ant_data
    from public.frota_odometro_registros
   where vehicle_id = new.vehicle_id and id <> new.id;
  v_dias := greatest(1, coalesce(new.data - v_ant_data, 30));

  update public.crm_vehicles
     set km_atual = new.km
   where id = new.vehicle_id
     and (km_atual is null
          or (km_atual < new.km and new.km - km_atual <= 1000 * v_dias));
  return new;
end $$;

revoke all on function public.frota_odometro_after_trg() from public, anon, authenticated;

-- Leituras erradas identificadas (placa, km, data) — idempotente.
delete from public.frota_odometro_registros o
using public.crm_vehicles v
where v.id = o.vehicle_id and (v.placa, o.km, o.data) in (
  ('TFA1D68', 251251,  date '2026-11-16'),
  ('TGI8F03', 224834,  date '2026-11-16'),
  ('TGI8F03', 375811,  date '2026-11-17'),
  ('TGI8F03', 2834,    date '2026-12-04'),
  ('PRA8742', 375201,  date '2026-11-16'),
  ('PRA8742', 2249131, date '2026-11-17'),
  ('PRA8742', 225,     date '2026-12-01'),
  ('TFR0B96', 131611,  date '2026-11-17'),
  ('NGR6487', 20176,   date '2026-11-17')
);

-- km_atual = última leitura restante nesses veículos.
update public.crm_vehicles v
   set km_atual = u.km
  from (
    select distinct on (vehicle_id) vehicle_id, km
      from public.frota_odometro_registros
     order by vehicle_id, data desc, created_at desc
  ) u
 where u.vehicle_id = v.id
   and v.placa in ('TFA1D68','TGI8F03','PRA8742','TFR0B96','NGR6487')
   and v.km_atual is distinct from u.km;
