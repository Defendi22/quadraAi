# ADR-022: Imagens enviadas direto ao armazenamento e refeitas no worker

Situação: aceita em 31/12/2026.

## Decisão

O navegador envia a imagem direto ao armazenamento S3, com um endereço assinado que vale por 10 minutos e fixa o tipo e o tamanho. O arquivo cai em um bucket privado. O worker confere o conteúdo, gera versões novas e as grava em um bucket de leitura pública. O original é apagado.

Em desenvolvimento e nos testes, o papel do S3 é do Versity Gateway.

## Motivo

- A API não recebe arquivos, então um envio grande não ocupa os processos dela.
- O tipo declarado pelo navegador não prova nada. Decodificar e codificar de novo descarta arquivo disfarçado, dados do aparelho e localização.
- Com dois buckets, um arquivo ainda não conferido nunca tem endereço público.
- O nome do arquivo final nunca se repete, então ele pode ficar em cache para sempre.
- O Versity Gateway tem licença Apache 2.0, é um só processo e grava em uma pasta comum. O código usa só operações básicas do S3, então trocar o provedor é mudar variáveis de ambiente.

## Alternativas descartadas

Envio passando pela API. Um só bucket, com permissão por arquivo. Guardar o original. Gerar as versões a cada acesso.

## Custo aceito

A imagem leva alguns segundos para ficar pronta, e o painel precisa mostrar essa espera. Uma versão em tamanho novo exige enviar a imagem de novo, porque o original não existe mais. O provedor de produção precisa aceitar `Content-Length` assinado, o que deve ser conferido na homologação.

O bucket de envio precisa de uma regra de CORS que aceite `PUT` com `Content-Type` vindo do endereço do painel. Em desenvolvimento, quem responde por isso é o Nginx.
