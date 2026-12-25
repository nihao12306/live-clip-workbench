(() => {
  "use strict";

  const segmenter = new Intl.Segmenter("zh", { granularity: "grapheme" });
  const clamp = (value) => Math.max(0, Math.min(1, value));
  const easeOut = (p) => 1 - (1 - p) ** 3;
  const clean = {
    opacity: "1",
    transform: "none",
    filter: "none",
    clipPath: "none",
  };
  const entranceEase = "cubic-bezier(.19,.72,.32,1)";
  const bounceEase = "cubic-bezier(0.215, 0.61, 0.355, 1)";
  const settled = { opacity: 1, transform: "none", filter: "none" };

  function animateEntrance(element, frames, duration, easing, delay = 0) {
    const animation = element.animate(frames, { duration, delay, fill: "both", easing });
    animation.pause();
    return animation;
  }

  function keyframedEntrance(name, seconds, note, frames, { easing = entranceEase, style = {} } = {}) {
    return {
      name, phase: "入场", seconds, note, demo: "先看培养方向",
      prepare(element) {
        const initialStyle = Object.fromEntries(Object.keys(style).map((property) => [property, element.style[property]]));
        Object.assign(element.style, style);
        return { animations: [animateEntrance(element, frames, 1000, easing)], milliseconds: 1000,
          visibility: element.style.visibility, initialStyle };
      },
      frame: seekKeyframes,
      dispose: disposeKeyframes,
    };
  }

  function seekKeyframes(element, progress, options, prepared) {
    element.style.visibility = progress < 0 ? "hidden" : prepared.visibility;
    for (const animation of prepared.animations) animation.currentTime = clamp(progress) * prepared.milliseconds;
  }

  function disposeKeyframes(element, prepared) {
    for (const animation of prepared.animations) animation.cancel();
    Object.assign(element.style, prepared.initialStyle);
    element.style.visibility = prepared.visibility;
  }

  function prepareCharacters(element, value) {
    const ink = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const node=walker.currentNode;
      let parent=node.parentElement,color="";
      while(parent&&parent!==element&&!color){color=parent.style.color;parent=parent.parentElement;}
      for(let offset=0;offset<node.length;offset++)ink.push(color);
    }
    const characters = Array.from(segmenter.segment(value), ({ segment,index }) => {
      const character = document.createElement("span");
      character.textContent = segment;
      if (segment === "\n") character.dataset.lineBreak = "";
      character.style.visibility = "hidden";
      if(ink[index])character.style.color=ink[index];
      character.setAttribute("aria-hidden", "true");
      return character;
    });
    element.replaceChildren(...characters);
    return characters;
  }

  function showCharacters(characters, progress) {
    const count = progress < 0 ? 0 : Math.min(characters.length,
      1 + Math.floor(progress * Math.max(0, characters.length - 1) + 1e-8));
    characters.forEach((character, index) => {
      character.style.visibility = index < count ? "visible" : "hidden";
    });
    return count;
  }

  function keyframedCharacters(name, note, frames) {
    return {
      name, phase: "入场", seconds: .94, note, demo: "电子信息工程",
      prepare(element, value) {
        const characters = prepareCharacters(element, value);
        const gaps = Math.max(0, characters.length - 1);
        const step = Math.min(88, 920 / Math.max(1, gaps));
        const animations = characters.map((character, index) => {
          Object.assign(character.style, { visibility: "", display: "inline-block", whiteSpace: "pre" });
          return animateEntrance(character, frames, 500, entranceEase, step * index);
        });
        return { characters, animations, milliseconds: 500 + step * gaps, visibility: element.style.visibility };
      },
      defaultSeconds(prepared) { return prepared.milliseconds / 1000; },
      frame: seekKeyframes,
      dispose: disposeKeyframes,
    };
  }

  // 只决定文字怎样动。字体、字号、字色和摆放位置由调用方设定。
  const effects = {
    ...(window.RecordedTextMotion?.effects ?? {}),
    "typewriter": {
      name: "逐字打字", phase: "入场", seconds: 0.7,
      demo: "保研率怎么算？", option: "每字间隔",
      note: "一格一格打出文字，整句位置保持稳定。",
      prepare: prepareCharacters,
      frame(element, p, options, characters) {
        showCharacters(characters, p);
      },
    },
    "typewriter-caret": {
      name: "打字光标", phase: "入场", seconds: 0.62,
      demo: "电子信息单独成组", option: "每字间隔和光标颜色",
      note: "白色细竖光标与字等高，跟着打出的字移动，打完后隐去。",
      prepare(element, value, { caretColor = "#fff" }) {
        const characters = prepareCharacters(element, value);
        for (const character of characters) character.style.position = "relative";
        const caret = document.createElement("span");
        caret.dataset.typingCaret = "";
        caret.setAttribute("aria-hidden", "true");
        Object.assign(caret.style, {
          position: "absolute", insetInlineStart: "100%", top: "50%", transform: "translateY(-50%)",
          width: ".045em", height: "1em", background: caretColor,
          display: "none", pointerEvents: "none",
        });
        element.append(caret);
        return characters;
      },
      frame(element, p, options, characters) {
        const visible = showCharacters(characters, p);
        const caret = element.querySelector("[data-typing-caret]");
        if (p >= 0 && p < 1 && visible) {
          const last = characters[visible - 1];
          if (caret.parentNode !== last) last.append(caret);
          caret.style.display = "block";
        } else {
          caret.style.display = "none";
        }
      },
    },
    "slide-in-left": {
      name: "整词左滑入", phase: "入场", seconds: 0.36,
      distance: 64, demo: "电子信息", option: "位移距离",
      note: "整组文字一起向右滑，到位后停稳。",
      frame(element, p, { distance }) {
        element.style.transform = `translateX(${-distance * (1 - easeOut(clamp(p)))}px)`;
        element.style.opacity = String(clamp(p * 3));
      },
    },
    "wipe-in-left": {
      name: "向右擦除", phase: "入场", seconds: 0.52,
      demo: "三个学院", option: "",
      note: "文字停在原位，可见范围从左向右展开。",
      frame(element, p) {
        element.style.clipPath = `inset(0 ${100 * (1 - clamp(p))}% 0 0)`;
      },
    },
    "focus-in": {
      name: "模糊", phase: "入场", seconds: 0.5,
      blur: 10, demo: "就业去向", option: "模糊强度",
      note: "文字原地由模糊转清晰，同时轻微淡入。",
      frame(element, p, { blur }) {
        const progress = easeOut(clamp(p));
        element.style.filter = `blur(${blur * (1 - progress)}px)`;
        element.style.opacity = String(progress);
      },
    },
    "ref3-label-unfold": {
      name: "细线展开成标签", phase: "入场", seconds: 0.24,
      demo: "选科要求", option: "底色、字色、初始细线高度",
      note: "标签先显示一条细线，再向下展开，文字随底板显现。停在原卡位。",
      preserveStyle: true,
      prepare(element, value, { plateColor = "#f7ee8a", ink = "#1b1b1b" }) {
        const clip = document.createElement("span");
        const label = document.createElement("span");
        Object.assign(clip.style, {
          display: "inline-block", background: plateColor, color: ink,
          borderRadius: ".15em", padding: ".17em .5em", lineHeight: "1.12",
          boxSizing: "border-box", maxWidth: "100%", overflowWrap: "anywhere",
          WebkitTextStrokeWidth: "0",
        });
        label.append(...element.childNodes);
        clip.append(label);
        element.append(clip);
        return { clip, label };
      },
      dispose(element, { label }) {
        element.replaceChildren(...label.childNodes);
      },
      frame(element, p, { lineHeight = 0.055 }, { clip, label }) {
        const progress = easeOut(clamp(p));
        const initial = Math.min(0.4, nonnegative(lineHeight, 0.055));
        clip.style.visibility = p < 0 ? "hidden" : "";
        clip.style.clipPath = progress === 1 ? "" : `inset(0 0 ${(1 - initial) * (1 - progress) * 100}% 0)`;
        label.style.opacity = String(easeOut(clamp((p - 0.18) / 0.48)));
      },
    },
    "ref3-vertical-trail": {
      name: "纵向拖影收清", phase: "入场", seconds: 0.35,
      demo: "两个不同的方向", option: "拖影距离和初始模糊",
      note: "一整行在原位带纵向拖影入场，拖影短促收净，正文保持清晰。可以让上行先静止留屏。",
      distance: 24, blur: 4,
      preserveStyle: true,
      readText: (element) => element.querySelector("[data-ref3-trail-text]")?.textContent,
      prepare(element, value) {
        const stack = document.createElement("span");
        Object.assign(stack.style, {
          display: "inline-grid", gridTemplateColumns: "minmax(0, 1fr)",
          maxWidth: "100%", textAlign: "inherit", WebkitTextStrokeWidth: "0",
        });
        const native = [...element.childNodes];
        const addLayer = (nodes) => {
          const layer = document.createElement("span");
          layer.append(...nodes);
          layer.style.gridArea = "1 / 1";
          stack.append(layer);
          return layer;
        };
        const trails = [1, 0.64, 0.32].map((length) => {
          const layer = addLayer(native.map(node => node.cloneNode(true)));
          for (const ghost of layer.querySelectorAll(".editable-text")) ghost.classList.remove("editable-text");
          layer.setAttribute("aria-hidden", "true");
          layer.style.pointerEvents = "none";
          return { layer, length };
        });
        const text = addLayer(native);
        text.dataset.ref3TrailText = "";
        element.replaceChildren(stack);
        return { text, trails };
      },
      dispose(element, { text }) {
        element.replaceChildren(...text.childNodes);
      },
      frame(element, p, { distance, blur }, { text, trails }) {
        const progress = easeOut(clamp(p));
        const tail = 1 - progress;
        const moving = p >= 0 && p < 1;
        for (const { layer, length } of trails) {
          layer.style.visibility = moving ? "" : "hidden";
          layer.style.transform = moving ? `translateY(${distance * tail * length}px) scaleY(${1 + tail * length * 0.63})` : "";
          layer.style.filter = moving ? `blur(${blur * tail * (0.3 + length)}px)` : "";
          layer.style.opacity = moving ? String((0.34 - 0.10 * length) * tail) : "0";
        }
        text.style.opacity = p < 0 ? "0" : String(0.35 + 0.65 * progress);
        text.style.filter = moving ? `blur(${blur * tail * 0.66}px)` : "";
        text.style.transform = moving ? `scaleY(${1 + 0.17 * tail})` : "";
      },
    },
    "hf-tracking-in": {
      name: "收拢", phase: "入场", seconds: 0.34, registry: "tracking-in",
      demo: "保研政策", option: "起始展开量",
      note: "字距先稍宽再收回原排版，适合短题签和段落标题。",
      preserveStyle: true,
      prepare(element, value, { spread = 0.13 }) {
        const initial = element.style.letterSpacing;
        const style = getComputedStyle(element);
        const spacing = Number.parseFloat(style.letterSpacing) || 0;
        const gaps = Math.max(1, Array.from(segmenter.segment(value)).length - 1);
        const fontSize = Number.parseFloat(style.fontSize) || 16;
        const extra = Math.min(nonnegative(spread, 0.13), 0.64 / gaps) * fontSize;
        return { initial, spacing, extra };
      },
      frame(element, p, options, { initial, spacing, extra }) {
        const progress = easeOut(clamp(p));
        element.style.opacity = String(easeOut(clamp(p * 2.6)));
        element.style.letterSpacing = progress === 1 ? initial : `${spacing + extra * (1 - progress)}px`;
      },
    },
    "hf-panel-reveal": {
      name: "标题下方展开说明", phase: "入场", seconds: 0.33, registry: "panel-reveal",
      demo: "保研政策｜先看申请门槛", option: "说明层时间",
      hint: "用「标题｜说明」换字。只给下面的说明层安排入场。",
      note: "标题停在原位，下面的说明从上向下展开，其他卡位保持稳定。",
      preserveStyle: true,
      frame(element, p) {
        const progress = easeOut(clamp(p));
        element.style.clipPath = progress === 1 ? "" : `inset(0 0 ${100 * (1 - progress)}% 0)`;
        element.style.opacity = String(easeOut(clamp((p - 0.08) / 0.75)));
      },
    },
    "hf-iris-reveal": {
      name: "圆形揭字", phase: "入场", seconds: 0.28, registry: "iris-reveal",
      demo: "升学率 80%", option: "圆形揭示时长",
      note: "圆形遮罩从文字中心向外打开，适合短关键词或完整的数字加单位。",
      preserveStyle: true,
      frame(element, p) {
        const progress = easeOut(clamp(p));
        element.style.clipPath = progress === 1 ? "" : `circle(${74 * progress}% at 50% 50%)`;
        element.style.opacity = p <= 0 ? "0" : "1";
      },
    },
    "hf-rule-lockup": {
      name: "主词落定后拉线出解释", phase: "入场", seconds: 0.52, registry: "titlecard-lockup",
      demo: "学科全面｜跨专业的选择更多", option: "主词、分隔线和解释层",
      hint: "用「主词｜解释」换字。主词先出现，再拉线并带出解释。",
      note: "两层按顺序显现，适合主词和短解释需要同时留在画面里的段落。",
      preserveStyle: true,
      prepare(element, value, { rule, support }) {
        if (!rule || !support || new Set([element, rule, support]).size !== 3) {
          throw new Error("分隔线入场需要独立的主词、分隔线和解释层");
        }
        rule.style.transformOrigin = "left center";
      },
      frame(element, p, { rule, support }) {
        const heading = easeOut(clamp(p / 0.4));
        const line = easeOut(clamp((p - 0.26) / 0.44));
        const explanation = easeOut(clamp((p - 0.60) / 0.40));
        element.style.opacity = String(heading);
        element.style.scale = String(0.97 + heading * 0.03);
        rule.style.scale = `${line} 1`;
        support.style.opacity = String(explanation);
      },
    },
    "hf-bracket-draw-in": {
      name: "关键词两侧描括号", phase: "入场", seconds: 0.32, registry: "hw-underline",
      demo: "培养方向", option: "括号颜色",
      note: "关键词先显现，两侧的括号随即描出。可用于政策、专业和学校等重点词。",
      preserveStyle: true,
      prepare(element, value, { markColor = "currentColor" }) {
        element.querySelectorAll(":scope > [data-entry-bracket]").forEach((mark) => mark.remove());
        const computed = getComputedStyle(element);
        if (computed.position === "static") element.style.position = "relative";
        if (computed.display === "inline") element.style.display = "inline-block";
        const ns = "http://www.w3.org/2000/svg";
        return ["M8 2 H3 V22 H8", "M2 2 H7 V22 H2"].map((shape, index) => {
          const svg = document.createElementNS(ns, "svg");
          svg.dataset.entryBracket = "";
          svg.setAttribute("viewBox", "0 0 10 24");
          svg.setAttribute("aria-hidden", "true");
          Object.assign(svg.style, {
            display: "block", position: "absolute", top: "50%", width: ".39em", height: "1em",
            translate: "0 -50%", pointerEvents: "none",
            [index ? "insetInlineStart" : "insetInlineEnd"]: "calc(100% + .035em)",
          });
          const path = document.createElementNS(ns, "path");
          path.setAttribute("d", shape);
          path.setAttribute("pathLength", "1");
          path.setAttribute("fill", "none");
          path.setAttribute("stroke", markColor);
          path.setAttribute("stroke-width", "1.5");
          path.setAttribute("stroke-linecap", "round");
          path.setAttribute("stroke-linejoin", "round");
          path.style.strokeDasharray = "1 1";
          path.style.strokeDashoffset = "1";
          svg.append(path);
          element.append(svg);
          return path;
        });
      },
      frame(element, p, options, paths) {
        element.style.opacity = String(easeOut(clamp(p / 0.4)));
        const progress = easeOut(clamp((p - 0.16) / 0.84));
        for (const path of paths) path.style.strokeDashoffset = String(1 - progress);
      },
    },
    "blur-out-up": {
      name: "向上模糊退场", phase: "退场", seconds: 0.44,
      distance: 34, blur: 8, demo: "专业选择更自由", option: "位移和模糊强度",
      note: "文字先保持清晰，退场时上移、模糊并淡出。",
      frame(element, p, { distance, blur }) {
        const progress = clamp(p) ** 2;
        element.style.transform = `translateY(${-distance * progress}px)`;
        element.style.filter = `blur(${blur * progress}px)`;
        element.style.opacity = String(1 - progress);
      },
    },
    "scale-down-fade": {
      name: "缩小淡出", phase: "退场", seconds: 0.34,
      scale: 0.9, demo: "回到本题", option: "退场结束比例",
      note: "文字绕自身中心微缩，同步淡出。",
      frame(element, p, { scale }) {
        const progress = clamp(p);
        element.style.transform = `scale(${1 - (1 - scale) * progress})`;
        element.style.opacity = String(1 - progress);
      },
    },
    "whole-card-flip": {
      name: "左右整卡依次翻开", phase: "入场", seconds: 0.38,
      demo: "广州认可度｜杭州认可度", option: "左右方向和入场起点",
      note: "文字和底色绕同一条竖轴翻进来，两张卡各定自己的起音。",
      frame(element, p, { side = "left", tilt }) {
        const progress = easeOut(clamp(p));
        const angle = (side === "right" ? -1 : 1) * (78 + (tilt - 78) * progress);
        element.style.transform = `perspective(15em) rotateY(${angle}deg)`;
        element.style.opacity = String(clamp(p * 6));
      },
      tilt: 12,
    },
    "card-flip-reveal": {
      name: "卡片原位翻面揭晓", phase: "强调", seconds: 0.32,
      demo: "电气怎么样？｜当然好", option: "正背面文字和翻面时点",
      hint: "用「｜」分隔正面和背面。按答案起音换面，卡片停在原位。",
      note: "已显示的卡片原位绕竖轴翻面，背面留在屏上供阅读。",
      preserveStyle: true,
      prepare(element, value, { front, back }) {
        if (!front || !back || front === back || !element.contains(front) || !element.contains(back)) {
          throw new Error("卡片翻面需要两个独立的正背面图层");
        }
      },
      frame(element, p, { front, back }) {
        // start 落在卡片侧沿，背面从这一帧开始可见。
        const progress = clamp(p + 0.5);
        const reveal = p >= 0;
        const angle = reveal
          ? -90 * (1 - easeOut(2 * progress - 1))
          : 90 * (2 * progress) ** 2;
        element.style.rotate = angle === 0 ? "none" : `y ${angle}deg`;
        front.style.visibility = reveal ? "hidden" : "visible";
        back.style.visibility = reveal ? "visible" : "hidden";
      },
    },
    "card-group-focus": {
      name: "并列卡片原位聚焦", phase: "强调", seconds: 0.24,
      demo: "电气｜计算机｜生医工", option: "聚焦项和其余项亮度",
      hint: "用「｜」分隔 2–3 项，试播聚焦最后一项。工程可选任一项。",
      note: "点名时其余卡片略暗，重点卡片清晰保留，所有卡位固定。",
      preserveStyle: true,
      prepare(element, value, { others = [] }) {
        return others.filter((card) => card !== element).map((card) => {
          const filter = getComputedStyle(card).filter;
          return { card, original: card.style.filter, prefix: filter === "none" ? "" : `${filter} ` };
        });
      },
      frame(element, p, { otherBrightness = 0.72 }, cards) {
        const progress = easeOut(clamp(p));
        const brightness = 1 - (1 - clamp(otherBrightness)) * progress;
        for (const { card, original, prefix } of cards) {
          card.style.filter = progress ? `${prefix}brightness(${brightness})` : original;
        }
      },
    },
    "heading-to-options": {
      name: "主词缩小上移，再补齐选项", phase: "跟口播", seconds: 0.42,
      demo: "物理类热门方向｜计算机｜电子信息｜自动化｜电气",
      option: "主词缩放比例和各选项起音",
      hint: "用「｜」分隔组名和各选项",
      note: "大词先在中间停留，再缩小移到小组名的位置。各选项留在固定位置，按起音陆续出现。",
      frame(element, p, { start, items = [], itemStarts, fromScale }, characters, time, seconds) {
        const rest = 1 - easeOut(clamp(p));
        const width = element.parentElement.clientWidth;
        const centerOffset = Math.max(0, (width - element.offsetWidth) / 2);
        const maxScale = width / Math.max(1, element.offsetWidth);
        const scale = 1 + (Math.min(fromScale, Math.max(1, maxScale)) - 1) * rest;
        element.style.transform = `translate(${centerOffset * rest}px, ${1.08 * rest}em) scale(${scale})`;
        for (const [index, item] of items.entries()) {
          const at = nonnegative(itemStarts?.[index], start + seconds + index * 0.38);
          item.style.opacity = String(easeOut(clamp((time - at) / 0.2)));
        }
      },
      fromScale: 1.65,
    },
    "judgment-stamp": {
      name: "判断章压下并停住", phase: "强调", seconds: 0.32,
      demo: "上不了", option: "压下距离",
      note: "章落到对象上，轻微回弹后停住。其他文字和数据仍停在原位置。",
      distance: 24,
      frame(element, p, { distance }) {
        const initial = easeOut(clamp(p / 0.7));
        const settle = easeOut(clamp((p - 0.7) / 0.3));
        const scale = 1.34 - 0.40 * initial + 0.06 * settle;
        element.style.opacity = String(clamp(p * 3.8));
        element.style.transform = `translateY(${-distance * (1 - initial)}px) scale(${scale})`;
      },
    },
    "question-answer-overlay": {
      name: "问题压暗，短答案居中叠出", phase: "强调", seconds: 0.30,
      demo: "计算机是不是｜下一个土木？｜不是",
      hint: "用「｜」分隔两行问题和答案",
      option: "问题保留亮度",
      note: "问句原位压暗，短答案在前面快速放大并停住。",
      frame(element, p, { question, questionOpacity = .42 }) {
        const progress = easeOut(clamp(p));
        if (question) question.style.opacity = String(1 - (1 - clamp(questionOpacity)) * progress);
        const scale = .77 + .23 * progress + .08 * Math.sin(Math.PI * progress);
        element.style.opacity = String(clamp(p * 4));
        element.style.transform = `scale(${scale})`;
      },
    },
    "select-badge-from-group": {
      name: "其余校徽退场，选中校徽移位放大", phase: "强调", seconds: 0.32,
      demo: "中国政法｜吉林大学｜西安交大｜中山大学｜华东师大",
      option: "保留项、位移与放大比例",
      note: "其他校徽先退掉，选中校徽向左下移、放大后留在新位置。",
      hint: "试播时保留第一项。工程里可指定保留任意一项。",
      scale: 1.18,
      frame(element, p, { others = [], moveX = -15, moveY = 34, scale }) {
        const progress = easeOut(clamp(p));
        element.style.transform = `translate(${moveX * progress}%, ${moveY * progress}%) scale(${1 + (scale - 1) * progress})`;
        element.style.zIndex = p > 0 ? "1" : "";
        const opacity = String(1 - clamp(p / 0.36));
        for (const sibling of others) {
          if (sibling !== element) sibling.style.opacity = opacity;
        }
      },
    },
    "draw-badge-checkmark": {
      name: "在校徽角上手绘打勾", phase: "强调", seconds: 0.22,
      demo: "中山大学", option: "勾的颜色",
      note: "先画短笔，再画向右上的长笔，然后停在对应校徽旁。",
      prepare(element, value, { color = "#ff3336" }) {
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 48 40");
        svg.setAttribute("aria-hidden", "true");
        Object.assign(svg.style, { display: "block", width: "100%", height: "100%" });
        const path = document.createElementNS(ns, "path");
        path.setAttribute("d", "M4 22 Q10 25 17 35 Q29 18 44 5");
        path.setAttribute("pathLength", "1");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", color);
        path.setAttribute("stroke-width", "5");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        path.style.strokeDasharray = "1 1";
        svg.append(path);
        element.replaceChildren(svg);
      },
      frame(element, p) {
        const progress = clamp(p);
        element.style.opacity = p > 0 ? "1" : "0";
        element.firstElementChild.firstElementChild.style.strokeDashoffset = String(1 - progress);
      },
    },
    "random-rise-in": {
      name: "随机上升", phase: "入场", seconds: .88, demo: "北方工科之王",
      note: "各字从下方错时上升，边升边渐显，最后对齐。适合上行短关键词。",
      prepare(element, value) {
        const originalNodes = Array.from(element.childNodes);
        const originalLabel = element.getAttribute("aria-label");
        const characters = prepareCharacters(element, value);
        const glyphs = characters.filter((character) => character.textContent.trim());
        // 六字沿用已确认样片的起始时点；其余字数用固定错序，便于拖动和重播。
        const offsets = [.10, .01, .22, .20, .17, .08];
        if (glyphs.length !== offsets.length) {
          const order = glyphs.map((_, index) => ({ index, weight: Math.imul(index + 3, 0x9E3779B1) >>> 0 }));
          order.sort((first, second) => first.weight - second.weight);
          order.forEach(({ index }, rank) => {
            offsets[index] = .01 + .21 * rank / Math.max(1, order.length - 1);
          });
        }
        for (const character of glyphs) {
          Object.assign(character.style, { display: "inline-block", opacity: "0" });
        }
        for (const character of characters) character.style.visibility = "";
        return { characters, glyphs, offsets, originalNodes, originalLabel };
      },
      frame(element, progress, options, { glyphs, offsets }) {
        const elapsed = clamp(progress) * .88;
        glyphs.forEach((character, index) => {
          const step = clamp((elapsed - offsets[index]) / .66);
          const remaining = 1 - step;
          const distance = 1.9 * (.78 * remaining ** 6 + .22 * remaining ** 2);
          character.style.transform = "translateY(" + distance + "em)";
          character.style.opacity = String(step);
        });
      },
      dispose(element, { originalNodes, originalLabel }) {
        element.replaceChildren(...originalNodes);
        if (originalLabel === null) element.removeAttribute("aria-label");
        else element.setAttribute("aria-label", originalLabel);
      },
    },
    "letter-blur-in": keyframedCharacters("逐字模糊", "每个字在原位由虚到实，按字序错峰显示。",
      [{ opacity: 0, filter: "blur(.23em)" }, { opacity: 1, filter: "none" }]),
    // 已批准的 Animate.css 3.7.2 关键帧。版权 Daniel Eden，MIT 许可随库保存。
    "slide-in-up": keyframedEntrance("向上滑动", .45, "整行竖直上滑，到位后停住。",
      [{ transform: "translate3d(0, 100%, 0)" }, { transform: "translate3d(0, 0, 0)" }], { easing: "ease" }),
    "scale-settle-small": keyframedEntrance("缩小（小幅）", .38, "由 114% 收到正常大小，原位停住。",
      [{ opacity: 0, transform: "scale(1.14)" }, settled]),
    "bounce-in-up-offscreen": keyframedEntrance("向上弹入（大幅·从画外底部）", .82,
      "从画外底部向上弹入，落位时衰减回弹。",
      [
        { opacity: 0, transform: "translate3d(0, 3000px, 0)", easing: bounceEase },
        { opacity: 1, transform: "translate3d(0, -20px, 0)", offset: .6, easing: bounceEase },
        { transform: "translate3d(0, 10px, 0)", offset: .75, easing: bounceEase },
        { transform: "translate3d(0, -5px, 0)", offset: .9, easing: bounceEase },
        { opacity: 1, transform: "translate3d(0, 0, 0)" },
      ], { easing: "linear" }),
    "cylinder-up-flip": keyframedEntrance("向上翻转2", .67, "文字像贴在滚筒外侧，绕横轴从下向前翻正。",
      [
        { opacity: 0, transform: "perspective(7em) rotateX(-95deg)" },
        { opacity: 1, transform: "perspective(7em) rotateX(-24deg)", offset: .63 },
        settled,
      ], { style: { transformOrigin: "center center -.6em", backfaceVisibility: "hidden" } }),
    "slide-right-extended": {
      name: "向右缓入", phase: "入场", seconds: 2.5, demo: "选科要求", registry: "extended-keyframe",
      note: "从左向右入场，先走大部分距离，再带着短拖影缓慢落位。",
      option: "位移距离",
      prepare(element, value, { distance, seconds }) {
        if (!window.gsap || !window.attachExtendedTextArrival) {
          throw new Error("向右缓入需要先加载 GSAP 和 extended-keyframe.js");
        }
        const composition = element.closest("[data-width][data-composition-id], .stage");
        const width = Number(composition?.dataset.width) || composition?.clientWidth || window.innerWidth;
        const duration = Math.max(.001, nonnegative(seconds, 2.5));
        const timeline = window.gsap.timeline({ paused: true });
        const arrival = window.attachExtendedTextArrival(element, timeline, {
          from: { x: -(distance ?? Math.max(120, width * .68)) }, duration, exit: false,
        });
        return { timeline, duration, arrival };
      },
      frame(element, progress, options, { timeline, duration }) {
        timeline.seek(clamp(progress) * duration, false);
      },
      dispose(element, { timeline, arrival }) {
        arrival.dispose?.();
        timeline.kill();
      },
    },
    "wipe-in-down": keyframedEntrance("向下擦除", .54, "遮罩从上向下擦开，字位固定。",
      [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0)" }]),
    "wipe-in-bottom-right": keyframedEntrance("右下擦入", .62, "遮罩从左上扫到右下，字位固定。",
      [
        { clipPath: "polygon(0 0, 0 0, 0 0, 0 0, 0 0)" },
        { clipPath: "polygon(0 0, 100% 0, 100% 0, 0 100%, 0 100%)", offset: .61 },
        { clipPath: "polygon(0 0, 100% 0, 100% 100%, 100% 100%, 0 100%)" },
      ]),
    "flip-in-up": keyframedEntrance("向上翻转", .72, "文字绕横轴翻到正面，轻微回弹后停住。",
      [
        { opacity: 0, transform: "perspective(400px) rotateX(90deg)", easing: "ease-in" },
        { transform: "perspective(400px) rotateX(-20deg)", offset: .4, easing: "ease-in" },
        { opacity: 1, transform: "perspective(400px) rotateX(10deg)", offset: .6, easing: "ease" },
        { transform: "perspective(400px) rotateX(-5deg)", offset: .8, easing: "ease" },
        { opacity: 1, transform: "perspective(400px) rotateX(0deg)" },
      ], { easing: "linear", style: { backfaceVisibility: "visible" } }),
    // Magic CSS puffIn，版权 Christian Pucci，MIT 许可随库保存。
    "blur-scale-down-in": keyframedEntrance("模糊缩小", .56, "文字由放大且模糊的状态缩小至正常并变清晰。",
      [{ opacity: 0, transform: "scale(2)", filter: "blur(2px)" }, settled], { easing: "ease" }),
    "wipe-in-right": keyframedEntrance("向左擦除", .54, "遮罩从右向左擦开，字位固定。",
      [{ clipPath: "inset(0 0 0 100%)" }, { clipPath: "inset(0)" }]),
    "wipe-in-up": keyframedEntrance("向上擦除", .54, "遮罩从下向上擦开，字位固定。",
      [{ clipPath: "inset(100% 0 0 0)" }, { clipPath: "inset(0)" }]),
    "perspective-slide-right": keyframedEntrance("右缓动移", .60, "文字从左侧带透视倾斜右移，慢慢回正停稳。",
      [{ opacity: 0, transform: "perspective(8em) translateX(-3.4em) rotateY(-42deg)" }, settled]),
    "feather-wipe-to-left": {
      name: "羽化向左擦开", phase: "入场", seconds: .62, demo: "先看专业",
      note: "软边从右向左掠过字面，字位固定。",
      prepare(element) {
        const gradient = "linear-gradient(90deg, transparent 0, transparent 37%, black 54%, black 100%)";
        const mask = CSS.supports("mask-image", gradient) ? "mask" : "-webkit-mask";
        element.style.setProperty(`${mask}-image`, gradient);
        element.style.setProperty(`${mask}-size`, "270% 100%");
        element.style.setProperty(`${mask}-repeat`, "no-repeat");
        return mask;
      },
      frame(element, progress, options, mask) {
        const easedProgress = 1 - (1 - clamp(progress)) ** 2;
        element.style.setProperty(`${mask}-position`, `${100 * easedProgress}% 0%`);
      },
      dispose(element, mask) {
        for (const property of ["image", "size", "repeat", "position"]) element.style.removeProperty(`${mask}-${property}`);
      },
    },
    "letter-develop-in": keyframedCharacters("逐字显影", "字符依次由淡到实，留在最终字位。",
      [{ opacity: 0, filter: "contrast(.36)" }, { opacity: 1, filter: "contrast(1)" }]),
  };

  const nonnegative = (value, fallback) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

  function bind(element, id, settings = {}) {
    const effect = Object.hasOwn(effects, id) ? effects[id] : undefined;
    if (!effect) throw new Error(`未知动效：${id}`);
    const value = String(settings.text ?? effect.readText?.(element) ?? element.textContent);
    const start = nonnegative(settings.start, 0);
    const options = {
      ...settings, start,
      distance: nonnegative(settings.distance, effect.distance),
      blur: nonnegative(settings.blur, effect.blur),
      scale: nonnegative(settings.scale, effect.scale),
      tilt: Math.min(45, nonnegative(settings.tilt, effect.tilt) ?? 0),
      fromScale: nonnegative(settings.fromScale, effect.fromScale),
    };

    if (!effect.preserveStyle) {
      Object.assign(element.style, clean);
      if (getComputedStyle(element).display === "inline") element.style.display = "inline-block";
    }
    if (settings.text !== undefined) element.textContent = value;
    const prepared = effect.prepare?.(element, value, options);
    const characters = effect.preserveStyle ? undefined : Array.isArray(prepared) ? prepared : prepared?.characters;
    if (characters) element.setAttribute("aria-label", value);
    else if (!effect.preserveStyle) element.removeAttribute("aria-label");
    const byCharacter = nonnegative(settings.characterSeconds, undefined);
    const seconds = Math.max(0.001, nonnegative(settings.seconds,
      characters && byCharacter !== undefined
        ? Math.max(0, characters.length - 1) * byCharacter
        : effect.defaultSeconds?.(prepared) ?? effect.seconds));

    // 以秒为单位从任意时间点画一帧，支持重播、拖动和倒回。
    return {
      seconds,
      seek(time) {
        effect.frame(element, (time - start) / seconds, options, prepared, time, seconds);
      },
      dispose() { effect.dispose?.(element, prepared); },
    };
  }

  function bindSearchQuestion({ searchFrame, searchIcon, keyword }, settings = {}) {
    const { iconMotion = "fade" } = settings;
    if (iconMotion !== "fade" && iconMotion !== "pop") throw new RangeError("放大镜入场须为 fade 或 pop");
    const start = nonnegative(settings.start, 0);
    const typingDelay = nonnegative(settings.typingDelay, 0.08);
    const iconSeconds = Math.max(0.001, nonnegative(settings.iconSeconds, iconMotion === "pop" ? 0.26 : 0.20));
    const typing = bind(keyword, "typewriter", { start: start + typingDelay, seconds: settings.typingSeconds });
    return {
      seconds: Math.max(iconSeconds, typingDelay + typing.seconds),
      seek(time) {
        const progress = clamp((time - start) / iconSeconds);
        searchFrame.style.visibility = time < start ? "hidden" : "visible";
        searchIcon.style.opacity = String(iconMotion === "pop" ? clamp(progress * 4) : easeOut(progress));
        if (iconMotion === "pop") {
          const scale = progress < 0.7
            ? 0.72 + 0.34 * easeOut(progress / 0.7)
            : 1.06 - 0.06 * easeOut((progress - 0.7) / 0.3);
          searchIcon.style.transform = `scale(${scale})`;
        }
        typing.seek(time);
      },
    };
  }

  function attach(instances) {
    const seek = (time) => instances.forEach((instance) => instance.seek(time));
    seek(0);
    const onSeek = (event) => seek(event.detail.time);
    window.addEventListener("hf-seek", onSeek);
    return () => window.removeEventListener("hf-seek", onSeek);
  }

  const catalog = Object.freeze(Object.entries(effects).map(([id, {
    name, phase, seconds, demo, note, option, hint, registry, recording,
  }]) => Object.freeze({ id, name, phase, seconds, demo, note, option, hint, registry, recording })));
  window.TextMotion = Object.freeze({ catalog, bind, bindSearchQuestion, attach });
})();
