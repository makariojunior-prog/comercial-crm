import { useCallback, useEffect, useState } from 'react'
import { Webhook, RefreshCw, TriangleAlert, CircleCheck, Check } from 'lucide-react'
import { format, formatDistanceToNowStrict } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { supabase } from '../lib/supabase'

// Integração Fácil 123 por webhook (somente admin): alertas, lista de pendências, "sincronizar venda" e tokens.
// O valor dos tokens NUNCA aparece aqui (ficam nos secrets); só o tipo, o vencimento e o responsável.

type Empresa = 'LUMAR' | 'CANTINA'
interface Alerta { tipo: string; empresa: Empresa; id_venda: number | null; titulo: string; detalhe: string | null }
interface Pendencia {
  id_venda: number; empresa: Empresa; avisos: number; tentativas: number; erro: string | null
  proxima_tentativa: string; reservado_ate: string | null; parada_em: string | null; criado_em: string
}
interface EstadoEmpresa { empresa: Empresa; pausado_ate: string | null; motivo: string | null }
interface Token { empresa: Empresa; tipo: 'api' | 'pessoal'; vence_em: string | null; responsavel: string | null }

const EMPRESAS: Empresa[] = ['LUMAR', 'CANTINA']
const NOME: Record<Empresa, string> = { LUMAR: 'Lumar (2702)', CANTINA: 'Cantina em Casa (2704)' }

const quando = (iso: string) => {
  const d = new Date(iso)
  const rel = formatDistanceToNowStrict(d, { locale: ptBR, addSuffix: true })
  return `${format(d, 'dd/MM HH:mm')} (${rel})`
}
const avisarMenu = () => window.dispatchEvent(new Event('facil123-alertas-changed'))

export default function Facil123Webhook() {
  const [alertas, setAlertas] = useState<Alerta[]>([])
  const [pend, setPend] = useState<Pendencia[]>([])
  const [estado, setEstado] = useState<EstadoEmpresa[]>([])
  const [tokens, setTokens] = useState<Token[]>([])
  const [loading, setLoading] = useState(true)
  const [erroCarga, setErroCarga] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const [syncEmpresa, setSyncEmpresa] = useState<Empresa>('LUMAR')
  const [syncId, setSyncId] = useState('')

  const carregar = useCallback(async () => {
    const [a, p, e, t] = await Promise.all([
      supabase.rpc('facil123_alertas'),
      supabase.from('facil123_pendencias').select('*').order('proxima_tentativa', { ascending: true }).limit(200),
      supabase.from('facil123_empresa_estado').select('empresa, pausado_ate, motivo'),
      supabase.from('facil123_tokens').select('empresa, tipo, vence_em, responsavel'),
    ])
    const falha = a.error ?? p.error ?? e.error ?? t.error
    setErroCarga(falha ? falha.message : null)
    setAlertas((a.data?.itens ?? []) as Alerta[])
    setPend((p.data ?? []) as Pendencia[])
    setEstado((e.data ?? []) as EstadoEmpresa[])
    setTokens(((t.data ?? []) as Token[]).sort((x, y) => x.empresa.localeCompare(y.empresa)))
    setLoading(false)
    avisarMenu()
  }, [])

  useEffect(() => {
    carregar()
    const timer = window.setInterval(carregar, 30_000)
    return () => window.clearInterval(timer)
  }, [carregar])

  async function executar(chave: string, fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) {
    setBusy(chave); setMsg(null)
    const { error } = await fn()
    setBusy(null)
    setMsg(error ? { ok: false, text: 'Erro: ' + error.message } : { ok: true, text: ok })
    if (!error) await carregar()
    return !error
  }

  async function sincronizar() {
    const id = Number(syncId.trim())
    if (!Number.isSafeInteger(id) || id <= 0) return setMsg({ ok: false, text: 'Informe o número (id) da venda no Fácil 123.' })
    const ok = await executar('sync', () => supabase.rpc('facil123_sincronizar_venda', { p_empresa: syncEmpresa, p_id_venda: id }),
      `Venda ${id} (${syncEmpresa}) anotada: o relógio a busca em até 1 minuto.`)
    if (ok) setSyncId('')
  }

  const pausadas = estado.filter(e => e.pausado_ate && new Date(e.pausado_ate) > new Date())

  return (
    <div className="card p-5">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Webhook size={16} className="text-orange-500" />
          <h2 className="font-bold text-slate-700 dark:text-slate-200 text-sm">Fácil 123 — avisos por webhook</h2>
        </div>
        <button onClick={() => { setLoading(true); carregar() }} className="btn-ghost !px-2 !py-1" title="Atualizar">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
        O Fácil 123 avisa que uma venda mudou; o app anota, busca a venda e guarda. O que falhar fica na lista abaixo
        e é retomado a cada minuto, com espera crescente. Enquanto a varredura antiga estiver ligada, ela cobre tudo em paralelo.
      </p>

      {erroCarga && (
        <p className="text-xs font-medium px-3 py-2 mb-3 rounded-lg border bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border-red-200 dark:border-red-800">
          Não foi possível carregar tudo: {erroCarga}
        </p>
      )}

      {/* Alertas */}
      <h3 className="label">Alertas</h3>
      {loading ? (
        <div className="h-12 rounded-xl bg-slate-100 dark:bg-slate-700 animate-pulse mb-4" />
      ) : alertas.length === 0 ? (
        <div className="flex items-center gap-2 text-xs font-medium px-3 py-2 mb-4 rounded-lg border bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border-green-200 dark:border-green-800">
          <CircleCheck size={14} /> Nenhum alerta: nada parado e nenhum token vencendo.
        </div>
      ) : (
        <ul className="space-y-2 mb-4">
          {alertas.map((a, i) => (
            <li key={i} className="flex items-start gap-2 text-xs px-3 py-2 rounded-lg border bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800">
              <TriangleAlert size={14} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold">{a.titulo}</div>
                {a.detalhe && <div className="opacity-80 break-words">{a.detalhe}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Empresas */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        {EMPRESAS.map(emp => {
          const p = pausadas.find(x => x.empresa === emp)
          return (
            <div key={emp} className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">{NOME[emp]}</div>
              {p ? (
                <div className="text-xs text-amber-600 dark:text-amber-400">
                  Pausada até {format(new Date(p.pausado_ate!), 'dd/MM HH:mm')}{p.motivo ? ` — ${p.motivo}` : ''}
                </div>
              ) : (
                <div className="text-xs text-green-600 dark:text-green-400">Consultando normalmente</div>
              )}
            </div>
          )
        })}
      </div>

      {/* Pendências */}
      <h3 className="label">Vendas na lista de pendências ({pend.length})</h3>
      {pend.length === 0 ? (
        <p className="text-xs text-slate-400 mb-4">Nenhuma venda esperando.</p>
      ) : (
        <div className="overflow-x-auto mb-4 rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-700/50 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="text-left px-3 py-2">Venda</th>
                <th className="text-left px-3 py-2">Empresa</th>
                <th className="text-left px-3 py-2">Situação</th>
                <th className="text-left px-3 py-2">Erro</th>
                <th className="text-left px-3 py-2">Próxima tentativa</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {pend.map(p => (
                <tr key={p.id_venda} className="border-t border-slate-100 dark:border-slate-700 align-top">
                  <td className="px-3 py-2 font-mono">{p.id_venda}</td>
                  <td className="px-3 py-2">{p.empresa}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {p.parada_em
                      ? <span className="font-semibold text-red-600 dark:text-red-400">Parada ({p.tentativas} falhas)</span>
                      : p.tentativas > 0 ? `${p.tentativas} falha(s)` : 'Aguardando'}
                  </td>
                  <td className="px-3 py-2 max-w-[260px] break-words text-slate-500 dark:text-slate-400">{p.erro ?? '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{p.parada_em ? '—' : quando(p.proxima_tentativa)}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      className="btn-secondary !px-2 !py-1 text-xs"
                      disabled={busy === `reabrir-${p.id_venda}`}
                      onClick={() => executar(`reabrir-${p.id_venda}`, () => supabase.rpc('facil123_reabrir', { p_id_venda: p.id_venda }),
                        `Venda ${p.id_venda} liberada: o relógio tenta de novo em até 1 minuto.`)}
                    >
                      {p.parada_em ? 'Tentar de novo' : 'Tentar agora'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Sincronizar venda */}
      <h3 className="label">Sincronizar venda</h3>
      <p className="text-xs text-slate-400 mb-2">
        Use quando o supervisor da automação receber o alerta do Fácil 123 de um aviso que o app não confirmou.
      </p>
      <div className="flex flex-wrap gap-2 mb-4">
        <select className="input !w-auto" value={syncEmpresa} onChange={e => setSyncEmpresa(e.target.value as Empresa)}>
          {EMPRESAS.map(emp => <option key={emp} value={emp}>{NOME[emp]}</option>)}
        </select>
        <input
          className="input !w-40 font-mono" inputMode="numeric" placeholder="Id da venda"
          value={syncId} onChange={e => setSyncId(e.target.value.replace(/\D/g, ''))}
          onKeyDown={e => { if (e.key === 'Enter') sincronizar() }}
        />
        <button className="btn-primary" disabled={busy === 'sync' || !syncId} onClick={sincronizar}>
          {busy === 'sync' ? 'Anotando…' : 'Sincronizar venda'}
        </button>
      </div>

      {/* Tokens */}
      <h3 className="label">Tokens do Fácil 123</h3>
      <p className="text-xs text-slate-400 mb-2">
        Aqui fica só o tipo, o vencimento e o responsável (o valor do token fica nos secrets do Supabase).
        Tokens pessoais duram 90 dias e geram alerta 7 dias antes de vencer; "Token de API" não vence.
      </p>
      <div className="space-y-3 mb-2">
        {tokens.map(t => <TokenLinha key={t.empresa} token={t} busy={busy === `token-${t.empresa}`}
          onSalvar={(novo) => executar(`token-${t.empresa}`, () => supabase.rpc('facil123_token_salvar', {
            p_empresa: novo.empresa, p_tipo: novo.tipo, p_vence_em: novo.vence_em, p_responsavel: novo.responsavel,
          }), `Token de ${t.empresa} atualizado.`)} />)}
      </div>

      {msg && (
        <p className={`text-xs font-medium px-3 py-2 mt-3 rounded-lg border ${
          msg.ok
            ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border-green-200 dark:border-green-800'
            : 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border-red-200 dark:border-red-800'
        }`}>
          {msg.text}
        </p>
      )}
    </div>
  )
}

function TokenLinha({ token, busy, onSalvar }: { token: Token; busy: boolean; onSalvar: (t: Token) => void }) {
  const [tipo, setTipo] = useState<Token['tipo']>(token.tipo)
  const [vence, setVence] = useState(token.vence_em ?? '')
  const [resp, setResp] = useState(token.responsavel ?? '')
  useEffect(() => { setTipo(token.tipo); setVence(token.vence_em ?? ''); setResp(token.responsavel ?? '') }, [token])

  const sujo = tipo !== token.tipo || vence !== (token.vence_em ?? '') || resp !== (token.responsavel ?? '')
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3">
      <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 mb-2">{NOME[token.empresa]}</div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
        <div>
          <label className="label">Tipo</label>
          <select className="input" value={tipo} onChange={e => setTipo(e.target.value as Token['tipo'])}>
            <option value="api">Token de API (não vence)</option>
            <option value="pessoal">Token pessoal (90 dias)</option>
          </select>
        </div>
        <div>
          <label className="label">Vence em</label>
          <input className="input" type="date" value={vence} onChange={e => setVence(e.target.value)} />
        </div>
        <div>
          <label className="label">Responsável</label>
          <input className="input" value={resp} onChange={e => setResp(e.target.value)} placeholder="Quem renova" />
        </div>
        <button
          className="btn-primary justify-center disabled:opacity-50"
          disabled={busy || !sujo}
          onClick={() => onSalvar({ empresa: token.empresa, tipo, vence_em: vence || null, responsavel: resp.trim() || null })}
        >
          {busy ? 'Salvando…' : <><Check size={14} /> Salvar</>}
        </button>
      </div>
    </div>
  )
}
