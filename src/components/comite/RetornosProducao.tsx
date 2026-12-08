import { useEffect, useState } from 'react'
import { Factory } from 'lucide-react'
import { format } from 'date-fns'
import { supabase } from '../../lib/supabase'
import { numeroChamado } from '../../lib/producaoChamados'

interface Retorno {
  chamado_id: string; numero: number; origem: string; titulo: string; cliente_nome: string | null; status: string
  devolutiva: string | null; resolvido_em: string; resolvido_por_nome: string | null; aberto_por_nome: string | null
}

const ORIGEM: Record<string, string> = { comite: 'Comitê', comite_nota: 'Nota do comitê', visita: 'Visita', ocorrencia_logistica: 'Ocorrência', interno: 'Produção' }

/** Quadro do comitê: o que a Produção respondeu nos últimos 14 dias. */
export default function RetornosProducao() {
  const [lista, setLista] = useState<Retorno[] | null>(null)
  useEffect(() => {
    supabase.rpc('producao_retornos_recentes', { p_dias: 14 }).then(({ data, error }) => setLista(error ? [] : (data ?? []) as Retorno[]))
  }, [])
  if (!lista?.length) return null
  return (
    <div className="card p-3 border-l-4 border-l-orange-400">
      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5 mb-2">
        <Factory size={13} className="text-orange-500" /> Retornos da Produção (14 dias)
      </h3>
      <ul className="space-y-2">
        {lista.map(r => (
          <li key={r.chamado_id} className="text-sm">
            <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-slate-500">
              <span className="font-bold text-slate-600 dark:text-slate-300">{numeroChamado(r.numero)}</span>
              <span>{ORIGEM[r.origem] ?? r.origem}</span>
              {r.cliente_nome && <span>· {r.cliente_nome}</span>}
              <span>· {r.status === 'nao_procede' ? 'não procede' : 'resolvido'} em {format(new Date(r.resolvido_em), 'dd/MM')}{r.resolvido_por_nome ? ` por ${r.resolvido_por_nome}` : ''}</span>
            </div>
            <p className="font-semibold text-slate-800 dark:text-slate-100">{r.titulo}</p>
            {r.devolutiva && <p className="text-xs text-green-700 dark:text-green-400 whitespace-pre-wrap">{r.devolutiva}</p>}
          </li>
        ))}
      </ul>
    </div>
  )
}
