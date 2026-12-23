// Check-in na portaria: lê o QR pela câmera do celular (ou o código digitado) e manda para a API.
// Usa o leitor nativo do navegador (BarcodeDetector) quando existe e o jsQR nos demais (iPhone).
import jsQR from 'jsqr';
import { api } from './api.js';
import { html, show } from './ui.js';

const PAUSE_AFTER_READ_MS = 2500;

export function verPortaria(main) {
  show(
    main,
    html`<h1>Portaria</h1>
      <p class="sub">Aponte a câmera para o QR do ingresso. Cada ingresso entra uma vez só.</p>
      <div class="portaria">
        <div>
          <div class="camera"><video id="video" playsinline muted></video></div>
          <div class="acoes"><button id="ligar">Ligar câmera</button></div>
          <form id="manual" class="acoes">
            <input name="code" placeholder="BLT-XXXXXXXXXX-XXXXXXXX" aria-label="Código do ingresso" class="campo-codigo" autocomplete="off">
            <button type="submit" class="secundario">Validar código</button>
          </form>
        </div>
        <div id="resultado" class="resultado"><span>Aguardando leitura…</span></div>
      </div>`,
  );

  const video = main.querySelector('#video');
  const result = main.querySelector('#resultado');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const detector = 'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
  let stream = null;
  let frame = null;
  let pausedUntil = 0;
  let busy = false;

  async function validate(code) {
    if (busy) return;
    busy = true;
    pausedUntil = Date.now() + PAUSE_AFTER_READ_MS;
    result.className = 'resultado';
    show(result, html`<span>Validando…</span>`);
    try {
      const r = await api('POST', '/api/checkin', { auth: true, body: { code } });
      result.className = 'resultado ok';
      show(
        result,
        html`<strong>Entrada liberada</strong><span>${r.holderName}</span><span>${r.optionName}</span>
          ${r.exigirDocumento ? html`<span><b>Meia-entrada: confira o documento.</b></span>` : ''}`,
      );
      navigator.vibrate?.(120);
    } catch (err) {
      result.className = 'resultado erro';
      show(result, html`<strong>Não liberar</strong><span>${err.message}</span>${err.body?.holderName ? html`<span>${err.body.holderName}</span>` : ''}`);
      navigator.vibrate?.([80, 60, 80]);
    } finally {
      busy = false;
    }
  }

  async function scan() {
    frame = requestAnimationFrame(scan);
    if (busy || Date.now() < pausedUntil || video.readyState < 2) return;
    try {
      let value = null;
      if (detector) {
        const codes = await detector.detect(video);
        value = codes[0]?.rawValue ?? null;
      } else {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        value = jsQR(image.data, image.width, image.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
      }
      if (value) validate(value);
    } catch {
      // quadro ilegível: tenta o próximo
    }
  }

  main.querySelector('#ligar').addEventListener('click', async (ev) => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      video.srcObject = stream;
      await video.play();
      ev.target.hidden = true;
      scan();
    } catch {
      show(result, html`<span>Não foi possível abrir a câmera. Libere o acesso no navegador ou digite o código.</span>`);
    }
  });

  main.querySelector('#manual').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = ev.target.elements.code;
    if (input.value.trim()) validate(input.value.trim());
    input.value = '';
  });

  return () => {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach((t) => t.stop());
  };
}
