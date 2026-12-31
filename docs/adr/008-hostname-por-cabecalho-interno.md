# ADR-008: Hostname repassado por cabeçalho interno controlado pelo Nginx

Situação: aceita em 31/12/2026.

## Decisão

Hostname repassado por cabeçalho interno controlado pelo Nginx.

## Motivo

O Nginx apaga o que o cliente enviar em `X-Tenant-Host` e grava o host que ele mesmo recebeu. O SSR repassa esse valor à API. Há teste de ponta a ponta que envia o cabeçalho forjado e confere que a arena não muda.

## Alternativas descartadas

Confiar no `Host` ou em `X-Forwarded-Host`.

## Custo aceito

A API não pode ser exposta diretamente.
