# Servidor de testes

Um computador com Ubuntu em casa roda o QuadraAI com arenas de exemplo, sem domínio registrado e sem abrir portas no roteador. Só entra quem está na mesma rede [Tailscale](https://tailscale.com) ou na rede da casa.

Use só dados inventados: as conexões são HTTP, os e-mails não saem do servidor e não há cópia de segurança. Arenas de verdade vão para a [produção](producao.md).

## Instalar

O servidor precisa de Docker, Git e Tailscale. Um Funnel ou Serve antigo pode expor portas à internet, então desligue antes:

```sh
sudo tailscale funnel reset
sudo tailscale serve reset
git clone --branch fase-5 https://github.com/Defendi22/quadraAi.git quadraai
cd quadraai
sudo bash infrastructure/test-server/up.sh
```

No fim aparecem os endereços e a senha das contas de exemplo, sorteada só para este servidor. As contas estão no [README](../../README.md#rodar). Para abrir no celular, ligue o Tailscale nele com a mesma conta.

O endereço usa o IP do Tailscale, que não muda. Ele termina em `.sslip.io`, um serviço público de DNS que responde com o IP escrito no nome. Para usar só na rede da casa, informe o IP local: `up.sh 192.168.0.10`.

## Dia a dia

| Para                                | Rode na pasta `quadraai`                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| Atualizar                           | `git pull` e depois `sudo bash infrastructure/test-server/up.sh`                           |
| Ver a situação                      | `sudo docker compose ps`                                                                   |
| Ver os erros                        | `sudo docker compose logs --tail 50 api worker`                                            |
| Código de 6 números do Super Admin  | `sudo docker compose run --rm migrate python -m quadraai.cli totp`                         |
| Parar, mantendo os dados            | `sudo docker compose stop`                                                                 |
| Apagar tudo, inclusive os dados     | `sudo docker compose down --volumes && sudo rm .env`                                       |

Depois de reiniciar o computador, tudo volta sozinho. O que foi parado com `stop` só volta com `up.sh`.

## Limites

- O endereço fica gravado no banco. Para trocar, apague tudo e instale de novo.
- O certificado é de testes, então o domínio próprio de uma arena não funciona aqui.
- Mostrar a página para quem está fora da sua rede exige um domínio e um túnel, como o Cloudflare Tunnel.
