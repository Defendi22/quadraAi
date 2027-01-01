# Certificados e domínios próprios

Para quem opera o QuadraAI. O serviço `certificates` emite e renova sozinho. Use esta página para ligar um ambiente novo e quando um alerta chegar.

## Como funciona

- **Curinga** (`quadraai.com.br` e `*.quadraai.com.br`): cobre o painel e todas as arenas. A posse é comprovada por um registro de DNS que o serviço cria e apaga.
- **Domínio próprio:** um certificado por endereço, só depois que o DNS da arena confere. A prova passa por HTTP, na porta 80.
- A cada 15 minutos o serviço emite o que falta. A cada 6 horas pergunta à Let's Encrypt se é hora de renovar.
- O Nginx passa a usar um certificado novo em até 1 minuto, sem reiniciar.

## Ligar um ambiente

Em produção, siga [Produção](producao.md): o `deploy.sh` já faz os passos 2 em diante e emite o curinga antes de abrir as portas.

1. **DNS da plataforma.** Aponte `quadraai.com.br` e `*.quadraai.com.br` para o servidor, e `dominios.quadraai.com.br` para o IP reservado aos domínios próprios. Não use IPv6: a borda ainda não atende.
2. **API e worker:**

   | Variável                    | Valor                                                                 |
   | --------------------------- | --------------------------------------------------------------------- |
   | `QUADRAAI_CUSTOM_DOMAIN_IP` | O IP reservado. As arenas gravam este número no DNS delas: não troque |
   | `QUADRAAI_DNS_SERVERS`      | `1.1.1.1:53,8.8.8.8:53`, ou vazio para usar os do sistema             |
   | `QUADRAAI_EDGE_TLS_ADDRESS` | Onde o worker alcança o Nginx por HTTPS. Padrão: `nginx:8443`         |

   Não defina `QUADRAAI_EDGE_TLS_VERIFY`. Só o ambiente local desliga essa conferência.

3. **Serviço `certificates`:**

   | Variável            | Valor                                                                                             |
   | ------------------- | ------------------------------------------------------------------------------------------------- |
   | `BASE_DOMAIN`       | `quadraai.com.br`                                                                                 |
   | `API_URL`           | Endereço interno da API, como `http://api:8000`                                                   |
   | `ACME_EMAIL`        | E-mail da equipe                                                                                  |
   | `ACME_DNS_PROVIDER` | Provedor de DNS do curinga, como `cloudflare`. A credencial vai nas variáveis da [página do provedor](https://go-acme.github.io/lego/dns/) |
   | `ACME_SERVER`       | Na primeira vez, `https://acme-staging-v02.api.letsencrypt.org/directory`                         |

   Dê à credencial de DNS só o direito de editar esta zona. `ACME_SKIP_VERIFY` e `EXEC_*` são do ambiente local.

4. Emita com `docker compose run --rm certificates once`. O navegador ainda acusa o certificado, porque ele é de teste.
5. Deu certo? Remova `ACME_SERVER`, apague o certificado de teste e emita de novo. Agora é o definitivo.

   ```sh
   docker compose run --rm --entrypoint sh certificates -c 'rm -f /certificates/_plataforma.pem /state/certificates/_plataforma.*'
   docker compose run --rm certificates once
   ```

6. Ligue `FORCE_HTTPS=on` no Nginx. **Só depois do passo 5:** antes disso o painel fica inacessível.

**O provedor de DNS não tem API?** Crie nele um CNAME fixo de `_acme-challenge.quadraai.com.br` para um nome em outra zona, em um provedor que tenha. O serviço segue o CNAME. Use a credencial desse outro provedor.

## Uma arena quer usar o domínio dela

A arena faz tudo em **Configurações > Domínio**. O módulo "Domínio próprio" precisa estar no plano e ligado.

| Situação no painel | O que significa                                                        | Prazo                                  |
| ------------------ | ---------------------------------------------------------------------- | -------------------------------------- |
| Aguardando DNS     | Falta o TXT que comprova a posse                                       | 7 dias, depois passa a "Falhou"        |
| Falta apontar      | A posse está comprovada, mas o endereço ainda não leva até aqui        | Sem prazo                              |
| Em preparo         | O DNS confere. O certificado sai na próxima passada, em até 15 minutos | 3 dias, depois passa a "Falhou"        |
| No ar              | A arena já pode usar o endereço como principal                         |                                        |
| Com falha          | O DNS deixou de apontar. As visitas voltam ao subdomínio               | 14 dias, depois passa a "Desativado"   |

Para não esperar os 15 minutos: `docker compose run --rm certificates once`.

## Alertas no log

| Evento                     | Quem registra  | O que fazer                                                                                     |
| -------------------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| `certificate_missing`      | worker         | O curinga não está no ar. **Afeta todas as arenas.** Emita agora e leia a mensagem de erro       |
| `certificate_expiring`     | worker         | Falta menos de 1/4 da validade, e a renovação já devia ter saído. Leia o log do `certificates`   |
| `ERRO: sem certificado para …` | `certificates` | A linha anterior traz o motivo da Let's Encrypt. Em domínio próprio, quase sempre é o DNS da arena |
| `ERRO: a API não respondeu …`  | `certificates` | A API está fora do ar. O curinga não depende dela                                          |
| `domain_dns_unavailable`   | worker         | Os servidores de DNS não respondem. Nenhum domínio muda de situação por isso                    |

## Limites da Let's Encrypt

Conferidos em 31/12/2026 na [página oficial](https://letsencrypt.org/docs/rate-limits/). Renovação feita na hora indicada por ela não conta.

- 50 certificados por domínio registrado a cada 7 dias.
- 5 certificados para o **mesmo conjunto de nomes** a cada 7 dias. Por isso, **não apague o volume `acme-state`**: ele guarda a conta e os certificados emitidos.
- 5 falhas de validação por endereço a cada hora. Corrija a causa antes de insistir.

## Remover um domínio

Quando a arena remove o endereço, ele sai da lista e não é mais renovado. O arquivo antigo fica em `/certificates` até vencer, sem efeito: a página responde 404. Para apagar antes, remova `/certificates/<endereço>.pem`.

## Testar no seu computador

O ambiente local traz um DNS e uma autoridade certificadora de testes. Nada sai da máquina.

1. No painel, cadastre `www.minhaarena.test` e copie o valor do TXT.
2. Rode `pnpm dev:dns minhaarena.test "quadraai-verify=…"`, que cria os registros como a arena faria.
3. Clique em **Conferir agora**. O certificado sai em segundos.
4. Confira a página: `curl -k --resolve www.minhaarena.test:8443:127.0.0.1 https://www.minhaarena.test:8443/`.

`pnpm dev:dns minhaarena.test --clear` apaga os registros, para ver o que acontece quando o DNS deixa de apontar.
