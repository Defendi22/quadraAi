#!/usr/bin/env bash
# Instala ou atualiza o servidor de testes. Uso: up.sh [IP do servidor]
# Sem o IP, usa o do Tailscale, que não muda. Precisa só de Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."

address=${1:-$(tailscale ip -4 2>/dev/null | head -n 1 || true)}
if ! [[ $address =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
    echo "Informe o IP do servidor, como: $0 192.168.0.10" >&2
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    echo "O Docker não respondeu. Rode de novo com sudo na frente." >&2
    exit 1
fi
# O sslip.io responde com o IP escrito no próprio nome, então cada arena ganha um endereço sem
# domínio registrado. Quem não está na mesma rede não chega a esse IP.
domain=${address//./-}.sslip.io

value_of() { if [[ -f .env ]]; then sed -n "s/^$1=//p" .env | tail -n 1; fi; }
set_value() {
    if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >>.env; fi
}

# O endereço de cada arena fica gravado no banco.
installed=$(value_of BASE_DOMAIN)
if [[ -n $installed && $installed != localhost && $installed != "$domain" ]]; then
    echo "Este servidor foi instalado em $installed, e o endereço não muda depois." >&2
    echo "Para recomeçar do zero, apagando os dados: docker compose down --volumes && rm .env" >&2
    exit 1
fi

umask 077
node=$(sed -n 's/^FROM \(node:[^ ]*\).*/\1/p' infrastructure/docker/web.Dockerfile | head -n 1)
docker run --rm -v "$PWD:/app" -w /app "$node" node infrastructure/scripts/setup-dev.mjs
chmod 600 .env
set_value COMPOSE_FILE docker-compose.yml:infrastructure/test-server/compose.yml
set_value BASE_DOMAIN "$domain"
set_value BIND_ADDRESS 0.0.0.0
set_value HTTP_PORT 8090
# A senha das contas de exemplo é pública no repositório, então aqui vale outra.
if [[ -z $(value_of DEMO_PASSWORD) ]]; then
    set_value DEMO_PASSWORD "quadra-$(od -An -N5 -tx1 /dev/urandom | tr -d ' \n')"
fi

docker compose up --build --detach --wait --quiet-pull

cat <<END

No ar.

  Painel           http://app.$domain:8090
  Página da arena  http://arenaalpha.$domain:8090
  E-mails          http://$address:$(value_of MAIL_PORT)

  Conta            dono@arenaalpha.example.com
  Senha            $(value_of DEMO_PASSWORD)
END
