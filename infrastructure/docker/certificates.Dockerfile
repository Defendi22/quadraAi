# Emite e renova certificados (PLAN.md, seção 8.4). Uso em docs/runbooks/certificados.md.
FROM goacme/lego:v5.10.3@sha256:0fa29493509862be957ae838f71b1694dc62f57bd39deedad339b9d62d43bbf3
RUN apk upgrade --no-cache
# O mesmo usuário do Nginx, que lê os certificados. A conta e o estado ficam só aqui.
RUN install -d -o 101 -g 101 /certificates /acme /state
COPY infrastructure/certificates/certificates.sh /usr/local/bin/certificates
RUN chmod 755 /usr/local/bin/certificates
USER 101:101
ENTRYPOINT ["certificates"]
CMD ["watch"]
