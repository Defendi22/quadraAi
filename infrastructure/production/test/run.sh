#!/usr/bin/env bash
# SÓ PARA TESTE. Prova a produção em um computador, com segredos descartáveis e sem rede externa.
#   test/run.sh prepare <pasta>                    gera segredos e liga os serviços de apoio
#   test/run.sh prove <pasta> <commit 1> <commit 2>   instala, troca de versão e volta
#   test/run.sh clean <pasta>                      apaga os contêineres e volumes da prova
# As imagens precisam estar em localhost:8150/quadraai-test/quadraai-<nome>:<commit>. A pasta
# guarda segredos e fica fora do repositório.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
action=${1:-}
dir=${2:?informe a pasta}
mkdir -p "$dir/ca"
dir=$(cd "$dir" && { pwd -W 2>/dev/null || pwd; }) # No Windows, o Docker precisa do caminho com a unidade.
export ENV_FILE=$dir/.env DNS_ENV_FILE=$dir/.env.dns STATE_DIR=$dir/state
# Sem isto, o Git Bash reescreveria caminhos de dentro dos contêineres.
export MSYS_NO_PATHCONV=1
cd "$here/.."

support() { IMAGE_TAG=nenhuma docker compose --env-file "$ENV_FILE" "$@"; }

prepare() {
    (
        cd "$dir/ca"
        openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout ca.key -out bundle.pem \
            -subj "/CN=Autoridade da prova" 2>/dev/null
        openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr \
            -subj "/CN=fornecedor-prova.com.br" 2>/dev/null
        printf 'subjectAltName=DNS:*.fornecedor-prova.com.br' >san.ext
        openssl x509 -req -in server.csr -CA bundle.pem -CAkey ca.key -CAcreateserial -days 30 \
            -extfile san.ext -out server.pem 2>/dev/null
    )
    echo "PROVA=sem-credencial" >"$DNS_ENV_FILE"
    cat >"$ENV_FILE" <<ENV
REGISTRY=localhost:8150/quadraai-test
COMPOSE_FILE=compose.yml:test/compose.yml
COMPOSE_PATH_SEPARATOR=:
BASE_DOMAIN=quadraai.com.br
CUSTOM_DOMAIN_IP=8.8.8.8
ACME_EMAIL=prova@quadraai.com.br
ACME_DNS_PROVIDER=cloudflare
CA_DIR=$dir/ca
DB_HOST=banco.fornecedor-prova.com.br
DB_PORT=5432
DB_NAME=quadraai
DB_SSLMODE=verify-full
DB_SSLROOTCERT=/run/ca/bundle.pem
DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DB_API_PASSWORD=$(openssl rand -hex 24)
DB_WORKER_PASSWORD=$(openssl rand -hex 24)
DB_PLATFORM_PASSWORD=$(openssl rand -hex 24)
S3_ENDPOINT_URL=https://s3.fornecedor-prova.com.br
S3_REGION=us-east-1
S3_ACCESS_KEY=$(openssl rand -hex 10)
S3_SECRET_KEY=$(openssl rand -hex 24)
S3_UPLOADS_BUCKET=prova-envios
S3_MEDIA_BUCKET=prova-midia
SMTP_HOST=smtp.fornecedor-prova.com.br
SMTP_PORT=1025
SMTP_USER=prova
SMTP_PASSWORD=$(openssl rand -hex 12)
MAIL_FROM="QuadraAI <nao-responda@quadraai.com.br>"
JWT_PRIVATE_KEY_B64=$(openssl genpkey -algorithm ed25519 | base64 -w0)
JWT_PREVIOUS_PUBLIC_KEYS={}
DATA_ENCRYPTION_KEYS=$(openssl rand 32 | base64 | tr '+/' '-_')
ENV
    support up --detach --wait registry postgres s3 mail dns acme
}

# O que o roteiro manda fazer no painel do provedor: os dois buckets, a leitura da mídia e o CORS.
buckets() {
    IMAGE_TAG=$1 docker compose --env-file "$ENV_FILE" run --rm -T migrate python - <<'PY'
from quadraai.core import storage
from quadraai.core.config import get_settings

storage.bootstrap_buckets()
s = get_settings()
rule = {"AllowedOrigins": [s.dashboard_url], "AllowedMethods": ["PUT"],
        "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 600}
storage._internal().put_bucket_cors(
    Bucket=s.s3_uploads_bucket, CORSConfiguration={"CORSRules": [rule]})
print("buckets prontos")
PY
}

no_leaks() {
    if IMAGE_TAG=nenhuma docker compose --env-file "$ENV_FILE" logs 2>&1 | grep -F segredo-da-prova; then
        echo "ERRO: o link de uma reserva foi parar no log." >&2
        exit 1
    fi
    echo "  ok  o link da reserva não aparece em nenhum log"
}

prove() {
    ./deploy.sh install "$1"
    buckets "$1"
    curl -sk https://localhost:8115/roots/0 >"$dir/acme-root.pem"
    printf 'prova-%s\n' "$(openssl rand -hex 8)" >"$dir/password"
    ./deploy.sh create-admin --email prova@quadraai.com.br --name "Prova" <"$dir/password" |
        sed -n 's/.*[?&]secret=\([A-Z2-7]*\).*/\1/p' >"$dir/totp"
    node test/check.mjs "$dir" first
    no_leaks
    ./deploy.sh deploy "$2"
    node test/check.mjs "$dir" again
    ./deploy.sh rollback
    node test/check.mjs "$dir" again
    ./deploy.sh status
}

case $action in
prepare) prepare ;;
prove) prove "${3:?}" "${4:?}" ;;
clean) support --profile jobs down --volumes ;;
*) sed -n '2,7s/^# \{0,1\}//p' "$0" && exit 2 ;;
esac
