-- Fácil 123 por webhook, etapa 6: alertas na tela do CRM (só administrador).
--
--   facil123_tokens                 tipo e vencimento do token de cada empresa (o valor do token NUNCA fica aqui)
--   facil123_alertas()              lista de alertas ativos + total (bolinha do menu e seção em Configurações)
--   facil123_sincronizar_venda()    anota uma venda à mão (botão "sincronizar venda"); o relógio busca em até 1 min
--   facil123_token_salvar()         registra tipo, vencimento e responsável do token
--
-- Alertas: venda com 5 falhas seguidas (1 falha se for 401 / FORBIDDEN / token ausente); venda parada (10ª falha);
-- empresa pausada; pendência atrasada (retentativa vencida há mais de 10 min sem ninguém pegar = relógio parado);
-- token pessoal a 7 dias ou menos de vencer, ou sem data registrada.
-- Hoje os tokens são "Token de API" (não vencem): só o tipo 'pessoal' gera alerta de vencimento.
-- Aditivo: nada do fluxo atual é alterado. Idempotente.

create table if not exists public.facil123_tokens (
  empresa       text primary key check (empresa in ('LUMAR', 'CANTINA')),
  tipo          text not null default 'api' check (tipo in ('api', 'pessoal')),
  vence_em      date,
  responsavel   text,
  atualizado_em timestamptz not null default now()
);
insert into public.facil123_tokens (empresa) values ('LUMAR'), ('CANTINA') on conflict do nothing;

alter table public.facil123_tokens enable row level security;
drop policy if exists facil123_tokens_select on public.facil123_tokens;
create policy facil123_tokens_select on public.facil123_tokens
  for select to authenticated using (coalesce((select crm_get_my_role()), '') = 'admin');
revoke all on public.facil123_tokens from public, anon, authenticated;
grant select on public.facil123_tokens to authenticated;
grant all on public.facil123_tokens to service_role;

-- ── Alertas ──────────────────────────────────────────────────────────────
create or replace function public.facil123_alertas()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare v jsonb;
begin
  if coalesce(public.crm_get_my_role(), '') <> 'admin' then
    return jsonb_build_object('total', 0, 'itens', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(a order by a.ordem, a.empresa, a.id_venda), '[]'::jsonb) into v
  from (
    -- venda parada (10ª falha) ou falhando (5 falhas, ou 1 se o erro vale para a empresa inteira)
    select case when p.parada_em is not null then 1 else 2 end as ordem,
           case when p.parada_em is not null then 'venda_parada' else 'venda_falhando' end as tipo,
           p.empresa, p.id_venda,
           case when p.parada_em is not null
                then 'Venda ' || p.id_venda || ' parada após ' || p.tentativas || ' falhas'
                else 'Venda ' || p.id_venda || ' falhando (' || p.tentativas || ' seguidas)' end as titulo,
           p.erro as detalhe
    from public.facil123_pendencias p
    where p.parada_em is not null
       or p.tentativas >= 5
       or (p.tentativas >= 1 and p.erro ~* '(^HTTP 401|FORBIDDEN|^secret FACIL123_TOKEN)')
    union all
    -- empresa pausada
    select 3, 'empresa_pausada', e.empresa, null::bigint,
           'Empresa ' || e.empresa || ' pausada até ' || to_char(e.pausado_ate at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'),
           e.motivo
    from public.facil123_empresa_estado e
    where e.pausado_ate is not null and e.pausado_ate > now()
    union all
    -- pendência atrasada: retentativa venceu há mais de 10 min e ninguém pegou (relógio parado?)
    select 4, 'pendencia_atrasada', p.empresa, p.id_venda,
           'Venda ' || p.id_venda || ' esperando há mais de 10 min',
           coalesce(p.erro, 'sem erro registrado: o relógio pode estar parado')
    from public.facil123_pendencias p
    where p.parada_em is null
      and not (p.tentativas >= 5 or (p.tentativas >= 1 and p.erro ~* '(^HTTP 401|FORBIDDEN|^secret FACIL123_TOKEN)'))
      and p.proxima_tentativa < now() - interval '10 minutes'
      and (p.reservado_ate is null or p.reservado_ate < now())
      and not exists (select 1 from public.facil123_empresa_estado e
                      where e.empresa = p.empresa and e.pausado_ate is not null and e.pausado_ate > now())
    union all
    -- token pessoal vencendo (7 dias ou menos), vencido ou sem data
    select 5, 'token', t.empresa, null::bigint,
           case when t.vence_em is null then 'Token de ' || t.empresa || ' sem data de vencimento registrada'
                when t.vence_em < current_date then 'Token de ' || t.empresa || ' VENCIDO em ' || to_char(t.vence_em, 'DD/MM/YYYY')
                else 'Token de ' || t.empresa || ' vence em ' || (t.vence_em - current_date) || ' dia(s) (' || to_char(t.vence_em, 'DD/MM/YYYY') || ')' end,
           'Renovar no Fácil 123 (logado como o usuário da integração) e atualizar o token no app'
           || case when t.responsavel is not null then '. Responsável: ' || t.responsavel else '' end
    from public.facil123_tokens t
    where t.tipo = 'pessoal' and (t.vence_em is null or t.vence_em <= current_date + 7)
  ) a;

  return jsonb_build_object('total', jsonb_array_length(v), 'itens', v);
end;
$$;

-- ── Sincronizar uma venda à mão ──────────────────────────────────────────
-- Para o alerta que o Fácil 123 manda ao supervisor da automação quando o app não confirmou um aviso:
-- a venda entra na lista e o relógio a busca em até 1 minuto (com a trava de updated_at).
create or replace function public.facil123_sincronizar_venda(p_empresa text, p_id_venda bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.crm_get_my_role(), '') <> 'admin' then
    raise exception 'sem acesso';
  end if;
  perform public.facil123_anotar(p_empresa, p_id_venda);
end;
$$;

-- ── Registrar o token (tipo, vencimento, responsável) ────────────────────
create or replace function public.facil123_token_salvar(
  p_empresa text, p_tipo text, p_vence_em date, p_responsavel text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(public.crm_get_my_role(), '') <> 'admin' then
    raise exception 'sem acesso';
  end if;
  if p_empresa not in ('LUMAR', 'CANTINA') then raise exception 'empresa inválida'; end if;
  if p_tipo not in ('api', 'pessoal') then raise exception 'tipo inválido'; end if;
  insert into public.facil123_tokens as t (empresa, tipo, vence_em, responsavel, atualizado_em)
  values (p_empresa, p_tipo, p_vence_em, nullif(btrim(p_responsavel), ''), now())
  on conflict (empresa) do update
    set tipo = excluded.tipo, vence_em = excluded.vence_em,
        responsavel = excluded.responsavel, atualizado_em = now();
end;
$$;

revoke all on function public.facil123_alertas()                                    from public, anon;
revoke all on function public.facil123_sincronizar_venda(text, bigint)              from public, anon;
revoke all on function public.facil123_token_salvar(text, text, date, text)         from public, anon;
grant execute on function public.facil123_alertas()                                  to authenticated, service_role;
grant execute on function public.facil123_sincronizar_venda(text, bigint)            to authenticated, service_role;
grant execute on function public.facil123_token_salvar(text, text, date, text)       to authenticated, service_role;
