import * as THREE from './vendor/three.module.min.js';

const SUIT_PREFIX = ['Man', 'Pin', 'Sou'];
const HONOR_FILES = ['Ton', 'Nan', 'Shaa', 'Pei', 'Haku', 'Hatsu', 'Chun'];

export function tileSvgPath(id) {
  if (id >= 0 && id < 27) {
    return `./img/tiles/${SUIT_PREFIX[Math.floor(id / 9)]}${(id % 9) + 1}.svg`;
  }
  return `./img/tiles/${HONOR_FILES[id - 27] || 'Front'}.svg`;
}

const ATLAS_COLS = 8;
const ATLAS_ROWS = 5;
const CELL_W = 256;
const CELL_H = 256;

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load ' + src));
    img.src = src;
  });
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

async function buildTileAtlas(renderer, faceAspect = 0.85) {
  const maxTex = (renderer.capabilities && renderer.capabilities.maxTextureSize) || 2048;
  const cellW = maxTex >= 4096 ? 512 : CELL_W;
  const cellH = maxTex >= 4096 ? 512 : CELL_H;
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * cellW;
  canvas.height = ATLAS_ROWS * cellH;
  const ctx = canvas.getContext('2d');
  // 透明底墨迹图集：真实受光的 3D 倒角瓷体直接作为牌面顶层，消除“贴纸/贴图”分界线！
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = 'none';

  const imgs = await Promise.all(
    Array.from({ length: 34 }, (_, id) => loadImage(tileSvgPath(id)))
  );

  for (let id = 0; id < 34; id++) {
    const col = id % ATLAS_COLS;
    const row = Math.floor(id / ATLAS_COLS);
    const x = col * cellW;
    const y = row * cellH;

    // 仅绘制透明背景的 SVG 牌字图形，无不透明白底与暗色边框
    const img = imgs[id];
    const svgAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
    const padU = 0.055;
    const padV = 0.050;
    const availW = cellW * (1 - padU * 2);
    const availH = cellH * (1 - padV * 2);
    const targetUvRatio = svgAspect / Math.max(0.4, faceAspect);
    let dw = availW;
    let dh = dw / targetUvRatio;
    if (dh > availH) {
      dh = availH;
      dw = dh * targetUvRatio;
    }
    ctx.drawImage(img, x + (cellW - dw) / 2, y + (cellH - dh) / 2, dw, dh);
  }

  // 与 2D #tileInkVivid 完全一致的像素级提色：先 saturate(2.15) 去灰，再 gamma(1.06, 0.68) 提亮彩色墨迹（保持纯黑=0、纯白=1）
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = imgData.data;
  const s = 2.15;
  const m00 = 0.213 + 0.787 * s, m01 = 0.715 - 0.715 * s, m02 = 0.072 - 0.072 * s;
  const m10 = 0.213 - 0.213 * s, m11 = 0.715 + 0.285 * s, m12 = 0.072 - 0.072 * s;
  const m20 = 0.213 - 0.213 * s, m21 = 0.715 - 0.715 * s, m22 = 0.072 + 0.928 * s;
  const lut = new Uint8Array(256);
  for (let i = 1; i < 256; i++) {
    lut[i] = Math.min(255, Math.round(Math.min(1, 1.06 * Math.pow(i / 255, 0.68)) * 255));
  }
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue;
    const r0 = px[i], g0 = px[i + 1], b0 = px[i + 2];
    const r1 = m00 * r0 + m01 * g0 + m02 * b0;
    const g1 = m10 * r0 + m11 * g0 + m12 * b0;
    const b1 = m20 * r0 + m21 * g0 + m22 * b0;
    px[i] = lut[r1 <= 0 ? 0 : (r1 >= 255 ? 255 : Math.round(r1))];
    px[i + 1] = lut[g1 <= 0 ? 0 : (g1 >= 255 ? 255 : Math.round(g1))];
    px[i + 2] = lut[b1 <= 0 ? 0 : (b1 >= 255 ? 255 : Math.round(b1))];
  }
  ctx.putImageData(imgData, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

// 只为麻将生成一次小型摄影棚反射贴图。无需外部 HDR 或逐帧渲染立方体。
function buildStudioMap(renderer) {
  if (!renderer.extensions.has('EXT_color_buffer_float') &&
      !renderer.extensions.has('EXT_color_buffer_half_float')) return null;
  const width = 256, height = 128;
  const pixels = new Uint16Array(width * height * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let j = 0; j < height; j++) {
    const latitude = Math.PI * ((j + .5) / height - .5);
    const y = Math.sin(latitude), radius = Math.cos(latitude);
    for (let i = 0; i < width; i++) {
      const angle = 2 * Math.PI * ((i + .5) / width - .5);
      const x = radius * Math.cos(angle), z = radius * Math.sin(angle);
      // 左上柔光箱、顶灯、右侧冷色反光板，底部只反射桌布的淡蓝色。
      const key = 4.4 * Math.exp(-18 * (1 + .70*x - .61*y - .37*z));
      const top = 2.6 * Math.exp(-24 * (1 - .96*y + .28*z));
      const side = 3.4 * Math.exp(-28 * (1 - .91*x - .36*y + .20*z));
      const base = .11 + .06*y + top;
      const k = (j * width + i) * 4;
      pixels[k] = half(base + key + .66*side);
      pixels[k+1] = half(base + .98*key + .86*side + .035);
      pixels[k+2] = half(base + .92*key + side + .08);
      pixels[k+3] = half(1);
    }
  }
  const hdr = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  hdr.needsUpdate = true;
  const pmrem = new THREE.PMREMGenerator(renderer);
  try {
    return pmrem.fromEquirectangular(hdr);
  } finally {
    hdr.dispose();
    pmrem.dispose();
  }
}

// 将柔光烘在默认桌布上，其他配色和用户上传的图片仍沿用各自的颜色。
function buildFeltTexture(renderer, img, styleName) {
  const canvas = document.createElement('canvas');
  const w = canvas.width = img.naturalWidth;
  const h = canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (styleName !== 'custom') ctx.filter = 'brightness(1.24) saturate(1.10)';
  ctx.drawImage(img, 0, 0);
  if (styleName === 'indigo') {
    ctx.filter = 'none';
    ctx.translate(0, h * .085);
    ctx.scale(w, h * .8);
    const wash = ctx.createRadialGradient(.47, .49, .04, .5, .5, .65);
    wash.addColorStop(0, 'rgba(181, 207, 241, .63)');
    wash.addColorStop(.43, 'rgba(148, 174, 220, .54)');
    wash.addColorStop(.78, 'rgba(87, 116, 167, .45)');
    wash.addColorStop(1, 'rgba(48, 77, 126, .42)');
    ctx.fillStyle = wash;
    ctx.fillRect(0, -.11, 1, 1.26);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

function buildTileBackTextures() {
  // 蓝釉浅浮雕。同一路径画颜色与高度，避免斜看时高光和花纹错位。
  function surface() {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    return canvas.getContext('2d');
  }
  const c = surface();
  const b = surface();
  const blue = c.createLinearGradient(0, 0, 0, 256);
  blue.addColorStop(0, '#2b76ad');
  blue.addColorStop(.55, '#389ed4');
  blue.addColorStop(1, '#73caed');
  c.fillStyle = blue;
  c.fillRect(0, 0, 256, 256);
  b.fillStyle = '#bbbbbb';
  b.fillRect(0, 0, 256, 256);
  for (const ctx of [c, b]) {
    roundRectPath(ctx, 16, 16, 224, 224, 26);
    ctx.fillStyle = ctx === c ? '#1448792b' : '#777';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = ctx === c ? '#c4f1ff85' : '#ddd';
    ctx.stroke();
  }
  function lotus(ctx, offset, color) {
    ctx.save();
    ctx.translate(128, 126 + offset);
    ctx.fillStyle = color;
    for (const angle of [-1.24, -.62, 0, .62, 1.24]) {
      ctx.save();
      ctx.translate(0, 27);
      ctx.rotate(angle);
      const r = angle ? 89 : 105;
      ctx.beginPath();
      ctx.moveTo(0, -9);
      ctx.quadraticCurveTo(-36, -54, 0, -r);
      ctx.quadraticCurveTo(36, -54, 0, -9);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.moveTo(-73, 37);
    ctx.quadraticCurveTo(0, 65, 73, 37);
    ctx.quadraticCurveTo(0, 99, -73, 37);
    ctx.fill();
    ctx.restore();
  }
  lotus(c, 5, '#92d8ef');
  lotus(c, 0, '#1a608e');
  lotus(b, 0, '#e8e8e8');
  const map = new THREE.CanvasTexture(c.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return { map, bump: new THREE.CanvasTexture(b.canvas) };
}

function buildContactShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  // 共用一次实例绘制，宽而淡的投影外加紧贴牌脚的暗部。
  for (const [pad, blur, alpha] of [[17, 9.6, .48], [20, 2.6, .74]]) {
    ctx.filter = 'blur(' + blur + 'px)';
    ctx.fillStyle = 'rgba(17, 35, 58,' + alpha + ')';
    roundRectPath(ctx, pad, pad, 128 - 2 * pad, 128 - 2 * pad, 9);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// 四条边各存一个邻牌接触距离。只减暗相接的倒角，保留独立牌原有的高光。
function shadeJoints(material) {
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'attribute vec4 aJoint; varying float vJoint;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        vec2 p = (mat3(instanceMatrix) * position).xz;
        vec4 d = vec4(-p.x, p.x, -p.y, p.y) - aJoint;
        vJoint = smoothstep(-0.055, 0.0, max(max(d.x, d.y), max(d.z, d.w)));
      `);
    shader.fragmentShader = 'varying float vJoint;\n' +
      shader.fragmentShader.replace('#include <color_fragment>', `
        #include <color_fragment>
        diffuseColor.rgb *= 1.0 - 0.36 * vJoint;
      `);
    // 用柔和的视角边光模拟白瓷边缘散射，接缝处不加亮，墨迹走独立材质。
    if (!material.map) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
        float edge = 1.0 - saturate(dot(normal, geometryViewDir));
        outgoingLight += vec3(.105, .099, .083) * edge * edge * (1.0 - vJoint);
        // 仅压缩最亮的瓷面反光，给弧形倒角留出亮度余量，同时保持整体洁白通透。
        vec3 peak = max(outgoingLight - .96, vec3(0.0));
        outgoingLight = min(outgoingLight, vec3(.96)) + .04 * (1.0 - exp(-6.0 * peak));
        #include <opaque_fragment>
      `);
    }
  };
}

function updateJoints(items, count, cfg, attr) {
  const a = attr.array;
  a.fill(10, 0, count * 4);
  for (let i = 0; i < count; i++) {
    const t = items[i];
    const sc = t.scale ?? 1;
    const standing = t.rx === 0;
    const side = Math.abs(Math.sin(t.rotY)) > .7;
    const length = (standing ? cfg.tileD : cfg.tileH) * sc;
    const width = cfg.tileW * sc;
    t.hx = (side ? length : width) / 2;
    t.hz = (side ? width : length) / 2;
    t.grounded = Math.abs(t.y - (standing ? cfg.tileH : cfg.tileD) * sc / 2) < .015;
    if (!t.grounded) continue;
    for (let j = 0; j < i; j++) {
      const other = items[j];
      const dx = other.x - t.x, dz = other.z - t.z;
      if (!other.grounded || Math.abs(dx) > 1.8 || Math.abs(dz) > 1.8) continue;
      const gapX = Math.abs(dx) - t.hx - other.hx;
      const gapZ = Math.abs(dz) - t.hz - other.hz;
      if (Math.abs(gapX) < .065 && gapZ < -.24) {
        a[i * 4 + (dx > 0 ? 1 : 0)] = t.hx;
        a[j * 4 + (dx > 0 ? 0 : 1)] = other.hx;
      } else if (Math.abs(gapZ) < .065 && gapX < -.24) {
        a[i * 4 + (dz > 0 ? 3 : 2)] = t.hz;
        a[j * 4 + (dz > 0 ? 2 : 3)] = other.hz;
      }
    }
  }
  attr.needsUpdate = true;
}

// 雀魂风格四分区恒亮金属中控表盘（1024px 复用画布 + 明亮背光液晶屏 + 大号高对比数字 + 分差绿/红着色）
function drawConsoleCanvas(canvas, info = {}) {
  const size = canvas.width;
  const ctx = canvas.getContext('2d');

  // 透明外角，避免矩形顶面四角露出黑色像素尖角
  ctx.clearRect(0, 0, size, size);
  // 外框金属底槽（沟槽底色）
  const baseBg = ctx.createLinearGradient(0, 0, size, size);
  baseBg.addColorStop(0, '#1e2633');
  baseBg.addColorStop(1, '#121822');
  ctx.fillStyle = baseBg;
  roundRectPath(ctx, 0, 0, size, size, 62);
  ctx.fill();

  ctx.strokeStyle = 'rgba(224, 198, 146, 0.72)';
  ctx.lineWidth = 10;
  roundRectPath(ctx, 5, 5, size - 10, size - 10, 56);
  ctx.stroke();

  const M = 18;
  const B = 222;
  const gap = 8; // 两侧各留 8px -> 16px 清晰凹槽分隔

  // 四个彼此独立、绝不连通的风车分区面板（恒亮不闪烁）
  const panels = [
    { x: M, y: size - B + gap, w: size - B - gap - M, h: B - gap - M },         // 0: 自己（底 + 左下角）
    { x: size - B + gap, y: B + gap, w: B - gap - M, h: size - B - gap - M },  // 1: 下家（右 + 右下角）
    { x: B + gap, y: M, w: size - B - gap - M, h: B - gap - M },               // 2: 对家（顶 + 右上角）
    { x: M, y: M, w: B - gap - M, h: size - B - gap - M },                     // 3: 上家（左 + 左上角）
  ];

  const scores = info.scores || ['0', '0', '0', '0'];
  const rawScores = Array.isArray(info.rawScores) ? info.rawScores : null;
  const diffMode = !!info.diffMode;
  const myRaw = rawScores ? (Number(rawScores[0]) || 0) : 0;
  const winds = info.winds || ['东', '南', '西', '北'];
  const dealerSeat = Number.isInteger(info.dealerRelSeat) ? info.dealerRelSeat : 0;
  const activeSeat = info.activeSeat ?? -1;

  panels.forEach((p) => {
    const pg = ctx.createLinearGradient(p.x, p.y, p.x, p.y + p.h);
    pg.addColorStop(0, '#54637a');
    pg.addColorStop(1, '#3f4c61');
    ctx.fillStyle = pg;
    roundRectPath(ctx, p.x, p.y, p.w, p.h, 24);
    ctx.fill();

    ctx.strokeStyle = 'rgba(218, 236, 255, 0.56)';
    ctx.lineWidth = 4;
    roundRectPath(ctx, p.x + 2, p.y + 2, p.w - 4, p.h - 4, 22);
    ctx.stroke();
  });

  // 显式加深 16px 分区暗沟线（确保四角和各家分数彻底切开）
  ctx.fillStyle = '#0e141e';
  ctx.fillRect(size - B - gap, size - B - gap, gap * 2, B + gap - M);
  ctx.fillRect(size - B - gap, B - gap, B + gap - M, gap * 2);
  ctx.fillRect(B - gap, M, gap * 2, B + gap - M);
  ctx.fillRect(M, size - B - gap, B + gap - M, gap * 2);

  // 各家门前位置（风位、大号分数框、门前高亮长灯）
  const seatLayouts = [
    { rot: 0, wx: 116, wy: size - 116, sx: size / 2, sy: size - 134, lx: size / 2, ly: size - 38 },
    { rot: -Math.PI / 2, wx: size - 116, wy: size - 116, sx: size - 134, sy: size / 2, lx: size - 38, ly: size / 2 },
    { rot: Math.PI, wx: size - 116, wy: 116, sx: size / 2, sy: 134, lx: size / 2, ly: 38 },
    { rot: Math.PI / 2, wx: 116, wy: 116, sx: 134, sy: size / 2, lx: 38, ly: size / 2 },
  ];

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  seatLayouts.forEach((sl, idx) => {
    const isDealer = idx === dealerSeat;
    const isAct = idx === activeSeat;

    // 1) 门前高亮回合长灯（面板恒亮，仅灯条指示当前回合玩家）
    ctx.save();
    ctx.translate(sl.lx, sl.ly);
    ctx.rotate(sl.rot);
    if (isAct) {
      ctx.shadowColor = '#ffd43b';
      ctx.shadowBlur = 28;
      const lg = ctx.createLinearGradient(0, -12, 0, 12);
      lg.addColorStop(0, '#fff9c4');
      lg.addColorStop(0.5, '#ffd43b');
      lg.addColorStop(1, '#f59f00');
      ctx.fillStyle = lg;
    } else {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    }
    roundRectPath(ctx, -182, -12, 364, 24, 12);
    ctx.fill();
    if (isAct) {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255, 252, 224, 0.92)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();

    // 2) 分数内凹底槽 + 大号高对比分值 / 分差着色
    let scoreText = String(scores[idx]);
    let scoreColor = '#fff2b2';
    let boxStroke = 'rgba(218, 236, 255, 0.56)';
    if (diffMode) {
      if (idx === 0) {
        scoreText = '0';
        scoreColor = '#f8fafc';
        boxStroke = 'rgba(248, 250, 252, 0.78)';
      } else {
        const val = rawScores ? (Number(rawScores[idx]) || 0) : (Number(String(scores[idx]).replace('+', '')) || 0);
        const diff = val - myRaw;
        if (diff > 0) {
          scoreText = `+${diff}`;
          scoreColor = '#4ade80';
          boxStroke = 'rgba(74, 222, 128, 0.75)';
        } else if (diff < 0) {
          scoreText = String(diff);
          scoreColor = '#ff5c6c';
          boxStroke = 'rgba(255, 92, 108, 0.75)';
        } else {
          scoreText = '0';
          scoreColor = '#f8fafc';
          boxStroke = 'rgba(218, 236, 255, 0.56)';
        }
      }
    }

    ctx.save();
    ctx.translate(sl.sx, sl.sy);
    ctx.rotate(sl.rot);
    ctx.fillStyle = '#18293e';
    roundRectPath(ctx, -186, -58, 372, 116, 18);
    ctx.fill();
    ctx.strokeStyle = boxStroke;
    ctx.lineWidth = 4.5;
    ctx.stroke();

    const fontPx = scoreText.length >= 6 ? 74 : (scoreText.length >= 5 ? 86 : 104);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.78)';
    ctx.shadowBlur = 7;
    ctx.fillStyle = scoreColor;
    ctx.font = `bold ${fontPx}px "Trebuchet MS", "Microsoft YaHei", sans-serif`;
    ctx.fillText(scoreText, 0, 4);
    ctx.restore();

    // 3) 独立角落风位方块（红底庄家）
    ctx.save();
    ctx.translate(sl.wx, sl.wy);
    ctx.rotate(sl.rot);
    ctx.fillStyle = isDealer ? '#d63936' : '#1b2838';
    roundRectPath(ctx, -59, -59, 118, 118, 18);
    ctx.fill();
    ctx.strokeStyle = isDealer ? '#ffb0a0' : '#849db8';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = isDealer ? '#fff8eb' : '#eaf2fc';
    ctx.font = 'bold 76px "Microsoft YaHei", sans-serif';
    ctx.fillText(isDealer ? '庄' : winds[idx], 0, 4);
    ctx.restore();
  });

  // 4) 中央恒亮背光液晶屏
  const coreM = B + 14;
  const coreSize = size - coreM * 2;
  const coreGrad = ctx.createLinearGradient(coreM, coreM, coreM, size - coreM);
  coreGrad.addColorStop(0, '#1d4e70');
  coreGrad.addColorStop(1, '#2c6e96');
  ctx.fillStyle = coreGrad;
  roundRectPath(ctx, coreM, coreM, coreSize, coreSize, 34);
  ctx.fill();
  ctx.strokeStyle = 'rgba(176, 240, 255, 0.84)';
  ctx.lineWidth = 6;
  ctx.stroke();

  ctx.save();
  ctx.shadowColor = 'rgba(144, 244, 255, 0.48)';
  ctx.shadowBlur = 10;
  ctx.fillStyle = '#a8f7ff';
  ctx.font = 'bold 96px "Microsoft YaHei", sans-serif';
  ctx.fillText(info.roundLabel || '第 1 局', size / 2, size / 2 - 92);
  ctx.restore();

  ctx.strokeStyle = 'rgba(176, 240, 255, 0.48)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(coreM + 54, size / 2);
  ctx.lineTo(size - coreM - 54, size / 2);
  ctx.stroke();

  ctx.save();
  ctx.shadowColor = 'rgba(255, 255, 255, 0.36)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 108px "Microsoft YaHei", sans-serif';
  ctx.fillText(`余 ${info.wallRemain ?? 43}`, size / 2, size / 2 + 100);
  ctx.restore();
}

function makeRoundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function createTileGeometries(cfg) {
  const W = cfg.tileW;
  const H = cfg.tileH;
  const D = cfg.tileD;
  const bevel = cfg.bevel;
  const radius = Math.max(0.03, W * cfg.cornerRatio);
  const ivoryD = D * cfg.ivoryRatio;
  const backD = D - ivoryD;

  const innerW = W - bevel * 2;
  const innerH = H - bevel * 2;
  const innerR = Math.max(0.025, radius - bevel * 0.48);
  const shape = makeRoundedRectShape(innerW, innerH, innerR);

  // 挤出几何的三角形不共享顶点。用到圆角内芯的方向计算连续法线，
  // 避免倒角在近景出现一圈一圈的亮带，瓷面内部仍保持平整。
  function smoothBevel(geo, depth) {
    const {position, normal} = geo.attributes;
    const cx = innerW / 2 - innerR, cy = innerH / 2 - innerR;
    const n = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
      const dx = x - THREE.MathUtils.clamp(x, -cx, cx);
      const dy = y - THREE.MathUtils.clamp(y, -cy, cy);
      const k = 1 - innerR / Math.max(innerR, Math.hypot(dx, dy));
      n.set(dx * k, dy * k, z - THREE.MathUtils.clamp(z, 0, depth));
      if (n.lengthSq() < 1e-10) continue;
      n.normalize();
      normal.setXYZ(i, n.x, n.y, n.z);
    }
  }

  const ivoryDepth = Math.max(0.025, ivoryD - bevel * 2);
  const ivoryGeo = new THREE.ExtrudeGeometry(shape, {
    depth: ivoryDepth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: 0,
    bevelSegments: 4,
    curveSegments: 7,
  });
  smoothBevel(ivoryGeo, ivoryDepth);
  ivoryGeo.translate(0, 0, D / 2 - ivoryD + bevel);

  const overlap = 0.015;
  const backDepth = Math.max(0.02, backD + overlap - bevel * 2);
  const backGeo = new THREE.ExtrudeGeometry(shape, {
    depth: backDepth,
    bevelEnabled: true,
    bevelThickness: Math.min(bevel, backD * 0.42),
    bevelSize: bevel,
    bevelOffset: 0,
    bevelSegments: 4,
    curveSegments: 7,
  });
  const backBevel = Math.min(bevel, backD * 0.42);
  smoothBevel(backGeo, backDepth);
  backGeo.translate(0, 0, -D / 2 + backBevel);
  const pos = backGeo.attributes.position;
  const uv = backGeo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) + W / 2) / W, (pos.getY(i) + H / 2) / H);
  }
  uv.needsUpdate = true;

  // 牌面墨迹严格收在倒角顶面平台内，绝不跨越倒角边缘
  const faceW = innerW * 0.99;
  const faceH = innerH * 0.99;
  const faceR = Math.max(0.02, innerR * 0.98);
  const faceGeo = new THREE.ShapeGeometry(makeRoundedRectShape(faceW, faceH, faceR), 7);
  const fPos = faceGeo.attributes.position;
  const fUv = faceGeo.attributes.uv;
  for (let i = 0; i < fPos.count; i++) {
    fUv.setXY(i, (fPos.getX(i) + faceW / 2) / faceW, (fPos.getY(i) + faceH / 2) / faceH);
  }
  fUv.needsUpdate = true;
  faceGeo.translate(0, 0, D / 2 + 0.0015);

  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);

  return { ivoryGeo, backGeo, faceGeo, shadowGeo, faceAspect: faceW / faceH };
}

function createAtlasFaceMaterial(atlasTex) {
  // 透明墨迹图层直接叠在真实受光的圆角白瓷实体顶面上，一体成型无贴图边线！
  const mat = new THREE.MeshBasicMaterial({
    map: atlasTex,
    color: '#ffffff',
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aTileUv;
        attribute vec3 aTileTint;
        varying vec2 vAtlasUv;
        varying vec3 vTileTint;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAtlasUv = uv * aTileUv.zw + aTileUv.xy;
        vTileTint = aTileTint;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vAtlasUv;
        varying vec3 vTileTint;`
      )
      .replace(
        '#include <map_fragment>',
        `vec4 sampledDiffuseColor = texture2D( map, vAtlasUv, -0.65 );
        diffuseColor *= sampledDiffuseColor;
        diffuseColor.rgb *= vTileTint;`
      );
  };
  mat.customProgramCacheKey = () => 'yh-tile-atlas-v4';
  return mat;
}

export class MahjongTable3D {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.cfg = Object.assign({
      tileW: 1.0,
      tileH: 1.26,
      tileD: 0.56,
      riverScale: 1.056,
      ivoryRatio: 0.60,
      bevel: 0.048,
      cornerRatio: 0.098,
      camFov: 33,
      camElevDeg: 47,
      camDist: 33.0,
      camTargetZ: 2.55,
      lightIntensity: 1.39,
      sceneName: 'hidden',
      closeupAngle: 0.45,
      autoScene: true,
    }, options);

    this.maxInstances = 180;
    this.activeCount = 0;
    this.sceneMode = this.cfg.sceneName;
    this.liveState = null;
    this.highlightTileId = null;
    this._consoleSig = '';
    this._feltMesh = null;
    this._matToken = 0;
    this.discardAnims = new Map();
    this.oppTedashiAnims = new Map();
    this.oppOpenSlideAnims = new Map();
    this._raycaster = new THREE.Raycaster();
    this._rafId = null;
    this._prevHandTilePoses = new Map();
    this._prevSeatHandMeta = [null, null, null, null];
    this._riverTilePoses = new Map();

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // 关闭 ACES 电影灰调压制，采用雀魂式明亮通透卡通/瓷质色彩还原
    this.renderer.toneMapping = THREE.NoToneMapping;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#101d28');

    this.camera = new THREE.PerspectiveCamera(this.cfg.camFov, 16 / 9, 0.5, 160);

    // 一体成型白瓷光照：顶面受光通透洁白与自己手牌接近，圆角倒角自然过渡到冷灰侧面
    this.ambientLight = new THREE.AmbientLight('#fffaf2', 0.52);
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight('#ffffff', '#a2bbd5', 0.68);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight('#ffffff', this.cfg.lightIntensity);
    this.keyLight.position.set(-12, 26, 10);
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight('#fffdf9', 0.56);
    this.fillLight.position.set(4, 3, 18);
    this.scene.add(this.fillLight);

    this.rimLight = new THREE.DirectionalLight('#d4ecff', 0.36);
    this.rimLight.position.set(14, 10, -14);
    this.scene.add(this.rimLight);

    this.tableGroup = new THREE.Group();
    this.scene.add(this.tableGroup);

    this.tileGroup = new THREE.Group();
    this.scene.add(this.tileGroup);

    this.consoleMesh = null;
    this.atlasTex = null;
    this.backTextures = buildTileBackTextures();
    this.shadowTex = buildContactShadowTexture();

    // 象牙白瓷体（顶面、倒角与侧面同属一块连续 3D 网格，杜绝贴图接缝）
    this.studioMap = buildStudioMap(this.renderer);
    const finish = {
      envMap: this.studioMap?.texture ?? null,
      envMapIntensity: .30,
      metalness: 0,
      ior: 1.48,
      clearcoat: .25,
      clearcoatRoughness: .29,
    };
    this.ivoryMat = new THREE.MeshPhysicalMaterial({
      ...finish,
      color: '#ffffff',
      roughness: 0.28,
      emissive: '#ffffff',
      emissiveIntensity: 0.08,
    });
    this.backMat = new THREE.MeshPhysicalMaterial({
      ...finish,
      clearcoat: .32,
      clearcoatRoughness: .23,
      map: this.backTextures.map,
      bumpMap: this.backTextures.bump,
      bumpScale: 0.032,
      roughness: .30,
    });
    shadeJoints(this.ivoryMat);
    shadeJoints(this.backMat);
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.61,
      depthWrite: false,
    });
    this.faceMat = null;

    this.ivoryMesh = null;
    this.backMesh = null;
    this.faceMesh = null;
    this.shadowMesh = null;
    this.goldFrameMesh = null;
  }

  async init() {
    const faceW = this.cfg.tileW - this.cfg.bevel * 1.1;
    const faceH = this.cfg.tileH - this.cfg.bevel * 1.1;
    this.atlasTex = await buildTileAtlas(this.renderer, faceW / faceH);
    this.faceMat = createAtlasFaceMaterial(this.atlasTex);
    await this.buildTableEnvironment();
    this.rebuildTileMeshes();
    this.resize();
    if (this.cfg.autoScene) {
      this.setScene(this.sceneMode);
    } else if (this.liveState) {
      this.setLiveState(this.liveState);
    }
  }

  async buildTableEnvironment() {
    // 宽大无缝桌布（上下超出视口，完全铺满屏幕纵向，还原雀魂大气牌桌感）
    const innerX = 32.4;
    const innerZ = 34.0;
    const feltGeo = new THREE.PlaneGeometry(innerX + 1.0, innerZ + 1.0);
    feltGeo.rotateX(-Math.PI / 2);
    let feltMat;
    try {
      const matImg = await loadImage('./img/table-mat.jpg');
      const feltTex = buildFeltTexture(this.renderer, matImg, 'indigo');
      this._matStyle = 'indigo';
      feltMat = new THREE.MeshBasicMaterial({
        map: feltTex,
        color: '#ffffff',
      });
    } catch {
      feltMat = new THREE.MeshBasicMaterial({ color: '#246f8c' });
    }
    const feltMesh = new THREE.Mesh(feltGeo, feltMat);
    feltMesh.position.set(0, 0, 1.5);
    this._feltMesh = feltMesh;
    this.tableGroup.add(feltMesh);

    const outerFloorGeo = new THREE.PlaneGeometry(140, 140);
    outerFloorGeo.rotateX(-Math.PI / 2);
    const outerFloor = new THREE.Mesh(
      outerFloorGeo,
      new THREE.MeshStandardMaterial({ color: '#090d12', roughness: 0.96 })
    );
    outerFloor.position.y = -0.06;
    this.tableGroup.add(outerFloor);

    // 仅在左右外侧布置雀魂式深红胡桃木桌边（16:9 仅见上角微边，21:9 宽屏自然承托外侧头像栏）
    const woodMat = new THREE.MeshStandardMaterial({
      color: '#5a2e28',
      roughness: 0.44,
      metalness: 0.06,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: '#d9b168',
      roughness: 0.36,
      metalness: 0.35,
    });
    const railH = 0.56;
    const railW = 3.8;
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(railW, railH, innerZ + 6), woodMat);
      rail.position.set(side * (innerX / 2 + railW / 2), railH / 2 - 0.04, 1.5);
      this.tableGroup.add(rail);

      const trim = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, innerZ + 6), brassMat);
      trim.position.set(side * (innerX / 2), 0.04, 1.5);
      this.tableGroup.add(trim);
    }

    // 中央平贴桌面的紧凑雀魂四分区深灰金属表盘（随 riverScale 联动，保持与牌河内沿 ~0.30 留白）
    const rScale = this.cfg.riverScale || 1;
    const rStepX = this.cfg.tileW * rScale * 1.008;
    const rInnerEdge = Math.max(3.06, 3 * rStepX + 0.06);
    const cSize = Math.max(5.56, Number(((rInnerEdge - 0.30) * 2).toFixed(2)));
    const cShape = makeRoundedRectShape(cSize - 0.16, cSize - 0.16, 0.30);
    const cGeo = new THREE.ExtrudeGeometry(cShape, {
      depth: 0.04,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.08,
      bevelSegments: 2,
      curveSegments: 6,
    });
    cGeo.rotateX(-Math.PI / 2);
    const cSideMat = new THREE.MeshStandardMaterial({
      color: '#262b35',
      roughness: 0.46,
      metalness: 0.18,
    });
    this.consoleBody = new THREE.Mesh(cGeo, cSideMat);
    this.consoleBody.position.y = 0.01;
    this.tableGroup.add(this.consoleBody);

    const topGeo = new THREE.PlaneGeometry(cSize - 0.12, cSize - 0.12);
    topGeo.rotateX(-Math.PI / 2);
    this._consoleCanvas = document.createElement('canvas');
    this._consoleCanvas.width = 1024;
    this._consoleCanvas.height = 1024;
    drawConsoleCanvas(this._consoleCanvas, { roundLabel: '第 1 局', wallRemain: 43, activeSeat: 0 });
    this._consoleTex = new THREE.CanvasTexture(this._consoleCanvas);
    this._consoleTex.colorSpace = THREE.SRGBColorSpace;
    this._consoleTex.anisotropy = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    this.consoleTopMat = new THREE.MeshBasicMaterial({
      map: this._consoleTex,
      transparent: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.consoleMesh = new THREE.Mesh(topGeo, this.consoleTopMat);
    this.consoleMesh.position.y = 0.125;
    this.consoleMesh.renderOrder = 1;
    this.tableGroup.add(this.consoleMesh);

    this.goldFrameMesh = null;
  }

  rebuildTileMeshes() {
    for (const mesh of [this.ivoryMesh, this.backMesh, this.faceMesh, this.shadowMesh]) {
      if (mesh) {
        this.tileGroup.remove(mesh);
        mesh.geometry.dispose();
      }
    }

    const { ivoryGeo, backGeo, faceGeo, shadowGeo } = createTileGeometries(this.cfg);
    const uvAttr = new THREE.InstancedBufferAttribute(new Float32Array(this.maxInstances * 4), 4);
    const tintAttr = new THREE.InstancedBufferAttribute(new Float32Array(this.maxInstances * 3), 3);
    faceGeo.setAttribute('aTileUv', uvAttr);
    faceGeo.setAttribute('aTileTint', tintAttr);
    this.jointAttr = new THREE.InstancedBufferAttribute(new Float32Array(this.maxInstances * 4), 4);
    ivoryGeo.setAttribute('aJoint', this.jointAttr);
    backGeo.setAttribute('aJoint', this.jointAttr);
    this.uvAttr = uvAttr;
    this.tintAttr = tintAttr;

    this.ivoryMesh = new THREE.InstancedMesh(ivoryGeo, this.ivoryMat, this.maxInstances);
    this.backMesh = new THREE.InstancedMesh(backGeo, this.backMat, this.maxInstances);
    this.faceMesh = new THREE.InstancedMesh(faceGeo, this.faceMat, this.maxInstances);
    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, this.shadowMat, this.maxInstances);
    this.faceMesh.renderOrder = 2;

    for (const m of [this.ivoryMesh, this.backMesh, this.faceMesh, this.shadowMesh]) {
      m.frustumCulled = false;
      this.tileGroup.add(m);
    }
  }

  updateConfig(partial) {
    const geomKeys = ['tileW', 'tileH', 'tileD', 'ivoryRatio', 'bevel', 'cornerRatio'];
    const needRebuild = geomKeys.some((k) => partial[k] !== undefined && partial[k] !== this.cfg[k]);
    Object.assign(this.cfg, partial);
    if (this.keyLight) this.keyLight.intensity = this.cfg.lightIntensity;
    if (needRebuild && this.faceMat) {
      this.rebuildTileMeshes();
    }
    this.updateCamera();
    this.setScene(this.sceneMode);
  }

  updateCamera() {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    const aspect = w / h;

    if (this.sceneMode === 'closeup') {
      this.camera.fov = 30;
      this.camera.aspect = aspect;
      const dist = Math.max(8.9, 14.5 / aspect);
      const a = this.cfg.closeupAngle;
      this.camera.position.set(Math.sin(a) * dist * 0.72, 3.9, Math.cos(a) * dist);
      this.camera.lookAt(0, 0.52, 0);
      this.camera.updateProjectionMatrix();
      return;
    }

    if (this.sceneMode === 'riverzoom') {
      this.camera.fov = 32;
      this.camera.aspect = aspect;
      const dist = 17.5;
      const elev = THREE.MathUtils.degToRad(50);
      this.camera.position.set(0, Math.sin(elev) * dist, 0.3 + Math.cos(elev) * dist);
      this.camera.lookAt(0, 0, 0.3);
      this.camera.updateProjectionMatrix();
      return;
    }

    this.camera.fov = this.cfg.camFov;
    this.camera.aspect = aspect;

    // 宽屏手机（aspect >= 1.9）保持与桌面完全一致的垂直构图，外侧自动露出雀魂木框；
    // 较窄屏幕（aspect < 1.72）微调拉远保证左右手牌完整入画。
    const aspectComp = aspect < 1.72 ? (1.72 / aspect) ** 0.48 : 1.0;
    // 窄屏给两侧牌的外沿与头像留位置，横屏手机和常规桌面沿用原镜头。
    const dist = Math.max(this.cfg.camDist * aspectComp, 5 + 49 / aspect);
    const elev = THREE.MathUtils.degToRad(this.cfg.camElevDeg);
    const targetZ = this.cfg.camTargetZ;
    this.camera.position.set(0, Math.sin(elev) * dist, targetZ + Math.cos(elev) * dist);
    this.camera.lookAt(0, 0, targetZ);
    this.camera.updateProjectionMatrix();
  }

  resize() {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.updateCamera();
    if (this.sceneMode === 'live' && this.liveState) this._renderLiveFrame(performance.now());
    else this.renderOnce();
  }

  hitTestConsole(u, v) {
    if (!this.consoleMesh || !this.camera || !this.tableGroup || !this.tableGroup.visible) return false;
    this.camera.updateMatrixWorld();
    const ndc = new THREE.Vector2(u * 2 - 1, 1 - v * 2);
    this._raycaster.setFromCamera(ndc, this.camera);
    const targets = this.consoleBody ? [this.consoleMesh, this.consoleBody] : [this.consoleMesh];
    return this._raycaster.intersectObjects(targets, false).length > 0;
  }

  setConsoleInfo(info) {
    if (!this.consoleTopMat || !this._consoleCanvas || !this._consoleTex) return;
    const sig = JSON.stringify(info);
    if (sig === this._consoleSig) return;
    this._consoleSig = sig;
    drawConsoleCanvas(this._consoleCanvas, info);
    this._consoleTex.needsUpdate = true;
  }

  async setMatStyle(styleName = 'indigo', customUrl = '') {
    if (!this._feltMesh) return;
    const token = ++this._matToken;
    if (styleName !== 'custom' && this._matStyle === styleName) return;
    const presetColors = {
      indigo: '#ffffff',
      jade: '#b6f0d8',
      emerald: '#a6e8c8',
      ocean: '#b8e8ff',
      navy: '#c8d8f5',
      crimson: '#f2c4c4',
      sakura: '#f8d8e4',
      amber: '#f6e4bc',
      slate: '#d0d8e4',
    };
    try {
      const src = (styleName === 'custom' && customUrl) ? customUrl : './img/table-mat.jpg';
      const img = await loadImage(src);
      if (token !== this._matToken || !this._feltMesh) return;
      const tex = buildFeltTexture(this.renderer, img, styleName);
      this._matStyle = styleName;
      const mat = this._feltMesh.material;
      if (mat.map) mat.map.dispose();
      mat.map = tex;
      mat.color.set(styleName === 'custom' ? '#ffffff' : (presetColors[styleName] || '#ffffff'));
      mat.needsUpdate = true;
      this.renderOnce();
    } catch (_) {}
  }

  setHighlightTileId(tileId) {
    const next = (tileId === null || tileId === undefined) ? null : Number(tileId);
    if (this.highlightTileId === next) return;
    this.highlightTileId = next;
    if (this.liveState) {
      this.setLiveState(this.liveState);
    }
  }

  _commitInstances(items) {
    const H = this.cfg.tileH;
    const D = this.cfg.tileD;
    const dummy = new THREE.Object3D();
    const sDummy = new THREE.Object3D();
    const tmpColor = new THREE.Color();
    this.activeCount = Math.min(items.length, this.maxInstances);
    this.ivoryMesh.count = this.activeCount;
    this.backMesh.count = this.activeCount;
    this.faceMesh.count = this.activeCount;
    this.shadowMesh.count = this.activeCount;

    updateJoints(items, this.activeCount, this.cfg, this.jointAttr);
    const uScale = 1 / ATLAS_COLS;
    const vScale = 1 / ATLAS_ROWS;

    for (let i = 0; i < this.activeCount; i++) {
      const it = items[i];
      const sc = it.scale ?? 1;
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(it.rx, it.rotY, 0, 'YXZ');
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      this.ivoryMesh.setMatrixAt(i, dummy.matrix);
      this.backMesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setRGB(it.tint[0], it.tint[1], it.tint[2]);
      this.ivoryMesh.setColorAt(i, tmpColor);

      if (it.showFace) {
        this.faceMesh.setMatrixAt(i, dummy.matrix);
      } else {
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        this.faceMesh.setMatrixAt(i, dummy.matrix);
      }

      const safeId = it.id >= 0 ? it.id : 0;
      const col = safeId % ATLAS_COLS;
      const row = Math.floor(safeId / ATLAS_COLS);
      const uOff = col * uScale;
      const vOff = 1 - (row + 1) * vScale;
      this.uvAttr.setXYZW(i, uOff, vOff, uScale, vScale);
      this.tintAttr.setXYZ(i, it.tint[0], it.tint[1], it.tint[2]);

      const lift = Math.max(0, it.y - (it.rx === 0 ? H / 2 : D / 2) * sc);
      sDummy.position.set(it.x + 0.045 + lift * 0.14, 0.012, it.z - 0.035 - lift * 0.14);
      sDummy.rotation.set(0, it.rotY, 0);
      const spread = sc * (1 + lift * .14);
      sDummy.scale.set(it.sw * 1.29 * spread, 1, it.sd * 1.29 * spread);
      sDummy.updateMatrix();
      this.shadowMesh.setMatrixAt(i, sDummy.matrix);
    }

    this.ivoryMesh.instanceMatrix.needsUpdate = true;
    if (this.ivoryMesh.instanceColor) this.ivoryMesh.instanceColor.needsUpdate = true;
    this.backMesh.instanceMatrix.needsUpdate = true;
    this.faceMesh.instanceMatrix.needsUpdate = true;
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    this.uvAttr.needsUpdate = true;
    this.tintAttr.needsUpdate = true;

    this.renderOnce();
  }

  _handRadius(seat) {
    return seat === 2 ? 9.35 : 12.85;
  }

  computeRiverTransform(seat, idx) {
    const sc = this.cfg.riverScale || 1;
    const W = this.cfg.tileW * sc;
    const H = this.cfg.tileH * sc;
    const D = this.cfg.tileD * sc;
    const row = idx < 6 ? 0 : (idx < 12 ? 1 : 2);
    const col = row < 2 ? (idx % 6) : (idx - 12);
    const stepX = W * 1.008;
    const stepRow = H * 1.012;
    const innerEdge = Math.max(3.06, 3 * stepX + 0.06);
    const startOffset = innerEdge + H / 2;
    const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][seat];
    const cos = Math.cos(seatRot);
    const sin = Math.sin(seatRot);
    const lx = (col - 2.5) * stepX;
    const lz = startOffset + row * stepRow;
    const wx = lx * cos + lz * sin;
    const wz = -lx * sin + lz * cos;
    return { x: wx, y: D / 2, z: wz, rx: -Math.PI / 2, rotY: seatRot, scale: sc };
  }

  computeStagedTransform(seat, target) {
    const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][seat];
    const cos = Math.cos(seatRot);
    const sin = Math.sin(seatRot);
    const sc = target.scale ?? 1;
    const localDx = 0.26 * sc;
    const localDz = 0.28 * sc;
    const liftY = 0.08 * sc;
    const dx = localDx * cos + localDz * sin;
    const dz = -localDx * sin + localDz * cos;
    return {
      x: target.x + dx,
      y: target.y + liftY,
      z: target.z + dz,
      rx: -Math.PI / 2,
      rotY: target.rotY,
      scale: sc,
    };
  }

  _computeMeldSpan(groups) {
    if (!groups || !groups.length) return 0;
    const W = this.cfg.tileW;
    const H = this.cfg.tileH;
    let total = 0;
    for (const g of groups) {
      if (g.kind === 'ankan') {
        total += 4 * (W + 0.03);
      } else {
        const totalSlots = g.kind === 'kan' ? 4 : 3;
        total += (totalSlots - 1) * (W + 0.03) + (H + 0.03);
      }
      total += 0.28;
    }
    return total;
  }

  computeHandLayoutParams(seat, melds, handCount, open, drawGap) {
    const W = this.cfg.tileW;
    const step = open ? W * 1.015 : W * 1.04;
    const drawGapW = W * 0.42;
    const baseSlots = Math.max(1, 13 - (melds ? melds.length : 0) * 3);
    const baseStartCursor = seat === 1 ? 8.65 : (seat === 2 ? 11.20 : (seat === 3 ? 9.05 : 10.6));
    const baseAnchorLeft = seat === 1 ? -8.40 : (seat === 2 ? -5.85 : -8.00);
    const meldSpan = this._computeMeldSpan(melds);
    // 左端固定锚点绝不随副露或摸牌移动；若多组杠导致空间不足，仅向副露端（右端）延伸 startCursor。
    const anchorLeft = baseAnchorLeft;
    let startCursor = baseStartCursor;
    if (meldSpan > 0) {
      const reservedRight = anchorLeft + baseSlots * step + drawGapW + W / 2;
      const minStartCursor = reservedRight + 0.55 + meldSpan;
      if (minStartCursor > startCursor) {
        startCursor = minStartCursor;
      }
    }
    const endCursor = meldSpan > 0 ? (startCursor - meldSpan) : null;
    return { step, anchorLeft, baseSlots, open: !!open, drawGap: !!drawGap, startCursor, endCursor };
  }

  computeHandSlotTransform(seat, slotIdx, layout) {
    const W = this.cfg.tileW;
    const H = this.cfg.tileH;
    const D = this.cfg.tileD;
    const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][seat];
    const radius = this._handRadius(seat);
    const cos = Math.cos(seatRot);
    const sin = Math.sin(seatRot);
    const isDrawnSlot = !!layout.drawGap && slotIdx >= layout.baseSlots;
    const lx = layout.anchorLeft + slotIdx * layout.step + (isDrawnSlot ? W * 0.42 : 0);
    const lz = radius;
    const wx = lx * cos + lz * sin;
    const wz = -lx * sin + lz * cos;
    return {
      x: wx,
      y: layout.open ? D / 2 : H / 2,
      z: wz,
      rx: layout.open ? -Math.PI / 2 : 0,
      rotY: seatRot,
    };
  }

  screenNormToWorldPose(u, v, normTileW, launchY = 1.15) {
    this.camera.updateMatrixWorld();
    const ndcX = u * 2 - 1;
    const ndcY = 1 - v * 2;
    const targetPt = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(this.camera);
    const camPos = this.camera.position;
    const dir = targetPt.sub(camPos).normalize();
    const denom = Math.abs(dir.y) > 1e-4 ? dir.y : -1e-4;
    const t = Math.max(0.5, (launchY - camPos.y) / denom);
    const world = new THREE.Vector3().copy(camPos).addScaledVector(dir, t);

    let startScale = 1.0;
    if (normTileW && normTileW > 0) {
      const halfW = this.cfg.tileW / 2;
      const p1 = new THREE.Vector3(world.x - halfW, world.y, world.z).project(this.camera);
      const p2 = new THREE.Vector3(world.x + halfW, world.y, world.z).project(this.camera);
      const projNormW = Math.abs(p2.x - p1.x) / 2;
      startScale = Math.max(0.85, Math.min(1.45, normTileW / Math.max(0.01, projNormW)));
    }
    return {
      x: world.x,
      y: launchY,
      z: world.z,
      rx: -Math.PI * 0.24,
      rotY: 0,
      scale: startScale,
    };
  }

  // 屏幕上的牌来自实例矩阵，不能用透明的旧版 DOM 牌框判断遮挡。
  projectedTileBounds() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const {tileW, tileH, tileD} = this.cfg;
    const m = new THREE.Matrix4(), p = new THREE.Vector3();
    this.camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const bounds = [];
    for (let i = 0; i < this.activeCount; i++) {
      if (this.transientIndices?.has(i)) continue;
      this.ivoryMesh.getMatrixAt(i, m);
      const ownMeld = this.ownMeldIndices?.has(i);
      m.premultiply(vp);
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (let k = 0; k < 8; k++) {
        p.set(k & 1 ? tileW/2 : -tileW/2, k & 2 ? tileH/2 : -tileH/2, k & 4 ? tileD/2 : -tileD/2).applyMatrix4(m);
        const x = (1 + p.x) * w / 2, y = (1 - p.y) * h / 2;
        left = Math.min(x, left);
        top = Math.min(y, top);
        right = Math.max(x, right);
        bottom = Math.max(y, bottom);
      }
      bounds.push({left, top, right, bottom, ownMeld});
    }
    return bounds;
  }

  projectWorldToScreenNorm(x, y, z) {
    this.camera.updateMatrixWorld();
    const p = new THREE.Vector3(x, y, z).project(this.camera);
    return { u: (p.x + 1) / 2, v: (1 - p.y) / 2 };
  }

  getHandTileWorldPose(tileUid) {
    const p = this._prevHandTilePoses.get(tileUid);
    return p ? { ...p } : null;
  }

  _ensureRaf() {
    if (this._rafId !== null) return;
    const tick = (ts) => {
      this._rafId = null;
      if (this.sceneMode !== 'live' || !this.liveState) return;
      const needMore = this._renderLiveFrame(ts);
      if (needMore && this._rafId === null) {
        this._rafId = requestAnimationFrame(tick);
      }
    };
    this._rafId = requestAnimationFrame(tick);
  }

  startOpponentTedashi(relSeat, baseCount, gapIdx, durationMs = 360) {
    if (relSeat === 0 || baseCount <= 1 || gapIdx < 0 || gapIdx >= baseCount) return;
    const meta = this._prevSeatHandMeta[relSeat];
    if (!meta || meta.open) return;
    this.oppTedashiAnims.set(relSeat, {
      relSeat,
      gapIdx,
      baseCount,
      layout: { ...meta },
      pendingSync: true,
      // 出牌飞离后留出 90ms 呼吸节拍让空位清晰可见，随后整段右侧牌与摸牌一同平推合拢并同步停稳
      startedAt: performance.now() + 90,
      durationMs,
    });
    this._ensureRaf();
  }

  startDiscardAnimation({
    uid,
    tileId,
    relSeat,
    riverIdx,
    isTsumogiri = false,
    dimTsumogiri = false,
    ronDanger = false,
    isLatest = true,
    holdCall = false,
    screenOrigin = null,
    handTileUid = null,
    tedashiSlotIdx = -1,
    baseHandCount = 13,
    flyMs = 170,
    onContact = null,
    onLanded = null,
  }) {
    if (uid == null || !this.ivoryMesh || !this.faceMat) return false;
    const target = this.computeRiverTransform(relSeat, riverIdx);
    const staged = this.computeStagedTransform(relSeat, target);
    const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][relSeat];

    let start = null;
    if (relSeat === 0) {
      if (screenOrigin && Number.isFinite(screenOrigin.u) && Number.isFinite(screenOrigin.v)) {
        start = this.screenNormToWorldPose(screenOrigin.u, screenOrigin.v, screenOrigin.normW, 1.15);
      } else {
        start = this.screenNormToWorldPose(isTsumogiri ? 0.72 : 0.5, 0.90, 0.045, 1.15);
      }
    } else {
      const meta = this._prevSeatHandMeta[relSeat] || this.computeHandLayoutParams(relSeat, [], baseHandCount, false, isTsumogiri);
      const prevPose = (handTileUid != null) ? this._prevHandTilePoses.get(handTileUid) : null;
      if (prevPose) {
        start = { ...prevPose, scale: 1 };
        if (meta.open && !isTsumogiri && this._prevHandTilePoses.size > 0) {
          this.oppOpenSlideAnims.set(relSeat, {
            prevPoses: new Map(this._prevHandTilePoses),
            prevCount: meta.count || baseHandCount,
            discardUid: handTileUid,
            pendingSync: true,
            startedAt: performance.now() + 90,
            durationMs: 360,
          });
        }
      } else {
        if (isTsumogiri) {
          const p = this.computeHandSlotTransform(relSeat, meta.baseSlots, { ...meta, drawGap: true });
          start = { ...p, scale: 1 };
        } else {
          const totalCount = Math.max(1, baseHandCount);
          const maxInterior = totalCount > 1 ? totalCount - 2 : 0;
          const safeIdx = Math.max(0, Math.min(maxInterior, tedashiSlotIdx >= 0 ? tedashiSlotIdx : Math.floor(totalCount / 2)));
          const p = this.computeHandSlotTransform(relSeat, safeIdx, { ...meta, drawGap: false });
          start = { ...p, scale: 1 };
          if (!meta.open && totalCount > 1) {
            this.startOpponentTedashi(relSeat, totalCount, safeIdx);
          }
        }
      }
    }

    if (start.rotY === undefined) start.rotY = seatRot;
    if (start.scale === undefined) start.scale = 1;

    const anim = {
      uid,
      tileId,
      relSeat,
      riverIdx,
      isTsumogiri: !!isTsumogiri,
      dimTsumogiri: !!dimTsumogiri,
      ronDanger: !!ronDanger,
      isLatest: !!isLatest,
      holdCall: !!holdCall,
      stage: 'flying',
      startedAt: performance.now(),
      flyMs: Math.max(60, flyMs),
      settleStartedAt: 0,
      settleMs: 160,
      arcHeight: relSeat === 0 ? 1.8 : 1.55,
      start,
      staged,
      target,
      settleFrom: null,
      cur: { ...start },
      contactFired: false,
      onContact,
      onLanded,
      onDone: null,
    };
    this.discardAnims.set(uid, anim);
    this._renderLiveFrame(performance.now());
    this._ensureRaf();
    return true;
  }

  setDiscardAnimHoldCall(uid, holdCall) {
    const anim = this.discardAnims.get(uid);
    if (!anim) return;
    anim.holdCall = !!holdCall;
    if (holdCall && anim.stage === 'holding_pause') {
      anim.stage = 'holding_call';
    }
  }

  setDiscardAnimLatest(uid, isLatest) {
    const anim = this.discardAnims.get(uid);
    if (!anim || anim.isLatest === !!isLatest) return;
    anim.isLatest = !!isLatest;
    if (this.sceneMode === 'live' && this.liveState) {
      this._renderLiveFrame(performance.now());
    }
  }

  settleDiscardAnimation(uid, { settleMs = 160, onDone = null } = {}) {
    const anim = this.discardAnims.get(uid);
    if (!anim) {
      if (typeof onDone === 'function') onDone();
      return;
    }
    const now = performance.now();
    if (anim.stage === 'flying') {
      const rawT = Math.min(1, Math.max(0, (now - anim.startedAt) / anim.flyMs));
      const ease = 1 - Math.pow(1 - rawT, 3);
      const targetScale = anim.target.scale ?? 1;
      anim.cur = {
        x: anim.start.x + (anim.staged.x - anim.start.x) * ease,
        y: anim.start.y + (anim.staged.y - anim.start.y) * ease + Math.sin(rawT * Math.PI) * anim.arcHeight,
        z: anim.start.z + (anim.staged.z - anim.start.z) * ease,
        rx: anim.start.rx + (anim.staged.rx - anim.start.rx) * ease,
        rotY: this._lerpAngle(anim.start.rotY, anim.staged.rotY, ease),
        scale: (anim.start.scale ?? 1) + (targetScale - (anim.start.scale ?? 1)) * ease,
      };
    }
    anim.settleFrom = { ...anim.cur };
    anim.stage = 'settling';
    anim.settleStartedAt = now;
    anim.settleMs = Math.max(40, settleMs);
    anim.onDone = onDone;
    this._ensureRaf();
  }

  finishDiscardAnimation(uid) {
    const existed = this.discardAnims.delete(uid);
    if (existed && this.sceneMode === 'live' && this.liveState) {
      this._renderLiveFrame(performance.now());
    }
  }

  clearAnimations() {
    this.discardAnims.clear();
    this.oppTedashiAnims.clear();
    this.oppOpenSlideAnims.clear();
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this.sceneMode === 'live' && this.liveState && this.ivoryMesh) {
      this._renderLiveFrame(performance.now());
    }
  }

  _lerpAngle(a, b, t) {
    let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return a + diff * t;
  }

  getDebugAnimState() {
    const activeAnims = [];
    for (const anim of this.discardAnims.values()) {
      activeAnims.push({
        uid: anim.uid,
        tileId: anim.tileId,
        relSeat: anim.relSeat,
        riverIdx: anim.riverIdx,
        stage: anim.stage,
        start: { ...anim.start },
        staged: { ...anim.staged },
        target: { ...anim.target },
        cur: { ...anim.cur },
      });
    }
    const riverPoses = {};
    for (const [k, v] of this._riverTilePoses.entries()) {
      riverPoses[k] = { ...v };
    }
    const handSlotPoses = {};
    if (this._lastHandSlotPoses) {
      for (const [rel, arr] of Object.entries(this._lastHandSlotPoses)) {
        handSlotPoses[rel] = arr.map(p => ({ ...p }));
      }
    }
    const tedashiAnims = [];
    for (const [rel, ted] of this.oppTedashiAnims.entries()) {
      tedashiAnims.push({ rel, gapIdx: ted.gapIdx, baseCount: ted.baseCount, startedAt: ted.startedAt, durationMs: ted.durationMs });
    }
    return {
      activeAnims,
      riverPoses,
      handSlotPoses,
      tedashiAnims,
      tedashiCount: this.oppTedashiAnims.size,
      oppOpenSlideCount: this.oppOpenSlideAnims.size,
      goldFrameVisible: !!(this.goldFrameMesh && this.goldFrameMesh.visible),
    };
  }

  /** 将真实对局或回放状态直接渲染到三维牌桌（不渲染自己暗手 #hand0，保留交互 DOM） */
  setLiveState(data) {
    this.liveState = data;
    this.sceneMode = 'live';
    if (!this.ivoryMesh || !this.faceMat || !data) return;
    this._renderLiveFrame(performance.now());
  }

  _renderLiveFrame(now) {
    const data = this.liveState;
    if (!this.ivoryMesh || !this.faceMat || !data) return false;
    this.tableGroup.visible = true;
    if (this._closeupFloor) this._closeupFloor.visible = false;

    if (data.consoleInfo) {
      this.setConsoleInfo(data.consoleInfo);
    }

    const W = this.cfg.tileW;
    const H = this.cfg.tileH;
    const D = this.cfg.tileD;
    const hlId = this.highlightTileId;
    const items = [];
    const newHandPoses = new Map();
    const handSlotPoses = {};
    let needMoreFrames = false;
    this._riverTilePoses.clear();
    this.ownMeldIndices = new Set();
    this.transientIndices = new Set();

    const addTile = ({ id = 0, x = 0, y = null, z = 0, rx = null, pose = 'flat', rotY = 0, scale = 1, tint = [1, 1, 1] }) => {
      let effRx = rx;
      let py = y;
      let sw = W * 1.15;
      let sd = H * 1.15;
      if (pose === 'flat') {
        if (effRx === null) effRx = -Math.PI / 2;
        if (py === null) py = D / 2;
      } else if (pose === 'facedown') {
        if (effRx === null) effRx = Math.PI / 2;
        if (py === null) py = D / 2;
      } else if (pose === 'stand') {
        if (effRx === null) effRx = 0;
        if (py === null) py = H / 2;
        sw = W * 1.16;
        sd = D * 1.32;
      }
      const showFace = pose === 'flat' && id >= 0;
      const finalTint = (showFace && hlId !== null && id === hlId && !(tint[0] === 1.0 && tint[2] < 0.9))
        ? (tint[0] < 0.7 ? [0.78, 0.72, 0.44] : [1.0, 0.90, 0.50])
        : tint;
      items.push({ id: id >= 0 ? id : 0, x, y: py, z, rx: effRx, rotY, scale, sw, sd, tint: finalTint, showFace });
    };

    const placeRiver = (seat, tileSpecs) => {
      tileSpecs.forEach((spec, idx) => {
        const target = this.computeRiverTransform(seat, idx);
        if (spec.uid != null) {
          this._riverTilePoses.set(spec.uid, target);
          if (this.discardAnims.has(spec.uid)) {
            return;
          }
        }
        let tint = [1, 1, 1];
        if (spec.ronDanger) tint = [1.0, 0.80, 0.84];
        else if (spec.dimTsumogiri || spec.tsumogiri) tint = [0.46, 0.50, 0.56];
        addTile({ id: spec.id, x: target.x, y: target.y, z: target.z, rx: target.rx, pose: 'flat', rotY: target.rotY, scale: target.scale ?? 1, tint, latest: !!spec.latest });
      });
    };

    const placeMelds = (seat, groups, startCursor, radius = this._handRadius(seat)) => {
      if (!groups || !groups.length) return startCursor;
      const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][seat];
      const cos = Math.cos(seatRot);
      const sin = Math.sin(seatRot);
      let cursor = startCursor;

      for (const g of groups) {
        const units = [];
        if (g.kind === 'ankan') {
          const revealMid = typeof g.id === 'number' && g.id >= 0;
          const safeId = revealMid ? g.id : 0;
          const midPose = revealMid ? 'flat' : 'facedown';
          units.push(
            { id: safeId, pose: 'facedown', side: false },
            { id: safeId, pose: midPose, side: false },
            { id: safeId, pose: midPose, side: false },
            { id: safeId, pose: 'facedown', side: false }
          );
        } else {
          const totalSlots = g.kind === 'kan' ? 4 : 3;
          let calledSlot = 0;
          if (g.fromRel === 2) calledSlot = 1;
          else if (g.fromRel === 1) calledSlot = totalSlots - 1;
          for (let slot = 0; slot < totalSlots; slot++) {
            units.push({
              id: g.id,
              pose: 'flat',
              side: slot === calledSlot,
              kakan: g.kind === 'kakan' && slot === calledSlot,
            });
          }
        }

        for (let k = units.length - 1; k >= 0; k--) {
          const u = units[k];
          const span = u.side ? H : W;
          const lx = cursor - span / 2;
          const lz = u.side ? radius + (H - W) / 2 : radius;
          const wx = lx * cos + lz * sin;
          const wz = -lx * sin + lz * cos;
          addTile({ id: u.id, x: wx, z: wz, pose: u.pose, rotY: seatRot + (u.side ? Math.PI / 2 : 0) });
          if (u.kakan) {
            const lz2 = lz - W * 1.02;
            const wx2 = lx * cos + lz2 * sin;
            const wz2 = -lx * sin + lz2 * cos;
            addTile({ id: u.id, x: wx2, z: wz2, pose: 'flat', rotY: seatRot + Math.PI / 2 });
          }
          cursor -= span + 0.03;
        }
        cursor -= 0.28;
      }
      return cursor;
    };

    for (let rel = 0; rel < 4; rel++) {
      const s = data.seats[rel];
      if (!s) continue;
      placeRiver(rel, s.discards || []);

      const melds = s.melds || [];
      if (rel === 0) {
        if (melds.length) {
          const first = items.length;
          // 由手牌区右下角反投影到桌面。窄屏拉远镜头后，副露仍靠近手牌。
          const edge = this.screenNormToWorldPose(.87, .962, 0, 0);
          placeMelds(0, melds, Math.min(13.6, edge.x), edge.z - H / 2);
          for (let i = first; i < items.length; i++) this.ownMeldIndices.add(i);
        }
        continue;
      }

      const layout = this.computeHandLayoutParams(rel, melds, s.open ? (s.hand || []).length : (s.handCount || 0), !!s.open, !!s.drawGap);
      if (melds.length) placeMelds(rel, melds, layout.startCursor);
      const ids = s.open ? (s.hand || []) : new Array(Math.max(0, s.handCount || 0)).fill(-1);
      const uids = s.open && Array.isArray(s.handUids) ? s.handUids : null;
      const tedashi = !s.open ? this.oppTedashiAnims.get(rel) : null;

      this._prevSeatHandMeta[rel] = {
        open: !!s.open,
        count: ids.length,
        drawGap: !!s.drawGap,
        anchorLeft: layout.anchorLeft,
        baseSlots: layout.baseSlots,
        step: layout.step,
        meldsCount: melds.length,
      };

      const slotList = [];
      const openSlide = s.open ? this.oppOpenSlideAnims.get(rel) : null;
      if (tedashi && ids.length === tedashi.baseCount) {
        tedashi.pendingSync = false;
        const elapsed = now - tedashi.startedAt;
        if (elapsed >= tedashi.durationMs) {
          this.oppTedashiAnims.delete(rel);
          ids.forEach((id, i) => {
            const p = this.computeHandSlotTransform(rel, i, layout);
            addTile({ id, x: p.x, y: p.y, z: p.z, rx: p.rx, pose: 'stand', rotY: p.rotY });
            slotList.push({ x: p.x, y: p.y, z: p.z });
          });
        } else {
          needMoreFrames = true;
          const t = Math.max(0, Math.min(1, elapsed / tedashi.durationMs));
          // 雀魂式平滑水平合拢：最右摸牌先启动，中间牌略滞后 6%，最终在同一帧 (t=1) 一齐停稳
          const eDrawn = 1 - Math.pow(1 - t, 3);
          const uInt = Math.max(0, Math.min(1, (t - 0.06) / 0.94));
          const eInt = 1 - Math.pow(1 - uInt, 3);
          const layoutNoGap = { ...layout, drawGap: false };
          const layoutWithGap = { ...layout, drawGap: true };
          const lastIdx = tedashi.baseCount - 1;
          for (let finalIdx = 0; finalIdx < tedashi.baseCount; finalIdx++) {
            const dest = this.computeHandSlotTransform(rel, finalIdx, layoutNoGap);
            let x = dest.x;
            let z = dest.z;
            if (finalIdx >= tedashi.gapIdx && finalIdx < lastIdx) {
              const src = this.computeHandSlotTransform(rel, finalIdx + 1, layoutNoGap);
              x = src.x + (dest.x - src.x) * eInt;
              z = src.z + (dest.z - src.z) * eInt;
            } else if (finalIdx === lastIdx) {
              const src = this.computeHandSlotTransform(rel, tedashi.baseCount, layoutWithGap);
              x = src.x + (dest.x - src.x) * eDrawn;
              z = src.z + (dest.z - src.z) * eDrawn;
            }
            addTile({ id: ids[finalIdx], x, y: dest.y, z, rx: dest.rx, pose: 'stand', rotY: dest.rotY });
            slotList.push({ x, y: dest.y, z });
          }
        }
      } else if (tedashi && tedashi.pendingSync && ids.length === tedashi.baseCount + 1) {
        // startDiscardAnimation 先于 syncTable3D 调用，保留动画等待下一帧 13 张状态同步
        needMoreFrames = true;
        ids.forEach((id, i) => {
          const p = this.computeHandSlotTransform(rel, i, layout);
          addTile({ id, x: p.x, y: p.y, z: p.z, rx: p.rx, pose: 'stand', rotY: p.rotY });
          slotList.push({ x: p.x, y: p.y, z: p.z });
        });
      } else if (openSlide && s.open && uids) {
        const postDiscard = uids.length < openSlide.prevCount || (openSlide.discardUid != null && !uids.includes(openSlide.discardUid));
        if (!postDiscard && openSlide.pendingSync) {
          needMoreFrames = true;
          ids.forEach((id, i) => {
            const p = this.computeHandSlotTransform(rel, i, layout);
            addTile({ id, x: p.x, y: p.y, z: p.z, rx: p.rx, pose: 'flat', rotY: p.rotY });
            slotList.push({ x: p.x, y: p.y, z: p.z });
            if (uids[i] != null) {
              newHandPoses.set(uids[i], { x: p.x, y: p.y, z: p.z, rx: p.rx, rotY: p.rotY });
            }
          });
        } else {
          openSlide.pendingSync = false;
          const elapsed = now - openSlide.startedAt;
          if (elapsed >= openSlide.durationMs) {
            this.oppOpenSlideAnims.delete(rel);
            ids.forEach((id, i) => {
              const p = this.computeHandSlotTransform(rel, i, layout);
              addTile({ id, x: p.x, y: p.y, z: p.z, rx: p.rx, pose: 'flat', rotY: p.rotY });
              slotList.push({ x: p.x, y: p.y, z: p.z });
              if (uids[i] != null) {
                newHandPoses.set(uids[i], { x: p.x, y: p.y, z: p.z, rx: p.rx, rotY: p.rotY });
              }
            });
          } else {
            needMoreFrames = true;
            const t = Math.max(0, Math.min(1, elapsed / openSlide.durationMs));
            const ease = 1 - Math.pow(1 - t, 3);
            ids.forEach((id, i) => {
              const dest = this.computeHandSlotTransform(rel, i, layout);
              const uid = uids[i];
              const src = uid != null ? openSlide.prevPoses.get(uid) : null;
              let x = dest.x;
              let y = dest.y;
              let z = dest.z;
              if (src) {
                const dist = Math.hypot(dest.x - src.x, dest.z - src.z);
                x = src.x + (dest.x - src.x) * ease;
                z = src.z + (dest.z - src.z) * ease;
                if (dist > layout.step * 1.5) {
                  y = dest.y + Math.sin(t * Math.PI) * 0.42;
                }
              }
              addTile({ id, x, y, z, rx: dest.rx, pose: 'flat', rotY: dest.rotY });
              slotList.push({ x, y, z });
              if (uid != null) {
                newHandPoses.set(uid, { x: dest.x, y: dest.y, z: dest.z, rx: dest.rx, rotY: dest.rotY });
              }
            });
          }
        }
      } else {
        if (tedashi) this.oppTedashiAnims.delete(rel);
        if (openSlide) this.oppOpenSlideAnims.delete(rel);
        ids.forEach((id, i) => {
          const p = this.computeHandSlotTransform(rel, i, layout);
          addTile({ id, x: p.x, y: p.y, z: p.z, rx: p.rx, pose: s.open ? 'flat' : 'stand', rotY: p.rotY });
          slotList.push({ x: p.x, y: p.y, z: p.z });
          if (uids && uids[i] != null) {
            newHandPoses.set(uids[i], { x: p.x, y: p.y, z: p.z, rx: p.rx, rotY: p.rotY });
          }
        });
      }
      handSlotPoses[rel] = slotList;
    }

    this._lastHandSlotPoses = handSlotPoses;
    this._prevHandTilePoses = newHandPoses;

    // 3D 出牌动画叠层（与静态牌河共享同一套几何体、材质、相机与坐标公式）
    const deferredCallbacks = [];

    for (const anim of this.discardAnims.values()) {
      const targetScale = anim.target.scale ?? 1;
      if (anim.stage === 'flying') {
        const rawT = Math.min(1, Math.max(0, (now - anim.startedAt) / anim.flyMs));
        const ease = 1 - Math.pow(1 - rawT, 3);
        anim.cur = {
          x: anim.start.x + (anim.staged.x - anim.start.x) * ease,
          y: anim.start.y + (anim.staged.y - anim.start.y) * ease + Math.sin(rawT * Math.PI) * anim.arcHeight,
          z: anim.start.z + (anim.staged.z - anim.start.z) * ease,
          rx: anim.start.rx + (anim.staged.rx - anim.start.rx) * ease,
          rotY: this._lerpAngle(anim.start.rotY, anim.staged.rotY, ease),
          scale: (anim.start.scale ?? 1) + (targetScale - (anim.start.scale ?? 1)) * ease,
        };
        if (rawT >= 0.98 && !anim.contactFired) {
          anim.contactFired = true;
          if (typeof anim.onContact === 'function') deferredCallbacks.push(anim.onContact);
        }
        if (rawT >= 1) {
          anim.stage = anim.holdCall ? 'holding_call' : 'holding_pause';
          anim.cur = { ...anim.staged, scale: targetScale };
          if (typeof anim.onLanded === 'function') deferredCallbacks.push(anim.onLanded);
        } else {
          needMoreFrames = true;
        }
      } else if (anim.stage === 'holding_pause' || anim.stage === 'holding_call') {
        anim.cur = { ...anim.staged, scale: targetScale };
      } else if (anim.stage === 'settling') {
        const rawT = Math.min(1, Math.max(0, (now - anim.settleStartedAt) / anim.settleMs));
        const ease = 1 - Math.pow(1 - rawT, 3);
        const from = anim.settleFrom || anim.staged;
        anim.cur = {
          x: from.x + (anim.target.x - from.x) * ease,
          y: from.y + (anim.target.y - from.y) * ease,
          z: from.z + (anim.target.z - from.z) * ease,
          rx: from.rx + (anim.target.rx - from.rx) * ease,
          rotY: this._lerpAngle(from.rotY, anim.target.rotY, ease),
          scale: (from.scale ?? targetScale) + (targetScale - (from.scale ?? targetScale)) * ease,
        };
        if (rawT >= 1) {
          anim.cur = { ...anim.target, scale: targetScale };
          if (typeof anim.onDone === 'function') {
            const cb = anim.onDone;
            anim.onDone = null;
            deferredCallbacks.push(cb);
          }
        } else {
          needMoreFrames = true;
        }
      }

      let tint = [1, 1, 1];
      if (anim.ronDanger) tint = [1.0, 0.80, 0.84];
      else if (anim.dimTsumogiri) tint = [0.46, 0.50, 0.56];
      const transientIdx = items.length;
      addTile({
        id: anim.tileId,
        x: anim.cur.x,
        y: anim.cur.y,
        z: anim.cur.z,
        rx: anim.cur.rx,
        pose: 'flat',
        rotY: anim.cur.rotY,
        scale: anim.cur.scale,
        tint,
      });
      this.transientIndices.add(transientIdx);
    }

    this._commitInstances(items);

    for (const cb of deferredCallbacks) {
      try { cb(); } catch (_) {}
    }

    return needMoreFrames;
  }

  destroy() {
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this.discardAnims.clear();
    this.oppTedashiAnims.clear();
    this.oppOpenSlideAnims.clear();
    if (this._feltMesh?.material?.map) this._feltMesh.material.map.dispose();
    if (this.consoleTopMat?.map) this.consoleTopMat.map.dispose();
    if (this.atlasTex) this.atlasTex.dispose();
    this.backTextures?.map?.dispose();
    this.backTextures?.bump?.dispose();
    this.shadowTex?.dispose();
    this.studioMap?.dispose();
    this.renderer?.dispose();
  }

  setScene(name) {
    this.sceneMode = name;
    this.tableGroup.visible = name !== 'closeup';
    const items = [];
    let latestPos = null;

    const W = this.cfg.tileW;
    const H = this.cfg.tileH;
    const D = this.cfg.tileD;

    const addTile = ({
      id = 0, x = 0, y = null, z = 0,
      pose = 'flat', // 'flat' | 'stand' | 'facedown'
      rotY = 0,
      scale = 1,
      tint = [1, 1, 1],
      latest = false,
    }) => {
      let rx = 0;
      let py = y;
      let sw = W * 1.15;
      let sd = H * 1.15;

      if (pose === 'flat') {
        rx = -Math.PI / 2;
        if (py === null) py = (D * scale) / 2;
      } else if (pose === 'facedown') {
        rx = Math.PI / 2;
        if (py === null) py = (D * scale) / 2;
      } else if (pose === 'stand') {
        rx = 0;
        if (py === null) py = (H * scale) / 2;
        sw = W * 1.14;
        sd = D * 1.28;
      }

      items.push({ id, x, y: py, z, rx, rotY, scale, sw, sd, tint, showFace: pose !== 'facedown' });
      if (latest) latestPos = { x, z, y: py + (D * scale) / 2 + 0.02, rotY };
    };

    // 四家牌河：复用 computeRiverTransform，确保预览模式与实时牌桌比例一致
    const placeRiver = (seat, tileSpecs) => {
      tileSpecs.forEach((spec, idx) => {
        const target = this.computeRiverTransform(seat, idx);
        let tint = [1, 1, 1];
        if (spec.ronDanger) tint = [1.0, 0.84, 0.87];
        else if (spec.tsumogiri) tint = [0.83, 0.85, 0.88];

        addTile({
          id: spec.id,
          x: target.x,
          y: target.y,
          z: target.z,
          pose: 'flat',
          rotY: target.rotY,
          scale: target.scale ?? 1,
          tint,
          latest: !!spec.latest,
        });
      });
    };

    // 雀魂式宽阔牌桌手牌站位：
    // 对家 z=-9.35（紧贴顶部，离 3 排上牌河留足 ~2.7 空隙）
    // 上家 x=-11.65，整体略偏上（留足左下头像与工具栏空间）
    // 下家 x=+11.65，整体略偏下（留足右上对家头像空间）
    const handRadius = (seat) => (seat === 2 ? 9.35 : 12.85);

    const placeHand = (seat, tileIds, { open = false, drawGap = false, shift = null } = {}) => {
      const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][seat];
      const step = W * 1.015;
      const radius = handRadius(seat);
      const total = tileIds.length;
      const cos = Math.cos(seatRot);
      const sin = Math.sin(seatRot);
      // 雀魂对角错位：上家靠上(shift=-1.45)，下家靠下(shift=-1.45，在各自局部坐标系中都是靠左/靠远端避开角位头像！)
      const autoShift = shift !== null ? shift : (seat === 3 ? -1.8 : (seat === 1 ? -1.2 : 0.4));

      tileIds.forEach((id, i) => {
        const gap = drawGap && i === total - 1 ? W * 0.42 : 0;
        const lx = (i - (total - 1) / 2) * step + gap + autoShift;
        const lz = radius;
        const wx = lx * cos + lz * sin;
        const wz = -lx * sin + lz * cos;
        addTile({
          id,
          x: wx,
          z: wz,
          pose: open ? 'flat' : 'stand',
          rotY: seatRot,
        });
      });
    };

    // 副露：四家均放在各自最远/角落侧，且与剩余手牌严格按坐标衔接，绝不重叠！
    const placeMelds = (seat, groups, startCursor) => {
      const seatRot = [0, Math.PI / 2, Math.PI, -Math.PI / 2][seat];
      const radius = seat === 0 ? 11.95 : handRadius(seat);
      const cos = Math.cos(seatRot);
      const sin = Math.sin(seatRot);
      let cursor = startCursor;

      for (const g of groups) {
        const units = [];
        if (g.kind === 'ankan') {
          units.push(
            { id: g.id, pose: 'facedown', side: false },
            { id: g.id, pose: 'flat', side: false },
            { id: g.id, pose: 'flat', side: false },
            { id: g.id, pose: 'facedown', side: false }
          );
        } else if (g.kind === 'pon') {
          units.push(
            { id: g.id, pose: 'flat', side: true },
            { id: g.id, pose: 'flat', side: false },
            { id: g.id, pose: 'flat', side: false }
          );
        } else if (g.kind === 'kan') {
          units.push(
            { id: g.id, pose: 'flat', side: true },
            { id: g.id, pose: 'flat', side: false },
            { id: g.id, pose: 'flat', side: false },
            { id: g.id, pose: 'flat', side: false }
          );
        } else if (g.kind === 'kakan') {
          units.push(
            { id: g.id, pose: 'flat', side: true, kakan: true },
            { id: g.id, pose: 'flat', side: false },
            { id: g.id, pose: 'flat', side: false }
          );
        }

        for (let k = units.length - 1; k >= 0; k--) {
          const u = units[k];
          const span = u.side ? H : W;
          const lx = cursor - span / 2;
          const lz = u.side ? radius + (H - W) / 2 : radius;
          const wx = lx * cos + lz * sin;
          const wz = -lx * sin + lz * cos;
          addTile({
            id: u.id,
            x: wx,
            z: wz,
            pose: u.pose,
            rotY: seatRot + (u.side ? Math.PI / 2 : 0),
          });
          if (u.kakan) {
            const lz2 = lz - W * 1.02;
            const wx2 = lx * cos + lz2 * sin;
            const wz2 = -lx * sin + lz2 * cos;
            addTile({
              id: u.id,
              x: wx2,
              z: wz2,
              pose: 'flat',
              rotY: seatRot + Math.PI / 2,
            });
          }
          cursor -= span + 0.03;
        }
        cursor -= 0.30;
      }
      return cursor;
    };

    const h1 = [1, 2, 4, 6, 10, 12, 14, 15, 19, 21, 22, 27, 30];
    const h2 = [0, 3, 5, 7, 9, 11, 13, 17, 18, 20, 25, 29, 32, 33];
    const h3 = [2, 3, 4, 8, 11, 12, 16, 20, 21, 23, 24, 28, 31];

    if (name === 'hidden') {
      this.setConsoleInfo({ roundLabel: '第 1 局', wallRemain: 67, activeSeat: 0, scores: ['0', '0', '0', '0'] });
      placeHand(1, h1, { open: false });
      placeHand(2, h2.slice(0, 13), { open: false });
      placeHand(3, h3, { open: false });
      placeRiver(0, [{ id: 27 }, { id: 30, tsumogiri: true }]);
      placeRiver(1, [{ id: 31 }, { id: 8 }]);
      placeRiver(2, [{ id: 29 }, { id: 0, latest: true }]);
      placeRiver(3, [{ id: 32 }, { id: 18 }]);
    } else if (name === 'open') {
      this.setConsoleInfo({ roundLabel: '第 2 局', wallRemain: 43, activeSeat: 0, scores: ['+12', '-4', '-6', '-2'] });
      placeHand(1, h1, { open: true });
      placeHand(2, h2, { open: true, drawGap: true });
      placeHand(3, h3, { open: true });
      placeRiver(0, [27, 30, 8, 17, 1, 24, 12].map((id, i) => ({ id, tsumogiri: i % 3 === 1 })));
      placeRiver(1, [31, 29, 0, 14, 22, 5, 19].map((id, i) => ({ id, tsumogiri: i % 2 === 1, latest: i === 6 })));
      placeRiver(2, [33, 28, 9, 15, 21, 4, 10].map((id, i) => ({ id, ronDanger: i === 5 })));
      placeRiver(3, [32, 26, 2, 11, 16, 25, 7].map((id, i) => ({ id, tsumogiri: i === 4 })));
    } else if (name === 'riverzoom') {
      // 1:1 复刻雀魂牌河近景对照视图（与用户提供的牌河截图同构图对比）
      this.setConsoleInfo({ roundLabel: '第 3 局', wallRemain: 21, activeSeat: 0, scores: ['+12', '-4', '-4', '-4'] });
      placeRiver(0, [28, 31, 13, 17, 33, 30, 22, 5, 24, 21, 27, 0, 3].map((id, i) => ({ id, tsumogiri: [1, 3, 6, 8, 10].includes(i) })));
      placeRiver(1, [14, 22, 21, 27, 33, 18, 12, 9, 31, 20, 15].map((id, i) => ({ id, tsumogiri: [0, 3, 5, 7, 8, 10].includes(i) })));
      placeRiver(2, [28, 30, 18, 21, 29, 29, 32, 32, 27, 13, 9, 9].map((id, i) => ({ id, tsumogiri: [1, 2, 3, 6, 7, 10].includes(i) })));
      placeRiver(3, [16, 0, 29, 32, 27, 25, 25, 16, 20, 20, 32, 0].map((id, i) => ({ id, tsumogiri: [0, 2, 4, 6, 8, 11].includes(i) })));
    } else if (name === 'fullriver') {
      this.setConsoleInfo({ roundLabel: '第 3 局', wallRemain: 4, activeSeat: 0, scores: ['+18', '-6', '-6', '-6'] });
      placeHand(1, h1, { open: true });
      placeHand(2, h2.slice(0, 13), { open: true });
      placeHand(3, h3, { open: true });
      for (let s = 0; s < 4; s++) {
        const list = [];
        for (let k = 0; k < 18; k++) {
          const id = (s * 7 + k * 5) % 34;
          list.push({
            id,
            tsumogiri: (k + s) % 3 === 0,
            ronDanger: id === 4 || id === 22,
            latest: s === 3 && k === 17,
          });
        }
        placeRiver(s, list);
      }
    } else if (name === 'melds') {
      this.setConsoleInfo({ roundLabel: '第 4 局', wallRemain: 21, activeSeat: 1, scores: ['+6', '+4', '-5', '-5'] });
      // 下家（右侧）3 组副露 + 4 张剩余手牌，严格不碰底家副露
      const end1 = placeMelds(1, [
        { kind: 'pon', id: 27 },
        { kind: 'kakan', id: 12 },
        { kind: 'ankan', id: 21 },
      ], 7.8);
      const hand1Tiles = [2, 3, 4, 15];
      placeHand(1, hand1Tiles, { open: true, shift: end1 - 0.65 - (hand1Tiles.length * W * 1.015) / 2 });

      // 对家（顶部）2 组副露 + 7 张剩余手牌
      const end2 = placeMelds(2, [
        { kind: 'kan', id: 31 },
        { kind: 'pon', id: 9 },
      ], 7.6);
      const hand2Tiles = [5, 6, 7, 19, 20, 21, 33];
      placeHand(2, hand2Tiles, { open: true, shift: end2 - 0.65 - (hand2Tiles.length * W * 1.015) / 2 });

      // 上家（左侧）2 组副露 + 7 张剩余手牌
      const end3 = placeMelds(3, [
        { kind: 'pon', id: 33 },
        { kind: 'kakan', id: 4 },
      ], 6.4);
      const hand3Tiles = [1, 2, 3, 14, 15, 16, 28];
      placeHand(3, hand3Tiles, { open: true, shift: end3 - 0.65 - (hand3Tiles.length * W * 1.015) / 2 });

      // 底家（自己）2 组副露置于右下角，对应雀魂截图 #2 的右下 3D 副露区！
      placeMelds(0, [
        { kind: 'pon', id: 32 },
        { kind: 'ankan', id: 18 },
      ], 10.1);

      for (let s = 0; s < 4; s++) {
        placeRiver(s, [0, 8, 17, 26, 29, 30, 11, 23, 6, 14, 19, 25].map((id, i) => ({
          id: (id + s * 3) % 34,
          tsumogiri: i % 3 === 2,
          latest: s === 1 && i === 11,
        })));
      }
    } else if (name === 'closeup') {
      if (!this._closeupFloor) {
        this._closeupFloor = new THREE.Mesh(
          new THREE.PlaneGeometry(30, 30).rotateX(-Math.PI / 2),
          new THREE.MeshStandardMaterial({ color: '#164b60', roughness: 0.9 })
        );
        this.scene.add(this._closeupFloor);
      }
      this._closeupFloor.visible = true;

      addTile({ id: 4, x: -2.4, z: -0.6, pose: 'stand', rotY: 0.18 });
      addTile({ id: 13, x: -1.35, z: -0.78, pose: 'stand', rotY: 0.18 });
      addTile({ id: 33, x: -0.3, z: -0.96, pose: 'stand', rotY: 0.18 });
      addTile({ id: 27, x: 1.05, z: -0.7, pose: 'stand', rotY: Math.PI - 0.32 });
      addTile({ id: 18, x: -1.1, z: 1.15, pose: 'flat', rotY: 0.08 });
      addTile({ id: 32, x: 0.05, z: 1.15, pose: 'flat', rotY: 0.08 });
      addTile({ id: 31, x: 1.55, z: 1.15, pose: 'flat', rotY: Math.PI / 2 });
      addTile({ id: 0, x: 2.85, z: 1.15, pose: 'facedown', rotY: 0.08 });
    }

    if (this._closeupFloor && name !== 'closeup') {
      this._closeupFloor.visible = false;
    }

    this._commitInstances(items);
    this.updateCamera();
    this.renderOnce();
  }

  renderOnce() {
    this.renderer.render(this.scene, this.camera);
  }

  getStats() {
    const info = this.renderer.info;
    return {
      tiles: this.activeCount,
      calls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
    };
  }
}
