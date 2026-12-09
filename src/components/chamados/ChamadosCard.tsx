import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle, ChevronRight, LifeBuoy, Plus } from 'lucide-react'
import { APP_AREA, CX, ROTA_CHAMADOS, carregarPainel, rotuloArea, type PainelChamados } from '../../lib/chamados'
import NovoChamadoModal from './NovoChamadoModal'

/**
 * Card do dashboard inicial: chamados que a pessoa trata na área deste app (novos, em andamento, atrasados)
 * e os que ela abriu para outras áreas. Igual em todos os apps do grupo.
 */
export default function ChamadosCard() {
  const navigate = useNavigate()
  const [p, setP] = useState<PainelChamados | null>(null)
  const [falhou, setFalhou] = useState(false)
  const [novo, setNovo] = useState(false)

  const carregar = useCallback(() => {
    carregarPainel().then(r => { setP(r); setFalhou(false) }).catch(() => setFalhou(true))
  }, [])
  useEffect(() => {
    carregar()
    const t = setInterval(carregar, 120_000)
    return () => clearInterval(t)
  }, [carregar])

  if (falhou && !p) return null

  const ir = (q: string) => navigate(`${ROTA_CHAMADOS}?${q}`)
  // Na Produção quem trata usa a tela de chamados dela.
  const irTratar = (visao: string) => APP_AREA === 'producao' ? navigate('/chamados') : ir(`aba=tratar&visao=${visao}`)
  const t = p?.tratar
  const m = p?.meus
  const trata = !!p && (p.gestor || (t && (t.novos + t.andamento) > 0))

  return (
    <div className="card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <button onClick={() => ir('aba=' + (trata ? 'tratar' : 'meus'))} className={`flex items-center gap-2 text-sm font-bold uppercase tracking-wide ${CX.ink}`}>
          <LifeBuoy size={16} /> Chamados <ChevronRight size={14} className={CX.muted} />
        </button>
        <button className={`${CX.btn2} !px-2.5 !py-1 text-xs`} onClick={() => setNovo(true)}><Plus size={14} /> Abrir chamado</button>
      </div>

      {!p ? (
        <div className={`h-16 animate-pulse rounded-lg ${CX.hover}`} />
      ) : (
        <div className="space-y-3">
          {trata && t && (
            <div>
              <div className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wide ${CX.muted}`}>
                {p.gestor ? `Para ${rotuloArea(APP_AREA)}` : 'Delegados a mim'}
                {p.gestor && t.sem_responsavel > 0 && <span className="ml-1.5 normal-case text-amber-600 dark:text-amber-400">· {t.sem_responsavel} sem responsável</span>}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Numero valor={t.novos} rotulo="Novos" onClick={() => irTratar(p.gestor && t.sem_responsavel ? 'sem_responsavel' : 'abertos')} />
                <Numero valor={t.andamento} rotulo="Em andamento" onClick={() => irTratar('abertos')} />
                <Numero valor={t.atrasados} rotulo="Atrasados" alerta onClick={() => irTratar('atrasados')} />
              </div>
            </div>
          )}
          <div>
            <div className={`mb-1.5 text-[11px] font-semibold uppercase tracking-wide ${CX.muted}`}>Abertos por mim</div>
            {m && m.pendentes + m.respondidos_7d > 0 ? (
              <div className="grid grid-cols-3 gap-2">
                <Numero valor={m.pendentes} rotulo="Aguardando" onClick={() => ir('aba=meus&visao=abertos')} />
                <Numero valor={m.atrasados} rotulo="Atrasados" alerta onClick={() => ir('aba=meus&visao=atrasados')} />
                <Numero valor={m.respondidos_7d} rotulo="Respondidos (7 dias)" onClick={() => ir('aba=meus&visao=encerrados')} />
              </div>
            ) : (
              <p className={`text-sm ${CX.muted}`}>Nenhum chamado em aberto. Precisa de algo do RH, Compras, Loja, Produção ou Comercial? Abra um chamado.</p>
            )}
          </div>
        </div>
      )}

      {novo && <NovoChamadoModal onFechar={() => setNovo(false)} onSalvo={carregar} />}
    </div>
  )
}

function Numero({ valor, rotulo, alerta, onClick }: { valor: number; rotulo: string; alerta?: boolean; onClick: () => void }) {
  const vermelho = alerta && valor > 0
  return (
    <button onClick={onClick} className={`rounded-lg border p-2 text-left transition-colors ${vermelho ? 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20' : `${CX.line} ${CX.hover}`}`}>
      <div className={`flex items-center gap-1 text-xl font-bold leading-none ${vermelho ? 'text-red-600 dark:text-red-400' : CX.ink}`}>
        {vermelho && <AlertTriangle size={14} />}{valor}
      </div>
      <div className={`mt-0.5 text-[11px] ${CX.muted}`}>{rotulo}</div>
    </button>
  )
}
