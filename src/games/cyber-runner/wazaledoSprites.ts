/**
 * Professional 2.5D canvas sprites for Wazaledo (Cyber Runner).
 * Filled shaded figures — player with weapon, enemies, animals, corpses.
 */

export type EnemyKind = 'crawler' | 'hunter' | 'titan' | 'wolf' | 'boar' | 'hawk';

export interface CorpseSprite {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: EnemyKind | 'human';
  color: string;
  life: number;
  maxLife: number;
  flip?: boolean;
}

function shade(hex: string, amount: number): string {
  const n = hex.replace('#', '');
  if (n.length !== 6) return hex;
  const r = Math.max(0, Math.min(255, parseInt(n.slice(0, 2), 16) + amount));
  const g = Math.max(0, Math.min(255, parseInt(n.slice(2, 4), 16) + amount));
  const b = Math.max(0, Math.min(255, parseInt(n.slice(4, 6), 16) + amount));
  return `rgb(${r},${g},${b})`;
}

function ellipse(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill: string
) {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Stylized 2.5D humanoid with depth shading */
export function drawHumanoid(
  ctx: CanvasRenderingContext2D,
  opts: {
    x: number;
    y: number;
    w: number;
    h: number;
    color: string;
    anim: number;
    facing?: 1 | -1;
    state?: string;
    isPlayer?: boolean;
    skin?: string;
  }
) {
  const { x, y, w, h, color, anim, facing = 1, state = 'run', isPlayer } = opts;
  const cx = x + w / 2;
  const scale = h / 64;
  const swing = Math.sin(anim) * (state === 'slide' ? 0.2 : 1);
  const crouch = state === 'slide' ? 0.55 : 1;

  ctx.save();
  ctx.translate(cx, y + h);
  ctx.scale(facing, 1);

  // Ground contact shadow
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.ellipse(0, -2, 14 * scale, 4 * scale, 0, 0, Math.PI * 2);
  ctx.fill();

  const bodyColor = color;
  const dark = shade(bodyColor, -35);
  const light = shade(bodyColor, 40);
  const skin = opts.skin || (isPlayer ? '#e8b896' : '#c4a484');

  // Legs
  const hipY = -18 * scale * crouch;
  const legLen = 16 * scale * crouch;
  [-1, 1].forEach((side, i) => {
    const phase = swing * side * (i === 0 ? 1 : -1);
    const kneeX = side * 5 * scale + phase * 8 * scale;
    const footX = side * 6 * scale + phase * 12 * scale;
    ctx.strokeStyle = dark;
    ctx.lineWidth = 5.5 * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(side * 4 * scale, hipY);
    ctx.lineTo(kneeX, hipY + legLen * 0.55);
    ctx.lineTo(footX, hipY + legLen);
    ctx.stroke();
    // Boot
    ellipse(ctx, footX + 2 * scale, hipY + legLen + 1, 5 * scale, 2.2 * scale, '#1f2937');
  });

  // Torso (rounded rect / capsule look)
  const torsoH = 22 * scale * crouch;
  const torsoW = 14 * scale;
  const torsoTop = hipY - torsoH;
  const grad = ctx.createLinearGradient(-torsoW, torsoTop, torsoW, hipY);
  grad.addColorStop(0, light);
  grad.addColorStop(0.45, bodyColor);
  grad.addColorStop(1, dark);
  ctx.fillStyle = grad;
  const rx = 5 * scale;
  const tx = -torsoW / 2;
  const ty = torsoTop;
  ctx.beginPath();
  ctx.moveTo(tx + rx, ty);
  ctx.lineTo(tx + torsoW - rx, ty);
  ctx.quadraticCurveTo(tx + torsoW, ty, tx + torsoW, ty + rx);
  ctx.lineTo(tx + torsoW, ty + torsoH - rx);
  ctx.quadraticCurveTo(tx + torsoW, ty + torsoH, tx + torsoW - rx, ty + torsoH);
  ctx.lineTo(tx + rx, ty + torsoH);
  ctx.quadraticCurveTo(tx, ty + torsoH, tx, ty + torsoH - rx);
  ctx.lineTo(tx, ty + rx);
  ctx.quadraticCurveTo(tx, ty, tx + rx, ty);
  ctx.closePath();
  ctx.fill();

  // Belt
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(-torsoW / 2, hipY - 3 * scale, torsoW, 3 * scale);

  // Arms
  const shoulderY = torsoTop + 4 * scale;
  const armSwing = state === 'slash' ? 1.4 : swing;
  // Back arm
  ctx.strokeStyle = skin;
  ctx.lineWidth = 4 * scale;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-5 * scale, shoulderY);
  ctx.lineTo(-10 * scale - armSwing * 6 * scale, shoulderY + 12 * scale);
  ctx.stroke();

  // Front arm (weapon hand)
  ctx.beginPath();
  ctx.moveTo(5 * scale, shoulderY);
  if (state === 'slash') {
    ctx.lineTo(18 * scale, shoulderY - 4 * scale);
  } else if (state === 'slide') {
    ctx.lineTo(12 * scale, shoulderY + 8 * scale);
  } else {
    ctx.lineTo(12 * scale + armSwing * 5 * scale, shoulderY + 10 * scale);
  }
  ctx.stroke();

  // Head
  const headY = torsoTop - 8 * scale;
  ellipse(ctx, 0, headY, 7.5 * scale, 8 * scale, skin);
  // Hair / helmet
  ctx.fillStyle = isPlayer ? '#0f172a' : dark;
  ctx.beginPath();
  ctx.ellipse(0, headY - 3 * scale, 7.8 * scale, 5.5 * scale, 0, Math.PI, 0);
  ctx.fill();
  // Eye glow
  ctx.fillStyle = isPlayer ? '#38bdf8' : '#fef3c7';
  ctx.beginPath();
  ctx.arc(3 * scale, headY, 1.6 * scale, 0, Math.PI * 2);
  ctx.fill();

  // Weapon
  if (state === 'slash') {
    drawBlade(ctx, 16 * scale, shoulderY - 6 * scale, scale, anim);
  } else {
    drawBlade(ctx, 14 * scale, shoulderY + 6 * scale, scale * 0.9, anim, true);
  }

  // Shoulder armor for player
  if (isPlayer) {
    ctx.fillStyle = '#94a3b8';
    ellipse(ctx, 6 * scale, shoulderY, 4 * scale, 3 * scale, '#94a3b8');
    ellipse(ctx, -6 * scale, shoulderY, 3.5 * scale, 2.8 * scale, '#64748b');
  }

  ctx.restore();
}

export function drawBlade(
  ctx: CanvasRenderingContext2D,
  hx: number,
  hy: number,
  scale: number,
  anim: number,
  idle = false
) {
  ctx.save();
  ctx.translate(hx, hy);
  const angle = idle ? -0.55 : -0.2 + Math.sin(anim * 2) * 0.15;
  ctx.rotate(angle);

  // Hilt
  ctx.fillStyle = '#78350f';
  ctx.fillRect(-2 * scale, -2 * scale, 4 * scale, 8 * scale);
  ctx.fillStyle = '#fbbf24';
  ctx.fillRect(-4 * scale, -3 * scale, 8 * scale, 2.5 * scale);

  // Blade body with metal gradient
  const len = 28 * scale;
  const grad = ctx.createLinearGradient(0, 0, 0, -len);
  grad.addColorStop(0, '#e2e8f0');
  grad.addColorStop(0.5, '#f8fafc');
  grad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-2.2 * scale, -2 * scale);
  ctx.lineTo(2.2 * scale, -2 * scale);
  ctx.lineTo(1.2 * scale, -len);
  ctx.lineTo(0, -len - 4 * scale);
  ctx.lineTo(-1.2 * scale, -len);
  ctx.closePath();
  ctx.fill();

  // Edge highlight
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0.5 * scale, -4 * scale);
  ctx.lineTo(0.2 * scale, -len);
  ctx.stroke();

  // Glow
  ctx.shadowBlur = 12;
  ctx.shadowColor = '#f97316';
  ctx.strokeStyle = 'rgba(249,115,22,0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -4 * scale);
  ctx.lineTo(0, -len);
  ctx.stroke();
  ctx.restore();
}

export function drawGunBullet(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
) {
  ctx.save();
  ctx.shadowBlur = 14;
  ctx.shadowColor = color;
  const grad = ctx.createLinearGradient(x, y, x + w, y);
  grad.addColorStop(0, '#fff7ed');
  grad.addColorStop(0.35, color);
  grad.addColorStop(1, '#7c2d12');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(x + h / 2, y - h / 2);
  ctx.lineTo(x + w - h / 2, y - h / 2);
  ctx.arc(x + w - h / 2, y, h / 2, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + h / 2, y + h / 2);
  ctx.arc(x + h / 2, y, h / 2, Math.PI / 2, -Math.PI / 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x + w * 0.15, y - h * 0.2, w * 0.35, h * 0.4);
  ctx.restore();
}

export function drawAnimal(
  ctx: CanvasRenderingContext2D,
  opts: {
    x: number;
    y: number;
    w: number;
    h: number;
    kind: 'wolf' | 'boar' | 'hawk';
    color: string;
    anim: number;
  }
) {
  const { x, y, w, h, kind, color, anim } = opts;
  const cx = x + w / 2;
  const cy = y + h * 0.55;
  const s = h / 48;
  const bounce = Math.sin(anim * 1.4) * 2 * s;

  ctx.save();
  ctx.translate(cx, cy + bounce);

  // Shadow
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.ellipse(0, h * 0.42, 16 * s, 4 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  if (kind === 'hawk') {
    // Wings
    const flap = Math.sin(anim * 3) * 0.35;
    ctx.fillStyle = shade(color, -20);
    ctx.beginPath();
    ctx.ellipse(-16 * s, -4 * s, 14 * s, 5 * s, -0.4 - flap, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(16 * s, -4 * s, 14 * s, 5 * s, 0.4 + flap, 0, Math.PI * 2);
    ctx.fill();
    ellipse(ctx, 0, 0, 8 * s, 6 * s, color);
    ellipse(ctx, 8 * s, -2 * s, 5 * s, 4 * s, shade(color, 25));
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.moveTo(12 * s, -2 * s);
    ctx.lineTo(18 * s, 0);
    ctx.lineTo(12 * s, 2 * s);
    ctx.fill();
  } else if (kind === 'boar') {
    ellipse(ctx, 0, 2 * s, 16 * s, 10 * s, color);
    ellipse(ctx, 14 * s, 0, 8 * s, 7 * s, shade(color, 20));
    // Tusks
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.5 * s;
    ctx.beginPath();
    ctx.moveTo(18 * s, 4 * s);
    ctx.quadraticCurveTo(24 * s, 8 * s, 20 * s, 12 * s);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(16 * s, 6 * s);
    ctx.quadraticCurveTo(22 * s, 10 * s, 18 * s, 14 * s);
    ctx.stroke();
    // Legs
    ctx.fillStyle = shade(color, -40);
    [-10, -2, 4, 12].forEach((lx) => {
      ctx.fillRect(lx * s, 10 * s, 3.5 * s, 10 * s);
    });
  } else {
    // Wolf
    ellipse(ctx, 0, 2 * s, 15 * s, 9 * s, color);
    ellipse(ctx, 14 * s, -2 * s, 7 * s, 6 * s, shade(color, 15));
    // Ears
    ctx.fillStyle = shade(color, -30);
    ctx.beginPath();
    ctx.moveTo(10 * s, -8 * s);
    ctx.lineTo(14 * s, -16 * s);
    ctx.lineTo(16 * s, -6 * s);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(16 * s, -7 * s);
    ctx.lineTo(20 * s, -15 * s);
    ctx.lineTo(22 * s, -5 * s);
    ctx.fill();
    // Tail
    ctx.strokeStyle = color;
    ctx.lineWidth = 4 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-14 * s, 0);
    ctx.quadraticCurveTo(-22 * s, -8 * s + Math.sin(anim) * 4 * s, -18 * s, -14 * s);
    ctx.stroke();
    // Legs
    ctx.fillStyle = shade(color, -35);
    [-8, -1, 5, 11].forEach((lx, i) => {
      const lift = Math.sin(anim + i) * 3 * s;
      ctx.fillRect(lx * s, 8 * s - lift, 3 * s, 12 * s + lift);
    });
    // Eye
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.arc(16 * s, -3 * s, 1.8 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export function drawCorpse(
  ctx: CanvasRenderingContext2D,
  corpse: CorpseSprite
) {
  const alpha = Math.max(0, Math.min(1, corpse.life / Math.max(0.2, corpse.maxLife * 0.35)));
  ctx.save();
  ctx.globalAlpha = alpha;
  const cx = corpse.x + corpse.width / 2;
  const cy = corpse.y + corpse.height * 0.72;
  const s = corpse.height / 50;

  // Pool
  ctx.fillStyle = 'rgba(127, 29, 29, 0.45)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 6 * s, 18 * s, 5 * s, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(cx, cy);
  ctx.rotate(corpse.flip ? -1.15 : 1.05);

  if (corpse.kind === 'wolf' || corpse.kind === 'boar' || corpse.kind === 'hawk') {
    drawAnimal(ctx, {
      x: -corpse.width / 2,
      y: -corpse.height / 2,
      w: corpse.width,
      h: corpse.height * 0.7,
      kind: corpse.kind,
      color: corpse.color,
      anim: 0,
    });
  } else {
    // Fallen humanoid silhouette
    ctx.fillStyle = shade(corpse.color, -20);
    ctx.beginPath();
    ctx.ellipse(0, 0, 16 * s, 7 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ellipse(ctx, 14 * s, -2 * s, 6 * s, 5.5 * s, '#c4a484');
    ctx.strokeStyle = shade(corpse.color, -40);
    ctx.lineWidth = 3 * s;
    ctx.beginPath();
    ctx.moveTo(-4 * s, 2 * s);
    ctx.lineTo(-18 * s, 8 * s);
    ctx.moveTo(2 * s, 4 * s);
    ctx.lineTo(10 * s, 14 * s);
    ctx.stroke();
  }

  ctx.restore();
}

export function drawSlashArc(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  anim: number
) {
  ctx.save();
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 7;
  ctx.shadowBlur = 16;
  ctx.shadowColor = '#f97316';
  ctx.beginPath();
  ctx.arc(px + 18, py, 46 + Math.sin(anim) * 4, -Math.PI / 3, Math.PI / 2.2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(px + 18, py, 40, -Math.PI / 3.2, Math.PI / 2.4);
  ctx.stroke();
  ctx.restore();
}

export function pickEnemyVariant(phase: number, rand: number): {
  type: EnemyKind;
  hp: number;
  color: string;
  height: number;
  width: number;
  speed: number;
} {
  // Mix animals into later phases; keep humanoids early
  if (phase >= 2 && rand > 0.72) {
    return {
      type: 'wolf',
      hp: 55,
      color: '#64748b',
      height: 48,
      width: 56,
      speed: -2.2,
    };
  }
  if (phase >= 3 && rand > 0.55 && rand <= 0.72) {
    return {
      type: 'boar',
      hp: 80,
      color: '#78716c',
      height: 46,
      width: 58,
      speed: -1.5,
    };
  }
  if (phase >= 4 && rand > 0.4 && rand <= 0.55) {
    return {
      type: 'hawk',
      hp: 35,
      color: '#92400e',
      height: 40,
      width: 52,
      speed: -2.6,
    };
  }
  if (phase > 2 && rand > 0.82) {
    return { type: 'titan', hp: 100, color: '#ef4444', height: 78, width: 44, speed: -0.7 };
  }
  if (phase > 1 && rand > 0.45) {
    return { type: 'hunter', hp: 60, color: '#f59e0b', height: 62, width: 34, speed: -2.0 };
  }
  return { type: 'crawler', hp: 40, color: '#06b6d4', height: 58, width: 32, speed: -1.4 };
}
