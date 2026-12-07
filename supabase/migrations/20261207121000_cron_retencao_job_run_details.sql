-- pg_cron: retenção do histórico de execuções de 7 dias para 1 dia.
--
-- Motivo: os jobs de 1 minuto (facil123-relogio, compras-wa-leitura) somam ~2.900 execuções/dia
-- e cada uma grava uma linha em cron.job_run_details (e depois a apaga). Com 7 dias de retenção
-- a tabela guarda ~20 mil linhas e o DELETE diário reescreve páginas à toa. 1 dia basta para
-- diagnosticar falhas (o painel do Supabase guarda o histórico de logs por conta própria).
--
-- Idempotente: localiza o job pelo nome; se não existir, não faz nada.
-- Não mexe na frequência dos jobs: espaçar facil123-relogio/compras-wa-leitura é decisão de negócio.

do $$
declare
  v_id bigint;
begin
  select jobid into v_id from cron.job where jobname = 'delete-job-run-details';
  if v_id is not null then
    perform cron.alter_job(
      job_id  => v_id,
      command => $cmd$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '1 day';$cmd$
    );
  end if;
end $$;

-- Limpa o excedente uma vez agora (o job só roda às 12:00 UTC).
delete from cron.job_run_details where end_time < now() - interval '1 day';
