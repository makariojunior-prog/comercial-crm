import { supabase } from './supabase'

/**
 * Integração com o app de Produção (chamados). As tabelas e funções são da Produção (`producao_*`):
 * aqui só se chamam as funções dela, sem criar tabela no Comercial. Ver docs/CHAMADOS_PRODUCAO.md.
 */
export type OrigemChamado = 'comite' | 'comite_nota' | 'visita' | 'ocorrencia_logistica'

export interface RetornoProducao {
  origem_id: string
  chamado_id: string
  numero: number
  status: 'novo' | 'em_analise' | 'em_tratativa' | 'resolvido' | 'nao_procede' | 'cancelado'
  titulo: string
  responsavel_nome: string | null
  prazo: string | null
  devolutiva: string | null
  resolvido_em: string | null
  resolvido_por_nome: string | null
  atualizado_em: string
}

export const STATUS_PRODUCAO: Record<RetornoProducao['status'], { rotulo: string; cor: string }> = {
  novo:         { rotulo: 'Recebido pela Produção',  cor: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  em_analise:   { rotulo: 'Produção analisando',     cor: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
  em_tratativa: { rotulo: 'Produção tratando',       cor: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' },
  resolvido:    { rotulo: 'Produção respondeu',      cor: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' },
  nao_procede:  { rotulo: 'Produção: não procede',   cor: 'bg-slate-200 text-slate-600 dark:bg-slate-600 dark:text-slate-200' },
  cancelado:    { rotulo: 'Cancelado na Produção',   cor: 'bg-slate-200 text-slate-600 dark:bg-slate-600 dark:text-slate-200' },
}

export const numeroChamado = (n: number) => `CH-${String(n).padStart(4, '0')}`

// Consulta em lote: vários cards pedem o retorno no mesmo instante e viram uma só chamada.
const cache = new Map<string, RetornoProducao | null>()
let fila: { origem: OrigemChamado; id: string; resolver: (r: RetornoProducao | null) => void }[] = []
let agendado = false

async function descarregar() {
  const lote = fila; fila = []; agendado = false
  for (const origem of new Set(lote.map(i => i.origem))) {
    const itens = lote.filter(i => i.origem === origem)
    const { data, error } = await supabase.rpc('producao_chamados_da_origem', { p_origem: origem, p_ids: [...new Set(itens.map(i => i.id))] })
    const achados = new Map(((error ? [] : data ?? []) as RetornoProducao[]).map(r => [r.origem_id, r]))
    for (const i of itens) {
      const r = achados.get(i.id) ?? null
      if (!error) cache.set(`${origem}:${i.id}`, r)
      i.resolver(r)
    }
  }
}

export function retornoDaOrigem(origem: OrigemChamado, id: string, forcar = false): Promise<RetornoProducao | null> {
  const chave = `${origem}:${id}`
  if (!forcar && cache.has(chave)) return Promise.resolve(cache.get(chave) ?? null)
  return new Promise(resolver => {
    fila.push({ origem, id, resolver })
    if (!agendado) { agendado = true; setTimeout(descarregar, 30) }
  })
}

export async function produtosDaProducao(): Promise<{ id: string; nome: string }[]> {
  const { data, error } = await supabase.rpc('producao_produtos_lista')
  if (error) throw new Error(error.message)
  return (data ?? []) as { id: string; nome: string }[]
}

export async function encaminharParaProducao(p: {
  origem: OrigemChamado; origemId: string; titulo: string; descricao: string
  prioridade: 'alta' | 'media' | 'baixa'; produtos: string[]; clientId?: string | null; clienteNome?: string | null
}): Promise<void> {
  const { error } = await supabase.rpc('producao_abrir_chamado', {
    p_origem: p.origem, p_origem_id: p.origemId, p_titulo: p.titulo, p_descricao: p.descricao || null,
    p_categoria: null, p_prioridade: p.prioridade, p_produtos: p.produtos,
    p_client_id: p.clientId ?? null, p_cliente_nome: p.clienteNome ?? null,
  })
  if (error) throw new Error(error.message)
}
