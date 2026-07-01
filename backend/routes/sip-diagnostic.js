const express = require('express');
const router = express.Router();
const { settings } = require('../database');
const { requireAuth } = require('./auth');
const { diagnosePorts, testUdpPort, resolveHost, getAsteriskRegistryStatus } = require('../sip-diagnostic');
const amiClient = require('../ami');
const { normalizePhone } = require('./clients');
const {
  decodeProductReason,
  encodeProductReason,
  ensureProductAudioFile,
  sanitizeProduct
} = require('../promo-engine');

// GET /api/sip-diagnostic/ports - Varredura automática das portas prováveis
router.get('/ports', requireAuth, async (req, res) => {
  try {
    const s = await settings.getAll();
    const host = s.SIP_HOST || 'bala.pbx.telefoniafacil.com.br';
    const possiblePorts = s.SIP_POSSIBLE_PORTS || '5179,5060,5160,5080,5061';

    const result = await diagnosePorts(host, possiblePorts);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: `Erro na varredura: ${err.message}` });
  }
});

// POST /api/sip-diagnostic/test-port - Testar uma porta manual
router.post('/test-port', requireAuth, async (req, res) => {
  const { port } = req.body;

  if (!port) {
    return res.status(400).json({ error: 'Porta é obrigatória.' });
  }

  try {
    const s = await settings.getAll();
    const host = s.SIP_HOST || 'bala.pbx.telefoniafacil.com.br';
    const ip = await resolveHost(host);

    const result = await testUdpPort(ip, host, parseInt(port, 10));
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: `Erro ao testar porta: ${err.message}` });
  }
});

// POST /api/sip-diagnostic/test-registration - Testar registro SIP no Asterisk
router.post('/test-registration', requireAuth, async (req, res) => {
  const result = await getAsteriskRegistryStatus();
  res.json(result);
});

// POST /api/sip-diagnostic/save-port - Salva a porta ativa encontrada
router.post('/save-port', requireAuth, async (req, res) => {
  const { port } = req.body;

  if (!port) {
    return res.status(400).json({ error: 'Porta é obrigatória.' });
  }

  try {
    await settings.set('SIP_PORT', port.toString());
    res.json({ success: true, message: `Porta SIP alterada para ${port} no banco de dados.` });
  } catch (err) {
    res.status(500).json({ error: 'Erro ao salvar porta ativa.' });
  }
});

// POST /api/sip-diagnostic/test-call - Disparar chamada de teste avulsa
router.post('/test-call', requireAuth, async (req, res) => {
  const { phone, reason, product } = req.body;

  if (!phone) {
    return res.status(400).json({ error: 'Telefone é obrigatório.' });
  }

  const normalized = normalizePhone(phone);
  if (!normalized) {
    return res.status(400).json({ error: 'Número de telefone inválido.' });
  }

  if (!amiClient.connected || !amiClient.loggedIn) {
    return res.status(503).json({ error: 'AMI do Asterisk não está conectado ou autenticado.' });
  }

  try {
    // ID fictício para campanha de teste (ex: ID 0)
    const campaignId = 0;
    const clientId = 0; // Fictício
    const cleanProduct = product ? sanitizeProduct(product) : decodeProductReason(reason);
    const finalReason = cleanProduct && cleanProduct.title ? encodeProductReason(cleanProduct) : (reason || 'Chamada de teste manual');
    const dynamicAudioFile = cleanProduct && cleanProduct.title
      ? await ensureProductAudioFile(cleanProduct)
      : null;
    
    // Dispara originate no Asterisk
    await amiClient.originateCall(normalized, campaignId, clientId, finalReason, { dynamicAudioFile });
    
    res.json({ success: true, message: `Chamada de teste disparada com sucesso para ${normalized}.` });
  } catch (err) {
    res.status(500).json({ error: `Falha ao originar chamada: ${err.message}` });
  }
});

module.exports = router;
