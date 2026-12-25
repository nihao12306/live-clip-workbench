(() => {
  "use strict";

  const clamp = value => Math.max(0, Math.min(1, value));
  const phase = (value, from, to) => clamp((value - from) / (to - from));
  const ease = value => 1 - (1 - clamp(value)) ** 3;
  const smooth = value => clamp(value) ** 2 * (3 - 2 * clamp(value));
  const fade = (value, from, to) => 1 - phase(value, from, to);
  const noise = seed => {
    const value = Math.sin(seed * 91.753 + 35.33) * 43758.5453;
    return value - Math.floor(value);
  };
  const split = new Intl.Segmenter("zh-CN", { granularity: "grapheme" });

  // 录屏动效只接管动作，字色从同一份原生文字节点读取。
  function readInk(label, base) {
    const tones = [];
    let keep = false;
    const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const {nodeValue, parentElement} = walker.currentNode;
      const color = parentElement === label ? base : getComputedStyle(parentElement).color;
      keep ||= color !== base;
      for (let node = parentElement; node && node !== label; node = node.parentElement) {
        if (node.style.color) { keep = true; break; }
      }
      for (let offset = 0; offset < nodeValue.length; offset++) tones.push(color);
    }
    return {base, tones, keep};
  }

  function create(canvas, id) {
    const ctx = canvas.getContext("2d");
    const { width, height } = canvas;
    const stamp = document.createElement("canvas");
    stamp.width = width;
    stamp.height = height;
    const ink = stamp.getContext("2d", { willReadFrequently: true });
    let em, left, right, top, bottom, baseline, glyphs, sparks, paint;
    let textWidth, middle, font, baseInk, keepInk;

    function placeText(value, layout) {
      const letters = Array.from(split.segment(value));
      em = layout.size;
      font = layout.font;
      baseInk = layout.color;
      keepInk = layout.ink?.keep;
      ctx.font = font;
      const bounds = ctx.measureText(value);
      const ascent = bounds.actualBoundingBoxAscent || em * .77;
      const descent = bounds.actualBoundingBoxDescent || 0;
      const widths = letters.map(({segment}) => ctx.measureText(segment).width);
      textWidth = widths.reduce((acc, w) => acc + w, 0);
      middle = width * .5;
      left = middle - textWidth * .5;
      right = middle + textWidth * .5;
      baseline = layout.baseline;
      top = baseline - ascent;
      bottom = baseline + descent;
      let next = left;
      glyphs = letters.flatMap(({segment: glyph, index: offset}, index) => {
        const x = next + widths[index] / 2;
        next += widths[index];
        return glyph.trim() ? [{ glyph, x, index, color: layout.ink?.tones[offset] ?? baseInk }] : [];
      });
      ink.clearRect(0, 0, width, height);
      ink.font = font;
      ink.textAlign = "center";
      for (const letter of glyphs) {
        ink.fillStyle = letter.color;
        ink.fillText(letter.glyph, letter.x, baseline);
      }
      if (id !== "spray" && id !== "dissolve" && id !== "bloom-ink") return;
      sparks = Array.from({ length: 23 }, (_, k) => ({
        x: left + noise(k + 40) * textWidth,
        y: top - .22 * em + noise(k + 71) * (bottom - top + .44 * em),
        size: (.025 + noise(k + 121) * .078) * em,
        rate: 1 + Math.floor(noise(k + 200) * 3),
      }));
      const area = {
        x: Math.max(0, Math.floor(left - em * .1)),
        y: Math.max(0, Math.floor(top - em * .1)),
        right: Math.min(width, Math.ceil(right + em * .1)),
        bottom: Math.min(height, Math.ceil(bottom + em * .1)),
      };
      const scanWidth = area.right - area.x;
      const scanHeight = area.bottom - area.y;
      const pixels = ink.getImageData(area.x, area.y, scanWidth, scanHeight).data;
      const cell = Math.max(2, Math.round(em * .04));
      paint = [];
      for (let y = 0; y < scanHeight - cell; y += cell) {
        for (let x = 0; x < scanWidth - cell; x += cell) {
          const pixel = ((y + (cell >> 1)) * scanWidth + x + (cell >> 1)) * 4;
          const alpha = pixels[pixel + 3] / 255;
          if (alpha > .09) paint.push({
            x: area.x + x, y: area.y + y, cell, alpha,
            color: `rgb(${pixels[pixel]},${pixels[pixel + 1]},${pixels[pixel + 2]})`,
            threshold: .14 + .60 * x / scanWidth + .22 * noise(x * 131 + y * 17),
          });
        }
      }
    }

    function clip(x, y, w, h, draw) {
      if (w <= 0 || h <= 0) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      draw();
      ctx.restore();
    }

    function glyph(letter, { x = letter.x, y = 0, sx = 1, sy = sx, angle = 0, a = 1, color } = {}) {
      if (a <= 0 || sx <= 0 || sy === 0) return;
      ctx.save();
      ctx.globalAlpha = clamp(a);
      ctx.fillStyle = keepInk ? letter.color : color ?? letter.color;
      const verticalCenter = (top + bottom) / 2;
      ctx.translate(x, verticalCenter + y);
      ctx.rotate(angle);
      ctx.scale(sx, sy);
      ctx.fillText(letter.glyph, 0, baseline - verticalCenter);
      ctx.restore();
    }

    function letters(map) {
      glyphs.forEach((letter, index) => glyph(letter, map(letter, index)));
    }

    function whole({ dx = 0, dy = 0, size = 1, a = 1, color, tilt = 0 } = {}) {
      if (a <= 0 || size <= 0) return;
      ctx.save();
      ctx.translate(middle + dx, height * .51 + dy);
      ctx.rotate(tilt);
      ctx.scale(size, size);
      letters(letter => ({ x: letter.x - middle, y: -height * .51, a, color }));
      ctx.restore();
    }

    function halo(a, blur, color, draw) {
      if (a <= 0) return;
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = Math.max(0, blur);
      draw(a);
      ctx.restore();
    }

    function strip(x, w, dx, dy, a, dyClip = 0, h = height) {
      if (a <= 0) return;
      clip(x + dx, dyClip, w, h, () => {
        ctx.globalAlpha = clamp(a);
        ctx.drawImage(stamp, dx, dy);
      });
    }

    function light(x, y, rx, ry, a, hue) {
      if (rx <= 0 || ry <= 0 || a <= 0) return;
      ctx.save();
      ctx.globalAlpha = clamp(a);
      ctx.translate(x, y);
      ctx.scale(rx, ry);
      const shine = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      shine.addColorStop(0, "rgba(255,255,255,.98)");
      shine.addColorStop(.18, hue);
      shine.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = shine;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }

    function stroke(x, y, w, a, color) {
      if (a <= 0) return;
      ctx.save();
      ctx.globalAlpha = clamp(a);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, Math.max(1, em * .018));
      ctx.restore();
    }

    function cross(x, y, size, a) {
      if (a <= 0) return;
      ctx.save();
      ctx.globalAlpha = clamp(a);
      ctx.translate(x, y);
      ctx.fillStyle = "#fff5d1";
      ctx.beginPath();
      ctx.moveTo(0, -size);
      ctx.lineTo(size * .19, -size * .19);
      ctx.lineTo(size * .7, 0);
      ctx.lineTo(size * .19, size * .19);
      ctx.lineTo(0, size);
      ctx.lineTo(-size * .19, size * .19);
      ctx.lineTo(-size * .7, 0);
      ctx.lineTo(-size * .19, -size * .19);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    function reveal(p, axis, direction, travel = ease(p)) {
      const pad = .11 * em;
      clip(left - pad, top - pad, textWidth + 2 * pad, bottom - top + 2 * pad, () => {
        const distance = (1 - travel) * direction;
        whole(axis === "x" ? { dx: distance * (textWidth + pad) } : { dy: distance * (bottom - top + pad) });
      });
    }

    function motionTrail(letter, dx, strength, a, angle = 0) {
      for (let k = 8; k > 0; k--) {
        glyph(letter, { x: letter.x + dx - em * strength * k / 8, a: a * strength * .105, angle });
      }
      glyph(letter, { x: letter.x + dx, a: a * (1 - .47 * strength), angle });
    }

    const effects = {
      "flicker-gather"(p) {
        const tick = Math.floor(p * 24);
        letters((letter, i) => {
          const dist = (letter.x - middle) * .68;
          const chance = noise(i * 41 + tick * 13 + 5);
          const clear = phase(p, .38, .78);
          return { x: letter.x + dist * (1 - ease(p)), a: p > .78 ? 1 : phase(p, .015, .14) * Math.max(clear, chance > .42 ? .82 : .04) };
        });
      },
      "bright-fade"(p) {
        const show = phase(p, .06, .59);
        const glow = phase(p, .07, .46) * fade(p, .65, 1);
        clip(left - .12 * em, 0, (textWidth + .24 * em) * show, height, () => {
          halo(glow, em * .16, "#ffd6a4", a => whole({ a, color: "#fff1d5" }));
          whole({ a: phase(p, .02, .24), color: baseInk });
        });
        stroke(left - em * .13, bottom + em * .15, textWidth + em * .26, glow * .78, "#ffe2ab");
      },
      "light-wave"(p) {
        const spread = ease(phase(p, .02, .56));
        const a = phase(p, .015, .27) * fade(p, .46, 1);
        const y = (top + bottom) / 2;
        light(middle, y, em * .54, em * .64 * fade(p, .32, .92), a * .75, "rgba(190,221,255,.7)");
        light(middle, y, .08 + (right - left + em) * .68 * spread, em * .19, a, "rgba(195,225,255,.86)");
        stroke(middle - textWidth * spread * .64, y, textWidth * spread * 1.28, a * .84, "#edf8ff");
        halo(a, .19 * em, "#c9dcff", glow => whole({ a: glow * phase(p, .25, .56) }));
        whole({ a: phase(p, .26, .88) });
      },
      "shrink-one"(p) {
        whole({ size: 1 + .21 * (1 - ease(p)), a: phase(p, .015, .8) });
      },
      "right-blur-two"(p) {
        const spacing = textWidth + em * .3;
        glyphs.forEach((letter, i) => {
          const u = ease(phase(p, i / Math.max(1, glyphs.length - 1) * .46, .57 + i / Math.max(1, glyphs.length - 1) * .43));
          motionTrail(letter, -Math.min(spacing * .46, (letter.x - left + em * .53) * .77) * (1 - u), .99 * (1 - u), phase(u, .018, .55));
        });
      },
      "dissolve-down"(p) {
        const cols = Math.max(20, glyphs.length * 7);
        const w = textWidth / cols;
        const rest = 1 - ease(p);
        for (let i = 0; i < cols; i++) {
          const y = -em * (.2 + noise(i + 61) * .69) * rest;
          const a = phase(p, .02 + noise(i + 88) * .24, .79);
          strip(left + i * w - .7, w + 1.4, 0, y * 1.6, a * rest * .42);
          strip(left + i * w - .7, w + 1.4, 0, y, a * rest * .58);
        }
        whole({ a: phase(p, .19, 1) });
      },
      "spray"(p) {
        if (p < 1) {
          for (const dot of paint) {
            const a = phase(p, dot.threshold - .14, dot.threshold + .09) * fade(p, .85, 1);
            if (a <= 0) continue;
            ctx.globalAlpha = a * dot.alpha;
            ctx.fillStyle = dot.color;
            ctx.fillRect(dot.x, dot.y, dot.cell + .7, dot.cell + .7);
          }
          ctx.globalAlpha = 1;
          const front = left + textWidth * phase(p, .1, .88);
          for (const speck of sparks) {
            const d = Math.abs(speck.x - front) / Math.max(em, textWidth * .26);
            ctx.globalAlpha = (1 - clamp(d)) * phase(p, .04, .2) * fade(p, .7, 1) * .56;
            ctx.fillStyle = "#f8f5ed";
            ctx.fillRect(speck.x, top + (speck.y - top) * .76, Math.max(1, em * .024), Math.max(1, em * .024));
          }
          ctx.globalAlpha = 1;
        }
        clip(left - .10 * em, 0, (textWidth + em * .2) * phase(p, .12, .94), height, () => whole({ a: phase(p, .38, 1) }));
      },
      "grow-two"(p) {
        letters((_, i) => {
          const q = phase(p, (i % 3) * .033, 1);
          return { sx: .18 + .82 * smooth(q), sy: .16 + .84 * ease(q), y: .11 * em * (1 - q), a: phase(q, .02, .47) };
        });
      },
      "reveal-up": p => reveal(p, "y", 1, 1 - (1 - p) ** 1.72),
      "voice-wave"(p) {
        const q = phase(p, .015, .39);
        const peak = phase(p, .22, .44) * fade(p, .53, 1);
        const y = (top + bottom) * .5;
        for (const sign of [-1, 1]) {
          whole({ size: 1 + .09 * peak, a: peak * .27, dx: sign * em * .095 * peak, dy: sign * em * .05 * peak });
        }
        ctx.save();
        ctx.globalAlpha = peak * .44;
        ctx.strokeStyle = "#eeeeee";
        ctx.lineWidth = Math.max(1, em * .015);
        ctx.beginPath();
        const steps = 70;
        for (let i = 0; i <= steps; i++) {
          const k = i / steps;
          const x = left - .11 * em + (textWidth + .22 * em) * k;
          const height = Math.sin(k * Math.PI) * Math.sin(k * 29 + p * 27) * .24 * em * peak;
          if (!i) ctx.moveTo(x, y + height);
          else ctx.lineTo(x, y + height);
        }
        ctx.stroke();
        ctx.restore();
        whole({ size: .18 + .82 * ease(q), a: phase(q, 0, .36) });
      },
      fold(p) {
        letters((letter, i) => {
          const centerWeight = Math.max(0, 1 - Math.abs(letter.x - middle) / Math.max(1, textWidth * .5));
          const start = centerWeight * .50;
          const q = ease(phase(p, start, .57 + start * .86));
          return { sx: .035 + .965 * q, sy: .84 + .16 * q, angle: (i % 2 ? 1 : -1) * .11 * (1 - q), a: phase(q, 0, .36) };
        });
      },
      "reveal-down": p => reveal(p, "y", -1),
      "afterimage-merge"(p) {
        const t = phase(p, .06, .90);
        const scatter = phase(p, 0, .21) * fade(p, .36, .91);
        glyphs.forEach((letter, i) => {
          const lead = noise(i + 11) > .52 ? -.92 : .88;
          const sweep = phase(t, (i % 4) * .074, .80 + (i % 4) * .058);
          const dx = (lead * (textWidth * .35 + em * .23)) * (1 - ease(sweep));
          const angle = (noise(i + 21) - .5) * scatter * .16;
          const a = phase(t, (i % 4) * .060, .28 + (i % 4) * .07);
          motionTrail(letter, dx, scatter * .88, a, angle);
          glyph(letter, { x: letter.x + dx + em * .34 * lead * scatter, a: a * scatter * .31, angle });
        });
      },
      "roll-in"(p) {
        const q = phase(p, .03, .84);
        if (q >= 1) { whole(); return; }
        const h = bottom - top + em * .12;
        const frame = (q * 3.3) % 1;
        const alpha = phase(q, 0, .20);
        clip(left - .13 * em, top - .06 * em, textWidth + .26 * em, h, () => {
          whole({ dy: -frame * h, a: alpha * (.48 + .52 * (1 - frame)) });
          whole({ dy: (1 - frame) * h, a: alpha * (.55 + .45 * frame) });
          whole({ a: phase(q, .76, 1) });
        });
      },
      "reveal-left": p => reveal(p, "x", 1),
      "left-blur"(p) {
        const t = ease(p);
        const a = phase(p, .015, .49);
        if (p > .985) { whole(); return; }
        clip(left - em * .19, 0, textWidth + em * .40, height, () => {
          glyphs.forEach(letter => motionTrail(letter, (textWidth * .68 + em * .33) * (1 - t), (1 - t) * .98, a, .21 * (1 - t)));
        });
      },
      "random-drop"(p) {
        const sample = [.45,.03,.20,.13,.24,.04];
        letters((_, i) => {
          const offset = glyphs.length === 6 ? sample[i] : noise(i + 41) * .46;
          const q = phase(p, offset, .62 + offset * .78);
          const drop = q < .80 ? (q / .80) ** 2 : 1 + Math.sin((q - .80) * Math.PI / .20) * .08;
          return { y: -em * (1.21 + noise(i + 20) * 1.18) * (1 - drop), a: phase(q, 0, .28) };
        });
      },
      "gather-right"(p) {
        clip(left - .14 * em, 0, textWidth + .3 * em, height, () => {
          letters((letter, i) => {
            const advance = i / Math.max(1, glyphs.length - 1);
            const start = (1 - advance) * .27;
            const q = ease(phase(p, start, .68 + start * .98));
            const space = (1 - q) * (.93 + (1 - advance) * .48);
            return { x: letter.x - (textWidth + em * .41) * space, a: phase(q, .01, .31) };
          });
        });
      },
      glitch(p) {
        const power = phase(p, .012, .19) * fade(p, .45, .87);
        whole({ a: phase(p, .40, .88) });
        if (power <= 0) return;
        const tick = Math.floor(p * 21);
        const h = (bottom - top + em * .12) / 8;
        for (let i = 0; i < 8; i++) {
          const y = top - em * .06 + h * i;
          const impulse = noise(tick * 37 + i * 13 + 18);
          const dx = (impulse - .5) * em * 1.06 * power;
          if (impulse < .17 && p < .50) continue;
          clip(left - .31 * em, y, textWidth + .62 * em, h + .5, () => {
            whole({ dx: dx - .064 * em, a: .78 * power, color: "#6bf5ed" });
            whole({ dx: dx + .060 * em, a: .76 * power, color: "#f75a76" });
            whole({ dx, a: phase(p, .03, .3) * fade(p, .57, .9) });
          });
          if (impulse > .76) stroke(left + dx, y + h * .43, textWidth * .53, power * .65, "#f3f2eb");
        }
      },
      suction(p) {
        const t = ease(p);
        letters(letter => {
          const side = (letter.x - middle) / Math.max(1, textWidth * .5);
          const wave = Math.sin(side * Math.PI * 1.5) * em * .09 * (1 - t);
          return { sx: .84 + .16 * t, sy: .12 + .88 * t, y: wave, angle: side * .25 * (1 - t), a: phase(p, .012, .57) };
        });
      },
      "reveal-right": p => reveal(p, "x", -1),
      "grow-one"(p) {
        letters((_, i) => {
          const q = phase(p, .015 + (i % 2) * .045, 1);
          const size = .28 + .72 * ease(q);
          return { sx: size, sy: size, a: phase(q, 0, .32) };
        });
      },
      "leap-in"(p) {
        letters((letter, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = ease(phase(p, f * .44, .57 + f * .43));
          const y = (1 - q) * em * (.68 * f - .36);
          return { x: letter.x + em * (.54 + f * .33) * (1 - q), y, angle: (1 - q) * .20, a: phase(q, .01, .37) };
        });
      },
      "laser-etch"(p) {
        const t = phase(p, .035, .98);
        const first = left - em * .09;
        const edge = first + (textWidth + em * .18) * t;
        clip(first, 0, edge - first, height, () => whole());
        const a = phase(t, 0, .085) * fade(t, .87, 1);
        const y = (top + bottom) / 2 + Math.sin(t * 55) * .105 * em;
        light(edge, y, .31 * em, .42 * em, a, "rgba(103,157,255,.88)");
        ctx.save();
        ctx.strokeStyle = "#d5e5ff";
        ctx.globalAlpha = a * .92;
        ctx.lineWidth = Math.max(1, em * .022);
        ctx.beginPath();
        ctx.moveTo(edge, y - em * .22);
        ctx.lineTo(edge, y + em * .16);
        ctx.stroke();
        ctx.restore();
        cross(edge, y, em * .19, a * .77);
      },
      "rotate-scale"(p) {
        letters((_, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, f * .31, .58 + f * .42);
          const size = .16 + .84 * ease(q) + Math.sin(q * Math.PI) * .15;
          return { sx: size, sy: size, angle: -.36 * (1 - q), y: -em * .15 * (1 - q), a: phase(q, .01, .46) };
        });
      },
      "stand-up"(p) {
        letters((_, i) => {
          const index = i / Math.max(1, glyphs.length - 1);
          const q = ease(phase(p, index * .53, .45 + index * .55));
          const sy = .13 + .87 * q;
          return {
            sx: .71 + .29 * q, sy,
            y: (bottom - top) * .44 * (1 - sy),
            angle: .22 * (1 - q), a: phase(q, .01, .34),
          };
        });
      },
      "flip-sweep"(p) {
        letters((_, i) => {
          const index = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, .59 * index, .44 + .56 * index);
          const edge = .07 + .93 * Math.abs(Math.sin(q * Math.PI * .5));
          return { sx: edge, sy: .86 + .14 * edge, a: phase(q, .01, .36) };
        });
      },
      "left-bounce"(p) {
        letters((letter, i) => {
          const index = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, index * .57, .46 + index * .54);
          const rebound = .15 * Math.sin(q * Math.PI * 3.2) * (1 - q);
          return {
            x: letter.x + em * (.56 * (1 - ease(q)) - rebound),
            y: -em * rebound * .24, sx: .44 + .56 * ease(q), sy: .77 + .23 * ease(q),
            a: phase(q, .015, .40),
          };
        });
      },
      "snow-blur"(p) {
        const frost = phase(p, .01, .22) * fade(p, .28, .68);
        const bright = phase(p, .12, .42) * fade(p, .65, 1);
        ctx.save();
        ctx.filter = "blur(" + em * .11 * frost + "px)";
        whole({ a: frost * .86, size: 1 + .085 * frost, color: "#e8f1ff" });
        ctx.restore();
        halo(bright, .15 * em, "#e8efff", a => whole({ a, color: "#fdfeff" }));
        whole({ a: phase(p, .18, .79) });
      },
      "push-out"(p) {
        glyphs.forEach((letter, i) => {
          const index = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, index * .50, .48 + index * .52);
          const a = phase(q, .015, .33);
          const y = em * (.62 * (1 - ease(q)) - .11 * Math.sin(q * Math.PI));
          const ghost = phase(q, .1, .35) * fade(q, .46, .96);
          glyph(letter, { y: y - .53 * em * ghost, a: ghost * .32, sy: .94 });
          glyph(letter, { y: y - .25 * em * ghost, a: ghost * .30 });
          glyph(letter, { y, a });
        });
      },
      converge(p) {
        glyphs.forEach((letter, i) => {
          const index = i / Math.max(1, glyphs.length - 1);
          const q = ease(phase(p, .25 * index, .67 + .33 * index));
          const dy = -em * .84 * index * (1 - q);
          const dx = -em * .40 * (1 - q);
          const a = phase(q, .012, .42);
          for (let k = 3; k > 0; k--) {
            glyph(letter, { x: letter.x + dx + k * .04 * em,
              y: dy - k * em * .105 * (1 - q) * (.4 + index),
              a: a * (1 - q) * .23, angle: -.32 * (1 - q) });
          }
          glyph(letter, { x: letter.x + dx, y: dy, a, angle: -.33 * (1 - q) });
        });
      },
      sunrise(p) {
        reveal(p, "y", 1, 1 - (1 - phase(p, .015, 1)) ** 1.34);
      },
      "wave-bounce"(p) {
        letters((_, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, .63 * f, .46 + f * .54);
          const arc = Math.sin(Math.PI * q);
          return { y: -em * .32 * arc, angle: -.17 * arc, a: phase(q, 0, .37) };
        });
      },
      "stack-up"(p) {
        const q = ease(phase(p, .08, 1));
        const ghost = phase(p, .02, .23) * fade(p, .29, .91);
        whole({ a: .53 * ghost });
        whole({ dy: (.69 * (1 - q) + .12) * em, a: .39 * ghost });
        whole({ dy: .50 * em * (1 - q), a: phase(p, .08, .94) });
      },
      "letter-bounce"(p) {
        letters((_, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, f * .32, .66 + f * .34);
          const bounce = Math.sin(q * Math.PI * 2.35 + i * .75) * Math.sin(q * Math.PI);
          const height = .54 + noise(i + 46) * .50;
          return { y: -1.13 * em * (1 - ease(q)) - em * bounce * height, a: phase(q, .02, .29) };
        });
      },
      "fly-down"(p) {
        letters((letter, i) => {
          const center = Math.abs(letter.x - middle) / Math.max(1, textWidth * .5);
          const q = phase(p, center * .59, .47 + center * .53);
          return { y: -em * (1.75 + noise(i + 30) * .21) * (1 - ease(q)),
            a: phase(q, .015, .38) };
        });
      },
      dissolve(p) {
        const spots = phase(p, .025, .19) * fade(p, .74, 1);
        for (const dot of paint) {
          const threshold = .14 + noise(dot.x * 2.1 + dot.y * .93) * .67;
          const strength = phase(p, threshold - .12, threshold + .08) * spots;
          if (strength <= 0) continue;
          ctx.globalAlpha = dot.alpha * strength;
          ctx.fillStyle = dot.color;
          ctx.fillRect(dot.x, dot.y, dot.cell + .65, dot.cell + .65);
        }
        ctx.globalAlpha = 1;
        whole({ a: phase(p, .45, 1) });
      },
      "blur-roll"(p) {
        const focus = -.24 + 1.50 * p;
        const base = phase(p, .04, .69);
        letters((_, i) => {
          const f = glyphs.length === 1 ? .5 : i / (glyphs.length - 1);
          const crest = Math.exp(-(((f - focus) / .205) ** 2));
          return { sx: 1 + .11 * crest, sy: 1 + .19 * crest, y: -.07 * em * crest, a: base };
        });
        const blur = phase(p, 0, .21) * fade(p, .40, .9);
        ctx.save();
        ctx.filter = "blur(" + em * .12 * blur + "px)";
        whole({ a: blur * .59 });
        ctx.restore();
      },
      "swing-out"(p) {
        const q = ease(p);
        const trail = phase(p, .03, .19) * fade(p, .28, .86);
        const span = Math.min(textWidth * .52, em * 2.2);
        const dx = -span * (1 - q);
        const dy = em * (1.25 * (1 - q) - .66 * Math.sin(q * Math.PI));
        const tilt = -.75 * (1 - q);
        for (let i = 4; i > 0; i--) {
          whole({ dx: dx - i * .105 * em * trail, dy: dy + i * .054 * em * trail,
            tilt: tilt - i * .053 * trail, size: .62 + q * .38, a: trail * .23 });
        }
        whole({ dx, dy, tilt, size: .64 + q * .36, a: phase(p, .035, .6) });
      },
      "shake-blur"(p) {
        const drift = phase(p, .14, .31) * fade(p, .51, .94);
        const a = phase(p, .023, .20);
        const x = Math.sin(p * 87) * em * .11 * drift;
        const y = Math.cos(p * 115) * em * .11 * drift;
        ctx.save();
        ctx.filter = "blur(" + em * .067 * drift + "px)";
        whole({ dx: x - em * .085 * drift, dy: -y, tilt: .045 * drift, a: drift * .57 });
        ctx.restore();
        whole({ dx: x, dy: y, tilt: Math.sin(p * 83) * .086 * drift, a });
      },
      "bloom-ink"(p) {
        const show = phase(p, .11, .38) * fade(p, .66, 1);
        for (const dot of paint) {
          const cellGroup = Math.floor(dot.x / (em * .074)) * 53 + Math.floor(dot.y / (em * .11)) * 19;
          const delay = .09 + .48 * noise(cellGroup);
          const a = phase(p, delay, delay + .22) * show * dot.alpha;
          if (a <= 0) continue;
          ctx.globalAlpha = a;
          ctx.fillStyle = dot.color;
          const grow = 1 + .32 * phase(p, delay, delay + .18);
          ctx.fillRect(dot.x, dot.y, dot.cell * grow, dot.cell * grow);
        }
        ctx.globalAlpha = 1;
        whole({ a: phase(p, .35, 1) });
      },
      slingshot(p) {
        const travel = ease(p);
        const overshoot = Math.sin(p * Math.PI * 2.15) * (1 - p);
        const span = Math.min(textWidth * .52, 2 * em);
        letters((letter, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, .29 * f, .63 + .37 * f);
          return { x: middle + (letter.x - middle) * (.23 + .77 * ease(q)) - span * (1 - travel),
            sx: .59 + .41 * ease(q), sy: .79 + .21 * ease(q) + .14 * overshoot,
            y: em * .18 * (1 - q) * (f - .35),
            angle: .25 * (1 - q) * (f - .35), a: phase(q, .02, .36) };
        });
      },
      "letter-twist"(p) {
        letters((_, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, .58 * f, .47 + .53 * f);
          const turn = (i % 2 === 0 ? 1 : -1) * (1 - q);
          return { angle: turn * (.53 + .06 * Math.cos(q * 13)), sx: .74 + .26 * ease(q),
            y: em * ((i % 3) - .95) * .17 * (1 - q), a: phase(q, .03, .37) };
        });
      },
      "retro-type"(p) {
        const sequence = phase(p, .26, .88);
        const typed = Math.min(glyphs.length, Math.floor(sequence * (glyphs.length + .35)));
        for (let i = 0; i < typed; i++) glyph(glyphs[i]);
        const blinking = Math.floor(p * 8) % 4 !== 2;
        if (blinking) {
          const cursor = typed < glyphs.length ? glyphs[typed].x - em * .26 : right + em * .03;
          stroke(cursor, baseline + em * .068, em * .34, fade(p, .92, 1), baseInk);
        }
      },
      "elastic-stretch"(p) {
        letters((letter, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, .54 * f, .51 + f * .49);
          const bounce = Math.sin(q * 9.6) * (1 - q) * .14;
          return { x: letter.x + em * .21 * (1 - q), sx: .71 + .29 * ease(q),
            sy: Math.max(.11, .11 + .89 * ease(q) + bounce), a: phase(q, .015, .36) };
        });
      },
      "glitch-type"(p) {
        const center = (top + bottom) * .5;
        const startup = phase(p, .012, .18);
        const interruption = fade(p, .59, .93) * startup;
        const tick = Math.floor(p * 26);
        const open = phase(p, .12, .91);
        const slot = Math.max(em * .10, textWidth * open * .50);
        for (let i = 0; i < 4; i++) {
          const y = center + em * (.091 * i - .14);
          const wobble = (noise(tick * 7 + i * 23) - .5) * .38 * em * interruption;
          const leftBar = Math.max(0, textWidth * .5 + em * .54 - slot + wobble);
          const rightBar = Math.max(0, textWidth * .5 + em * .54 - slot - wobble);
          stroke(middle - slot - leftBar, y, leftBar, interruption * (.45 + noise(i + tick) * .44), baseInk);
          stroke(middle + slot, y, rightBar, interruption * (.45 + noise(i * 2 + tick) * .43), baseInk);
        }
        letters(letter => {
          const distance = Math.abs(letter.x - middle) / Math.max(textWidth * .50, em * .25);
          const q = phase(p, .095 + .69 * distance, .36 + .64 * distance);
          const missing = interruption > .46 && noise(tick * 53 + letter.index * 7) < .25;
          return { sx: 1 + .17 * (1 - q), sy: .62 + .38 * q, a: missing ? q * .23 : q };
        });
      },
      somersault(p) {
        letters((_, i) => {
          const f = i / Math.max(1, glyphs.length - 1);
          const q = phase(p, .35 * f, .64 + .36 * f);
          const tilt = Math.PI * 2 * (1 - q);
          const stretch = Math.cos(tilt);
          const arc = Math.sin(Math.PI * q);
          const wave = Math.sin(q * Math.PI * 2 - f * 3.5);
          return { sy: Math.abs(stretch) < .07 ? .07 : stretch, sx: .83 + .17 * q,
            y: -em * (.17 * (1 - q) + .63 * wave * arc), angle: arc * (-.22 + .33 * f),
            a: phase(q, .02, .34) };
        });
      },
      "text-flash"(p) {
        const onset = phase(p, .014, 1);
        const drop = 1 - (1 - onset) ** 3.4;
        const reveal = phase(p, .014, .24);
        const sy = .12 + .88 * (1 - (1 - reveal) ** 1.55);
        const sx = .88 + .12 * drop;
        const a = 1 - (1 - onset) ** 3.05;
        letters(letter => ({
          x: middle + (letter.x - middle) * sx,
          y: -em * .66 * (1 - drop),
          sx, sy, a,
        }));
      },
      "shrink-from-above"(p) {
        const q = phase(p, .065, 1);
        const scale = 1 + 8.6 * (1 - q ** 2.35);
        const travel = 1 - ease(phase(p, .03, .86));
        whole({ size: scale, dy: -height * .49 * travel, a: ease(phase(p, .06, .57)) });
      },
    };

    function draw(progress) {
      const p = clamp(progress);
      ctx.clearRect(0, 0, width, height);
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      if (p === 0) return;
      if (p === 1) { whole(); return; }
      effects[id](p);
    }

    return { placeText, draw };
  }

  // Keep the native label in layout. Only the transient entrance is drawn on a transparent canvas.
  function prepareLayer(element, value) {
    const host = document.createElement("span");
    const label = document.createElement("span");
    const marker = document.createElement("span");
    const canvas = document.createElement("canvas");
    Object.assign(host.style, { position: "relative", display: "inline-block", maxWidth: "100%" });
    Object.assign(marker.style, { display: "inline-block", width: "0", height: "0", verticalAlign: "baseline" });
    marker.setAttribute("aria-hidden", "true");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, {
      position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)",
      maxWidth: "none", maxHeight: "none", pointerEvents: "none",
    });
    canvas.hidden = true;
    label.append(...element.childNodes);
    host.append(label, marker, canvas);
    element.append(host);
    return { host, label, marker, canvas, value, layoutKey: "", renderer: null };
  }

  function drawLayer(key, progress, state) {
    const { host, label, marker, canvas, value } = state;
    canvas.hidden = true;
    label.style.visibility = progress <= 0 ? "hidden" : "";
    label.style.opacity = "";
    if (progress <= 0 || progress >= 1 || !value.trim()) return;

    const style = getComputedStyle(label);
    const size = parseFloat(style.fontSize);
    const lineHeight = parseFloat(style.lineHeight) || size * 1.2;
    // Retain the layout for multi-line or temporarily hidden labels.
    if (!host.offsetWidth || !host.offsetHeight) return;
    if (host.offsetHeight > Math.ceil(lineHeight * 1.5)) {
      label.style.opacity = String(ease(progress));
      return;
    }

    const cssWidth = Math.ceil(Math.max(host.offsetWidth + 5 * size, 8 * size));
    const cssHeight = Math.ceil(Math.max(host.offsetHeight + 4.5 * size, 4.5 * size));
    const scale = Math.min(window.devicePixelRatio || 1, 2, 2400 / cssWidth, 1440 / cssHeight);
    const font = [style.fontStyle, style.fontWeight, (size * scale) + "px", style.fontFamily].join(" ");
    const baseline = (cssHeight * .5 + marker.offsetTop - host.offsetHeight * .5) * scale;
    if (state.ink?.base !== style.color) state.ink = readInk(label, style.color);
    const layoutKey = [cssWidth, cssHeight, baseline, font, style.color].join("|");
    if (state.layoutKey !== layoutKey) {
      state.layoutKey = layoutKey;
      canvas.style.width = cssWidth + "px";
      canvas.style.height = cssHeight + "px";
      canvas.width = Math.ceil(cssWidth * scale);
      canvas.height = Math.ceil(cssHeight * scale);
      state.renderer = create(canvas, key);
      state.renderer.placeText(value, { size: size * scale, baseline, font, color: style.color, ink: state.ink });
    }

    label.style.visibility = "hidden";
    canvas.hidden = false;
    state.renderer.draw(progress);
  }

  const entries = [
    ["flicker-gather", "闪烁集合", 0.77, "字从分散的字位闪现，保持原顺序，向中间收紧到一行。"],
    ["bright-fade", "亮字渐隐", 0.99, "从左到右见字，字面和下方细线短暂发暖光，随后退光留正文。"],
    ["light-wave", "光波扩散", 0.93, "画面中心亮起，横向光带向两边扩开，文字在波峰处显现。"],
    ["shrink-one", "缩小 I", 0.59, "整行从稍大的尺寸收回正常大小，同时渐显。录屏标签是「缩小」。"],
    ["right-blur-two", "向右模糊 II", 0.89, "字从左边开始向右收齐，窄横向拖影随字迹清晰逐步消失。"],
    ["dissolve-down", "向下溶解", 0.55, "竖向碎痕先出现，再向下聚成完整字形，位移和残影一起减弱。"],
    ["spray", "喷绘", 0.55, "喷点从左往右铺开，字形从断碎的喷点和斑块逐渐补实。"],
    ["grow-two", "生长（二）", 0.45, "各字先是落点附近的小点，从小长到正常字形，较快对齐。"],
    ["reveal-up", "向上露出", 0.74, "整行从下向上经过固定遮罩，字面先露出上半部，再全部到位。"],
    ["voice-wave", "呐喊声波", 0.79, "中间小字冲到正常大小，周围短暂出现白色声波和叠影。"],
    ["fold", "折叠", 0.69, "字符像从侧面展开，两侧的字先能读到，中部稍后展开。"],
    ["reveal-down", "向下露出", 0.63, "整行从上向下经过固定遮罩，先看到字面下半部，再全部到位。"],
    ["afterimage-merge", "叠影并入", 1.32, "多道横向拖影先窜动，字符略有重叠，随后分清各字并合到一行。"],
    ["roll-in", "滚入", 0.62, "在窄横条里快速滚换几拍，能看到上下半截字，最后完整停住。"],
    ["reveal-left", "向左露出", 0.73, "文字从右向左滑过右侧固定边界，左边的字先进入。"],
    ["left-blur", "向左模糊", 0.39, "整行从右侧快速滑向左，横向拖影和轻微倾斜同时收掉。"],
    ["random-drop", "随机落下", 1.08, "各字分别从上方落下，先后和高度错开，字位最终对齐。"],
    ["gather-right", "向右集合", 0.76, "靠右的字先从左边滑出，其余字依次跟上，由宽间距收回一行。"],
    ["glitch", "故障", 0.6, "红青错位与横向断层短促闪现，几拍后恢复完整字形。"],
    ["suction", "吸入", 0.48, "整条字像被压成中部较窄的形状，沿固定行位恢复到正常高度。"],
    ["reveal-right", "向右露出", 0.77, "文字从左向右滑过左侧固定边界，右边的字先进入。"],
    ["grow-one", "生长（一）", 0.48, "各字在原字位从小长到正常大小，间距先显得松，随后被字形填实。"],
    ["leap-in", "跃进", 0.79, "前几个字先出现，后面的字沿略斜的轨迹跟上，最后落到同一基线。"],
    ["laser-etch", "激光雕刻", 1.27, "蓝白高亮沿着字面从左走到右，扫过之处逐步留下完整白字。"],
    ["rotate-scale", "旋转缩放", 0.62, "从左到右陆续放大，字符起初倾斜，落位时转回水平。"],
    ["stand-up", "站起", 0.76, "字像从斜躺的角度依次立起，前面的字先站直，后面的字跟上。"],
    ["flip-sweep", "翻动", 0.69, "从左到右逐字翻开，翻到侧面时先呈窄条，再恢复正常字宽。"],
    ["left-bounce", "左移弹动", 0.72, "左侧字先出现，后面的字带小幅左移和回弹跟上。"],
    ["snow-blur", "雪光模糊", 1.25, "整行先以雪白的虚影亮起，边缘逐步收清，白光短暂停留后变弱。"],
    ["push-out", "顶出", 0.78, "一字接一字从下向上顶出来，每字上方短暂留一层淡影。"],
    ["converge", "汇聚", 0.68, "字符先沿斜线出现，右侧带向上拉开的残影，随后向下归到同一行。"],
    ["sunrise", "日出", 0.82, "整行从一条水平边界后缓缓升起，顶部先露出来，最后完整停住。"],
    ["wave-bounce", "波浪弹入", 1.27, "各字从左到右依次抬起，波峰沿一行传到最后一个字，再回到共同的字位。"],
    ["stack-up", "向上重叠", 0.62, "先看到位置偏下的淡字，再看到第二层向上跟进，与上面的字影重叠对齐。"],
    ["letter-bounce", "逐字弹跳", 0.86, "各字分开弹跳，几个字先升到较高的位置，再向下回弹到同一基线。"],
    ["fly-down", "向下飞入", 0.89, "中间的字先从上方飞下，左右两端稍后跟上，一起落到一行。"],
    ["dissolve", "溶解", 1.04, "固定字位上先出现散碎纹理，随后颗粒补齐，逐渐成为完整文字。"],
    ["blur-roll", "模糊滚动", 0.95, "字从整体发虚开始，中间较清晰、略变大的部分依次向右滚过，最后整行清楚。"],
    ["swing-out", "甩出", 0.83, "整行带叠影从左下甩起，越过一小段弧线，再转回水平。"],
    ["shake-blur", "抖动模糊", 0.75, "整行先出现，中段几拍快速抖动并带模糊重影，随后停稳。名称按录屏登记为「抖动模糊」。"],
    ["bloom-ink", "晕开", 0.64, "字形从带缺口的斑块出现，边缘向周围铺开，逐渐补成整行。"],
    ["slingshot", "弹弓", 0.8, "文字从左侧挤紧弹出，拉开字距后轻微回弹，最后恢复正常宽度。"],
    ["letter-twist", "逐字旋入", 1.02, "文字按字序出现，各字带旋转和轻微摇摆，最后都落回原字位。"],
    ["retro-type", "复古打字机", 0.96, "左侧先出现短横光标，文字逐字打出，下划线光标跟随并间歇闪烁。"],
    ["elastic-stretch", "弹性伸缩", 0.61, "从左向右逐个展开，靠后的字先像压成细横线，随后弹回正常字高。"],
    ["glitch-type", "故障打字机", 1.35, "先出现横向断层，中间的字先露出，两边的字陆续从横条中恢复。"],
    ["somersault", "空翻", 1.17, "字符沿一条上下起伏的轨迹依次翻身，翻到侧面变薄，最后对齐停住。"],
    ["text-flash", "文字闪现", 0.7, "整行字先在上方短暂压扁显现，快速下落并恢复正常高度，亮起后停在原位。"],
    ["shrink-from-above", "缩小（从屏幕外向下）", 0.64, "超大字从上方往下收，同时快速缩到正常字号，最后在原字位停住。录屏名称是「缩小 II」。"],
  ];

  const effects = Object.fromEntries(entries.map(([key, name, seconds, note]) => [
    "recorded-" + key,
    {
      name, phase: "入场", seconds, note, demo: "北方工科之王", recording: true, preserveStyle: true,
      prepare: prepareLayer,
      frame(_element, progress, _options, state) { drawLayer(key, progress, state); },
      dispose(_element, { host, label }) { host.replaceWith(...label.childNodes); },
    },
  ]));
  window.RecordedTextMotion = Object.freeze({ effects: Object.freeze(effects) });
})();
