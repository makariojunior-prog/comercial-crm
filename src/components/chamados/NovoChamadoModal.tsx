import { useState, type FormEvent } from 'react'
import { LifeBuoy, X } from 'lucide-react'
import { toast } from 'sonner'
import { AREAS, CX, PRIORIDADES, abrirChamado, rotuloArea, type AreaChamado, type PrioridadeChamado } from '../../lib/chamados'

interface Props {
  areaInicial?: AreaChamado
  onFechar: () => void
  onSalvo?: () => void
}

/** Abre um chamado para qualquer área do grupo. Para a Produção, vai para o módulo de chamados dela. */
export default function NovoChamadoModal({ areaInicial, onFechar, onSalvo }: Props) {
  const [area, setArea] = useState<AreaChamado | ''>(areaInicial ?? '')
  const [titulo, setTitulo] = useState('')
  const [descricao, setDescricao] = useState('')
  const [prioridade, setPrioridade] = useState<PrioridadeChamado>('media')
  const [salvando, setSalvando] = useState(false)

  async function salvar(e: FormEvent) {
    e.preventDefault()
    if (!area) { toast.error('Escolha a área que vai atender o chamado'); return }
    if (!titulo.trim()) { toast.error('Informe o assunto'); return }
    setSalvando(true)
    try {
      await abrirChamado({ area, titulo: titulo.trim(), descricao: descricao.trim(), prioridade })
      toast.success(`Chamado aberto para ${rotuloArea(area)}. Você acompanha em “Abertos por mim”.`)
      onSalvo?.()
      onFechar()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Não foi possível abrir o chamado')
    } finally { setSalvando(false) }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onMouseDown={e => { if (e.target === e.currentTarget) onFechar() }}>
      <form onSubmit={salvar} className={`w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border ${CX.line} ${CX.painel} shadow-xl`}>
        <div className={`flex items-center justify-between border-b ${CX.line} px-5 py-3`}>
          <h2 className={`flex items-center gap-2 text-base font-bold ${CX.ink}`}><LifeBuoy size={18} /> Novo chamado</h2>
          <button type="button" onClick={onFechar} className={`rounded-lg p-1.5 ${CX.muted} ${CX.hover}`} aria-label="Fechar"><X size={18} /></button>
        </div>
        <div className="space-y-4 px-5 py-4">
          <div>
            <label className="label">Para qual área?</label>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {AREAS.map(a => (
                <button key={a.id} type="button" onClick={() => setArea(a.id)}
                  className={`rounded-lg border px-2 py-2 text-sm font-semibold transition-colors ${area === a.id ? `${CX.ativo} border-transparent` : `${CX.line} ${CX.ink} ${CX.hover}`}`}>
                  {a.rotulo}
                </button>
              ))}
            </div>
            <p className={`mt-1.5 text-xs ${CX.muted}`}>O chamado chega aos administradores da área, que o delegam a quem vai resolver.</p>
          </div>
          <div>
            <label className="label">Assunto</label>
            <input className="input" value={titulo} onChange={e => setTitulo(e.target.value)} maxLength={150} placeholder="Ex.: Holerite de novembro com desconto errado" autoFocus />
          </div>
          <div>
            <label className="label">Descrição</label>
            <textarea className="input min-h-[110px]" value={descricao} onChange={e => setDescricao(e.target.value)} placeholder="O que aconteceu, desde quando, o que você precisa" />
          </div>
          <div>
            <label className="label">Prioridade</label>
            <div className="flex gap-2">
              {(Object.keys(PRIORIDADES) as PrioridadeChamado[]).map(p => (
                <button key={p} type="button" onClick={() => setPrioridade(p)}
                  className={`flex-1 rounded-lg border px-2 py-1.5 text-sm font-semibold ${prioridade === p ? `${PRIORIDADES[p].cor} border-transparent` : `${CX.line} ${CX.muted} ${CX.hover}`}`}>
                  {PRIORIDADES[p].rotulo}
                </button>
              ))}
            </div>
            <p className={`mt-1.5 text-xs ${CX.muted}`}>Prazo de atendimento: alta 2 dias, média 5, baixa 10 (a área pode ajustar).</p>
          </div>
        </div>
        <div className={`flex justify-end gap-2 border-t ${CX.line} px-5 py-3`}>
          <button type="button" className={CX.btn2} onClick={onFechar}>Cancelar</button>
          <button type="submit" className="btn-primary" disabled={salvando}>{salvando ? 'Abrindo…' : 'Abrir chamado'}</button>
        </div>
      </form>
    </div>
  )
}
