// Logs como fluxo de eventos na saída padrão (Twelve-Factor). O CloudWatch guarda e indexa.
// Regra da LGPD: registrar identificadores (ids de pedido, ingresso, evento), nunca nome ou e-mail.
function write(level, evento, data) {
  if (process.env.LOG_SILENT === '1') return;
  // Escreve direto na saída (sem console.*) para cada linha ser um JSON puro no CloudWatch:
  // assim o Logs Insights acha os campos e os filtros de métrica leem $.evento.
  const line = `${JSON.stringify({ nivel: level, evento, ...data })}\n`;
  (level === 'INFO' ? process.stdout : process.stderr).write(line);
}

export const log = {
  info: (evento, data = {}) => write('INFO', evento, data),
  warn: (evento, data = {}) => write('WARN', evento, data),
  error: (evento, data = {}) => write('ERROR', evento, data),
};
