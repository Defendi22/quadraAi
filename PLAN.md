# QuadraAI: plano do SaaS multitenant de gestão de quadras esportivas

|                     |                                                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**          | Planejamento. Nenhum código de aplicação foi escrito.                                                                                     |
| **Versão**          | 1.0, de 31/12/2026                                                                                                                        |
| **Público**         | Desenvolvedores e agentes de IA que vão construir o produto                                                                               |
| **Nome do produto** | QuadraAI. O repositório se chama `quadraai`. O domínio ainda não foi definido, então este documento usa `plataforma.com.br` como exemplo. |

## Como usar este documento

- **Desenvolvedores e agentes de IA:** leiam as seções 6, 7 e 13 antes de escrever qualquer código. Elas contêm as regras que não podem ser violadas. Depois, sigam a fase corrente na seção 19.
- **Identificadores:** `RF` = requisito funcional, `RNF` = requisito não funcional, `ADR` = decisão arquitetural, `CA` = critério de aceite, `S` = suposição, `Q` = questão em aberto, `R` = risco. Use-os em commits, PRs e testes.
- **Mudanças:** quem alterar uma decisão atualiza o ADR correspondente no mesmo PR. Código e plano não podem divergir em silêncio.
- **Marcadores:** números identificados como _meta proposta_ ou _hipótese_ não vieram de dados reais e precisam de validação.

### Regras invioláveis

1. Toda tabela de estabelecimento tem `tenant_id NOT NULL`, RLS habilitado e FKs compostas com `tenant_id`.
2. O tenant nunca é aceito do cliente sem validação: vem do hostname (público) ou de um vínculo ativo do usuário (painel).
3. A API nunca se conecta ao banco como dono das tabelas, superusuário ou papel com `BYPASSRLS`.
4. Conflito de horário é impedido por constraint do PostgreSQL, não só por verificação na aplicação.
5. Desativar algo nunca apaga dados históricos.
6. Dinheiro é inteiro em centavos. Instantes são `timestamptz`. Regras de horário usam o fuso do tenant.
7. Não existe código, branch, build ou deploy específico de um estabelecimento.
8. Nenhuma chamada a serviço externo acontece dentro de uma transação de banco.

### Sumário

1. [Visão geral](#1-visão-geral)
2. [Objetivos](#2-objetivos)
3. [Personas](#3-personas)
4. [Requisitos funcionais](#4-requisitos-funcionais)
5. [Requisitos não funcionais](#5-requisitos-não-funcionais)
6. [Arquitetura](#6-arquitetura)
7. [Multitenancy](#7-multitenancy)
8. [Domínios e Landing Pages](#8-domínios-e-landing-pages)
9. [Personalização por tenant](#9-personalização-por-tenant)
10. [Perfis e permissões](#10-perfis-e-permissões)
11. [Reservas](#11-reservas)
12. [Financeiro e notificações](#12-financeiro-e-notificações)
13. [Banco de dados](#13-banco-de-dados)
14. [Diagramas ER](#14-diagramas-er)
15. [API e endpoints](#15-api-e-endpoints)
16. [Segurança e LGPD](#16-segurança-e-lgpd)
17. [Infraestrutura](#17-infraestrutura)
18. [Testes](#18-testes)
19. [Roadmap](#19-roadmap)
20. [MVP](#20-mvp)
21. [Critérios de aceite](#21-critérios-de-aceite)
22. [Riscos](#22-riscos)
23. [Decisões arquiteturais](#23-decisões-arquiteturais)

- [Apêndice A: Suposições](#apêndice-a-suposições)
- [Apêndice B: Questões em aberto](#apêndice-b-questões-em-aberto)
- [Apêndice C: Glossário](#apêndice-c-glossário)
- [Apêndice D: Fontes externas](#apêndice-d-fontes-externas)

---

## 1. Visão geral

O QuadraAI atende arenas e centros esportivos que alugam quadras por hora. Cada estabelecimento é um **tenant**: tem Landing Page (LP), domínio, identidade visual, painel, regras, preços, clientes e dados financeiros próprios. Todos usam a mesma aplicação, o mesmo banco e a mesma infraestrutura.

O produto tem três superfícies:

| Superfície            | Endereço                                                  | Quem usa                       | O que faz                                                   |
| --------------------- | --------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------- |
| LP e reserva          | `www.arenaalpha.com.br` ou `arenaalpha.plataforma.com.br` | Clientes finais                | Apresenta a arena, mostra disponibilidade e recebe reservas |
| Painel                | `app.plataforma.com.br`                                   | Administradores e funcionários | Opera e configura o estabelecimento                         |
| Console da plataforma | `app.plataforma.com.br/platform`                          | Super Admin                    | Gerencia tenants, planos, módulos, assinaturas e domínios   |

**O que diferencia o produto:** a arena monta sua operação por configuração. Modalidades, estrutura, serviços, seções da LP, regras de reserva e módulos são dados, nunca código.

**Contexto competitivo.** Já existem produtos brasileiros nesse segmento, como Atacante App, WebQuadras, Agendei Quadras e GoSports. O Atacante anuncia mensalistas, day use e clubinho [F1]. Não encontramos preços públicos confirmáveis. Isso leva a duas conclusões:

- Reserva online isolada não diferencia o produto. A hipótese de diferencial é uma LP própria e indexável, com domínio da arena, somada à operação configurável.
- O horário fixo semanal (mensalista) parece ser um requisito básico do mercado. Por isso, propomos antecipar uma versão simples dele (seção 20.3).

---

## 2. Objetivos

### 2.1. Objetivos de negócio

| #   | Objetivo                                                                   | Como medir                                             |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| O1  | Vender assinaturas mensais em três planos: Inicial, Profissional e Premium | Receita recorrente mensal e número de tenants pagantes |
| O2  | Colocar uma nova arena no ar sem desenvolvimento                           | Tempo entre o cadastro e a primeira LP publicada       |
| O3  | Reduzir o trabalho manual de agendamento da arena                          | Percentual de reservas criadas pelo cliente na LP      |
| O4  | Reter estabelecimentos                                                     | Cancelamento mensal de assinaturas                     |

As metas numéricas dependem de validação com arenas piloto (Q1).

### 2.2. Objetivos técnicos

- Isolamento entre tenants garantido em mais de uma camada e comprovado por testes automatizados.
- Uma base de código e um deploy para qualquer número de arenas.
- Operação viável por uma equipe pequena: poucos componentes e nenhum microserviço.

### 2.3. Fora do escopo

- Aplicativo móvel nativo. A web responsiva atende o MVP.
- Marketplace que lista várias arenas para o cliente final.
- Construtor livre de páginas, com HTML, CSS ou JavaScript do cliente.
- Emissão de nota fiscal, folha de pagamento e contabilidade.
- Custódia, pela plataforma, do dinheiro das reservas.

### 2.4. Hipótese de planos

A tabela serve para dimensionar a arquitetura de módulos. **Os limites são hipóteses e nenhum preço foi definido.** O Super Admin edita tudo isso sem deploy.

| Recurso                             | Inicial         | Profissional | Premium        |
| ----------------------------------- | --------------- | ------------ | -------------- |
| Quadras ativas                      | 3               | 10           | Sem limite     |
| Usuários do painel                  | 2               | 10           | Sem limite     |
| LP com subdomínio e reservas online | Sim             | Sim          | Sim            |
| Domínio próprio                     | Não             | Sim          | Sim            |
| Horário fixo semanal                | Sim             | Sim          | Sim            |
| Funções personalizadas              | Não             | Sim          | Sim            |
| Gestão financeira                   | Registro básico | Completa     | Completa       |
| Pagamentos online                   | Não             | Sim          | Sim            |
| WhatsApp automático                 | Não             | Com franquia | Franquia maior |
| Relatórios avançados                | Não             | Não          | Sim            |
| Layouts avançados da LP             | Não             | Parcial      | Sim            |
| Eventos e campeonatos               | Não             | Não          | Sim            |

---

## 3. Personas

| Persona                                  | Contexto                                             | Precisa de                                             | Frustração atual                                      |
| ---------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| **Dono da plataforma** (Super Admin)     | Vende e dá suporte ao SaaS                           | Ativar arenas rápido, controlar planos e ver a receita | Cada cliente novo vira um projeto                     |
| **Dono da arena** (Administrador)        | Pouco tempo, usa muito o celular, perfil não técnico | Quadras ocupadas, visão do dinheiro, página bonita     | Agenda no caderno ou no WhatsApp, horários duplicados |
| **Recepcionista** (Funcionário)          | Atende no balcão e por telefone ao mesmo tempo       | Ver o dia e lançar uma reserva em segundos             | Perguntas repetidas sobre horário livre               |
| **Responsável financeiro** (Funcionário) | Fecha o caixa e cobra pendências                     | Saber quem pagou, quanto e como                        | Conferência manual de comprovantes de PIX             |
| **Jogador** (Cliente)                    | Organiza o jogo do grupo pelo celular                | Ver horário livre e reservar sem criar conta           | Esperar resposta no WhatsApp                          |
| **Mensalista** (Cliente)                 | Joga toda semana no mesmo horário                    | Horário garantido                                      | Perder o horário por falha de anotação                |

Consequências para o design:

- O painel é projetado primeiro para celular nas telas de Agenda e Reservas.
- O cliente reserva sem criar conta.
- O onboarding usa valores iniciais prontos, para que a arena nunca comece com uma tela vazia.

---

## 4. Requisitos funcionais

Prioridade: **M** = MVP, **M\*** = pós-MVP que propomos antecipar (seção 20.3), **P** = pós-MVP.

### 4.1. Plataforma

| ID     | Requisito                                                                                                    | Prior. |
| ------ | ------------------------------------------------------------------------------------------------------------ | ------ |
| RF-001 | Super Admin cria um tenant com nome, slug, plano, fuso e e-mail do proprietário                              | M      |
| RF-002 | A criação do tenant gera configurações, funções, seções da LP e horários iniciais em uma única transação     | M      |
| RF-003 | Super Admin suspende e reativa um tenant sem perda de dados                                                  | M      |
| RF-004 | Super Admin gerencia planos, limites e módulos de cada plano                                                 | M      |
| RF-005 | Super Admin concede ou bloqueia um módulo ou limite para um tenant específico                                | M      |
| RF-006 | Super Admin gerencia a assinatura manualmente (status, vencimento, observação)                               | M      |
| RF-007 | Super Admin vê indicadores globais: tenants por status, reservas por período e receita recorrente contratada | M      |
| RF-008 | Super Admin consulta e desativa domínios de qualquer tenant                                                  | M      |
| RF-009 | Cobrança automática da assinatura por gateway                                                                | P      |
| RF-010 | Cadastro self-service da arena, com período de teste                                                         | P      |
| RF-011 | Acesso assistido de suporte ao painel, com consentimento, prazo e auditoria                                  | P      |

### 4.2. Identidade e acesso

| ID     | Requisito                                                        | Prior. |
| ------ | ---------------------------------------------------------------- | ------ |
| RF-020 | Login com e-mail e senha, renovação de sessão e logout           | M      |
| RF-021 | Recuperação de senha e convite de usuário por e-mail             | M      |
| RF-022 | Um usuário pode pertencer a vários tenants e alternar entre eles | M      |
| RF-023 | Funções por tenant com permissões por área do painel             | M      |
| RF-024 | Administrador convida, altera a função e desativa funcionários   | M      |
| RF-025 | Segundo fator (TOTP) obrigatório para Super Admin                | M      |
| RF-026 | Segundo fator opcional para usuários do painel                   | P      |

### 4.3. Configuração do tenant

| ID     | Requisito                                                                                                     | Prior. |
| ------ | ------------------------------------------------------------------------------------------------------------- | ------ |
| RF-030 | Cadastrar, ativar, desativar e ordenar modalidades, a partir do catálogo ou personalizadas                    | M      |
| RF-031 | Selecionar estruturas do catálogo e criar estruturas próprias                                                 | M      |
| RF-032 | Cadastrar serviços com nome, descrição, preço opcional, imagens, disponibilidade e status                     | M      |
| RF-033 | Configurar logo, favicon, cores, banner, textos e dados comerciais                                            | M      |
| RF-034 | Ativar, desativar, ordenar e editar as seções da LP                                                           | M      |
| RF-035 | Escolher entre os layouts disponíveis para uma seção                                                          | P      |
| RF-036 | Configurar horários por dia da semana, com intervalos, e por quadra                                           | M      |
| RF-037 | Configurar feriados, folgas e horários especiais por data                                                     | M      |
| RF-038 | Configurar duração, antecedência, tolerância, cancelamento, reagendamento e aprovação, com exceção por quadra | M      |
| RF-039 | Configurar métodos de pagamento aceitos e política de sinal                                                   | M      |
| RF-040 | Ativar e desativar módulos incluídos no plano                                                                 | M      |
| RF-041 | Consultar o histórico de alterações das configurações                                                         | M      |

### 4.4. Quadras e preços

| ID     | Requisito                                                                                            | Prior. |
| ------ | ---------------------------------------------------------------------------------------------------- | ------ |
| RF-050 | Cadastrar quadras com nome, descrição, fotos, capacidade, recursos, status e uma ou mais modalidades | M      |
| RF-051 | Definir o preço base por hora e regras por dia, faixa de horário e modalidade                        | M      |
| RF-052 | Bloquear uma quadra por período, com motivo                                                          | M      |
| RF-053 | Limitar quadras ativas conforme o plano                                                              | M      |
| RF-054 | Quadra composta (por exemplo, um campo que se divide em dois)                                        | P      |

### 4.5. Reservas e clientes

| ID     | Requisito                                                                 | Prior. |
| ------ | ------------------------------------------------------------------------- | ------ |
| RF-060 | Cliente consulta disponibilidade por modalidade, quadra e data            | M      |
| RF-061 | Cliente reserva pela LP sem criar conta                                   | M      |
| RF-062 | Reserva automática ou sujeita à aprovação, conforme a regra               | M      |
| RF-063 | Funcionário cria, aprova, recusa, cancela e reagenda reservas             | M      |
| RF-064 | Cliente consulta e cancela a reserva por link seguro, conforme a política | M      |
| RF-065 | O sistema impede sobreposição entre reservas e com bloqueios              | M      |
| RF-066 | Pedido sem resposta expira e libera o horário                             | M      |
| RF-067 | Histórico de status de cada reserva                                       | M      |
| RF-068 | Cadastro de clientes por tenant, com histórico de reservas                | M      |
| RF-069 | Horário fixo semanal criado pelo painel                                   | M\*    |
| RF-070 | Reservas recorrentes avançadas: cobrança mensal, pausa e autoatendimento  | P      |
| RF-071 | Cliente reagenda pelo link seguro                                         | P      |
| RF-072 | Marcar comparecimento ou ausência                                         | M      |

### 4.6. Domínios, LP, financeiro e comunicação

| ID     | Requisito                                                        | Prior. |
| ------ | ---------------------------------------------------------------- | ------ |
| RF-080 | Subdomínio automático para cada tenant                           | M      |
| RF-081 | LP renderizada no servidor, com SEO individual                   | M      |
| RF-082 | Domínio próprio com ativação assistida pela equipe da plataforma | M\*    |
| RF-083 | Domínio próprio com ativação automática                          | P      |
| RF-090 | Registrar manualmente pagamento, sinal e estorno de uma reserva  | M\*    |
| RF-091 | Exibir a chave PIX da arena e instruções após a reserva          | M\*    |
| RF-092 | Pagamento online com confirmação automática                      | P      |
| RF-093 | Relatórios financeiros e exportação                              | P      |
| RF-100 | E-mails transacionais dos eventos de reserva                     | M      |
| RF-101 | Notificações internas no painel                                  | M      |
| RF-102 | Botão de WhatsApp com mensagem pronta (link `wa.me`)             | M      |
| RF-103 | Mensagens automáticas por WhatsApp                               | P      |
| RF-104 | Lembrete de reserva por e-mail                                   | M      |
| RF-110 | Dashboard com reservas do dia, ocupação e pendências             | M      |
| RF-111 | Relatórios avançados                                             | P      |
| RF-120 | Gestão de eventos e campeonatos                                  | P      |
| RF-121 | Planos mensais e pacotes de horas com saldo                      | P      |

---

## 5. Requisitos não funcionais

Todos os números são **metas propostas**, a confirmar no teste de carga da Fase 8.

| ID     | Área               | Requisito                                                                                   |
| ------ | ------------------ | ------------------------------------------------------------------------------------------- |
| RNF-01 | Performance da API | p95 abaixo de 300 ms em leituras e de 500 ms na criação de reserva, medidos no servidor     |
| RNF-02 | Performance da LP  | LCP abaixo de 2,5 s, INP abaixo de 200 ms e CLS abaixo de 0,1 no p75 em celular             |
| RNF-03 | Peso da LP         | JavaScript inicial da LP de até 150 KB comprimidos. O fluxo de reserva carrega sob demanda  |
| RNF-04 | Disponibilidade    | 99,5% ao mês no MVP e 99,9% quando houver redundância                                       |
| RNF-05 | Escalabilidade     | Suportar 1.000 tenants sem mudar o modelo de dados, só com mais réplicas e ajustes de banco |
| RNF-06 | Consistência       | Zero reservas sobrepostas, sob qualquer nível de concorrência                               |
| RNF-07 | Atualização da LP  | Uma alteração salva aparece na LP em até 60 s, sem deploy                                   |
| RNF-08 | Recuperação        | RPO de 15 min e RTO de 4 h, com restauração testada a cada trimestre                        |
| RNF-09 | Observabilidade    | Toda requisição tem `request_id`. Os logs incluem o `tenant_id`. As métricas, só totais     |
| RNF-10 | Testabilidade      | Suíte de isolamento obrigatória no CI. Um PR não entra se ela falhar                        |
| RNF-11 | Acessibilidade     | WCAG 2.1 AA na LP e no painel, inclusive com as cores escolhidas pelo tenant                |
| RNF-12 | Responsividade     | Funcional a partir de 360 px. Duas últimas versões de Chrome, Safari, Edge e Firefox        |
| RNF-13 | SEO                | HTML completo no servidor, metadados por domínio, `sitemap.xml` e `robots.txt` por host     |
| RNF-14 | Manutenibilidade   | Tipos do frontend gerados do OpenAPI. Limites entre módulos do backend verificados no CI    |
| RNF-15 | Segurança          | Itens da seção 16. Nenhuma vulnerabilidade crítica conhecida aberta em produção             |
| RNF-16 | Idioma             | Interface em pt-BR e moeda BRL. Textos centralizados para tradução futura                   |

### 5.1. Degraus de crescimento

| Escala             | Topologia                                                                  | O que muda                                                                             |
| ------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Dezenas de tenants | Um servidor de aplicação e um PostgreSQL                                   | Nada além do MVP                                                                       |
| Centenas           | Duas ou mais réplicas de API e web, PostgreSQL gerenciado e CDN para mídia | Redis para rate limit e cache compartilhados, PgBouncer se faltarem conexões           |
| Milhares           | Mais réplicas e uma réplica de leitura para relatórios                     | Particionar `audit_logs` e `notifications` por mês. Avaliar partição de `reservations` |

**Conta de referência (hipótese):** 1.000 tenants × 5 quadras × 8 reservas por dia = 40.000 reservas por dia, ou cerca de 14,6 milhões por ano. Esse volume cabe em um PostgreSQL bem indexado. O pico de leitura das LPs exige atenção antes do volume de escrita.

---

## 6. Arquitetura

### 6.1. Visão geral

A arquitetura é um **monólito modular**: uma API FastAPI, um processo de tarefas em segundo plano com o mesmo código, uma aplicação SSR para as LPs e um painel SPA.

```mermaid
flowchart TB
    cliente["Cliente final"]
    equipe["Equipe da arena"]
    sa["Super Admin"]

    subgraph borda["Borda"]
        nginx["Nginx<br/>TLS, rate limit, roteamento por host"]
    end

    subgraph app["Aplicação"]
        web["apps/web<br/>React Router SSR<br/>LP e reserva"]
        dash["apps/dashboard<br/>React SPA (estático)<br/>Painel e console"]
        api["apps/api<br/>FastAPI"]
        worker["Worker<br/>mesmo código da API"]
    end

    subgraph dados["Dados"]
        pg[("PostgreSQL<br/>RLS")]
        s3[("Armazenamento S3")]
    end

    subgraph ext["Serviços externos"]
        email["Provedor de e-mail"]
        pay["Gateways de pagamento"]
        wa["WhatsApp Cloud API"]
    end

    cliente -->|"www.arenaalpha.com.br"| nginx
    equipe -->|"app.plataforma.com.br"| nginx
    sa --> nginx
    nginx -->|"host de tenant"| web
    nginx -->|"host do painel"| dash
    nginx -->|"/api"| api
    web -->|"rede interna"| api
    api --> pg
    api --> s3
    worker --> pg
    worker --> email
    worker --> pay
    worker --> wa
    pay -->|"webhooks"| nginx
```

### 6.2. LP e painel: duas aplicações

**Decisão (ADR-002):** `apps/web` e `apps/dashboard` são aplicações separadas no mesmo monorepo, com pacotes compartilhados.

| Critério     | LP (`apps/web`)                                  | Painel (`apps/dashboard`)                  |
| ------------ | ------------------------------------------------ | ------------------------------------------ |
| Renderização | SSR, por causa de SEO e do primeiro carregamento | SPA, porque fica atrás de login            |
| Origem       | Domínio de cada arena                            | Um único domínio da plataforma             |
| Autenticação | Nenhuma                                          | Sessão com cookie seguro                   |
| Prioridade   | Peso mínimo                                      | Riqueza de interação                       |
| Dependências | Poucas                                           | Calendário, tabelas, gráficos, formulários |

O motivo mais forte é de segurança: o painel não roda em domínios de clientes. Assim, a credencial administrativa nunca existe na origem de uma LP. O custo é ter dois builds, compensado pelos pacotes `ui`, `landing` e `types`.

### 6.3. SSR com React Router

`apps/web` usa o **modo framework do React Router**, que é um plugin do Vite e já faz SSR. Isso mantém a stack pedida sem adotar Next.js. A versão 8 saiu em junho de 2026 e exige Node 22.22+, React 19.2.7+ e Vite 7+ [F2]. As versões exatas são fixadas na Fase 1.

Pré-renderização estática foi descartada: cada mudança de preço ou seção exigiria gerar páginas de novo, e a disponibilidade é dinâmica.

### 6.4. Módulos do backend

```text
apps/api/src/quadraai/
  core/            configuração, banco, contexto de tenant, segurança, erros, outbox
  modules/
    platform/      tenants, planos, módulos, assinaturas, console
    identity/      usuários, sessões, convites, funções, permissões
    domains/       domínios, resolução por hostname, verificação
    settings/      dados da arena, branding, módulos do tenant
    catalog/       modalidades, estruturas, serviços, quadras, mídia
    landing/       seções, SEO, payload público
    scheduling/    horários, regras, preços, disponibilidade
    reservations/  reservas, bloqueios, alocações, horário fixo
    customers/     clientes finais
    finance/       pagamentos, estornos, portas de gateway
    notifications/ modelos, envio, canais
    reporting/     indicadores e relatórios
    audit/         registro e consulta
  worker/          consumidor do outbox e tarefas periódicas
```

Cada módulo segue a mesma forma: `router.py` (HTTP), `schemas.py` (Pydantic), `service.py` (regras, transação e consultas) e `models.py` (SQLAlchemy). Um `repository.py` entra só quando as consultas do módulo ficarem grandes ou forem reutilizadas.

Regras de dependência, verificadas no CI:

- Um módulo chama outro somente pelo `service`. Nunca importa `repository` ou `models` alheios, exceto para declarar FKs.
- `router` não acessa o banco diretamente.
- Regras puras, como cálculo de preço e de disponibilidade, ficam em funções sem I/O para facilitar os testes.

### 6.5. Tecnologias e justificativas

| Tecnologia               | Papel                                | Justificativa                                                                              |
| ------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------ |
| React, Vite, TypeScript  | Frontends                            | Um só ecossistema para LP e painel                                                         |
| React Router             | Rotas nos dois apps e SSR na LP      | Evita um segundo framework                                                                 |
| Tailwind e shadcn/ui     | Interface                            | Tokens em variáveis CSS, que é o que a identidade por tenant precisa                       |
| Biome                    | Lint e formatação dos frontends      | O `typescript-eslint` ainda não aceita o TypeScript 7 (ADR-021)                            |
| TanStack Query           | Dados no painel e na disponibilidade | Cache, revalidação e estados de erro prontos                                               |
| React Hook Form e Zod    | Formulários                          | Validação imediata. A validação que vale é a do backend                                    |
| FastAPI e Pydantic       | API                                  | Validação declarativa e OpenAPI, usado para gerar os tipos do frontend                     |
| SQLAlchemy 2.0 e Alembic | Persistência                         | Suporte aos recursos usados do PostgreSQL, com SQL explícito nas migrations quando preciso |
| PostgreSQL 18+           | Banco                                | RLS, constraints de exclusão, intervalos e `uuidv7()` nativo                               |
| Nginx                    | Borda                                | Roteamento por host, TLS e limites de requisição                                           |
| Armazenamento S3         | Mídia                                | Uploads diretos por URL assinada, sem passar pela API                                      |
| **Redis**                | **Não entra no MVP**                 | Fila e trava ficam no PostgreSQL. Entra quando houver mais de uma réplica (ADR-010)        |

**API síncrona (ADR-009):** endpoints `def`, SQLAlchemy síncrono e psycopg 3. As chamadas externas lentas ficam no worker, e o gargalo restante é o próprio banco. O modelo síncrono é mais simples de testar e evita erros sutis de carregamento tardio.

### 6.6. Tarefas em segundo plano

O padrão é o **transactional outbox**:

1. A transação de negócio grava também uma linha em `outbox_events`.
2. O worker lê as linhas pendentes com `FOR UPDATE SKIP LOCKED`, marca uma reserva temporária de processamento (`locked_until`) e confirma a transação.
3. Ele define o contexto do tenant, executa a ação e registra o resultado.
4. Em caso de falha, reagenda com espera crescente. Após 8 tentativas, cerca de uma hora, marca como `dead` e gera alerta. E-mails de reserva têm 30 tentativas, quase um dia.

Assim, nenhuma notificação sai de uma reserva que sofreu rollback, e nenhuma se perde se o provedor cair por algumas horas. A entrega é "pelo menos uma vez", então todo consumidor é idempotente.

| Tarefa periódica                                | Frequência proposta |
| ----------------------------------------------- | ------------------- |
| Expirar pedidos pendentes                       | 1 min               |
| Enfileirar lembretes                            | 5 min               |
| Gerar ocorrências de horários fixos             | De hora em hora     |
| Concluir reservas encerradas                    | 1 min               |
| Remover alocações encerradas há mais de 30 dias | 1 h                 |
| Reverificar domínios próprios                   | Diária. De 1 min a 1 h enquanto algo está pendente |
| Aplicar política de retenção                    | Diária              |
| Apagar avisos com mais de 180 dias              | 1 h                 |

### 6.7. Estrutura do repositório

```text
quadraai/
├── apps/
│   ├── web/                 LP e reserva pública (React Router, SSR)
│   ├── dashboard/           painel da arena e console da plataforma (SPA)
│   └── api/                 FastAPI, worker e migrations
├── packages/
│   ├── ui/                  componentes shadcn/ui compartilhados
│   ├── landing/             seções da LP, usadas no SSR e na prévia do painel
│   ├── types/               cliente e tipos gerados do OpenAPI
│   └── config/              configuração do TypeScript
├── infrastructure/
│   ├── docker/              Dockerfiles
│   ├── nginx/               configuração da borda
│   └── scripts/             backup, restauração e certificados
├── docs/
│   ├── adr/                 ADRs detalhados, a partir da seção 23
│   └── runbooks/            procedimentos operacionais
├── .github/workflows/
├── docker-compose.yml
├── pnpm-workspace.yaml
├── README.md
└── PLAN.md
```

A diferença em relação à estrutura sugerida é o pacote `landing`. Ele garante que a prévia do painel use os mesmos componentes da página pública. O JavaScript usa workspaces do pnpm e o Python usa uv.

---

## 7. Multitenancy

### 7.1. Modelo

Banco e schema compartilhados, com `tenant_id` em todas as tabelas de estabelecimento.

| Modelo                                         | Avaliação                                                                                                                     |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Schema compartilhado com `tenant_id` e RLS** | **Escolhido.** Uma migration para todos, custo baixo por tenant e indicadores globais simples. Exige disciplina de isolamento |
| Um schema por tenant                           | Migrations multiplicadas por tenant e catálogo do PostgreSQL inchado com milhares de schemas                                  |
| Um banco por tenant                            | Isolamento máximo, com custo e operação incompatíveis com o plano Inicial                                                     |

### 7.2. Camadas de isolamento

```mermaid
flowchart LR
    A["1. Resolução<br/>hostname ou vínculo"] --> B["2. Autorização<br/>função e permissão"]
    B --> C["3. Aplicação<br/>filtro no repositório"]
    C --> D["4. RLS<br/>política no banco"]
    D --> E["5. FK composta<br/>referência só no mesmo tenant"]
```

Cada camada cobre a falha da anterior. A quinta existe por um motivo específico: **as verificações de FK do PostgreSQL ignoram o RLS**. Sem FK composta, um tenant poderia gravar uma reserva apontando para a quadra de outro.

### 7.3. Resolução do tenant

| Superfície            | Origem do tenant                                       | Validação                                                                                             |
| --------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| LP e API pública      | Hostname                                               | Precisa existir em `tenant_domains` com status `active`                                               |
| Painel                | `tenant_id` no caminho da URL da API                   | Precisa haver vínculo ativo em `tenant_users` para o usuário autenticado, conferido a cada requisição |
| Console da plataforma | `tenant_id` no caminho                                 | O usuário precisa estar em `platform_admins`                                                          |
| Worker                | `tenant_id` gravado no evento pela transação de origem | Não aceita entrada externa                                                                            |
| Webhook               | Referência opaca da conta na URL                       | Assinatura validada com o segredo daquela conta                                                       |

**Hostname confiável.** A API lê o tenant somente do cabeçalho interno `X-Tenant-Host`:

- O Nginx **sempre sobrescreve** esse cabeçalho com `$host` nas requisições externas.
- O SSR o define nas chamadas que faz à API pela rede interna.
- A porta da API não é exposta fora da rede interna.

```mermaid
sequenceDiagram
    autonumber
    participant N as Navegador
    participant X as Nginx
    participant W as web (SSR)
    participant A as API
    participant P as PostgreSQL

    N->>X: GET https://www.arenaalpha.com.br/
    X->>W: repassa com X-Tenant-Host
    W->>A: GET /api/public/site
    A->>P: resolve_tenant(hostname)
    alt domínio ativo
        P-->>A: tenant_id
        A->>P: BEGIN e set_config('app.tenant_id', id, true)
        A->>P: consultas sob RLS
        P-->>A: dados só da Arena Alpha
        A-->>W: payload do site
        W-->>N: HTML completo
    else domínio desconhecido
        P-->>A: nulo
        A-->>W: 404 tenant_not_found
        W-->>N: página neutra com status 404
    end
```

### 7.4. Contexto por transação

- Cada requisição usa uma transação. No início, a API executa `set_config('app.tenant_id', <id>, true)`. O terceiro parâmetro limita o valor à transação, então ele não vaza entre conexões do pool e continua correto com PgBouncer em modo transação.
- Sem contexto definido, as políticas não retornam nenhuma linha. A falha é fechada.
- O valor é definido em um único ponto do `core`. Uma regra de lint proíbe `set_config` em outros lugares.

### 7.5. Row Level Security

Forma da política aplicada a todas as tabelas de tenant (referência para as migrations):

```sql
ALTER TABLE courts ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON courts
  TO app_api, app_worker
  USING (
    tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  )
  WITH CHECK (
    tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  );
```

- **`NULLIF` é necessário.** Depois que uma transação com contexto termina, a mesma conexão lê a variável como string vazia, e a conversão para `uuid` geraria erro.
- **O `SELECT` em volta** permite ao planejador avaliar o valor uma vez por consulta, em vez de uma vez por linha.
- **Views** sobre tabelas de tenant usam `security_invoker = true`. Views materializadas não aplicam RLS e ficam proibidas para dados de tenant.

**Papéis do banco:**

| Papel          | Uso              | Privilégios                                                                                                                                                                                                           |
| -------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_owner`    | Migrations       | Dono das tabelas. A aplicação nunca o utiliza                                                                                                                                                                         |
| `app_api`      | API              | DML sob RLS. `audit_logs` só aceita leitura e inserção                                                                                                                                                                |
| `app_worker`   | Worker           | Igual a `app_api`, mais leitura e atualização de todo o `outbox_events`                                                                                                                                               |
| `app_platform` | Rotas do console | Políticas próprias em tenants, planos, assinaturas e domínios. Nas tabelas de configuração, só atua com o contexto do tenant definido, para criar os dados iniciais e contar as quadras ativas. **Sem acesso a clientes, reservas e pagamentos** |

**Por que não usar `FORCE ROW LEVEL SECURITY`:** com `FORCE`, até o dono fica sujeito às políticas, e um backfill em migration atualizaria zero linhas sem avisar. A proteção equivalente é dupla: a API se recusa a iniciar se o papel conectado for dono das tabelas, superusuário ou `BYPASSRLS`, e o CI verifica o mesmo.

**Consultas anteriores ao contexto.** Resolver o domínio e buscar o usuário no login ocorrem antes de haver tenant. Essas consultas usam funções `SECURITY DEFINER` mínimas, com `search_path` fixo, que retornam só os campos necessários. A lista de vínculos do próprio usuário usa uma política adicional baseada em `app.user_id`. O console usa a mesma técnica em `platform_tenants_without_owner()`, que devolve só os IDs das arenas sem proprietário ativo.

### 7.6. Usuários em mais de um estabelecimento

- `users` é global: um e-mail, uma senha.
- `tenant_users` liga o usuário ao tenant, com função e status próprios.
- O token de acesso identifica **apenas o usuário**. O tenant está na URL do painel (`/t/arenaalpha/agenda`) e no caminho da API.
- Isso permite duas arenas abertas em duas abas e torna a remoção de um funcionário imediata, pois o vínculo é conferido a cada requisição.

### 7.7. Outros pontos de vazamento

| Ponto            | Regra                                                                           |
| ---------------- | ------------------------------------------------------------------------------- |
| Cache            | Toda chave começa com o `tenant_id`                                             |
| Arquivos         | Caminho `tenants/{tenant_id}/...`, gerado pelo backend                          |
| Constraint única | Sempre inclui `tenant_id`, para não revelar que um valor existe em outro tenant |
| Erros            | Recurso de outro tenant responde 404, nunca 403                                 |
| Logs             | Registram `tenant_id`, sem dados pessoais do cliente                            |
| Exportações      | Geradas sob RLS, com URL assinada de curta duração                              |

---

## 8. Domínios e Landing Pages

### 8.1. Tipos de domínio

| Tipo                     | Exemplo                        | Verificação                     | Certificado           |
| ------------------------ | ------------------------------ | ------------------------------- | --------------------- |
| Subdomínio da plataforma | `arenaalpha.plataforma.com.br` | Dispensada, criado pelo sistema | Um curinga para todos |
| Domínio próprio          | `www.arenaalpha.com.br`        | TXT e apontamento DNS           | Um por domínio        |

Regras:

- O hostname é normalizado antes de salvar e de comparar: minúsculas, sem porta, sem ponto final e em punycode.
- Cada tenant tem **um domínio principal**. Os demais respondem com 301 para ele, preservando caminho e parâmetros.
- O subdomínio da plataforma continua existindo depois do domínio próprio, como redirecionamento e rota de emergência.
- Um hostname só pode estar ativo em um tenant. Um índice único parcial garante isso.
- Slugs reservados: `app`, `api`, `www`, `admin`, `dominios`, `mail`, `status`, `cdn`, `suporte`, entre outros. A lista fica em um só lugar no código.
- Trocar o slug gera um novo subdomínio e mantém o antigo como redirecionamento.

### 8.2. Ciclo de vida do domínio próprio

```mermaid
stateDiagram-v2
    [*] --> pending_verification: cadastro
    pending_verification --> verified: TXT confere
    pending_verification --> failed: prazo de 7 dias
    failed --> pending_verification: tentar de novo
    verified --> provisioning: DNS aponta para a plataforma
    provisioning --> verified: DNS deixou de apontar
    provisioning --> active: certificado emitido
    provisioning --> failed: 3 dias sem certificado
    active --> degraded: DNS deixou de apontar
    degraded --> active: DNS corrigido
    degraded --> disabled: 14 dias sem correção
    active --> disabled: remoção ou bloqueio
    disabled --> [*]
```

Fluxo do administrador:

1. Informa o domínio no painel. A raiz e o `www` são cadastrados juntos.
2. Recebe dois registros para criar no provedor de DNS, e um terceiro, opcional, para a raiz:
   - `TXT _quadraai-verify.arenaalpha.com.br` com um token aleatório e único;
   - `CNAME www` apontando para `dominios.plataforma.com.br`.
3. O sistema consulta o DNS e mostra o andamento, com mensagens que indicam o que falta.
4. Com o certificado emitido, o domínio fica ativo e pode ser definido como principal.

**Domínio com falha não derruba a página.** Se o DNS do endereço principal deixa de apontar, ou se o módulo sai do plano, o subdomínio volta a responder sem redirecionar. Quando o problema é resolvido, o endereço próprio volta a ser o principal.

**Domínio raiz** (`arenaalpha.com.br`): muitos provedores não aceitam CNAME na raiz. A orientação padrão é usar `www` como principal e apontar a raiz por registro A para um IP reservado da plataforma, que redireciona para `www`.

**`dominios.plataforma.com.br` existe desde o primeiro dia.** A infraestrutura por trás dele pode mudar sem que as arenas alterem o DNS.

### 8.3. Proteção contra associação indevida

| Ameaça                                           | Controle                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Tenant cadastra domínio alheio                   | O TXT com token por tentativa é obrigatório. Vários tenants podem tentar, só quem comprova ativa |
| Domínio abandonado e reassumido por outra pessoa | Reverificação diária. Quem comprova por último fica com o domínio, se o TXT do dono anterior já saiu do DNS. Com os dois TXT, ninguém troca |
| Cadastro de domínio da própria plataforma        | Lista de bloqueio para `*.plataforma.com.br`                                                     |
| Emissão de certificados em massa                 | Só há emissão para hostname verificado e que já aponta para a plataforma, com até 3 domínios por arena |
| Host desconhecido                                | Conexão TLS recusada ou página neutra com 404. Nunca há tenant padrão                            |

### 8.4. HTTPS e certificados

**Subdomínios:** certificado curinga `*.plataforma.com.br`, emitido por desafio DNS-01. Uma nova arena não depende de emissão.

**Domínios próprios, em duas etapas (ADR-006):**

| Etapa               | Mecanismo                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| MVP, assistido      | Um script emite e renova, com o lego, a partir da lista de domínios prontos. O Nginx carrega o arquivo certo a partir de `$ssl_server_name`, sem recarregar a configuração. A equipe cuida dos alertas e das falhas ([procedimento](docs/runbooks/certificados.md)) |
| Pós-MVP, automático | Caddy com TLS sob demanda, apenas para domínios próprios, atrás de `dominios.plataforma.com.br`                             |

O Caddy consulta um endpoint interno antes de emitir cada certificado e só prossegue com resposta 200 [F3]. Esse endpoint precisa ser local e muito confiável: há relato de indisponibilidade total quando ele estava fora do ar durante uma reinicialização [F4]. Por isso, ele será uma consulta única por índice, sem dependências externas.

**Prazo dos certificados.** A Let's Encrypt anunciou que o padrão passa de 90 para **64 dias em 10/02/2027** e para 45 dias em 2028 [F5]. Consequências para o projeto:

- A renovação é automática desde o primeiro certificado, com cliente compatível com ARI.
- Nenhum agendamento fixo de "a cada 60 dias". Sem ARI, renovar a cerca de 2/3 da validade.
- Há alerta quando faltar menos de 1/4 da validade.
- Limites conferidos em 31/12/2026 [F12]: 50 certificados por domínio registrado e 5 para o mesmo conjunto de nomes a cada 7 dias, e 5 falhas de validação por endereço a cada hora. Renovação na hora indicada pela ARI não conta.

### 8.5. Conteúdo e renderização da LP

O endpoint `GET /api/public/site` devolve um único payload com dados da arena, branding, seções visíveis em ordem e SEO. O SSR percorre as seções e escolhe o componente pelo tipo.

```mermaid
flowchart LR
    S["tenant_landing_sections"] --> V{"Seção visível?"}
    B["branding e dados da arena"] --> P["Payload do site"]
    C["modalidades, quadras,<br/>serviços, estrutura"] --> V
    M["módulos efetivos"] --> V
    V -->|sim| P
    V -->|não| D["Omitida do payload"]
    P --> R["packages/landing<br/>tipo e variante"]
    R --> H["HTML"]
```

Uma seção aparece somente quando **três condições** são verdadeiras: está ativada, seu módulo (se houver) está efetivo e existe conteúdo para mostrar. Uma seção desativada é removida no backend, então seu conteúdo não chega ao navegador.

| Rota da LP                     | Conteúdo                                  | Indexação     |
| ------------------------------ | ----------------------------------------- | ------------- |
| `/`                            | Página principal com as seções            | Sim           |
| `/reservar`                    | Modalidade, quadra, data, horário e dados | Sim           |
| `/reservar/confirmar`          | Resumo, dados da pessoa e envio           | Não           |
| `/reserva?c={token}`           | Consulta e cancelamento                   | Não           |
| `/privacidade`                 | Aviso de privacidade da arena             | Não, até a revisão jurídica |
| `/sitemap.xml` e `/robots.txt` | Gerados por host                          | Não se aplica |

**Templates:** o MVP tem um template, com seções componíveis. Variantes de layout são componentes registrados por tipo de seção. Não existe cópia de template por arena.

**Cache:** a disponibilidade nunca é armazenada em cache compartilhado. O domínio é resolvido a cada visita, em uma consulta por índice, então suspender uma arena vale na hora. O payload do site usa `ETag` baseado em `tenants.config_version`, incrementado na mesma transação de cada alteração. O SSR guarda a última versão de cada endereço, pergunta à API a cada visita se ela ainda vale e a usa também se a API cair. Imagens têm nome único e cache longo.

### 8.6. SEO por domínio

- `title`, `description`, URL canônica no domínio principal, Open Graph e imagem social por tenant.
- Dados estruturados `SportsActivityLocation` com endereço, telefone, horários e coordenadas.
- Valores automáticos quando a arena não preencher, como "Arena Alpha: Beach Tennis e Padel em Campinas".
- `noindex` para tenants suspensos, não publicados ou em demonstração.
- Opção de "página publicada". Antes disso, só a equipe vê a prévia no painel.
- Textos alternativos obrigatórios nas imagens de conteúdo.

### 8.7. Tenant suspenso ou cancelado

| Status                                    | LP                                 | Reservas online | Painel                                           |
| ----------------------------------------- | ---------------------------------- | --------------- | ------------------------------------------------ |
| `trialing`, `active`                      | Normal                             | Sim             | Completo                                         |
| `past_due` (carência, hipótese de 7 dias) | Normal                             | Sim             | Completo, com aviso de cobrança                  |
| `suspended`                               | Página neutra de indisponibilidade | Não             | Somente leitura e tela de assinatura             |
| `cancelled`                               | 404                                | Não             | Exportação dos dados durante o prazo de retenção |

As reservas futuras de um tenant suspenso não são canceladas. A equipe continua vendo a agenda em modo leitura.

---

## 9. Personalização por tenant

### 9.1. Princípios

1. Configuração é dado, validado no backend e isolado por tenant.
2. Toda configuração tem valor inicial seguro. Uma arena nova funciona sem ajustes.
3. Desativar oculta o item e impede novos usos. O histórico permanece.
4. Quem edita vê o efeito antes de salvar, sempre que houver impacto na LP.
5. Toda alteração registra autor, momento, valor anterior e valor novo.

### 9.2. Tabela relacional ou JSONB

| Use coluna ou tabela quando                             | Use JSONB quando                         |
| ------------------------------------------------------- | ---------------------------------------- |
| O valor entra em `WHERE`, `JOIN`, cálculo ou constraint | O valor só é lido em bloco para exibição |
| Há relação com outra tabela                             | O formato varia conforme um tipo         |
| Erro no valor causa prejuízo operacional ou financeiro  | Erro no valor afeta só a aparência       |

| Configuração                                         | Onde fica                                  |
| ---------------------------------------------------- | ------------------------------------------ |
| Modalidades, estruturas, serviços, quadras           | Tabelas relacionais                        |
| Horários, datas especiais, preços, regras de reserva | Tabelas relacionais                        |
| Métodos e política de pagamento                      | Tabelas relacionais                        |
| Módulos, planos, limites, permissões                 | Tabelas relacionais                        |
| Cores, logo, favicon                                 | Colunas de `tenant_branding`               |
| Conteúdo de cada seção da LP                         | JSONB em `tenant_landing_sections.content` |
| Redes sociais                                        | JSONB em `tenant_settings.social_links`    |
| Disponibilidade textual do serviço                   | JSONB em `tenant_services.availability`    |

Todo JSONB tem um esquema Pydantic por tipo, um campo de versão e limite de tamanho. Chaves desconhecidas são rejeitadas. **Dado de regra de negócio em JSONB é motivo para reprovar um PR.**

### 9.3. Modalidades

- `modality_catalog` é global e mantido pelo Super Admin.
- `tenant_modalities` guarda as modalidades da arena, com nome próprio, ícone, ordem e status. Pode apontar para o catálogo ou ser totalmente personalizada.
- Uma quadra atende **uma ou mais modalidades**, por meio de `court_modalities`. Isso difere do campo único pedido inicialmente, porque quadras poliesportivas são comuns.
- Ao desativar uma modalidade, ela some da LP e do fluxo de reserva. Quadras, clientes e reservas permanecem. Antes de confirmar, o painel informa quantas reservas futuras e quadras são afetadas.

### 9.4. Estrutura e serviços

- **Estrutura:** `facility_catalog` traz os itens comuns (vestiário, estacionamento, Wi-Fi). `tenant_facilities` guarda os escolhidos e os criados pela arena, com opção de exibir na LP.
- **Serviços:** cada serviço tem nome, descrição, tipo, forma de preço (`fixed`, `from`, `on_request`, `free`), valor, imagens, disponibilidade, status e ação do botão (WhatsApp ou contato).
- No MVP, serviços são **vitrine**. Contratação, agenda de professor, pacote com saldo e inscrição em torneio pertencem a módulos pós-MVP.

### 9.5. Seções da LP

| Tipo           | Origem do conteúdo           | Módulo exigido | MVP |
| -------------- | ---------------------------- | -------------- | --- |
| `hero`         | Próprio                      | Nenhum         | Sim |
| `about`        | Próprio                      | Nenhum         | Sim |
| `modalities`   | `tenant_modalities`          | Nenhum         | Sim |
| `courts`       | `courts`                     | Nenhum         | Sim |
| `facilities`   | `tenant_facilities`          | Nenhum         | Sim |
| `gallery`      | Mídia escolhida              | Nenhum         | Sim |
| `pricing`      | Preço base e `pricing_rules` | Nenhum         | Sim |
| `services`     | `tenant_services`            | Nenhum         | Sim |
| `testimonials` | Próprio                      | Nenhum         | Sim |
| `faq`          | Próprio                      | Nenhum         | Sim |
| `location`     | `tenant_settings`            | Nenhum         | Sim |
| `contact`      | `tenant_settings`            | Nenhum         | Sim |
| `memberships`  | Planos mensais               | `memberships`  | Não |
| `events`       | Eventos                      | `events`       | Não |

- O `content` guarda título, texto, botões, itens escolhidos e imagens. **Seções ligadas a dados não copiam nomes nem preços:** leem a tabela de origem.
- Botões têm ação de lista fechada: reservar, WhatsApp, rolar até seção ou link externo `https`.
- Textos são simples ou Markdown restrito. HTML, CSS e scripts não são aceitos.
- O administrador ordena por arrastar ou por botões "subir" e "descer", que atendem teclado e leitor de tela.
- Salvar publica imediatamente. Rascunho com publicação separada fica para depois do MVP.

### 9.6. Identidade visual

- Cores primária e secundária são salvas em hexadecimal e aplicadas como variáveis CSS no HTML do SSR.
- O sistema calcula a cor de texto sobre cada cor escolhida para manter contraste AA e avisa quando a combinação for inadequada.
- Fontes vêm de uma lista curta, hospedada pela plataforma.
- Uploads aceitam JPEG, PNG e WebP, com limite proposto de 10 MB. O worker valida o conteúdo real, remove metadados EXIF e gera tamanhos menores. SVG não é aceito, pelo risco de script embutido.

### 9.7. Regras operacionais

Os horários têm três níveis. O mais específico vence:

1. **Data especial** (`special_dates`): fechado ou com horário próprio, para uma quadra ou para toda a arena. A data da quadra vence a da arena.
2. **Horário da quadra** (`operating_schedules` com `court_id`): se existir para a quadra, substitui a semana inteira dela.
3. **Horário da arena** (`operating_schedules` sem `court_id`).

- Intervalos são representados por **várias faixas no mesmo dia**. Exemplo: 08:00–12:00 e 14:00–23:00.
- Faixas podem passar da meia-noite. Sexta das 14:00 à 01:00 é gravada como minuto 840 a 1500 da sexta.
- Feriados nacionais aparecem como sugestão. A arena decide se fecha.

As regras de reserva ficam em `booking_rules`: uma linha padrão por tenant e linhas opcionais por quadra. Na linha da quadra, campo nulo significa "usar o padrão".

| Regra                               | Valor inicial proposto              |
| ----------------------------------- | ----------------------------------- |
| Duração mínima, máxima e incremento | 60, 180 e 30 min                    |
| Intervalo entre inícios oferecidos  | 60 min                              |
| Intervalo de preparo entre reservas | 0 min                               |
| Antecedência mínima e máxima        | 1 h e 30 dias                       |
| Tolerância de atraso                | 15 min                              |
| Aprovação manual                    | Não                                 |
| Prazo para responder ao pedido      | 12 h, limitado ao início da reserva |
| Cancelamento gratuito até           | 24 h antes                          |
| Reagendamento até                   | 24 h antes, 1 vez                   |

### 9.8. Módulos: três conceitos separados

| Conceito        | Pergunta                             | Onde fica                          | Quem controla       |
| --------------- | ------------------------------------ | ---------------------------------- | ------------------- |
| **Disponível**  | Está no plano ou foi concedido?      | `plan_modules` e `tenant_features` | Super Admin         |
| **Ativado**     | O administrador quer usar?           | `tenant_modules`                   | Administrador       |
| **Operacional** | Há dados e configuração suficientes? | Calculado, nunca armazenado        | Resultado dos dados |

```mermaid
flowchart TD
    I["Uso do módulo"] --> O{"tenant_features<br/>tem exceção válida?"}
    O -->|"bloqueado"| N1["Indisponível"]
    O -->|"concedido"| E{"Ativado em<br/>tenant_modules?"}
    O -->|"sem exceção"| P{"Está em<br/>plan_modules?"}
    P -->|não| N1
    P -->|sim| E
    E -->|não| N2["Desativado"]
    E -->|sim| R{"Pré-requisitos<br/>atendidos?"}
    R -->|não| N3["Configuração pendente<br/>mostra o que falta"]
    R -->|sim| Y["Operacional"]
```

- Tentar ativar um módulo indisponível retorna `403 module_not_in_plan`. O backend decide, e a interface só reflete.
- A API do painel devolve os três valores e a lista de pendências de cada módulo.
- As rotas de um módulo declaram essa exigência em um único ponto, por dependência do FastAPI.

| Módulo                                   | Pré-requisitos operacionais                      |
| ---------------------------------------- | ------------------------------------------------ |
| `online_booking`                         | Uma quadra ativa com modalidade, horário e preço, e uma forma de pagamento ativa |
| `recurring`                              | Uma quadra ativa                                 |
| `staff`                                  | Nenhum                                           |
| `finance`                                | Um método de pagamento ativo                     |
| `online_payments`                        | Conta de gateway conectada e válida              |
| `whatsapp`                               | Número verificado e modelos aprovados            |
| `auto_notifications`                     | E-mail de contato da arena                       |
| `custom_domain`                          | Nenhum                                           |
| `advanced_reports`                       | Nenhum                                           |
| `lp_advanced`                            | Nenhum                                           |
| `memberships`, `events`, `championships` | Definidos quando o módulo for especificado       |

**Nomes sugeridos na especificação.** `tenant_features` e `tenant_modules` foram mantidas com papéis distintos: a primeira guarda exceções dadas pela plataforma, e a segunda, a escolha da arena. Quem escreve em uma não escreve na outra.

**Dependências.** `online_payments` exige `finance`. A API impede ativar sem a dependência e avisa ao desativar a base.

### 9.9. Mudança de plano

- **Upgrade:** módulos ficam disponíveis na hora, mas não se ativam sozinhos.
- **Downgrade:** o módulo perdido fica indisponível e seus dados permanecem. Ao recontratar, tudo volta.
- **Acima do limite:** nada é apagado nem desativado automaticamente. A arena não cria nem reativa itens até voltar ao limite. O painel mostra "5 de 3 quadras".
- **Concorrência:** a verificação de limite trava a linha do tenant na mesma transação da criação, para que duas requisições simultâneas não ultrapassem o limite.

### 9.10. Histórico e edição simultânea

- `audit_logs` guarda as diferenças das configurações. Não há tabela de versão para cada entidade.
- Registros de configuração têm coluna `version`. O painel envia a versão lida, e a API responde `409 version_conflict` se outra pessoa salvou antes.

---

## 10. Perfis e permissões

### 10.1. Perfis

| Perfil                       | Como é identificado               | Autenticação            |
| ---------------------------- | --------------------------------- | ----------------------- |
| Super Admin                  | Linha em `platform_admins`        | Senha e TOTP            |
| Proprietário da arena        | `tenant_users` com função `owner` | Senha                   |
| Administrador e funcionários | `tenant_users` com outra função   | Senha                   |
| Cliente                      | `customers`, sem usuário          | Link seguro por reserva |

Super Admin **não** é uma função de tenant. As duas autorizações usam rotas, dependências e papéis de banco diferentes.

### 10.2. RBAC

- `permissions` é um catálogo global, definido em código e sincronizado por migration.
- `roles` pertence ao tenant. Cada arena recebe cópias dos modelos iniciais e pode ajustar todas, menos `owner`.
- Cada vínculo tem **uma** função. Isso cobre os casos descritos e evita somar permissões de várias origens.
- Criar funções além dos modelos depende do módulo `staff`. Editar as áreas de acesso dos modelos é possível em todos os planos.

| Permissão                                           | owner | admin | recepção | financeiro |
| --------------------------------------------------- | :---: | :---: | :------: | :--------: |
| `schedule.read`                                     |   ✔   |   ✔   |    ✔     |     ✔      |
| `reservations.read`                                 |   ✔   |   ✔   |    ✔     |     ✔      |
| `reservations.write`                                |   ✔   |   ✔   |    ✔     |            |
| `reservations.approve`                              |   ✔   |   ✔   |    ✔     |            |
| `reservations.override_rules`                       |   ✔   |   ✔   |          |            |
| `customers.read`                                    |   ✔   |   ✔   |    ✔     |     ✔      |
| `customers.write`                                   |   ✔   |   ✔   |    ✔     |            |
| `customers.export`                                  |   ✔   |   ✔   |          |            |
| `courts.manage`                                     |   ✔   |   ✔   |          |            |
| `catalog.manage` (modalidades, serviços, estrutura) |   ✔   |   ✔   |          |            |
| `finance.read`                                      |   ✔   |   ✔   |          |     ✔      |
| `payments.record`                                   |   ✔   |   ✔   |    ✔     |     ✔      |
| `payments.refund`                                   |   ✔   |   ✔   |          |     ✔      |
| `reports.read`                                      |   ✔   |   ✔   |          |     ✔      |
| `landing.manage`                                    |   ✔   |   ✔   |          |            |
| `settings.manage`                                   |   ✔   |   ✔   |          |            |
| `modules.manage`                                    |   ✔   |   ✔   |          |            |
| `staff.manage`                                      |   ✔   |   ✔   |          |            |
| `domains.manage`                                    |   ✔   |   ✔   |          |            |
| `billing.manage`                                    |   ✔   |       |          |            |
| `audit.read`                                        |   ✔   |   ✔   |          |            |

### 10.3. Regras

- A arena tem sempre ao menos um `owner` ativo.
- Ninguém altera a própria função nem concede permissão que não possui.
- `reservations.override_rules` permite reservar fora da antecedência ou do horário. **Nunca permite sobrepor reservas.**
- A navegação do painel resulta da interseção entre módulos efetivos e permissões. Ocultar o menu é conveniência, e a proteção está na API.
- Todo endpoint do painel declara uma permissão. Um teste percorre as rotas e falha se alguma não declarar.

### 10.4. Painel administrativo

| Seção                | Permissão           | Módulo             | Conteúdo no MVP                                                         |
| -------------------- | ------------------- | ------------------ | ----------------------------------------------------------------------- |
| Dashboard            | `schedule.read`     | Nenhum             | Reservas do dia, pedidos pendentes, ocupação, checklist de configuração |
| Agenda               | `schedule.read`     | Nenhum             | Dia e semana por quadra, criação rápida, bloqueios                      |
| Reservas             | `reservations.read` | Nenhum             | Lista, filtros, detalhe, ações                                          |
| Quadras              | `courts.manage`     | Nenhum             | Cadastro, fotos, preços, horários próprios                              |
| Modalidades          | `catalog.manage`    | Nenhum             | Catálogo e personalizadas                                               |
| Clientes             | `customers.read`    | Nenhum             | Lista, detalhe, histórico                                               |
| Funcionários         | `staff.manage`      | Nenhum             | Convites, funções, status                                               |
| Serviços             | `catalog.manage`    | Nenhum             | Cadastro da vitrine                                                     |
| Estrutura e recursos | `catalog.manage`    | Nenhum             | Catálogo e personalizados                                               |
| Financeiro           | `finance.read`      | `finance`          | Pagamentos registrados e pendências                                     |
| Relatórios           | `reports.read`      | `advanced_reports` | Pós-MVP                                                                 |
| Landing Page         | `landing.manage`    | Nenhum             | Identidade, seções, SEO, prévia                                         |
| Configurações        | `settings.manage`   | Nenhum             | Dados, horários, regras, pagamentos, módulos, histórico                 |
| Domínios             | `domains.manage`    | Nenhum             | Subdomínio e domínio próprio                                            |
| Plano e assinatura   | `billing.manage`    | Nenhum             | Plano, uso dos limites, vencimento                                      |

**Diretrizes de interface:**

- No celular, a agenda abre na lista do dia. Em telas largas, abre em colunas por quadra.
- Criar uma reserva a partir de um horário livre deve exigir no máximo três toques, além dos dados do cliente.
- Um checklist inicial leva a arena até a publicação: dados, modalidade, quadra, horário, preço, identidade e publicar.
- Estados vazios, de carregamento e de erro são parte da entrega de cada tela.

---

## 11. Reservas

### 11.1. Fluxo do cliente

1. Abre a LP e toca em "Reservar".
2. Escolhe a modalidade. O passo é pulado se houver só uma.
3. Escolhe a quadra ou "qualquer quadra".
4. Escolhe a data.
5. Vê os horários livres, com duração e preço.
6. Informa nome e celular, e aceita a política da arena. O e-mail é opcional e só aparece se a arena envia mensagens.
7. Escolhe a forma de pagamento entre as aceitas.
8. Confirma a reserva ou envia o pedido.
9. Vê o resultado, o link da reserva e as instruções de pagamento. Se informou e-mail, também recebe a mensagem.

A tela final mostra o link para copiar e um botão para enviá-lo pelo WhatsApp.

O fluxo inteiro funciona **sem JavaScript**: cada escolha é um link, e o envio é um formulário comum. O segredo do link vai depois do "?", porque os registros de acesso guardam só o caminho.

### 11.2. Estados

```mermaid
stateDiagram-v2
    [*] --> pending_approval: exige aprovação
    [*] --> awaiting_payment: exige pagamento online
    [*] --> confirmed: automática
    pending_approval --> confirmed: aprovada
    pending_approval --> awaiting_payment: aprovada e exige pagamento
    pending_approval --> rejected: recusada
    pending_approval --> expired: prazo esgotado
    pending_approval --> cancelled: cliente desiste
    awaiting_payment --> confirmed: pagamento aprovado
    awaiting_payment --> expired: prazo esgotado
    awaiting_payment --> cancelled: cancelada
    confirmed --> cancelled: cancelada
    confirmed --> completed: horário encerrado
    confirmed --> no_show: ausência registrada
    completed --> no_show: correção da equipe
    no_show --> completed: correção da equipe
```

| Estado                                              | Ocupa o horário |
| --------------------------------------------------- | --------------- |
| `pending_approval`, `awaiting_payment`, `confirmed` | Sim             |
| `completed`, `no_show`                              | Sim, no passado |
| `rejected`, `expired`, `cancelled`                  | Não             |

- `awaiting_payment` só é usado com pagamento online (pós-MVP). No MVP, uma reserva com PIX manual fica `confirmed`, com pagamento pendente. A arena que quiser conferir antes usa a aprovação manual.
- O status da reserva e o status do pagamento são independentes.
- **Reagendar** mantém a mesma reserva, troca o período ou a quadra, recalcula o preço e registra o anterior no histórico.
- A API devolve em `actions` o que dá para fazer com a reserva agora, já filtrado pelas permissões. O painel não repete essas regras.
- Toda transição passa por uma única função, que valida a origem e o destino e grava o histórico.

### 11.3. Prevenção de conflitos

Reservas e bloqueios ficam em tabelas diferentes, e uma constraint de exclusão só atua dentro de uma tabela. Por isso, tudo que ocupa uma quadra grava também uma linha em **`court_allocations`**, onde está a única constraint de conflito:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE court_allocations
  ADD CONSTRAINT court_allocations_no_overlap
  EXCLUDE USING gist (court_id WITH =, period WITH &&);
```

Vantagens dessa tabela:

- Reserva contra reserva e reserva contra bloqueio usam a mesma garantia.
- O tempo de preparo entra no período da alocação, sem alterar o horário mostrado ao cliente.
- A futura quadra composta grava uma alocação para cada parte, sem mudar o mecanismo.
- Ela contém só ocupações vigentes. Cancelar remove a linha, e o histórico fica na reserva. A tabela permanece pequena.

Os intervalos são fechados no início e abertos no fim (`[18:00, 19:00)`), então reservas em sequência não conflitam.

```mermaid
sequenceDiagram
    autonumber
    participant C1 as Cliente 1
    participant C2 as Cliente 2
    participant A as API
    participant P as PostgreSQL

    par ao mesmo tempo
        C1->>A: POST reserva 18:00 a 19:00
    and
        C2->>A: POST reserva 18:00 a 19:00
    end
    A->>P: T1 grava reserva e alocação
    A->>P: T2 grava reserva e alocação
    Note over P: T2 espera o fim de T1
    P-->>A: T1 confirmada
    A-->>C1: 201 Created
    P-->>A: T2 falha com 23P01
    A-->>C2: 409 slot_unavailable
    Note over C2: a tela recarrega os horários
```

**Passos da criação, em uma transação:**

1. Conferir a `Idempotency-Key`. Uma repetição devolve a resposta original.
2. Carregar a quadra, as regras efetivas e a modalidade, e validar status, duração, antecedência e horário de funcionamento.
3. Calcular o preço no servidor. O valor enviado pelo navegador serve só para detectar mudança: se diferir, retorna `409 price_changed`.
4. Travar a linha da quadra. Quem disputa o mesmo horário espera a vez, em vez de falhar no meio.
5. Expirar pedidos vencidos que ocupem aquele período, sem depender do worker.
6. Localizar ou criar o cliente pelo celular.
7. Inserir reserva, alocação, histórico e evento no outbox.
8. Confirmar. O erro `23P01` vira `409 slot_unavailable`.

A trava só organiza a fila e evita impasse entre transações: a garantia continua sendo a constraint. Quando mais de uma linha é travada, a ordem é sempre a reserva e depois as quadras, pelo identificador.

**Quais regras valem para quem:**

| Regra                                     | Cliente | Equipe                                                    |
| ----------------------------------------- | ------- | --------------------------------------------------------- |
| Conflito com reserva, bloqueio ou preparo | Sempre  | Sempre                                                    |
| Quadra ativa e modalidade atendida        | Sempre  | Sempre                                                    |
| Duração e horário de funcionamento        | Sempre  | Sim, salvo com `reservations.override_rules`              |
| Antecedência e inícios oferecidos         | Sempre  | Não se aplicam                                            |
| Aprovação                                 | Se exigida | Não. A reserva da equipe nasce confirmada              |
| Momento                                   | Futuro  | O jogo precisa terminar no futuro, então cabe quem já chegou |

### 11.4. Cálculo da disponibilidade

Entrada: tenant, data, modalidade, quadra opcional e duração.

1. Seleciona as quadras ativas que atendem à modalidade.
2. Obtém as faixas de funcionamento do dia, conforme a prioridade da seção 9.7. Inclui a faixa do dia anterior que passou da meia-noite.
3. Gera os inícios possíveis conforme o intervalo configurado, no fuso do tenant.
4. Remove os que não cabem na faixa ou violam a antecedência.
5. Remove os que se sobrepõem às alocações, considerando o tempo de preparo.
6. Calcula o preço de cada opção.

A função é pura: recebe os dados e devolve a lista. A consulta ao banco é uma só para todas as quadras do dia. A resposta pública informa apenas o que está livre, sem dizer quem reservou.

### 11.5. Fuso horário

- Cada tenant tem um fuso IANA, como `America/Sao_Paulo` ou `America/Manaus`.
- O banco guarda instantes em `timestamptz`. A API usa ISO 8601 com deslocamento.
- Horários de funcionamento são locais. A conversão usa a base de fusos, sem deslocamento fixo, para continuar correta se o horário de verão voltar.

### 11.6. Preço

1. Cada quadra tem um preço base por hora.
2. `pricing_rules` define exceções por dia da semana, faixa, modalidade, quadra e vigência.
3. Em cada trecho da reserva vale a regra de maior `priority`. No empate, vence a mais específica (quadra, depois modalidade) e, por fim, a mais recente.
4. A reserva é dividida nos limites das regras. Cada trecho é proporcional aos minutos. O arredondamento para centavos ocorre só no total.
5. O resultado e sua composição são gravados na reserva. Mudar a tabela depois não altera reservas existentes.

> **Exemplo:** base de R$ 100/h e regra de R$ 140/h após as 18:00. Uma reserva das 17:30 às 19:00 custa 0,5 h × R$ 100 + 1 h × R$ 140 = **R$ 190,00**.

### 11.7. Cancelamento e reagendamento

- A política vigente é copiada para a reserva na criação. Mudanças posteriores não afetam o que o cliente aceitou.
- O cliente cancela pelo link até o prazo. Depois disso, a tela orienta a falar com a arena.
- A equipe cancela a qualquer momento e informa o motivo.
- Havendo pagamento, o sistema mostra o valor a devolver conforme a política. No MVP, a devolução é feita fora do sistema e registrada nele.
- A política da arena não afasta direitos do consumidor. O texto padrão precisa de revisão jurídica (Q8).

### 11.8. Horário fixo semanal

Versão proposta para antecipação, criada somente pelo painel:

- `recurring_reservations` guarda quadra, cliente, modalidade, primeira data, horário, duração, preço e vigência. O dia da semana é o da primeira data, que fica a no máximo 90 dias.
- O sistema gera reservas comuns para as próximas 8 semanas. O worker mantém essa janela de hora em hora.
- O preço de cada jogo é o combinado na criação. Mudar a tabela de preços depois não altera a série. Os jogos não têm sinal.
- Cada ocorrência é uma reserva normal, com alocação própria. A proteção contra conflitos não muda.
- Na criação, o painel lista as datas em conflito, e a equipe escolhe pulá-las ou desistir. Se os conflitos mudarem antes de confirmar, a API recusa e mostra a lista nova.
- Também conta como conflito a data que outra série mais antiga ainda vai gerar. Assim, duas séries não disputam o mesmo horário fora da janela.
- Um conflito descoberto na geração não derruba a série. A data é pulada, com o motivo, e o painel mostra um aviso até alguém marcar que já falou com o cliente.
- Encerrar a série cancela as ocorrências futuras e preserva as passadas. A equipe pode encerrar agora ou escolher a última data.
- Com o módulo `recurring` desligado, nada novo é criado nem gerado. Consultar e encerrar continuam liberados.
- Enquanto a série ainda vai gerar jogos, a quadra não pode ser arquivada nem o cliente anonimizado.
- Ficam de fora: cobrança mensal automática, pausa, descontos e autoatendimento.

### 11.9. Reservas falsas

O cliente não tem conta, então o endpoint público é um alvo. Controles do MVP:

- Limite de requisições por IP e por celular.
- Limite de reservas futuras em aberto por celular (hipótese: 3, configurável pela arena).
- Barreira anti-robô invisível, validada no backend, sem serviço de fora. Junto com o preço, a API emite um **bilhete** cifrado, preso à arena, que vale de 2 segundos a 2 horas e cria no máximo uma reserva. O formulário também tem um campo que ninguém vê: quem o preenche é um programa.
- Modo de aprovação manual.
- Bloqueio de cliente pela arena. Celular bloqueado e limite de reservas em aberto dão a mesma resposta, para quem digita o número de outra pessoa não descobrir nada sobre ela.

A confirmação do celular por código fica para depois do MVP, junto com a integração de WhatsApp.

---

## 12. Financeiro e notificações

### 12.1. Dois fluxos que não se misturam

|                  | Assinatura do SaaS                       | Pagamento da reserva      |
| ---------------- | ---------------------------------------- | ------------------------- |
| Quem paga        | Arena                                    | Cliente final             |
| Quem recebe      | Plataforma                               | Arena                     |
| Tabelas          | `subscriptions`, `subscription_invoices` | `payments`                |
| Conta no gateway | Da plataforma                            | **Da própria arena**      |
| Quem vê          | Super Admin e proprietário               | Equipe com `finance.read` |
| Módulo de código | `platform`                               | `finance`                 |

O dinheiro da reserva vai direto para a conta da arena. A plataforma não o recebe nem repassa. Isso reduz a exposição regulatória, fiscal e de estornos. Qualquer mudança, como cobrar comissão por reserva, exige análise jurídica prévia (Q7).

### 12.2. Pagamentos no MVP

- A arena escolhe os métodos aceitos: PIX, dinheiro, crédito, débito e pagamento presencial.
- Escolhe também a política: no local, sinal (percentual ou valor fixo) ou integral.
- Com PIX, a tela final mostra a chave, o valor e o favorecido.
- A equipe registra pagamentos e estornos. O saldo da reserva é calculado, não digitado.
- **Lançamentos não são editados nem apagados.** Um erro é corrigido com cancelamento e novo lançamento, ambos auditados.

| Situação financeira (calculada) | Condição                            |
| ------------------------------- | ----------------------------------- |
| `unpaid`                        | Nada recebido                       |
| `partial`                       | Recebido menor que o total          |
| `paid`                          | Recebido igual ou maior que o total |
| `refunded`                      | Todo o valor recebido foi devolvido |

**Pendências.** São as reservas em que o dinheiro não fecha. Uma regra só, no banco, serve para a reserva aberta e para a lista:

| Pendência   | Quando                                                                            | Valor                    |
| ----------- | --------------------------------------------------------------------------------- | ------------------------ |
| A devolver  | Cancelada com dinheiro recebido, ou paga e depois reagendada por um preço menor   | O que passou do devido   |
| A receber   | O jogo já começou e não foi pago por inteiro                                      | O que falta              |
| Sinal       | Jogo confirmado, ainda por vir, com menos que o sinal combinado                   | O que falta do sinal     |

- Jogos anteriores à ativação do módulo não viram dívida: antes dele ninguém registrava pagamentos. Se alguém registrar parte do valor de um deles, o resto passa a ser acompanhado.
- Quem tem `payments.refund` pode tirar uma reserva das pendências sem receber ou sem devolver. Um lançamento novo, o cancelamento da reserva ou a mudança do total trazem a conta de volta.
- O sistema não decide se a arena devolve o valor de um cancelamento tardio. Ele mostra se a reserva foi cancelada dentro ou fora do prazo.

### 12.3. Pagamentos online (pós-MVP)

O domínio depende de uma interface, e cada provedor é um adaptador:

| Operação de `PaymentProvider` | Função                                               |
| ----------------------------- | ---------------------------------------------------- |
| `create_charge`               | Cria a cobrança e devolve QR Code ou link            |
| `get_charge`                  | Consulta a situação para conciliação                 |
| `refund`                      | Solicita estorno total ou parcial                    |
| `verify_webhook`              | Valida a origem da notificação                       |
| `parse_event`                 | Converte o evento do provedor para o formato interno |

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant G as Gateway

    C->>A: cria reserva
    A->>P: awaiting_payment, alocação e evento
    A-->>C: reserva criada
    W->>G: create_charge com chave de idempotência
    G-->>W: QR Code
    W->>P: salva cobrança
    C->>A: consulta a reserva
    A-->>C: QR Code
    C->>G: paga
    G->>A: webhook
    A->>A: valida assinatura
    A->>P: grava evento único
    A-->>G: 200
    W->>G: get_charge
    G-->>W: aprovado, valor confere
    W->>P: pagamento pago e reserva confirmada
```

Regras:

- O webhook só avisa. O valor e o status são confirmados por consulta ao provedor.
- Eventos têm identificador único por provedor. Repetições são ignoradas.
- Uma conciliação periódica encontra cobranças pagas sem webhook.
- **Pagamento após a expiração:** o sistema tenta recuperar o horário. Se já estiver ocupado, abre uma pendência de estorno e avisa a arena e o cliente.
- Dados de cartão nunca passam pelos servidores da plataforma. Usa-se a página ou o componente do provedor.

### 12.4. Provedores

| Uso                    | Recomendação              | Motivo                                                                                                                      |
| ---------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Assinatura do SaaS     | **Asaas**                 | Tem API de assinaturas e oferta de Pix Automático nelas [F6]. O webhook é validado pelo cabeçalho `asaas-access-token` [F7] |
| Reserva                | **Mercado Pago** primeiro | A arena conecta a própria conta por OAuth, sem entregar chaves. O token vale 180 dias por padrão e é renovável [F8]         |
| Reserva, segunda opção | Asaas                     | Atende arenas que já o utilizam                                                                                             |

A comparação final depende de cotação de taxas e de um teste em sandbox no início da Fase 6. Tokens de gateway são cifrados na aplicação e renovados com folga. Uma falha de renovação avisa a arena e deixa o módulo como "configuração pendente".

### 12.5. Assinatura do SaaS

- **MVP:** o Super Admin registra plano, vencimento e status. A cobrança ocorre fora do sistema.
- **Fase 6:** assinatura no Asaas, com faturas sincronizadas por webhook.
- Passagem automática de `past_due` para `suspended` após a carência, com avisos prévios.
- Preço contratado fica na assinatura. Alterar o preço do plano não muda contratos existentes.

### 12.6. Relatórios financeiros

- **MVP:** recebido por período e método, pendências e histórico por reserva.
- **Pós-MVP:** receita por quadra, modalidade e faixa de horário, taxa de ocupação, cancelamentos, clientes frequentes e exportação CSV.
- Os relatórios usam o fuso da arena e distinguem data da reserva de data do pagamento.

### 12.7. Notificações

| Evento                                   | Cliente | Equipe                             | MVP                  |
| ---------------------------------------- | ------- | ---------------------------------- | -------------------- |
| Pedido de reserva                        | E-mail  | Painel e e-mail                    | Sim                  |
| Reserva confirmada                       | E-mail  | Painel. E-mail opcional, desligado | Sim                  |
| Pedido recusado ou vencido               | E-mail  | Painel, quando vence               | Sim                  |
| Reserva cancelada                        | E-mail  | Painel e e-mail, se foi o cliente  | Sim                  |
| Reserva com novo horário                 | E-mail  | Não                                | Sim                  |
| Lembrete                                 | E-mail  | Não                                | Sim                  |
| Horário fixo criado ou encerrado         | E-mail  | Não                                | Sim                  |
| Data de horário fixo que ficou sem jogo  | Não     | Painel e e-mail                    | Sim                  |
| Pagamento aprovado ou pendente           | E-mail  | Painel                             | Com pagamento online |

- **Painel:** o sino mostra o que o cliente fez e o que o sistema fez sozinho. O que a própria equipe fez não vira aviso. Recebe quem tem vínculo ativo e `reservations.read`, e cada pessoa tem a sua marca de lido.
- **E-mail:** sai com o módulo `auto_notifications` ligado e o e-mail de contato da arena preenchido. Os avisos do painel não dependem do módulo.
- Cada arena escolhe quais e-mails saem e a antecedência do lembrete, de 1 a 72 horas (padrão: 24). A confirmação ao cliente não pode ser desligada.
- O remetente é um endereço da plataforma com o nome da arena, e o `Reply-To` é o e-mail dela. Os e-mails da equipe vão para esse mesmo endereço. SPF, DKIM e DMARC são configurados no domínio da plataforma.
- Os modelos são da plataforma. A arena só acrescenta um recado curto à confirmação e ao lembrete.
- O conteúdo é lido na hora do envio. Se a reserva mudou de estado enquanto isso, o e-mail antigo não sai. Com dois reagendamentos seguidos, só o último avisa.
- O lembrete não sai para quem já recebeu, depois da hora de lembrar, outro e-mail com o horário certo. Quem não foi avisado de uma mudança recebe o lembrete.
- Reenvio não duplica: há chave única por acontecimento e destinatário. No lembrete, a chave leva o horário do jogo.

**WhatsApp:**

- **MVP:** links `wa.me` com mensagem pronta, enviados por uma pessoa a partir da reserva. Sem custo nem integração, e sem depender de módulo. O link da reserva só entra na mensagem de quem tem `reservations.write`, porque ele permite cancelar.
- **Pós-MVP:** somente a API oficial. Bibliotecas que automatizam o WhatsApp Web ficam proibidas pelo risco de bloqueio do número da arena.
- Desde julho de 2025, a Meta cobra por mensagem. Modelos de utilidade são gratuitos dentro da janela de atendimento aberta [F9]. Fontes de terceiros indicam cerca de US$ 0,008 por mensagem de utilidade no Brasil em 2026 [F10], valor a confirmar na tabela oficial.
- O custo é variável, então o plano define uma franquia, e o sistema mede o consumo por tenant.

---

## 13. Banco de dados

### 13.1. Convenções

- **Chave primária:** `id uuid DEFAULT uuidv7()`. É ordenada no tempo e não revela volume de negócio.
- **Tabelas de tenant (T):** têm `tenant_id uuid NOT NULL REFERENCES tenants(id)`, `UNIQUE (tenant_id, id)` quando são referenciadas e a política da seção 7.5.
- **FK entre tabelas de tenant:** sempre `(tenant_id, x_id) REFERENCES x (tenant_id, id)`.
- **Tempo:** `created_at` e `updated_at timestamptz NOT NULL DEFAULT now()` em todas. Não são repetidos nas tabelas abaixo.
- **Dinheiro:** `integer` em centavos, com sufixo `_cents` e `CHECK (>= 0)`.
- **Enumerações:** `text` com `CHECK`, mais fácil de evoluir que `ENUM`.
- **Remoção:** cadastros usam `archived_at`. Exclusão física só pela política de retenção.
- **Índices:** começam por `tenant_id`, exceto quando a consulta parte de outra chave única.

Legenda: **G** = global, **T** = tabela de tenant com RLS, **\*** = pós-MVP. `?` indica coluna que aceita nulo.

### 13.2. Correspondência com a especificação

| Nome sugerido                                | Decisão                                                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `court_types`                                | Substituída por `modality_catalog`, `tenant_modalities` e `court_modalities`                                                                   |
| `tenant_operating_hours`, `operating_hours`  | Unificadas em `operating_hours`                                                                                                                |
| `payment_methods`, `tenant_payment_settings` | `tenant_payment_methods` (métodos) e `tenant_payment_settings` (política)                                                                      |
| `tenant_features`                            | Mantida, com exceções concedidas ou bloqueadas pela plataforma                                                                                 |
| `tenant_modules`                             | Mantida, com a escolha do administrador                                                                                                        |
| Demais                                       | Mantidas com o nome sugerido                                                                                                                   |
| Novas                                        | `court_allocations`, `booking_rules`, `special_dates`, `modules`, `plan_modules`, `plan_limits`, `media_assets`, `outbox_events`, entre outras |

### 13.3. Plataforma e planos

**`tenants` (G).** Cadastro do estabelecimento. A API do tenant lê somente a própria linha, por política com `id = app.tenant_id`.

| Coluna                   | Tipo         | Observação                                                                     |
| ------------------------ | ------------ | ------------------------------------------------------------------------------ |
| `id`                     | uuid         | PK                                                                             |
| `slug`                   | text         | UNIQUE. `CHECK` de formato, 3 a 40 caracteres                                  |
| `name`                   | text         | Nome comercial                                                                 |
| `legal_name`, `document` | text?        | Razão social e CPF ou CNPJ. `document` é texto, por causa do CNPJ alfanumérico |
| `status`                 | text         | `active`, `suspended`, `cancelled`                                             |
| `published_at`           | timestamptz? | Nulo enquanto a LP não estiver publicada                                       |
| `config_version`         | bigint       | Incrementado a cada mudança que afeta a LP                                     |

O status comercial (`trialing`, `past_due`) fica em `subscriptions`. `tenants.status` é o estado de acesso e só muda pelo console. O privilégio de escrita da API se limita às colunas `name`, `slug`, `legal_name`, `document`, `published_at` e `config_version`.

**`plans` (G).** `id`, `code` UNIQUE, `name`, `description`, `price_cents?` (nulo até a validação de mercado), `is_active`, `position`, `version`. O nome é único, sem diferenciar maiúsculas.

**`modules` (G).** `key` text PK, `name`, `description`, `is_core` boolean, `depends_on` text? FK para `modules`. Definida em código e sincronizada por migration.

**`plan_modules` (G).** PK (`plan_id`, `module_key`). A existência da linha torna o módulo disponível.

**`plan_limits` (G).** PK (`plan_id`, `limit_key`), `limit_value` integer?. Nulo significa sem limite. Chaves iniciais: `active_courts`, `staff_users`, `whatsapp_messages`.

**`subscriptions` (T).** O tenant lê. Só `app_platform` escreve.

| Coluna                                       | Tipo         | Observação                                                           |
| -------------------------------------------- | ------------ | -------------------------------------------------------------------- |
| `id`, `tenant_id`                            | uuid         | Índice único parcial em `tenant_id` enquanto `status <> 'cancelled'` |
| `plan_id`                                    | uuid         | FK `plans`                                                           |
| `status`                                     | text         | `trialing`, `active`, `past_due`, `suspended`, `cancelled`           |
| `contracted_price_cents`                     | integer      | Preço acordado                                                       |
| `current_period_start`, `current_period_end` | date         |                                                                      |
| `trial_ends_on`, `cancelled_at`              | date?, timestamptz? | O teste acaba em um dia do calendário da arena                |
| `internal_note`                              | text?        | Só `app_platform` lê                                                 |
| `version`                                    | integer      | Controle de edição simultânea                                        |
| `provider`, `provider_subscription_id`       | text?        | Pós-MVP                                                              |

**`subscription_invoices` (T)\*.** `subscription_id`, `amount_cents`, `due_date`, `status`, `paid_at?`, `provider_invoice_id?` UNIQUE por provedor.

**`tenant_features` (T).** Exceções da plataforma. O tenant só lê.

| Coluna                 | Tipo         | Observação                                        |
| ---------------------- | ------------ | ------------------------------------------------- |
| `id`, `tenant_id`      | uuid         |                                                   |
| `module_key`           | text?        | FK `modules`                                      |
| `limit_key`            | text?        | `CHECK (num_nonnulls(module_key, limit_key) = 1)` |
| `effect`               | text?        | `grant` ou `deny`, quando for módulo              |
| `limit_value`          | integer?     | Quando for limite                                 |
| `expires_at`           | timestamptz? | Concessão temporária                              |
| `reason`, `created_by` | text, uuid   | Obrigatórios                                      |

UNIQUE (`tenant_id`, `module_key`) e UNIQUE (`tenant_id`, `limit_key`).

**`tenant_modules` (T).** PK (`tenant_id`, `module_key`), `enabled` boolean, `updated_by` uuid.

### 13.4. Identidade

**`users` (G).** `id`, `email` UNIQUE normalizado, `password_hash?`, `name`, `status`, `email_verified_at?`, `last_login_at?`. A política permite ver a si mesmo e a quem compartilha o tenant atual. `password_hash` não é legível por `app_api` em consultas comuns, só pela função de login.

**`platform_admins` (G).** `user_id` PK e FK, `totp_secret_encrypted`, `status`.

**`auth_sessions` (G).** `id`, `user_id`, `refresh_token_hash` UNIQUE, `family_id`, `expires_at`, `rotated_at?`, `revoked_at?`, `user_agent`, `ip`.

**`user_tokens` (G).** Convites e recuperação de senha: `user_id?`, `tenant_id?`, `email`, `purpose`, `token_hash` UNIQUE, `role_id?`, `expires_at`, `used_at?`.

**`permissions` (G).** `key` text PK, `description`, `area`.

**`roles` (T).** `id`, `tenant_id`, `key?`, `name`, `is_locked` (verdadeiro para `owner`). UNIQUE (`tenant_id`, `name`).

**`role_permissions` (T).** PK (`tenant_id`, `role_id`, `permission_key`). FK composta para `roles`.

**`tenant_users` (T).** `id`, `tenant_id`, `user_id` FK `users`, `role_id` FK composta, `status` (`active`, `disabled`). O convite em aberto fica em `user_tokens`, e o vínculo só nasce quando a pessoa aceita. UNIQUE (`tenant_id`, `user_id`) e índice em `user_id`.

### 13.5. Configuração e LP

**`tenant_domains` (T)**

| Coluna                           | Tipo         | Observação             |
| -------------------------------- | ------------ | ---------------------- |
| `id`, `tenant_id`                | uuid         |                        |
| `hostname`                       | text         | Normalizado            |
| `kind`                           | text         | `platform` ou `custom` |
| `status`                         | text         | Estados da seção 8.2   |
| `is_primary`                     | boolean      |                        |
| `verification_token`             | text?        | Aleatório              |
| `verified_at`, `last_checked_at` | timestamptz? |                        |
| `status_since`                   | timestamptz  | Início dos prazos da seção 8.2 |
| `check_requested_at`, `next_check_at` | timestamptz? | Fila de conferência do worker |
| `last_error`, `pointing_error`, `found_address` | text? | O que falta no DNS, para orientar a arena |
| `certificate_expires_at`         | timestamptz? | Do certificado que os visitantes recebem |
| `last_error`                     | text?        |                        |

- UNIQUE (`hostname`) `WHERE status IN ('active', 'degraded')`: só um tenant usa o endereço.
- UNIQUE (`tenant_id`) `WHERE is_primary`: um domínio principal por tenant.
- UNIQUE (`tenant_id`, `hostname`).

**`tenant_settings` (T).** PK `tenant_id`.

| Coluna                                                     | Tipo          | Observação                       |
| ---------------------------------------------------------- | ------------- | -------------------------------- |
| `timezone`                                                 | text          | Fuso IANA, validado na aplicação. Fica em `tenants`, porque é escolhido na criação |
| `description`                                              | text?         |                                  |
| `phone`, `whatsapp`, `email`                               | text?         | Telefones em E.164               |
| `address_line`, `district`, `city`, `state`, `postal_code` | text?         |                                  |
| `latitude`, `longitude`                                    | numeric(9,6)? |                                  |
| `social_links`                                             | jsonb         | Lista fechada de redes           |
| `seo_title`, `seo_description`                             | text?         |                                  |
| `seo_image_id`                                             | uuid?         | FK composta `media_assets`       |
| `version`                                                  | integer       | Controle de edição simultânea    |

**`tenant_branding` (T).** PK `tenant_id`, `logo_media_id?`, `favicon_media_id?`, `primary_color`, `secondary_color` (com `CHECK` de formato `#RRGGBB`), `font_key`, `template_key`, `version`.

**`tenant_landing_sections` (T).** `id`, `tenant_id`, `type`, `enabled`, `position` integer, `variant`, `content` jsonb, `content_version` smallint, `version`. UNIQUE (`tenant_id`, `type`). UNIQUE (`tenant_id`, `position`) `DEFERRABLE INITIALLY DEFERRED`, para reordenar em uma transação.

**`media_assets` (T).** `id`, `tenant_id`, `storage_key` UNIQUE, `kind`, `mime_type`, `size_bytes`, `width`, `height`, `alt_text`, `status` (`pending`, `processing`, `ready`, `rejected`), `rejection_reason?`, `variants` jsonb.

**`tenant_landing_section_media` (T).** PK (`tenant_id`, `section_id`, `media_id`). Repete as imagens citadas em `content`, para o banco impedir que uma imagem em uso seja apagada.

**`modality_catalog` e `facility_catalog` (G).** `id`, `key` UNIQUE, `name`, `icon`, `is_active`.

**`tenant_modalities` (T).** `id`, `tenant_id`, `catalog_id?`, `name`, `description?`, `icon`, `media_id?`, `is_active`, `position`. UNIQUE (`tenant_id`, `lower(name)`).

**`tenant_facilities` (T).** `id`, `tenant_id`, `catalog_id?`, `name`, `description?`, `icon`, `show_on_landing`, `is_active`, `position`.

**`tenant_services` (T).** `id`, `tenant_id`, `name`, `description?`, `kind`, `price_mode`, `price_cents?`, `availability` jsonb, `cta_action`, `is_active`, `position`, `archived_at?`. `CHECK`: preço obrigatório em `fixed` e `from`, e nulo nos demais.

**`tenant_service_media` (T).** PK (`tenant_id`, `service_id`, `media_id`), `position`.

### 13.6. Quadras e operação

**`courts` (T)**

| Coluna                       | Tipo         | Observação                                               |
| ---------------------------- | ------------ | -------------------------------------------------------- |
| `id`, `tenant_id`            | uuid         | UNIQUE (`tenant_id`, `id`)                               |
| `name`                       | text         | UNIQUE (`tenant_id`, `lower(name)`) entre não arquivadas |
| `description`                | text?        |                                                          |
| `capacity`                   | smallint?    | `CHECK (> 0)`                                            |
| `base_price_cents`           | integer      | Por hora                                                 |
| `status`                     | text         | `active`, `inactive`, `maintenance`                      |
| `is_covered`, `has_lighting` | boolean      |                                                          |
| `features`                   | text[]       | Recursos descritivos para exibição                       |
| `position`                   | integer      |                                                          |
| `archived_at`                | timestamptz? |                                                          |

**`court_modalities` (T).** PK (`tenant_id`, `court_id`, `modality_id`). Índice (`tenant_id`, `modality_id`).

**`court_media` (T).** PK (`tenant_id`, `court_id`, `media_id`), `position`.

**`operating_schedules` (T).** Uma semana inteira. `id`, `tenant_id`, `court_id?`, `version`. UNIQUE `NULLS NOT DISTINCT` (`tenant_id`, `court_id`). Sem `court_id`, é a semana da arena. A linha com `court_id` é o que faz a quadra ter semana própria, mesmo sem nenhuma faixa: é assim que uma quadra fica fechada a semana toda sem herdar a da arena.

**`operating_hours` (T).** As faixas de uma semana.

| Coluna            | Tipo     | Observação                                                         |
| ----------------- | -------- | ------------------------------------------------------------------ |
| `id`, `tenant_id` | uuid     |                                                                    |
| `schedule_id`     | uuid     | FK composta `operating_schedules`                                  |
| `weekday`         | smallint | 0 (domingo) a 6                                                    |
| `open_minute`     | smallint | 0 a 1439                                                           |
| `close_minute`    | smallint | Maior que `open_minute` e até 2880. Acima de 1440 é o dia seguinte |

Uma constraint de exclusão em (`schedule_id`, `weekday`, `int4range`) impede faixas sobrepostas no mesmo dia. A sobreposição entre o fim de um dia e o início do seguinte é validada na aplicação.

**`special_dates` (T).** `id`, `tenant_id`, `court_id?`, `date`, `is_closed`, `label?`. UNIQUE `NULLS NOT DISTINCT` (`tenant_id`, `court_id`, `date`). As faixas do dia ficam em **`special_date_hours` (T)**: `special_date_id`, `open_minute`, `close_minute`.

**`booking_rules` (T).** `id`, `tenant_id`, `court_id?`, com UNIQUE `NULLS NOT DISTINCT` (`tenant_id`, `court_id`).

| Coluna                                                                  | Tipo                |
| ----------------------------------------------------------------------- | ------------------- |
| `min_duration_minutes`, `max_duration_minutes`, `duration_step_minutes` | smallint?           |
| `start_step_minutes`, `buffer_minutes`, `late_tolerance_minutes`        | smallint?           |
| `min_advance_minutes`, `max_advance_days`                               | integer?, smallint? |
| `requires_approval`                                                     | boolean?            |
| `approval_timeout_minutes`                                              | integer?            |
| `cancel_until_minutes`, `reschedule_until_minutes`                      | integer?            |
| `max_reschedules`, `max_open_per_customer`                              | smallint?           |

`CHECK`: na linha padrão (`court_id IS NULL`), nenhum valor pode ser nulo.

**`pricing_rules` (T).** `id`, `tenant_id`, `name`, `court_id?`, `modality_id?`, `weekdays` smallint[], `start_minute`, `end_minute`, `price_cents` (por hora), `valid_from?`, `valid_until?`, `priority`, `is_active`. Índice (`tenant_id`, `is_active`).

### 13.7. Clientes e reservas

**`customers` (T)**

| Coluna                 | Tipo         | Observação                                |
| ---------------------- | ------------ | ----------------------------------------- |
| `id`, `tenant_id`      | uuid         |                                           |
| `name`                 | text         |                                           |
| `phone`                | text?        | E.164. UNIQUE (`tenant_id`, `phone`)      |
| `email`                | text?        | Guardado em minúsculas                    |
| `notes`                | text?        | Uso interno, nunca exposto na API pública |
| `marketing_consent_at` | timestamptz? |                                           |
| `is_blocked`           | boolean      |                                           |
| `anonymized_at`        | timestamptz? | Preenchido, exige os dados pessoais nulos |
| `name_key`             | text         | Gerado: nome sem acento, para busca e ordem |
| `version`              | integer      |                                           |

A mesma pessoa em duas arenas são dois registros independentes. Uma reserva pública com celular já cadastrado reaproveita o registro, **sem alterar nem exibir** os dados existentes.

**`reservations` (T)**

| Coluna                                               | Tipo         | Observação                                 |
| ---------------------------------------------------- | ------------ | ------------------------------------------ |
| `id`, `tenant_id`                                    | uuid         | UNIQUE (`tenant_id`, `id`)                 |
| `code`                                               | text         | Código curto. UNIQUE (`tenant_id`, `code`) |
| `court_id`, `customer_id`, `modality_id`             | uuid         | FKs compostas                              |
| `recurring_id`                                       | uuid?        | FK composta                                |
| `recurring_on`                                       | date?        | Data da série que gerou o jogo             |
| `starts_at`, `ends_at`                               | timestamptz  | `CHECK (ends_at > starts_at)`              |
| `status`                                             | text         | Estados da seção 11.2                      |
| `source`                                             | text         | `online`, `staff`, `recurring`             |
| `total_cents`                                        | integer      |                                            |
| `price_breakdown`                                    | jsonb        | Cópia imutável do cálculo                  |
| `policy_snapshot`                                    | jsonb        | Política aceita                            |
| `deposit_cents`                                      | integer      | Sinal exigido                              |
| `payment_method_key`                                 | text?        | Escolha do cliente                         |
| `expires_at`                                         | timestamptz? | Obrigatório nos estados pendentes          |
| `access_token_hash`                                  | text?        | UNIQUE. Link do cliente                    |
| `access_token_encrypted`                             | text?        | Cópia cifrada, para reenviar o link. Nula junto com o hash |
| `contact_email`                                      | text?        | E-mail digitado na página, quando difere do cadastro. Vale só para esta reserva |
| `reschedule_count`                                   | smallint     | Só conta mudanças feitas pelo cliente      |
| `buffer_minutes`                                     | smallint     | Preparo que valia na criação               |
| `version`                                            | integer      |                                            |
| `customer_notes`, `internal_notes`                   | text?        |                                            |
| `cancelled_at`, `cancel_reason`, `cancelled_by_kind` |              |                                            |

Índices: (`tenant_id`, `starts_at`), (`tenant_id`, `court_id`, `starts_at`), (`tenant_id`, `customer_id`, `starts_at DESC`), e um parcial em `expires_at` para estados pendentes. O último atende a uma tarefa global, então não começa por `tenant_id`.

Os dois campos JSONB são registros históricos, só de leitura, e não alimentam regras.

**`reservation_status_history` (T).** `id`, `tenant_id`, `reservation_id`, `from_status?`, `to_status`, `previous_period?` tstzrange, `previous_court_id?`, `actor_kind` (`customer`, `staff`, `system`), `actor_user_id?`, `reason?`. Somente inserção.

**`blocked_periods` (T).** `id`, `tenant_id`, `court_id`, `starts_at`, `ends_at`, `reason`, `created_by`, `removed_at?`. Bloquear a arena toda cria um registro por quadra, tudo ou nada.

**`court_allocations` (T)**

| Coluna                        | Tipo      | Observação                |
| ----------------------------- | --------- | ------------------------- |
| `id`, `tenant_id`, `court_id` | uuid      | FK composta para `courts` |
| `reservation_id`              | uuid?     | FK composta               |
| `blocked_period_id`           | uuid?     | FK composta               |
| `period`                      | tstzrange | Inclui o tempo de preparo |

- `CHECK (num_nonnulls(reservation_id, blocked_period_id) = 1)`.
- `CHECK` de intervalo não vazio, limitado e no formato `[)`.
- `EXCLUDE USING gist (court_id WITH =, period WITH &&)`.

**Invariante:** reserva em estado que ocupa horário futuro tem alocação, e as demais não têm. Só o serviço de reservas escreve aqui. Uma verificação de hora em hora compara as tabelas e gera alerta se houver divergência.

**`idempotency_keys` (T).** `tenant_id`, `scope`, `key`, `request_hash`, `resource_id`, `expires_at`. Guarda só o identificador do que foi criado, porque uma cópia da resposta sobreviveria à anonimização do cliente.

**`recurring_reservations` (T).** `id`, `tenant_id`, `court_id`, `customer_id`, `modality_id`, `starts_on`, `ends_on?`, `start_minute`, `duration_minutes`, `price_cents`, `price_breakdown` jsonb, `generated_until`, `created_by`, `ended_at?`. O dia da semana vem de `starts_on`, e `generated_until` é a última data já decidida. A combinação (`tenant_id`, `recurring_id`, `recurring_on`) é única em `reservations`, o que torna a geração repetível mesmo depois de um reagendamento.

**`recurring_skips` (T).** `recurring_id`, `day`, `reason`, `seen`. Chave primária (`tenant_id`, `recurring_id`, `day`). Datas que ficaram sem jogo. `seen` nasce verdadeiro quando a equipe aceitou pular na criação e falso quando a rotina pulou sozinha.

### 13.8. Financeiro

**`tenant_payment_methods` (T).** `id`, `tenant_id`, `method` (`pix`, `cash`, `credit_card`, `debit_card`), `channel` (`on_site`, `online`), `is_active`, `instructions?`, `position`. UNIQUE (`tenant_id`, `method`, `channel`).

**`tenant_payment_settings` (T).** PK `tenant_id`, `policy` (`on_site`, `deposit`, `full`), `deposit_type?` (`percent`, `fixed`), `deposit_value?`, `require_payment_to_confirm`, `payment_timeout_minutes`, `pix_key?`, `pix_key_type?`, `pix_holder_name?`, `version`.

**`payment_accounts` (T)\*.** `id`, `tenant_id`, `provider`, `public_ref` UNIQUE (usada na URL do webhook), `external_account_id`, `credentials_encrypted`, `token_expires_at`, `status`.

**`payments` (T).** Um lançamento por linha, com o que entrou e o que foi devolvido.

| Coluna                                | Tipo         | Observação                                                         |
| ------------------------------------- | ------------ | ------------------------------------------------------------------ |
| `id`, `tenant_id`, `reservation_id`   | uuid         | FK composta                                                        |
| `kind`                                | text         | `payment`, `refund`                                                |
| `method`                              | text         | As quatro formas de `tenant_payment_methods`                       |
| `amount_cents`                        | integer      | Sempre positivo. Quem diz se entra ou sai é `kind`                 |
| `paid_on`                             | date         | O dia em que o dinheiro entrou ou saiu, no calendário da arena     |
| `recorded_by`, `created_at`           | uuid, tstz   | Quem registrou e quando                                            |
| `voided_at`, `voided_by`, `void_reason` | tstz?, uuid?, text? | O cancelamento de um engano. Só estas colunas aceitam `UPDATE` |

O sinal não é um tipo de pagamento: é o valor combinado em `reservations.deposit_cents`, comparado com o que já entrou. `reservations.account_closed_at` marca a conta que a equipe deu por resolvida sem o saldo fechar. A Fase 6 acrescenta as colunas do provedor.

**`webhook_events` (G)\*.** `id`, `provider`, `external_event_id`, `tenant_id?`, `payload` jsonb, `status`, `processed_at?`. UNIQUE (`provider`, `external_event_id`). Sem leitura pelo painel.

### 13.9. Comunicação e suporte

**`notification_settings` (T).** PK (`tenant_id`, `key`), `enabled`, `hours_before?`, `note?`. Guarda só o que a arena mudou: sem linha, vale o padrão do código.

**`notifications` (T).** `id`, `tenant_id`, `event`, `channel` (`panel` ou `email`), `recipient` (`customer` ou `staff`), `user_id?`, `reservation_id?`, `recurring_id?`, `status`, `dedupe_key`, `sent_at?`, `read_at?`, `error?`. UNIQUE (`tenant_id`, `dedupe_key`). Uma linha por destinatário, ligada a uma reserva ou a um horário fixo. O endereço de e-mail não é copiado. O worker cria e envia, e a API só lê e marca como lido.

**`outbox_events` (T).** `id`, `tenant_id`, `type`, `payload` jsonb, `status`, `attempts`, `available_at`, `locked_until?`, `last_error?`. Índice parcial em `available_at` para pendentes. O payload leva identificadores, não dados pessoais.

**`rate_limits` (G).** Contadores do limite de tentativas da API, guardados por janela de tempo. A chave é um hash, sem IP nem e-mail legível. O worker apaga as janelas vencidas.

**`audit_logs` (T).** `id`, `tenant_id?`, `actor_kind`, `actor_user_id?`, `action`, `entity_type`, `entity_id?`, `changes` jsonb, `ip?`, `request_id`. Índices (`tenant_id`, `created_at DESC`) e (`tenant_id`, `entity_type`, `entity_id`). Somente inserção. `tenant_id` é nulo apenas em ações globais, invisíveis para tenants. No histórico da arena, as ações da plataforma aparecem sem `changes` e sem o autor, porque o motivo de uma suspensão é anotação interna.

**`idempotency_keys` (T).** PK (`tenant_id`, `scope`, `key`), `request_hash`, `response_status`, `response_body`, `expires_at`.

### 13.10. Migrations

- Alembic, com uma sequência única. A criação de tabela de tenant usa um auxiliar que aplica RLS, política e privilégios.
- Mudança incompatível segue três passos em deploys distintos: adicionar, migrar os dados e remover.
- Índices em tabelas grandes são criados com `CONCURRENTLY`.
- O CI executa as migrations do zero e verifica se toda tabela com `tenant_id` tem RLS, política e FKs compostas.

---

## 14. Diagramas ER

Os diagramas mostram as colunas essenciais. Tabelas auxiliares, como `user_tokens`, `court_media` e `idempotency_keys`, aparecem só na seção 13, que é a referência completa.

### 14.1. Plataforma, planos e identidade

```mermaid
erDiagram
    tenants ||--o{ subscriptions : "assina"
    plans ||--o{ subscriptions : "define"
    plans ||--o{ plan_modules : "inclui"
    plans ||--o{ plan_limits : "limita"
    modules ||--o{ plan_modules : "compoe"
    tenants ||--o{ tenant_features : "tem excecoes"
    modules ||--o{ tenant_features : "referencia"
    tenants ||--o{ tenant_modules : "ativa"
    modules ||--o{ tenant_modules : "referencia"
    tenants ||--o{ tenant_users : "tem"
    users ||--o{ tenant_users : "participa"
    users ||--o{ auth_sessions : "abre"
    users ||--o| platform_admins : "pode ser"
    tenants ||--o{ roles : "define"
    roles ||--o{ tenant_users : "atribuida"
    roles ||--o{ role_permissions : "concede"
    permissions ||--o{ role_permissions : "listada"

    tenants {
        uuid id PK
        text slug UK
        text name
        text status
        bigint config_version
    }
    plans {
        uuid id PK
        text code UK
        int price_cents
    }
    modules {
        text key PK
        bool is_core
        text depends_on FK
    }
    plan_modules {
        uuid plan_id PK
        text module_key PK
    }
    plan_limits {
        uuid plan_id PK
        text limit_key PK
        int limit_value
    }
    subscriptions {
        uuid id PK
        uuid tenant_id FK
        uuid plan_id FK
        text status
        date current_period_end
    }
    tenant_features {
        uuid id PK
        uuid tenant_id FK
        text module_key FK
        text effect
        timestamptz expires_at
    }
    tenant_modules {
        uuid tenant_id PK
        text module_key PK
        bool enabled
    }
    users {
        uuid id PK
        text email UK
        text password_hash
    }
    platform_admins {
        uuid user_id PK
        text totp_secret_encrypted
    }
    auth_sessions {
        uuid id PK
        uuid user_id FK
        text refresh_token_hash UK
        uuid family_id
    }
    tenant_users {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK
        uuid role_id FK
        text status
    }
    roles {
        uuid id PK
        uuid tenant_id FK
        text name
        bool is_locked
    }
    permissions {
        text key PK
        text area
    }
    role_permissions {
        uuid tenant_id PK
        uuid role_id PK
        text permission_key PK
    }
```

### 14.2. Configuração, domínios e LP

```mermaid
erDiagram
    tenants ||--|| tenant_settings : "configura"
    tenants ||--|| tenant_branding : "identifica"
    tenants ||--o{ tenant_domains : "usa"
    tenants ||--o{ tenant_landing_sections : "compoe"
    tenants ||--o{ media_assets : "possui"
    tenants ||--o{ tenant_modalities : "oferece"
    tenants ||--o{ tenant_facilities : "possui"
    tenants ||--o{ tenant_services : "oferece"
    modality_catalog |o--o{ tenant_modalities : "origina"
    facility_catalog |o--o{ tenant_facilities : "origina"
    tenant_services ||--o{ tenant_service_media : "ilustra"
    media_assets ||--o{ tenant_service_media : "usada em"

    tenant_settings {
        uuid tenant_id PK
        text timezone
        text whatsapp
        text city
        jsonb social_links
        int version
    }
    tenant_branding {
        uuid tenant_id PK
        uuid logo_media_id FK
        text primary_color
        text secondary_color
        text template_key
    }
    tenant_domains {
        uuid id PK
        uuid tenant_id FK
        text hostname
        text kind
        text status
        bool is_primary
    }
    tenant_landing_sections {
        uuid id PK
        uuid tenant_id FK
        text type
        bool enabled
        int position
        text variant
        jsonb content
    }
    media_assets {
        uuid id PK
        uuid tenant_id FK
        text storage_key UK
        text status
    }
    modality_catalog {
        uuid id PK
        text key UK
    }
    facility_catalog {
        uuid id PK
        text key UK
    }
    tenant_modalities {
        uuid id PK
        uuid tenant_id FK
        uuid catalog_id FK
        text name
        bool is_active
    }
    tenant_facilities {
        uuid id PK
        uuid tenant_id FK
        uuid catalog_id FK
        text name
        bool show_on_landing
    }
    tenant_services {
        uuid id PK
        uuid tenant_id FK
        text name
        text price_mode
        int price_cents
        bool is_active
    }
    tenant_service_media {
        uuid service_id PK
        uuid media_id PK
    }
```

### 14.3. Quadras, regras e reservas

```mermaid
erDiagram
    tenants ||--o{ courts : "possui"
    tenants ||--o{ customers : "atende"
    courts ||--o{ court_modalities : "atende"
    tenant_modalities ||--o{ court_modalities : "praticada em"
    courts |o--o| operating_schedules : "horario proprio"
    operating_schedules ||--o{ operating_hours : "faixas"
    courts |o--o{ special_dates : "data especial"
    special_dates ||--o{ special_date_hours : "faixas"
    courts |o--o| booking_rules : "excecao"
    courts |o--o{ pricing_rules : "preco"
    courts ||--o{ reservations : "recebe"
    customers ||--o{ reservations : "faz"
    tenant_modalities ||--o{ reservations : "classifica"
    recurring_reservations |o--o{ reservations : "gera"
    customers ||--o{ recurring_reservations : "mantem"
    courts ||--o{ blocked_periods : "bloqueada"
    reservations ||--o{ reservation_status_history : "registra"
    courts ||--o{ court_allocations : "ocupada"
    reservations |o--o{ court_allocations : "ocupa"
    blocked_periods |o--o| court_allocations : "ocupa"

    courts {
        uuid id PK
        uuid tenant_id FK
        text name
        int base_price_cents
        text status
    }
    court_modalities {
        uuid court_id PK
        uuid modality_id PK
    }
    operating_schedules {
        uuid id PK
        uuid court_id FK
        int version
    }
    operating_hours {
        uuid id PK
        uuid schedule_id FK
        smallint weekday
        smallint open_minute
        smallint close_minute
    }
    special_dates {
        uuid id PK
        uuid court_id FK
        date date
        bool is_closed
    }
    special_date_hours {
        uuid id PK
        uuid special_date_id FK
        smallint open_minute
        smallint close_minute
    }
    booking_rules {
        uuid id PK
        uuid court_id FK
        bool requires_approval
        smallint buffer_minutes
        int cancel_until_minutes
    }
    pricing_rules {
        uuid id PK
        uuid court_id FK
        uuid modality_id FK
        int price_cents
        int priority
    }
    customers {
        uuid id PK
        uuid tenant_id FK
        text name
        text phone
    }
    reservations {
        uuid id PK
        uuid tenant_id FK
        uuid court_id FK
        uuid customer_id FK
        timestamptz starts_at
        timestamptz ends_at
        text status
        int total_cents
    }
    recurring_reservations {
        uuid id PK
        uuid court_id FK
        uuid customer_id FK
        date starts_on
        smallint start_minute
    }
    reservation_status_history {
        uuid id PK
        uuid reservation_id FK
        text from_status
        text to_status
    }
    blocked_periods {
        uuid id PK
        uuid court_id FK
        timestamptz starts_at
        timestamptz ends_at
    }
    court_allocations {
        uuid id PK
        uuid court_id FK
        uuid reservation_id FK
        uuid blocked_period_id FK
        tstzrange period
    }
```

### 14.4. Financeiro, notificações e auditoria

```mermaid
erDiagram
    tenants ||--o{ tenant_payment_methods : "aceita"
    tenants ||--|| tenant_payment_settings : "define"
    tenants ||--o{ payment_accounts : "conecta"
    reservations ||--o{ payments : "recebe"
    subscriptions ||--o{ subscription_invoices : "gera"
    tenants ||--o{ notification_settings : "configura"
    tenants ||--o{ notifications : "envia"
    reservations |o--o{ notifications : "origina"
    recurring_reservations |o--o{ notifications : "origina"
    tenants ||--o{ outbox_events : "publica"
    tenants |o--o{ audit_logs : "registra"
    tenants |o--o{ webhook_events : "recebe"

    tenant_payment_methods {
        uuid id PK
        uuid tenant_id FK
        text method
        text channel
        bool is_active
    }
    tenant_payment_settings {
        uuid tenant_id PK
        text policy
        text deposit_type
        int deposit_value
    }
    payment_accounts {
        uuid id PK
        uuid tenant_id FK
        text provider
        text public_ref UK
        text status
    }
    payments {
        uuid id PK
        uuid tenant_id FK
        uuid reservation_id FK
        text kind
        text method
        int amount_cents
        date paid_on
        timestamptz voided_at
    }
    subscription_invoices {
        uuid id PK
        uuid subscription_id FK
        int amount_cents
        text status
    }
    notification_settings {
        uuid tenant_id PK
        text key PK
        bool enabled
    }
    notifications {
        uuid id PK
        uuid tenant_id FK
        uuid reservation_id FK
        uuid recurring_id FK
        text event
        text channel
        text dedupe_key
    }
    outbox_events {
        uuid id PK
        uuid tenant_id FK
        text type
        text status
        int attempts
    }
    audit_logs {
        uuid id PK
        uuid tenant_id FK
        text action
        jsonb changes
    }
    webhook_events {
        uuid id PK
        uuid tenant_id FK
        text provider
        text external_event_id
    }
```

---

## 15. API e endpoints

### 15.1. Convenções

| Tema              | Regra                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Estilo            | REST com JSON, em `/api`. Contrato OpenAPI gerado pelo FastAPI                                 |
| Superfícies       | `/api/public` (sem login), `/api/v1` (painel), `/api/platform` (Super Admin) e `/api/webhooks` |
| Mesma origem      | LP e painel chamam `/api` no próprio host. CORS fica fechado                                   |
| Erros             | `application/problem+json`, com `code` estável, `detail` em português e `request_id`           |
| Paginação         | Por cursor: `?cursor=&limit=`, com limite máximo de 100                                        |
| Datas             | ISO 8601 com deslocamento                                                                      |
| Dinheiro          | Inteiro em centavos                                                                            |
| Repetição segura  | `Idempotency-Key` obrigatória ao criar reserva e pagamento                                     |
| Edição simultânea | `version` no corpo, com `409 version_conflict`                                                 |
| Versão            | Mudança incompatível cria `/api/v2`                                                            |

| HTTP | Códigos principais                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------ |
| 401  | `unauthenticated`, `token_expired`                                                                     |
| 403  | `permission_denied`, `module_not_in_plan`, `module_disabled`, `plan_limit_reached`, `tenant_suspended` |
| 404  | `not_found`, `tenant_not_found`                                                                        |
| 409  | `slot_unavailable`, `price_changed`, `version_conflict`, `invalid_transition`                          |
| 422  | `validation_error`, `booking_rule_violation`, `module_not_ready`                                       |
| 429  | `rate_limited`                                                                                         |

### 15.2. API pública (tenant pelo hostname)

| Método e rota                                                         | Função                                          |
| --------------------------------------------------------------------- | ----------------------------------------------- |
| `GET /api/public/site`                                                | Dados da arena, branding, seções visíveis e SEO |
| `GET /api/public/booking`                                             | Modalidades, quadras, durações e dias oferecidos |
| `GET /api/public/availability?date=&modality_id=&duration=&court_id=` | Horários livres com preço                       |
| `POST /api/public/reservations/quote`                                 | Preço, prazos, formas de pagamento e bilhete    |
| `POST /api/public/reservations`                                       | Cria reserva ou pedido e devolve o segredo do link |
| `POST /api/public/reservations/lookup`                                | Consulta pelo segredo, enviado no corpo         |
| `POST /api/public/reservations/cancel`                                | Cancela conforme a política aceita              |

### 15.3. Autenticação

| Método e rota                                  | Função                              |
| ---------------------------------------------- | ----------------------------------- |
| `POST /api/v1/auth/login`                      | Autentica e abre sessão             |
| `POST /api/v1/auth/refresh`                    | Troca o refresh token               |
| `POST /api/v1/auth/logout`                     | Encerra a sessão                    |
| `POST /api/v1/auth/password/forgot` e `/reset` | Recupera a senha                    |
| `POST /api/v1/auth/invitations/preview` | Mostra a arena e o e-mail do convite. O token vai no corpo, para não aparecer em logs |
| `POST /api/v1/auth/invitations/accept` | Aceita o convite. O token vai no corpo |
| `GET /api/v1/me`                               | Usuário e lista de estabelecimentos |

### 15.4. Painel

Prefixo: `/api/v1/tenants/{tenant_id}`. O vínculo é validado em todas as rotas.

| Recurso              | Métodos e rotas                                                                                 | Permissão                                             |
| -------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Contexto             | `GET /context` (permissões, módulos, limites)                                                   | Vínculo ativo                                         |
| Dashboard            | `GET /occupancy?from=&to=` (até 14 dias). Os jogos do dia vêm de `/schedule`                     | `schedule.read`                                       |
| Agenda               | `GET /schedule?from=&to=&court_id=`                                                             | `schedule.read`                                       |
| Horários livres      | `GET /availability?date=&modality_id=&court_id=&duration=`                                      | `schedule.read`                                       |
| Reservas             | `GET, POST /reservations`, `POST /reservations/quote`, `GET, PATCH /reservations/{id}`          | `reservations.read` ou `.write`                       |
| Ações da reserva     | `POST /reservations/{id}/approve`, `/reject`                                                    | `reservations.approve`                                |
|                      | `POST /reservations/{id}/cancel`, `/reschedule`, `/no-show`, `/attended`                        | `reservations.write`                                  |
| Bloqueios            | `POST /blocked-periods`, `DELETE /blocked-periods/{id}`. A leitura vem em `/schedule`           | `reservations.write`                                  |
| Horário fixo         | `GET, POST /recurring`, `POST /recurring/preview`, `GET /recurring/{id}`                        | `reservations.read` ou `.write`                       |
|                      | `POST /recurring/{id}/end`, `/skips/seen`                                                       | `reservations.write`                                  |
| Clientes             | `GET, POST /customers`, `GET, PATCH /customers/{id}`, `POST /customers/{id}/anonymize`          | `customers.read` ou `.write`                          |
|                      | `GET /customers/{id}/export`                                                                    | `customers.export`                                    |
| Quadras              | `GET, POST /courts`, `GET, PATCH /courts/{id}`, `POST /courts/{id}/archive`                     | `courts.manage`                                       |
| Preços               | `GET, POST /pricing-rules`, `GET /pricing-rules/week`, `PATCH, DELETE /pricing-rules/{id}`, `POST /pricing-rules/simulate` | `courts.manage`                                       |
| Horários             | `GET, PUT /operating-hours`, `GET /operating-hours/day`, `PUT, DELETE /operating-hours/courts/{id}` | `settings.manage` |
| Datas especiais      | `GET, POST /special-dates`, `GET /special-dates/holidays`, `DELETE /special-dates/{id}` | `settings.manage` |
| Regras de reserva    | `GET, PUT /booking-rules`, `PUT, DELETE /booking-rules/courts/{id}`                             | `settings.manage`                                     |
| Modalidades          | `GET, POST /modalities`, `GET /modalities/catalog`, `PATCH /modalities/{id}`, `GET /modalities/{id}/impact` | `catalog.manage` |
| Estrutura            | `GET, POST /facilities`, `GET /facilities/catalog`, `PATCH, DELETE /facilities/{id}` | `catalog.manage` |
| Serviços             | `GET, POST /services`, `PATCH /services/{id}`, `POST /services/{id}/archive`                    | `catalog.manage`                                      |
| Dados da arena       | `GET, PUT /settings`                                                                            | `settings.manage`                                     |
| Identidade           | `GET, PUT /branding`                                                                            | `landing.manage`                                      |
| Seções da LP         | `GET /landing/sections`, `PATCH /landing/sections/{id}`, `GET, PUT /landing/seo`, `POST /landing/preview` | `landing.manage`                                      |
| Ordenação            | `PUT` em `/courts/order`, `/modalities/order`, `/facilities/order`, `/services/order` e `/landing/sections/order`, sempre com a lista completa | A mesma do recurso |
| Publicação           | `POST /landing/publish`, `POST /landing/unpublish`                                              | `landing.manage`                                      |
| Mídia                | `GET /media`, `POST /media/uploads`, `POST /media/{id}/complete`, `GET, PATCH, DELETE /media/{id}` | `landing.manage`, `courts.manage` ou `catalog.manage` |
| Checklist inicial    | `GET /setup`, só com os passos da função                                                        | Vínculo ativo                                         |
| Módulos              | `GET /modules`, `PUT /modules/{key}`                                                            | `modules.manage`                                      |
| Métodos de pagamento | `GET, PUT /payment-methods`, `GET, PUT /payment-settings`                                       | `settings.manage`                                     |
| Conta da reserva     | `GET, POST /reservations/{id}/payments`, `POST /payments/{id}/void`                             | `payments.record`. Leitura também com `finance.read`  |
| Estornos             | `POST /reservations/{id}/refunds`, `POST /reservations/{id}/account`                            | `payments.refund`                                     |
| Caixa                | `GET /payments`, `GET /payments/totals`                                                         | `finance.read`                                        |
| Pendências           | `GET /payments/pending`, `GET /payments/pending/totals`                                         | `finance.read`                                        |
| Funcionários         | `GET /staff`, `POST /staff/invitations`, `PATCH /staff/{id}`                                    | `staff.manage`                                        |
| Funções              | `GET, POST /roles`, `PATCH, DELETE /roles/{id}`, `GET /permissions`                             | `staff.manage`                                        |
| Domínios             | `GET, POST /domains`, `POST /domains/{id}/verify`, `/make-primary`, `DELETE /domains/{id}`      | `domains.manage`                                      |
| Avisos               | `GET /notifications`, `GET /notifications/unread`, `POST /notifications/read`                   | `reservations.read`                                   |
|                      | `GET /reservations/{id}/messages`, `GET /recurring/{id}/messages`                               | `reservations.read`                                   |
|                      | `GET /notification-settings`, `PUT /notification-settings/{key}`                                | `settings.manage`                                     |
| Assinatura           | `GET /subscription`                                                                             | `billing.manage`                                      |
| Auditoria            | `GET /audit-logs`                                                                               | `audit.read`                                          |

A leitura de quadras, modalidades e métodos de pagamento também é liberada a quem tem `schedule.read`, porque a agenda depende desses dados.

### 15.5. Console da plataforma

Prefixo: `/api/platform`. Exige Super Admin com segundo fator.

| Recurso     | Métodos e rotas                                                                               |
| ----------- | --------------------------------------------------------------------------------------------- |
| Tenants     | `GET, POST /tenants`, `GET, PATCH /tenants/{id}`, `POST /tenants/{id}/suspend`, `/reactivate` |
| Exceções    | `GET, POST /tenants/{id}/features`, `DELETE /tenants/{id}/features/{feature_id}`              |
| Contratos   | `GET /subscriptions`, `PUT /tenants/{id}/subscription`, `GET /tenants/{id}/entitlements`      |
| Planos      | `GET, POST /plans`, `PUT /plans/{id}`, `GET /modules`                                         |
| Catálogos   | `GET, POST, PATCH` em `/catalogs/modalities` e `/catalogs/facilities`                         |
| Domínios    | `GET /domains`, `POST /domains/{id}/activate`, `/disable`                                     |
| Indicadores | `GET /metrics`, `GET /metrics/reservations?days=`                                             |
| Auditoria   | `GET /audit-logs`                                                                             |

Os indicadores que dependem de reservas vêm de uma função no banco que devolve só totais.

### 15.6. Rotas internas e webhooks

| Rota                                          | Função                                                |
| --------------------------------------------- | ----------------------------------------------------- |
| `GET /api/internal/certificate-hostnames`     | Lista os domínios próprios que podem ter certificado. Só na rede interna |
| `GET /api/internal/tls-check?domain=`         | Autoriza a emissão pelo Caddy. Chega com a Fase 8     |
| `POST /api/webhooks/{provider}/{account_ref}` | Recebe eventos do gateway                             |
| `GET /api/health/live` e `/ready`             | Verificações de saúde                                 |
| Porta 9464 da API e do worker                 | Métricas. Só na rede interna: o Nginx não a conhece   |

### 15.7. Exemplo de criação de reserva

```http
POST /api/public/reservations
Host: www.arenaalpha.com.br

{
  "court_id": "0199a1b2-7c3d-7e4f-8a5b-6c7d8e9f0a1b",
  "modality_id": "0199a1b2-1111-7222-8333-444455556666",
  "starts_at": "2027-03-12T19:00:00-03:00",
  "duration_minutes": 60,
  "quoted_total_cents": 14000,
  "payment_method": "pix",
  "customer": { "name": "Joana Lima", "phone": "+5519999990000" },
  "policy_accepted": true,
  "ticket": "gAAAAAB..."
}
```

O bilhete (`ticket`) vem de `/reservations/quote` e faz o papel da `Idempotency-Key`: enviar de novo devolve a mesma reserva. O corpo não tem `tenant_id`. Se um campo desconhecido for enviado, a API o rejeita.

---

## 16. Segurança e LGPD

### 16.1. Autenticação e sessão

| Item              | Decisão                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| Senhas            | Argon2id. Mínimo de 10 caracteres, com recusa de senhas comuns ou vazadas                                 |
| Access token      | JWT de 10 min, mantido só em memória no navegador. Contém usuário e sessão, **sem tenant nem permissões** |
| Refresh token     | Valor aleatório em cookie `__Host-`, `HttpOnly`, `Secure`, `SameSite=Strict`. O banco guarda só o hash    |
| Rotação           | Cada uso gera um novo token. Reapresentar um token já trocado revoga toda a família                       |
| Validade          | 30 dias de inatividade no painel e 12 h para Super Admin, que também sai 24 h depois de entrar            |
| Assinatura do JWT | Chave assimétrica com `kid`, para permitir rotação. Algoritmo fixo no servidor                            |
| Super Admin       | TOTP obrigatório. Ações críticas pedem confirmação de senha                                               |
| Links e convites  | Token de uso único com prazo. O banco guarda só o hash                                                    |

**Cuidado com subdomínios:** `arenaalpha.plataforma.com.br` e `app.plataforma.com.br` são o mesmo _site_ para o navegador, então `SameSite` não os separa. Por isso, a renovação e o logout também validam o cabeçalho `Origin`. O prefixo `__Host-` impede que um subdomínio grave o cookie do painel.

### 16.2. Ameaças específicas de multitenancy

| #   | Ameaça                                           | Controles                                                             | Teste                         |
| --- | ------------------------------------------------ | --------------------------------------------------------------------- | ----------------------------- |
| A1  | Trocar um ID na URL para ler dado de outra arena | Vínculo por requisição, filtro no repositório, RLS, 404               | Matriz de isolamento          |
| A2  | Enviar `tenant_id` no corpo                      | Esquemas rejeitam campos desconhecidos                                | Teste de API                  |
| A3  | Forjar `Host` ou `X-Tenant-Host`                 | Nginx sobrescreve, API fora da rede pública, lista de domínios ativos | Teste na borda                |
| A4  | Contexto vazar entre requisições pelo pool       | Valor limitado à transação, falha fechada                             | Teste com pool de uma conexão |
| A5  | Consulta sem filtro escrita por engano           | RLS                                                                   | Consulta crua sob `app_api`   |
| A6  | FK apontar para outro tenant                     | FK composta                                                           | Inserção cruzada recusada     |
| A7  | Assumir domínio alheio                           | TXT, unicidade, reverificação                                         | Teste de domínio              |
| A8  | Cache misturar tenants                           | Chave com `tenant_id`, `Cache-Control: private` no painel             | Teste com dois hosts          |
| A9  | Script na LP de uma arena                        | Sem HTML livre, SVG recusado, CSP                                     | Testes de conteúdo malicioso  |
| A10 | Funcionário removido continua com acesso         | Vínculo conferido a cada requisição                                   | Teste de revogação            |
| A11 | Escalada de permissão                            | Regras da seção 10.3                                                  | Matriz de permissões          |
| A12 | Uma arena consumir todos os recursos             | Limites por tenant, `statement_timeout`, paginação                    | Teste de carga                |
| A13 | Tarefa executar no tenant errado                 | `tenant_id` do evento, contexto por tarefa                            | Teste do worker               |
| A14 | Super Admin comprometido                         | TOTP, papel de banco restrito, auditoria, alerta                      | Teste de acesso               |
| A15 | Descobrir se um e-mail ou celular existe         | Respostas e tempos equivalentes                                       | Teste de API                  |

### 16.3. Controles gerais

- **SQL Injection:** somente consultas parametrizadas. Uma regra de lint proíbe montar SQL com texto.
- **Entrada:** esquemas Pydantic estritos, com limites de tamanho. O Zod serve só para a experiência do usuário.
- **CORS:** fechado. As aplicações usam a mesma origem.
- **CSRF:** a API usa cabeçalho `Authorization`. As rotas que dependem de cookie validam `Origin`.
- **Cabeçalhos:** CSP com nonce, HSTS, `nosniff`, `Referrer-Policy` e `frame-ancestors 'none'`. Em domínios próprios, o HSTS não inclui subdomínios, que não pertencem à plataforma.
- **Rate limiting:** por IP no Nginx. Por conta, celular e tenant na aplicação, com contadores no PostgreSQL.
- **SSRF:** o servidor não busca URLs informadas por usuários.
- **Webhooks:** assinatura verificada, corpo limitado, deduplicação e processamento assíncrono.
- **Segredos:** fora do repositório, injetados no ambiente. Varredura no CI. Rotação documentada.
- **Dados cifrados na aplicação:** tokens de gateway e segredos TOTP, com chave versionada.
- **Dependências:** atualização automatizada e análise de vulnerabilidades no CI.
- **Auditoria:** login, falhas de permissão, configuração, funções, exportações, pagamentos, domínios e toda ação de Super Admin.

### 16.4. LGPD

**Papéis (a confirmar com assessoria jurídica):**

| Dados                             | Controlador | Operador                 |
| --------------------------------- | ----------- | ------------------------ |
| Clientes finais e reservas        | Arena       | Plataforma               |
| Usuários do painel e contratantes | Plataforma  | Fornecedores contratados |

| Tema                        | Planejamento                                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Minimização                 | A reserva pede nome e celular. E-mail é opcional. CPF só se o gateway exigir                                                                    |
| Base legal provável         | Execução de contrato para reservas. Consentimento separado para marketing                                                                       |
| Transparência               | Aviso de privacidade por arena, com texto padrão revisado por advogado                                                                          |
| Direitos do titular         | Busca, exportação, correção e anonimização de cliente pelo painel. A cópia dos dados é um arquivo HTML com cadastro, reservas, pagamentos e horários fixos  |
| Contrato                    | Termo de tratamento de dados entre plataforma e arena, com lista de suboperadores                                                               |
| Transferência internacional | Registrar onde ficam banco, arquivos, e-mail e logs. Preferir hospedagem no Brasil                                                              |
| Crianças e adolescentes     | Reservas feitas por responsável. Sem coleta de idade no MVP                                                                                     |
| Incidentes                  | Comunicação à ANPD e aos titulares em 3 dias úteis, com prazo em dobro para agentes de pequeno porte [F11]. O runbook define quem avisa a arena |

**Retenção proposta (prazos a validar juridicamente):**

| Dado                                          | Prazo                   | Ao final                                      |
| --------------------------------------------- | ----------------------- | --------------------------------------------- |
| Cliente sem reserva recente                   | 24 meses de inatividade | Anonimizar                                    |
| Reservas                                      | Vida do tenant          | Manter sem dados pessoais                     |
| Pagamentos                                    | 5 anos                  | Excluir ou anonimizar                         |
| Registros de acesso com IP                    | 6 meses                 | Excluir                                       |
| Auditoria                                     | 24 meses                | Excluir                                       |
| Avisos e registro de e-mails enviados         | 180 dias                | Excluir                                       |
| Corpo de webhooks e respostas de idempotência | 90 dias e 48 h          | Excluir                                       |
| Tenant cancelado                              | 90 dias para exportação | Excluir ou anonimizar, exceto obrigação legal |
| Backups                                       | 35 dias                 | Expiram sozinhos                              |

As sessões, a auditoria, os IPs e os links usados saem sozinhos no prazo (`purge_expired_records`). **Ainda não há rotina** para clientes inativos, pagamentos antigos e arenas canceladas: os prazos dependem da revisão jurídica (Q8).

Anonimizar troca nome, celular, e-mail e observações por valores neutros e mantém as reservas para estatística. Também apaga as anotações e os motivos de cancelamento ou recusa, inclusive no histórico das reservas, e o e-mail digitado em cada reserva. Uma lista de anonimizações é reaplicada se um backup antigo for restaurado.

### 16.5. Backup e recuperação

- Backup completo diário e arquivamento contínuo do WAL, que atende ao RPO de 15 min.
- Cópias cifradas, em conta ou provedor separado do servidor principal.
- Restauração testada a cada trimestre, com registro do tempo gasto.
- Armazenamento de mídia com versionamento.
- **Sem backup incremental.** Um incremental prende o completo de que depende, e o mais antigo passaria dos 35 dias.
- A restauração vai sempre para um volume novo. O banco antigo fica intacto até alguém apagá-lo.
- A lista de anonimizações fica fora do banco, cifrada, só com ids e datas. A restauração falha se não a encontrar.
- **Restaurar um só tenant:** recuperar o backup em um banco temporário e copiar apenas as linhas daquele `tenant_id`. O procedimento é documentado e ensaiado na Fase 8.

---

## 17. Infraestrutura

### 17.1. Topologia inicial

```mermaid
flowchart TB
    dns1["*.plataforma.com.br"] --> ip1
    dns2["dominios.plataforma.com.br<br/>domínios próprios"] --> ip2

    subgraph srv["Servidor de aplicação (Docker Compose)"]
        ip1["Nginx"]
        ip2["Nginx no MVP<br/>Caddy após a automação"]
        web["web"]
        api["api"]
        worker["worker"]
        static["arquivos do painel"]
        ip1 --> web
        ip1 --> static
        ip1 --> api
        ip2 --> web
        ip2 --> api
        web --> api
    end

    api --> db[("PostgreSQL")]
    worker --> db
    api --> s3[("S3 compatível")]
    db --> bkp[("Backups em outro provedor")]
    srv --> obs["Logs, métricas, erros"]
```

**Decisões:**

- **Um servidor com Docker Compose** no início. Kubernetes não se justifica nessa escala.
- **PostgreSQL gerenciado em produção**, se o orçamento permitir. O banco é o ativo mais crítico, e backup e recuperação já vêm prontos. A alternativa é um contêiner em servidor próprio, com pgBackRest (Q5).
- O provedor precisa permitir as extensões e os papéis descritos na seção 7.5.
- **Região brasileira**, por latência e por simplificar a LGPD.
- `dominios.plataforma.com.br` usa um IP reservado próprio desde o início.
- **O navegador envia imagens direto ao S3.** O Nginx só serve a leitura, em `media.`. O provedor precisa aceitar leitura pública pelo endereço da API e CORS no bucket.
- **Só IPv4.** Por IPv6, o Docker esconderia o endereço do visitante, e os limites por IP falhariam.

### 17.2. Ambientes

| Ambiente    | Uso                                                                                                                                 | Dados                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Local       | `docker compose up` sobe tudo, com três arenas de exemplo em `arenaalpha.localhost`, `arenabeta.localhost` e `arenagamma.localhost` | Fictícios                              |
| CI          | Efêmero, com PostgreSQL real                                                                                                        | Fictícios                              |
| Homologação | Cópia da topologia, com domínio próprio de teste                                                                                    | Fictícios. Nunca uma cópia de produção |
| Produção    | Clientes reais                                                                                                                      | Reais                                  |

### 17.3. CI/CD

```mermaid
flowchart LR
    PR["Pull request"] --> Q["Lint, tipos,<br/>limites entre módulos"]
    Q --> T["Testes unitários<br/>e de integração"]
    T --> I["Isolamento, permissões,<br/>concorrência"]
    I --> B["Imagens e análise<br/>de vulnerabilidades"]
    B --> M["Merge"]
    M --> H["Deploy em homologação"]
    H --> E["E2E"]
    E --> A["Aprovação manual"]
    A --> P["Migrations e<br/>deploy em produção"]
```

- As imagens são identificadas pelo hash do commit. Voltar uma versão é reimplantar a imagem anterior. **O banco não volta junto:** por isso, nenhuma migration apaga ou renomeia uma coluna que a versão anterior usa.
- As migrations rodam em uma etapa própria, com `app_owner`, antes da troca das aplicações.
- O CI verifica se o cliente em `packages/types` está atualizado em relação ao OpenAPI.

### 17.4. Observabilidade

| Sinal               | O que acompanhar                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------- |
| Logs                | JSON com `request_id`, `tenant_id`, rota, status e duração. Sem dados pessoais nem tokens |
| Métricas técnicas   | Latência e erros por rota, conexões, consultas lentas, atraso do outbox                   |
| Métricas de negócio | Reservas criadas, conflitos `409`, pedidos expirados, e-mails com falha                   |
| Erros               | Logs com o tipo e as linhas do erro, sem a mensagem, que pode repetir o que alguém digitou |
| Externo             | Verificação da LP de demonstração, do painel e da API a cada minuto                       |

**Alertas iniciais:** API fora do ar, taxa de erros acima de 2% por 5 min, outbox com atraso acima de 5 min, evento `dead`, backup ausente há 26 h, certificado perto do vencimento, disco acima de 80% e divergência entre reservas e alocações.

**Ferramentas:** Prometheus, Alertmanager, blackbox e node exporter no mesmo servidor, com 35 dias de histórico. Um serviço de rastreamento de erros e painéis gráficos ficam para quando o volume pedir. **A verificação externa é obrigatória antes do lançamento:** o que roda no servidor não avisa que ele caiu.

### 17.5. Custos

Este plano não estima valores, porque eles dependem de cotação (Q5). Os itens a cotar são: servidor de aplicação, PostgreSQL, armazenamento e tráfego, backup externo, e-mail por mensagem, monitoramento, domínio e, após o MVP, WhatsApp por mensagem.

O custo por tenant deve ser baixo, porque tudo é compartilhado. Os itens que crescem com o uso são **WhatsApp, e-mail e mídia**, e por isso têm limite por plano.

---

## 18. Testes

### 18.1. Estratégia

| Tipo                     | Ferramenta                  | Foco                                                                                |
| ------------------------ | --------------------------- | ----------------------------------------------------------------------------------- |
| Unitários (API)          | pytest                      | Preço, disponibilidade, transições, política de cancelamento, módulos               |
| Baseados em propriedades | Hypothesis                  | Disponibilidade nunca oferece horário ocupado. A soma dos trechos equivale ao total |
| Integração               | pytest com PostgreSQL real  | Repositórios, constraints, RLS, migrations                                          |
| API                      | Cliente de teste do FastAPI | Contratos, erros, permissões                                                        |
| Frontend                 | Vitest e Testing Library    | Formulários, seções, navegação por permissão                                        |
| E2E                      | Playwright                  | Jornadas completas com vários hosts                                                 |
| Acessibilidade           | axe no Playwright           | LP e telas principais                                                               |
| Carga                    | k6                          | LP, disponibilidade e disputa por horário                                           |

**SQLite não é usado em testes.** RLS e constraints de exclusão só existem no PostgreSQL. Os testes de integração se conectam com o papel `app_api`, nunca com o dono das tabelas.

### 18.2. Isolamento entre tenants (prioridade máxima)

| #   | Teste                                                                     | Resultado esperado                             |
| --- | ------------------------------------------------------------------------- | ---------------------------------------------- |
| I1  | Para **toda** rota do painel com ID, usuário da Alpha usa recurso da Beta | 404 e nenhuma alteração                        |
| I2  | Usuário da Alpha usa `tenant_id` da Beta no caminho                       | 404                                            |
| I3  | `SELECT` sem filtro em cada tabela de tenant, com contexto da Alpha       | Só linhas da Alpha                             |
| I4  | O mesmo, sem contexto                                                     | Zero linhas                                    |
| I5  | `INSERT` e `UPDATE` com `tenant_id` da Beta                               | Erro ou zero linhas                            |
| I6  | Reserva da Alpha com quadra da Beta                                       | Violação de FK                                 |
| I7  | Duas requisições seguidas de tenants diferentes na mesma conexão          | Sem mistura                                    |
| I8  | Leitura do catálogo do PostgreSQL                                         | Toda tabela com `tenant_id` tem RLS e política |
| I9  | Papel da API                                                              | Não é dono, superusuário nem `BYPASSRLS`       |
| I10 | Eventos intercalados de tenants no worker                                 | Cada um atua só no seu                         |
| I11 | Usuário com vínculo nas duas arenas                                       | Vê cada uma separadamente                      |

I1, I3 e I8 percorrem rotas e tabelas **automaticamente**. Uma rota ou tabela nova entra na cobertura sem alguém precisar lembrar.

### 18.3. Outras suítes obrigatórias

| Área             | Casos principais                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Permissões       | Matriz de funções por rota. Rota sem permissão declarada falha                                                                                        |
| Concorrência     | 50 requisições simultâneas para o mesmo horário: 1 criada e 49 com `409`. Reserva contra bloqueio. Reagendamento cruzado. Limite de quadras disputado |
| Idempotência     | A mesma chave repetida cria uma só reserva                                                                                                            |
| Domínio          | Host correto, desconhecido, maiúsculas, porta, suspenso, redirecionamento, tentativa de domínio alheio                                                |
| Personalização   | Seção desligada ausente do HTML e do payload. Ordem respeitada. Mudança na Alpha não altera a Beta                                                    |
| Módulos e planos | Todas as combinações dos três conceitos. Downgrade preserva dados. Exceção expira                                                                     |
| Tempo            | Virada de dia, faixa após a meia-noite, fusos de São Paulo e Manaus, horário de verão com fuso que o utilize                                          |
| Webhooks         | Assinatura inválida, repetição, ordem trocada, valor divergente                                                                                       |
| Desativação      | Modalidade desativada mantém quadras e reservas                                                                                                       |

### 18.4. Jornadas E2E do MVP

1. Super Admin cria uma arena. O proprietário aceita o convite, configura e publica.
2. Cliente reserva pela LP no celular, e a equipe vê na agenda.
3. Reserva com aprovação: pedido, aprovação e e-mail.
4. Dois navegadores disputam o mesmo horário.
5. Cliente cancela pelo link, dentro e fora do prazo.
6. Administrador desliga uma seção, e ela some da LP.
7. Recepcionista não acessa financeiro nem configurações.
8. Duas arenas em dois hosts mostram conteúdos distintos.

### 18.5. Critérios de qualidade

- Cobertura de 90% nas regras de reserva, preço, módulos e permissões. No restante, vale o julgamento da revisão.
- Todo defeito corrigido ganha um teste que o reproduz.
- Um teste instável é corrigido ou removido na mesma semana.

---

## 19. Roadmap

O tamanho é relativo: P, M ou G. Não há prazos em datas, porque o tamanho da equipe não foi definido (Q2).

```mermaid
flowchart LR
    F1["Fase 1<br/>Fundação"] --> F2["Fase 2<br/>Configurações"]
    F2 --> F3["Fase 3<br/>Painel"]
    F3 --> F4["Fase 4<br/>Landing Pages"]
    F3 --> F5["Fase 5<br/>Reservas"]
    F4 --> F5
    F5 --> MVP(["Lançamento do MVP"])
    P1["Parcelas antecipadas das<br/>Fases 6, 7 e 8"] --> MVP
    MVP --> F6["Fase 6<br/>Financeiro"]
    MVP --> F7["Fase 7<br/>Notificações e relatórios"]
    F6 --> F8["Fase 8<br/>Produção em escala"]
    F7 --> F8
```

**Ajuste em relação à ordem pedida.** As oito fases foram mantidas. Porém, o MVP não pode ir ao ar sem e-mail, backup, HTTPS e monitoramento, que estavam nas Fases 7 e 8. Uma parcela mínima delas foi antecipada e está marcada como **7A** e **8A**. O registro manual de pagamento é a **6A**.

### Fase 1: Fundação (G)

- **Objetivo:** base executável em que o isolamento já está provado.
- **Dependências:** nenhuma.
- **Tarefas:**
  1. Criar o monorepo, com pnpm e uv, e fixar as versões.
  2. Montar o Docker Compose com Nginx, web, api, worker e PostgreSQL.
  3. Configurar o CI com lint, tipos, testes e imagens.
  4. Criar os papéis do banco e o auxiliar de migration para tabelas de tenant.
  5. Criar tabelas de tenants, usuários, vínculos, funções, planos, módulos, auditoria e outbox.
  6. Implementar o contexto por transação e a verificação do papel ao iniciar.
  7. Implementar login, renovação, logout, convite e recuperação de senha.
  8. Implementar RBAC e a declaração obrigatória de permissão por rota.
  9. Implementar o console mínimo: criar, suspender e reativar tenant, com TOTP.
  10. Resolver o tenant por subdomínio e exibir uma LP provisória com o nome da arena.
  11. Escrever os testes I1 a I11.
  12. Publicar em homologação.
- **Entregáveis:** ambiente local em um comando, homologação ativa e três arenas de exemplo.
- **Situação em 31/12/2026:** tarefas 1 a 11 feitas e verificadas na máquina de desenvolvimento. O workflow do CI está escrito e roda a cada envio à branch `main`. A tarefa 12 depende de Q5 (provedor); o domínio já foi escolhido (Q3).
- **Feito na Fase 2:** aplicar os limites do plano, como o de funcionários.
- **Conclusão:** I1 a I11 aprovados no CI. Dois hosts mostram arenas diferentes. Um usuário com dois vínculos alterna entre elas.

### Fase 2: Configurações por tenant (G)

- **Objetivo:** modelo e API de tudo que a arena configura.
- **Dependências:** Fase 1.
- **Tarefas:**
  1. Dados da arena e identidade visual, com upload e processamento de mídia.
  2. Catálogos e cadastros de modalidades, estrutura e serviços.
  3. Horários, datas especiais e regras de reserva, com herança por quadra.
  4. Módulos: cálculo dos três conceitos, limites e exceções.
  5. Seções da LP com esquema por tipo.
  6. Métodos e política de pagamento.
  7. Auditoria com diferenças, controle de versão e `config_version`.
  8. Dados iniciais criados junto com o tenant.
- **Entregáveis:** API completa de configuração, documentada no OpenAPI.
- **Situação em 31/12/2026:** feita e verificada na máquina de desenvolvimento.
- **Decisões tomadas na implementação:**
  - Todo formulário leva `version`, e toda ordenação leva a lista completa. Quem salva por cima de uma alteração mais nova recebe `409 version_conflict`. Os textos de busca dividem a versão com os dados da arena, e as formas de pagamento, com a política de sinal.
  - `online_booking` só fica operacional quando **uma mesma** quadra ativa tem modalidade, horário e preço.
  - Módulos ainda não lançados aparecem com a pendência `coming_soon`, mesmo no plano.
  - Um convite em aberto ocupa vaga no limite de funcionários. O convite do proprietário não é barrado pelo limite.
  - Armazenamento e envio de imagens: ADR-022.
- **Ficou para depois:** `POST /landing/publish` e `/unpublish`, com o payload público (Fase 4). Edição de planos, módulos e limites pelo console, e a liberação do envio de imagens na CSP do painel (Fase 3). Reservas futuras no aviso ao desativar uma modalidade (feito na Fase 5).
- **Conclusão:** um tenant recém-criado tem configuração válida. Os testes de módulos, limites e herança passam. Alterar a Alpha não muda a Beta.

### Fase 3: Painel administrativo (G)

**Situação em 31/12/2026: feita** e verificada na máquina de desenvolvimento.

- **Objetivo:** a arena se configura sozinha.
- **Dependências:** Fase 2.
- **Tarefas:**
  1. Estrutura do painel: login, troca de arena e navegação por módulo e permissão.
  2. Telas de quadras, preços, modalidades, estrutura e serviços.
  3. Telas de clientes e funcionários.
  4. Telas de configurações, módulos e histórico.
  5. Editor da LP com `packages/landing`, prévia e ordenação.
  6. Dashboard com o checklist inicial.
  7. Console: planos, limites, módulos, exceções, assinaturas e domínios.
- **Decisões tomadas na implementação:**
  - O mapa de preços da semana vem pronto de `GET /pricing-rules/week`, que usa o mesmo cálculo da reserva. O painel nunca refaz a conta de preço.
  - O cadastro da quadra permite trazer uma modalidade do catálogo, para ninguém precisar sair da tela no meio.
  - Com o plano no limite, a quadra nova nasce desativada em vez de ser recusada.
  - Sair de um formulário com alterações pede confirmação. Em conflito de versão, a pessoa escolhe quando descartar o que digitou.
  - Itens curtos (modalidade, estrutura, regra de preço) são editados ao lado da lista. Quadra e serviço têm tela própria.
  - Desativar uma modalidade mostra antes quantas quadras e regras de preço são afetadas.
  - Na estrutura, o painel oferece só "Mostrar na página pública": para o cliente, item desativado e item escondido são a mesma coisa.
  - Um horário que fecha antes de abrir termina no dia seguinte. A tela mostra isso em vez de recusar.
  - Uma quadra segue o horário e as regras da arena até alguém definir algo só dela, e pode voltar a seguir.
  - As datas especiais mostram o que vem pela frente, sem escolher ano. Um toque fecha a arena em um feriado dos próximos 12 meses.
  - "Só confirmar depois do pagamento" e o prazo para pagar não aparecem na tela: só têm efeito com pagamento online (Fase 6). O valor gravado é preservado. Quem quer conferir o PIX antes usa a aprovação manual.
  - Na equipe, só se oferece função que não pode mais do que a de quem convida. A própria função e o próprio acesso são só de consulta.
  - Módulos e histórico são abas de Configurações, cada uma com a sua permissão (`modules.manage` e `audit.read`). Quem não vê "Dados" abre na primeira aba que pode ver.
  - Desligar um módulo pede confirmação. Módulo ainda não lançado aparece como "em breve", sem chave para ligar.
  - `GET /audit-logs` devolve `names`, com o nome de cada id citado (pessoas, quadras, funções), só da própria arena. O painel escreve a frase. O que foi apagado usa o nome gravado no registro.
  - A auditoria de clientes guarda quais campos mudaram, nunca os valores: ela não pode ser apagada, e um nome gravado ali sobreviveria à anonimização. O histórico só mostra o nome a quem tem `customers.read`.
  - Mexer em cliente não avança `config_version`, porque a página pública não muda.
  - O log do Nginx guarda só o caminho, sem o que vem depois de `?` nem a página de origem. A busca de clientes leva nome e telefone nesse trecho.
  - A busca ignora acentos e a ordem das palavras, e acha também por parte do telefone ou do e-mail. O endereço da tela guarda a busca, para voltar a ela depois de abrir um cliente.
  - Cliente anonimizado sai da lista e da busca, e o telefone fica livre para um cadastro novo.
  - A prévia da LP vem de `POST /landing/preview`: a API monta a página com o rascunho da tela, sem gravar, e diz por que cada seção ficou de fora. As regras de visibilidade ficam só na API, e o payload público da Fase 4 usa a mesma montagem.
  - `packages/landing` desenha essa página sem JavaScript. No painel ela aparece em um documento separado, sem scripts, nas larguras de celular e de computador.
  - Título, texto de apoio e textos de busca em branco usam uma sugestão feita com os dados da arena. O que a arena não escreveu não é gravado.
  - Um botão sem destino (reserva desligada, WhatsApp vazio, seção escondida) não aparece na página.
  - Só entram na LP as quadras ativas, e preço zerado não aparece.
  - O checklist vem de `GET /setup`: a API calcula o que está pronto com os mesmos fatos dos módulos e devolve só os passos que a função da pessoa permite fazer. Nada fica gravado como "concluído": se a arena desativa a quadra, o passo volta.
  - O horário nasce preenchido e conta como pronto, com um lembrete para conferir. A identidade conta quando alguém salva a primeira mudança. O último passo é publicar (Fase 4), e o checklist some quando a página vai ao ar.
  - Os jogos do dia, os pedidos e a ocupação entraram na visão geral na Fase 5, com a agenda.
  - O console tem quatro seções: Arenas, Contratos, Planos e Domínios. O contrato, os limites e os módulos de uma arena ficam em uma aba da tela dela.
  - Um plano é salvo inteiro, com `version`, em `PUT /plans/{id}`: dados, módulos e limites mudam juntos ou não mudam. A mudança vale na hora para as arenas do plano. Tirar um módulo ou baixar um limite de um plano em uso pede confirmação.
  - O preço do plano só vale para contratos novos. Ao trocar o plano de uma arena, a tela sugere o preço do plano novo, e quem decide é quem salva.
  - Plano não é apagado: sai de venda e continua valendo para quem o tem.
  - O console marca o contrato como ativo, em teste ou em atraso. "Em dia", "em atraso" e "teste encerrado" são calculados com a data no fuso da arena. Nenhuma dessas situações bloqueia a arena: isso é a suspensão, feita à parte e com senha.
  - A receita contratada soma os preços por mês, sem testes e sem arenas suspensas.
  - A observação do contrato é interna: `app_api` não tem privilégio de leitura na coluna, e a mudança dela não aparece no histórico da arena.
  - O console conta as quadras ativas para mostrar o uso do limite. O privilégio dele em `courts` cobre só `tenant_id`, `status` e `archived_at`.
  - Exceção vencida continua à vista no console, sem valer, até alguém retirar.
  - Desativar o endereço principal passa o posto para outro que esteja no ar. Um domínio próprio nunca verificado volta para a verificação ao ser reativado.
  - A CSP do painel libera só o endereço das imagens, e só o painel pode enviar arquivos pelo navegador (CORS).
- **Entregáveis:** painel responsivo e console da plataforma.
- **Ficou para depois:** a tela "Plano e assinatura" e o aviso de cobrança no painel da arena (a API já responde em `GET /subscription`), a edição dos dados de uma arena pelo console (`PATCH /tenants/{id}`), os catálogos da plataforma (`/catalogs/modalities` e `/catalogs/facilities`), a auditoria global (`GET /audit-logs`) e o encerramento de contrato. As rotas dessas partes do console também ainda não existem. As reservas por período entraram nos indicadores na Fase 5.
- **Conclusão:** uma pessoa sem perfil técnico configura uma arena completa sem ajuda. Nenhuma violação grave no axe. A navegação reflete função e plano.

### Fase 4: Landing Pages (M)

- **Objetivo:** cada arena com página pública, rápida e indexável.
- **Dependências:** Fases 2 e 3.
- **Tarefas:**
  1. Payload público com as três condições de visibilidade.
  2. Seções do MVP, em SSR e responsivas.
  3. Tema por tenant com verificação de contraste.
  4. SEO: metadados, dados estruturados, `sitemap.xml` e `robots.txt`.
  5. Publicação, suspensão e páginas de erro.
  6. Certificado curinga com renovação automática.
  7. Domínio próprio assistido: cadastro, verificação por DNS, script de certificado e redirecionamentos.
- **Situação em 31/12/2026:** tarefas 1 a 7 prontas, com os certificados testados contra uma autoridade local (Pebble). Falta emitir na Let's Encrypt, o que depende do servidor e de saber onde fica o DNS de `quadraai.com.br`.
- **Decisões tomadas na execução:**
  - `GET /api/public/site` e a prévia do painel usam a mesma montagem. Antes de publicar, saem só o nome da arena e o `noindex`.
  - Publicar exige cidade e um WhatsApp ou telefone, porque sem isso a página não leva a lugar nenhum. O resto do checklist é aviso, não bloqueio.
  - O `ETag` junta `config_version`, a versão implantada (`QUADRAAI_RELEASE`), o endereço, o dia no fuso da arena (preços com data) e as exceções vencidas (módulos por prazo).
  - Os dados estruturados levam só o que a página também mostra. Desligar "Endereço" tira o endereço deles.
  - A página não usa JavaScript. Em celular e 4G lento simulados, na máquina de desenvolvimento e com imagens de teste, o LCP ficou em 0,65 s e o CLS perto de zero. Falta medir em produção, com fotos reais.
  - A API nunca espera o DNS. "Conferir agora" agenda a conferência, o worker consulta a rede fora de qualquer transação, e o painel acompanha.
  - Um domínio só fica ativo quando o worker se conecta à borda e recebe um certificado válido para ele. Assim, "No ar" quer dizer que o visitante já consegue abrir.
  - Um TXT no domínio registrado comprova a raiz e o `www`. A raiz sai da Public Suffix List, porque `com.br` e `esp.br` não são domínios de ninguém.
  - Registros AAAA e CAA que impedem o acesso ou a emissão aparecem com a correção, em português.
  - Os redirecionamentos 301 levam `Cache-Control: no-cache`. Sem isso, o navegador guardaria o desvio para um domínio que a arena já removeu.
  - Em domínio próprio, o HSTS vale 30 dias e não inclui subdomínios, porque a arena pode levar o domínio para outro serviço.
  - A CSP da LP libera `style-src-attr` para as cores da arena, que a API confere, e as imagens do endereço de mídia.
- **Ficou para depois:** a rota `/reservar` e os botões que levam a ela (Fase 5). Até lá, o botão principal automático é o WhatsApp. A rota `/privacidade` entra junto, porque a página ainda não coleta dado nenhum e o texto precisa de revisão jurídica. O e-mail avisando que o domínio entrou no ar ou parou de responder fica para a Fase 7.
- **Entregáveis:** LPs das três arenas em subdomínios e uma em domínio próprio de teste.
- **Conclusão:** metas RNF-02 e RNF-03 atingidas. Seção desligada não aparece no HTML. Host desconhecido recebe 404.

### Fase 5: Reservas (G)

- **Objetivo:** ciclo completo da reserva, sem conflito possível.
- **Dependências:** Fase 3 para o painel e Fase 4 para o fluxo público.
- **Tarefas:**
  1. Tabelas de reservas, bloqueios e alocações, com a constraint de exclusão.
  2. Motores de disponibilidade e de preço, como funções puras.
  3. Criação idempotente, transições e histórico.
  4. Agenda por dia e semana, criação rápida e bloqueios.
  5. Fluxo público de reserva e página do link seguro.
  6. Aprovação, expiração, cancelamento e reagendamento.
  7. Controles contra reservas falsas.
  8. Horário fixo semanal simples.
  9. Na tela do cliente: histórico de reservas e exportação dos dados da pessoa (`customers.export`). O bloqueio passa a valer na reserva pública, e a anonimização avisa quando há reserva futura.
- **Situação em 31/12/2026:** feita e verificada na máquina de desenvolvimento, com os jogos do dia e a ocupação na visão geral (RF-110) e as reservas por período no console (RF-007). O texto de `/privacidade` descreve só o que o sistema faz hoje e **espera revisão jurídica** (Q8).
- **Decisões tomadas na execução:**
  - A seção 11.3 diz quais regras valem para a equipe e quais só para o cliente. Quem reserva fora das regras precisa da permissão própria, e a tela mostra qual regra está sendo quebrada antes de confirmar.
  - O celular do cliente só aparece para quem tem `customers.read`. Cadastrar alguém durante a reserva exige `customers.write`.
  - Reservas têm histórico próprio (`reservation_status_history`). Bloqueios entram na auditoria geral.
  - O reagendamento recalcula o preço com a tabela atual, e a equipe vê o valor novo antes de confirmar.
  - Uma rotina de hora em hora compara reservas e bloqueios com as alocações e registra erro se houver diferença.
  - **Limite de requisições em andamento.** A API aceita ao mesmo tempo, em cada processo, só o que as conexões com o banco atendem (`db_pool_size`). O teste de carga mostrou o motivo: com 80 leituras simultâneas, quem esperava conexão ocupava todas as threads, e quem já tinha conexão não conseguia terminar. Tudo parava por 30 segundos e falhava. Agora a espera não ocupa thread nem conexão, e a verificação de saúde fica fora da fila.
  - **Equipe e página usam o mesmo caminho para criar a reserva** (`service.place`). Só mudam as regras conferidas e quem é o cliente.
  - Quem reserva com um celular já cadastrado usa o cadastro existente, que não muda. Se o nome digitado for outro, a equipe lê "Reservou como X." na reserva.
  - A chave PIX só aparece com a reserva confirmada: ninguém paga por um pedido que pode ser recusado.
  - Se a resposta se perder no caminho, a página repete o envio uma vez e depois oferece "Tentar de novo". O bilhete garante que nada é criado em dobro.
  - A tela do link não mostra nome nem celular, porque links são repassados.
  - **Cópia dos dados do cliente.** `customers.export` dá acesso a tudo que o arquivo traz, inclusive as reservas. O que só a equipe vê (observações, motivos e bloqueio) fica de fora, a menos que a pessoa que exporta ligue a opção, e o painel avisa quando algo ficou de fora. Se a arena pode omitir isso de quem pede é pergunta para a **revisão jurídica** (Q8). Cada exportação entra na auditoria, e a arena suspensa também pode exportar.
  - O histórico das reservas só aceita inserção. A única exceção é `forget_customer_reasons`, que apaga os motivos de quem já foi anonimizado.
  - **Ocupação** é a parte do tempo à venda que já tem jogo. Tempo à venda é o que fica entre abrir e fechar, menos os bloqueios, em todas as quadras ativas. Um pedido à espera de resposta já segura o horário, então conta. Jogo fora do expediente não conta. 0% e 100% só aparecem quando são exatos, e dia sem nada à venda aparece como "Fechada", não como 0%.
  - **A visão geral responde três perguntas:** o que precisa de alguém agora, quem ainda joga hoje e onde sobra horário na semana. Quem não tem `schedule.read` vê no lugar a lista do que a função permite.
  - **Jogos por período no console** contam pela data do jogo, não pela data em que a reserva foi feita, e só os que já aconteceram, sem cancelados, recusados e expirados. A conta é feita por `platform_reservation_totals`, que devolve apenas somas: o console continua sem ler reserva nem cliente de arena nenhuma.
- **Entregáveis:** reserva online e gestão pelo painel.
- **Conclusão:** testes de concorrência aprovados e jornadas E2E 2 a 5 automatizadas.

> **Paralelismo possível:** as tarefas 1 a 3 da Fase 5 dependem só da Fase 2. Com duas pessoas, podem ocorrer junto com a Fase 4.

### Parcelas antecipadas para o MVP (M)

| Parcela | Conteúdo                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------ |
| **6A**  | Registro manual de pagamento, sinal e estorno. Exibição da chave PIX. Lista de pendências                                |
| **7A**  | E-mails de reserva, lembrete, notificações internas e link `wa.me`                                                       |
| **8A**  | Produção com HTTPS, backup com restauração testada, monitoramento, alertas, revisão de segurança e teste de carga básico |

**Parcela 6A**

- **Situação em 31/12/2026:** feita e verificada na máquina de desenvolvimento (RF-090 e RF-091, CA-29).
- **Decisões tomadas na execução:**
  - **Um livro só.** Pagamentos e devoluções ficam na mesma tabela, e o saldo é a soma dela. O plano previa `refunds` ligada a um pagamento, mas a equipe devolve o valor da reserva, não o de um recebimento específico. Quando o gateway existir, a devolução dele aponta para a cobrança.
  - **O banco impede editar.** A API só tem permissão para alterar as colunas de cancelamento. Valor, forma e data não mudam nem por erro de programação.
  - A reserva é travada antes de cada registro, então dois registros simultâneos não recebem nem devolvem mais do que o devido.
  - Pagamento só entra em reserva confirmada, realizada, com falta ou cancelada. Na cancelada, porque o PIX pode ter chegado antes do cancelamento sem ninguém ter visto.
  - **Registrar o sinal não confirma a reserva**, que já nasce confirmada ou depende de aprovação. A confirmação pelo pagamento (`require_payment_to_confirm`) depende da cobrança automática da Fase 6.
  - Quem só tem `payments.record` cancela os recebimentos que registrou. Cancelar o de outra pessoa, ou uma devolução, exige `payments.refund`.
  - A parcela vale com o módulo `finance` ligado. Desligado, a reserva mostra só o preço.
  - O link da reserva mostra quanto já foi pago, e a chave PIX some quando não há mais nada a pagar por ela.
  - O histórico guarda valor, forma e código da reserva, mas não o motivo do cancelamento, que pode citar o cliente. A anonimização apaga esse motivo.
  - Relatórios e exportação do caixa continuam na Fase 6 (RF-093).

**Parcela 7A**

- **Situação em 31/12/2026:** feita e verificada na máquina de desenvolvimento (RF-100, RF-101, RF-102 e RF-104), com os e-mails em uma caixa de teste. **O envio real depende do provedor** e de SPF, DKIM e DMARC no domínio (parcela 8A).
- **Decisões tomadas na execução:**
  - **Toda mudança de reserva publica um evento**, menos presença e falta, no mesmo ponto em que o histórico é gravado. Assim, nenhuma tela ou rotina nova esquece de avisar. Um horário fixo gera um aviso só, não um por jogo.
  - O worker transforma o evento em avisos e manda cada e-mail separado, fora da transação. Um provedor lento não segura o banco, e um destinatário recusado não impede os outros.
  - Recusa definitiva do destinatário não é repetida. As outras falhas são. A reserva mostra à equipe o que saiu, o que ainda vai ser repetido e o endereço recusado. Depois de uma recusa, o painel pede para avisar o cliente por outro meio.
  - **O worker processa os eventos na ordem em que foram criados.** O banco não garante a ordem das linhas que devolve, e um cancelamento podia virar aviso antes do pedido.
  - **Quem digita um e-mail não muda o cadastro de ninguém.** O e-mail vale só para aquela reserva, também para cliente novo, porque qualquer pessoa pode digitar o celular de outra. A equipe o grava no cadastro quando quiser. Se ele for recusado, os próximos vão para o do cadastro.
  - A página limita quantas reservas usam o mesmo e-mail: 8 por hora em cada arena e 20 por dia em todas, para não servir de envio de spam a terceiros.
  - **Nenhum endereço vai para os registros do sistema.** O erro do servidor de e-mail é trocado por um que só leva o tipo e o código.
  - O e-mail ao cliente não leva o nome dele, a chave PIX nem o motivo do cancelamento, que é interno. O link leva à reserva, que mostra o resto.
  - Toda reserva tem link, inclusive a criada pela equipe.
  - Antes de recusar, cancelar ou encerrar um horário fixo, o painel diz se o cliente recebe e-mail ou se a equipe precisa avisar. A regra fica na API, e a tela só mostra a resposta.
  - A nova reserva pela página não manda e-mail à equipe por padrão, porque o painel já avisa e uma arena cheia receberia dezenas por dia.

**Parcela 8A**

- **Situação em 01/01/2027:** produção, backup, monitoramento e alertas prontos e ensaiados na máquina de desenvolvimento. **Nada foi implantado:** faltam o servidor, o banco, o S3, o e-mail e o DNS (Q5 e Q11). Os guias são [Produção](docs/runbooks/producao.md), [Backup](docs/runbooks/backup.md) e [Monitoramento](docs/runbooks/monitoramento.md).
- **Ensaiado:** instalação, troca e volta de versão com HTTPS; restauração até o último instante e até um horário escolhido; alertas chegando por e-mail.
- **Só se prova com os provedores reais:** certificado da Let's Encrypt, RTO de 4 h com um banco grande, envio de e-mail sem cair no spam e deploy pelo GitHub.
- **Revisão de segurança:** nenhum achado crítico ou alto, e nenhum caminho para uma arena ver dados de outra. Os sete achados médios foram corrigidos. Entre os baixos, ficaram aceitos:
  - Dez senhas erradas bloqueiam a entrada daquele e-mail por 15 minutos, mesmo com a senha certa.
  - O tempo de resposta de "esqueci a senha" muda um pouco quando a conta existe. O limite é de 3 pedidos por 15 minutos.
  - Quem reserva com o celular de outra pessoa ocupa o limite dela, e ela recebe o e-mail. O limite por celular contém os dois casos.
  - Uma arena com DNS muito lento pode atrasar a conferência de domínio das outras.
- **Decisões tomadas na execução:**
  - **O link da reserva é um segredo e nunca vai para um log.** O servidor padrão do React Router registrava o endereço inteiro, então o site usa um próprio, sem registro. O Nginx também só registra erros graves, porque o log de erros dele repete o endereço. O teste completo falha se um link aparecer em qualquer log.
  - **Reserva com celular novo:** até 20 por dia, por arena e por conexão. O celular não é verificado, e um robô encheria a agenda de graça.
  - **Código do Super Admin:** até 10 tentativas por hora e 40 por dia, por pessoa. Cada erro vai para a auditoria, e o terceiro em uma hora gera um e-mail.
  - **Convidar proprietário pelo console pede a senha** e avisa os donos atuais. Era o único caminho de uma sessão roubada do console até os dados de uma arena.
  - Um novo pedido de senha não cancela o link anterior. Se cancelasse, qualquer um impediria outra pessoa de trocar a senha.
  - Quem não pode ver clientes busca reservas só por nome e código, para não descobrir um telefone por tentativas.
  - **O administrador do banco só entra na primeira instalação.** Depois, a senha dele sai do servidor.
  - O alerta de certificado usa a proporção da validade que resta, e não dias fixos, porque essa validade vai encurtar.
  - A imagem do Nginx é a oficial. A versão "unprivileged" demora semanas para receber correções.
  - **Cada implantação tira o site do ar por uns 20 segundos**, até existir uma segunda réplica (Fase 8).
  - **A fila da API tem limite.** Acima de 80 requisições esperando por processo, a API responde 503 na hora. Sem isso, com 3 vezes o movimento previsto, todos esperavam vários segundos.
  - **O site confia no HTTPS informado pelo Nginx.** Sem isso, a página recusava reservar e cancelar por HTTPS. Os roteiros em HTTP não mostram essa falha.
  - **Há um servidor de testes sem domínio**, com dados inventados, aberto só na rede Tailscale ou da casa. O guia é [Servidor de testes](docs/runbooks/servidor-de-testes.md).
- **Falta nesta parcela:** concluir o teste de carga (pico com as correções, recuperação e 50 disputas pelo mesmo horário), conferir os critérios da seção 21 e ensaiar a instalação de produção junto com o backup e o monitoramento.

**Marco de lançamento:** Fases 1 a 5, mais 6A, 7A e 8A, com os critérios da seção 21 atendidos.

### Fase 6: Financeiro (G)

- **Objetivo:** automatizar cobrança e recebimento.
- **Dependências:** MVP em uso e contas de gateway aprovadas.
- **Tarefas:**
  1. Comparar taxas e testar os provedores em sandbox.
  2. Implementar a interface `PaymentProvider` e o adaptador do Mercado Pago, com OAuth.
  3. Webhooks, conciliação e pagamento tardio.
  4. Estorno integrado conforme a política.
  5. Assinatura do SaaS no Asaas, com carência e suspensão automáticas.
  6. Relatórios financeiros e exportação.
- **Entregáveis:** PIX online confirmado automaticamente e cobrança recorrente das arenas.
- **Conclusão:** webhook repetido não duplica pagamento. A conciliação recupera eventos perdidos. Nenhum dado de cartão passa pelos servidores.

### Fase 7: Notificações e relatórios (M)

- **Objetivo:** reduzir faltas e dar visão do negócio.
- **Dependências:** MVP e, para os relatórios de receita, a Fase 6.
- **Tarefas:**
  1. WhatsApp oficial: número, modelos, envio, status e descadastro.
  2. Medição e franquia de mensagens por plano.
  3. Relatórios de ocupação, receita, cancelamento e clientes.
  4. Indicadores globais ampliados.
- **Entregáveis:** WhatsApp automático e módulo `advanced_reports`.
- **Conclusão:** falha do provedor não afeta reservas. Os totais dos relatórios conferem com os lançamentos.

### Fase 8: Produção em escala (M)

- **Objetivo:** operar centenas de arenas com segurança.
- **Dependências:** Fases 6 e 7.
- **Tarefas:**
  1. Domínio próprio automático com Caddy.
  2. Segunda réplica de API e web, com Redis para limites compartilhados.
  3. CDN para mídia.
  4. Teste de carga com 1.000 tenants simulados.
  5. Teste de invasão por terceiros.
  6. Ensaio de desastre e de restauração de um único tenant.
- **Entregáveis:** relatório de carga e de segurança, e runbooks revisados.
- **Conclusão:** RNF-01, RNF-04 e RNF-08 comprovados. Nenhum achado crítico ou alto em aberto.

### Definição de pronto

Uma tarefa está pronta quando:

- [ ] atende aos requisitos citados e tem testes;
- [ ] passa em isolamento e permissões;
- [ ] trata carregamento, vazio e erro, se houver tela;
- [ ] funciona em 360 px e por teclado, se houver tela;
- [ ] registra auditoria, se alterar configuração ou dinheiro;
- [ ] atualiza OpenAPI, tipos e este plano, quando for o caso.

---

## 20. MVP

### 20.1. Obrigatório

| Item                              | Entregue como                       | Fase  |
| --------------------------------- | ----------------------------------- | ----- |
| Cadastro de estabelecimentos      | Pelo Super Admin                    | 1     |
| Autenticação                      | Senha, convite, recuperação         | 1     |
| Isolamento multitenant            | Cinco camadas                       | 1     |
| Configurações individuais         | Dados, regras, horários, módulos    | 2 e 3 |
| Modalidades, estrutura e serviços | Catálogo e personalizados           | 2 e 3 |
| Painel administrativo             | Seções marcadas em 10.4             | 3     |
| Personalização visual básica      | Logo, cores, banner, textos, seções | 2 a 4 |
| Quadras, horários e preços        | Com exceções por quadra             | 2 e 3 |
| Landing Page dinâmica             | SSR, um template                    | 4     |
| Subdomínios                       | Automáticos, com HTTPS              | 4     |
| Reservas online e gestão          | Automática ou com aprovação         | 5     |
| E-mails essenciais                | Parcela 7A                          | 5     |
| Operação mínima                   | Parcela 8A                          | 5     |

### 20.2. Fora do MVP

Pagamento online, cobrança automática da assinatura, domínio próprio automático, WhatsApp automático, relatórios avançados, eventos, campeonatos, pacotes de horas, layouts avançados, rascunho da LP, quadra composta, conta do cliente final e cadastro self-service.

### 20.3. Itens antecipados

**Decidido em 31/12/2026: os três entram no MVP** (Q4).

| Item                             | Por que antecipar                                                                                           | Versão reduzida                             | Esforço |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------- |
| **Horário fixo semanal**         | Mensalistas são comuns nesse mercado. Sem isso, a equipe lança o mesmo jogo toda semana ou mantém o caderno | Criado pelo painel, sem cobrança automática | M       |
| **Domínio próprio assistido**    | É parte central da proposta de valor e poderá ser exigido na venda                                          | A equipe ativa, com script                  | P       |
| **Pagamento manual e chave PIX** | Sem saber quem pagou, a arena mantém outro controle em paralelo                                             | Registro manual, sem gateway                | P       |

**Pagamento online não foi antecipado.** Ele traz homologação, conciliação, estorno e suporte. O PIX manual permite validar a demanda antes desse custo. Se as arenas piloto apontarem faltas sem aviso como principal problema, a Fase 6 vira a primeira prioridade após o lançamento.

**Se for necessário cortar,** a ordem sugerida é: domínio próprio assistido, depois horário fixo. O registro de pagamento deve ficar.

### 20.4. Validação comercial

1. Entrevistar de 5 a 10 arenas antes da Fase 3, com foco em mensalistas, sinal, cancelamento e preço.
2. Escolher de 3 a 5 arenas piloto de perfis diferentes.
3. Operar com elas por algumas semanas antes da venda aberta.
4. Definir preços e limites com base em uso e disposição de pagar.

---

## 21. Critérios de aceite

O MVP está concluído quando todos os itens abaixo forem demonstrados em homologação.

| ID    | Critério                                                                                                 | Verificação           |
| ----- | -------------------------------------------------------------------------------------------------------- | --------------------- |
| CA-01 | Um Super Admin cria uma arena, e ela fica acessível em seu subdomínio sem alteração de código nem deploy | E2E 1                 |
| CA-02 | Três arenas em três hosts mostram marca, cores, seções e quadras próprias                                | E2E 8                 |
| CA-04 | Um host não cadastrado recebe 404, sem dados de nenhum tenant                                            | Teste de domínio      |
| CA-05 | Um administrador não lê nem altera dados de outra arena em nenhuma rota                                  | I1 a I7               |
| CA-06 | Toda tabela com `tenant_id` tem RLS e política                                                           | I8                    |
| CA-07 | Um usuário com dois vínculos alterna entre as arenas, com permissões distintas                           | I11                   |
| CA-08 | O administrador cria modalidade e serviço fora do catálogo, e ambos aparecem na LP                       | E2E                   |
| CA-09 | O administrador liga, desliga e reordena seções. A seção desligada não está no HTML                      | E2E 6                 |
| CA-10 | A mudança salva aparece na LP em até 60 s, sem deploy                                                    | E2E                   |
| CA-11 | Um módulo do plano pode ser ligado e desligado. Um módulo fora do plano retorna 403, mesmo pela API      | Teste de módulos      |
| CA-12 | Um módulo ativo sem pré-requisito aparece como pendente e informa o que falta                            | Teste de módulos      |
| CA-13 | Desativar uma modalidade mantém suas quadras, clientes e reservas                                        | Teste de integração   |
| CA-14 | Todas as configurações permanecem após reiniciar os contêineres                                          | Teste de homologação  |
| CA-15 | Um cliente reserva pelo celular sem criar conta e recebe o link da reserva                               | E2E 2                 |
| CA-16 | Em 50 tentativas simultâneas para o mesmo horário, só uma é aceita                                       | Teste de concorrência |
| CA-17 | Uma reserva não pode ocupar um período bloqueado, nem o contrário                                        | Teste de concorrência |
| CA-18 | Uma quadra com aprovação gera pedido, que pode ser aprovado, recusado ou expirar                         | E2E 3                 |
| CA-19 | Duração, antecedência, horário e datas especiais são respeitados por arena e por quadra                  | Integração            |
| CA-20 | O preço cobrado corresponde às regras, inclusive ao cruzar faixas                                        | Unitários             |
| CA-21 | O cliente cancela até o prazo e é impedido depois                                                        | E2E 5                 |
| CA-22 | Cada função acessa só as áreas permitidas, no menu e na API                                              | Matriz de permissões  |
| CA-23 | Um funcionário desativado perde acesso na requisição seguinte                                            | Teste de API          |
| CA-24 | Alterações de configuração mostram autor, data, antes e depois                                           | Integração            |
| CA-25 | Um tenant suspenso não recebe reservas, e a reativação restaura tudo                                     | E2E                   |
| CA-26 | Um backup é restaurado em ambiente limpo dentro do RTO                                                   | Ensaio registrado     |
| CA-27 | A LP cumpre RNF-02 em celular e não tem violação grave de acessibilidade                                 | Lighthouse e axe      |
| CA-30 | Uma mudança de reserva gera no máximo um e-mail por destinatário, com o nome da arena certa. Mudança desfeita não gera nenhum | Integração e E2E      |

Se os itens antecipados forem aprovados:

| ID    | Critério                                                                                            | Verificação      |
| ----- | --------------------------------------------------------------------------------------------------- | ---------------- |
| CA-03 | Um domínio próprio de teste carrega o tenant correto por HTTPS, e o subdomínio redireciona para ele | Teste de domínio |
| CA-28 | Um horário fixo gera as ocorrências da janela e lista as datas em conflito                          | Integração       |
| CA-29 | A equipe registra sinal e saldo, e a situação financeira é calculada corretamente                   | Integração       |

---

## 22. Riscos

Probabilidade (P) e impacto (I): A = alto, M = médio, B = baixo. São julgamentos iniciais, a revisar em cada fase.

### 22.1. Técnicos

| ID  | Risco                                          |  P  |  I  | Mitigação                                                                      | Sinal de alerta                       |
| --- | ---------------------------------------------- | :-: | :-: | ------------------------------------------------------------------------------ | ------------------------------------- |
| R01 | Vazamento entre tenants                        |  B  |  A  | Cinco camadas e testes automáticos por rota e tabela                           | Qualquer falha em I1 a I11            |
| R02 | Reservas sobrepostas                           |  B  |  A  | Constraint no banco                                                            | Divergência na verificação diária     |
| R03 | Falha na emissão ou renovação de certificado   |  M  |  A  | Curinga para subdomínios, ARI, alerta antecipado, redirecionamento alternativo | Validade restante abaixo de 1/4       |
| R04 | Arena configura o DNS errado                   |  A  |  M  | Instruções claras, diagnóstico na tela, etapa assistida                        | Domínios parados em verificação       |
| R05 | Configurações demais confundem o usuário       |  A  |  M  | Valores iniciais, checklist, opções avançadas recolhidas                       | Arenas que não publicam               |
| R06 | Combinações de regras geram erros sutis        |  M  |  A  | Funções puras, testes por propriedades, simulador de preço                     | Reclamação de preço ou horário        |
| R07 | JSONB vira depósito de regras de negócio       |  M  |  M  | Critérios da seção 9.2, esquema por tipo, revisão                              | `WHERE` sobre JSONB                   |
| R08 | Templates divergem e encarecem a manutenção    |  M  |  M  | Um pacote, seções componíveis, sem exceção por cliente                         | Condição com nome de tenant no código |
| R09 | Servidor único fica indisponível               |  M  |  A  | Backup, restauração ensaiada, caminho para réplicas                            | Metas de disponibilidade perdidas     |
| R10 | Uma arena degrada as demais                    |  M  |  M  | Limites, tempo máximo de consulta, duração por tenant nos logs                 | Latência concentrada em um tenant     |
| R11 | Mudança de API ou regra em gateway ou WhatsApp |  M  |  M  | Adaptadores, testes de contrato, módulos desligáveis                           | Aumento de falhas por provedor        |
| R12 | SEO fraco nas LPs                              |  M  |  M  | SSR, conteúdo próprio, dados estruturados, URL canônica                        | Páginas não indexadas                 |

### 22.2. Comerciais e legais

| ID  | Risco                                           |  P  |  I  | Mitigação                                                               |
| --- | ----------------------------------------------- | :-: | :-: | ----------------------------------------------------------------------- |
| R20 | Concorrentes estabelecidos                      |  A  |  A  | Entrevistas antes da Fase 3 e foco em LP, domínio e configuração        |
| R21 | Arena continua usando caderno e WhatsApp        |  A  |  A  | Agenda rápida no celular, horário fixo, acompanhamento inicial          |
| R22 | Reservas sem comparecimento                     |  A  |  M  | Aprovação, lembrete, limite por celular, sinal. Pagamento online depois |
| R23 | Preço não cobre suporte e custos variáveis      |  M  |  A  | Medir custo por tenant, franquias, preço só após validação              |
| R24 | Pedidos de desenvolvimento sob medida           |  A  |  M  | Regra inviolável 7. O pedido vira configuração geral ou é recusado      |
| R25 | Descumprimento da LGPD                          |  M  |  A  | Seção 16.4 e revisão jurídica antes do lançamento                       |
| R26 | Conflito de consumo por cancelamento ou estorno |  M  |  M  | Política aceita e registrada, texto revisado                            |
| R27 | MVP cresce demais                               |  A  |  A  | Seção 20 como limite. Item novo entra no lugar de outro                 |

---

## 23. Decisões arquiteturais

Todas estão **aceitas** desde o início da Fase 1, em 31/12/2026. Cada uma tem um arquivo em [`docs/adr/`](docs/adr), que é o lugar para registrar revisões e detalhes.

| ADR     | Decisão                                                                            | Alternativas descartadas                                                                           | Consequência aceita                                     |
| ------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **001** | Banco e schema compartilhados, com `tenant_id` e RLS                               | Schema ou banco por tenant                                                                         | O isolamento depende de disciplina e testes             |
| **002** | LP e painel como aplicações separadas no monorepo                                  | Uma aplicação com rotas distintas                                                                  | Dois builds, com pacotes compartilhados                 |
| **003** | SSR com React Router em modo framework                                             | Next.js, pré-renderização, SPA pura                                                                | Um processo Node em produção                            |
| **004** | Monólito modular com worker                                                        | Microserviços                                                                                      | Escala por réplicas do conjunto                         |
| **005** | `court_allocations` com constraint de exclusão como fonte única de ocupação        | Verificar na aplicação, trava consultiva, isolamento serializável, constraint só em `reservations` | Uma escrita a mais por reserva e um invariante a manter |
| **006** | Nginx com certificado curinga e, depois, Caddy só para domínios próprios           | Caddy desde o início, automação própria no Nginx, serviço gerenciado de borda                      | Dois componentes de borda após a automação              |
| **007** | Tenant do painel no caminho da URL, com vínculo conferido a cada requisição        | Tenant no JWT, cabeçalho                                                                           | Uma consulta indexada a mais por requisição             |
| **008** | Hostname repassado por cabeçalho interno controlado pelo Nginx                     | Confiar no `Host` ou em `X-Forwarded-Host`                                                         | A API não pode ser exposta diretamente                  |
| **009** | API síncrona com psycopg 3                                                         | SQLAlchemy assíncrono                                                                              | Concorrência limitada pelo número de threads e réplicas |
| **010** | PostgreSQL como fila (outbox), sem Redis no MVP                                    | Celery ou RQ com Redis                                                                             | Atraso de segundos nas tarefas                          |
| **011** | Módulos em três conceitos, com o operacional sempre calculado                      | Um único campo de ativação                                                                         | Cálculo por requisição, com cache curto                 |
| **012** | RLS sem `FORCE`, com papel não proprietário e verificação ao iniciar               | `FORCE`, `BYPASSRLS` para tarefas                                                                  | O papel da conexão precisa ser verificado               |
| **013** | Uma função por usuário em cada tenant, com funções copiadas por tenant             | Várias funções por usuário, funções globais                                                        | Casos especiais exigem uma nova função                  |
| **014** | Cliente final sem conta, com link seguro                                           | Login obrigatório, código por SMS                                                                  | Mais exposição a reservas falsas                        |
| **015** | Reserva paga direto na conta da arena                                              | Plataforma recebe e repassa                                                                        | Cada arena precisa conectar sua conta                   |
| **016** | Mercado Pago para reservas e Asaas para assinaturas, atrás de uma interface        | Um único provedor, Stripe                                                                          | Dois provedores para manter                             |
| **017** | Configuração estruturada em tabelas. JSONB só para conteúdo e registros históricos | JSONB único por tenant, modelo de atributo e valor                                                 | Mais tabelas e migrations                               |
| **018** | Quadra com várias modalidades                                                      | Um campo de modalidade por quadra                                                                  | Uma tabela de ligação                                   |
| **019** | Salvar publica a LP imediatamente                                                  | Rascunho e publicação                                                                              | Uma edição pela metade pode ir ao ar                    |
| **020** | PostgreSQL 18 ou superior                                                          | Versões anteriores com UUID gerado na aplicação                                                    | Restringe os provedores gerenciados                     |
| **021** | Biome para lint e formatação dos frontends | ESLint com `typescript-eslint` e Prettier, TypeScript 6 | Menos regras prontas para React do que o ESLint |

### Detalhes das decisões mais sensíveis

**ADR-005, conflito de reservas.** Verificar disponibilidade antes de inserir deixa uma janela em que duas requisições passam juntas. Uma trava consultiva funciona só se todo código lembrar de usá-la. O isolamento serializável exige repetir transações. A constraint vale para qualquer escrita, inclusive scripts e correções manuais.

**ADR-006, borda.** O Nginx atende bem a um curinga e a poucos domínios. Emitir certificados para centenas de domínios exigiria construir emissão, renovação e controle de limites. O Caddy já faz isso. Mantê-lo restrito aos domínios próprios evita que um problema de certificado afete o painel e os subdomínios. Um serviço gerenciado de borda é a alternativa se a operação do Caddy pesar, com custo e dependência de fornecedor.

**ADR-007, tenant fora do token.** Com o tenant no JWT, trocar de arena em uma aba afetaria a outra, e um funcionário removido manteria acesso até o token expirar.

**ADR-015, dinheiro da arena.** Receber em nome de terceiros traria obrigações regulatórias, fiscais e risco de estorno. A cobrança por comissão pode ser reavaliada com apoio jurídico.

---

## Apêndice A: Suposições

| ID  | Suposição                                           | Se estiver errada                                       |
| --- | --------------------------------------------------- | ------------------------------------------------------- |
| S1  | O mercado inicial é o Brasil: BRL, pt-BR, PIX       | Rever moeda, idioma e gateways                          |
| S2  | O Super Admin cadastra as primeiras arenas          | Antecipar o self-service                                |
| S3  | O cliente final aceita reservar sem conta           | Adicionar login ao fluxo público                        |
| S4  | A reserva é da quadra inteira, por período          | Vagas individuais e day use exigem outro modelo         |
| S5  | A arena recebe diretamente dos clientes             | Rever a ADR-015                                         |
| S6  | Uma arena corresponde a um endereço                 | Redes com unidades precisam de um nível acima do tenant |
| S7  | Um template configurável atende às primeiras arenas | Antecipar variantes de layout                           |
| S8  | A equipe é pequena e prefere operação simples       | Infraestrutura mais distribuída é possível              |

S4 e S6 são as mais caras de corrigir depois. Em 31/12/2026 ficou decidido segui-las por enquanto: sem day use e sem arenas com várias unidades. Convém revê-las nas entrevistas, antes de haver reservas em produção.

## Apêndice B: Questões em aberto

| ID  | Questão                                                                                                                  | Decidir até | Padrão, se não houver resposta                |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ----------- | --------------------------------------------- |
| Q1  | Quais são as metas de arenas, receita e cancelamento?                                                                    | Lançamento  | Acompanhar sem meta                           |
| Q2  | Qual é o tamanho da equipe e o prazo desejado?                                                                           | Fase 1      | Fases em sequência                            |
| Q3  | Qual será o domínio do QuadraAI? | **Resolvida** | `quadraai.com.br`. Falta verificar a marca no INPI |
| Q4  | Os três itens da seção 20.3 entram no MVP? | **Resolvida** | Sim, os três entram |
| Q5  | Qual provedor e orçamento de infraestrutura?                                                                             | Fase 1      | Servidor no Brasil e PostgreSQL gerenciado    |
| Q6  | As LPs usarão um domínio separado do painel? | **Resolvida pelo padrão** | Mesmo domínio, com os controles da seção 16.1 |
| Q7  | Haverá comissão por reserva?                                                                                             | Fase 6      | Não                                           |
| Q8  | Quem revisa os textos jurídicos e a política de cancelamento?                                                            | Lançamento  | Lançamento condicionado à revisão             |
| Q9  | Quais limites e preços terão os planos?                                                                                  | Lançamento  | Hipóteses da seção 2.4, sem preço             |
| Q10 | Quais são as regras de carência e suspensão?                                                                             | Fase 6      | 7 dias de carência                            |
| Q11 | Onde fica o DNS de `quadraai.com.br`, e ele tem API? | Homologação | Delegar `_acme-challenge` por CNAME a um provedor que tenha |

## Apêndice C: Glossário

| Termo          | Significado                                                    |
| -------------- | -------------------------------------------------------------- |
| Tenant         | Estabelecimento cliente da plataforma                          |
| LP             | Landing Page pública de um tenant                              |
| Alocação       | Período em que uma quadra está ocupada por reserva ou bloqueio |
| Módulo efetivo | Módulo disponível no plano e ativado pelo administrador        |
| Mensalista     | Cliente com horário fixo semanal                               |
| Sinal          | Pagamento parcial para garantir a reserva                      |
| RLS            | Row Level Security, filtro de linhas aplicado pelo PostgreSQL  |
| Outbox         | Tabela de eventos gravados junto com a transação de negócio    |
| SSR            | Renderização da página no servidor                             |
| ARI            | Extensão do ACME que informa quando renovar um certificado     |

## Apêndice D: Fontes externas

Consultadas em 31/12/2026. Preços, prazos e APIs mudam, então confirme antes de implementar.

| Ref. | Assunto                                     | Fonte                                                                                                                                                                                                                    |
| ---- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1   | Concorrente com mensalistas e day use       | [Atacante App no Capterra](https://www.capterra.co.uk/software/1109219/Atacante-App)                                                                                                                                     |
| F2   | React Router 8 e versões mínimas            | [Remix](https://remix.run/blog/react-router-v8) e [InfoQ](https://infoq.com/news/2026/08/react-route-v8)                                                                                                                 |
| F3   | TLS sob demanda                             | [Caddy](https://caddyserver.com/on-demand-tls)                                                                                                                                                                           |
| F4   | Indisponibilidade com o endpoint fora do ar | [Fórum do Caddy](https://caddy.community/t/caddy-with-on-demand-tls-total-outage-after-an-unattended-restart-when-ask-endpoint-is-down/33898)                                                                            |
| F5   | Certificados de 64 e 45 dias                | [Let's Encrypt, 64 dias](https://letsencrypt.org/2026/10/07/64-day-certs.html) e [de 90 para 45](https://letsencrypt.org/2025/12/02/from-90-to-45.html)                                                                  |
| F6   | Assinaturas com Pix Automático              | [Asaas](https://docs.asaas.com/docs/oferta-automática-de-pix-automático-em-assinaturas-via-api)                                                                                                                          |
| F7   | Autenticação de webhooks do Asaas           | [Asaas](https://docs.asaas.com/docs/eventos-para-pix-autom%C3%A1tico)                                                                                                                                                    |
| F8   | OAuth do Mercado Pago                       | [Gestão de OAuth](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/management.md) e [referência do token](https://www.mercadopago.com.ar/developers/pt/reference/authentication/oauth/_oauth_token/post) |
| F9   | Cobrança por mensagem no WhatsApp           | [Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)                                                                                                                                |
| F10  | Valor estimado no Brasil (terceiros)        | [ManyChat](https://help.manychat.com/hc/en-us/articles/14281380243740) e [SleekFlow](https://help.sleekflow.io/en_US/pricing)                                                                                            |
| F11  | Prazo de comunicação de incidentes          | [Mattos Filho](https://www.mattosfilho.com.br/unico/regulamento-incidente-seguranca/) e [texto da Resolução 15/2024](https://www.normasbrasil.com.br/norma/?id=458235)                                                   |
| F12  | Limites de emissão e prazo de renovação     | [Let's Encrypt, limites](https://letsencrypt.org/docs/rate-limits/) e [ARI](https://letsencrypt.org/2026/03/17/acme-renewal-information-ari) |
