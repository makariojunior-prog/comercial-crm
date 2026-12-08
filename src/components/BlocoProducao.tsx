import { useCallback, useEffect, useState } from 'react'
import { Factory, Send, X, AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useEscKey } from '../hooks/useEscKey'
import {
  STATUS_PRODUCAO, encaminharParaProducao, numeroChamado, produtosDaProducao, retornoDaOrigem,
  type OrigemChamado, type RetornoProducao,
} from '../lib/producaoChamados'

interface Props {
  origem: OrigemChamado
  origemId: string
  /** Título e detalhes já sugeridos a partir do registro de origem. */
  titulo: string
  descricao: string
  clientId?: string | null
  clienteNome?: string | null
  prioridade?: 'alta' | 'media' | 'baixa'
  /** Só mostra o retorno da Produção (sem botão de encaminhar). */
  somenteLeitura?: boolean
  compacto?: boolean
}

/**
 * Mostra o andamento/devolutiva do chamado da Produção ligado a este registro e, se ainda não houver,
 * oferece "Encaminhar à Produção". O chamado é aberto no app de Produção, onde a responsável trata.
 */
export default function BlocoProducao({ origem, origemId, titulo, descricao, clientId, clienteNome, prioridade = 'media', somenteLeitura, compacto }: Props) {
  const [retorno, setRetorno] = useState<RetornoProducao | null | undefined>(undefined)
  const [aberto, setAberto] = useState(false)

  useEffect(() => {
    let vivo = true
    retornoDaOrigem(origem, origemId).then(r => { if (vivo) setRetorno(r) })
    return () => { vivo = false }
  }, [origem, origemId])

  if (retorno === undefined) return null

  if (retorno) {
    const st = STATUS_PRODUCAO[retorno.status]
    const fechado = ['resolvido', 'nao_procede', 'cancelado'].includes(retorno.status)
    return (
      <div className={`rounded-lg border border-slate-200 dark:border-slate-600 px-3 py-2 text-xs ${compacto ? 'mt-1' : 'mt-2'}`}>
        <div className="flex items-center gap-1.5 flex-wrap">
          <Factory size={12} className="text-orange-500" />
          <span className={`font-bold px-1.5 py-0.5 rounded ${st.cor}`}>{st.rotulo}</span>
          <span className="text-slate-500">{numeroChamado(retorno.numero)}</span>
          {!fechado && retorno.responsavel_nome && <span className="text-slate-500">· com {retorno.responsavel_nome}</span>}
          {!fechado && retorno.prazo && <span className="text-slate-500">· prazo {retorno.prazo.split('-').reverse().join('/')}</span>}
        </div>
        {retorno.devolutiva && fechado && (
          <p className="mt-1 text-slate-700 dark:text-slate-200 whitespace-pre-wrap">
            <strong>Devolutiva{retorno.resolvido_por_nome ? ` (${retorno.resolvido_por_nome})` : ''}:</strong> {retorno.devolutiva}
          </p>
        )}
      </div>
    )
  }

  if (somenteLeitura) return null
  return (
    <>
      <button type="button" onClick={() => setAberto(true)}
        className="text-xs font-semibold text-orange-600 hover:text-orange-700 inline-flex items-center gap-1 mt-1">
        <Factory size={12} /> Encaminhar à Produção
      </button>
      {aberto && (
        <EncaminharModal {...{ origem, origemId, titulo, descricao, clientId, clienteNome, prioridade }}
          onClose={() => setAberto(false)}
          onEnviado={async () => { setAberto(false); setRetorno(await retornoDaOrigem(origem, origemId, true)) }} />
      )}
    </>
  )
}

function EncaminharModal({ origem, origemId, titulo: t0, descricao: d0, clientId, clienteNome, prioridade: p0, onClose, onEnviado }: Omit<Props, 'somenteLeitura' | 'compacto'> & {
  prioridade: 'alta' | 'media' | 'baixa'; onClose: () => void; onEnviado: () => void
}) {
  useEscKey(useCallback(onClose, [onClose]))
  const [titulo, setTitulo] = useState(t0.slice(0, 140))
  const [descricao, setDescricao] = useState(d0)
  const [prioridade, setPrioridade] = useState(p0)
  const [produtos, setProdutos] = useState<{ id: string; nome: string }[]>([])
  const [sel, setSel] = useState<string[]>([])
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  useEffect(() => { produtosDaProducao().then(setProdutos).catch(() => setProdutos([])) }, [])

  async function enviar() {
    if (!titulo.trim()) { setErro('Dê um título curto ao chamado.'); return }
    setEnviando(true); setErro(null)
    try {
      await encaminharParaProducao({ origem, origemId, titulo: titulo.trim(), descricao: descricao.trim(), prioridade, produtos: sel, clientId, clienteNome })
      toast.success('Chamado aberto na Produção. A devolutiva aparece aqui quando for respondido.')
      onEnviado()
    } catch (e) {
      setErro(e instanceof Error ? e.message : 'Não foi possível encaminhar.')
      setEnviando(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white dark:bg-slate-800 w-full max-w-lg rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-700">
          <h2 className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Factory size={17} className="text-orange-500" /> Encaminhar à Produção</h2>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400"><X size={20} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          <p className="text-xs text-slate-500">Vira um chamado no app da Produção. A responsável trata e a devolutiva volta para este registro.</p>
          <div><label className="label">Título *</label><input className="input" value={titulo} maxLength={140} onChange={e => setTitulo(e.target.value)} /></div>
          <div><label className="label">O que aconteceu</label><textarea className="input" rows={4} value={descricao} onChange={e => setDescricao(e.target.value)} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Prioridade</label>
              <select className="input" value={prioridade} onChange={e => setPrioridade(e.target.value as typeof prioridade)}>
                <option value="alta">Alta (resposta em 2 dias)</option><option value="media">Média (5 dias)</option><option value="baixa">Baixa (10 dias)</option>
              </select>
            </div>
            <div>
              <label className="label">Produto (opcional)</label>
              <select className="input" value="" onChange={e => e.target.value && setSel(s => [...s, e.target.value])}>
                <option value="">+ Adicionar produto…</option>
                {produtos.filter(p => !sel.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.nome}</option>)}
              </select>
            </div>
          </div>
          {sel.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {sel.map(id => (
                <span key={id} className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full bg-orange-50 text-orange-700 dark:bg-orange-900/20 dark:text-orange-300">
                  {produtos.find(p => p.id === id)?.nome}
                  <button type="button" onClick={() => setSel(s => s.filter(x => x !== id))}><X size={11} /></button>
                </span>
              ))}
            </div>
          )}
          {erro && <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm text-red-700"><AlertCircle size={15} /> {erro}</div>}
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-slate-100 dark:border-slate-700">
          <button onClick={onClose} className="btn-ghost">Cancelar</button>
          <button onClick={enviar} disabled={enviando} className="btn-primary"><Send size={14} /> {enviando ? 'Enviando…' : 'Encaminhar'}</button>
        </div>
      </div>
    </div>
  )
}
