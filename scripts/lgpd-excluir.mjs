// LGPD: atende o pedido de exclusão dos dados pessoais de uma pessoa (art. 18, VI).
//
//   Simulação (não altera nada; mostra o que seria feito):
//     TABLE_NAME=bilheteria-prod USER_POOL_ID=us-east-2_xxxx node scripts/lgpd-excluir.mjs pessoa@exemplo.com
//   Execução:
//     ... node scripts/lgpd-excluir.mjs pessoa@exemplo.com --confirmar
//
// O que acontece:
//   - pedidos e ingressos da pessoa (como compradora ou como participante nomeada) ficam com
//     nome e e-mail trocados por "(removido)". Valores, datas e ids continuam: são registro
//     financeiro, guardado por obrigação legal (art. 16, I), sem identificar ninguém.
//   - certificados emitidos para ela perdem o nome (a validação pública passa a mostrar "(removido)").
//   - a conta no Cognito é apagada (senha, e-mail, nome).
// O que não precisa: os logs não têm nome nem e-mail (services/lib/log.js). O backup contínuo do
// DynamoDB (PITR) guarda versões por até 35 dias e depois some sozinho; informe esse prazo à pessoa.
import { ScanCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, table, keys, get } from '../services/lib/db.js';

const REMOVED = '(removido)';
const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith('--'))?.trim().toLowerCase();
const confirm = args.includes('--confirmar');
const subArg = args.find((a) => a.startsWith('--sub='))?.slice(6);

if (!email || !process.env.TABLE_NAME) {
  console.error('Uso: TABLE_NAME=... [USER_POOL_ID=...] node scripts/lgpd-excluir.mjs <email> [--sub=<id>] [--confirmar]');
  process.exit(1);
}

async function cognito() {
  if (!process.env.USER_POOL_ID) return null;
  const lib = await import('@aws-sdk/client-cognito-identity-provider');
  const client = new lib.CognitoIdentityProviderClient({});
  const { Users = [] } = await client.send(
    new lib.ListUsersCommand({ UserPoolId: process.env.USER_POOL_ID, Filter: `email = "${email.replace(/"/g, '')}"`, Limit: 2 }),
  );
  const found = Users[0];
  if (!found) return { client, lib, user: null };
  const sub = found.Attributes.find((a) => a.Name === 'sub')?.Value;
  return { client, lib, user: { username: found.Username, sub } };
}

async function scanByEmail() {
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await ddb.send(
      new ScanCommand({
        TableName: table(),
        FilterExpression: 'buyerEmail = :e OR holderEmail = :e',
        ExpressionAttributeValues: { ':e': email },
        ExclusiveStartKey,
      }),
    );
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function queryBySub(sub) {
  if (!sub) return [];
  const items = [];
  let ExclusiveStartKey;
  do {
    const page = await ddb.send(
      new QueryCommand({
        TableName: table(),
        IndexName: 'gsi2',
        KeyConditionExpression: 'gsi2pk = :p',
        ExpressionAttributeValues: { ':p': `USER#${sub}` },
        ExclusiveStartKey,
      }),
    );
    items.push(...(page.Items ?? []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

const anonymize = (item, fields) =>
  ddb.send(
    new UpdateCommand({
      TableName: table(),
      Key: { pk: item.pk, sk: item.sk },
      UpdateExpression: `SET ${fields.map((f, i) => `#f${i} = :r`).join(', ')}, #anon = :now`,
      ExpressionAttributeNames: Object.fromEntries([...fields.map((f, i) => [`#f${i}`, f]), ['#anon', 'anonymizedAt']]),
      ExpressionAttributeValues: { ':r': REMOVED, ':now': new Date().toISOString() },
    }),
  );

const idp = await cognito();
const sub = subArg ?? idp?.user?.sub;
const byKey = new Map();
for (const item of [...(await scanByEmail()), ...(await queryBySub(sub))]) byKey.set(`${item.pk}|${item.sk}`, item);

const plan = [];
for (const item of byKey.values()) {
  if (item.pk.startsWith('ORDER#')) {
    const fields = ['buyerName', 'buyerEmail'].filter((f) => item[f] !== undefined && item[f] !== REMOVED);
    if (fields.length) plan.push({ item, fields, label: `pedido ${item.pk.slice(6)}` });
  } else if (item.pk.startsWith('TICKET#')) {
    // Ingresso comprado pela pessoa mas nomeado para outra: o participante continua com os dados dele.
    const holderIsPerson = (item.holderEmail ?? '').toLowerCase() === email || (!item.holderEmail && item.userId === sub);
    if (holderIsPerson) {
      plan.push({ item, fields: ['holderName', 'holderEmail'], label: `ingresso ${item.pk.slice(7)}` });
      if (item.certCode) {
        const cert = await get(keys.cert(item.certCode));
        if (cert && cert.holderName !== REMOVED) plan.push({ item: cert, fields: ['holderName'], label: `certificado ${item.certCode}` });
      }
    }
  }
}

console.log(`Pessoa: ${email}${sub ? ` (id ${sub})` : ''}`);
console.log(idp ? (idp.user ? 'Conta no Cognito: encontrada' : 'Conta no Cognito: não encontrada') : 'Cognito: não consultado (sem USER_POOL_ID)');
for (const p of plan) console.log(`  - ${p.label}: ${p.fields.join(', ')}`);
if (!plan.length) console.log('  (nenhum registro com dados desta pessoa na tabela)');

if (!confirm) {
  console.log('\nSimulação: nada foi alterado. Rode de novo com --confirmar para executar.');
  process.exit(0);
}

for (const p of plan) await anonymize(p.item, p.fields);
if (idp?.user) {
  await idp.client.send(new idp.lib.AdminDeleteUserCommand({ UserPoolId: process.env.USER_POOL_ID, Username: idp.user.username }));
}
console.log(`\nFeito: ${plan.length} registro(s) anonimizados${idp?.user ? ' e conta apagada do Cognito' : ''}.`);
console.log(`Registre o atendimento (data e protocolo), sem copiar o e-mail para outros sistemas.`);
