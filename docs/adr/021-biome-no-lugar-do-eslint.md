# ADR-021: Biome para lint e formatação dos frontends

Situação: aceita em 31/12/2026.

## Decisão

Biome para lint e formatação dos frontends.

## Motivo

O TypeScript 7 é a versão atual, e o `typescript-eslint` ainda exige uma anterior à 6.1. Manter o TypeScript antigo só pelo lint atrasaria todo o resto. O Biome não depende do TypeScript instalado e reúne lint, formatação e ordem de imports. Os arquivos `.md` e os componentes gerados pelo shadcn ficam fora dele. Vale reavaliar quando o `typescript-eslint` aceitar o TypeScript 7 e se fizer falta alguma regra específica.

## Alternativas descartadas

ESLint com `typescript-eslint` e Prettier, TypeScript 6.

## Custo aceito

Menos regras prontas para React do que o ESLint.
