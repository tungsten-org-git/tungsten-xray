/**
 * High-DPI share card for a completed scan report.
 *
 * The card uses only text and vector shapes, so `canvas.toBlob` never hits a
 * tainted-canvas security error. The model builder is pure and unit tested; the
 * painter accepts any 2D context that implements the standard text and path
 * methods.
 */

const CARD_WIDTH = 600;
const CARD_HEIGHT = 760;

const COLORS = {
  bg: '#0b1220',
  panel: '#111b2d',
  border: '#26374f',
  text: '#f8fafc',
  muted: '#94a3b8',
  accent: '#38bdf8',
  good: '#34d399',
  warn: '#fbbf24',
  bad: '#fb7185',
  neutral: '#94a3b8'
};

const CHAIN_LABELS = {
  1: 'ETHEREUM',
  56: 'BSC',
  8453: 'BASE'
};

const EXPLORER_LABELS = {
  1: 'Etherscan',
  56: 'BscScan',
  8453: 'Basescan'
};

export function chainLabel(chainId) {
  return CHAIN_LABELS[Number(chainId)] || `CHAIN ${Number(chainId) || '?'}`;
}

export function explorerLabel(chainId) {
  return EXPLORER_LABELS[Number(chainId)] || 'Explorer';
}

export function taxText(bps) {
  if (bps === null || bps === undefined || Number.isNaN(Number(bps))) return 'NOT MEASURED';
  const value = Number(bps);
  if (!Number.isFinite(value) || value < 0) return 'NOT MEASURED';
  return (value / 100).toFixed(2) + '%';
}

export function shortAddress(address) {
  const value = String(address || '');
  if (value.length < 12) return value || '—';
  return value.slice(0, 6) + '…' + value.slice(-4);
}

export function liquidityHealth(liquidity) {
  const pools = liquidity && Array.isArray(liquidity.pools) ? liquidity.pools : [];
  const primary = liquidity && liquidity.primary;
  if (!primary) return 'No pool found';
  const total = Number(liquidity.totalLiquidityUsd);
  const size = Number.isFinite(total) && total > 0
    ? total >= 1_000_000
      ? '$' + (total / 1_000_000).toFixed(2) + 'M'
      : total >= 1_000
        ? '$' + (total / 1_000).toFixed(1) + 'k'
        : '$' + total.toFixed(0)
    : 'unknown depth';
  let lock = '';
  if (primary.version === 'v2') {
    if (Number(primary.lpBurnedPercent) >= 95) lock = 'burned';
    else if (Number(primary.lpLockedPercent) >= 50) lock = 'locked';
    else if (primary.lpBurnedPercent === null && primary.lpLockedPercent === null) lock = 'LP unverified';
    else lock = 'LP open';
  } else {
    lock = 'concentrated';
  }
  return `${size} · ${pools.length} pool${pools.length === 1 ? '' : 's'} · ${lock}`;
}

function percentLabel(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'N/A';
  if (number >= 10) return number.toFixed(1) + '%';
  return number.toFixed(2) + '%';
}

export function top10Text(holders) {
  if (!holders) return 'N/A';
  // Match the report: the exclusion-adjusted share is the headline metric.
  // The indexer aggregate includes pools and burn wallets, so it is only a
  // fallback when the on-chain concentration is missing.
  const concentrationValue = holders.concentration?.top10ExcludingPoolsAndBurnsPercent;
  if (concentrationValue !== null && concentrationValue !== undefined && concentrationValue !== ''
    && Number.isFinite(Number(concentrationValue))) {
    return percentLabel(concentrationValue);
  }
  const aggregate = holders.aggregate;
  const aggregateValue = aggregate?.top10Percent;
  if (aggregateValue !== null && aggregateValue !== undefined && aggregateValue !== ''
    && Number.isFinite(Number(aggregateValue))) {
    return percentLabel(aggregateValue);
  }
  return 'N/A';
}

/** Pure display model. Every value on the card comes from the report. */
export function buildShareCardModel(report) {
  if (!report || !report.token) throw new Error('A completed report is needed to build the share card.');
  const simulation = report.simulation || {};
  const centralization = report.centralization || {};
  const maturity = report.maturity || {};
  const verdict = String(report.verdict || 'UNKNOWN').toUpperCase();
  return {
    sample: Boolean(report.demo),
    name: String(report.token.name || 'Unknown token'),
    symbol: String(report.token.symbol || '?'),
    address: String(report.token.address || ''),
    shortAddress: shortAddress(report.token.address),
    chain: chainLabel(report.chainId),
    explorer: explorerLabel(report.chainId),
    blueChip: Boolean(report.blueChip),
    blueChipLabel: report.blueChip ? 'VERIFIED BLUE-CHIP ASSET' : '',
    verdict,
    grade: String(report.grade || '?').toUpperCase(),
    score: Number(report.riskScore) || 0,
    buyTax: taxText(simulation.buy && simulation.buy.taxBps),
    sellTax: taxText(simulation.sell && simulation.sell.taxBps),
    transferTax: taxText(simulation.transfer && simulation.transfer.taxBps),
    honeypot: simulation.honeypot === true ? 'YES' : simulation.honeypot === false ? 'NO' : 'UNPROVEN',
    top10: top10Text(report.holders),
    powers: String(centralization.level || 'UNKNOWN'),
    powersScore: Number.isFinite(Number(centralization.score)) ? `${Number(centralization.score)}/100` : '—',
    liquidity: liquidityHealth(report.liquidity),
    maturity: String(maturity.tier || 'UNKNOWN'),
    blockNumber: report.blockNumber ?? '—',
    generatedAt: report.generatedAt || new Date().toISOString(),
    footer: 'Blockchain X-Ray • tungsten-fern-blockchain-xray.static.hf.space'
  };
}

function verdictColor(verdict) {
  if (verdict === 'SAFE') return COLORS.good;
  if (verdict === 'CAUTION') return COLORS.warn;
  if (verdict === 'DANGER') return COLORS.bad;
  return COLORS.neutral;
}

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fillRound(ctx, x, y, width, height, radius, color) {
  ctx.fillStyle = color;
  roundedRect(ctx, x, y, width, height, radius);
  ctx.fill();
}

function fitText(ctx, value, maxWidth) {
  const text = String(value || '');
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(cut + '…').width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return cut + '…';
}

function setFont(ctx, size, weight = '600', mono = false) {
  ctx.font = `${weight} ${size}px ${mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'ui-sans-serif, system-ui, -apple-system, sans-serif'}`;
}

function drawLabel(ctx, label, x, y) {
  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 10, '700');
  ctx.fillText(String(label).toUpperCase(), x, y);
}

function drawValue(ctx, value, x, y, color = COLORS.text) {
  const maxWidth = 224;
  let size = 19;
  setFont(ctx, size, '700');
  while (size > 12 && ctx.measureText(String(value || '')).width > maxWidth) {
    size -= 1;
    setFont(ctx, size, '700');
  }
  ctx.fillStyle = color;
  ctx.fillText(fitText(ctx, value, maxWidth), x, y);
}

function drawDivider(ctx, y) {
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(32, y);
  ctx.lineTo(568, y);
  ctx.stroke();
}

/**
 * Paint the card in CSS pixels. The caller should scale the context for the
 * device pixel ratio before calling; the exported renderer does that for you.
 */
export function drawShareCard(ctx, model, options = {}) {
  const width = options.width || CARD_WIDTH;
  const height = options.height || CARD_HEIGHT;

  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  // Panel
  fillRound(ctx, 24, 20, width - 48, height - 40, 18, COLORS.panel);
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1;
  roundedRect(ctx, 24, 20, width - 48, height - 40, 18);
  ctx.stroke();

  // Top brand row
  ctx.fillStyle = COLORS.accent;
  fillRound(ctx, 44, 44, 4, 20, 2, COLORS.accent);
  ctx.fillStyle = COLORS.text;
  setFont(ctx, 13, '800');
  ctx.fillText('BLOCKCHAIN X-RAY', 58, 60);
  ctx.fillStyle = model.sample ? COLORS.warn : COLORS.muted;
  setFont(ctx, 9, '600');
  ctx.fillText(model.sample ? 'TOKEN RECEIPT · SAMPLE' : 'TOKEN RECEIPT', 58, 74);

  // Chain pill
  setFont(ctx, 10, '800');
  const chainWidth = Math.max(62, ctx.measureText(model.chain).width + 22);
  fillRound(ctx, width - 44 - chainWidth, 44, chainWidth, 24, 12, 'rgba(56, 189, 248, 0.14)');
  ctx.fillStyle = COLORS.accent;
  ctx.fillText(model.chain, width - 44 - chainWidth + 11, 60);

  // Token identity
  const identityY = 126;
  ctx.fillStyle = COLORS.text;
  setFont(ctx, 27, '800');
  const nameWidth = ctx.measureText(model.name).width;
  const fittedName = fitText(ctx, model.name, width - 150);
  ctx.fillText(fittedName, 44, identityY);
  if (fittedName === model.name && nameWidth < width - 240) {
    ctx.fillStyle = COLORS.muted;
    setFont(ctx, 17, '600');
    ctx.fillText(model.symbol, 44 + nameWidth + 10, identityY);
  } else {
    ctx.fillStyle = COLORS.muted;
    setFont(ctx, 15, '600');
    ctx.fillText(model.symbol, 44, identityY + 24);
  }

  let identityBottom = identityY + 26;
  if (model.blueChip) {
    setFont(ctx, 9, '800');
    const badgeWidth = ctx.measureText(model.blueChipLabel).width + 22;
    fillRound(ctx, 44, identityBottom + 2, badgeWidth, 21, 10, 'rgba(52, 211, 153, 0.14)');
    ctx.fillStyle = COLORS.good;
    ctx.fillText(model.blueChipLabel, 55, identityBottom + 16);
    identityBottom += 27;
  }

  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 12, '500', true);
  ctx.fillText(model.shortAddress, 44, identityBottom + 22);

  drawDivider(ctx, 206);

  // Verdict block
  const verdict = model.verdict;
  const color = verdictColor(verdict);
  ctx.fillStyle = color;
  setFont(ctx, 44, '900');
  ctx.fillText(fitText(ctx, verdict, 340), 44, 268);

  // Grade badge
  fillRound(ctx, width - 124, 229, 80, 80, 18, 'rgba(255, 255, 255, 0.05)');
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  roundedRect(ctx, width - 124, 229, 80, 80, 18);
  ctx.stroke();
  ctx.fillStyle = color;
  setFont(ctx, 36, '900');
  const gradeWidth = ctx.measureText(model.grade).width;
  ctx.fillText(model.grade, width - 124 + (80 - gradeWidth) / 2, 280);
  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 8, '700');
  const gradeLabelWidth = ctx.measureText('GRADE').width;
  ctx.fillText('GRADE', width - 124 + (80 - gradeLabelWidth) / 2, 297);

  ctx.fillStyle = COLORS.text;
  setFont(ctx, 16, '700');
  ctx.fillText(`${model.score}/100 risk score`, 44, 300);
  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 10, '600');
  ctx.fillText('RISK SCORE · TRADING & RUG SAFETY', 44, 316);

  drawDivider(ctx, 340);

  // Metrics grid, 2 x 4
  const metrics = [
    ['BUY TAX', model.buyTax],
    ['SELL TAX', model.sellTax],
    ['TRANSFER TAX', model.transferTax],
    ['HONEYPOT', model.honeypot],
    ['TOP 10 HOLDERS', model.top10],
    ['CONTRACT POWERS', `${model.powers} · ${model.powersScore}`],
    ['LIQUIDITY', model.liquidity],
    ['MATURITY', model.maturity]
  ];
  const columns = [44, 312];
  const rowTop = 364;
  const rowHeight = 78;
  metrics.forEach((metric, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = columns[column];
    const y = rowTop + row * rowHeight;
    drawLabel(ctx, metric[0], x, y);
    const valueColor = metric[0] === 'HONEYPOT' && model.honeypot === 'YES'
      ? COLORS.bad
      : metric[0] === 'HONEYPOT' && model.honeypot === 'NO'
        ? COLORS.good
        : COLORS.text;
    drawValue(ctx, metric[1], x, y + 25, valueColor);
    if (column === 0) {
      ctx.strokeStyle = 'rgba(38, 55, 79, 0.55)';
      ctx.beginPath();
      ctx.moveTo(292, y - 14);
      ctx.lineTo(292, y + 58);
      ctx.stroke();
    }
  });

  drawDivider(ctx, 678);

  // Footer
  ctx.fillStyle = COLORS.text;
  setFont(ctx, 10, '700');
  ctx.fillText(fitText(ctx, model.footer, width - 88), 44, 704);
  ctx.fillStyle = COLORS.muted;
  setFont(ctx, 8, '500');
  const stamp = new Date(model.generatedAt);
  const dateText = Number.isNaN(stamp.getTime()) ? '' : stamp.toISOString().slice(0, 10);
  ctx.fillText(fitText(ctx, `Automated on-chain evidence, not financial advice. Block ${model.blockNumber}${dateText ? ' · ' + dateText : ''}`, width - 88), 44, 720);

  return { width, height };
}

export const SHARE_CARD_SIZE = { width: CARD_WIDTH, height: CARD_HEIGHT };

/** Render at 2x by default so the PNG stays sharp on retina and X. */
export function renderShareCardCanvas(report, options = {}) {
  const scale = Number(options.scale) > 0 ? Number(options.scale) : 2;
  const canvas = options.canvas || document.createElement('canvas');
  canvas.width = CARD_WIDTH * scale;
  canvas.height = CARD_HEIGHT * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser could not create a canvas context.');
  if (typeof ctx.scale === 'function') ctx.scale(scale, scale);
  drawShareCard(ctx, buildShareCardModel(report), { width: CARD_WIDTH, height: CARD_HEIGHT });
  return canvas;
}

export function shareCardFilename(report) {
  const symbol = String(report?.token?.symbol || 'token').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  const suffix = String(report?.token?.address || '').slice(2, 8) || 'scan';
  return `blockchain-xray-${symbol || 'token'}-${suffix}.png`;
}

export function canCopyImage() {
  try {
    return typeof ClipboardItem !== 'undefined'
      && Boolean(navigator.clipboard && typeof navigator.clipboard.write === 'function');
  } catch {
    return false;
  }
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== 'function') {
      reject(new Error('This browser cannot export the card as a PNG.'));
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The PNG export returned no data.'));
    }, 'image/png');
  });
}

export async function downloadShareCard(report) {
  const canvas = renderShareCardCanvas(report);
  const blob = await canvasToBlob(canvas);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = shareCardFilename(report);
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { filename: link.download, bytes: blob.size };
}

export async function copyShareCard(report) {
  if (!canCopyImage()) throw new Error('Copy image is not supported in this browser. Use Download Card.');
  const canvas = renderShareCardCanvas(report);
  const blob = await canvasToBlob(canvas);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  return { bytes: blob.size };
}
