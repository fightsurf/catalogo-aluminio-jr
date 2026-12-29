'use strict';
const fs = require('node:fs');
const path = require('node:path');
const validate = require('../../../public/mapa-fios/validate');

async function criarEstrutura(pool) {
  const file = path.resolve(__dirname, '../../../db/sql/20261229_mapa_fios.sql');
  await pool.query(fs.readFileSync(file, 'utf8'));
}

class ErroMapa extends Error {
  constructor(status, message, codigo) {
    super(message);
    this.status = status;
    this.codigo = codigo;
  }
}

function id(valor) {
  if (!/^[1-9]\d{0,9}$/.test(valor) || Number(valor) > 2147483647)
    throw new ErroMapa(400, 'Identificador inválido.');
  return Number(valor);
}

function nome(valor, tamanho, campo) {
  if (typeof valor !== 'string' || !valor.trim() || valor.trim().length > tamanho ||
      /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(valor))
    throw new ErroMapa(400, 'Informe ' + campo + ' com até ' + tamanho + ' caracteres.');
  return valor.trim();
}

function criarServico(pool) {
  async function listar() {
    // A listagem não carrega os desenhos, somente os campos calculados.
    const { rows } = await pool.query(`
      SELECT m.id, m.nome,
        COALESCE(jsonb_agg(jsonb_build_object(
          'id', d.id, 'titulo', d.titulo, 'versao', d.versao, 'componentes', d.componentes,
          'fios', d.fios, 'atualizado_em', d.atualizado_em
        ) ORDER BY d.atualizado_em DESC, d.id DESC)
        FILTER (WHERE d.id IS NOT NULL), '[]'::jsonb) AS diagramas
      FROM public.maquinas_industriais m
      LEFT JOIN public.maquinas_diagramas d ON d.maquina_id = m.id
      GROUP BY m.id ORDER BY lower(m.nome), m.id`);
    return { maquinas: rows };
  }

  async function criarMaquina(body) {
    const { rows } = await pool.query(
      'INSERT INTO public.maquinas_industriais (nome) VALUES ($1) RETURNING id, nome',
      [nome(body?.nome, 120, 'o nome da máquina')]);
    return rows[0];
  }

  async function renomearMaquina(maquina, body) {
    const { rows } = await pool.query(
      'UPDATE public.maquinas_industriais SET nome=$2 WHERE id=$1 RETURNING id, nome',
      [id(maquina), nome(body?.nome, 120, 'o nome da máquina')]);
    if (!rows.length) throw new ErroMapa(404, 'Máquina não encontrada.');
    return rows[0];
  }

  async function criarDiagrama(maquina, body, usuario) {
    const documento = { title: nome(body?.titulo, 70, 'o título'), nodes: [], wires: [] };
    const { rows } = await pool.query(`
      INSERT INTO public.maquinas_diagramas (maquina_id, documento, atualizado_por)
      SELECT id, $2::jsonb, $3 FROM public.maquinas_industriais WHERE id=$1
      RETURNING id, maquina_id, titulo, versao, atualizado_em`, [id(maquina), documento, usuario]);
    if (!rows.length) throw new ErroMapa(404, 'Máquina não encontrada.');
    return rows[0];
  }

  async function abrir(maquina, diagrama) {
    const { rows } = await pool.query(`
      SELECT d.id, d.maquina_id, m.nome AS maquina_nome, d.titulo, d.versao,
             d.documento, d.atualizado_em
      FROM public.maquinas_diagramas d JOIN public.maquinas_industriais m ON m.id=d.maquina_id
      WHERE d.maquina_id=$1 AND d.id=$2`, [id(maquina), id(diagrama)]);
    if (!rows.length) throw new ErroMapa(404, 'Diagrama não encontrado nesta máquina.');
    return rows[0];
  }

  async function salvar(maquina, diagrama, body, usuario) {
    const { versao } = body || {};
    if (!Number.isSafeInteger(versao) || versao < 1 || versao > 2147483647)
      throw new ErroMapa(400, 'Versão inválida.');
    let documento;
    try { documento = validate(body.documento); }
    catch (e) { throw new ErroMapa(400, e.message); }
    const { rows } = await pool.query(`
      UPDATE public.maquinas_diagramas
      SET documento=$4::jsonb, versao=versao+1, atualizado_em=now(), atualizado_por=$5
      WHERE maquina_id=$1 AND id=$2 AND versao=$3
      RETURNING id, maquina_id, versao, atualizado_em`,
    [id(maquina), id(diagrama), versao, documento, usuario]);
    if (rows.length) return rows[0];
    const atual = await abrir(maquina, diagrama);
    // A resposta pode ter se perdido após a confirmação do primeiro PUT.
    if (JSON.stringify(validate(atual.documento)) === JSON.stringify(documento)) {
      return { id: atual.id, maquina_id: atual.maquina_id, versao: atual.versao, atualizado_em: atual.atualizado_em };
    }
    throw new ErroMapa(409, 'O diagrama foi alterado em outra janela.', 'VERSAO_DIVERGENTE');
  }
  return { listar, criarMaquina, renomearMaquina, criarDiagrama, abrir, salvar };
}

module.exports = { criarEstrutura, criarServico, ErroMapa };
