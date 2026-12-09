-- producao_processar_vendas: reservas por diff em vez de "delete tudo + insert tudo".
--
-- Motivo: o job producao-baixa-vendas roda a cada 5 min e regravava as ~290 linhas de
-- producao_reservas em toda execução (≈ 570 escritas + WAL), mesmo sem nenhuma mudança.
-- Isso alimentou o alerta de Disk IO do Supabase. Agora só remove o que saiu do alvo e
-- insere/atualiza o que entrou ou mudou (tipicamente 0 a poucas linhas por execução).
--
-- O resto da função é idêntico à versão em produção (movimentos de venda).
-- Idempotente (CREATE OR REPLACE). Mesma assinatura e retorno; grants não mudam.

CREATE OR REPLACE FUNCTION public.producao_processar_vendas()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  cfg public.producao_config;
  v_ini date;
  n_novos int; n_alt int; n_del int; n_res int; n_facil int;
begin
  select * into cfg from public.producao_config;
  v_ini := (now() at time zone 'America/Sao_Paulo')::date - cfg.janela_vendas_dias;
  n_facil := public.producao_sincronizar_facil();

  delete from public.producao_movimentos m
   where m.origem_chave like 'v:%' and m.data >= v_ini
     and not exists (select 1 from public.producao_vendas_alvo_v t where t.chave = m.origem_chave);
  get diagnostics n_del = row_count;

  update public.producao_movimentos m
     set sku_id = t.sku_id, data = t.data, tipo = t.tipo, quantidade = t.quantidade, empresa = t.empresa
    from public.producao_vendas_alvo_v t
   where m.origem_chave = t.chave and t.data >= v_ini
     and (m.sku_id, m.data, m.tipo, m.quantidade) is distinct from (t.sku_id, t.data, t.tipo, t.quantidade);
  get diagnostics n_alt = row_count;

  insert into public.producao_movimentos (sku_id, data, tipo, quantidade, status, origem_chave, id_venda, empresa)
  select t.sku_id, t.data, t.tipo, t.quantidade,
         case when t.tipo = 'devolucao' then 'pendente' else 'efetivo' end, t.chave, t.id_venda, t.empresa
    from public.producao_vendas_alvo_v t
   where t.data >= v_ini
  on conflict (origem_chave) do nothing;
  get diagnostics n_novos = row_count;

  -- orçamentos pendentes (saída) reservam estoque por dias_reserva.
  -- Sincroniza por diff (PK id_venda+linha): remove o que saiu, insere/atualiza o que mudou.
  with alvo as materialized (
    select i.id_venda, i.linha, f.sku_id, i.quantidade,
           (a.emitido_em at time zone 'America/Sao_Paulo')::date as data
      from public.atacado_pedido_itens i
      join public.atacado_pedidos_api a on a.id_venda = i.id_venda
      join public.producao_facil_produtos f on f.empresa = i.empresa and f.product_id = i.product_id
     where f.sku_id is not null and not f.ignorar
       and a.etapa = 'Orçamento' and a.status_erp = 'pending'
       and a.operacao not in ('Devolução de Venda','Outras entradas')
       and a.emitido_em >= now() - make_interval(days => cfg.dias_reserva)
       and not exists (select 1 from public.atacado_pedidos p where p.id_venda = a.id_venda and p.tipo = 'CANCELADO')
  ),
  removidas as (
    delete from public.producao_reservas r
     where not exists (select 1 from alvo t where t.id_venda = r.id_venda and t.linha = r.linha)
    returning 1
  ),
  gravadas as (
    insert into public.producao_reservas as r (id_venda, linha, sku_id, quantidade, data)
    select id_venda, linha, sku_id, quantidade, data from alvo
    on conflict (id_venda, linha) do update
       set sku_id = excluded.sku_id, quantidade = excluded.quantidade, data = excluded.data
     where (r.sku_id, r.quantidade, r.data) is distinct from (excluded.sku_id, excluded.quantidade, excluded.data)
    returning 1
  )
  select (select count(*) from alvo) into n_res;

  return jsonb_build_object('novos', n_novos, 'alterados', n_alt, 'removidos', n_del,
                            'reservas', n_res, 'produtos_facil_novos', n_facil);
end $function$;
