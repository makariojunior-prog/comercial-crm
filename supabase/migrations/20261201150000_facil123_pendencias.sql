-- Fácil 123 por webhook, etapa 2: lista de pendências + trava de versão.
--
-- O Fácil 123 avisa "a venda X da empresa Y mudou". O recebedor anota a venda aqui,
-- responde 200 e só depois busca a venda na API. O que falhar fica na lista e um relógio
-- (pg_cron) tenta de novo com espera crescente. Tudo aditivo: nada do fluxo atual
-- (sync-facil123 incremental) é desligado aqui, exceto o acréscimo da trava de updated_at
-- na sync_atacado_api (uma versão mais velha nunca sobrescreve uma mais nova).
--
--   facil123_pendencias       vendas a buscar (chave: id_venda; o id é único entre as duas empresas)
--   facil123_empresa_estado   pausa por empresa (429 / token inválido): o relógio pula a empresa
--
-- Regras de espera (decisão de 01/12/2026): 2, 4, 8, 16, 32, 60 min, depois 2 h e teto de 4 h;
-- alerta na 5ª falha seguida; para na 10ª (parada_em), sem apagar: aparece na tela com "tentar de novo".

-- ── Pendências ───────────────────────────────────────────────────────────
create table if not exists public.facil123_pendencias (
  id_venda          bigint primary key,
  empresa           text not null check (empresa in ('LUMAR', 'CANTINA')),
  avisos            integer not null default 1,       -- sobe a cada aviso; detecta aviso chegado no meio do processamento
  ultimo_aviso_em   timestamptz not null default now(),
  tentativas        integer not null default 0,
  erro              text,
  proxima_tentativa timestamptz not null default now(),
  reservado_ate     timestamptz,                      -- trava de execução (lease); null = livre
  parada_em         timestamptz,                      -- passou do limite: investigar
  criado_em         timestamptz not null default now()
);
create index if not exists facil123_pendencias_fila_idx
  on public.facil123_pendencias (proxima_tentativa) where parada_em is null;

create table if not exists public.facil123_empresa_estado (
  empresa      text primary key check (empresa in ('LUMAR', 'CANTINA')),
  pausado_ate  timestamptz,
  motivo       text,
  atualizado_em timestamptz not null default now()
);

-- ── Acesso: leitura para membros do Comercial (tela de alertas); escrita só backend ──
alter table public.facil123_pendencias     enable row level security;
alter table public.facil123_empresa_estado enable row level security;

drop policy if exists facil123_pendencias_select     on public.facil123_pendencias;
drop policy if exists facil123_empresa_estado_select on public.facil123_empresa_estado;
create policy facil123_pendencias_select on public.facil123_pendencias
  for select to authenticated using ((select crm_is_member()));
create policy facil123_empresa_estado_select on public.facil123_empresa_estado
  for select to authenticated using ((select crm_is_member()));

revoke all on public.facil123_pendencias, public.facil123_empresa_estado from public, anon, authenticated;
grant select on public.facil123_pendencias, public.facil123_empresa_estado to authenticated;
grant all on public.facil123_pendencias, public.facil123_empresa_estado to service_role;

-- ── Anotar um aviso ──────────────────────────────────────────────────────
-- Repetido não duplica: soma 1 em `avisos` e libera para nova tentativa na hora
-- (um aviso novo é uma alteração nova, mesmo que a venda estivesse parada).
-- A empresa do último aviso vale: um aviso com empresa errada falha com NOT_FOUND
-- e é corrigido pelo aviso certo.
create or replace function public.facil123_anotar(p_empresa text, p_id_venda bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_empresa not in ('LUMAR', 'CANTINA') then
    raise exception 'empresa inválida: %', p_empresa;
  end if;
  if p_id_venda is null or p_id_venda <= 0 then
    raise exception 'id_venda inválido';
  end if;
  insert into public.facil123_pendencias as t (id_venda, empresa)
  values (p_id_venda, p_empresa)
  on conflict (id_venda) do update set
    empresa = excluded.empresa,
    avisos = t.avisos + 1,
    ultimo_aviso_em = now(),
    tentativas = 0,
    erro = null,
    parada_em = null,
    proxima_tentativa = now();
end;
$$;

-- ── Reservar (lease) ─────────────────────────────────────────────────────
-- Duas execuções nunca pegam a mesma venda (for update skip locked + reservado_ate).
-- Pula empresas pausadas. p_id_venda preenchido = reservar só aquela (uso do recebedor).
create or replace function public.facil123_reservar(
  p_limite integer default 20,
  p_id_venda bigint default null,
  p_lease interval default interval '5 minutes')
returns table (id_venda bigint, empresa text, avisos integer)
language sql
security definer
set search_path = public
as $$
  with pega as (
    select p.id_venda
    from public.facil123_pendencias p
    where p.parada_em is null
      and p.proxima_tentativa <= now()
      and (p.reservado_ate is null or p.reservado_ate < now())
      and (p_id_venda is null or p.id_venda = p_id_venda)
      and not exists (
        select 1 from public.facil123_empresa_estado e
        where e.empresa = p.empresa and e.pausado_ate is not null and e.pausado_ate > now())
    order by p.proxima_tentativa
    limit greatest(1, least(coalesce(p_limite, 20), 100))
    for update skip locked
  )
  update public.facil123_pendencias t
     set reservado_ate = now() + p_lease
    from pega
   where t.id_venda = pega.id_venda
  returning t.id_venda, t.empresa, t.avisos;
$$;

-- ── Concluir ─────────────────────────────────────────────────────────────
-- Tira da lista, a não ser que um aviso novo tenha chegado no meio (avisos mudou):
-- nesse caso fica livre para o próximo ciclo. Retorna true se saiu da lista.
create or replace function public.facil123_concluir(p_id_venda bigint, p_avisos integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_del integer;
begin
  delete from public.facil123_pendencias where id_venda = p_id_venda and avisos = p_avisos;
  get diagnostics v_del = row_count;
  if v_del = 0 then
    update public.facil123_pendencias
       set reservado_ate = null, proxima_tentativa = now()
     where id_venda = p_id_venda;
  end if;
  return v_del > 0;
end;
$$;

-- ── Falhar ───────────────────────────────────────────────────────────────
-- p_contar = true : soma tentativa, grava o erro e agenda a próxima com espera crescente;
--                   na 10ª falha seguida marca parada_em (não apaga).
-- p_contar = false: 429 / pausa da empresa: só libera a venda para depois (sem contar falha).
-- Retorna a tentativa atual (para o chamador decidir o alerta na 5ª).
create or replace function public.facil123_falhar(
  p_id_venda bigint, p_erro text, p_contar boolean default true,
  p_depois interval default interval '1 minute')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_t integer;
begin
  if p_contar then
    update public.facil123_pendencias t
       set tentativas = t.tentativas + 1,
           erro = left(p_erro, 500),
           reservado_ate = null,
           proxima_tentativa = now() + make_interval(mins => case t.tentativas + 1
             when 1 then 2 when 2 then 4 when 3 then 8 when 4 then 16
             when 5 then 32 when 6 then 60 when 7 then 120 else 240 end),
           parada_em = case when t.tentativas + 1 >= 10 then now() else null end
     where t.id_venda = p_id_venda
    returning t.tentativas into v_t;
  else
    update public.facil123_pendencias t
       set reservado_ate = null, proxima_tentativa = now() + p_depois
     where t.id_venda = p_id_venda
    returning t.tentativas into v_t;
  end if;
  return coalesce(v_t, 0);
end;
$$;

-- ── Pausa por empresa (429 com Retry-After; 401 / FORBIDDEN / 5xx) ───────
create or replace function public.facil123_empresa_pausar(p_empresa text, p_ate timestamptz, p_motivo text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.facil123_empresa_estado as e (empresa, pausado_ate, motivo, atualizado_em)
  values (p_empresa, p_ate, left(p_motivo, 300), now())
  on conflict (empresa) do update
    set pausado_ate = excluded.pausado_ate, motivo = excluded.motivo, atualizado_em = now();
$$;

-- "Tentar de novo" na tela: reabre uma venda parada.
create or replace function public.facil123_reabrir(p_id_venda bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (select crm_is_member()) then
    raise exception 'sem acesso';
  end if;
  update public.facil123_pendencias
     set tentativas = 0, erro = null, parada_em = null, reservado_ate = null, proxima_tentativa = now()
   where id_venda = p_id_venda;
end;
$$;

-- Funções do backend: só service_role. A tela usa facil123_reabrir (membro do Comercial).
revoke all on function public.facil123_anotar(text, bigint)                        from public, anon, authenticated;
revoke all on function public.facil123_reservar(integer, bigint, interval)         from public, anon, authenticated;
revoke all on function public.facil123_concluir(bigint, integer)                   from public, anon, authenticated;
revoke all on function public.facil123_falhar(bigint, text, boolean, interval)     from public, anon, authenticated;
revoke all on function public.facil123_empresa_pausar(text, timestamptz, text)     from public, anon, authenticated;
revoke all on function public.facil123_reabrir(bigint)                             from public, anon;
grant execute on function public.facil123_anotar(text, bigint)                     to service_role;
grant execute on function public.facil123_reservar(integer, bigint, interval)     to service_role;
grant execute on function public.facil123_concluir(bigint, integer)                to service_role;
grant execute on function public.facil123_falhar(bigint, text, boolean, interval)  to service_role;
grant execute on function public.facil123_empresa_pausar(text, timestamptz, text) to service_role;
grant execute on function public.facil123_reabrir(bigint)                          to authenticated, service_role;

-- ── Trava de versão na gravação das vendas ───────────────────────────────
-- Igual à função em produção (migration 20261105140000_facil123_fonte_api: criado_em,
-- retorno de 'ids', itens trocados só quando atualizacao/valor mudam), com UMA mudança:
-- o UPDATE só vale se a versão que chegou (atualizacao) não for mais velha que a guardada.
-- Idempotente.
create or replace function public.sync_atacado_api(p_empresa text, p_pedidos jsonb, p_itens jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ins int; v_upd int; v_itens int := 0; v_ids bigint[]; v_ids_itens bigint[];
begin
  if p_empresa not in ('LUMAR', 'CANTINA') then
    raise exception 'empresa inválida: %', p_empresa;
  end if;

  with src as (
    select x.*
    from jsonb_to_recordset(p_pedidos) as x(
      id_venda bigint, numero_pedido integer, cliente_id bigint, cliente_nome text,
      valor numeric, status_erp text, etapa text, operacao text,
      emitido_em timestamptz, atualizacao timestamptz, criado_em timestamptz)
    where x.id_venda is not null
  ),
  old as (
    select t.id_venda, t.atualizacao, t.valor
    from public.atacado_pedidos_api t
    where t.id_venda in (select id_venda from src)
  ),
  up as (
    insert into public.atacado_pedidos_api as t
      (id_venda, empresa, numero_pedido, cliente_id, cliente_nome, valor,
       status_erp, etapa, operacao, emitido_em, atualizacao, criado_em, sincronizado_em)
    select s.id_venda, p_empresa, s.numero_pedido, s.cliente_id, s.cliente_nome,
           coalesce(s.valor, 0), s.status_erp, s.etapa, s.operacao, s.emitido_em,
           s.atualizacao, s.criado_em, now()
    from src s
    on conflict (id_venda) do update set
      empresa = excluded.empresa, numero_pedido = excluded.numero_pedido,
      cliente_id = excluded.cliente_id, cliente_nome = excluded.cliente_nome,
      valor = excluded.valor, status_erp = excluded.status_erp, etapa = excluded.etapa,
      operacao = excluded.operacao, emitido_em = excluded.emitido_em,
      atualizacao = excluded.atualizacao, criado_em = coalesce(excluded.criado_em, t.criado_em),
      sincronizado_em = now()
    where (t.empresa, t.numero_pedido, t.cliente_id, t.cliente_nome, t.valor, t.status_erp,
           t.etapa, t.operacao, t.emitido_em, t.atualizacao, t.criado_em)
      is distinct from
          (excluded.empresa, excluded.numero_pedido, excluded.cliente_id, excluded.cliente_nome,
           excluded.valor, excluded.status_erp, excluded.etapa, excluded.operacao,
           excluded.emitido_em, excluded.atualizacao, coalesce(excluded.criado_em, t.criado_em))
      -- trava: versão mais velha nunca sobrescreve a mais nova
      and (t.atualizacao is null or excluded.atualizacao is null
           or excluded.atualizacao >= t.atualizacao)
    returning t.id_venda, (xmax = 0) as inserido
  )
  select count(*) filter (where u.inserido),
         count(*) filter (where not u.inserido),
         coalesce(array_agg(u.id_venda), '{}'),
         coalesce(array_agg(u.id_venda) filter (where u.inserido or exists (
           select 1 from old o join src s on s.id_venda = o.id_venda
           where o.id_venda = u.id_venda
             and (o.atualizacao is distinct from s.atualizacao
               or o.valor is distinct from coalesce(s.valor, 0)))), '{}')
    into v_ins, v_upd, v_ids, v_ids_itens
  from up u;

  if coalesce(array_length(v_ids_itens, 1), 0) > 0 then
    delete from public.atacado_pedido_itens where id_venda = any (v_ids_itens);
    insert into public.atacado_pedido_itens
      (id_venda, linha, empresa, product_id, produto_nome, quantidade, preco_unit, total)
    select i.id_venda, i.linha, p_empresa, i.product_id, i.produto_nome,
           coalesce(i.quantidade, 0), i.preco_unit, i.total
    from jsonb_to_recordset(p_itens) as i(
      id_venda bigint, linha integer, product_id bigint, produto_nome text,
      quantidade numeric, preco_unit numeric, total numeric)
    where i.id_venda = any (v_ids_itens) and i.linha is not null
    on conflict (id_venda, linha) do nothing;
    get diagnostics v_itens = row_count;
  end if;

  return jsonb_build_object('inseridos', v_ins, 'atualizados', v_upd, 'itens', v_itens,
                            'recebidos', jsonb_array_length(p_pedidos), 'ids', to_jsonb(v_ids));
end;
$function$;
revoke all on function public.sync_atacado_api(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.sync_atacado_api(text, jsonb, jsonb) to service_role;
