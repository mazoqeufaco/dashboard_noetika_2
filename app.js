import { initEntrada } from './entrada.js';

const IMG_SRC = 'public/triangulo2.png';
const CSV_ZSCORES = 'data/Matriz de Decisão - Zscores dash covs(1).csv';
const CSV_NOMES   = 'data/Matriz de Decisão - só nomes e coordenadas.csv';

// -------- CSV util --------
function parseCSV(text){
  // Se houver ';' no arquivo (padrão BR/Excel), usa ';' como separador;
  // caso contrário, usa ','
  let sep = (text.indexOf(';') > -1) ? ';' : ',';
  const lines = text.replace(/\r/g,'').split('\n').filter(l=>l.trim().length>0);
  if(!lines.length) return {header:[], rows:[]};
  const header = lines[0].split(sep).map(h=>h.trim());
  const rows = [];
  for(let i=1;i<lines.length;i++){
    const cols = lines[i].split(sep);
    const o = {}; header.forEach((h,j)=>o[h]=(cols[j]??'').trim());
    rows.push(o);
  }
  return {header, rows};
}
const coerceNum = s => {
  if (s === null || s === undefined || s === '') return 0;
  const cleaned = String(s).replace(/"/g, '').replace(/,/g, '.');
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
};

async function loadCSVs(){
  const [zs, nm] = await Promise.allSettled([
    fetch(CSV_ZSCORES, {cache:'no-store'}).then(r=>r.text()),
    fetch(CSV_NOMES,   {cache:'no-store'}).then(r=>r.text())
  ]);
  const zText = zs.status==='fulfilled' ? zs.value : '';
  const nText = nm.status==='fulfilled' ? nm.value : '';
  return { z: parseCSV(zText), n: parseCSV(nText) };
}

// -------- helpers de header/coord --------
function headerLike(header, key){
  const norm = s => s.toLowerCase().replace(/\s+/g,'');
  const K = norm(key);
  return header.find(h => norm(h).includes(K));
}

function parseCoord(s){
  if(!s) return null;
  const m = String(s).trim().match(/^([IVXLCDM]+)\s*[\.\-]\s*(\d+)\s*[\.\-]\s*([a-z])$/i);
  if(!m) return null;
  return { pri:m[1].toUpperCase(), sec:parseInt(m[2],10), ter:m[3].toLowerCase() };
}
function romanToInt(r){
  const map={I:1,V:5,X:10,L:50,C:100,D:500,M:1000}; let n=0, prev=0;
  for(const ch of r.split('').reverse()){ const v=map[ch]||0; if(v<prev) n-=v; else n+=v, prev=v; }
  return n;
}

// -------- ranking bruto --------
function computeRanking(zData, {r,g,b}){
  const {header, rows} = zData;
  const ZC = headerLike(header,'zcusto');
  const ZQ = headerLike(header,'zqual');
  const ZP = headerLike(header,'zprazo');
  const sC = headerLike(header,'s_zcusto') || headerLike(header,'szcusto');
  const sQ = headerLike(header,'s_zqual')  || headerLike(header,'szqual');
  const sP = headerLike(header,'s_zprazo') || headerLike(header,'szprazo');
  
  if(!ZC||!ZQ||!ZP) throw new Error('CSV de Zscores deve ter ZCusto, ZQualidade e ZPrazo.');
  
  // Verifica se temos as 9 colunas (3 Z + 3 s + 3 covariâncias)
  const covCols = header.slice(-3);
  const hasCovariances = covCols.length === 3;
  const hasErrors = sC && sQ && sP;

  const results = rows.map((row, i)=>{
    const zc=coerceNum(row[ZC]), zq=coerceNum(row[ZQ]), zp=coerceNum(row[ZP]);
    
    // r, g, b já estão entre 0 e 1 (não percentual)
    // Zranking = (-r*zc) + (g*zq) + (-b*zp)
    const Zranking = ( (-r*zc) + (g*zq) + (-b*zp) )/3;
    
    let s_Zrank = 0;
    
    if(hasErrors){
      const sc=coerceNum(row[sC] || 0);
      const sq=coerceNum(row[sQ] || 0);
      const sp=coerceNum(row[sP] || 0);
      
      if(hasCovariances){
        // Fórmula COMPLETA com covariâncias conforme especificação
        // s0 = sqrt(r²sC² + g²sQ² + b²sP²)
        // s_Zrank = (1/3)*sqrt( s0² - 2*( r*g*cov(C,Q)² + r*b*cov(C,P)² - g*b*cov(Q,P)² ) )
        const cov_CQ = coerceNum(row[covCols[0]] || 0); // cov(ZCusto, ZQual)
        const cov_CP = coerceNum(row[covCols[1]] || 0); // cov(ZCusto, ZPrazo)
        const cov_QP = coerceNum(row[covCols[2]] || 0); // cov(ZQual, ZPrazo)
        
        const s0_squared = (r*sc)**2 + (g*sq)**2 + (b*sp)**2;
        const s0 = Math.sqrt(s0_squared);
        
        const correction = 2 * (
          r*g * cov_CQ**2 - 
          r*b * cov_CP**2 + 
          g*b * cov_QP**2
        );
        
        s_Zrank = (1/3) * Math.sqrt(Math.abs(s0_squared - correction));
      } else {
        // Fórmula SIMPLES sem covariâncias
        // s0 = sqrt(r²sC² + g²sQ² + b²sP²)
        const s0 = Math.sqrt(
          (r*sc)**2 + 
          (g*sq)**2 + 
          (b*sp)**2
        );
        s_Zrank = s0/3; // Sem covariâncias, s_Zrank = s0
      }
    }
    
    return { idx:i, id:(i+1), Zranking, s_Zrank };
  });

  // Reescalonamento para nota 0-10 (zero corresponde ao menor Zranking, 10 ao maior)
  const zValues = results.map(r => r.Zranking);
  const minZ = Math.min(...zValues);
  const maxZ = Math.max(...zValues);
  const range = maxZ - minZ;
  
  // Calcula número de casas decimais baseado no menor erro (2 algarismos significativos)
  function significativeDecimalPlaces(n){
    if(n === 0) return 2;
    const absN = Math.abs(n);
    
    // Converte para notação científica para identificar posição do primeiro dígito
    const exp = Math.floor(Math.log10(absN));
    
    // Número de casas decimais para números < 1 é |expoente|, para >= 1 é 2
    if(exp < 0){
      // Para 0.01 (exp=-2), precisamos de 2 casas
      // Para 0.001 (exp=-3), precisamos de 3 casas
      return Math.abs(exp);
    } else {
      // Para números >= 1, sempre 2 casas
      return 2;
    }
  }
  
  const sZValues = results.map(r => r.s_Zrank).filter(e => e > 0);
  // Se não houver erros, usa 2 casas decimais padrão
  const numDecimals = sZValues.length > 0 
    ? significativeDecimalPlaces(Math.min(...sZValues))
    : 2;
  
  const processed = results.map(r => {
    // Mapeia de [minZ, maxZ] para [0, 10] - zero corresponde ao menor Zranking, 10 ao maior
    const nota = range > 0 ? ((r.Zranking - minZ) / range) * 10 : 5;
    // Reescalona margem de erro proporcionalmente (mantém a mesma proporção)
    const margemErroReescalada = range > 0 ? (r.s_Zrank / range) * 10 : 0;
    const multiplier = Math.pow(10, numDecimals);
    return { 
      ...r, 
      nota: Math.round(nota * multiplier) / multiplier,
      margemErro: Math.round(margemErroReescalada * multiplier) / multiplier
    };
  });
  
  // Retorna os resultados junto com o número de casas decimais
  return { items: processed, decimals: numDecimals };
}

// -------- enriquece com nomes/coords --------
function enrichWithNames(rows, namesParsed){
  const nameCol  = headerLike(namesParsed.header, 'nome') || namesParsed.header[0];
  const coordCol = headerLike(namesParsed.header, 'coordenadas') || headerLike(namesParsed.header,'coord');
  return rows.map(r=>{
    const nome = namesParsed.rows[r.idx]?.[nameCol] ?? `Sol ${r.id}`;
    const coordStr = namesParsed.rows[r.idx]?.[coordCol] ?? '';
    const coord = parseCoord(coordStr);
    return { ...r, nome, coordStr, coord };
  });
}

// -------- Clustering GMM simplificado --------
function gmmCluster(items, maxComponents = 8){
  if(items.length <= 1) return items.map((item, i) => ({...item, cluster: 1}));
  if(items.length <= 3) return items.map((item, i) => ({...item, cluster: i+1}));
  
  const x = items.map(item => item.nota);
  const n = x.length;
  
  // Encontra número ótimo de clusters usando método do joelho em distâncias
  function findOptimalK(data, maxK){
    if(data.length <= maxK) return Math.min(3, data.length);
    
    const sorted = [...data].sort((a,b) => a - b);
    const bics = [];
    
    // Testa de 1 até maxK clusters
    for(let k = 1; k <= Math.min(maxK, n-1); k++){
      // K-means simples para inicialização
      const centroids = kmeansInit(sorted, k);
      const labels = assignClusters(sorted, centroids);
      const bic = calculateBIC(sorted, labels, k);
      bics.push(bic);
    }
    
    // Encontra o mínimo de BIC
    let optimalK = 1;
    let minBIC = bics[0];
    for(let i = 1; i < bics.length; i++){
      if(bics[i] < minBIC){
        minBIC = bics[i];
        optimalK = i + 1;
      }
    }
    
    return optimalK;
  }
  
  function kmeansInit(data, k){
    const min = Math.min(...data);
    const max = Math.max(...data);
    const centroids = [];
    for(let i = 0; i < k; i++){
      centroids.push(min + (max - min) * (i + 0.5) / k);
    }
    return centroids;
  }
  
  function assignClusters(data, centroids){
    return data.map(x => {
      let minDist = Infinity;
      let cluster = 0;
      centroids.forEach((c, i) => {
        const dist = Math.abs(x - c);
        if(dist < minDist){
          minDist = dist;
          cluster = i;
        }
      });
      return cluster;
    });
  }
  
  function calculateBIC(data, labels, k){
    const n = data.length;
    if(k === 1){
      const mean = data.reduce((a,b) => a+b, 0) / n;
      const variance = data.reduce((sum, x) => sum + (x - mean)**2, 0) / n;
      const logLikelihood = -n * 0.5 * Math.log(2 * Math.PI * variance) - n / 2;
      return -2 * logLikelihood + k * Math.log(n);
    }
    
    const clusters = {};
    labels.forEach((label, i) => {
      if(!clusters[label]) clusters[label] = [];
      clusters[label].push(data[i]);
    });
    
    let logLikelihood = 0;
    Object.values(clusters).forEach(cluster => {
      if(cluster.length === 0) return;
      const mean = cluster.reduce((a,b) => a+b, 0) / cluster.length;
      const variance = cluster.reduce((sum, x) => sum + (x - mean)**2, 0) / cluster.length || 0.001;
      logLikelihood -= cluster.length * 0.5 * Math.log(2 * Math.PI * variance);
      logLikelihood -= cluster.reduce((sum, x) => sum + (x - mean)**2, 0) / (2 * variance);
    });
    
    return -2 * logLikelihood + k * Math.log(n);
  }
  
  // Executa clustering
  const optimalK = findOptimalK(x, maxComponents);
  const centroids = kmeansInit(x, optimalK);
  
  // Atribui clusters usando distância
  const sorted = [...items].sort((a,b) => b.nota - a.nota);
  const sortedX = sorted.map(item => item.nota);
  const labels = assignClusters(sortedX, centroids);
  
  // Mapeia labels sequencialmente (0-based para 1-based)
  const uniqueLabels = [...new Set(labels)].sort((a,b) => {
    const meanA = sortedX.filter((_, i) => labels[i] === a).reduce((s,x) => s+x, 0) / labels.filter(l => l === a).length;
    const meanB = sortedX.filter((_, i) => labels[i] === b).reduce((s,x) => s+x, 0) / labels.filter(l => l === b).length;
    return meanB - meanA; // maior média = melhor cluster
  });
  
  const labelMap = {};
  uniqueLabels.forEach((oldLabel, i) => {
    labelMap[oldLabel] = i + 1;
  });
  
  return sorted.map((item, i) => ({
    ...item,
    cluster: labelMap[labels[i]]
  }));
}

function smartCluster(items){
  return gmmCluster(items, 8);
}

// -------- Nomes dos clusters --------
function getClusterName(clusterId, totalClusters){
  const names = ['Ouro', 'Prata', 'Bronze', 'Ferro', 'Barro', 'Lama', 'Esterco', 'Nem Olhe'];
  if(clusterId <= names.length) return names[clusterId - 1];
  return `Cluster ${clusterId}`;
}

// -------- PÓDIO por cluster --------
function renderPodiumClusters(items, decimals){
  const host = document.getElementById('podium');
  if(!host) return;

  // Aplica clustering inteligente
  const clustered = smartCluster(items);
  
  // Agrupa por cluster
  const clusters = new Map();
  for(const item of clustered){
    const cid = item.cluster;
    if(!clusters.has(cid)) clusters.set(cid, { maxNota: -Infinity, items: [] });
    const c = clusters.get(cid);
    c.items.push(item);
    if(item.nota > c.maxNota) c.maxNota = item.nota;
  }
  
  // Ordena clusters pela melhor nota
  const ordered = [...clusters.entries()].sort((a,b)=> b[1].maxNota - a[1].maxNota);
  const totalClusters = ordered.length;
  // Mostra apenas os 3 primeiros clusters no pódio
  const displayClusters = ordered.slice(0,3);

  const medals = ['🥇','🥈','🥉','🏅','🏅','🏅','🏅','🏅'];
  const classes = ['medal-1','medal-2','medal-3','medal-4','medal-5','medal-6','medal-7','medal-8'];

  const cards = displayClusters.map(([cid, group], i)=>{
    // ordena soluções internas por nota desc (maiores em cima)
    group.items.sort((a,b)=> b.nota - a.nota);
    // lista de links (nome + coord) - mostra todos os itens do cluster
    const topItems = group.items;
    const links = topItems.map(it=>{
      const label = `${it.nome} (${it.coordStr || ''})`;
      const href  = `detalhe.html?sol=${encodeURIComponent(it.nome)}`;
      return `<a class="podium-link" href="${href}" target="_blank" rel="noopener">${label}</a>`;
    }).join('');
    const best = group.items[0];
    const scoreLine = best ? `<div class="podium-score">melhor nota relativa: ${best.nota.toFixed(decimals)} • margem de erro: ${best.margemErro.toFixed(decimals)}</div>` : '';
    const clusterName = getClusterName(cid, totalClusters);
    return `
      <div class="podium-card">
        <div class="podium-medal ${classes[i]}">${medals[i]} ${clusterName}</div>
        ${links}
        ${scoreLine}
      </div>`;
  }).join('');

  host.innerHTML = cards || '<em>Sem dados.</em>';
}

// -------- Tabela (ranking completo) --------
function renderTable(items, decimals, priorities){
  const host = document.getElementById('table');
  if(!items?.length){ host.innerHTML = '<em>Nenhum resultado.</em>'; return; }
  
  // Aplica clustering e ordena por nota
  const clustered = smartCluster(items);
  const sorted = clustered.sort((a,b) => b.nota - a.nota);
  
  const head = `<thead><tr><th>#</th><th>Cluster</th><th>Nome</th><th class="num">Nota Relativa</th><th class="num">Margem de Erro</th></tr></thead>`;
  const body = sorted.map((r,i)=>{
    const href = `detalhe.html?sol=${encodeURIComponent(r.nome)}`;
    const clusterName = getClusterName(r.cluster, Math.max(...clustered.map(x => x.cluster)));
    return `<tr>
      <td>${i+1}</td>
      <td><span class="cluster-badge cluster-${r.cluster}">${clusterName}</span></td>
      <td><a href="${href}" target="_blank" rel="noopener">${r.nome} ${r.coordStr?`(${r.coordStr})`:''}</a></td>
      <td class="num">${r.nota.toFixed(decimals)}</td>
      <td class="num">${r.margemErro.toFixed(decimals)}</td>
    </tr>`;
  }).join('');
  host.innerHTML = `<table class="table">${head}<tbody>${body}</tbody></table>`;
  
  // Renderiza gráfico de clusters
  renderClusterPlot(clustered, decimals, priorities);
}

// -------- Gráfico de clusters 1D --------
function renderClusterPlot(items, decimals, priorities){
  const host = document.getElementById('clusterPlot');
  if(!host || !items?.length) return;
  
  const canvas = document.createElement('canvas');
  canvas.width = 1000;
  canvas.height = 380;
  canvas.style.width = '100%';
  canvas.style.maxWidth = '1000px';
  canvas.style.height = 'auto';
  canvas.style.background = '#0e0e0e';
  canvas.style.border = '1px solid #222';
  canvas.style.borderRadius = '12px';
  canvas.style.marginTop = '16px';
  
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  const padding = { top: 90, right: 40, bottom: 55, left: 70 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  
  // Extrai dados
  // Ordena por nota (maior para menor) para classificação
  const sorted = [...items].sort((a,b) => b.nota - a.nota);
  const y = sorted.map(item => item.nota); // Nota no eixo Y
  const x = sorted.map((item, idx) => idx + 1); // Classificação (1º, 2º, 3º...) no eixo X
  const clusters = sorted.map(item => item.cluster);
  const minY = 0; // Escala fixa de 0 a 10
  const maxY = 10;
  const rangeY = 10;
  const maxX = sorted.length;
  
  // Cores para clusters
  const colors = [
    '#ffd700', '#c0c0c0', '#cd7f32', '#708090', 
    '#8b4513', '#696969', '#4a4a4a', '#1c1c1c'
  ];
  
  // Limpa canvas
  ctx.fillStyle = '#0e0e0e';
  ctx.fillRect(0, 0, width, height);
  
  // Título (duas linhas acima do gráfico)
  ctx.fillStyle = '#cfcfcf';
  ctx.font = 'bold 16px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Nota Relativa x Classificação', width / 2, 22);
  
  // Subtítulo com prioridades
  if(priorities){
    const rPct = (priorities.r * 100).toFixed(1);
    const gPct = (priorities.g * 100).toFixed(1);
    const bPct = (priorities.b * 100).toFixed(1);
    ctx.fillStyle = '#b8b8b8';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(`com prioridades em: ${rPct}% Custo, ${gPct}% Qualidade e ${bPct}% Prazo`, width / 2, 42);
  }
  
  // Função para obter marcador baseado no cluster (define antes de usar)
  const maxCluster = Math.max(...clusters);
  function drawMarker(ctx, x, y, clusterId, color){
    const name = getClusterName(clusterId, maxCluster);
    
    if(name === 'Ferro' || name === 'Barro'){
      // Quadrado
      ctx.fillStyle = color;
      ctx.fillRect(x - 5, y - 5, 10, 10);
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 0.5;
      ctx.strokeRect(x - 5, y - 5, 10, 10);
    } else if(name === 'Lama' || name === 'Esterco' || name === 'Nem Olhe'){
      // X
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - 6, y - 6);
      ctx.lineTo(x + 6, y + 6);
      ctx.moveTo(x + 6, y - 6);
      ctx.lineTo(x - 6, y + 6);
      ctx.stroke();
    } else {
      // Círculo (Ouro, Prata, Bronze)
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 0.5;
      ctx.stroke();
    }
  }
  
  // Legenda (desenha antes do grid para criar espaçamento)
  const uniqueClusters = [...new Set(clusters)].sort((a,b) => a - b); // Ordem crescente (1,2,3...)
  ctx.globalAlpha = 1;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'left';
  
  let legendX = padding.left;
  let legendY = 62; // Espaço após subtítulo (42 + 20)
  let maxLegendY = legendY; // Rastreia altura máxima da legenda
  
  uniqueClusters.forEach(clusterId => {
    const color = clusterId <= colors.length ? colors[clusterId - 1] : '#888';
    const name = getClusterName(clusterId, maxCluster);
    
    // Desenha marcador na legenda
    drawMarker(ctx, legendX + 5, legendY, clusterId, color);
    
    ctx.fillStyle = '#eaeaea';
    ctx.fillText(name, legendX + 14, legendY + 4);
    legendX += 85;
    if(legendX > width - 100){
      legendX = padding.left;
      legendY += 20;
    }
    maxLegendY = Math.max(maxLegendY, legendY + 12); // Altura da linha de legenda
  });
  
  // Ajusta padding.top para deixar espaço entre legenda e gráfico
  const legendHeight = maxLegendY - 62; // Altura da legenda desde a primeira linha
  const spaceAfterLegend = 15; // Espaço extra após legenda
  const adjustedPaddingTop = maxLegendY + spaceAfterLegend;
  const adjustedPlotHeight = height - adjustedPaddingTop - padding.bottom;
  
  // Grid horizontal (para Nota Relativa)
  ctx.strokeStyle = '#2a2a2a';
  ctx.lineWidth = 1;
  for(let i = 0; i <= 10; i++){
    const yPos = adjustedPaddingTop + adjustedPlotHeight - (adjustedPlotHeight * i / 10);
    ctx.beginPath();
    ctx.moveTo(padding.left, yPos);
    ctx.lineTo(padding.left + plotWidth, yPos);
    ctx.stroke();
  }
  
  // Grid vertical (para Classificação)
  const numTicks = Math.min(20, maxX);
  for(let i = 0; i <= numTicks; i++){
    const xPos = padding.left + (plotWidth * i / numTicks);
    ctx.beginPath();
    ctx.moveTo(xPos, adjustedPaddingTop);
    ctx.lineTo(xPos, adjustedPaddingTop + adjustedPlotHeight);
    ctx.stroke();
  }
  
  // Eixo Y (Nota Relativa) - lado esquerdo (escala fixa 0 a 10)
  ctx.fillStyle = '#b8b8b8';
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'right';
  for(let i = 0; i <= 10; i++){
    const yPos = adjustedPaddingTop + adjustedPlotHeight - (adjustedPlotHeight * i / 10);
    const value = i; // 0, 1, 2, ..., 10
    ctx.fillText(value.toFixed(decimals), padding.left - 12, yPos + 5);
  }
  
  // Label eixo Y (maior fonte)
  ctx.fillStyle = '#eaeaea';
  ctx.font = 'bold 14px system-ui, sans-serif';
  ctx.save();
  ctx.translate(18, (adjustedPaddingTop + adjustedPlotHeight / 2));
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText('Nota Relativa', 0, 0);
  ctx.restore();
  
  // Eixo X (Classificação) - parte inferior
  ctx.fillStyle = '#b8b8b8';
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  const tickStep = Math.max(1, Math.floor(maxX / 20));
  for(let i = 0; i <= maxX; i += tickStep){
    const xPos = padding.left + ((i / maxX) * plotWidth);
    ctx.fillText(i.toString(), xPos, height - 20);
  }
  
  // Label eixo X (maior fonte, mais abaixo)
  ctx.fillStyle = '#eaeaea';
  ctx.font = 'bold 14px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Classificação', width / 2, height - 8);
  
  // Plota pontos
  
  sorted.forEach((item, i) => {
    const clusterId = item.cluster;
    const xValue = i + 1; // Classificação (1, 2, 3...)
    const yValue = item.nota; // Nota Relativa
    const xPos = padding.left + ((xValue / maxX) * plotWidth);
    const yPos = adjustedPaddingTop + adjustedPlotHeight - ((yValue / rangeY) * adjustedPlotHeight); // yValue já está em escala 0-10
    
    // Cor do cluster
    const color = clusterId <= colors.length ? colors[clusterId - 1] : '#888';
    
    // Desenha barras de erro verticais (baseadas em margemErro)
    const error = item.margemErro || 0;
    if(error > 0){
      const errorHeight = (error / 10) * adjustedPlotHeight; // erro também está em escala 0-10
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.6;
      // Linha vertical principal
      ctx.beginPath();
      ctx.moveTo(xPos, yPos - errorHeight);
      ctx.lineTo(xPos, yPos + errorHeight);
      ctx.stroke();
      // Marcadores nas extremidades
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xPos - 3, yPos - errorHeight);
      ctx.lineTo(xPos + 3, yPos - errorHeight);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(xPos - 3, yPos + errorHeight);
      ctx.lineTo(xPos + 3, yPos + errorHeight);
      ctx.stroke();
    }
    
    // Desenha marcador baseado no tipo de cluster
    ctx.globalAlpha = 0.9;
    drawMarker(ctx, xPos, yPos, clusterId, color);
  });
  
  // Limpa host e adiciona canvas
  host.innerHTML = '';
  host.appendChild(canvas);
}

// -------- Árvore --------
function compareCoords(a,b){
  if(a.pri!==b.pri) return romanToInt(a.pri)-romanToInt(b.pri);
  if(a.sec!==b.sec) return a.sec-b.sec;
  return a.ter.localeCompare(b.ter);
}
function buildTree(items){
  // items já possuem coord
  const tree = new Map(); // pri -> Map(sec -> [leaves])
  for(const it of items){
    if(!it.coord) continue;
    const p = it.coord.pri, s = it.coord.sec;
    if(!tree.has(p)) tree.set(p, new Map());
    const sec = tree.get(p);
    if(!sec.has(s)) sec.set(s, []);
    sec.get(s).push(it);
  }
  // ordena internamente
  for(const [,sec] of tree){
    for(const [s,arr] of sec){
      arr.sort((a,b)=> compareCoords(a.coord,b.coord) || (b.Zranking - a.Zranking));
      sec.set(s, arr);
    }
  }
  return tree;
}
function renderTree(tree, decimals){
  const host = document.getElementById('tree');
  if(!host){ return; }
  if(!tree || tree.size===0){ host.innerHTML='<em>Nenhuma solução mapeada.</em>'; return; }

  const primKeys = [...tree.keys()].sort((a,b)=> romanToInt(a)-romanToInt(b));
  const html = primKeys.map(pri => {
    const secs = tree.get(pri);
    const secKeys = [...secs.keys()].sort((a,b)=> a-b);
    const secHtml = secKeys.map(sec => {
      const leaves = secs.get(sec);
      const leafHtml = leaves.map(l => {
        const href = `detalhe.html?sol=${encodeURIComponent(l.nome)}`;
        return `<li><span class="leaf"><a href="${href}" target="_blank" rel="noopener">${l.nome}</a> ${l.coordStr?`(${l.coordStr})`:''}</span> <span class="score">(Z=${l.Zranking.toFixed(decimals)})</span></li>`;
      }).join('');
      return `<li><span class="branch">${pri}.${sec}</span><ul>${leafHtml}</ul></li>`;
    }).join('');
    return `<li><span class="branch">${pri}</span><ul>${secHtml}</ul></li>`;
  }).join('');

  host.innerHTML = `<ul>${html}</ul>`;
}

// -------- toggle helpers --------
function show(el){ el.style.display='block'; }
function hide(el){ el.style.display='none'; }
function toggle(el){ el.style.display = (el.style.display==='none' || !el.style.display) ? 'block' : 'none'; }

// -------- Bootstrap --------
(async () => {
  const entrada = await initEntrada({ imgSrc: IMG_SRC, vertexToChannel: ['B','R','G'] });
  const CSVS = await loadCSVs();

  // Botões de navegação
  const btnRanking = document.getElementById('btnRanking');
  const btnTree = document.getElementById('btnTree');
  const rankingSection = document.getElementById('rankingSection');
  const treeSection = document.getElementById('treeSection');

  entrada.onConfirm(({r,g,b})=>{
    try{
      // ranking
      const rankingResult = computeRanking(CSVS.z, {r,g,b});
      const rows = rankingResult.items;
      const numDecimals = rankingResult.decimals;
      rows.sort((a,b)=> b.Zranking - a.Zranking);

      // enriquece com nomes/coords
      const items = enrichWithNames(rows, CSVS.n);

      // PÓDIO por cluster (tronco primário)
      renderPodiumClusters(items, numDecimals);

      // Ranking completo (mantém oculto até clicar)
      renderTable(items, numDecimals, {r,g,b});

      // Árvore (mantém oculta até clicar)
      const tree = buildTree(items);
      renderTree(tree, numDecimals);

      // listeners (uma vez só)
      if(!btnRanking.dataset.bound){
        btnRanking.addEventListener('click', ()=> toggle(rankingSection));
        btnRanking.dataset.bound = '1';
      }
      if(!btnTree.dataset.bound){
        btnTree.addEventListener('click', ()=> toggle(treeSection));
        btnTree.dataset.bound = '1';
      }

      console.log('(r,g,b) puros ->', r.toFixed(6), g.toFixed(6), b.toFixed(6));
    }catch(err){
      console.error(err); alert(err.message || 'Erro ao processar CSV.');
    }
  });
})();
