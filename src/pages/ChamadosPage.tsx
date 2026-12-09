import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, Inbox, LifeBuoy, Plus, RefreshCw, Search, UserX } from 'lucide-react'
import { toast } from 'sonner'
import { supabase } from '../lib/supabase'
import {
  APP_AREA, CX, PRIORIDADES, STATUS, atrasado, carregarPainel, fmtData, listarChamados, listarMeusProducao,
  numeroChamado, rotuloArea, type Chamado, type ChamadoProducao,
} from '../lib/chamados'
import NovoChamadoModal from '../components/chamados/NovoChamadoModal'
import ChamadoDetalheModal from '../components/chamados/ChamadoDetalheModal'

type Aba = 'tratar' | 'meus'
type Visao = 'abertos' | 'atrasados' | 'sem_responsavel' | 'encerrados' | 'todos'
const PESO = { alta: 0, media: 1, baixa: 2 }

/** Linha comum às duas listas (chamado das áreas ou chamado aberto para a Produção). */
interface Linha {
  id: string; numero: string; area: string; titulo: string; prioridade: Chamado['prioridade']; status: Chamado['status']
  prazo: string | null; responsavel: string | null; pessoa: string | null; criado: string; resolvido_em: string | null
  producao?: ChamadoProducao; chamado?: Chamado
}

export default function ChamadosPage() {
  const [params, setParams] = useSearchParams()
  const [meuId, setMeuId] = useState('')
  const [gestor, setGestor] = useState(false)
  const [gestorDe, setGestorDe] = useState<Record<string, boolean>>({})
  const [chamados, setChamados] = useState<Chamado[]>([])
  const [producao, setProducao] = useState<ChamadoProducao[]>([])
  const [carregando, setCarregando] = useState(true)
  const [busca, setBusca] = useState('')
  const [novo, setNovo] = useState(false)
  const [abertoId, setAbertoId] = useState<string | null>(null)
  const [verProducao, setVerProducao] = useState<ChamadoProducao | null>(null)

  const aba: Aba = APP_AREA === 'producao' ? 'meus' : (params.get('aba') as Aba) || 'tratar'
  const visao: Visao = (params.get('visao') as Visao) || 'abertos'
  const setFiltro = (f: Record<string, string>) => setParams(p => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(f)) n.set(k, v); return n }, { replace: true })

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const [{ data: u }, painel, lista, prod] = await Promise.all([
        supabase.auth.getUser(), carregarPainel(), listarChamados(), listarMeusProducao().catch(() => []),
      ])
      setMeuId(u.user?.id ?? '')
      setGestor(painel.gestor)
      setChamados(lista)
      setProducao(prod)
      // administradora de outras áreas (para tratar o chamado aberto por ela mesma, se for o caso)
      const areas = [...new Set(lista.map(c => c.area))]
      const flags = await Promise.all(areas.map(a => supabase.rpc('chamado_e_gestor', { p_area: a }).then(r => [a, !!r.data] as const)))
      setGestorDe(Object.fromEntries(flags))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível carregar os chamados')
    } finally { setCarregando(false) }
  }, [])
  useEffect(() => { carregar() }, [carregar])

  const paraTratar = useMemo(() => chamados.filter(c => c.area === APP_AREA && (gestor || c.responsavel_id === meuId)), [chamados, gestor, meuId])
  const meus: Linha[] = useMemo(() => [
    ...chamados.filter(c => c.aberto_por_id === meuId).map(paraLinha),
    ...producao.map(p => ({
      id: 'p:' + p.id, numero: numeroChamado(p.numero, 'producao'), area: 'producao', titulo: p.titulo, prioridade: p.prioridade,
      status: p.status, prazo: p.prazo, responsavel: p.responsavel_nome, pessoa: null, criado: p.created_at,
      resolvido_em: p.resolvido_em, producao: p,
    })),
  ], [chamados, producao, meuId])

  const base: Linha[] = aba === 'tratar' ? paraTratar.map(paraLinha) : meus
  const linhas = useMemo(() => base
    .filter(l => {
      const aberto = STATUS[l.status].aberto
      switch (visao) {
        case 'abertos': return aberto
        case 'atrasados': return atrasado(l)
        case 'sem_responsavel': return aberto && !l.responsavel
        case 'encerrados': return !aberto
        default: return true
      }
    })
    .filter(l => !busca.trim() || `${l.numero} ${l.titulo} ${l.pessoa ?? ''} ${l.responsavel ?? ''}`.toLowerCase().includes(busca.trim().toLowerCase()))
    .sort((a, b) => STATUS[a.status].aberto && STATUS[b.status].aberto
      ? Number(atrasado(b)) - Number(atrasado(a)) || PESO[a.prioridade] - PESO[b.prioridade] || (a.prazo ?? '9').localeCompare(b.prazo ?? '9')
      : b.criado.localeCompare(a.criado)),
  [base, visao, busca])

  const abertosTratar = paraTratar.filter(c => STATUS[c.status].aberto)
  const selecionado = abertoId ? chamados.find(c => c.id === abertoId) : null
  const temTratar = APP_AREA !== 'producao' && (gestor || paraTratar.length > 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className={`flex items-center gap-2 text-xl font-bold ${CX.ink}`}><LifeBuoy size={22} /> Chamados</h1>
          <p className={`text-sm ${CX.muted}`}>
            Peça ajuda a qualquer área (Comercial, RH, Compras, Loja, Produção) e acompanhe a resposta.
            {temTratar && ` Os chamados para ${rotuloArea(APP_AREA)} chegam ${gestor ? 'a você e aos demais administradores' : 'aqui quando delegados a você'}.`}
          </p>
        </div>
        <div className="flex gap-2">
          <button className={CX.btn2} onClick={carregar} disabled={carregando}><RefreshCw size={16} className={carregando ? 'animate-spin' : ''} /> Atualizar</button>
          <button className="btn-primary" onClick={() => setNovo(true)}><Plus size={16} /> Novo chamado</button>
        </div>
      </div>

      {APP_AREA === 'producao' && (
        <div className={`rounded-lg border ${CX.line} p-3 text-sm ${CX.muted}`}>
          Os chamados para a Produção são tratados em <Link to="/chamados" className="font-semibold underline">Chamados da Produção</Link>.
          Aqui você abre chamados para as outras áreas e acompanha os que abriu.
        </div>
      )}

      {temTratar && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi icone={<Inbox size={18} />} valor={abertosTratar.filter(c => c.status === 'novo').length} rotulo="Novos" onClick={() => setFiltro({ aba: 'tratar', visao: 'abertos' })} />
          <Kpi icone={<RefreshCw size={18} />} valor={abertosTratar.filter(c => c.status === 'em_andamento').length} rotulo="Em andamento" onClick={() => setFiltro({ aba: 'tratar', visao: 'abertos' })} />
          <Kpi icone={<AlertTriangle size={18} />} valor={abertosTratar.filter(atrasado).length} rotulo="Atrasados" alerta onClick={() => setFiltro({ aba: 'tratar', visao: 'atrasados' })} />
          {gestor
            ? <Kpi icone={<UserX size={18} />} valor={abertosTratar.filter(c => !c.responsavel_id).length} rotulo="Sem responsável" onClick={() => setFiltro({ aba: 'tratar', visao: 'sem_responsavel' })} />
            : <Kpi icone={<CheckCircle2 size={18} />} valor={paraTratar.filter(c => c.status === 'resolvido').length} rotulo="Resolvidos por mim" onClick={() => setFiltro({ aba: 'tratar', visao: 'encerrados' })} />}
        </div>
      )}

      <div className={`card flex flex-wrap items-center gap-2 p-3`}>
        {temTratar && (
          <div className={`flex overflow-hidden rounded-lg border ${CX.line} text-sm`}>
            {([['tratar', gestor ? `Para ${rotuloArea(APP_AREA)}` : 'Delegados a mim'], ['meus', 'Abertos por mim']] as [Aba, string][]).map(([id, r]) => (
              <button key={id} onClick={() => setFiltro({ aba: id })} className={`px-3 py-1.5 font-semibold ${aba === id ? CX.ativo : `${CX.muted} ${CX.hover}`}`}>{r}</button>
            ))}
          </div>
        )}
        <select className="input w-auto py-1.5" value={visao} onChange={e => setFiltro({ visao: e.target.value })}>
          <option value="abertos">Abertos</option>
          <option value="atrasados">Atrasados</option>
          {aba === 'tratar' && gestor && <option value="sem_responsavel">Sem responsável</option>}
          <option value="encerrados">Encerrados</option>
          <option value="todos">Todos</option>
        </select>
        <div className="relative min-w-[200px] flex-1">
          <Search size={15} className={`pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 ${CX.muted}`} />
          <input className="input py-1.5 pl-8" placeholder="Buscar por assunto, pessoa ou número" value={busca} onChange={e => setBusca(e.target.value)} />
        </div>
      </div>

      {carregando && !chamados.length ? (
        <div className={`card p-8 text-center text-sm ${CX.muted}`}>Carregando…</div>
      ) : linhas.length === 0 ? (
        <div className={`card p-8 text-center text-sm ${CX.muted}`}>
          <LifeBuoy size={32} className="mx-auto mb-2 opacity-60" />
          {aba === 'tratar' ? 'Nenhum chamado nesta visão.' : 'Você não tem chamados nesta visão. Use “Novo chamado” para pedir algo a outra área.'}
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={`border-b ${CX.line} text-left text-xs uppercase tracking-wide ${CX.muted}`}>
                <th className="px-3 py-2">Nº</th><th className="px-3 py-2">Assunto</th>
                <th className="px-3 py-2">{aba === 'tratar' ? 'Aberto por' : 'Área'}</th>
                <th className="px-3 py-2">Prioridade</th><th className="px-3 py-2">Prazo</th>
                <th className="px-3 py-2">Responsável</th><th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {linhas.map(l => (
                <tr key={l.id} className={`cursor-pointer border-b ${CX.line} ${CX.hover}`}
                  onClick={() => l.producao ? setVerProducao(l.producao) : setAbertoId(l.id)}>
                  <td className={`whitespace-nowrap px-3 py-2 ${CX.muted}`}>{l.numero}</td>
                  <td className={`max-w-[340px] px-3 py-2 font-semibold ${CX.ink}`}><div className="truncate">{l.titulo}</div></td>
                  <td className={`whitespace-nowrap px-3 py-2 ${CX.ink}`}>{aba === 'tratar' ? l.pessoa : rotuloArea(l.area)}</td>
                  <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${PRIORIDADES[l.prioridade].cor}`}>{PRIORIDADES[l.prioridade].rotulo}</span></td>
                  <td className={`whitespace-nowrap px-3 py-2 ${atrasado(l) ? 'font-bold text-red-600 dark:text-red-400' : CX.ink}`}>
                    {STATUS[l.status].aberto ? fmtData(l.prazo) : fmtData(l.resolvido_em)}
                  </td>
                  <td className={`whitespace-nowrap px-3 py-2 ${l.responsavel ? CX.ink : CX.muted}`}>{l.responsavel ?? '—'}</td>
                  <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[l.status].cor}`}>{STATUS[l.status].rotulo}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {novo && <NovoChamadoModal onFechar={() => setNovo(false)} onSalvo={() => { setFiltro({ aba: 'meus' }); carregar() }} />}
      {selecionado && (
        <ChamadoDetalheModal key={selecionado.updated_at} chamado={selecionado} meuId={meuId}
          gestor={selecionado.area === APP_AREA ? gestor : !!gestorDe[selecionado.area]}
          onFechar={() => setAbertoId(null)} onMudou={carregar} />
      )}
      {verProducao && <ProducaoModal c={verProducao} onFechar={() => setVerProducao(null)} />}
    </div>
  )
}

function paraLinha(c: Chamado): Linha {
  return {
    id: c.id, numero: numeroChamado(c.numero), area: c.area, titulo: c.titulo, prioridade: c.prioridade, status: c.status,
    prazo: c.prazo, responsavel: c.responsavel_nome, pessoa: c.aberto_por_nome, criado: c.created_at, resolvido_em: c.resolvido_em, chamado: c,
  }
}

function Kpi({ icone, valor, rotulo, alerta, onClick }: { icone: ReactNode; valor: number; rotulo: string; alerta?: boolean; onClick?: () => void }) {
  const vermelho = alerta && valor > 0
  return (
    <button onClick={onClick} className={`card flex items-center gap-3 p-3 text-left ${CX.hover}`}>
      <span className={`rounded-lg p-2 ${vermelho ? 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-300' : CX.ativo}`}>{icone}</span>
      <span>
        <span className={`block text-2xl font-bold leading-none ${vermelho ? 'text-red-600 dark:text-red-400' : CX.ink}`}>{valor}</span>
        <span className={`text-xs ${CX.muted}`}>{rotulo}</span>
      </span>
    </button>
  )
}

/** Chamado aberto para a Produção: só leitura (a Produção trata no app dela). */
function ProducaoModal({ c, onFechar }: { c: ChamadoProducao; onFechar: () => void }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onMouseDown={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className={`w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border ${CX.line} ${CX.painel} p-5 shadow-xl space-y-3`}>
        <div className={`text-xs font-semibold ${CX.muted}`}>{numeroChamado(c.numero, 'producao')} · para Produção</div>
        <h2 className={`text-base font-bold ${CX.ink}`}>{c.titulo}</h2>
        <div className="flex flex-wrap gap-1.5 text-xs">
          <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS[c.status].cor}`}>{STATUS[c.status].rotulo}</span>
          <span className={`rounded-full px-2 py-0.5 font-semibold ${PRIORIDADES[c.prioridade].cor}`}>Prioridade {PRIORIDADES[c.prioridade].rotulo.toLowerCase()}</span>
          {atrasado(c) && <span className="rounded-full bg-red-100 px-2 py-0.5 font-bold text-red-700 dark:bg-red-900/30 dark:text-red-300">Atrasado</span>}
        </div>
        <div className={`text-sm ${CX.muted}`}>Prazo {fmtData(c.prazo)} · Responsável {c.responsavel_nome ?? '—'}</div>
        {c.descricao && <p className={`whitespace-pre-wrap text-sm ${CX.ink}`}>{c.descricao}</p>}
        {c.resposta && (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-900/20">
            <div className="mb-1 text-xs font-bold uppercase text-emerald-700 dark:text-emerald-300">Devolutiva{c.resolvido_por_nome ? ` de ${c.resolvido_por_nome}` : ''}</div>
            <p className="whitespace-pre-wrap text-emerald-900 dark:text-emerald-100">{c.resposta}</p>
          </div>
        )}
        <div className="flex justify-end"><button className={CX.btn2} onClick={onFechar}>Fechar</button></div>
      </div>
    </div>
  )
}
