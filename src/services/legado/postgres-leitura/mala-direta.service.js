'use strict';
// Consultas somente leitura dos dados migrados para PostgreSQL.
const db = require('./query');
function numero(v) { const n = Number(v); if (!Number.isSafeInteger(n) || n <= 0) throw Object.assign(new Error('Item inválido.'), { status:400 }); return n; }
async function inicioHistorico(item) {
  const rows = await db.queryReadOnly(`SELECT MIN(S.DATA) AS PRIMEIRA FROM SAIDAS S JOIN SAIDASITENS SI
    ON SI.SAIDA=S.SAIDA AND SI.EMPRESA=S.EMPRESA AND SI.PDV=S.PDV
    WHERE SI.ITEM=? AND S.TIPOPADRAO=1
      AND COALESCE(TRIM(S.SITUACAO),'')<>'C' AND COALESCE(TRIM(SI.SITUACAO),'')<>'C'`, [numero(item)]);
  return rows[0]?.primeira || null;
}
async function compradores(item, meses) {
  const codigo = numero(item);
  const periodo = Number(meses);
  if (!Number.isInteger(periodo) || periodo < 0 || periodo > 600 || (periodo && periodo % 6)) {
    throw Object.assign(new Error('Período inválido (múltiplos de seis meses ou zero).'), {status:400});
  }
  const params = [codigo];
  let filtro = '';
  if (periodo) {
    const hoje = new Date();
    const corte = new Date(hoje.getFullYear(), hoje.getMonth() - periodo, hoje.getDate());
    filtro = ' AND S.DATA >= ?'; params.push(corte);
  }
  const rows = await db.queryReadOnly(`
    SELECT S.FAVORECIDO, MAX(TRIM(COALESCE(F.NOME, F.RAZAO, ''))) AS NOME,
           MAX(TRIM(COALESCE(F.FONE1,''))) AS TELEFONE,
           MAX(TRIM(COALESCE(F.CIDADE,''))) AS CIDADE,
           SUM(SI.QUANTIDADE) AS QUANTIDADE,
           COUNT(DISTINCT S.SAIDA) AS PEDIDOS,
           MAX(S.DATA) AS ULTIMA_COMPRA
    FROM SAIDAS S
    JOIN SAIDASITENS SI ON SI.SAIDA=S.SAIDA AND SI.EMPRESA=S.EMPRESA AND SI.PDV=S.PDV
    JOIN FAVORECIDOS F ON F.FAVORECIDO=S.FAVORECIDO
    WHERE SI.ITEM=? AND S.TIPOPADRAO=1
      AND COALESCE(TRIM(S.SITUACAO),'')<>'C'
      AND COALESCE(TRIM(SI.SITUACAO),'')<>'C'
      AND COALESCE(TRIM(F.DESATIVADO),'N')<>'S' ${filtro}
    GROUP BY S.FAVORECIDO
    HAVING SUM(SI.QUANTIDADE)>0
    ORDER BY SUM(SI.QUANTIDADE) DESC NULLS LAST, MAX(S.DATA) DESC NULLS LAST
  `, params);
  return rows.map(r => ({ favorecido:Number(r.favorecido), nome:String(r.nome||'').trim(),
    telefone:String(r.telefone||'').trim(), cidade:String(r.cidade||'').trim(), quantidade:Number(r.quantidade||0),
    pedidos:Number(r.pedidos||0), ultimaCompra:r.ultima_compra||null }));
}
// Listagem exclusivamente para selecionar a origem dos destinatários.
async function carradas() {
  const rows = await db.queryReadOnly(`SELECT CODIGO, DATA, MOTORISTA FROM GEORGE_CARRADA ORDER BY CODIGO DESC NULLS LAST`);
  return rows.map(r=>({codigo:Number(r.codigo),data:r.data||null,descricao:String(r.motorista||'').trim()}));
}
// Carradas/semana: clientes de TODOS os pedidos válidos, sem filtrar pelo produto anunciado.
async function compradoresCarradas(codigos) {
  if (!Array.isArray(codigos)||!codigos.length||codigos.length>600||
      codigos.some(v=>!Number.isSafeInteger(Number(v))||Number(v)<=0)) {
    throw Object.assign(new Error('Selecione de 1 a 600 carradas válidas.'),{status:400});
  }
  const unicos=[...new Set(codigos.map(Number))];
  const marcas=unicos.map(()=>'?').join(',');
  const rows=await db.queryReadOnly(`
    SELECT S.FAVORECIDO,
           MAX(TRIM(COALESCE(F.NOME, F.RAZAO, ''))) AS NOME,
           MAX(TRIM(COALESCE(F.FONE1,''))) AS TELEFONE,
           MAX(TRIM(COALESCE(F.CIDADE,''))) AS CIDADE,
           COALESCE(SUM(COALESCE(SI.QUANTIDADE,0)),0) AS QUANTIDADE,
           COUNT(DISTINCT S.SAIDA) AS PEDIDOS, MAX(S.DATA) AS ULTIMA_COMPRA
    FROM (SELECT DISTINCT GCP.EMPRESA, GCP.PDV, GCP.SAIDA
          FROM GEORGE_CARRADA_PEDIDOS GCP
          WHERE GCP.CODIGO_CARRADA IN (${marcas})) PS
    JOIN SAIDAS S ON S.EMPRESA=PS.EMPRESA AND S.PDV=PS.PDV AND S.SAIDA=PS.SAIDA
    JOIN FAVORECIDOS F ON F.FAVORECIDO=S.FAVORECIDO
    LEFT JOIN SAIDASITENS SI ON SI.EMPRESA=S.EMPRESA AND SI.PDV=S.PDV AND SI.SAIDA=S.SAIDA
      AND COALESCE(TRIM(SI.SITUACAO),'')<>'C'
    WHERE S.TIPOPADRAO=1 AND COALESCE(TRIM(S.SITUACAO),'')<>'C'
      AND COALESCE(TRIM(F.DESATIVADO),'N')<>'S'
    GROUP BY S.FAVORECIDO
    ORDER BY COUNT(DISTINCT S.SAIDA) DESC NULLS LAST, MAX(S.DATA) DESC NULLS LAST
  `,unicos);
  return rows.map(r=>({ favorecido:Number(r.favorecido),nome:String(r.nome||'').trim(),
    telefone:String(r.telefone||'').trim(),cidade:String(r.cidade||'').trim(),
    quantidade:Number(r.quantidade||0),pedidos:Number(r.pedidos||0),ultimaCompra:r.ultima_compra||null }));
}
module.exports = { inicioHistorico, compradores, carradas, compradoresCarradas };
