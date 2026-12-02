import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Recebedor do aviso (webhook) do Fácil 123: "a venda X da empresa Y mudou".
//
// Ordem (guia do Fácil 123, etapas 3 e 4): confere o segredo → confere o corpo → ANOTA a venda na lista de
// pendências (facil123_pendencias) → responde 200 → só DEPOIS busca a venda (EdgeRuntime.waitUntil):
// reserva → getInvoice com o token da empresa → guarda (sync_atacado_api, com trava de updated_at) → conclui.
// Nunca busca na API antes do 200. Nunca altera nada no Fácil 123 (sem loop). Se a busca falhar ou for
// interrompida, a venda continua na lista e o relógio (etapa 5) a retoma.
//
// Contrato:
//   POST  header X-Facil123-Webhook-Secret: <segredo>   corpo {"licensee_id": 2702|2704, "invoice_id": <n>}
//   200 anotado · 400 corpo inválido ou empresa desconhecida · 401 segredo errado/ausente
//   405 método · 503 falha ao anotar (o Fácil 123 registra a falha e alerta o supervisor da automação)
//   Relógio (pg_cron, 1 min): POST com header x-cron-secret (segredo PRÓPRIO, Vault 'facil123_relogio_secret')
//   processa um lote de até 20 vendas vencidas da lista.
//
// Segredo: Vault 'facil123_webhook_secret' (RPC crm_facil123_webhook_secret, só service_role). Não entra no
// repositório. verify_jwt=false: o Fácil 123 não manda JWT; a autenticação é só o segredo (sem HMAC, sem IP fixo).
// A empresa vem do licensee_id (2702 = LUMAR, 2704 = CANTINA); nunca se adivinha pelo id da venda.
// Tokens: secrets FACIL123_TOKEN_LUMAR e FACIL123_TOKEN_CANTINA (os mesmos do sync-facil123, até a virada).
//
// Este arquivo NÃO aciona o sync-atacado: durante o paralelo, quem leva atacado_pedidos_api → atacado_pedidos
// é a varredura antiga (a cada 5 min). Quando a varredura for desligada (etapa 8), o relógio passa a acionar.

const API = 'https://app.facil123.com.br/graphql'
const EMPRESA_POR_LICENCIADO: Record<number, Empresa> = { 2702: 'LUMAR', 2704: 'CANTINA' }
const LIMITE_ANOTAR_MS = 2500 // o guia pede resposta em até 3 s, mesmo com erro
const LIMITE_CONSULTA_MS = 20_000
const PAUSA_EMPRESA_MIN = 15 // 401 / FORBIDDEN / token ausente
const PAUSA_5XX_MIN = 5
const PAUSA_429_PADRAO_S = 60
const PAUSA_429_MAX_S = 600

type Empresa = 'LUMAR' | 'CANTINA'
type Cliente = SupabaseClient

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
})

// Comparação em tempo constante: compara os SHA-256 dos dois valores (mesmo tamanho sempre).
async function segredoConfere(recebido: string, esperado: string): Promise<boolean> {
  const enc = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(recebido)),
    crypto.subtle.digest('SHA-256', enc.encode(esperado)),
  ])
  const x = new Uint8Array(a), y = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

const inteiroPositivo = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null

const num = (v: unknown) => (v == null || v === '' ? null : Number(v))

// ── Consulta da venda ────────────────────────────────────────────────────

const CAMPOS_VENDA = `id sequential status total emitted_at updated_at created_at recipient_id departure_or_entry
    recipient { name }
    invoicelane { name }
    operationkind { name }
    invoice_products_attributes { product_id quantity unit_price total product { name } }`
const QUERY_VENDA = `query comercialCrm_getInvoice($id: ID!) { getInvoice(id: $id) { ${CAMPOS_VENDA} } }`

// deno-lint-ignore no-explicit-any
type Venda = any
type Consulta =
  | { tipo: 'ok'; venda: Venda }
  | { tipo: 'limite'; segundos: number }            // 429: pausa a empresa, não conta falha
  | { tipo: 'empresa'; erro: string; pausaMin: number } // 401 / FORBIDDEN / 5xx / token ausente: vale p/ a empresa inteira
  | { tipo: 'falha'; erro: string }                 // NOT_FOUND e demais: falha só desta venda

async function consultarVenda(empresa: Empresa, idVenda: number): Promise<Consulta> {
  const token = Deno.env.get(`FACIL123_TOKEN_${empresa}`)?.trim()
  if (!token) return { tipo: 'empresa', erro: `secret FACIL123_TOKEN_${empresa} ausente`, pausaMin: PAUSA_EMPRESA_MIN }

  let res: Response
  try {
    res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ query: QUERY_VENDA, variables: { id: String(idVenda) } }),
      signal: AbortSignal.timeout(LIMITE_CONSULTA_MS),
    })
  } catch (e) {
    return { tipo: 'falha', erro: `rede: ${(e as Error).message}` }
  }

  if (res.status === 429) {
    const s = Number(res.headers.get('retry-after')) || PAUSA_429_PADRAO_S
    return { tipo: 'limite', segundos: Math.min(PAUSA_429_MAX_S, Math.max(1, s)) }
  }
  if (res.status === 401) return { tipo: 'empresa', erro: 'HTTP 401: token vencido, revogado ou inválido', pausaMin: PAUSA_EMPRESA_MIN }
  if (res.status >= 500) return { tipo: 'empresa', erro: `Fácil 123 HTTP ${res.status}`, pausaMin: PAUSA_5XX_MIN }
  if (!res.ok) return { tipo: 'falha', erro: `Fácil 123 HTTP ${res.status}` }

  // deno-lint-ignore no-explicit-any
  let j: any
  try { j = await res.json() } catch { return { tipo: 'falha', erro: 'resposta do Fácil 123 não é JSON' } }

  if (j.errors?.length) {
    // status 200 não significa sucesso: o código fica em errors[].extensions.code
    // deno-lint-ignore no-explicit-any
    const codigos = j.errors.map((e: any) => e.extensions?.code).filter(Boolean)
    const msg = String(j.errors[0]?.message ?? 'erro').slice(0, 300)
    const txt = `${codigos[0] ?? 'ERRO'}: ${msg}`
    if (codigos.includes('RATE_LIMITED')) return { tipo: 'limite', segundos: PAUSA_429_PADRAO_S }
    if (codigos.includes('FORBIDDEN')) return { tipo: 'empresa', erro: txt, pausaMin: PAUSA_EMPRESA_MIN }
    if (codigos.includes('NOT_FOUND')) return { tipo: 'falha', erro: `${txt} (a venda não existe para o token de ${empresa})` }
    return { tipo: 'falha', erro: txt }
  }
  const venda = j.data?.getInvoice
  if (!venda) return { tipo: 'falha', erro: `NOT_FOUND: getInvoice vazio (a venda não existe para o token de ${empresa})` }
  return { tipo: 'ok', venda }
}

// Mesmo mapeamento do sync-facil123 (para a venda ficar idêntica, venha de onde vier).
function mapVenda(v: Venda) {
  const pedido = {
    id_venda: v.id,
    numero_pedido: v.sequential ?? null,
    cliente_id: v.recipient_id ?? null,
    cliente_nome: v.recipient?.name ?? null,
    valor: num(v.total) ?? 0,
    status_erp: v.status ?? null,
    etapa: v.invoicelane?.name ?? null,
    operacao: v.operationkind?.name ?? null,
    emitido_em: v.emitted_at ?? null,
    atualizacao: v.updated_at ?? null,
    criado_em: v.created_at ?? null,
  }
  // deno-lint-ignore no-explicit-any
  const itens = (v.invoice_products_attributes ?? []).map((p: any, i: number) => ({
    id_venda: v.id,
    linha: i + 1,
    product_id: p.product_id ?? null,
    produto_nome: p.product?.name ?? null,
    quantidade: num(p.quantity) ?? 0,
    preco_unit: num(p.unit_price),
    total: num(p.total),
  }))
  return { pedido, itens }
}

// ── Etapa 4: buscar e guardar uma venda ──────────────────────────────────
// Rodar duas vezes (inclusive ao mesmo tempo) dá o mesmo resultado: a reserva (lease) impede duas
// execuções na mesma venda, e a gravação é idempotente e não sobrescreve versão mais nova.

type Reservada = { id_venda: number; empresa: Empresa; avisos: number }

// Reserva (lease) vendas vencidas da lista: uma específica (aviso) ou um lote (relógio). Vazio = outra execução já
// está com ela, já saiu da lista, ainda não venceu ou a empresa está pausada.
async function reservar(supabase: Cliente, idVenda: number | null, limite: number): Promise<Reservada[]> {
  const { data, error } = await supabase.rpc('facil123_reservar', { p_limite: limite, p_id_venda: idVenda })
  if (error) throw new Error(`reservar: ${error.message}`)
  return (data as Reservada[] | null) ?? []
}

// Processa uma venda JÁ reservada.
async function processarReservada(supabase: Cliente, r: Reservada): Promise<{ resultado: string; detalhe?: unknown }> {
  const idVenda = r.id_venda
  const empresa = r.empresa

  const falhar = async (erro: string, contar = true, depoisS = 60) => {
    await supabase.rpc('facil123_falhar', {
      p_id_venda: idVenda, p_erro: erro, p_contar: contar, p_depois: `${depoisS} seconds`,
    })
  }
  const pausar = (min: number, motivo: string) =>
    supabase.rpc('facil123_empresa_pausar', {
      p_empresa: empresa, p_ate: new Date(Date.now() + min * 60_000).toISOString(), p_motivo: motivo,
    })

  try {
    const c = await consultarVenda(empresa, idVenda)

    if (c.tipo === 'limite') {
      // 429: libera a venda SEM contar falha e para de consultar a empresa até o Retry-After
      await pausar(Math.max(1, Math.ceil(c.segundos / 60)), `429: aguardando ${c.segundos}s`)
      await falhar('429: limite de requisições', false, c.segundos)
      return { resultado: 'limite', detalhe: { segundos: c.segundos } }
    }
    if (c.tipo === 'empresa') {
      await pausar(c.pausaMin, c.erro)
      await falhar(c.erro)
      return { resultado: 'empresa_pausada', detalhe: c.erro }
    }
    if (c.tipo === 'falha') {
      await falhar(c.erro)
      return { resultado: 'falha', detalhe: c.erro }
    }

    const venda = c.venda
    // Nota de entrada não é venda: não guarda, só tira da lista.
    if (venda.departure_or_entry === 'entry') {
      await supabase.rpc('facil123_concluir', { p_id_venda: idVenda, p_avisos: r.avisos })
      return { resultado: 'nota_de_entrada_descartada' }
    }
    if (Number(venda.id) !== idVenda) {
      await falhar(`getInvoice devolveu a venda ${venda.id}, esperada ${idVenda}`)
      return { resultado: 'falha', detalhe: 'id divergente' }
    }

    const { pedido, itens } = mapVenda(venda)
    const { data, error } = await supabase.rpc('sync_atacado_api', { p_empresa: empresa, p_pedidos: [pedido], p_itens: itens })
    if (error) {
      await falhar(`gravar: ${error.message}`)
      return { resultado: 'falha', detalhe: error.message }
    }
    // Sai da lista, a não ser que um aviso novo tenha chegado no meio (aí fica para o próximo ciclo).
    const saiu = await supabase.rpc('facil123_concluir', { p_id_venda: idVenda, p_avisos: r.avisos })
    return {
      resultado: saiu.data === true ? 'guardada' : 'guardada_aviso_novo_no_meio',
      detalhe: { inseridos: data?.inseridos, atualizados: data?.atualizados, itens: data?.itens, status: venda.status },
    }
  } catch (e) {
    // Qualquer exceção inesperada: a venda continua na lista, com falha registrada e espera crescente.
    await falhar(`inesperado: ${(e as Error).message}`).catch(() => {})
    return { resultado: 'falha', detalhe: (e as Error).message }
  }
}

// ── Etapa 5: relógio (retomada das pendências) ──────────────────────────
// Chamado pelo pg_cron a cada 1 min (só quando há venda vencida). Pega até LOTE vendas vencidas e processa uma
// a uma, com folga entre chamadas (limite do Fácil 123: 30 a cada 5 s). Se uma empresa é pausada no meio
// (429 / 401 / 5xx), o resto das vendas dela volta para a lista sem contar falha. Nada fica reservado: o que
// sobrar do orçamento de tempo é liberado.
const LOTE = 20
const ORCAMENTO_MS = 100_000
const FOLGA_MS = 250
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function rodarRelogio(supabase: Cliente) {
  const ini = Date.now()
  const lote = await reservar(supabase, null, LOTE)
  const resumo: Record<string, number> = {}
  const pausadas = new Set<Empresa>()
  for (const r of lote) {
    if (pausadas.has(r.empresa) || Date.now() - ini > ORCAMENTO_MS) {
      await supabase.rpc('facil123_falhar', { p_id_venda: r.id_venda, p_erro: null, p_contar: false, p_depois: '60 seconds' })
      resumo.adiadas = (resumo.adiadas ?? 0) + 1
      continue
    }
    const res = await processarReservada(supabase, r)
    resumo[res.resultado] = (resumo[res.resultado] ?? 0) + 1
    if (res.resultado === 'limite' || res.resultado === 'empresa_pausada') pausadas.add(r.empresa)
    await sleep(FOLGA_MS)
  }
  return { lote: lote.length, resumo, ms: Date.now() - ini }
}

// ── Recebedor ────────────────────────────────────────────────────────────

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'método não permitido' }, 405)

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

  // Relógio: header x-cron-secret com segredo PRÓPRIO (Vault 'facil123_relogio_secret'), diferente do aviso.
  const cron = req.headers.get('x-cron-secret')
  if (cron !== null) {
    const { data: segredoRelogio, error: errRelogio } = await supabase.rpc('crm_facil123_relogio_secret')
    if (errRelogio || typeof segredoRelogio !== 'string' || !segredoRelogio) {
      console.error('facil123-webhook: segredo do relógio indisponível', errRelogio?.message)
      return json({ ok: false, error: 'configuração indisponível' }, 503)
    }
    if (!cron || !(await segredoConfere(cron, segredoRelogio))) return json({ ok: false, error: 'não autorizado' }, 401)
    try {
      const r = await rodarRelogio(supabase)
      console.log('facil123-webhook: relógio', JSON.stringify(r))
      return json({ ok: true, ...r })
    } catch (e) {
      console.error('facil123-webhook: relógio', (e as Error).message)
      return json({ ok: false, error: (e as Error).message }, 500)
    }
  }

  // 1) segredo (401 se errado ou ausente)
  const recebido = req.headers.get('x-facil123-webhook-secret') ?? ''
  const { data: esperado, error: errSegredo } = await supabase.rpc('crm_facil123_webhook_secret')
  if (errSegredo || typeof esperado !== 'string' || !esperado) {
    console.error('facil123-webhook: segredo indisponível', errSegredo?.message)
    return json({ ok: false, error: 'configuração indisponível' }, 503)
  }
  if (!recebido || !(await segredoConfere(recebido, esperado))) {
    return json({ ok: false, error: 'não autorizado' }, 401)
  }

  // 2) corpo (400 se inválido ou empresa desconhecida)
  // deno-lint-ignore no-explicit-any
  let body: any
  try { body = await req.json() } catch { return json({ ok: false, error: 'corpo inválido' }, 400) }
  const licenciado = inteiroPositivo(body?.licensee_id)
  const idVenda = inteiroPositivo(body?.invoice_id)
  const empresa = licenciado ? EMPRESA_POR_LICENCIADO[licenciado] : undefined
  if (!idVenda || !licenciado || !empresa) return json({ ok: false, error: 'licensee_id ou invoice_id inválido' }, 400)

  // 3) anota (com limite de tempo); se não anotar a tempo, erro rápido
  const { error: errAnotar } = await supabase
    .rpc('facil123_anotar', { p_empresa: empresa, p_id_venda: idVenda })
    .abortSignal(AbortSignal.timeout(LIMITE_ANOTAR_MS))
  if (errAnotar) {
    console.error('facil123-webhook: falha ao anotar', idVenda, empresa, errAnotar.message)
    return json({ ok: false, error: 'não foi possível anotar' }, 503)
  }

  // 4) responde 200 e só então busca a venda (a anotação já garante a retomada pelo relógio)
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime
  const trabalho = (async () => {
    const [r] = await reservar(supabase, idVenda, 1)
    return r ? await processarReservada(supabase, r) : { resultado: 'nada_a_fazer' }
  })()
    .then(r => console.log('facil123-webhook:', idVenda, empresa, JSON.stringify(r)))
    .catch(e => console.error('facil123-webhook: busca', idVenda, (e as Error).message))
  if (rt?.waitUntil) rt.waitUntil(trabalho)

  return json({ ok: true, id_venda: idVenda, empresa })
})
