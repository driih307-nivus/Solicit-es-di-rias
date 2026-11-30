// Conferência de comprovantes no app de Solicitações, com as MESMAS regras do Portal do Representante:
// o código vem do próprio portal (https://frigolden.vercel.app/conferencia.js, gerado do portal.html),
// os títulos em aberto do cliente vêm da cobrança (1221) pela função notificar-solicitacao.
import { chamar } from './portal';

const SCRIPT = 'https://frigolden.vercel.app/conferencia.js';
let carregando = null;

export const carregarConferencia = () => {
  if (typeof window === 'undefined') return Promise.reject(new Error('sem navegador'));
  if (window.FrigConferencia) return Promise.resolve(window.FrigConferencia);
  if (carregando) return carregando;
  carregando = new Promise((ok, erro) => {
    const s = document.createElement('script');
    s.src = `${SCRIPT}?v=${Math.floor(Date.now() / 3600000)}`; // pega a versão nova do portal a cada hora
    s.async = true;
    s.onload = () => (window.FrigConferencia ? ok(window.FrigConferencia) : erro(new Error('Conferência do portal indisponível.')));
    s.onerror = () => { carregando = null; erro(new Error('Não consegui carregar a conferência do portal (sem internet?).')); };
    document.head.appendChild(s);
  });
  return carregando;
};

// títulos em aberto do cliente (todos os RCAs), tolerância e calendário de feriados
export const cobrancaDoCliente = async (cod) => {
  const r = await chamar({ acao: 'cobranca_cliente', cod_cli: cod });
  if (!r || !r.ok) throw new Error((r && r.error) || 'Não consegui ler a cobrança do cliente.');
  return r;
};

export const chavesUsadas = async (chaves) => {
  if (!chaves.length) return new Map();
  try {
    const r = await chamar({ acao: 'chaves_usadas', chaves });
    const m = new Map();
    (r && r.ok ? r.usadas : []).forEach((u) => { if (!m.has(u.chave)) m.set(u.chave, { ...u, mesmo_rca: true }); });
    return m;
  } catch (e) {
    return new Map();
  }
};

const tipoDe = (l) => (l && l.boleto ? (l.boleto.banco === '033' ? 'boleto Santander' : 'boleto') : l && l.pix ? 'PIX' : 'pagamento');

export const registrarNoPortal = (solicitacaoId, arqs) =>
  chamar({
    acao: 'registrar_app',
    solicitacao_id: solicitacaoId,
    comprovantes: arqs.map((a) => ({
      nome: a.nome, hash: a.hash, chaves: a.chaves || [], resultado: a.resultado,
      titulos: (a.titulos || []).map((x) => `${x.t.titulo}-${x.t.prest || '1'}`),
      valor_pago: a.lido && a.lido.valorPago != null ? a.lido.valorPago : null,
      data_pagamento: (a.lido && a.lido.dataPag) || null,
      leitura: a.lido ? { tipo: tipoDe(a.lido), dataPag: a.lido.dataPag || null, valorPago: a.lido.valorPago ?? null, codigo: a.lido.boleto ? a.lido.boleto.codigo || null : null } : null
    }))
  }).catch(() => ({ ok: false }));

// é comprovante que dá para ler? (PDF ou imagem)
export const ehComprovante = (f) => /^image\/(jpe?g|png|webp)|^application\/pdf$/i.test(f.type || '') || /\.(pdf|jpe?g|png|webp)$/i.test(f.name || '');

// lê um arquivo do jeito do portal: texto do PDF ou leitura da imagem (OCR); se faltar algo, lê de novo com zoom
const leituras = new WeakMap();
export const lerComprovante = async (F, file, hojeIso, aviso) => {
  if (leituras.has(file)) return leituras.get(file);
  const tarefa = (async () => {
    const a = { nome: file.name || 'comprovante', lido: null, erro: null, hash: null };
    try {
      const buf = await file.arrayBuffer();
      a.hash = await F.cpHash(buf);
      const real = await F.cpTipoReal(file);
      const arq = real && real !== String(file.type || '').toLowerCase() ? new File([file], file.name || 'comprovante', { type: real }) : file;
      const r = await F.cpTexto(arq, aviso);
      a.lido = F.cpLer(r.texto, hojeIso);
      if (r.ocr && !(a.lido.valorPago != null && a.lido.dataPag && a.lido.recebedor && a.lido.recebedor.ok)) {
        try {
          const r2 = await F.cpTexto(arq, aviso, true);
          const l2 = F.cpLer(r2.texto, hojeIso);
          if (F.cpNota(l2) > F.cpNota(a.lido)) a.lido = l2;
        } catch (e) { /* fica a 1ª leitura */ }
      }
    } catch (e) {
      a.erro = e.message || String(e);
      a.lido = F.cpLer('', hojeIso);
    }
    return a;
  })();
  leituras.set(file, tarefa);
  return tarefa;
};

// modo de conferência pelo tipo da solicitação
export const modoDoTipo = (tipo) => {
  const t = String(tipo || '').toLowerCase();
  if (t.includes('1203') || t.includes('comprovantes')) return 'liberar';
  if (t.includes('antecipa')) return 'antecipar';
  if (t.includes('336') || t.includes('bloqueado')) return 'liberar';
  return null; // outros tipos: sem conferência
};

// confere os comprovantes lidos contra os títulos do cliente (todos os RCAs juntos)
export const conferir = (F, lidos, cob, modo, hojeIso, usadas) => {
  const rows = (cob.titulos || []).map((t) => ({ ...t, cod_usur: 'TODOS' }));
  const cli = F.cobClientes(rows)[0] || { k: 'x', rca: '', cod: '', nome: '', lib: [], av: [], ac: [], total: 0, maxDias: 0, semTitulos: true };
  const arqs = lidos.map((x) => ({ nome: x.nome, hash: x.hash, lido: x.lido, erroLeitura: x.erro }));
  const tol = cob.estado && cob.estado.tolerancia != null ? Number(cob.estado.tolerancia) : 1;
  const conf = F.cpConferir(arqs, { cli, modo, tol, hojeIso, rcaRows: rows, usadas: usadas || new Map() });
  return { arqs, conf, cli };
};

// bloco que vai nas observações (o aprovador vê o mesmo alerta das solicitações do portal)
export const textoConferencia = (F, r) => {
  const dm = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
  const brl = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const tits = [...new Map(r.arqs.flatMap((a) => a.titulos || []).map((x) => [`${x.t.titulo}-${x.t.prest || '1'}`, x.t])).entries()]
    .map(([k, t]) => `${k} venc. ${dm(String(t.vencto).slice(0, 10))} ${brl(t.valor)}`);
  const linhas = r.arqs.map((a, i) => {
    const l = a.lido || {};
    return `Comprovante ${i + 1}: ${tipoDe(l)}${l.dataPag ? ' pago em ' + dm(l.dataPag) : ''}${l.valorPago != null ? ' · ' + brl(l.valorPago) : ''} · ${a.resultado === 'ok' ? '✅ conferido' : '⚠️ com divergência'}`;
  });
  const avisos = r.arqs.flatMap((a) => (a.checks || []).filter((k) => k.st !== 'ok').map((k) => `• ${a.nome}: ${k.txt}`));
  const geral = (r.conf.geral || []).map((g) => `• ${g.txt}`);
  return ['🔎 Conferência automática (app de Solicitações)', tits.length ? `Títulos: ${tits.join('; ')}` : '', ...linhas, ...avisos, ...geral].filter(Boolean).join('\n');
};
