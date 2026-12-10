import { useCallback, useEffect, useState, type ReactNode } from 'react'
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
    <div className="card px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <button onClick={() => ir('aba=' + (trata ? 'tratar' : 'meus'))} className={`flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide ${CX.ink}`}>
          <LifeBuoy size={14} /> Chamados <ChevronRight size={12} className={CX.muted} />
        </button>
        <button className={`${CX.btn2} !px-2 !py-0.5 text-xs`} onClick={() => setNovo(true)}><Plus size={12} /> Abrir</button>
      </div>

      {!p ? (
        <div className={`mt-2 h-8 animate-pulse rounded-lg ${CX.hover}`} />
      ) : (
        <div className="mt-1.5 space-y-1">
          {trata && t && (
            <Linha titulo={p.gestor ? `Para ${rotuloArea(APP_AREA)}` : 'Delegados a mim'}
              aviso={p.gestor && t.sem_responsavel > 0 ? `${t.sem_responsavel} sem resp.` : undefined}>
              <Numero valor={t.novos} rotulo="novos" onClick={() => irTratar(p.gestor && t.sem_responsavel ? 'sem_responsavel' : 'abertos')} />
              <Numero valor={t.andamento} rotulo="em andamento" onClick={() => irTratar('abertos')} />
              <Numero valor={t.atrasados} rotulo="atrasados" alerta onClick={() => irTratar('atrasados')} />
            </Linha>
          )}
          <Linha titulo="Abertos por mim">
            {m && m.pendentes + m.respondidos_7d > 0 ? (
              <>
                <Numero valor={m.pendentes} rotulo="aguardando" onClick={() => ir('aba=meus&visao=abertos')} />
                <Numero valor={m.atrasados} rotulo="atrasados" alerta onClick={() => ir('aba=meus&visao=atrasados')} />
                <Numero valor={m.respondidos_7d} rotulo="respondidos 7d" onClick={() => ir('aba=meus&visao=encerrados')} />
              </>
            ) : (
              <span className={`text-xs ${CX.muted}`}>Nenhum em aberto</span>
            )}
          </Linha>
        </div>
      )}

      {novo && <NovoChamadoModal onFechar={() => setNovo(false)} onSalvo={carregar} />}
    </div>
  )
}

function Linha({ titulo, aviso, children }: { titulo: string; aviso?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <div className={`w-28 shrink-0 truncate text-[11px] font-semibold uppercase tracking-wide ${CX.muted}`} title={titulo}>{titulo}</div>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
      {aviso && <span className="text-[11px] text-amber-600 dark:text-amber-400">· {aviso}</span>}
    </div>
  )
}

function Numero({ valor, rotulo, alerta, onClick }: { valor: number; rotulo: string; alerta?: boolean; onClick: () => void }) {
  const vermelho = alerta && valor > 0
  return (
    <button onClick={onClick} className={`flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs transition-colors ${vermelho ? 'border-red-300 bg-red-50 text-red-600 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400' : `${CX.line} ${CX.hover} ${CX.muted}`}`}>
      {vermelho && <AlertTriangle size={11} />}
      <b className={`text-sm leading-none ${vermelho ? '' : CX.ink}`}>{valor}</b> {rotulo}
    </button>
  )
}
