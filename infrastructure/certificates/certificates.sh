#!/bin/sh
# Emite e renova certificados com o lego, que consulta a autoridade (ARI) sobre a hora de renovar.
#   certificates          emite o que falta e renova o que venceu o prazo, uma vez
#   certificates watch    o mesmo, para sempre
#
# BASE_DOMAIN        domínio da plataforma. O curinga cobre o painel e os subdomínios das arenas
# ACME_DNS_PROVIDER  provedor de DNS do curinga, como "cloudflare". As credenciais vão nas
#                    variáveis do provedor: https://go-acme.github.io/lego/dns/
# API_URL            de onde vem a lista de domínios próprios
# ACME_SERVER, ACME_EMAIL, NEW_EVERY e RENEW_EVERY são opcionais (intervalos em segundos)
set -u

# Uma falha de validação por endereço a cada 15 minutos fica abaixo do limite de 5 por hora.
NEW_EVERY=${NEW_EVERY:-900}
RENEW_EVERY=${RENEW_EVERY:-21600}

log() { echo "$(date -u +%FT%TZ) $*"; }

# issue <nome do arquivo> <opções do lego>
issue() {
    name=$1
    shift
    if ! /lego run --accept-tos --path /state --cert.name "$name" --pem \
        --no-random-sleep --log.format text --log.level warn \
        ${ACME_SERVER:+--server "$ACME_SERVER"} ${ACME_EMAIL:+--email "$ACME_EMAIL"} \
        ${ACME_SKIP_VERIFY:+--tls-skip-verify} "$@"; then
        log "ERRO: sem certificado para $name"
        return 1
    fi
    if ! cmp -s "/state/certificates/$name.pem" "/certificates/$name.pem"; then
        # Copia ao lado e troca de uma vez: o Nginx nunca lê um arquivo pela metade.
        (umask 077 && cp "/state/certificates/$name.pem" "/certificates/.$name.new") &&
            mv "/certificates/.$name.new" "/certificates/$name.pem" && log "Certificado novo: $name"
    fi
}

# pass <new|all>: só o que ainda não tem certificado, ou tudo
pass() {
    failed=0
    if [ -n "${ACME_DNS_PROVIDER:-}" ] && { [ "$1" = all ] || [ ! -f /certificates/_plataforma.pem ]; }; then
        # shellcheck disable=SC2086
        issue _plataforma --dns "$ACME_DNS_PROVIDER" ${ACME_DNS_OPTIONS:-} \
            -d "$BASE_DOMAIN" -d "*.$BASE_DOMAIN" || failed=1
    fi
    if ! hostnames=$(wget -qO- -T 10 "$API_URL/api/internal/certificate-hostnames"); then
        log "ERRO: a API não respondeu a lista de domínios"
        return 1
    fi
    for hostname in $hostnames; do
        case $hostname in *[!a-z0-9.-]* | .* | -*) continue ;; esac
        if [ "$1" = all ] || [ ! -f "/certificates/$hostname.pem" ]; then
            issue "$hostname" --http --http.webroot /acme -d "$hostname" || failed=1
        fi
    done
    return "$failed"
}

case ${1:-once} in
once) pass all ;;
watch)
    trap 'exit 0' TERM INT
    last=0
    while :; do
        now=$(date +%s)
        if [ $((now - last)) -ge "$RENEW_EVERY" ]; then
            pass all
            last=$now
        else
            pass new
        fi
        sleep "$NEW_EVERY" &
        wait $!
    done
    ;;
*)
    echo "uso: certificates [once|watch]" >&2
    exit 2
    ;;
esac
