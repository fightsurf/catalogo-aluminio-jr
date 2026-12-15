'use strict';

// Somente dados artificiais. Este laboratório nunca transmite à SEFAZ.
function criarNotaFicticia({ quantidade = 12, unitarioCentavos = 1250,
  tributosAproximadosCentavos = 0, comIbsCbs = true } = {}) {
  for (const n of [quantidade, unitarioCentavos, tributosAproximadosCentavos]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('Valor fictício inválido');
  }
  const totalCentavos = quantidade * unitarioCentavos;
  if (!Number.isSafeInteger(totalCentavos) || totalCentavos <= 0) {
    throw new Error('Total fictício inválido');
  }
  const valorTotal = totalCentavos / 100;
  return {
    identificacao: {
      modelo: '55', ambiente: 2, naturezaOperacao: 'VENDA DE MERCADORIA TESTE',
      tipoOperacao: 1, destinoOperacao: 2, finalidade: 1, consumidorFinal: 0,
      presencaComprador: 2, indicadorIntermediador: 0,
      uf: 'PB', municipio: '2504306', serie: 99, numero: 1,
      dataEmissao: new Date('2026-11-10T15:00:00-03:00'),
    },
    emitente: {
      cnpj: '11111111111111', razaoSocial: 'EMITENTE FICTICIO PARA TESTE',
      inscricaoEstadual: '111111111', regimeTributario: 1,
      endereco: {
        logradouro: 'RUA DE TESTE', numero: '100', bairro: 'CENTRO',
        codigoMunicipio: '2504306', municipio: 'Catole do Rocha',
        uf: 'PB', cep: '58884000',
      },
    },
    destinatario: {
      cnpj: '22222222222222',
      nome: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL',
      indicadorIE: 1, inscricaoEstadual: '22222222222222',
      endereco: {
        logradouro: 'RUA DE TESTE', numero: '200', bairro: 'CENTRO',
        codigoMunicipio: '1101757', municipio: 'Vale do Anari',
        uf: 'RO', cep: '76867000',
      },
    },
    produtos: [{
      numero: 1, codigo: 'TESTE001', descricao: 'PRODUTO FICTICIO - PANELA',
      ncm: '76151000', cfop: '6101', unidade: 'UN', quantidade,
      valorUnitario: unitarioCentavos / 100, valorTotal, ean: 'SEM GTIN',
      icms: { origem: 0, csosn: '102' },
      ipi: { cst: '99', cEnq: '999', quantidade: 0, valorPorUnidade: 0, valor: 0 },
      pis: { cst: '49', quantidade: 0, aliquotaPorUnidade: 0, valor: 0 },
      cofins: { cst: '49', quantidade: 0, aliquotaPorUnidade: 0, valor: 0 },
      tributosAproximados: tributosAproximadosCentavos / 100,
      // Grupo presente na amostra histórica; não aprova sua aplicação fiscal.
      ...(comIbsCbs ? { ibsCbs: {
        cst: '000', cClassTrib: '000001', baseCalculo: valorTotal,
        ibsUf: { aliquota: 0.1 }, ibsMun: { aliquota: 0 }, cbs: { aliquota: 0.9 },
      } } : {}),
    }],
    transporte: { modalidadeFrete: 0, volumes: [{ quantidade: 1, pesoLiquido: 12, pesoBruto: 12 }] },
    pagamento: { pagamentos: [{ formaPagamento: '14', indicadorPagamento: 1, valor: valorTotal }] },
    informacoesComplementares: 'TESTE INTERNO - SEM VALOR FISCAL - NAO TRANSMITIR',
  };
}

module.exports = { criarNotaFicticia };
