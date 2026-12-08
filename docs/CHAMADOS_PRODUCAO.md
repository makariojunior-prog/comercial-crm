# Chamados da Produção (integração com o app de Produção)

O que é da Produção (problema, demanda, reclamação de produto) vira **chamado no app de Produção**; a responsável
trata lá e a **devolutiva** volta para cá. Nenhuma tabela nova no Comercial: só chamamos funções `producao_*`.
Plano completo: repositório `cantina-producao`, `docs/CHAMADOS.md`.

- **Comitê → Demandas e problemas** (setor “Produção”): importado sozinho a cada 5 min pela Produção
  (`producao_importar_comite`). A Produção grava status/resolução de volta na própria demanda; aqui os botões
  “resolver/em andamento” ficam ocultos para o setor Produção e o card mostra o andamento (`BlocoProducao`).
- **Visita** (modal, visita já salva), **ocorrência da Logística** e **nota do comitê**: botão “Encaminhar à Produção”
  (`producao_abrir_chamado`, idempotente por origem + id do registro). Depois mostra “Produção tratando / respondeu”
  e o texto da devolutiva.
- **Comitê → Demandas**: quadro “Retornos da Produção” (últimos 14 dias, `producao_retornos_recentes`).
- Código: `src/lib/producaoChamados.ts`, `src/components/BlocoProducao.tsx`, `src/components/comite/RetornosProducao.tsx`.
- Quem pode abrir/ver o retorno: qualquer membro do CRM (a checagem é da função, `producao_chamado_pode_abrir`).
