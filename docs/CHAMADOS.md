# Chamados entre áreas (Comercial, RH, Compras, Loja e Produção)

Qualquer colaborador de qualquer app do grupo abre um chamado para uma área. O chamado chega aos
**administradores da área**, que o **delegam** a um colaborador da própria área. O colaborador só vê o que foi
delegado a ele; quem abriu acompanha o próprio chamado e recebe a **resposta** (obrigatória para resolver).

## Banco (migration `supabase/migrations/20261209120000_chamados_areas.sql`, neste repositório)

- `chamados` (área `comercial | rh | compras | loja`, status `novo → em_andamento → resolvido | cancelado`,
  prioridade com prazo automático alta 2 / média 5 / baixa 10 dias) e `chamado_eventos` (linha do tempo;
  `interno = true` só para quem trata).
- Leitura por RLS: quem abriu, o responsável delegado e os administradores da área. Escrita só por funções
  `SECURITY DEFINER`: `chamado_abrir`, `chamado_delegar`, `chamado_atualizar`, `chamado_mudar_status`,
  `chamado_comentar`, `chamado_reabrir`, `chamado_colaboradores`, `chamados_painel`, `chamados_meus_producao`.
- Papéis por área (`chamado_e_gestor` / `chamado_e_membro`):

  | Área | Administrador (recebe e delega) | Colaborador (pode receber delegação) |
  |---|---|---|
  | Comercial | `crm_users.role = 'admin'` | `crm_users` ativo |
  | RH | `perfis.role = 'admin'` | `perfis` com admin ou páginas liberadas |
  | Compras | `compras_users.role = 'admin'` | `compras_users` ativo, exceto recebedor |
  | Loja | `loja_users.role = 'admin'` | `loja_users` ativo |
  | Produção | papel admin/gestor (Portal) | equipe da Produção |

- **Produção**: `chamado_abrir('producao', …)` repassa a `producao_abrir_chamado` (origem `outro`); o chamado é
  tratado no módulo da Produção (`producao_chamados`, ver `docs/CHAMADOS_PRODUCAO.md`). Quem abriu acompanha
  em “Abertos por mim” (`chamados_meus_producao`, só status e devolutiva).

## Telas (iguais nos apps)

- **Card “Chamados” no dashboard inicial** (`ChamadosCard`): para quem trata a área do app, novos / em andamento /
  atrasados (e quantos estão sem responsável); para todos, os abertos por mim (aguardando, atrasados, respondidos
  em 7 dias) e o botão “Abrir chamado”.
- **Página Chamados**: abas “Para <área>” (ou “Delegados a mim”) e “Abertos por mim”; filtros abertos / atrasados /
  sem responsável / encerrados; modal com delegação, prioridade, prazo, categoria, andamento, resposta,
  comentários (internos ou não), cancelar e reabrir.

| App | Código | Rota | Card |
|---|---|---|---|
| Comercial | `src/lib/chamados.ts`, `src/components/chamados/`, `src/pages/ChamadosPage.tsx` | `/chamados` | topo do Dashboard |
| Compras | mesmos arquivos | `/chamados` (módulo “sempre”) | Início |
| Loja | mesmos arquivos | `/chamados` (módulo “sempre”) | Meu dia |
| Produção | `src/lib/chamadosAreas.ts`, `src/pages/ChamadosAreasPage.tsx` | `/chamados-areas` (os da Produção seguem em `/chamados`) | Painel |
| RH | `index.html`, bloco `CHAMADOS:INICIO/FIM` | página `chamados` (todo usuário) | Dashboard |

Os arquivos são cópias: ao mudar um, replique nos outros apps (só `APP_AREA`, `ROTA_CHAMADOS` e as classes `CX`
mudam). O número aparece como `CHA-0001` (Produção continua `CH-0001`).
