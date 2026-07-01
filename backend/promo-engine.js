const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SITE_HOST = 'www.balao.info';
const SITE_URL = 'https://www.balao.info';
const COMPANY_NAME = 'Balão da Informática Castelo';

const CATEGORY_URLS = {
  ssd: `${SITE_URL}/categoria/ssd-hd-nvme`,
  memoria: `${SITE_URL}/categoria/memoria-ram`,
  gpu: `${SITE_URL}/categoria/placas-de-video`,
  monitor: `${SITE_URL}/categoria/monitores`,
  cpu: `${SITE_URL}/categoria/processadores`
};

const WINDOWS_AUDIO_CACHE = path.resolve(__dirname, 'generated-tts');

function normalizeCategory(category) {
  const clean = (category || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (clean.includes('memo')) return 'memoria';
  if (clean.includes('placa') || clean.includes('gpu') || clean.includes('video')) return 'gpu';
  if (clean.includes('monitor') || clean.includes('tela')) return 'monitor';
  if (clean.includes('cpu') || clean.includes('process')) return 'cpu';
  return clean in CATEGORY_URLS ? clean : 'ssd';
}

function decodeHtml(text = '') {
  return text
    .replace(/&quot;/gi, '"')
    .replace(/&#34;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ccedil;/gi, 'ç')
    .replace(/&atilde;/gi, 'ã')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú');
}

function stripHtml(text = '') {
  return decodeHtml(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeExtractedTitle(title = '') {
  return title
    .replace(/\s+R\$\s*[\d\.,].*$/i, '')
    .replace(/\s+à vista.*$/i, '')
    .replace(/^\w+\s+/i, (prefix) => {
      const keepPrefixes = ['SSD ', 'HD ', 'GPU ', 'CPU '];
      return keepPrefixes.includes(prefix.toUpperCase()) ? prefix : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeProduct(rawProduct = {}) {
  return {
    title: normalizeExtractedTitle(stripHtml(rawProduct.title || '')),
    price: (rawProduct.price || '').toString().trim(),
    url: (rawProduct.url || '').toString().trim(),
    category: normalizeCategory(rawProduct.category || '')
  };
}

function encodeProductReason(product) {
  const payload = Buffer.from(JSON.stringify(sanitizeProduct(product)), 'utf8').toString('base64url');
  return `PROMO_SITE:${payload}`;
}

function decodeProductReason(reason) {
  if (!reason || typeof reason !== 'string' || !reason.startsWith('PROMO_SITE:')) {
    return null;
  }

  try {
    const payload = reason.slice('PROMO_SITE:'.length);
    const product = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return sanitizeProduct(product);
  } catch (err) {
    return null;
  }
}

function getReasonPreview(reason) {
  const product = decodeProductReason(reason);
  if (!product) return reason || '';

  const price = product.price ? ` - R$ ${product.price}` : '';
  return `Oferta balao.info: ${product.title}${price}`;
}

function formatPriceForSpeech(price) {
  if (!price) return '';

  const normalized = price
    .toString()
    .replace(/[^\d,.-]/g, '')
    .replace(/\.(?=\d{3}\b)/g, '')
    .replace(',', '.');

  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return `R$ ${price}`;

  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(parsed);
}

function cleanupTitleForSpeech(title) {
  return title
    .replace(/\s+-\s+[A-Z0-9./-]+$/g, '')
    .replace(/"/g, '')
    .replace(/\bNVMe\b/gi, 'N V M e')
    .replace(/\bSSD\b/g, 'S S D')
    .replace(/\bRTX\b/g, 'R T X')
    .replace(/\bGTX\b/g, 'G T X')
    .replace(/\bDDR4\b/gi, 'D D R 4')
    .replace(/\bDDR5\b/gi, 'D D R 5')
    .replace(/\bM\.2\b/gi, 'M 2')
    .replace(/\bGHz\b/gi, ' gigahertz')
    .replace(/\bGB\b/gi, ' giga')
    .replace(/\bTB\b/gi, ' tera')
    .replace(/\bLED\b/gi, 'L E D')
    .replace(/\bIPS\b/gi, 'I P S')
    .replace(/\bAMD\b/gi, 'A M D')
    .replace(/\bIntel\b/gi, 'Intel')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildProductOfferText(product) {
  const cleanProduct = sanitizeProduct(product);
  const title = cleanupTitleForSpeech(cleanProduct.title);
  const price = formatPriceForSpeech(cleanProduct.price);

  if (price) {
    return `Oferta especial do ${COMPANY_NAME}. ${title}. Hoje no site ${SITE_HOST}, por ${price} à vista.`;
  }

  return `Oferta especial do ${COMPANY_NAME}. ${title}. Veja agora no site ${SITE_HOST}.`;
}

function inferCategoryFromTitle(title = '') {
  const clean = title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (/\b(ssd|nvme|m\.?2|sata|pcie)\b/.test(clean)) return 'ssd';
  if (/\b(memoria|ram|ddr4|ddr5)\b/.test(clean)) return 'memoria';
  if (/\b(placa de video|placa de vídeo|rtx|gtx|radeon|geforce)\b/.test(clean)) return 'gpu';
  if (/\b(monitor|ultragear|odyssey|aoc)\b/.test(clean)) return 'monitor';
  if (/\b(processador|ryzen|core i3|core i5|core i7|core i9|athlon)\b/.test(clean)) return 'cpu';
  return 'ssd';
}

async function fetchCatalogProducts(category, limit = 20) {
  const normalizedCategory = normalizeCategory(category);
  const url = CATEGORY_URLS[normalizedCategory];
  const categoryPatterns = {
    ssd: /\b(ssd|nvme|m\.?2|sata|pcie)\b/i,
    memoria: /\b(memoria|memória|ram|ddr4|ddr5)\b/i,
    gpu: /\b(placa de video|placa de vídeo|rtx|gtx|radeon|geforce)\b/i,
    monitor: /\b(monitor|ultragear|odyssey|aoc|24"|27")\b/i,
    cpu: /\b(processador|ryzen|core i3|core i5|core i7|core i9|athlon)\b/i
  };

  const response = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) URA-BALAO/1.0',
      'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8'
    }
  });

  if (!response.ok) {
    throw new Error(`Falha ao consultar catálogo: HTTP ${response.status}`);
  }

  const html = await response.text();
  const matches = [...html.matchAll(/<a[^>]+href="([^"]*\/product\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  const products = [];

  for (const match of matches) {
    const title = stripHtml(match[2]);
    if (!title || title.length < 12) continue;

    const nearHtml = html.slice(match.index, match.index + 1500);
    const price = (nearHtml.match(/R\$\s*([\d\.,]+)/i) || [])[1] || '';
    const rawUrl = match[1].startsWith('http') ? match[1] : `${SITE_URL}${match[1]}`;
    const product = sanitizeProduct({
      title,
      price,
      url: rawUrl,
      category: normalizedCategory
    });

    if (!categoryPatterns[normalizedCategory].test(product.title)) continue;
    if (!product.url || products.some((item) => item.url === product.url)) continue;
    products.push(product);

    if (products.length >= limit) break;
  }

  return products;
}

async function fetchProductByUrl(url) {
  let parsedUrl;

  try {
    parsedUrl = new URL(url);
  } catch (err) {
    throw new Error('URL do produto inválida.');
  }

  if (!/(\.|^)balao\.info$/i.test(parsedUrl.hostname) || !parsedUrl.pathname.includes('/product/')) {
    throw new Error('A URL precisa ser de um produto do balao.info.');
  }

  const response = await fetch(parsedUrl.toString(), {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) URA-BALAO/1.0',
      'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8'
    }
  });

  if (!response.ok) {
    throw new Error(`Falha ao consultar produto: HTTP ${response.status}`);
  }

  const html = await response.text();
  const title =
    stripHtml((html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i) || [])[1]) ||
    stripHtml((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]) ||
    stripHtml((html.match(/"name":"([^"]+)"/i) || [])[1]);

  const price =
    (html.match(/<meta[^>]+property="product:price:amount"[^>]+content="([^"]+)"/i) || [])[1] ||
    (html.match(/"price":"([\d\.,]+)"/i) || [])[1] ||
    (html.match(/R\$\s*([\d\.,]+)/i) || [])[1] ||
    '';

  const product = sanitizeProduct({
    title,
    price,
    url: parsedUrl.toString(),
    category: inferCategoryFromTitle(title)
  });

  if (!product.title) {
    throw new Error('Não foi possível identificar o produto na página informada.');
  }

  return product;
}

function getPiperPaths() {
  const toolsDir = path.resolve(__dirname, '..', 'scripts', 'tools', 'piper');
  const piperExe = path.join(toolsDir, 'piper.exe');

  if (!fs.existsSync(piperExe)) {
    return { piperExe: null, modelPath: null };
  }

  const modelFile = fs.readdirSync(toolsDir).find((file) => /^pt[_-]br.*\.onnx$/i.test(file));
  return {
    piperExe,
    modelPath: modelFile ? path.join(toolsDir, modelFile) : null
  };
}

function findFirstExistingFile(candidates) {
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || null;
}

function findFirstFileRecursive(rootDir, extensions) {
  if (!fs.existsSync(rootDir)) {
    return null;
  }

  const queue = [rootDir];
  while (queue.length) {
    const current = queue.shift();
    const entries = fs.readdirSync(current, { withFileTypes: true });

    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(entryPath);
        continue;
      }

      if (extensions.includes(path.extname(entry.name).toLowerCase())) {
        return entryPath;
      }
    }
  }

  return null;
}

function getF5Paths() {
  const scriptsDir = path.resolve(__dirname, '..', 'scripts');
  const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const pythonExe = path.join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe');
  const scriptPath = path.join(scriptsDir, 'f5_tts_generate.py');
  const modelRoot = path.join(scriptsDir, 'tools', 'f5tts', 'model');
  const referenceRoot = path.join(scriptsDir, 'tools', 'f5tts', 'reference');
  const modelPath = process.env.URA_F5_MODEL_PATH || findFirstFileRecursive(modelRoot, ['.safetensors', '.pt', '.ckpt']);
  const refAudioPath = findFirstExistingFile([
    process.env.URA_F5_REF_AUDIO,
    path.join(referenceRoot, 'current_ref.wav'),
    path.join(referenceRoot, 'ref_ptbr_default.wav')
  ]);
  const ffmpegRoot = path.join(scriptsDir, 'tools', 'ffmpeg');
  let ffmpegBin = null;

  if (fs.existsSync(ffmpegRoot)) {
    const childDir = fs.readdirSync(ffmpegRoot)
      .map((entry) => path.join(ffmpegRoot, entry))
      .find((entry) => fs.existsSync(entry) && fs.statSync(entry).isDirectory() && fs.existsSync(path.join(entry, 'bin', 'ffmpeg.exe')));

    if (childDir) {
      ffmpegBin = path.join(childDir, 'bin');
    }
  }

  if (!fs.existsSync(pythonExe) || !fs.existsSync(scriptPath) || !modelPath || !refAudioPath) {
    return null;
  }

  return { pythonExe, scriptPath, modelPath, refAudioPath, ffmpegBin };
}

function toWslPath(winPath) {
  const resolved = path.resolve(winPath);
  const drive = resolved.slice(0, 1).toLowerCase();
  const rest = resolved.slice(2).replace(/\\/g, '/').replace(/^\/+/, '');
  return `/mnt/${drive}/${rest}`;
}

function runChecked(command, args, errorMessage, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(`${errorMessage}${result.stderr ? `: ${result.stderr.trim()}` : ''}`);
  }
  return result;
}

function synthesizeWithPowerShell(text, outputPath) {
  const psScript = [
    'Add-Type -AssemblyName System.Speech',
    '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$voice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq "pt-BR" } | Select-Object -First 1',
    'if ($voice) { $synth.SelectVoice($voice.VoiceInfo.Name) } else { $synth.SelectVoice("Microsoft Maria Desktop") }',
    '$synth.Rate = -1',
    '$synth.SetOutputToWaveFile($env:URA_WAV_OUTPUT)',
    '$synth.Speak($env:URA_TTS_TEXT)',
    '$synth.Dispose()'
  ].join('; ');

  runChecked(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    'Falha ao sintetizar voz local',
    {
      env: {
        ...process.env,
        URA_TTS_TEXT: text,
        URA_WAV_OUTPUT: outputPath
      }
    }
  );
}

function synthesizeWithF5(text, outputPath) {
  const f5Paths = getF5Paths();
  if (!f5Paths) return null;

  const env = { ...process.env };
  if (f5Paths.ffmpegBin) {
    env.PATH = `${f5Paths.ffmpegBin}${path.delimiter}${env.PATH || ''}`;
  }

  const result = spawnSync(
    f5Paths.pythonExe,
    [
      f5Paths.scriptPath,
      '--text',
      text,
      '--output',
      outputPath
    ],
    {
      encoding: 'utf8',
      env,
      windowsHide: true
    }
  );

  if (result.status === 0 && fs.existsSync(outputPath)) {
    return 'f5-tts';
  }

  return null;
}

function synthesizeProductText(text, outputPath) {
  const f5Result = synthesizeWithF5(text, outputPath);
  if (f5Result) {
    return f5Result;
  }

  const { piperExe, modelPath } = getPiperPaths();

  if (piperExe && modelPath) {
    const result = spawnSync(
      piperExe,
      ['--model', modelPath, '--output_file', outputPath],
      { input: text, encoding: 'utf8' }
    );

    if (result.status === 0) {
      return 'piper';
    }
  }

  synthesizeWithPowerShell(text, outputPath);
  return 'windows';
}

function ensureAsteriskSoundDirs() {
  execFileSync('wsl', [
    '-u',
    'root',
    'sh',
    '-lc',
    'mkdir -p /usr/share/asterisk/sounds /usr/share/asterisk/sounds/en /usr/share/asterisk/sounds/pt_BR'
  ], { stdio: 'pipe' });
}

function installWaveIntoAsterisk(winTempFile, baseName) {
  const wslTempFile = toWslPath(winTempFile);
  const rootFile = `/usr/share/asterisk/sounds/${baseName}.wav`;
  const langFileEn = `/usr/share/asterisk/sounds/en/${baseName}.wav`;
  const langFilePtBr = `/usr/share/asterisk/sounds/pt_BR/${baseName}.wav`;

  ensureAsteriskSoundDirs();
  runChecked('wsl', ['-u', 'root', 'sox', wslTempFile, '-r', '8000', '-c', '1', rootFile], 'Falha ao converter áudio para o Asterisk');
  runChecked(
    'wsl',
    ['-u', 'root', 'sh', '-lc', `cp '${rootFile}' '${langFileEn}' && cp '${rootFile}' '${langFilePtBr}' && chown asterisk:asterisk '${rootFile}' '${langFileEn}' '${langFilePtBr}' && chmod 644 '${rootFile}' '${langFileEn}' '${langFilePtBr}'`],
    'Falha ao copiar áudio para as pastas do Asterisk'
  );
}

async function ensureProductAudioFile(product) {
  const cleanProduct = sanitizeProduct(product);
  if (!cleanProduct.title) return null;

  const hashSource = JSON.stringify(cleanProduct);
  const baseName = `ura-balao-produto-${crypto.createHash('sha1').update(hashSource).digest('hex').slice(0, 12)}`;
  const targetRoot = `/usr/share/asterisk/sounds/${baseName}.wav`;

  try {
    const existsCheck = spawnSync('wsl', ['-u', 'root', 'test', '-f', targetRoot], { encoding: 'utf8' });
    if (existsCheck.status === 0) {
      return baseName;
    }
  } catch (err) {
    // Se o teste falhar, seguimos para gerar novamente.
  }

  fs.mkdirSync(WINDOWS_AUDIO_CACHE, { recursive: true });
  const tempWinFile = path.join(WINDOWS_AUDIO_CACHE, `${baseName}.wav`);
  const offerText = buildProductOfferText(cleanProduct);

  synthesizeProductText(offerText, tempWinFile);
  installWaveIntoAsterisk(tempWinFile, baseName);

  return baseName;
}

module.exports = {
  CATEGORY_URLS,
  COMPANY_NAME,
  SITE_HOST,
  SITE_URL,
  buildProductOfferText,
  decodeProductReason,
  encodeProductReason,
  ensureProductAudioFile,
  fetchCatalogProducts,
  fetchProductByUrl,
  getReasonPreview,
  normalizeCategory,
  sanitizeProduct
};
