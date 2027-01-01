# QuadraAI

SaaS multitenant de gestão de quadras esportivas. Cada arena tem página pública, endereço e dados próprios, tudo no mesmo código e no mesmo banco. As regras do produto e da arquitetura estão no [PLAN.md](PLAN.md): leia as seções 6, 7 e 13 antes de mudar o código.

Situação: **Fase 5 (reservas) e parcelas 6A (pagamentos) e 7A (avisos) concluídas em desenvolvimento, com a 8A (operação) em fase final**. Já existem isolamento entre arenas, acesso, convites, console da plataforma, a API de tudo que a arena configura e as telas de quadras, preços, modalidades, estrutura, serviços, clientes, equipe, configurações da arena, com módulos e histórico, o editor da página pública, com prévia, e o checklist inicial. O console cuida de arenas, contratos, planos, exceções e domínios. Cada arena publica a própria página, com as cores dela, dados para buscadores e sem JavaScript. A arena também pode usar um domínio próprio, com certificado emitido e renovado sozinho. No painel, a equipe já reserva, reagenda, aprova, cancela e bloqueia quadras pela agenda, e o banco impede dois jogos no mesmo horário. Pela página da arena, o cliente escolhe o horário, reserva sem criar conta e cancela por um link. A equipe também cria horários fixos semanais: o sistema mantém os jogos das próximas 8 semanas e avisa quando uma data fica sem jogo. Quando um cliente pede os próprios dados, a equipe baixa um arquivo pronto para enviar. A visão geral mostra os jogos do dia, o que espera resposta e a ocupação da semana, e o console soma os jogos de todas as arenas por período. Com o módulo de gestão financeira ligado, a equipe registra pagamentos, sinais e devoluções na própria reserva, confere o caixa do dia por forma de pagamento e vê o que falta receber ou devolver. Cada reserva gera e-mails com o nome da arena, um lembrete antes do jogo, avisos no sino do painel e uma mensagem pronta para o WhatsApp. A implantação em produção, o backup com restauração, o monitoramento e os alertas estão prontos e ensaiados localmente. O próximo passo é contratar o servidor e os provedores e seguir o guia de [produção](docs/runbooks/producao.md).

## Rodar

Você precisa de Docker, Node 22.22+ e pnpm 9. Para mexer na API, também do [uv](https://docs.astral.sh/uv/).

```sh
pnpm install
pnpm dev:up
```

Na primeira vez, `pnpm dev:up` cria o `.env` com segredos aleatórios, as tabelas e três arenas de exemplo. Nas seguintes, só acrescenta ao `.env` as variáveis novas.

| O quê                   | Endereço                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Painel e console        | http://app.localhost:8080                                                                                             |
| Páginas das arenas      | http://arenaalpha.localhost:8080, http://arenabeta.localhost:8080, http://arenagamma.localhost:8080                   |
| As mesmas páginas em HTTPS | https://arenaalpha.localhost:8443. O navegador avisa, porque o certificado é de testes |
| Imagens publicadas      | http://media.localhost:8080/quadraai-media/                                                                           |
| E-mails enviados        | http://localhost:8025                                                                                                 |
| Contrato da API (OpenAPI) | http://app.localhost:8080/api/openapi.json                                                                          |

Contas de exemplo, todas com a senha `quadra-demo-2027`:

| Conta                         | Acesso                                             |
| ----------------------------- | -------------------------------------------------- |
| `super@quadraai.example.com`  | Console da plataforma, com código de 6 números     |
| `dono@arenaalpha.example.com` | Proprietário da Arena Alpha. Há um por arena       |
| `ana@quadraai.example.com`    | Administra a Alpha e trabalha na recepção da Beta  |

Código atual do Super Admin de exemplo:

```sh
docker compose run --rm migrate python -m quadraai.cli totp
```

`pnpm dev:down` para tudo e mantém os dados.

Para deixar no ar em um computador de casa, sem domínio, siga o guia do [servidor de testes](docs/runbooks/servidor-de-testes.md).

## Desenvolver

- **API:** o código fica em `apps/api/src/quadraai`. Depois de mudar, `docker compose up --build --detach api worker`.
- **Painel com atualização automática:** com o ambiente no ar, `pnpm --filter @quadraai/dashboard dev` e abra http://app.localhost:5173.
- **Mudou o contrato da API?** `pnpm types:generate` atualiza `packages/types`. O CI recusa tipos desatualizados.
- **Rota nova do painel?** Use `require()` e uma linha de descrição. Os testes cobram a permissão, o isolamento e a documentação de toda rota.
- **Configuração nova?** Grave por `modules/settings/changes.py`, que cuida da trava, da versão, da auditoria e do `config_version`.
- **Testar um domínio próprio?** `pnpm dev:dns` faz o papel do provedor de DNS da arena. Veja [Certificados e domínios próprios](docs/runbooks/certificados.md#testar-no-seu-computador).
- **Tabela nova de arena?** Use `protect_tenant_table` na migration. O teste I8 reprova tabela sem RLS.

## Verificar

```sh
pnpm lint && pnpm typecheck && pnpm test   # frontends
cd apps/api && uv run ruff check . && uv run mypy && uv run lint-imports && uv run pytest
pnpm e2e                                   # ambiente próprio, apagado no fim
```

Os testes da API usam o PostgreSQL e o armazenamento do Docker (`docker compose up -d --wait db storage`), em bancos e buckets separados dos seus.

## Pastas

| Pasta            | Conteúdo                                                       |
| ---------------- | -------------------------------------------------------------- |
| `apps/api`       | FastAPI, worker e migrations                                   |
| `apps/dashboard` | Painel das arenas e console da plataforma (SPA)                |
| `apps/web`       | Página pública das arenas (SSR)                                |
| `packages/ui`    | Componentes, tema e marca                                      |
| `packages/landing` | Seções da página pública, usadas na prévia do painel           |
| `packages/types` | Tipos gerados do OpenAPI. Não edite à mão                      |
| `infrastructure` | Dockerfiles, Nginx, produção, backup, monitoramento e scripts  |
| `docs`           | [Decisões](docs/adr) e [procedimentos](docs/runbooks)          |
