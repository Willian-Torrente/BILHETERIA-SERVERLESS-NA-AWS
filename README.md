# Bilheteria serverless (AWS)

Venda de ingressos sem servidor: cadastro de evento, opções de ingresso, compra com reserva e cobrança por
boleto/Pix híbrido pela Wakeup Solutions, aviso antes do evento, check-in por QR code na portaria e certificado em PDF.
Infraestrutura inteira em Terraform, seguindo os parâmetros de
*Computação em Nuvem & Arquiteturas Cloud-Native*.

- **Demonstração (ambiente dev):** <https://d36unxktto1oci.cloudfront.net>
  > Ambiente de teste. O pagamento é **simulado** (nenhum valor é cobrado) e os e-mails só chegam para
  > endereços verificados, porque a conta SES ainda está no sandbox. Os dados podem ser apagados a qualquer momento.
- **Artigo acadêmico:** [PDF](artigo-bilheteria-serverless.pdf), no modelo do manual da faculdade.

## Arquitetura

```mermaid
flowchart LR
  U([Navegador]) --> CF[CloudFront<br/>+ WAF em prod]
  CF -->|site estático| S3[(S3)]
  CF -->|/api/*| API[API Gateway HTTP]
  U -. login .-> COG[Cognito]
  API -. JWT .-> COG
  API --> L[Lambdas<br/>eventos · pedidos · pagamentos · check-in · certificados]
  L --> DB[(DynamoDB<br/>tabela única)]
  L --> SFN[Step Functions<br/>fluxo do pedido]
  SFN --> L
  WK[Wakeup<br/>boleto / Pix] -->|webhook| API
  L --> QP[[SQS pagamentos]] --> L
  L --> EB{{EventBridge}} --> QN[[SQS notificações]] --> N[Lambda notificações] --> SES[SES e-mail]
  SCH[EventBridge Scheduler] -->|lembrete e certificado| L
  QP -. falhas .-> DLQ[[DLQs]] -.-> CW[CloudWatch<br/>alarmes] -.-> SNS[SNS e-mail]
```

- **Compra:** a reserva segura as vagas por alguns minutos. A Step Functions espera o pagamento e, se ele
  não chega, libera as vagas. Cada pedido vira uma única execução, o que impede cobrança ou ingresso em dobro.
- **Ingresso:** o QR code é assinado com uma chave guardada no Secrets Manager, e o check-in aceita cada
  ingresso uma vez só.
- **E-mails:** os serviços publicam fatos ("pedido emitido", "certificado emitido") no EventBridge. A função
  de notificações lê a fila e manda o e-mail, com idempotência para nunca enviar duas vezes.
- **Agenda:** ao publicar um evento, o Scheduler agenda o lembrete e a geração dos certificados para quem fez check-in.
- **Segurança:** não há chave da AWS no repositório. O GitHub Actions entra na AWS por OIDC, com credenciais
  temporárias, e só a branch `main` e o ambiente `producao` (com aprovação) podem publicar.

## Rodar no seu computador (sem conta na AWS)

Precisa de Node 22 e Docker.

```bash
npm ci
npm run db:local     # sobe o DynamoDB Local no Docker
npm run local        # build + API e site locais
```

Abra <http://localhost:5173>, entre como organizador e portaria na tela de login simulada, crie um evento,
compre, pague (simulado), faça o check-in pelo código e veja o certificado. O modo local não chama a Wakeup
nem emite boletos reais. Para parar o banco: `docker stop bilheteria-ddb-local`.

## Publicar na AWS

Resumo do caminho que este repositório usa:

1. **Base da conta (uma vez):** em `infra/bootstrap`, crie o bucket do state, o CloudTrail, o orçamento
   mensal com alerta por e-mail e o papel de deploy do GitHub:
   ```bash
   cd infra/bootstrap
   terraform init
   terraform apply \
     -var="budget_email=SEU_EMAIL" \
     -var="github_repository=DONO/REPOSITORIO"
   ```
   Se o repositório usa o formato imutável do token OIDC (veja com
   `gh api repos/DONO/REPOSITORIO/actions/oidc/customization/sub`), passe também
   `-var="github_sub_prefix=<sub_claim_prefix>"`.
   Guarde uma cópia do `terraform.tfstate` do bootstrap fora do repositório.
2. **GitHub:** crie o ambiente `producao` com revisor obrigatório e, por último, as variáveis
   (Settings > Secrets and variables > Actions > Variables):

   | Variável | Valor |
   |---|---|
   | `OWNER` | nome para a etiqueta de custo |
   | `SENDER_EMAIL` | remetente dos e-mails (recebe um link de verificação do SES) |
   | `ALERT_EMAIL` | quem recebe os alarmes |
   | `TEST_EMAILS_JSON` | opcional: outros destinatários no sandbox, ex.: `["pessoa@exemplo.com"]` |
   | `TF_STATE_BUCKET` | saída `state_bucket` do bootstrap |
   | `AWS_DEPLOY_ROLE_ARN` | saída `deploy_role_arn` do bootstrap (crie por último: ela liga o deploy) |

3. **Deploy:** todo push na `main` roda os testes e publica em **dev**. A **produção** espera a aprovação de
   quem está como revisor do ambiente `producao`.
4. **Primeiro acesso:** clique no link de verificação do SES e na confirmação dos alarmes, crie sua conta no site
   e coloque-a nos grupos `organizadores` e `portaria`:
   ```bash
   aws cognito-idp admin-add-user-to-group --user-pool-id POOL_ID --username SEU_USUARIO --group-name organizadores
   aws cognito-idp admin-add-user-to-group --user-pool-id POOL_ID --username SEU_USUARIO --group-name portaria
   ```

Os e-mails nunca vão para arquivos do repositório: ficam nas variáveis do GitHub ou em
`infra/app/envs/*.local.tfvars`, que o Git ignora.

## Região e custos

- **Região:** `us-east-2` (Ohio). A conta AWS usada no projeto só libera essa região. Para levar os dados
  para o Brasil (`sa-east-1`), basta trocar a região padrão em `infra/app/variables.tf`, em
  `infra/bootstrap/main.tf`, nos `envs/*.backend.hcl` e no `AWS_REGION` do workflow. O certificado e o WAF
  do CloudFront ficam sempre em `us-east-1`, e o Terraform cuida disso.
- **Custo esperado, antes de haver tráfego:**

  | Ambiente | Custo/mês | Onde vai o dinheiro |
  |---|---|---|
  | dev | ~US$ 1–2 | Secrets Manager e logs; o resto fica no nível gratuito |
  | prod | ~US$ 12 | principalmente o WAF |

  O bootstrap cria um orçamento de US$ 10/mês com alertas em 50 %, 80 % e na previsão de passar de 100 %.

## API

Todas as rotas ficam em `services/routes.json`, que o Terraform e o modo local leem.

| Rota | Login | Para quê |
|---|---|---|
| `GET /api/events`, `GET /api/events/{id}` | não | vitrine e página do evento |
| `GET/POST/PUT /api/org/events…` | organizador | criar, editar e publicar eventos e opções de ingresso |
| `POST /api/orders`, `GET /api/orders/{id}` | sim | reservar e acompanhar o pedido |
| `GET /api/orders/{id}/boleto.pdf` | sim | boleto do pedido (Wakeup) |
| `GET /api/me/orders`, `GET/PUT /api/me/tickets…` | sim | meus pedidos, meus ingressos e troca de participante |
| `POST /api/payments/simulate` | sim | pagamento de teste (só com `payment_mode = "simulado"`) |
| `POST /api/payments/wakeup/webhook/{organizerId}` | assinatura | confirmação de pagamento da Wakeup |
| `POST /api/checkin` | portaria | validar o QR code na entrada |
| `GET /api/certificates/{code}`, `…/pdf` | não | conferir e baixar o certificado |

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

- **Pagamento:** `payment_mode = "simulado"` mostra um botão de teste sem cobrança real. Em
  `payment_mode = "gateway"`, a API Wakeup emite boleto e Pix híbrido e envia a liquidação por webhook.
  Produção permanece em `indisponivel` até cadastrar as credenciais Wakeup por organizador e definir a
  política de reserva e cancelamento.
- **E-mail:** real (SES), mas no sandbox só chega para endereços verificados, até 200 por dia, até a AWS
  liberar a conta.
