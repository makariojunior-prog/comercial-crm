import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Lock, Send, UserCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  CX, PRIORIDADES, STATUS, atrasado, atualizarChamado, colaboradoresDaArea, comentarChamado, delegarChamado,
  eventosDoChamado, fmtData, fmtDataHora, mudarStatusChamado, numeroChamado, reabrirChamado, rotuloArea,
  type Chamado, type ChamadoEvento, type PrioridadeChamado,
} from '../../lib/chamados'

interface Props {
  chamado: Chamado
  meuId: string
  /** Administrador da área do chamado (recebe e delega). */
  gestor: boolean
  onFechar: () => void
  onMudou: () => void
}

const BORDA: Record<ChamadoEvento['tipo'], string> = {
  abertura: 'border-sky-400', comentario: 'border-slate-300 dark:border-slate-600', status: 'border-orange-400',
  delegacao: 'border-violet-400', resposta: 'border-emerald-500', triagem: 'border-violet-300',
}

const msg = (e: unknown) => e instanceof Error ? e.message : 'Não foi possível concluir'

export default function ChamadoDetalheModal({ chamado: c, meuId, gestor, onFechar, onMudou }: Props) {
  const responsavel = c.responsavel_id === meuId
  const solicitante = c.aberto_por_id === meuId
  const trata = gestor || responsavel
  const aberto = STATUS[c.status].aberto

  const [eventos, setEventos] = useState<ChamadoEvento[]>([])
  const [equipe, setEquipe] = useState<{ id: string; nome: string; gestor: boolean }[]>([])
  const [delegarPara, setDelegarPara] = useState(c.responsavel_id ?? '')
  const [notaDelegacao, setNotaDelegacao] = useState('')
  const [prioridade, setPrioridade] = useState<PrioridadeChamado>(c.prioridade)
  const [prazo, setPrazo] = useState(c.prazo ?? '')
  const [categoria, setCategoria] = useState(c.categoria ?? '')
  const [resposta, setResposta] = useState('')
  const [resolvendo, setResolvendo] = useState(false)
  const [comentario, setComentario] = useState('')
  const [interno, setInterno] = useState(false)
  const [reabrindo, setReabrindo] = useState(false)
  const [motivo, setMotivo] = useState('')
  const [ocupado, setOcupado] = useState(false)

  const carregar = useCallback(async () => {
    try { setEventos(await eventosDoChamado(c.id)) } catch (e) { toast.error(msg(e)) }
  }, [c.id])
  useEffect(() => { carregar() }, [carregar])
  useEffect(() => {
    if (gestor && aberto) colaboradoresDaArea(c.area).then(setEquipe).catch(e => toast.error(msg(e)))
  }, [gestor, aberto, c.area])

  async function executar(fn: () => Promise<void>, ok: string) {
    setOcupado(true)
    try { await fn(); toast.success(ok); onMudou(); carregar(); return true }
    catch (e) { toast.error(msg(e)); return false }
    finally { setOcupado(false) }
  }

  const delegar = () => executar(() => delegarChamado(c.id, delegarPara || null, notaDelegacao),
    delegarPara ? 'Chamado delegado.' : 'Delegação removida.').then(ok => ok && setNotaDelegacao(''))
  const salvarTriagem = () => executar(() => atualizarChamado(c.id, prioridade, prazo || null, categoria || null), 'Chamado atualizado.')
  const status = (s: Chamado['status'], r?: string) => executar(() => mudarStatusChamado(c.id, s, r), 'Status atualizado.')
    .then(ok => { if (ok) { setResolvendo(false); setResposta('') } })
  const comentar = () => comentario.trim() && executar(() => comentarChamado(c.id, comentario.trim(), interno), 'Comentário registrado.')
    .then(ok => ok && setComentario(''))
  const reabrir = () => executar(() => reabrirChamado(c.id, motivo), 'Chamado reaberto.').then(ok => { if (ok) { setReabrindo(false); setMotivo('') } })

  const triagemMudou = prioridade !== c.prioridade || (prazo || null) !== c.prazo || (categoria || null) !== (c.categoria || null)

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onMouseDown={e => { if (e.target === e.currentTarget) onFechar() }}>
      <div className={`flex max-h-[92vh] w-full flex-col sm:max-w-2xl rounded-t-2xl sm:rounded-2xl border ${CX.line} ${CX.painel} shadow-xl`}>
        {/* Cabeçalho */}
        <div className={`flex items-start justify-between gap-3 border-b ${CX.line} px-5 py-3`}>
          <div className="min-w-0">
            <div className={`text-xs font-semibold ${CX.muted}`}>{numeroChamado(c.numero)} · para {rotuloArea(c.area)}{c.origem_app ? ` · aberto no ${c.origem_app}` : ''}</div>
            <h2 className={`text-base font-bold ${CX.ink}`}>{c.titulo}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
              <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS[c.status].cor}`}>{STATUS[c.status].rotulo}</span>
              <span className={`rounded-full px-2 py-0.5 font-semibold ${PRIORIDADES[c.prioridade].cor}`}>Prioridade {PRIORIDADES[c.prioridade].rotulo.toLowerCase()}</span>
              {atrasado(c) && <span className="flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 font-bold text-red-700 dark:bg-red-900/30 dark:text-red-300"><AlertTriangle size={12} /> Atrasado</span>}
            </div>
          </div>
          <button onClick={onFechar} className={`rounded-lg p-1.5 ${CX.muted} ${CX.hover}`} aria-label="Fechar"><X size={18} /></button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Dados */}
          <div className={`grid grid-cols-2 gap-3 text-sm sm:grid-cols-4`}>
            <Info rotulo="Aberto por" valor={c.aberto_por_nome ?? '—'} extra={fmtDataHora(c.created_at)} />
            <Info rotulo="Prazo" valor={fmtData(c.prazo)} alerta={atrasado(c)} />
            <Info rotulo="Responsável" valor={c.responsavel_nome ?? 'Aguardando delegação'} extra={c.delegado_por_nome ? `por ${c.delegado_por_nome}` : undefined} />
            <Info rotulo="Categoria" valor={c.categoria || '—'} />
          </div>
          {c.descricao && <p className={`whitespace-pre-wrap rounded-lg border ${CX.line} p-3 text-sm ${CX.ink}`}>{c.descricao}</p>}

          {c.resposta && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-900/20">
              <div className="mb-1 text-xs font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                Resposta{c.resolvido_por_nome ? ` de ${c.resolvido_por_nome}` : ''}{c.resolvido_em ? ` · ${fmtData(c.resolvido_em)}` : ''}
              </div>
              <p className="whitespace-pre-wrap text-emerald-900 dark:text-emerald-100">{c.resposta}</p>
            </div>
          )}

          {/* Administrador da área: delegação e triagem */}
          {gestor && aberto && (
            <div className={`space-y-3 rounded-lg border ${CX.line} p-3`}>
              <div className={`flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide ${CX.muted}`}><UserCheck size={14} /> Delegar a um colaborador da área</div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <select className="input sm:flex-1" value={delegarPara} onChange={e => setDelegarPara(e.target.value)}>
                  <option value="">— sem responsável —</option>
                  {equipe.map(u => <option key={u.id} value={u.id}>{u.nome}{u.gestor ? ' (admin)' : ''}</option>)}
                </select>
                <input className="input sm:flex-1" placeholder="Orientação (opcional, interna)" value={notaDelegacao} onChange={e => setNotaDelegacao(e.target.value)} />
                <button className="btn-primary justify-center" disabled={ocupado || (delegarPara || null) === c.responsavel_id} onClick={delegar}>Delegar</button>
              </div>
              <p className={`text-xs ${CX.muted}`}>O colaborador só vê os chamados delegados a ele.</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <select className="input" value={prioridade} onChange={e => setPrioridade(e.target.value as PrioridadeChamado)}>
                  {(Object.keys(PRIORIDADES) as PrioridadeChamado[]).map(p => <option key={p} value={p}>Prioridade {PRIORIDADES[p].rotulo.toLowerCase()}</option>)}
                </select>
                <input type="date" className="input" value={prazo} onChange={e => setPrazo(e.target.value)} />
                <input className="input" placeholder="Categoria" value={categoria} onChange={e => setCategoria(e.target.value)} maxLength={60} />
                <button className={`${CX.btn2} justify-center`} disabled={ocupado || !triagemMudou} onClick={salvarTriagem}>Salvar</button>
              </div>
            </div>
          )}

          {/* Quem trata: andamento e resolução */}
          {trata && aberto && (
            resolvendo ? (
              <div className="space-y-2 rounded-lg border border-emerald-300 p-3 dark:border-emerald-800">
                <label className="label">Resposta para quem abriu</label>
                <textarea className="input min-h-[90px]" value={resposta} onChange={e => setResposta(e.target.value)} placeholder="O que foi feito / a solução" autoFocus />
                <div className="flex justify-end gap-2">
                  <button className={CX.btn2} onClick={() => setResolvendo(false)}>Voltar</button>
                  <button className="btn-primary" disabled={ocupado || resposta.trim().length < 5} onClick={() => status('resolvido', resposta)}>Resolver chamado</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {c.status === 'novo' && <button className={CX.btn2} disabled={ocupado} onClick={() => status('em_andamento')}>Iniciar atendimento</button>}
                <button className="btn-primary" disabled={ocupado} onClick={() => setResolvendo(true)}>Resolver…</button>
                {gestor && <button className={CX.btn2} disabled={ocupado} onClick={() => { if (confirm('Cancelar este chamado?')) status('cancelado') }}>Cancelar chamado</button>}
              </div>
            )
          )}

          {/* Quem abriu */}
          {solicitante && !trata && c.status === 'novo' && (
            <button className={CX.btn2} disabled={ocupado} onClick={() => { if (confirm('Cancelar o seu chamado?')) status('cancelado') }}>Cancelar meu chamado</button>
          )}
          {(solicitante || gestor) && c.status === 'resolvido' && (
            reabrindo ? (
              <div className="space-y-2">
                <textarea className="input" value={motivo} onChange={e => setMotivo(e.target.value)} placeholder="Por que a resposta não resolveu?" autoFocus />
                <div className="flex justify-end gap-2">
                  <button className={CX.btn2} onClick={() => setReabrindo(false)}>Voltar</button>
                  <button className="btn-primary" disabled={ocupado || !motivo.trim()} onClick={reabrir}>Reabrir</button>
                </div>
              </div>
            ) : <button className={CX.btn2} onClick={() => setReabrindo(true)}>Não resolveu? Reabrir</button>
          )}

          {/* Linha do tempo */}
          <div>
            <div className={`mb-2 text-xs font-bold uppercase tracking-wide ${CX.muted}`}>Histórico</div>
            <ol className="space-y-2">
              {eventos.map(ev => (
                <li key={ev.id} className={`border-l-2 pl-3 ${BORDA[ev.tipo]}`}>
                  <div className={`flex flex-wrap items-center gap-1.5 text-xs ${CX.muted}`}>
                    <span className="font-semibold">{ev.autor_nome ?? 'Sistema'}</span> · {fmtDataHora(ev.created_at)}
                    {ev.interno && <span className="flex items-center gap-0.5 rounded bg-violet-100 px-1.5 text-[10px] font-bold text-violet-700 dark:bg-violet-900/30 dark:text-violet-300"><Lock size={10} /> interno</span>}
                  </div>
                  {ev.texto && <p className={`whitespace-pre-wrap text-sm ${CX.ink}`}>{ev.texto}</p>}
                </li>
              ))}
            </ol>
          </div>
        </div>

        {/* Comentário */}
        {(trata || solicitante) && c.status !== 'cancelado' && (
          <div className={`border-t ${CX.line} px-5 py-3`}>
            <div className="flex gap-2">
              <input className="input flex-1" placeholder={trata ? 'Comentar / pedir informação' : 'Acrescentar informação'} value={comentario}
                onChange={e => setComentario(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') comentar() }} />
              <button className="btn-primary" disabled={ocupado || !comentario.trim()} onClick={comentar} aria-label="Enviar"><Send size={16} /></button>
            </div>
            {trata && (
              <label className={`mt-1.5 flex items-center gap-1.5 text-xs ${CX.muted}`}>
                <input type="checkbox" checked={interno} onChange={e => setInterno(e.target.checked)} /> Interno (quem abriu não vê)
              </label>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Info({ rotulo, valor, extra, alerta }: { rotulo: string; valor: string; extra?: string; alerta?: boolean }) {
  return (
    <div>
      <div className={`text-[11px] font-semibold uppercase tracking-wide ${CX.muted}`}>{rotulo}</div>
      <div className={`font-semibold ${alerta ? 'text-red-600 dark:text-red-400' : CX.ink}`}>{valor}</div>
      {extra && <div className={`text-xs ${CX.muted}`}>{extra}</div>}
    </div>
  )
}
