'use strict';
const fs = require('node:fs');
const path = require('node:path');
const validate = require('../../../public/mapa-fios/validate');

async function criarEstrutura(pool) {
  const sql = ['20261229_mapa_fios.sql', '20261229_mapa_fios_fotos.sql']
    .map(f => fs.readFileSync(path.resolve(__dirname, '../../../db/sql', f), 'utf8'));
  await pool.query(sql.join('\n'));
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

  async function enviarFoto(maquina, diagrama, componente, bytes, mime) {
    const mid = id(maquina), did = id(diagrama);
    const chave = nome(componente, 80, 'a identificação do componente');
    if (componente !== chave || !Buffer.isBuffer(bytes) || !bytes.length)
      throw new ErroMapa(400, 'Anexo inválido.');
    const formatos = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
    let imagem;
    try {
      const sharp = require('sharp');
      const foto = sharp(bytes, { limitInputPixels: 50000000, failOn: 'error' });
      const meta = await foto.metadata();
      if (meta.format !== formatos[mime] || meta.pages > 1) throw new Error('Formato');
      // Corrige fotos de celular e descarta metadados, incluindo localização.
      imagem = await foto.rotate().resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
    } catch {
      throw new ErroMapa(400, 'Imagem inválida. Use uma foto JPG, PNG ou WebP de até 50 megapixels.');
    }
    // O componente pode nascer junto com a foto. O PUT do desenho confirma o
    // vínculo. Uploads abandonados e versões removidas expiram após a janela de desfazer.
    const { rows } = await pool.query(`
      WITH destino AS (
        SELECT id FROM public.maquinas_diagramas WHERE id=$1 AND maquina_id=$2
      ), limpeza AS (
        DELETE FROM public.maquinas_diagramas_fotos
        WHERE diagrama_id IN (SELECT id FROM destino)
          AND desvinculada_em < now() - interval '24 hours'
      )
      INSERT INTO public.maquinas_diagramas_fotos (diagrama_id, componente_id, imagem)
      SELECT id, $3, $4::bytea FROM destino RETURNING id`, [did, mid, chave, imagem]);
    if (!rows.length) throw new ErroMapa(404, 'Diagrama não encontrado nesta máquina.');
    return { fotoId: rows[0].id };
  }

  async function obterFoto(maquina, diagrama, fotoId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(fotoId))
      throw new ErroMapa(400, 'Identificador de foto inválido.');
    const { rows } = await pool.query(`
      SELECT f.imagem FROM public.maquinas_diagramas_fotos f
      JOIN public.maquinas_diagramas d ON d.id=f.diagrama_id
      WHERE d.maquina_id=$1 AND d.id=$2 AND f.id=$3
        AND (f.desvinculada_em IS NULL OR f.desvinculada_em >= now() - interval '24 hours')`,
    [id(maquina), id(diagrama), fotoId]);
    if (!rows.length) throw new ErroMapa(404, 'Foto não encontrada neste diagrama.');
    return Buffer.from(rows[0].imagem);
  }

  async function salvar(maquina, diagrama, body, usuario) {
    const { versao } = body || {};
    if (!Number.isSafeInteger(versao) || versao < 1 || versao > 2147483647)
      throw new ErroMapa(400, 'Versão inválida.');
    let documento;
    try { documento = validate(body.documento); }
    catch (e) { throw new ErroMapa(400, e.message); }
    const { rows } = await pool.query(`
      WITH referencias AS (
        SELECT foto.id::uuid AS id, n->>'id' AS componente_id
        FROM jsonb_array_elements($4::jsonb->'nodes') n
        CROSS JOIN LATERAL jsonb_array_elements_text(
          COALESCE(n->'fotoIds', jsonb_build_array(n->'fotoId'))
        ) AS foto(id)
        WHERE n ? 'fotoId' OR n ? 'fotoIds'
      ), validas AS (
        SELECT f.id FROM public.maquinas_diagramas_fotos f
        JOIN referencias r ON r.id=f.id AND r.componente_id=f.componente_id
        WHERE f.diagrama_id=$2
          AND (f.desvinculada_em IS NULL OR f.desvinculada_em >= now() - interval '24 hours')
        FOR KEY SHARE OF f
      ), salvo AS (
        UPDATE public.maquinas_diagramas
        SET documento=$4::jsonb, versao=versao+1, atualizado_em=now(), atualizado_por=$5
        WHERE maquina_id=$1 AND id=$2 AND versao=$3
          AND (SELECT count(*) FROM referencias)=(SELECT count(*) FROM validas)
        RETURNING id, maquina_id, versao, atualizado_em
      ), vinculos AS (
        UPDATE public.maquinas_diagramas_fotos f
        SET desvinculada_em = CASE WHEN f.id IN (SELECT id FROM validas) THEN NULL ELSE now() END
        WHERE f.diagrama_id IN (SELECT id FROM salvo)
          AND ((f.desvinculada_em IS NULL) <> (f.id IN (SELECT id FROM validas)))
      )
      SELECT * FROM salvo`,
    [id(maquina), id(diagrama), versao, documento, usuario]);
    if (rows.length) return rows[0];
    const atual = await abrir(maquina, diagrama);
    if (atual.versao === versao)
      throw new ErroMapa(400, 'A foto não pertence a este componente ou não está disponível.');
    // A resposta pode ter se perdido após a confirmação do primeiro PUT.
    if (JSON.stringify(validate(atual.documento)) === JSON.stringify(documento)) {
      return { id: atual.id, maquina_id: atual.maquina_id, versao: atual.versao, atualizado_em: atual.atualizado_em };
    }
    throw new ErroMapa(409, 'O diagrama foi alterado em outra janela.', 'VERSAO_DIVERGENTE');
  }
  return { listar, criarMaquina, renomearMaquina, criarDiagrama, abrir, salvar, enviarFoto, obterFoto };
}

module.exports = { criarEstrutura, criarServico, ErroMapa };
