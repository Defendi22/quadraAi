# ADR-007: Tenant do painel no caminho da URL, com vínculo conferido a cada requisição

Situação: aceita em 31/12/2026.

## Decisão

Tenant do painel no caminho da URL, com vínculo conferido a cada requisição.

## Motivo

Com o tenant no JWT, trocar de arena em uma aba afetaria a outra, e um funcionário removido manteria acesso até o token expirar.

## Alternativas descartadas

Tenant no JWT, cabeçalho.

## Custo aceito

Uma consulta indexada a mais por requisição.
