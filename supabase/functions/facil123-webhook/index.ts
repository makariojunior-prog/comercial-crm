import "jsr:@supabase/functions-js/edge-runtime.d.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Recebedor do aviso (webhook) do Fácil 123: "a venda X da empresa Y mudou".
//
// Ordem (guia do Fácil 123, etapa 3): confere o segredo → confere o corpo → ANOTA a venda na lista de
// pendências (facil123_pendencias) → responde 200 → só DEPOIS busca a venda (etapa 4, EdgeRuntime.waitUntil).
// Nunca busca na API antes do 200. Nunca altera nada no Fácil 123 (sem loop).
//
// Contrato:
//   POST  header X-Facil123-Webhook-Secret: <segredo>   corpo {"licensee_id": 2702|2704, "invoice_id": <n>}
//   200 anotado · 400 corpo inválido ou empresa desconhecida · 401 segredo errado/ausente
//   405 método · 500/503 falha ao anotar (o Fácil 123 registra a falha e alerta o supervisor da automação)
//
// Segredo: Vault 'facil123_webhook_secret' (RPC crm_facil123_webhook_secret, só service_role). Não entra no
// repositório. verify_jwt=false: o Fácil 123 não manda JWT; a autenticação é só o segredo (sem HMAC, sem IP fixo).
// A empresa vem do licensee_id (2702 = LUMAR, 2704 = CANTINA); nunca se adivinha pelo id da venda.

const EMPRESA_POR_LICENCIADO: Record<number, 'LUMAR' | 'CANTINA'> = { 2702: 'LUMAR', 2704: 'CANTINA' }
const LIMITE_ANOTAR_MS = 2500 // o guia pede resposta em até 3 s, mesmo com erro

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

// Etapa 4 (ainda não ligada): reservar → getInvoice com o token da empresa → guardar via sync_atacado_api →
// concluir/falhar. Por ora a venda só fica anotada; o relógio (etapa 5) e esta busca entram depois.
// deno-lint-ignore no-unused-vars
async function buscarVenda(_idVenda: number, _empresa: 'LUMAR' | 'CANTINA') {
  /* etapa 4 */
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'método não permitido' }, 405)

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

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
  const trabalho = buscarVenda(idVenda, empresa).catch(e => console.error('facil123-webhook: busca', idVenda, (e as Error).message))
  if (rt?.waitUntil) rt.waitUntil(trabalho)

  return json({ ok: true, id_venda: idVenda, empresa })
})
