import { supabase } from './supabase'

/**
 * Chamados entre áreas — módulo compartilhado pelos apps do grupo (Comercial, RH, Compras, Loja e Produção).
 * Tabelas `chamados` e `chamado_eventos` (leitura por RLS) e funções `chamado_*` (escrita). Chamado para a
 * Produção vai para o módulo dela (`producao_chamados`). Ver docs/CHAMADOS.md.
 *
 * Este arquivo é igual nos apps; só mudam APP_AREA e as classes de UI (CX).
 */
export type AreaChamado = 'comercial' | 'rh' | 'compras' | 'loja' | 'producao'
export type StatusChamado = 'novo' | 'em_andamento' | 'resolvido' | 'cancelado'
export type PrioridadeChamado = 'alta' | 'media' | 'baixa'

/** Área deste app (para onde chegam os chamados que ele trata). */
export const APP_AREA: AreaChamado = 'comercial'
/** Rota da tela de chamados neste app. */
export const ROTA_CHAMADOS = '/chamados'

/** Classes de UI deste app (o resto do componente é Tailwind puro). */
export const CX = {
  btn2: 'btn-secondary',
  ink: 'text-slate-800 dark:text-slate-100',
  muted: 'text-slate-500 dark:text-slate-400',
  line: 'border-slate-200 dark:border-slate-700',
  hover: 'hover:bg-slate-50 dark:hover:bg-slate-700/40',
  painel: 'bg-white dark:bg-slate-800',
  ativo: 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300',
}

export const AREAS: { id: AreaChamado; rotulo: string }[] = [
  { id: 'comercial', rotulo: 'Comercial' },
  { id: 'rh',        rotulo: 'RH' },
  { id: 'compras',   rotulo: 'Compras' },
  { id: 'loja',      rotulo: 'Loja' },
  { id: 'producao',  rotulo: 'Produção' },
]
export const rotuloArea = (a: string) => AREAS.find(x => x.id === a)?.rotulo ?? a

export const STATUS: Record<StatusChamado, { rotulo: string; cor: string; aberto: boolean }> = {
  novo:         { rotulo: 'Novo',         cor: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300', aberto: true },
  em_andamento: { rotulo: 'Em andamento', cor: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300', aberto: true },
  resolvido:    { rotulo: 'Resolvido',    cor: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300', aberto: false },
  cancelado:    { rotulo: 'Cancelado',    cor: 'bg-slate-200 text-slate-600 dark:bg-slate-600 dark:text-slate-200', aberto: false },
}
export const PRIORIDADES: Record<PrioridadeChamado, { rotulo: string; cor: string }> = {
  alta:  { rotulo: 'Alta',  cor: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  media: { rotulo: 'Média', cor: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  baixa: { rotulo: 'Baixa', cor: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300' },
}

export interface Chamado {
  id: string
  numero: number
  area: AreaChamado
  origem_app: string | null
  titulo: string
  descricao: string | null
  categoria: string | null
  prioridade: PrioridadeChamado
  status: StatusChamado
  prazo: string | null
  responsavel_id: string | null
  responsavel_nome: string | null
  delegado_em: string | null
  delegado_por_nome: string | null
  aberto_por_id: string
  aberto_por_nome: string | null
  resposta: string | null
  resolvido_em: string | null
  resolvido_por_nome: string | null
  created_at: string
  updated_at: string
}

export interface ChamadoEvento {
  id: number
  chamado_id: string
  tipo: 'abertura' | 'comentario' | 'status' | 'delegacao' | 'resposta' | 'triagem'
  texto: string | null
  status_novo: string | null
  interno: boolean
  autor_id: string | null
  autor_nome: string | null
  created_at: string
}

/** Chamado aberto para a Produção (só leitura; tratado no app da Produção). */
export interface ChamadoProducao {
  id: string; numero: number; titulo: string; descricao: string | null; prioridade: PrioridadeChamado
  status: StatusChamado; prazo: string | null; responsavel_nome: string | null; resposta: string | null
  resolvido_em: string | null; resolvido_por_nome: string | null; created_at: string
}

export interface PainelChamados {
  gestor: boolean
  membro: boolean
  tratar: { novos: number; andamento: number; atrasados: number; sem_responsavel: number }
  meus: { pendentes: number; atrasados: number; respondidos_7d: number }
}

export const numeroChamado = (n: number, area?: string) => `${area === 'producao' ? 'CH' : 'CHA'}-${String(n).padStart(4, '0')}`
const hoje = () => new Date().toLocaleDateString('sv-SE')
export const atrasado = (c: { status: string; prazo: string | null }) =>
  (c.status === 'novo' || c.status === 'em_andamento') && !!c.prazo && c.prazo < hoje()
export const fmtData = (d: string | null) => d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('pt-BR') : '—'
export const fmtDataHora = (d: string) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function erro(e: { message: string } | null) { if (e) throw new Error(e.message) }

export async function carregarPainel(area: AreaChamado = APP_AREA): Promise<PainelChamados> {
  const { data, error } = await supabase.rpc('chamados_painel', { p_area: area })
  erro(error)
  return data as PainelChamados
}

/** Chamados visíveis (RLS: os que a pessoa abriu, os delegados a ela e, se for administradora, os da área). */
export async function listarChamados(): Promise<Chamado[]> {
  const { data, error } = await supabase.from('chamados').select('*').order('created_at', { ascending: false }).limit(1000)
  erro(error)
  return (data ?? []) as Chamado[]
}

export async function listarMeusProducao(): Promise<ChamadoProducao[]> {
  const { data, error } = await supabase.rpc('chamados_meus_producao')
  erro(error)
  return (data ?? []) as ChamadoProducao[]
}

export async function eventosDoChamado(id: string): Promise<ChamadoEvento[]> {
  const { data, error } = await supabase.from('chamado_eventos').select('*').eq('chamado_id', id).order('created_at').order('id')
  erro(error)
  return (data ?? []) as ChamadoEvento[]
}

export async function colaboradoresDaArea(area: AreaChamado): Promise<{ id: string; nome: string; gestor: boolean }[]> {
  const { data, error } = await supabase.rpc('chamado_colaboradores', { p_area: area })
  erro(error)
  return (data ?? []) as { id: string; nome: string; gestor: boolean }[]
}

export async function abrirChamado(p: { area: AreaChamado; titulo: string; descricao: string; prioridade: PrioridadeChamado; categoria?: string }) {
  const { error } = await supabase.rpc('chamado_abrir', {
    p_area: p.area, p_titulo: p.titulo, p_descricao: p.descricao || null, p_prioridade: p.prioridade,
    p_categoria: p.categoria || null, p_origem_app: rotuloArea(APP_AREA),
  })
  erro(error)
}

export async function delegarChamado(id: string, responsavel: string | null, nota?: string) {
  const { error } = await supabase.rpc('chamado_delegar', { p_id: id, p_responsavel: responsavel, p_nota: nota || null })
  erro(error)
}
export async function atualizarChamado(id: string, prioridade: PrioridadeChamado, prazo: string | null, categoria: string | null) {
  const { error } = await supabase.rpc('chamado_atualizar', { p_id: id, p_prioridade: prioridade, p_prazo: prazo || null, p_categoria: categoria || null })
  erro(error)
}
export async function mudarStatusChamado(id: string, status: StatusChamado, resposta?: string) {
  const { error } = await supabase.rpc('chamado_mudar_status', { p_id: id, p_status: status, p_resposta: resposta || null })
  erro(error)
}
export async function comentarChamado(id: string, texto: string, interno: boolean) {
  const { error } = await supabase.rpc('chamado_comentar', { p_id: id, p_texto: texto, p_interno: interno })
  erro(error)
}
export async function reabrirChamado(id: string, motivo: string) {
  const { error } = await supabase.rpc('chamado_reabrir', { p_id: id, p_motivo: motivo })
  erro(error)
}
