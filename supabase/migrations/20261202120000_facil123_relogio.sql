-- Fácil 123 por webhook, etapa 5: o relógio que retoma a lista de pendências.
--
-- A cada 1 minuto o pg_cron chama a Edge Function facil123-webhook em modo relógio (header x-cron-secret,
-- segredo PRÓPRIO, diferente do segredo do aviso). Ela reserva até 20 vendas vencidas da lista
-- (facil123_pendencias), busca cada uma na API e guarda; o que falhar espera cada vez mais.
--
-- O comando só chama a função quando existe venda vencida, livre e de empresa não pausada: com a lista
-- vazia não há invocação nenhuma. timeout_milliseconds = 120000 (o padrão do pg_net, 5 s, é menor que um lote).
-- A resposta HTTP de verdade fica em net._http_response (cron.job_run_details só mostra que enfileirou).
--
-- Aditivo: não toca no job facil123-sync-vendas (a varredura antiga segue até a virada).
-- O segredo é criado à parte (nunca em migration):
--   select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'facil123_relogio_secret');
create or replace function public.crm_facil123_relogio_secret()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'facil123_relogio_secret' limit 1;
$$;
revoke all on function public.crm_facil123_relogio_secret() from public, anon, authenticated;
grant execute on function public.crm_facil123_relogio_secret() to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'facil123-relogio') then
    perform cron.unschedule('facil123-relogio');
  end if;
  perform cron.schedule('facil123-relogio', '* * * * *', $cron$
    select net.http_post(
      url := 'https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/facil123-webhook',
      headers := jsonb_build_object('Content-Type', 'application/json',
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'facil123_relogio_secret')),
      body := '{"origem":"relogio"}'::jsonb,
      timeout_milliseconds := 120000)
    where exists (
      select 1 from public.facil123_pendencias p
      where p.parada_em is null
        and p.proxima_tentativa <= now()
        and (p.reservado_ate is null or p.reservado_ate < now())
        and not exists (
          select 1 from public.facil123_empresa_estado e
          where e.empresa = p.empresa and e.pausado_ate is not null and e.pausado_ate > now()))
  $cron$);
end $$;
