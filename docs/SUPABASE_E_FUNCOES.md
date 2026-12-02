# Supabase, Edge Functions e integrações do comercial-crm

Detalhes que saíram do `CLAUDE.md` para ele ficar enxuto. As regras que valem sempre (RLS, GRANT,
`verify_jwt`, `fonte_pedidos`, frota) continuam resumidas lá.

Projeto Supabase `taicaxtjtikdajmhtsxc`, compartilhado com RH, Compras e Portal. Chaves ficam em
secrets do Supabase, nunca no código.

## Edge Functions (`supabase/functions/`)

- Webhooks: `ifood-webhook` (assinatura), `food99-webhook`, `varejo-webhook`, `instagram-webhook`
  (segredo), `digisac-webhook`, `facil123-webhook` (segredo no header; ver "Fácil 123 por webhook").
- Sincronizações: `sync-atacado`, `sync-facil123`, `sync-ifood-status`, `sync-99food-status`,
  `ifood-merchant`.
- `automacao-lumar` (WhatsApp da Lumar): exige usuário do Comercial, exceto `executar` do cron
  05h–07h59.
- Outras: `geocode`, `velotrack-positions`, `generate-recurring-costs`, `auto-process-pending`,
  `process-conversations`, `reprocess-conversations`, `gerar-noticias-comercial`.
- Stubs desativados: `test-get-logs`, `diag-facil123` (podem ser apagados no painel).
- **Função com `verify_jwt=false` tem de checar segredo ou sessão no próprio código.**
- No ar mas fora do repo: `crm-create-user`, `generate-briefing`, `diag-conversations`, `debug-ia`,
  `webhook-erp-atacado`, `vt-positions`.

## Fácil 123 (API GraphQL) alimenta `atacado_pedidos`

Substituiu a planilha do webhook como fonte dos pedidos do atacado (05/11/2026).

- `sync-facil123` (pg_cron `facil123-sync-vendas`, a cada 5 min; `x-cron-secret` do vault
  `facil123_cron_secret`). Tokens nos secrets `FACIL123_TOKEN_LUMAR` e `FACIL123_TOKEN_CANTINA`: um por
  licenciado (Lumar 2702, Cantina 2704), pensados para reuso em Compras e Financeiro.
- Grava as vendas em `atacado_pedidos_api` (staging) e os produtos de cada venda em
  `atacado_pedido_itens` (chave `id_venda` + `linha`; `product_id` é o id do produto no Fácil 123).
- Com `atacado_config.fonte_pedidos = 'api'` chama o `sync-atacado`, que leva ao `atacado_pedidos` só o que
  difere (`atacado_api_pendentes()`, comparado no banco: se uma execução falhar, a seguinte recupera).
  Rollback: gravar `'planilha'` nessa chave. A REG-LUMAR (data de entrega, turno, entregador) segue manual.
- `id_venda` = `Invoice.id`; `numero_pedido` = `Invoice.sequential` (15xxx = Lumar, 30xxx = Cantina).
  `data_emissao` já gravada é preservada; venda nova usa o `created_at` do Fácil 123.
- **Venda cancelada** entra com `tipo='CANCELADO'`: fica registrada, mas fora do faturamento (Revenda,
  Dashboard, Romaneio, Resumo, Comitê, positivação e TV já excluem esse tipo).
- **Orçamentos** (raia "Orçamento" no Fácil 123) continuam contando como pedido (decisão de 05/11/2026),
  **exceto na positivação** (25/11/2026): `crm_positivacao_progresso` ignora a etapa "Orçamento" e as remessas em
  bonificação/doação/brinde, e conta os pedidos do mesmo cliente no mesmo dia como uma única compra.
- A API limita a página a 100 itens (para mais, incrementar `page` até vir vazia) e ignora `start_date` sem
  `end_date`. Introspecção em `ajuda.facil123.com.br` (api-introspeccao).
- **Filtro por data (confirmado pelo suporte do Fácil 123, 05/11/2026):** `filterfields` usa dialeto próprio,
  não o JsonLogic padrão. O campo vai em `{"attr":"invoice.updated_at"}`, o tempo em `{"as_time":["2026-11-01T00:00:00-03:00"]}`
  (sempre com fuso) e a variável GraphQL (`$f: JsonLogic`) é uma **string** com o JSON já serializado; intervalo = `{"and":[{">=":…},{"<":…}]}`.
  O `incremental` do `sync-facil123` usa isso: busca as vendas com `updated_at` nas últimas `horas` (padrão 24)
  e pagina até vir página incompleta (teto de 15 páginas por empresa, com aviso em `erros`). O `backfill` aceita
  `desde`/`ate` para reconciliar um período.
- Estoque NÃO vem do Fácil 123 (separado por licenciado, e a câmara fria é única): será do futuro app de
  Produção, que também será o catálogo de produtos de referência.
- Conferência: `atacado_conferencia_api()` compara a planilha antiga com a API pelo `id_venda`.

## Fácil 123 por webhook (em implantação, branch `feat/facil123-webhook`)

O Fácil 123 avisa `{"licensee_id", "invoice_id"}`; o app anota, responde 200 e só depois busca a venda. A
varredura acima (`sync-facil123`) **segue rodando em paralelo por 7 dias** e só é desligada na virada, que o
Makário decide. Guia do Fácil 123: `guia-integracao-webhook-facil123.md` (fora do repo).

- **Estado (02/12/2026):** etapas 2 a 6 prontas (anota, responde 200, busca/guarda a venda, o relógio retoma o
  que ficou e os alertas aparecem no CRM). Faltam o teste ponta a ponta com o Fácil 123 e o paralelo (etapa 7).
  **A automação do Fácil 123 só liga depois que eles confirmarem**; enquanto isso a varredura antiga cobre tudo.
- **Alertas (só admin):** seção "Fácil 123 — avisos por webhook" em Configurações (`Facil123Webhook.tsx`) e
  bolinha vermelha no item Configurações do menu (RPC `facil123_alertas()`, atualiza a cada 60 s). Alerta quando:
  venda com 5 falhas seguidas (1 falha se for 401 / FORBIDDEN / token ausente); venda parada (10ª falha); empresa
  pausada; pendência atrasada (retentativa vencida há mais de 10 min sem ninguém pegar: relógio parado);
  token **pessoal** a 7 dias ou menos de vencer, vencido ou sem data. A seção lista as pendências com "Tentar de
  novo" (`facil123_reabrir`), tem o botão "Sincronizar venda" (`facil123_sincronizar_venda`, para o alerta que o
  Fácil 123 manda ao supervisor da automação; o relógio busca em até 1 min) e registra tipo, vencimento e
  responsável de cada token (`facil123_tokens`, `facil123_token_salvar`). O **valor** dos tokens nunca fica no
  banco nem na tela. Hoje os tokens são "Token de API" (não vencem): ao trocar pelos pessoais antes da virada,
  mude o tipo para `pessoal` e registre o vencimento (90 dias).
- **Relógio:** pg_cron `facil123-relogio`, a cada 1 min, chama a própria `facil123-webhook` com header
  `x-cron-secret` (Vault `facil123_relogio_secret`, RPC `crm_facil123_relogio_secret`; segredo PRÓPRIO, diferente
  do segredo do aviso). O comando só chama a função quando há venda vencida, livre e de empresa não pausada
  (lista vazia = nenhuma invocação). Lote de até 20, uma a uma, 250 ms de folga, orçamento de 100 s;
  `timeout_milliseconds = 120000` (o padrão do `pg_net` é 5 s). Se uma empresa é pausada no meio do lote, o
  resto dela volta sem contar falha. A resposta HTTP real fica em `net._http_response`
  (`{"ok":true,"lote":n,"resumo":{...}}`); `cron.job_run_details` só mostra que enfileirou.
- **Busca da venda (`processarVenda`, em `facil123-webhook`):** reserva (lease) → `getInvoice` com o token da
  empresa da pendência → `sync_atacado_api` → `facil123_concluir`. `429` (ou `RATE_LIMITED`): pausa a empresa
  pelo `Retry-After` e libera a venda sem contar falha. `401`, `FORBIDDEN`, token ausente e `5xx`: pausa a
  empresa (15 min; 5 min para 5xx) e registra a falha. `NOT_FOUND` e demais erros: falha só da venda, com
  espera crescente. Nota de entrada é só tirada da lista. **Não aciona o `sync-atacado`**: no paralelo quem leva
  `atacado_pedidos_api` → `atacado_pedidos` é a varredura antiga; o relógio passa a acionar na virada (etapa 8).
- `facil123-webhook` (`verify_jwt=false`): `POST` com header `X-Facil123-Webhook-Secret` (comparação em tempo
  constante) e corpo `{"licensee_id": 2702|2704, "invoice_id": n}`. Ordem: segredo (401) → corpo e empresa
  (400; 2702 = LUMAR, 2704 = CANTINA, a empresa nunca é deduzida do id da venda) → `facil123_anotar` com
  limite de 2,5 s (falha = 503) → 200 → `EdgeRuntime.waitUntil` para a busca. URL:
  `https://taicaxtjtikdajmhtsxc.supabase.co/functions/v1/facil123-webhook`.
- **Segredo do aviso:** Vault `facil123_webhook_secret` (lido pela RPC `crm_facil123_webhook_secret`, só
  `service_role`). Nunca no repositório; entregue ao suporte do Fácil 123 por canal privado. É diferente do
  `facil123_cron_secret` (cron). Rotação: `vault.update_secret` e avisar o suporte.
- **Lista de pendências** (`facil123_pendencias`, chave `id_venda`, RLS: só membros leem): `facil123_anotar`
  (repetido soma `avisos`, não duplica), `facil123_reservar` (lease com `skip locked`; pula empresa pausada),
  `facil123_concluir` (se `avisos` mudou no meio, a venda fica para o próximo ciclo), `facil123_falhar`
  (espera 2, 4, 8, 16, 32, 60 min, 2 h, teto 4 h; na 10ª falha marca `parada_em`, sem apagar),
  `facil123_empresa_pausar` (429/401: `facil123_empresa_estado`) e `facil123_reabrir` (botão "tentar de novo").
  Alerta planejado: 5ª falha seguida (1ª para 401/FORBIDDEN).
- `sync_atacado_api` ganhou a **trava de `updated_at`**: versão mais velha nunca sobrescreve a mais nova.
- Nota de entrada (`departure_or_entry = 'entry'`) é descartada, não guardada. Venda cancelada continua
  guardada (`status_erp = 'canceled'`). Nunca alterar a venda no Fácil 123 em resposta a um aviso (loop).
- Tokens: no desenvolvimento e no paralelo, os atuais (Token de API). Antes da virada, tokens pessoais
  somente leitura, 90 dias, de um usuário dedicado em cada empresa; o Makário renova; alerta 7 dias antes.
- Critério de aprovação do paralelo (7 dias): a varredura antiga não insere nem atualiza nenhuma venda, zero
  alertas de venda parada, e teste ponta a ponta (criar, alterar, cancelar) certo nas duas empresas.

## Notícias e IA

`gerar-noticias-comercial` (Gemini, secret `COMERCIAL_GEMINI_API_KEY`; modelo em `COMERCIAL_GEMINI_MODEL`)
roda no pg_cron 8h/13h BRT, `verify_jwt=false` + header `x-cron-secret` (vault `noticias_cron_secret`).
Grava `crm_noticias` (publica só `relevancia >= limiar` de `crm_noticias_config`); curadoria e
`crm_ia_aprendizados` em `/ia`. A barra (`NoticiasTicker`) lê `crm_noticias_feed`; o Financeiro, Compras e RH
usam a mesma RPC e a TV `tv_noticias` (só títulos).

## Comitê

Só admin (UI, RPCs e RLS de `crm_comite_*`). `crm_comite_retrato` alimenta a síntese da ata e o snapshot de
`crm_comite_fechar_semana`.

## Monitoramento de conversas por IA

**Desligado** desde 22/09/2026 (`digisac-webhook` e `reprocess-conversations` retornam cedo).

## Custos de veículo (Logística › Custos)

A partir da data de corte (`fin_frota_config.corte`, 19/10/2026) o gasto de veículo é lançado só no app
Financeiro (categoria de veículo + veículo) e `CustosTab` apenas lê. Até o corte segue lendo `frota_custos`
(histórico, editável); do corte em diante usa a RPC `crm_frota_gastos(de, ate)` (SECURITY DEFINER, lê
`fin_lancamentos`/`fin_lancamento_itens`/`fin_caixa_movimentos` com `vehicle_id`) e `crm_frota_corte()`.
Linhas do Financeiro vêm com a etiqueta "Financeiro", sem editar/excluir; o botão de lançamento some e
"Registrar como feita" só atualiza a manutenção programada. As recorrências de `frota_custos` além do corte
ficam ocultas (o gasto real vem do banco, via Financeiro). **Não crie escrita nova em `frota_custos` para datas
pós-corte.** Detalhes e regras no `CLAUDE.md` do `cantina-financeiro`.

## Delivery

O app só **monitora** o status das lojas (aberto/fechado/pausado); os pedidos entram pelo Cardápio Web —
ver `DELIVERY_MONITORING.md`.

## Segurança do banco (detalhe)

A chave anon é pública (vai no bundle; repo público). Ela não tem acesso às tabelas do app (grants revogados em
`20261016120000_auditoria_fecha_acesso_anonimo.sql`); a TV (`dashboard-tv`) só chama `tv_verify_pin`,
`tv_dashboard_snapshot` e `tv_noticias` (SECURITY DEFINER).

## GRANT explícito em tabelas novas (desde 30/10/2026)

O Supabase deixou de conceder acesso à API de Dados (supabase-js, PostgREST, GraphQL) automaticamente a tabelas
novas em `public`; sem GRANT a API devolve "permission denied". Tabelas anteriores a essa data não mudam. Vale
também para migrations que recriam o schema (projeto novo, branch de preview, `supabase db reset`).

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON public.minha_tabela TO authenticated, service_role;
-- view: GRANT SELECT ON public.minha_view TO authenticated, service_role;
-- só backend: REVOKE ALL ON public.minha_tabela FROM PUBLIC, anon, authenticated;
--             GRANT ALL ON public.minha_tabela TO service_role;
```

- Não conceder nada a `anon`, a menos que a leitura pública seja intencional (a RLS continua sendo a proteção
  de linha).
- Funções: `REVOKE ALL ... FROM PUBLIC` e `GRANT EXECUTE` só a quem precisa.
- Se uma migration antiga foi escrita sem GRANT e o schema for recriado, rode um GRANT em lote nas tabelas
  existentes.
