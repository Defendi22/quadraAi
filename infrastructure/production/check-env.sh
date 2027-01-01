#!/usr/bin/env bash
# Confere o .env de produção antes do deploy. Mostra o nome do que está errado, nunca o valor.
#   ./check-env.sh [arquivo]
set -uo pipefail
cd "$(dirname "$0")" || exit 1

file=${1:-${ENV_FILE:-.env}}
dns_file=${DNS_ENV_FILE:-.env.dns}
errors=0

fail() {
    echo "  - $1: $2" >&2
    errors=$((errors + 1))
}
# O mesmo que o Compose lê: a última linha vale, e as aspas em volta não contam.
value_in() {
    sed -n "s/^$2=//p" "$1" | tail -n 1 | tr -d '\r' |
        sed -E -e "s/^\"(.*)\"[[:space:]]*$/\1/;t" -e "s/^'(.*)'[[:space:]]*$/\1/;t" -e 's/[[:space:]]+#.*$//'
}
value() { value_in "$file" "$1"; }
# Vazio já foi avisado como falta de preencher.
matches() { [ -z "$(value "$1")" ] || [[ $(value "$1") =~ $2 ]] || fail "$1" "$3"; }

if [ ! -f "$file" ]; then
    echo "ERRO: não encontrei $file. Copie .env.example e preencha." >&2
    exit 1
fi
if [ "$(uname -s)" = Linux ]; then
    for secret in "$file" "$dns_file"; do
        [ ! -f "$secret" ] || [[ $(stat -c %a "$secret") =~ ^[46]00$ ]] ||
            fail "$(basename "$secret")" "outras pessoas do servidor podem ler. Rode chmod 600"
    done
fi

required="REGISTRY COMPOSE_FILE BASE_DOMAIN CUSTOM_DOMAIN_IP ACME_EMAIL ACME_DNS_PROVIDER DB_HOST
    DB_PORT DB_NAME DB_SSLMODE DB_SSLROOTCERT DB_OWNER_PASSWORD DB_API_PASSWORD DB_WORKER_PASSWORD
    DB_PLATFORM_PASSWORD S3_ENDPOINT_URL S3_REGION S3_ACCESS_KEY S3_SECRET_KEY S3_UPLOADS_BUCKET
    S3_MEDIA_BUCKET SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD MAIL_FROM JWT_PRIVATE_KEY_B64
    JWT_PREVIOUS_PUBLIC_KEYS DATA_ENCRYPTION_KEYS"
for name in $required; do
    [ -n "$(value "$name")" ] || fail "$name" "falta preencher"
done

# Texto de exemplo esquecido e endereços que só existem em desenvolvimento.
placeholder='troque|preencha|change-?me|placeholder|your[-_]|seu[-_]|xxxx|example\.|exemplo|<[^@]*>$'
development='localhost|127\.0\.0\.1|0\.0\.0\.0|\.test$|\.test[:/>]|\.local$|mailpit|quadra-demo'
while IFS= read -r name; do
    content=$(value "$name")
    lower=${content,,}
    [[ $name != JWT_PRIVATE_KEY_B64 && $name != DATA_ENCRYPTION_KEYS ]] || lower=""
    [[ ! $lower =~ $placeholder ]] || fail "$name" "ainda tem um valor de exemplo"
    # Um registro de imagens na própria máquina é válido.
    [[ $name = REGISTRY || ! $lower =~ $development ]] || fail "$name" "é um valor de desenvolvimento"
    # O Compose trocaria o que vem depois do cifrão por uma variável.
    [[ $content != *'$'* ]] || fail "$name" "não pode ter o caractere \$"
    # Uma variável do terminal ganharia do arquivo sem ninguém perceber.
    [ -z "${!name+x}" ] || [ "${!name}" = "$content" ] ||
        fail "$name" "também está definida no terminal, com outro valor. Rode unset $name"
    case $name in
    QUADRAAI_* | DEMO_TOTP_SECRET | EXEC_* | ACME_SKIP_VERIFY | FORCE_HTTPS | IMAGE_TAG)
        fail "$name" "não é uma variável de produção. Apague a linha"
        ;;
    esac
done < <(sed -nE 's/^([A-Za-z_][A-Za-z0-9_]*)=.*/\1/p' "$file" | sort -u)

matches REGISTRY '^[a-z0-9][a-z0-9.:/_-]*[a-z0-9]$' "use minúsculas, sem https:// e sem barra no fim"
matches BASE_DOMAIN '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$' "use só o domínio, em minúsculas"
matches ACME_EMAIL '^[^@ ]+@[^@ ]+\.[a-z]+$' "não parece um e-mail"
matches BOOKING_RATE '^[1-9][0-9]*r/[sm]$' "use um número e r/s, como 3r/s"
matches ACME_DNS_PROVIDER '^[a-z0-9-]+$' "use o código da lista do lego"
matches DB_HOST '^[A-Za-z0-9.-]+$' "use só o endereço, sem porta"
matches S3_ENDPOINT_URL '^https://[a-z0-9.-]+(:[0-9]+)?$' "precisa começar com https:// e não ter caminho"
matches MAIL_FROM '^[^<>@]+ <[^<>@ ]+@[^<>@ ]+\.[a-z]+>$|^[^<>@ ]+@[^<>@ ]+\.[a-z]+$' 'use "Nome <endereço>"'

[ "$(value ACME_DNS_PROVIDER)" != exec ] || fail ACME_DNS_PROVIDER "exec é só do ambiente de testes"
[ "$(value SMTP_PORT)" != 465 ] || fail SMTP_PORT "a 465 não usa STARTTLS. Use a 587"
[ -z "$(value S3_MEDIA_BUCKET)" ] || [ "$(value S3_UPLOADS_BUCKET)" != "$(value S3_MEDIA_BUCKET)" ] ||
    fail S3_MEDIA_BUCKET "é o mesmo bucket dos envios, que precisa ser privado"

# Faixas internas e de documentação não servem para o DNS das arenas.
ip=$(value CUSTOM_DOMAIN_IP)
if [ -n "$ip" ] && { [[ ! $ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] ||
    [[ $ip =~ ^(0|10|127|169\.254|192\.168|192\.0\.2|198\.51\.100|203\.0\.113|172\.(1[6-9]|2[0-9]|3[01]))\. ]]; }; then
    fail CUSTOM_DOMAIN_IP "precisa ser um IPv4 público"
fi

mode=$(value DB_SSLMODE)
if [ "$mode" != verify-full ] && ! { [ "$mode" = disable ] && [ "$(value DB_HOST)" = db ]; }; then
    fail DB_SSLMODE "use verify-full. Só o banco neste servidor (DB_HOST=db) aceita disable"
fi
root=$(value DB_SSLROOTCERT)
ca_dir=$(value CA_DIR)
[[ $root != /run/ca/* ]] || [ -f "${ca_dir:-ca}/${root#/run/ca/}" ] ||
    fail DB_SSLROOTCERT "não encontrei o arquivo ${root#/run/ca/} na pasta ca"

[[ $(value COMPOSE_FILE) != *backup/compose.yml* ]] || [ -n "$(value POSTGRES_PASSWORD)" ] ||
    fail POSTGRES_PASSWORD "falta preencher"
if [[ $(value COMPOSE_FILE) == *monitoring/compose.yml* ]]; then
    for name in ALERT_MAIL_TO ALERT_MAIL_FROM ALERT_SMTP_ADDRESS; do
        [ -n "$(value "$name")" ] || fail "$name" "falta preencher"
    done
    [ -n "$(value ALERT_HEARTBEAT_URL)" ] ||
        echo "AVISO: sem ALERT_HEARTBEAT_URL, ninguém é avisado se o servidor inteiro cair." >&2
else
    echo "AVISO: o monitoramento está desligado. Veja docs/runbooks/monitoramento.md." >&2
fi
seen=" "
for name in DB_OWNER_PASSWORD DB_API_PASSWORD DB_WORKER_PASSWORD DB_PLATFORM_PASSWORD DB_ADMIN_PASSWORD \
    POSTGRES_PASSWORD; do
    content=$(value "$name")
    [ -n "$content" ] || continue
    [[ $content =~ ^[A-Za-z0-9]+$ ]] || fail "$name" "use só letras e números"
    [ "$name" = DB_ADMIN_PASSWORD ] || [ ${#content} -ge 24 ] || fail "$name" "use pelo menos 24 caracteres"
    [[ $seen != *" $content "* ]] || fail "$name" "repete a senha de outro papel"
    seen+="$content "
done

# Só a descrição da parte pública sai do openssl.
key=$(value JWT_PRIVATE_KEY_B64 | base64 -d 2>/dev/null | openssl pkey -noout -text_pub 2>/dev/null)
if [ -n "$(value JWT_PRIVATE_KEY_B64)" ] && [[ ${key^^} != *ED25519* ]]; then
    fail JWT_PRIVATE_KEY_B64 "não é uma chave Ed25519 em base64"
fi
fernet='[A-Za-z0-9_-]{43}='
matches DATA_ENCRYPTION_KEYS "^$fernet(,$fernet)*$" \
    "não é uma lista de chaves de 32 bytes em base64"

# Segredo copiado do ambiente local, quando os dois estão na mesma máquina.
if [ -f ../../.env ]; then
    for name in DB_OWNER_PASSWORD DB_API_PASSWORD DB_WORKER_PASSWORD DB_PLATFORM_PASSWORD \
        S3_SECRET_KEY JWT_PRIVATE_KEY_B64 DATA_ENCRYPTION_KEYS; do
        content=$(value "$name")
        [ -z "$content" ] || [ "$content" != "$(value_in ../../.env "$name")" ] ||
            fail "$name" "é o mesmo segredo do ambiente de desenvolvimento"
    done
fi

if [ ! -f "$dns_file" ]; then
    fail .env.dns "falta o arquivo com a credencial do provedor de DNS"
elif ! grep -qE '^[A-Z][A-Z0-9_]*=.+' "$dns_file"; then
    fail .env.dns "nenhuma credencial preenchida"
elif grep -qiE "^[A-Z0-9_]+=.*($placeholder)" "$dns_file"; then
    fail .env.dns "ainda tem um valor de exemplo"
fi

if [ "$errors" -gt 0 ]; then
    echo "ERRO: $errors problema(s) em $(basename "$file"). Nada foi implantado." >&2
    exit 1
fi
[ -z "$(value ACME_SERVER)" ] ||
    echo "AVISO: ACME_SERVER está definido. Os navegadores vão recusar o certificado de ensaio." >&2
echo "Configuração conferida."
