// Site da Bilheteria: uma página só, com rotas no "#".
//   #/                      eventos publicados (vitrine)
//   #/evento/<id>           detalhes e opções de ingresso -> compra
//   #/pedido/<id>           reserva, pagamento e ingressos do pedido
//   #/ingressos             meus ingressos (QR) e certificados
//   #/organizador           cadastro de eventos (grupo "organizadores")
//   #/organizador/<id>      opções, publicação e números do evento
//   #/portaria              check-in com a câmera (grupo "portaria" ou "organizadores")
//   #/certificado/<código>  validação pública do certificado
import { api, apiUrl, ApiError, baixarArquivo } from './api.js';
import { config, login, logout, completeLogin, currentUser, inGroup, localLogin } from './auth.js';
import { verPortaria } from './portaria.js';
import QRCode from 'qrcode';
import {
  html,
  raw,
  show,
  money,
  dateTime,
  longDate,
  localToIso,
  isoToLocal,
  toast,
  badge,
  formData,
} from './ui.js';

const app = document.getElementById('app');
let cleanup = null;

// ---------------------------------------------------------------- vitrine

async function verEventos(main) {
  const { eventos } = await api('GET', '/api/events');
  show(
    main,
    html`<h1>Próximos eventos</h1>
      <p class="sub">Escolha um evento para ver as opções de ingresso.</p>
      ${eventos.length === 0
        ? html`<p class="cartao">Nenhum evento publicado ainda.</p>`
        : html`<div class="grade">
            ${eventos.map(
              (e) => html`<article class="cartao">
                <h3>${e.title}</h3>
                <p>${longDate(e.startsAt)}</p>
                <p class="sub">${e.venue}</p>
                <a class="botao" href="#/evento/${e.id}">Ver ingressos</a>
              </article>`,
            )}
          </div>`}`,
  );
}

// ---------------------------------------------------------------- evento e compra

async function verEvento(main, id) {
  const { evento, opcoes } = await api('GET', `/api/events/${id}`);
  // Uma chave por visita à página: dois cliques no botão viram o mesmo pedido.
  let idempotencyKey = crypto.randomUUID();
  const paymentUnavailable = config().paymentMode === 'indisponivel';
  const temMeia = opcoes.some((o) => o.halfPrice);

  show(
    main,
    html`<h1>${evento.title}</h1>
      <p class="sub">${longDate(evento.startsAt)} · ${evento.venue}</p>
      ${evento.description ? html`<p>${evento.description}</p>` : ''}
      ${evento.workloadHours ? html`<p>Carga horária: ${evento.workloadHours} h · certificado para quem fizer check-in.</p>` : ''}
      <h2>Opções de ingresso</h2>
      <form id="compra">
        <table>
          <thead><tr><th>Opção</th><th class="num">Preço</th><th class="num">Vagas</th><th class="num">Quantidade</th></tr></thead>
          <tbody>
            ${opcoes.map((o) => {
              const max = Math.min(o.maxPerOrder, o.available);
              return html`<tr>
                <td>${o.name} ${o.halfPrice ? html`<span class="selo alerta">meia-entrada</span>` : ''}</td>
                <td class="num">${money(o.priceCents)}</td>
                <td class="num">${o.available > 0 ? o.available : html`<span class="selo erro">Esgotado</span>`}</td>
                <td class="num">
                  <select name="${o.id}" data-preco="${o.priceCents}" ${max <= 0 ? 'disabled' : ''} aria-label="Quantidade de ${o.name}">
                    ${Array.from({ length: Math.max(max, 0) + 1 }, (_, n) => html`<option value="${n}">${n}</option>`)}
                  </select>
                </td>
              </tr>`;
            })}
          </tbody>
        </table>
        ${temMeia ? html`<p class="nota">Meia-entrada: leve o documento que comprova o direito. Ele é conferido no check-in.</p>` : ''}
        <div class="acoes">
          <strong id="total">Total: ${money(0)}</strong>
          <button type="submit" id="reservar" disabled>Reservar ingressos</button>
        </div>
        ${config().paymentMode === 'gateway'
          ? html`<fieldset id="dados-cobranca" disabled>
              <legend>Dados para emissão do boleto</legend>
              <p class="sub">O boleto será emitido para os dados de cobrança informados aqui.</p>
              <label>Tipo de pessoa
                <select name="tipo_pessoa" required>
                  <option value="pf">Pessoa física</option>
                  <option value="pj">Pessoa jurídica</option>
                </select>
              </label>
              <label>CPF ou CNPJ<input name="documento" autocomplete="off" required></label>
              <label>Nome ou razão social<input name="nome" autocomplete="name" required></label>
              <label>Logradouro<input name="logradouro" autocomplete="address-line1" required></label>
              <label>Número<input name="numero" required></label>
              <label>Bairro<input name="bairro" required></label>
              <label>CEP<input name="cep" inputmode="numeric" autocomplete="postal-code" required></label>
              <label>Cidade<input name="cidade" autocomplete="address-level2" required></label>
              <label>UF<input name="uf" maxlength="2" autocomplete="address-level1" required></label>
              <label>Telefone<input name="telefone" type="tel" autocomplete="tel"></label>
              <label>E-mail para cobrança<input name="email" type="email" autocomplete="email"></label>
            </fieldset>`
          : ''}
        ${paymentUnavailable ? html`<p class="nota">O pagamento online ainda não foi configurado. Ingressos pagos não podem ser reservados neste ambiente.</p>` : ''}
        <p class="sub">${paymentUnavailable ? 'Pedidos gratuitos continuam disponíveis; a cobrança online está pausada.' : 'A reserva segura as vagas por alguns minutos enquanto você paga.'}</p>
      </form>`,
  );

  const form = main.querySelector('#compra');
  const button = main.querySelector('#reservar');
  const billingFieldset = form.querySelector('#dados-cobranca');
  const selected = () =>
    [...form.querySelectorAll('select[data-preco]')]
      .map((s) => ({ optionId: s.name, qty: Number(s.value), preco: Number(s.dataset.preco) }))
      .filter((i) => i.qty > 0);

  form.addEventListener('change', () => {
    const itens = selected();
    const total = itens.reduce((t, i) => t + i.qty * i.preco, 0);
    main.querySelector('#total').textContent = `Total: ${money(total)}`;
    if (billingFieldset) billingFieldset.disabled = total <= 0;
    button.disabled = itens.length === 0 || (paymentUnavailable && total > 0);
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!currentUser()) return login(location.hash);
    if (paymentUnavailable && selected().some((item) => item.preco > 0)) {
      toast('O pagamento online ainda não foi configurado.');
      return;
    }
    button.disabled = true;
    try {
      const cliente = billingFieldset && !billingFieldset.disabled
        ? Object.fromEntries([...billingFieldset.querySelectorAll('[name]')].map((input) => [input.name, input.value]))
        : undefined;
      const { pedido } = await api('POST', '/api/orders', {
        auth: true,
        headers: { 'idempotency-key': idempotencyKey },
        body: {
          eventId: evento.id,
          items: selected().map(({ optionId, qty }) => ({ optionId, qty })),
          ...(cliente ? { cliente } : {}),
        },
      });
      location.hash = `#/pedido/${pedido.id}`;
    } catch (err) {
      toast(err.message);
      button.disabled = false;
      if (err instanceof ApiError && err.status === 422) idempotencyKey = crypto.randomUUID();
      if (err instanceof ApiError && err.body.motivo === 'ESGOTADO') navigate();
    }
  });
}

// ---------------------------------------------------------------- pedido e pagamento

async function verPedido(main, id) {
  let timer = null;
  let polling = null;

  let enviado = false;
  const load = () => api('GET', `/api/orders/${id}`, { auth: true });

  async function render({ pedido, ingressos }) {
    const aguardando = pedido.status === 'RESERVADO';
    const payment = pedido.payment;
    let pixQr = null;
    if (payment?.pixCode) {
      try {
        pixQr = await QRCode.toDataURL(payment.pixCode, { margin: 1, errorCorrectionLevel: 'M', width: 220 });
      } catch {
        pixQr = null;
      }
    }
    show(
      main,
      html`<h1>Pedido ${pedido.id}</h1>
        <p class="sub">${pedido.eventTitle} · ${longDate(pedido.eventStartsAt)}</p>
        <div class="cartao">
          <p>${badge(pedido.status)}</p>
          <table>
            <tbody>
              ${pedido.items.map((i) => html`<tr><td>${i.qty}× ${i.name}</td><td class="num">${money(i.qty * i.priceCents)}</td></tr>`)}
              <tr><td><strong>Total</strong></td><td class="num"><strong>${money(pedido.totalCents)}</strong></td></tr>
            </tbody>
          </table>
          ${aguardando && pedido.totalCents === 0
            ? html`<p class="carregando">Ingresso gratuito: emitindo…</p>`
            : ''}
          ${aguardando && pedido.totalCents > 0
            ? html`<p>Tempo para pagar: <span class="contador" id="contador">--:--</span></p>
                ${config().paymentMode === 'simulado'
                  ? html`<p class="nota">Ambiente de testes: o pagamento é simulado, nenhum valor é cobrado.</p>
                      <div class="acoes" id="pagamento">
                        <button data-pagar="aprovado">Pagar (simulado)</button>
                        <button class="secundario" data-pagar="recusado">Simular pagamento recusado</button>
                      </div>`
                  : config().paymentMode === 'gateway'
                    ? html`
                        ${!payment || ['EMISSAO_PENDENTE', 'EMISSAO_INCERTA'].includes(payment.status)
                          ? html`<p class="carregando">Estamos registrando o boleto. Esta página consulta o resultado automaticamente.</p>
                              <p class="nota">A reserva das vagas dura até o horário mostrado acima. O pagamento de boleto pode levar mais tempo para ser confirmado pelo banco.</p>`
                          : ''}
                        ${payment?.status === 'PENDENTE'
                          ? html`<section class="cartao">
                              <h2>Boleto aguardando pagamento</h2>
                              ${payment.dueDate ? html`<p>Vencimento: ${payment.dueDate}</p>` : ''}
                              ${payment.digitableLine ? html`<label>Linha digitável<input readonly value="${payment.digitableLine}"></label>` : ''}
                              ${payment.barcode ? html`<p>Código de barras<br><code>${payment.barcode}</code></p>` : ''}
                              ${payment.boletoId || payment.nossoNumero ? html`<p><button type="button" class="secundario" data-baixar-boleto>Baixar PDF do boleto</button></p>` : ''}
                              ${payment.pixCode
                                ? html`<h3>Pix copia e cola</h3>
                                    ${pixQr ? html`<img src="${pixQr}" alt="QR Code Pix do boleto" width="220" height="220">` : ''}
                                    <label>Pix copia e cola<textarea readonly rows="4">${payment.pixCode}</textarea></label>
                                    <button type="button" class="secundario" data-copiar-pix>Copiar código Pix</button>`
                                : ''}
                            </section>`
                          : ''}
                        ${payment?.status === 'LIQUIDADO' ? html`<p class="carregando">Pagamento confirmado. Estamos preparando seus ingressos.</p>` : ''}`
                    : html`<p class="nota">O pagamento online ainda não está disponível neste ambiente.</p>`}`
            : ''}
          ${pedido.status === 'EXPIRADO' ? html`<p>O prazo acabou e as vagas voltaram para a venda. <a href="#/evento/${pedido.eventId}">Tentar de novo</a></p>` : ''}
          ${pedido.status === 'RECUSADO'
            ? html`<p>${pedido.paymentError ? 'Não foi possível emitir o boleto.' : 'O pagamento não foi aprovado.'} <a href="#/evento/${pedido.eventId}">Tentar de novo</a></p>`
            : ''}
          ${pedido.refundStatus === 'PENDENTE' ? html`<p class="nota">Recebemos um pagamento depois do prazo. A equipe precisa verificar e providenciar o estorno.</p>` : ''}
        </div>
        ${ingressos.length
          ? html`<h2>Ingressos</h2>
              <p>Pronto! Os ingressos também foram enviados por e-mail. <a href="#/ingressos">Ver todos com QR code</a></p>
              <ul>${ingressos.map((t) => html`<li>${t.optionName}: <span class="codigo">${t.code}</span></li>`)}</ul>`
          : ''}`,
    );

    clearInterval(timer);
    if (aguardando) {
      const tick = () => {
        const left = Math.max(0, new Date(pedido.expiresAt).getTime() - Date.now());
        const el = main.querySelector('#contador');
        if (el) el.textContent = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
      };
      tick();
      timer = setInterval(tick, 1000);
    }
    const pagamento = main.querySelector('#pagamento');
    const aguardandoConfirmacao = () =>
      show(pagamento, html`<span class="carregando">Pagamento enviado. Aguardando a confirmação…</span>`);
    if (pagamento && enviado) aguardandoConfirmacao();
    main.querySelector('[data-copiar-pix]')?.addEventListener('click', async (ev) => {
      try {
        await navigator.clipboard.writeText(payment.pixCode);
        ev.currentTarget.textContent = 'Código Pix copiado';
      } catch {
        toast('Não foi possível copiar o código Pix neste navegador.');
      }
    });
    main.querySelector('[data-baixar-boleto]')?.addEventListener('click', async (ev) => {
      const button = ev.currentTarget;
      button.disabled = true;
      try {
        await baixarArquivo(`/api/orders/${id}/boleto.pdf`, { auth: true, filename: `boleto-${id}.pdf` });
      } catch (err) {
        toast(err.message);
      } finally {
        button.disabled = false;
      }
    });
    main.querySelectorAll('[data-pagar]').forEach((b) =>
      b.addEventListener('click', async () => {
        main.querySelectorAll('[data-pagar]').forEach((x) => (x.disabled = true));
        try {
          await api('POST', '/api/payments/simulate', { auth: true, body: { orderId: id, outcome: b.dataset.pagar } });
          enviado = true;
          aguardandoConfirmacao();
        } catch (err) {
          toast(err.message);
          main.querySelectorAll('[data-pagar]').forEach((x) => (x.disabled = false));
        }
      }),
    );
  }

  // Enquanto o pedido aguarda pagamento, consulta a cada 3 s, mas só redesenha a página
  // quando o status muda (senão o botão sumiria debaixo do clique).
  let data = await load();
  await render(data);
  const loop = async () => {
    try {
      const next = await load();
      if (
        next.pedido.status !== data.pedido.status ||
        JSON.stringify(next.pedido.payment) !== JSON.stringify(data.pedido.payment) ||
        next.ingressos.length !== data.ingressos.length
      ) await render(next);
      data = next;
    } catch (err) {
      toast(err.message);
    }
    if (data.pedido.status === 'RESERVADO') polling = setTimeout(loop, 3000);
  };
  if (data.pedido.status === 'RESERVADO') polling = setTimeout(loop, 3000);
  return () => {
    clearInterval(timer);
    clearTimeout(polling);
  };
}

// ---------------------------------------------------------------- meus ingressos

async function verIngressos(main) {
  const { ingressos } = await api('GET', '/api/me/tickets', { auth: true });
  const qrs = await Promise.all(
    ingressos.map((t) => QRCode.toString(t.code, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })),
  );
  show(
    main,
    html`<h1>Meus ingressos</h1>
      ${ingressos.length === 0 ? html`<p class="cartao">Você ainda não tem ingressos. <a href="#/">Ver eventos</a></p>` : ''}
      <div class="pilha">
        ${ingressos.map(
          (t, i) => html`<article class="cartao ingresso ${t.status === 'USADO' ? 'usado' : ''}">
            <div class="qr">${raw(qrs[i])}</div>
            <div>
              <h3>${t.eventTitle}</h3>
              <p>${longDate(t.eventStartsAt)}${t.eventVenue ? html` · ${t.eventVenue}` : ''}</p>
              <p>${t.optionName} ${t.halfPrice ? html`<span class="selo alerta">leve o documento da meia</span>` : ''}</p>
              <p>Participante: <strong>${t.holderName}</strong></p>
              <p>${badge(t.status)} ${t.checkedInAt ? html`<span class="sub">check-in em ${dateTime(t.checkedInAt)}</span>` : ''}</p>
              <p class="codigo">${t.code}</p>
              <div class="acoes">
                ${t.certCode
                  ? html`<a class="botao" href="${apiUrl(`/api/certificates/${t.certCode}/pdf`)}" target="_blank" rel="noopener">Baixar certificado</a>
                      <a class="botao secundario" href="#/certificado/${t.certCode}">Página de validação</a>`
                  : ''}
                ${t.status === 'VALIDO' ? html`<button class="secundario" data-nomear="${t.id}">Mudar participante</button>` : ''}
              </div>
              <form class="campos espaco-acima" data-form="${t.id}" hidden>
                <label>Nome de quem vai usar<input name="holderName" required minlength="3" value="${t.holderName}"></label>
                <label>E-mail<input name="holderEmail" type="email" required value="${t.holderEmail ?? ''}"></label>
                <div class="acoes largo"><button type="submit">Salvar</button></div>
              </form>
            </div>
          </article>`,
        )}
      </div>`,
  );
  main.querySelectorAll('[data-nomear]').forEach((b) =>
    b.addEventListener('click', () => {
      const form = main.querySelector(`[data-form="${b.dataset.nomear}"]`);
      form.hidden = !form.hidden;
    }),
  );
  main.querySelectorAll('form[data-form]').forEach((form) =>
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await api('PUT', `/api/me/tickets/${form.dataset.form}`, { auth: true, body: formData(form) });
        toast('Participante atualizado. O lembrete e o certificado vão para o novo e-mail.');
        navigate();
      } catch (err) {
        toast(err.message);
      }
    }),
  );
}

// ---------------------------------------------------------------- organizador

function exigeGrupo(main, ...groups) {
  const user = currentUser();
  if (!user) {
    login(location.hash);
    return false;
  }
  if (!inGroup(user, ...groups)) {
    show(
      main,
      html`<h1>Acesso restrito</h1>
        <p class="cartao">Esta área é do grupo <strong>${groups.join(' ou ')}</strong>. Peça a quem administra a conta para incluir você (veja o guia de deploy) e entre de novo.</p>`,
    );
    return false;
  }
  return true;
}

const camposEvento = (e = {}) => html`
  <label class="largo">Nome do evento<input name="title" required minlength="3" maxlength="120" value="${e.title ?? ''}"></label>
  <label class="largo">Descrição<textarea name="description" maxlength="2000">${e.description ?? ''}</textarea></label>
  <label class="largo">Local<input name="venue" required minlength="3" value="${e.venue ?? ''}"></label>
  <label>Início<input name="startsAt" type="datetime-local" required value="${e.startsAt ? isoToLocal(e.startsAt) : ''}"></label>
  <label>Fim<input name="endsAt" type="datetime-local" required value="${e.endsAt ? isoToLocal(e.endsAt) : ''}"></label>
  <label>Carga horária (h)<input name="workloadHours" type="number" min="0" max="500" value="${e.workloadHours ?? 0}"></label>`;

const eventoDoForm = (form) => {
  const f = formData(form);
  return { ...f, startsAt: localToIso(f.startsAt), endsAt: localToIso(f.endsAt), workloadHours: Number(f.workloadHours || 0) };
};

async function verOrganizador(main) {
  if (!exigeGrupo(main, 'organizadores')) return;
  const { eventos } = await api('GET', '/api/org/events', { auth: true });
  show(
    main,
    html`<h1>Meus eventos</h1>
      ${eventos.length
        ? html`<table>
            <thead><tr><th>Evento</th><th>Data</th><th>Status</th><th class="num">Check-ins</th></tr></thead>
            <tbody>${eventos.map(
              (e) => html`<tr>
                <td><a href="#/organizador/${e.id}">${e.title}</a></td>
                <td>${dateTime(e.startsAt)}</td>
                <td>${badge(e.status)}</td>
                <td class="num">${e.checkins}</td>
              </tr>`,
            )}</tbody>
          </table>`
        : html`<p class="sub">Nenhum evento ainda. Cadastre o primeiro abaixo.</p>`}
      <h2>Cadastrar evento</h2>
      <form class="campos" id="novo">${camposEvento()}<div class="acoes largo"><button type="submit">Criar rascunho</button></div></form>`,
  );
  main.querySelector('#novo').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const { evento } = await api('POST', '/api/org/events', { auth: true, body: eventoDoForm(ev.target) });
      location.hash = `#/organizador/${evento.id}`;
    } catch (err) {
      toast(err.message);
    }
  });
}

async function verEventoOrganizador(main, id) {
  if (!exigeGrupo(main, 'organizadores')) return;
  const { evento, opcoes } = await api('GET', `/api/org/events/${id}`, { auth: true });
  const vendidos = opcoes.reduce((s, o) => s + o.sold, 0);
  const editavel = evento.status !== 'CANCELADO';

  show(
    main,
    html`<p><a href="#/organizador">← Meus eventos</a></p>
      <h1>${evento.title}</h1>
      <p>${badge(evento.status)} · ${vendidos} ingresso(s) vendido(s) · ${evento.checkins} check-in(s)</p>
      ${evento.status === 'PUBLICADO' ? html`<p class="sub">Página pública: <a href="#/evento/${evento.id}">#/evento/${evento.id}</a></p>` : ''}

      <h2>Opções de ingresso</h2>
      ${opcoes.length
        ? html`<table>
            <thead><tr><th>Opção</th><th class="num">Preço (R$)</th><th class="num">Capacidade</th><th class="num">Vendidos</th><th></th></tr></thead>
            <tbody>${opcoes.map(
              (o) => html`<tr data-opcao="${o.id}">
                <td>${o.name} ${o.halfPrice ? html`<span class="selo alerta">meia</span>` : ''}</td>
                <td class="num"><input name="preco" type="number" min="0" step="0.01" value="${(o.priceCents / 100).toFixed(2)}" class="campo-preco" aria-label="Preço"></td>
                <td class="num"><input name="capacidade" type="number" min="${o.sold || 1}" value="${o.capacity}" class="campo-capacidade" aria-label="Capacidade"></td>
                <td class="num">${o.sold}</td>
                <td class="num"><button class="secundario" data-salvar="${o.id}" ${editavel ? '' : 'disabled'}>Salvar</button></td>
              </tr>`,
            )}</tbody>
          </table>`
        : html`<p class="sub">Cadastre ao menos uma opção para poder publicar.</p>`}
      ${editavel
        ? html`<form class="campos espaco-acima" id="opcao">
            <label>Nome da opção<input name="name" required placeholder="Inteira, Meia, Lote 1..."></label>
            <label>Preço (R$)<input name="preco" type="number" min="0" step="0.01" required></label>
            <label>Capacidade<input name="capacity" type="number" min="1" required></label>
            <label>Máximo por pedido<input name="maxPerOrder" type="number" min="1" max="10" value="6"></label>
            <label class="marcar"><input name="halfPrice" type="checkbox"> Meia-entrada (exige documento)</label>
            <div class="acoes largo"><button type="submit">Adicionar opção</button></div>
          </form>`
        : ''}

      <h2>Dados do evento</h2>
      <form class="campos" id="dados">
        ${camposEvento(evento)}
        <div class="acoes largo">
          ${editavel ? html`<button type="submit">Salvar alterações</button>` : ''}
          ${evento.status === 'RASCUNHO' ? html`<button type="button" class="secundario" data-status="PUBLICADO">Publicar</button>` : ''}
          ${editavel && vendidos === 0 ? html`<button type="button" class="perigo" data-status="CANCELADO">Cancelar evento</button>` : ''}
        </div>
      </form>`,
  );

  const salvarEvento = async (status) => {
    try {
      const body = eventoDoForm(main.querySelector('#dados'));
      if (status) body.status = status;
      await api('PUT', `/api/org/events/${id}`, { auth: true, body });
      toast(status === 'PUBLICADO' ? 'Evento publicado. Lembrete e certificados agendados.' : 'Evento salvo.');
      navigate();
    } catch (err) {
      toast(err.message);
    }
  };
  main.querySelector('#dados').addEventListener('submit', (ev) => {
    ev.preventDefault();
    salvarEvento();
  });
  main.querySelectorAll('[data-status]').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.status === 'CANCELADO' && !confirm('Cancelar o evento? Ele sai da vitrine.')) return;
      salvarEvento(b.dataset.status);
    }),
  );
  main.querySelector('#opcao')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = formData(ev.target);
    try {
      await api('POST', `/api/org/events/${id}/options`, {
        auth: true,
        body: {
          name: f.name,
          priceCents: Math.round(Number(f.preco) * 100),
          capacity: Number(f.capacity),
          maxPerOrder: Number(f.maxPerOrder || 6),
          halfPrice: f.halfPrice === 'on',
        },
      });
      navigate();
    } catch (err) {
      toast(err.message);
    }
  });
  main.querySelectorAll('[data-salvar]').forEach((b) =>
    b.addEventListener('click', async () => {
      const row = main.querySelector(`tr[data-opcao="${b.dataset.salvar}"]`);
      try {
        await api('PUT', `/api/org/events/${id}/options/${b.dataset.salvar}`, {
          auth: true,
          body: {
            priceCents: Math.round(Number(row.querySelector('[name=preco]').value) * 100),
            capacity: Number(row.querySelector('[name=capacidade]').value),
          },
        });
        toast('Opção atualizada.');
        navigate();
      } catch (err) {
        toast(err.message);
      }
    }),
  );
}

// ---------------------------------------------------------------- certificado (público)

async function verCertificado(main, code) {
  try {
    const { certificado: c } = await api('GET', `/api/certificates/${code}`);
    show(
      main,
      html`<h1>Certificado válido</h1>
        <div class="cartao">
          <p><span class="selo ok">Autêntico</span></p>
          <p><strong>${c.holderName}</strong> participou de <strong>${c.eventTitle}</strong>.</p>
          <p>Data: ${longDate(c.eventStartsAt)}${c.workloadHours ? html` · carga horária ${c.workloadHours} h` : ''}</p>
          <p class="sub">Código ${c.code} · emitido em ${dateTime(c.issuedAt)} · ${c.organizerName ?? ''}</p>
          <div class="acoes"><a class="botao" href="${apiUrl(`/api/certificates/${c.code}/pdf`)}" target="_blank" rel="noopener">Abrir PDF</a></div>
        </div>`,
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      show(main, html`<h1>Certificado não encontrado</h1><p class="erro">Nenhum certificado com o código ${code}. Confira se foi digitado certo.</p>`);
      return;
    }
    throw err;
  }
}

// ---------------------------------------------------------------- login do modo local

function verEntrarLocal(main) {
  const volta = new URLSearchParams(location.hash.split('?')[1] ?? '').get('volta') || '#/';
  show(
    main,
    html`<h1>Entrar (modo local)</h1>
      <p class="sub">No modo local não há Cognito: escolha quem você é. Na AWS, aqui aparece a tela de login do Cognito.</p>
      <form class="campos" id="entrar-local">
        <label>Nome<input name="name" required value="Ana Participante"></label>
        <label>E-mail<input name="email" type="email" required value="ana@exemplo.com"></label>
        <label class="marcar"><input type="checkbox" name="organizadores"> Grupo organizadores</label>
        <label class="marcar"><input type="checkbox" name="portaria"> Grupo portaria</label>
        <div class="acoes largo"><button type="submit">Entrar</button></div>
      </form>`,
  );
  main.querySelector('#entrar-local').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = formData(ev.target);
    localLogin({
      name: f.name,
      email: f.email,
      groups: ['organizadores', 'portaria'].filter((g) => f[g] === 'on'),
    });
    location.hash = volta;
  });
}

// ---------------------------------------------------------------- roteamento e cabeçalho

const routes = [
  [/^#?\/?$/, verEventos],
  [/^#\/evento\/(\w+)$/, verEvento],
  [/^#\/pedido\/(\w+)$/, verPedido],
  [/^#\/ingressos$/, verIngressos],
  [/^#\/organizador$/, verOrganizador],
  [/^#\/organizador\/(\w+)$/, verEventoOrganizador],
  [/^#\/portaria$/, (main) => (exigeGrupo(main, 'portaria', 'organizadores') ? verPortaria(main) : null)],
  [/^#\/certificado\/(\w+)$/, verCertificado],
  [/^#\/entrar(\?.*)?$/, verEntrarLocal],
];

function renderHeader() {
  const user = currentUser();
  const hash = location.hash || '#/';
  const link = (href, label) => html`<a href="${href}" class="${hash.startsWith(href) && href !== '#/' ? 'ativo' : ''}">${label}</a>`;
  show(
    document.getElementById('menu'),
    html`${link('#/', 'Eventos')}
      ${user ? link('#/ingressos', 'Meus ingressos') : ''}
      ${inGroup(user, 'organizadores') ? link('#/organizador', 'Organizador') : ''}
      ${inGroup(user, 'portaria', 'organizadores') ? link('#/portaria', 'Portaria') : ''}`,
  );
  const conta = document.getElementById('conta');
  show(conta, user ? html`<span>${user.name}</span><button class="secundario" id="sair">Sair</button>` : html`<button id="entrar">Entrar</button>`);
  conta.querySelector('#sair')?.addEventListener('click', logout);
  conta.querySelector('#entrar')?.addEventListener('click', () => login());
}

async function navigate() {
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  renderHeader();
  const hash = location.hash || '#/';
  const route = routes.find(([re]) => re.test(hash));
  if (!route) {
    show(app, html`<h1>Página não encontrada</h1><p><a href="#/">Voltar para os eventos</a></p>`);
    return;
  }
  show(app, html`<p class="carregando">Carregando…</p>`);
  try {
    cleanup = (await route[1](app, ...hash.match(route[0]).slice(1))) || null;
  } catch (err) {
    show(app, html`<div class="erro">${err.message}</div>`);
  }
  app.focus({ preventScroll: true });
}

async function start() {
  if (!config().apiBase && config().apiBase !== '') {
    show(
      app,
      html`<h1>Configuração ausente</h1><p class="erro">O arquivo config.js não foi encontrado. Ele é criado pelo Terraform no deploy; para rodar localmente, veja docs/03-deploy.md.</p>`,
    );
    return;
  }
  try {
    await completeLogin();
  } catch (err) {
    toast(err.message);
  }
  window.addEventListener('hashchange', navigate);
  navigate();
}

export { navigate };
start();
