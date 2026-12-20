/* ============================================================
 * 건축 장면 렌더러 — 고정 카메라의 작은 도시 쉼터
 * SVG(건축·인물) + Canvas(비·잎·아지랑이) + SVG 조명 레이어
 * 좌표계: 1240 × 800 (장면 영역 픽셀과 1:1)
 * ============================================================ */
window.WS = window.WS || {};

(function () {
  const W = 1240, H = 800;
  const GEO = {
    beamY: 348, frontDY: 132, fabL: 582, fabR: 958, spread: 42,   // 캐노피 천: 보(beam)에서 앞 프레임까지 펼쳐짐
    groundTop: 604, feetY: 712,
    coverX: [560, 980],           // 캐노피 아래(사람이 비를 피하는 범위)
    lamps: [[664, 500], [876, 500]]
  };
  WS.GEO = GEO;

  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const mix = (a, b, t) => {
    const A = hex(a), B = hex(b);
    return '#' + A.map((v, i) => Math.round(lerp(v, B[i], clamp(t))).toString(16).padStart(2, '0')).join('');
  };
  const ease = p => p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  WS.easeCanopy = ease;

  /* ---------- 배경 건물 ---------- */
  const BUILDINGS = [
    { x: -10, w: 170, top: 300, c: '#cbbba6' },
    { x: 150, w: 130, top: 240, c: '#b9a993' },
    { x: 275, w: 190, top: 290, c: '#d5c7b3' },
    { x: 460, w: 150, top: 220, c: '#c2b29c' },
    { x: 605, w: 210, top: 270, c: '#cfc1ad' },
    { x: 810, w: 140, top: 235, c: '#bcac96' },
    { x: 945, w: 175, top: 285, c: '#d2c4b0' },
    { x: 1115, w: 140, top: 250, c: '#c4b49e' }
  ];

  function windowsOf(b) {
    const out = [];
    for (let y = b.top + 22; y < 560; y += 36) {
      for (let x = b.x + 18; x + 16 < b.x + b.w - 10; x += 30) out.push({ x, y, w: 15, h: 21 });
    }
    return out;
  }

  /* ---------- 나무 ---------- */
  function treeMarkup(id, x, baseY, s) {
    const c = ['#7d9c68', '#6a8a58', '#93b07c', '#5f7f4f'];
    const blobs = [
      [0, -250, 92, 0], [-70, -205, 70, 1], [72, -210, 74, 1], [-30, -310, 64, 2],
      [44, -300, 60, 2], [0, -190, 66, 3], [-95, -260, 50, 2], [98, -262, 52, 0]
    ];
    return `<g id="${id}" transform="translate(${x} ${baseY}) scale(${s})">
      <path d="M-11,0 L-7,-150 Q-30,-190 -46,-205 M-7,-150 L-5,-215 M7,-150 Q30,-185 48,-200 M11,0 L7,-150" stroke="#6b4f3a" stroke-width="9" fill="none" stroke-linecap="round"/>
      <path d="M-12,0 L-8,-160 L8,-160 L12,0 Z" fill="#6b4f3a"/>
      <g id="${id}Crown">${blobs.map((b, i) => `<circle class="blob" data-i="${i}" cx="${b[0]}" cy="${b[1]}" r="${b[2]}" fill="${c[b[3]]}" opacity="0.96"/>`).join('')}</g>
    </g>`;
  }

  /* ---------- 사람 ---------- */
  function personMarkup() {
    const leg = (id, col) => `<g id="${id}"><line x1="0" y1="-92" x2="0" y2="-8" stroke="${col}" stroke-width="13" stroke-linecap="round"/><ellipse cx="6" cy="-4" rx="12" ry="5.5" fill="#1f242c"/></g>`;
    const arm = (id, col) => `<g id="${id}"><line x1="0" y1="-144" x2="2" y2="-90" stroke="${col}" stroke-width="11" stroke-linecap="round"/><circle cx="2" cy="-88" r="5.5" fill="#e6bf9c"/></g>`;
    return `<g id="person"><g id="personBody">
      ${leg('legB', '#283141')}
      ${arm('armB', '#b4623a')}
      ${leg('legF', '#34405a')}
      <path d="M-17,-150 Q0,-160 17,-150 L19,-90 Q0,-84 -19,-90 Z" fill="#d9824a"/>
      <path d="M-17,-150 Q0,-160 17,-150 L15,-140 Q0,-147 -15,-140 Z" fill="#c26f3c"/>
      <rect x="-5" y="-162" width="10" height="10" fill="#e6bf9c"/>
      <circle cx="3" cy="-172" r="14.5" fill="#ecc6a3"/>
      <path d="M-12,-175 Q-6,-194 12,-189 Q21,-184 18,-172 Q11,-182 -2,-180 Q-8,-178 -12,-175 Z" fill="#3a2a22"/>
      ${arm('armF', '#d9824a')}
    </g></g>`;
  }

  function build(world, lights) {
    const pave = [];
    const vp = { x: 620, y: 150 };
    for (let x0 = -400; x0 <= 1640; x0 += 120) {
      const k = (GEO.groundTop - vp.y) / (H - vp.y);
      pave.push(`<line x1="${vp.x + (x0 - vp.x) * k}" y1="${GEO.groundTop}" x2="${x0}" y2="${H}"/>`);
    }
    [632, 668, 714, 772].forEach(y => pave.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`));

    const slats = [];
    for (let x = 604; x < 936; x += 15) slats.push(`<rect x="${x}" y="430" width="11" height="214" rx="2" fill="${(x / 15) % 2 < 1 ? '#b27b4b' : '#a5703f'}"/>`);

    const clouds = [
      [140, 90, 1.0], [470, 60, 1.3], [820, 110, 1.1], [1100, 70, 0.9], [-120, 140, 1.2]
    ].map((c, i) => `<g class="cloud" data-x="${c[0]}" data-y="${c[1]}" data-s="${c[2]}" transform="translate(${c[0]} ${c[1]}) scale(${c[2]})">
        <ellipse cx="0" cy="20" rx="120" ry="34"/><ellipse cx="-50" cy="6" rx="58" ry="40"/><ellipse cx="30" cy="-6" rx="70" ry="52"/><ellipse cx="85" cy="14" rx="50" ry="34"/></g>`).join('');

    const winRects = [];
    const glowRects = [];
    BUILDINGS.forEach((b, bi) => {
      windowsOf(b).forEach((w, wi) => {
        winRects.push(`<rect x="${w.x}" y="${w.y}" width="${w.w}" height="${w.h}" rx="1.5"/>`);
        const hidden = (w.x > 560 && w.x < 985) || (w.x > 40 && w.x < 310 && w.y < 450) || (w.x > 1000 && w.y < 480);
        const lit = ((bi * 7 + wi * 13) % 5) !== 0;
        if (!hidden && lit) glowRects.push(`<rect x="${w.x}" y="${w.y}" width="${w.w}" height="${w.h}" rx="1.5" opacity="${0.55 + ((wi * 37) % 45) / 100}"/>`);
      });
    });

    world.innerHTML = `
    <defs>
      <linearGradient id="gSky" x1="0" y1="0" x2="0" y2="1"><stop id="skyTop" offset="0" stop-color="#7fb6e6"/><stop id="skyBot" offset="1" stop-color="#d9ecf7"/></linearGradient>
      <radialGradient id="gSun"><stop offset="0" stop-color="#fffbe8"/><stop offset="0.3" stop-color="#ffeeb5" stop-opacity="0.75"/><stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/></radialGradient>
      <linearGradient id="gFabric" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e4d5b8"/><stop offset="1" stop-color="#fbf6ec"/></linearGradient>
      <linearGradient id="gReflect" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.55"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
      <linearGradient id="gHedge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8aa384"/><stop offset="1" stop-color="#6f8a6a"/></linearGradient>
    </defs>
    <rect width="${W}" height="620" fill="url(#gSky)"/>
    <g id="sun" transform="translate(185 118)"><circle id="sunGlow" r="170" fill="url(#gSun)"/><circle r="40" fill="#fff4cf"/></g>
    <g id="clouds" fill="#ffffff">${clouds}</g>
    <g id="bldg">
      ${BUILDINGS.map(b => `<rect x="${b.x}" y="${b.top}" width="${b.w}" height="${600 - b.top}" fill="${b.c}"/><rect x="${b.x}" y="${b.top}" width="${b.w}" height="6" fill="#00000014"/>`).join('')}
      <g id="winDay" fill="#93a6b3" opacity="0.75">${winRects.join('')}</g>
    </g>
    <rect id="haze" width="${W}" height="610" fill="#f7e6c6" opacity="0"/>
    <ellipse id="treeSh1" cx="240" cy="640" rx="150" ry="22" fill="#2e2d37" opacity="0.2"/>
    ${treeMarkup('tree1', 170, 606, 1)}
    <rect y="562" width="${W}" height="44" fill="url(#gHedge)"/>
    <g fill="#6f8b67">${Array.from({ length: 26 }, (_, i) => `<ellipse cx="${i * 50 + 10}" cy="566" rx="34" ry="14"/>`).join('')}</g>
    <rect y="${GEO.groundTop}" width="${W}" height="${H - GEO.groundTop}" fill="#ddd6ca"/>
    <rect id="wet" y="${GEO.groundTop}" width="${W}" height="${H - GEO.groundTop}" fill="#3f434b" opacity="0"/>
    <polygon id="dryPoly" points="575,646 965,646 1020,774 520,774" fill="#ddd6ca" opacity="0"/>
    <g stroke="#c8c0b2" stroke-width="2">${pave.join('')}</g>
    <rect y="778" width="${W}" height="22" fill="#bdb5a8"/>
    <g>
      <g id="reflect" opacity="0">
        <rect x="536" y="700" width="10" height="90" fill="url(#gReflect)"/>
        <rect x="996" y="700" width="10" height="90" fill="url(#gReflect)"/>
        <rect x="160" y="640" width="22" height="120" fill="url(#gReflect)" opacity="0.5"/>
        <ellipse cx="300" cy="735" rx="90" ry="12" fill="#a9bccb" opacity="0.6"/>
        <ellipse cx="1110" cy="752" rx="110" ry="14" fill="#a9bccb" opacity="0.6"/>
        <ellipse cx="430" cy="690" rx="60" ry="8" fill="#a9bccb" opacity="0.5"/>
      </g>
    </g>
    <polygon id="shade" points="610,646 1000,646 1060,774 560,774" fill="#2b2a36" opacity="0"/>
    <ellipse id="treeSh2" cx="1120" cy="650" rx="140" ry="20" fill="#2e2d37" opacity="0.2"/>

    <!-- 쉼터 -->
    <g id="shelter">
      <rect x="592" y="330" width="9" height="324" fill="#4b5058"/>
      <rect x="940" y="330" width="9" height="324" fill="#4b5058"/>
      ${slats.join('')}
      <rect x="600" y="360" width="340" height="6" fill="#00000022"/>
      <rect x="600" y="636" width="340" height="12" fill="#5b6068"/>
      <rect x="628" y="612" width="284" height="14" rx="3" fill="#c48d57"/>
      <rect x="628" y="624" width="284" height="5" fill="#9f6c3f"/>
      <rect x="648" y="626" width="7" height="24" fill="#4b5058"/>
      <rect x="885" y="626" width="7" height="24" fill="#4b5058"/>
      <rect x="566" y="322" width="408" height="18" rx="3" fill="#b9824f"/>
      <rect x="566" y="336" width="408" height="5" fill="#8f5f35"/>
    </g>
    <line x1="582" y1="350" x2="540" y2="482" stroke="#5a5f66" stroke-width="6" stroke-linecap="round"/>
    <line x1="958" y1="350" x2="1000" y2="482" stroke="#5a5f66" stroke-width="6" stroke-linecap="round"/>
    <polygon id="fabric" points="582,348 958,348 958,348 582,348" fill="url(#gFabric)" stroke="#cdbd9d" stroke-width="2"/>
    <g id="stripes" stroke="#e0cfae" stroke-width="7" opacity="0"></g>
    <path id="valance" d="" fill="#d5674a"/>
    <rect x="574" y="338" width="392" height="18" rx="9" fill="#cfd2d6" stroke="#80858c" stroke-width="2"/>
    <line x1="540" y1="482" x2="1000" y2="482" stroke="#4b5058" stroke-width="5"/>

    ${GEO.lamps.map(([x, y]) => `<g><line x1="${x}" y1="482" x2="${x}" y2="${y - 6}" stroke="#4b5058" stroke-width="3"/><path d="M${x - 13},${y} L${x - 8},${y - 10} L${x + 8},${y - 10} L${x + 13},${y} Z" fill="#3f444b"/><ellipse class="bulb" cx="${x}" cy="${y + 1}" rx="9" ry="3" fill="#d9d4c6"/></g>`).join('')}

    <ellipse id="pShadow" cx="0" cy="${GEO.feetY + 2}" rx="44" ry="9" fill="#2b2a36" opacity="0.3"/>
    ${personMarkup()}

    <rect x="536" y="480" width="8" height="294" fill="#4b5058"/><rect x="528" y="770" width="24" height="7" fill="#3a3e45"/>
    <rect x="996" y="480" width="8" height="294" fill="#4b5058"/><rect x="988" y="770" width="24" height="7" fill="#3a3e45"/>
    ${treeMarkup('tree2', 1150, 610, 1.08)}
    <rect id="night" width="${W}" height="${H}" fill="#0d1838" opacity="0"/>
    `;

    lights.innerHTML = `
    <defs>
      <linearGradient id="gCone" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd99a" stop-opacity="0.75"/><stop offset="1" stop-color="#ffd99a" stop-opacity="0"/></linearGradient>
      <radialGradient id="gPool"><stop offset="0" stop-color="#ffd99a" stop-opacity="0.85"/><stop offset="1" stop-color="#ffd99a" stop-opacity="0"/></radialGradient>
      <radialGradient id="gBulb"><stop offset="0" stop-color="#fff6dc"/><stop offset="1" stop-color="#ffd99a" stop-opacity="0"/></radialGradient>
    </defs>
    <g id="winGlow" fill="#ffcf85" opacity="0">${glowRects.join('')}</g>
    <g id="lampGlow" opacity="0">
      ${GEO.lamps.map(([x, y]) => `
        <polygon points="${x - 9},${y + 2} ${x + 9},${y + 2} ${x + 72},740 ${x - 72},740" fill="url(#gCone)"/>
        <ellipse cx="${x}" cy="724" rx="120" ry="30" fill="url(#gPool)"/>
        <circle cx="${x}" cy="${y + 2}" r="26" fill="url(#gBulb)"/>`).join('')}
    </g>`;

    const q = id => world.querySelector('#' + id);
    return {
      skyTop: q('skyTop'), skyBot: q('skyBot'), sun: q('sun'), sunGlow: q('sunGlow'),
      clouds: [...world.querySelectorAll('.cloud')], cloudsG: q('clouds'), haze: q('haze'),
      winDay: q('winDay'), wet: q('wet'), reflect: q('reflect'), dryPoly: q('dryPoly'), shade: q('shade'),
      treeSh1: q('treeSh1'), treeSh2: q('treeSh2'),
      tree1: q('tree1'), tree2: q('tree2'),
      blobs1: [...q('tree1Crown').children], blobs2: [...q('tree2Crown').children],
      fabric: q('fabric'), stripes: q('stripes'), valance: q('valance'),
      person: q('person'), body: q('personBody'), legF: q('legF'), legB: q('legB'), armF: q('armF'), armB: q('armB'),
      pShadow: q('pShadow'),
      bulbs: [...world.querySelectorAll('.bulb')],
      night: q('night'),
      winGlow: lights.querySelector('#winGlow'), lampGlow: lights.querySelector('#lampGlow')
    };
  }

  /* ---------- 파티클(비·잎·아지랑이) ---------- */
  class FX {
    constructor(canvas) {
      this.c = canvas; this.ctx = canvas.getContext('2d');
      this.drops = []; this.splash = []; this.leaves = [];
      this.ratio = 1; this.resize(1);
      for (let i = 0; i < (WS.LOW_POWER ? 300 : 520); i++) this.drops.push(this.newDrop(true));
    }
    resize(r) {
      r = Math.max(1, Math.min(WS.LOW_POWER ? 1.25 : 2, r));
      if (r === this.ratio && this.c.width) return;
      this.ratio = r; this.c.width = Math.round(W * r); this.c.height = Math.round(H * r);
    }
    newDrop(any) {
      return { x: Math.random() * (W + 300) - 150, y: any ? Math.random() * H : -20 - Math.random() * 120,
        len: 16 + Math.random() * 16, v: 950 + Math.random() * 450, ground: 612 + Math.random() * 186, alive: true };
    }
    step(dt, st) {
      const { rainVis, wind, ext, heat, t } = st;
      const ctx = this.ctx; const r = this.ratio;
      ctx.setTransform(r, 0, 0, r, 0, 0);
      ctx.clearRect(0, 0, W, H);

      /* 아지랑이 */
      if (heat > 0.45) {
        ctx.strokeStyle = `rgba(255,250,235,${(heat - 0.45) * 0.35})`;
        ctx.lineWidth = 2;
        for (let i = 0; i < 6; i++) {
          const y0 = 640 + i * 22 - ((t * 18 + i * 13) % 26);
          ctx.beginPath();
          for (let x = 0; x <= W; x += 20) {
            const y = y0 + Math.sin(x / 38 + t * 2.2 + i) * 3;
            x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      /* 비 */
      const n = Math.round(this.drops.length * rainVis);
      const vx = wind * 15;
      const fl = GEO.fabL - GEO.spread * ext, fr = GEO.fabR + GEO.spread * ext;
      ctx.strokeStyle = 'rgba(214,226,240,0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const d = this.drops[i];
        d.y += d.v * dt; d.x += vx * dt;
        let dead = false;
        if (ext > 0.25 && d.x > fl && d.x < fr && d.y > GEO.beamY + 2) {
          dead = true;
          if (Math.random() < 0.35) this.splash.push({ x: d.x, y: GEO.beamY + Math.random() * GEO.frontDY * ext, a: 0.7, r: 1.5 });
        } else if (d.y > d.ground) {
          dead = true;
          if (Math.random() < 0.6) this.splash.push({ x: d.x, y: d.ground, a: 0.8, r: 2 });
        }
        if (dead) { Object.assign(d, this.newDrop(false)); continue; }
        const k = d.len / d.v;
        ctx.moveTo(d.x, d.y); ctx.lineTo(d.x - vx * k, d.y - d.len);
      }
      ctx.stroke();
      ctx.strokeStyle = 'rgba(230,238,248,0.8)';
      for (let i = this.splash.length - 1; i >= 0; i--) {
        const s = this.splash[i];
        s.a -= dt * 3.2; s.r += dt * 26;
        if (s.a <= 0) { this.splash.splice(i, 1); continue; }
        ctx.globalAlpha = s.a; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.ellipse(s.x, s.y, s.r, s.r * 0.3, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;

      /* 떨어진 잎 (강풍) */
      const want = Math.round(clamp((wind - 4.5) / 9) * 46);
      if (this.leaves.length < want && Math.random() < 0.6) {
        const fromTree = Math.random() < 0.6;
        const src = Math.random() < 0.5 ? [170, 360] : [1150, 360];
        this.leaves.push({
          x: fromTree ? src[0] + (Math.random() - 0.5) * 160 : -20,
          y: fromTree ? src[1] + (Math.random() - 0.5) * 120 : 420 + Math.random() * 330,
          vx: 0, vy: 0, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 9,
          s: 5 + Math.random() * 5, c: ['#9a8a3c', '#7d9c68', '#b0873f', '#6a8a58'][i4()],
          ph: Math.random() * 6, ground: 620 + Math.random() * 170
        });
      }
      for (let i = this.leaves.length - 1; i >= 0; i--) {
        const L = this.leaves[i];
        L.vx = lerp(L.vx, wind * 30 * (0.7 + 0.6 * Math.sin(L.ph + t)), 0.06);
        L.vy = Math.sin(t * 3 + L.ph) * 60 + 40;
        L.x += L.vx * dt; L.y += L.vy * dt; L.rot += L.vr * dt;
        if (L.y > L.ground) L.y = L.ground;
        if (L.x > W + 30 || (wind < 3 && L.y >= L.ground && Math.random() < 0.01)) { this.leaves.splice(i, 1); continue; }
        ctx.save(); ctx.translate(L.x, L.y); ctx.rotate(L.rot);
        ctx.fillStyle = L.c; ctx.beginPath(); ctx.ellipse(0, 0, L.s, L.s * 0.45, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
    }
  }
  function i4() { return Math.floor(Math.random() * 4); }

  /* ---------- 렌더 ---------- */
  // 값이 바뀔 때만 속성을 갱신 (불필요한 다시 그리기 방지)
  const setA = (el, k, v) => { const key = '_' + k; if (el[key] !== v) { el.setAttribute(k, v); el[key] = v; } };

  class Scene {
    constructor(world, lights, canvas) {
      this.el = build(world, lights);
      this.fx = new FX(canvas);
      this.world = world; this.canvas = canvas;
      this.cloudX = this.el.clouds.map(c => parseFloat(c.dataset.x));
    }

    render(st, dt) {
      const e = this.el;
      const { cloud, rainVis, wet, dim, heat, shadow, wind, t } = st;
      const ext = ease(st.canopyP);

      /* 하늘 */
      let top = mix('#7fb6e6', '#9ec4df', heat), bot = mix('#d9ecf7', '#fbe6c3', heat);
      top = mix(top, '#6c7682', cloud); bot = mix(bot, '#a7b0b8', cloud);
      setA(e.skyTop, 'stop-color', top); setA(e.skyBot, 'stop-color', bot);
      setA(e.sun, 'opacity', ((1 - cloud) * (1 - dim * 0.9)).toFixed(3));
      setA(e.sunGlow, 'r', (150 + heat * 120).toFixed(1));
      setA(e.haze, 'opacity', (heat * 0.28).toFixed(3));
      setA(e.cloudsG, 'fill', mix('#ffffff', '#8a939c', cloud));
      const cop = (0.35 + cloud * 0.65).toFixed(2);
      e.clouds.forEach((c, i) => {
        this.cloudX[i] += dt * (6 + i * 1.5) * (1 + wind / 4);
        if (this.cloudX[i] > W + 180) this.cloudX[i] = -260;
        const tr = `translate(${Math.round(this.cloudX[i])} ${c.dataset.y}) scale(${(parseFloat(c.dataset.s) * (1 + cloud * 0.35)).toFixed(2)})`;
        if (c._tr !== tr) { c.setAttribute('transform', tr); c._tr = tr; }
        if (c._op !== cop) { c.setAttribute('opacity', cop); c._op = cop; }
      });

      /* 지면 */
      setA(e.wet, 'opacity', (wet * 0.42).toFixed(3));
      setA(e.reflect, 'opacity', (wet * 0.75).toFixed(3));
      setA(e.dryPoly, 'opacity', (ext * 0.92 * Math.min(1, wet * 2.4)).toFixed(3));
      setA(e.shade, 'opacity', (shadow * ext * 0.5).toFixed(3));
      setA(e.treeSh1, 'opacity', (shadow * 0.3).toFixed(3));
      setA(e.treeSh2, 'opacity', (shadow * 0.3).toFixed(3));

      /* 나무 흔들림 */
      // 나무 전체가 흔들림 (잎 덩어리별 개별 갱신은 모바일에서 무거워 제거)
      const sway = (k, ph) => (wind * 0.35 + Math.sin(t * (1.1 + wind * 0.12) + ph) * (0.6 + wind * 0.42) + (wind > 6 ? Math.sin(t * 5.3 + ph) * (wind - 6) * 0.12 : 0)) * k;
      const a1 = sway(0.5, 0).toFixed(1), a2 = sway(0.45, 1.3).toFixed(1);
      if (this._a1 !== a1) { e.tree1.setAttribute('transform', `translate(170 606) rotate(${a1})`); this._a1 = a1; }
      if (this._a2 !== a2) { e.tree2.setAttribute('transform', `translate(1150 610) scale(1.08) rotate(${a2})`); this._a2 = a2; }

      /* 캐노피 천 */
      const dx = GEO.spread * ext, dy = GEO.frontDY * ext;
      const L = GEO.fabL, R = GEO.fabR, Y = GEO.beamY;
      setA(e.fabric, 'points', `${L},${Y} ${R},${Y} ${R + dx},${Y + dy} ${L - dx},${Y + dy}`);
      setA(e.fabric, 'opacity', ext < 0.02 ? 0 : 1);
      let s = '';
      for (let i = 1; i < 6; i++) {
        const u = i / 6, x0 = lerp(L, R, u), x1 = lerp(L - dx, R + dx, u);
        s += `<line x1="${x0}" y1="${Y + 1}" x2="${x1.toFixed(1)}" y2="${(Y + dy - 1).toFixed(1)}"/>`;
      }
      if (e._stripes !== s) { e.stripes.innerHTML = s; e._stripes = s; }
      setA(e.stripes, 'opacity', ext.toFixed(3));
      if (ext > 0.02) {
        const yb = Y + dy, h = 16 * Math.min(1, ext * 1.4);
        let d = `M${L - dx},${yb} L${R + dx},${yb} L${R + dx},${yb + h}`;
        const n = 14;
        for (let i = n; i >= 0; i--) {
          const x = lerp(L - dx, R + dx, i / n);
          d += ` Q${(x + (R - L + 2 * dx) / n / 2).toFixed(1)},${(yb + h + 7 * ext).toFixed(1)} ${x.toFixed(1)},${(yb + h).toFixed(1)}`;
        }
        setA(e.valance, 'd', d + ' Z');
        const flap = wind > 4 ? Math.sin(t * 9) * Math.min(4, (wind - 4) * 0.5) : 0;
        setA(e.valance, 'transform', `translate(0 ${flap.toFixed(2)})`);
      } else setA(e.valance, 'd', '');


      /* 조명 */
      const ll = st.lightLevel.toFixed(2), wg = (clamp((dim - 0.3) / 0.7) * 0.9).toFixed(2), wd = (0.75 * (1 - dim)).toFixed(2);
      if (this._ll !== ll) { e.lampGlow.setAttribute('opacity', ll); e.bulbs.forEach(b => b.setAttribute('fill', mix('#d9d4c6', '#fff3cf', st.lightLevel))); this._ll = ll; }
      if (this._wg !== wg) { e.winGlow.setAttribute('opacity', wg); this._wg = wg; }
      if (this._wd !== wd) { e.winDay.setAttribute('opacity', wd); this._wd = wd; }

      /* 사람 */
      const P = st.person;
      const bob = P.moving ? -Math.abs(Math.sin(P.phase)) * 3 : 0;
      setA(e.person, 'transform', `translate(${P.x.toFixed(1)} ${(GEO.feetY + bob).toFixed(1)}) scale(${P.dir} 1)`);
      const swing = P.moving ? Math.sin(P.phase) : 0;
      setA(e.legF, 'transform', `rotate(${(swing * 24).toFixed(1)} 0 -92)`);
      setA(e.legB, 'transform', `rotate(${(-swing * 24).toFixed(1)} 0 -92)`);
      setA(e.armB, 'transform', `rotate(${(swing * 20).toFixed(1)} 0 -144)`);
      const shield = P.pose === 'shield';
      setA(e.armF, 'transform', shield ? 'rotate(-158 0 -144)' : `rotate(${(-swing * 20).toFixed(1)} 0 -144)`);
      setA(e.body, 'transform', shield ? 'rotate(7 0 0)' : 'rotate(0)');
      setA(e.pShadow, 'cx', (P.x + 26 * shadow).toFixed(1));
      setA(e.pShadow, 'rx', (34 + 22 * shadow).toFixed(1));
      setA(e.pShadow, 'opacity', (0.12 + shadow * 0.28).toFixed(3));

      /* 해질녘: 무거운 CSS 필터 대신 반투명 어둠 레이어 (모바일 부담 감소) */
      const nq = Math.round(dim * 50) / 50;
      if (this._n !== nq) { e.night.setAttribute('opacity', (nq * 0.58).toFixed(3)); this.canvas.style.opacity = (1 - nq * 0.45).toFixed(2); this._n = nq; }

      this.fx.step(dt, { rainVis, wind, ext, heat, t });
    }
  }

  WS.Scene = Scene;
})();
