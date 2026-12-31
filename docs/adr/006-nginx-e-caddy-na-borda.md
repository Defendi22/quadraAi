# ADR-006: Nginx com certificado curinga e, depois, Caddy só para domínios próprios

Situação: aceita em 31/12/2026.

## Decisão

Nginx com certificado curinga e, depois, Caddy só para domínios próprios.

## Motivo

O Nginx atende bem a um curinga e a poucos domínios. Emitir certificados para centenas de domínios exigiria construir emissão, renovação e controle de limites. O Caddy já faz isso. Mantê-lo restrito aos domínios próprios evita que um problema de certificado afete o painel e os subdomínios. Um serviço gerenciado de borda é a alternativa se a operação do Caddy pesar, com custo e dependência de fornecedor.

## Alternativas descartadas

Caddy desde o início, automação própria no Nginx, serviço gerenciado de borda.

## Custo aceito

Dois componentes de borda após a automação.
