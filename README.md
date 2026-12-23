# Bilheteria serverless (AWS)

Venda de ingressos sem servidor: cadastro de evento, opções de ingresso, compra com reserva e cobrança por
boleto/Pix híbrido pela Wakeup, aviso antes do evento, check-in por QR code na portaria e certificado em PDF.
Infraestrutura inteira em Terraform, região São Paulo, seguindo os parâmetros dos slides de
*Computação em Nuvem & Arquiteturas Cloud-Native*.

## Por onde começar

| Guia | Conteúdo |
|---|---|
| [01 – Conta AWS](docs/01-conta-aws.md) | criar a conta, MFA, usuário de trabalho, região, alerta de custo |
| [02 – Ferramentas](docs/02-ferramentas.md) | Node, AWS CLI (`aws login`), Terraform, Docker; rodar tudo no seu computador |
| [03 – Publicar](docs/03-deploy.md) | bootstrap, `init/plan/apply`, primeiro acesso, teste de ponta a ponta, GitHub Actions |
| [04 – Produção](docs/04-producao.md) | domínio, SES fora do sandbox, integração Wakeup, limites, alarmes, LGPD, custos |
| [Arquitetura](docs/arquitetura.md) | do quadro para a AWS, fluxo da compra, decisões ligadas aos slides, modelo de dados |
| [Artigo (PDF)](docs/artigo/artigo-bilheteria-serverless.pdf) | artigo acadêmico no modelo do manual da faculdade; refazer com `sh docs/artigo/gerar-pdf.sh` |

Para ver funcionando agora, sem conta na AWS (precisa de Node 22 e Docker):

```bash
npm ci
```

```bash
npm run db:local
```

```bash
npm run local
```

Abra <http://localhost:5173>, entre como organizador e portaria na tela de login simulada, crie um evento,
compre, pague (simulado), faça o check-in pelo código e veja o certificado. O modo local usa pagamento
simulado; ele não chama a Wakeup nem emite boletos reais.

## Peças

```
frontend/            site (SPA sem framework): vitrine, compra, meus ingressos, organizador, portaria
services/handlers/   9 funções Lambda (Node.js 22, arm64)
services/lib/        regras comuns: banco, Wakeup, QR assinado, PDF, e-mails, validação, logs
services/routes.json rotas da API (o Terraform e o modo local leem daqui)
infra/bootstrap/     state do Terraform, orçamento, CloudTrail, papel do GitHub (uma vez por conta)
infra/app/           tudo do ambiente (dev ou prod): DynamoDB, API, Cognito, filas, Step Functions...
infra/app/tests/     testes da infraestrutura com AWS simulada (terraform test)
scripts/             build, modo local, exclusão LGPD
test/                unidade e integração (DynamoDB Local)
.github/workflows/   CI/CD: testes, dev automático, produção com aprovação
```

## Testes

| Comando | O que cobre |
|---|---|
| `npm test` | QR assinado, validações, regras de agenda, PDF, webhook |
| `npm run test:integration` | fluxo inteiro contra DynamoDB Local: 8 pessoas disputando 3 vagas, idempotência, expiração da reserva, check-in de uso único, certificado, e-mail sem duplicar, ingresso gratuito |
| `npm run test:infra` | `terraform validate` e `terraform test`: dev, produção com domínio e WAF, configuração inválida barrada |

## O que é simulado

- **Pagamento**: `payment_mode = "simulado"` mostra um botão de teste sem cobrança real. Em
  `payment_mode = "gateway"`, a API Wakeup emite boleto e Pix híbrido e envia a liquidação por webhook.
  Produção permanece em `indisponivel` até cadastrar as credenciais Wakeup por organizador e definir a duração
  da reserva de vagas (guia 04, seção 4.4).
- **E-mail**: real (SES), mas no sandbox só chega para endereços verificados até a AWS liberar a conta.
