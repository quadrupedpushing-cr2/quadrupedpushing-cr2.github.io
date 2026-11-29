// Whole-Body Quadrupedal Pushing: page behaviour. Videos, lightbox, results chart, method diagram, citation.
(() => {
  const doc = document.documentElement;
  doc.classList.add('js');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const lightbox = $('[data-lightbox]');

  /* ---------- header + active section ---------- */
  const bar = $('.bar');
  const onScroll = () => bar && bar.classList.toggle('is-scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  const navLinks = $$('.nav a');
  const sections = navLinks.map((a) => $(a.getAttribute('href'))).filter(Boolean);
  if ('IntersectionObserver' in window && sections.length) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        navLinks.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === '#' + e.target.id));
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    sections.forEach((s) => io.observe(s));
  }

  /* ---------- gentle reveal on scroll ---------- */
  const revealTargets = $$('.section .head, .abstract, .film, .clips, .replay, .fig2-card, .phases, .chart-card, .figure, .raw, .paper, .cite');
  if (!reduce && 'IntersectionObserver' in window) {
    revealTargets.forEach((el) => el.classList.add('reveal'));
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
    revealTargets.forEach((el) => io.observe(el));
  }

  /* ---------- hero loop ---------- */
  const heroVideo = $('.hero__video');
  const heroToggle = $('[data-hero-toggle]');
  if (heroVideo && heroToggle) {
    const setHeroState = () => {
      const paused = heroVideo.paused;
      heroToggle.classList.toggle('is-paused', paused);
      heroToggle.setAttribute('aria-label', paused ? 'Play background video' : 'Pause background video');
    };
    if (reduce) { heroVideo.removeAttribute('autoplay'); heroVideo.pause(); }
    heroVideo.addEventListener('play', setHeroState);
    heroVideo.addEventListener('pause', setHeroState);
    heroToggle.addEventListener('click', () => {
      if (heroVideo.paused) { heroVideo.dataset.userPaused = ''; heroVideo.play().catch(() => {}); }
      else { heroVideo.dataset.userPaused = '1'; heroVideo.pause(); }
    });
    setHeroState();
    // pause the loop while it is off screen
    new IntersectionObserver(([e]) => {
      if (reduce || heroVideo.dataset.userPaused) return;
      if (e.isIntersecting) heroVideo.play().catch(() => {});
      else heroVideo.pause();
    }, { threshold: 0.05 }).observe(heroVideo);
  }

  /* ---------- main video ---------- */
  const film = $('#film-video');
  const stage = $('.film__stage');
  const chapterBtns = $$('.chapters button');
  const chapterTimes = chapterBtns.map((b) => Number(b.dataset.t));
  function startFilm(at) {
    if (!film) return;
    if (!stage.classList.contains('is-started')) {
      stage.classList.add('is-started');
      film.controls = true;
      film.preload = 'auto';
    }
    if (typeof at === 'number') {
      // seeking before the metadata arrives is ignored by some browsers, so wait for it
      if (film.readyState >= 1) film.currentTime = at;
      else film.addEventListener('loadedmetadata', () => { film.currentTime = at; }, { once: true });
    }
    film.play().catch(() => {});
  }
  if (film) {
    $('[data-film-start]').addEventListener('click', () => startFilm());
    chapterBtns.forEach((b) => b.addEventListener('click', () => startFilm(Number(b.dataset.t))));
    film.addEventListener('timeupdate', () => {
      const t = film.currentTime;
      chapterBtns.forEach((b, i) => {
        const a = chapterTimes[i];
        const z = i + 1 < chapterTimes.length ? chapterTimes[i + 1] : film.duration || 57.2;
        const on = t >= a && t < z;
        b.classList.toggle('is-on', on);
        b.style.setProperty('--p', on ? ((t - a) / (z - a)).toFixed(3) : t >= z ? 1 : 0);
      });
    });
    film.addEventListener('play', () => { if (heroVideo && !heroVideo.paused) heroVideo.pause(); });
    $$('[data-play-film]').forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      $('#video').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
      startFilm(0);
    }));
  }

  /* ---------- inline clips: load and play only while visible ---------- */
  const clips = $$('.clip');
  const clipVideos = clips.map((c) => $('video', c));
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        const v = e.target;
        if (e.isIntersecting) {
          if (!v.src) { v.src = v.dataset.lazy; v.preload = 'auto'; }
          if (!reduce && !(lightbox && lightbox.open)) v.play().catch(() => {});
        } else if (!v.paused) {
          v.pause();
        }
      });
    }, { threshold: 0.35 });
    clipVideos.forEach((v) => io.observe(v));
  } else {
    clipVideos.forEach((v) => { v.src = v.dataset.lazy; });
  }

  /* ---------- lightbox ---------- */
  const lbVideo = $('[data-lb-video]');
  let lbIndex = 0;
  function openClip(i) {
    lbIndex = (i + clips.length) % clips.length;
    const c = clips[lbIndex];
    $('[data-lb-title]').textContent = c.dataset.title;
    $('[data-lb-sub]').textContent = c.dataset.sub;
    $('[data-lb-count]').textContent = `${lbIndex + 1} / ${clips.length}`;
    lbVideo.poster = c.dataset.poster;
    lbVideo.src = c.dataset.src;
    lbVideo.loop = true;
    if (!lightbox.open) {
      clipVideos.forEach((v) => v.pause());
      if (typeof lightbox.showModal === 'function') lightbox.showModal();
      else { window.open(c.dataset.src, '_blank'); return; }
    }
    lbVideo.play().catch(() => {});
  }
  clips.forEach((c, i) => c.addEventListener('click', () => openClip(i)));
  if (lightbox) {
    $('[data-lb-close]').addEventListener('click', () => lightbox.close());
    $('[data-lb-next]').addEventListener('click', () => openClip(lbIndex + 1));
    $('[data-lb-prev]').addEventListener('click', () => openClip(lbIndex - 1));
    lightbox.addEventListener('click', (e) => { if (e.target === lightbox) lightbox.close(); });
    lightbox.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' && e.target !== lbVideo) openClip(lbIndex + 1);
      if (e.key === 'ArrowLeft' && e.target !== lbVideo) openClip(lbIndex - 1);
    });
    lightbox.addEventListener('close', () => {
      lbVideo.pause();
      lbVideo.removeAttribute('src');
      lbVideo.load();
      clips[lbIndex].focus({ preventScroll: true });
    });
  }

  /* ---------- results chart (Table III and Fig. 4 of the workshop paper) ---------- */
  const CATS = ['ID', 'OOD-Geometry', 'OOD-Physics'];
  const SHORT = ['ID', 'OOD-Geom.', 'OOD-Phys.'];
  const SERIES = [
    { name: 'Cuboid', color: 'var(--box)' },
    { name: 'Cylinder', color: 'var(--cyl)' },
  ];
  const METRICS = {
    c1: { title: 'Success rate within 15 cm and 15°', unit: '%', max: 100, ticks: [0, 25, 50, 75, 100], dp: 1, full: 2, vals: [[86.69, 82.33], [59.2, 73.5], [67.5, 51.0]] },
    c2: { title: 'Success rate within 10 cm and 10°', unit: '%', max: 100, ticks: [0, 25, 50, 75, 100], dp: 1, full: 2, vals: [[79.38, 79.56], [35.4, 64.5], [38.12, 47.5]] },
    pos: { title: 'Final position error', unit: 'cm', max: 35, ticks: [0, 10, 20, 30], dp: 1, full: 1, vals: [[11.6, 9.3], [18.3, 16.2], [17.5, 30.8]] },
    yaw: { title: 'Final yaw error', unit: '°', max: 20, ticks: [0, 5, 10, 15, 20], dp: 1, full: 1, vals: [[11.0, 11.8], [17.7, 13.5], [12.6, 17.3]] },
  };
  const chartEl = $('[data-chart]');
  const tip = $('[data-tip]');
  const NS = 'http://www.w3.org/2000/svg';
  let metric = 'c1';
  let shown = METRICS.c1.vals.map((g) => g.map(() => 0)); // normalized heights currently drawn
  let anim = 0;

  function topRounded(x, y, w, h, r) {
    if (h <= 0.5) return '';
    const rr = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
  }
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
    if (parent) parent.appendChild(n);
    return n;
  };
  const fmt = (v, d) => v.toFixed(d);

  function drawChart(norm) {
    const m = METRICS[metric];
    const W = chartEl.clientWidth;
    const H = chartEl.clientHeight;
    const pad = { l: 40, r: 6, t: 26, b: 40 };
    const iw = W - pad.l - pad.r;
    const ih = H - pad.t - pad.b;
    const band = iw / CATS.length;
    const narrow = band < 125;
    const bw = narrow ? 20 : 26;
    const gap = 10;

    let svg = $('svg', chartEl);
    if (!svg) {
      svg = el('svg', { role: 'img' });
      chartEl.insertBefore(svg, tip);
    }
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('aria-label', `${m.title} for cuboids and cylinders, in distribution and under geometry and physics shifts.`);
    svg.textContent = '';

    const grid = el('g', { class: 'grid' }, svg);
    m.ticks.forEach((tv) => {
      const y = pad.t + ih - (tv / m.max) * ih;
      if (tv > 0) el('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y }, grid);
      const t = el('text', { x: pad.l - 10, y: y + 4, class: 'tick', 'text-anchor': 'end' }, svg);
      t.textContent = tv;
    });
    const u = el('text', { x: pad.l - 10, y: pad.t - 12, class: 'unit', 'text-anchor': 'end' }, svg);
    u.textContent = m.unit;
    el('line', { x1: pad.l, x2: W - pad.r, y1: pad.t + ih, y2: pad.t + ih, class: 'base' }, svg);

    CATS.forEach((cat, ci) => {
      const cx = pad.l + band * ci + band / 2;
      const label = el('text', { x: cx, y: H - 12, class: 'cat', 'text-anchor': 'middle' }, svg);
      label.textContent = narrow ? SHORT[ci] : cat;
      const groupW = SERIES.length * bw + (SERIES.length - 1) * gap;
      SERIES.forEach((s, si) => {
        const x = cx - groupW / 2 + si * (bw + gap);
        const h = norm[ci][si] * ih;
        const y = pad.t + ih - h;
        const p = el('path', { d: topRounded(x, y, bw, h, 4), class: 'bar', 'data-k': `${ci}-${si}` }, svg);
        p.style.fill = s.color;
        const v = m.vals[ci][si];
        const val = el('text', { x: x + bw / 2, y: y - 7, class: 'val' }, svg);
        val.textContent = fmt(norm[ci][si] * m.max, m.dp);
        // a hit area taller and wider than the bar
        const hit = el('rect', { x: x - gap / 2, y: pad.t, width: bw + gap, height: ih, class: 'hit', tabindex: 0, 'data-k': `${ci}-${si}`, 'aria-label': `${s.name}, ${cat}: ${fmt(v, m.full)} ${m.unit}` }, svg);
        const show = () => {
          chartEl.classList.add('is-hover');
          $$('.bar', svg).forEach((b) => b.classList.toggle('is-hot', b.dataset.k === `${ci}-${si}`));
          tip.hidden = false;
          tip.innerHTML = `<b>${fmt(v, m.full)}${m.unit === '%' ? '%' : ' ' + m.unit}</b>${s.name} · ${cat}`;
          tip.style.left = `${((x + bw / 2) / W) * 100}%`;
          tip.style.top = `${Math.max(y, pad.t + 20)}px`;
        };
        const hide = () => { chartEl.classList.remove('is-hover'); tip.hidden = true; };
        hit.addEventListener('pointerenter', show);
        hit.addEventListener('pointerleave', hide);
        hit.addEventListener('focus', show);
        hit.addEventListener('blur', hide);
      });
    });
  }

  function setMetric(key, animate = true) {
    metric = key;
    const m = METRICS[key];
    const target = m.vals.map((g) => g.map((v) => v / m.max));
    cancelAnimationFrame(anim);
    if (!animate || reduce) { shown = target; drawChart(shown); return; }
    const from = shown.map((g) => g.slice());
    const t0 = performance.now();
    const D = 520;
    const step = (now) => {
      const k = Math.min(1, (now - t0) / D);
      const e = 1 - Math.pow(1 - k, 3);
      shown = from.map((g, i) => g.map((v, j) => v + (target[i][j] - v) * e));
      drawChart(shown);
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }

  // arrow-key movement inside a radio group of buttons (also used by the 3D replay)
  function radioKeys(group) {
    if (!group) return;
    group.addEventListener('keydown', (e) => {
      const btns = $$('button', group);
      const i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      let j = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % btns.length;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + btns.length) % btns.length;
      if (j === null) return;
      e.preventDefault();
      btns[j].focus();
      btns[j].click();
    });
  }
  window.__radioKeys = radioKeys;

  if (chartEl) {
    const group = $('[data-metric-group]');
    $$('button', group).forEach((b) => b.addEventListener('click', () => {
      $$('button', group).forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      setMetric(b.dataset.metric);
    }));
    radioKeys(group);
    new IntersectionObserver(([e], obs) => {
      if (!e.isIntersecting) return;
      obs.disconnect();
      setMetric(metric, true);
    }, { threshold: 0.3 }).observe(chartEl);
    drawChart(shown);
    new ResizeObserver(() => drawChart(shown)).observe(chartEl);
  }

  /* ---------- method: Fig. 2 of the paper, made interactive ---------- */
  // The figure is the paper's own vector drawing. Each element carries data-n (block) or
  // data-k/data-e (arrow key and the two blocks it joins); transparent rects on top take the pointer.
  const figHost = $('[data-fig2]');
  const figCaption = $('[data-fig2-caption]');
  const FIG_CAPTIONS = {
    ah: '<b>Action history.</b> The robot’s recent actions. With the observation history, this is all the adapted encoder sees.',
    oh: '<b>Observation history.</b> What the robot measured over recent steps. With the action history, it feeds the adapted encoder.',
    student: '<b>Adapted LSTM encoder (student).</b> Predicts the latent <i>z</i> from observation and action history alone, without privileged information. The reported results use the privileged path; switching to this one is the next step.',
    zs: '<b>Latent <i>z</i>.</b> A compact representation of object and environment variation that conditions the high-level policy.',
    pi: '<b>Privileged info.</b> Object properties the simulator knows, including physical properties that are hard to observe from onboard sensing.',
    teacher: '<b>LSTM encoder (teacher).</b> Maps a history of privileged information to the latent context vector <i>z</i> during training.',
    zt: '<b>Teacher latent.</b> The latent built from privileged information. This is the one the policy uses during training.',
    sup: '<b>Supervise.</b> The teacher’s latent is the target the student learns to predict.',
    reg: '<b>Regularize.</b> The teacher’s latent is also kept close to the student’s, so the student can follow it (Regularized Online Adaptation).',
    inf: '<b>Inference.</b> The path for deployment: the student’s latent feeds the policy.',
    train: '<b>Training.</b> The path used in training: the teacher’s latent feeds the policy.',
    sw: '<b>Switch.</b> Chooses which latent reaches the policy: the teacher’s in training, the student’s at inference.',
    hl: '<b>High-level policy π: (x[t], z[t]) → a[t].</b> Trained with PPO. From the task observation and the latent, it decides where to approach, how to push and when to settle.',
    act: '<b>Action.</b> A planar body-frame velocity command a<sub>t</sub> = [v<sub>x</sub>, v<sub>y</sub>, ω<sub>z</sub>]: forward speed, sideways speed and yaw rate.',
    obs: '<b>Observation x[t].</b> Base velocities, gravity direction, the previous action, robot–object and object–goal geometry and headings, and object motion.',
    ll: '<b>Low-level policy.</b> A pre-trained locomotion controller, frozen during task training and slightly different for each robot. It tracks the velocity command.',
    prop: '<b>Proprioceptive state.</b> The robot’s own joint and body measurements, used by the locomotion controller.',
    robot: '<b>Joint targets.</b> Commands for the 12 leg joints. The robot moves the object through whole-body contact: no arm, no grasp.',
    hier: '<b>Hierarchical policy.</b> The learned high-level policy issues velocity commands; the frozen low-level policy turns them into joint targets.',
  };
  const FIG_EXTRA = { hl: ['hier'], ll: ['hier'], hier: ['hl', 'll'] };
  const FIG_DEFAULT = figCaption ? figCaption.innerHTML : '';

  function wireFig(svg) {
    const parts = $$('[data-n], [data-k]', svg);
    const edgeEnds = {};
    $$('[data-k]', svg).forEach((el) => { edgeEnds[el.dataset.k] = el.dataset.e.split(' '); });
    const focus = (id) => {
      const nodes = new Set([id]);
      const edges = new Set();
      if (edgeEnds[id]) {
        edges.add(id);
        edgeEnds[id].forEach((n) => nodes.add(n));
      } else {
        Object.entries(edgeEnds).forEach(([k, ends]) => {
          if (ends.includes(id)) { edges.add(k); ends.forEach((n) => nodes.add(n)); }
        });
      }
      (FIG_EXTRA[id] || []).forEach((n) => nodes.add(n));
      svg.classList.add('is-focus');
      parts.forEach((el) => {
        const hot = el.dataset.k ? edges.has(el.dataset.k) : nodes.has(el.dataset.n);
        el.classList.toggle('is-hot', hot);
        if (el.classList.contains('f2-line')) el.classList.toggle('is-flow', hot && !reduce);
      });
      figCaption.innerHTML = FIG_CAPTIONS[id] || FIG_DEFAULT;
    };
    const clear = () => {
      svg.classList.remove('is-focus');
      parts.forEach((el) => el.classList.remove('is-hot', 'is-flow'));
      figCaption.innerHTML = FIG_DEFAULT;
    };
    $$('[data-hit]', svg).forEach((r) => {
      const id = r.dataset.hit;
      r.addEventListener('pointerenter', () => focus(id));
      r.addEventListener('focus', () => focus(id));
      r.addEventListener('click', () => focus(id));
      r.addEventListener('blur', clear);
      r.setAttribute('aria-label', (FIG_CAPTIONS[id] || id).replace(/<[^>]+>/g, ''));
    });
    svg.addEventListener('pointerleave', clear);
  }

  if (figHost && figCaption && window.fetch && 'DOMParser' in window) {
    const img = $('img', figHost);
    fetch(img.getAttribute('src'))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => {
        const svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
        if (!svg || svg.nodeName !== 'svg') return;
        svg.setAttribute('width', '1000');
        svg.setAttribute('height', '848');
        img.replaceWith(document.importNode(svg, true));
        wireFig($('svg', figHost));
      })
      .catch(() => { /* the static figure stays */ });
  }

  /* ---------- citation ---------- */
  const bibCode = $('#cite-bib code');
  const bibText = bibCode ? bibCode.textContent : '';
  if (bibCode) {
    // light syntax colouring
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    bibCode.innerHTML = esc(bibText)
      .replace(/^(@\w+)\{/m, '<span class="k">$1</span>{')
      .replace(/^(\s+)(\w+)(\s+=)/gm, '$1<span class="f">$2</span>$3');
  }
  const copyBtn = $('[data-copy]');
  const copyLabel = $('[data-copy-label]');
  const copyStatus = $('[data-copy-status]');
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall through */ }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(bibText);
      copyBtn.classList.toggle('is-done', ok);
      copyLabel.textContent = ok ? 'Copied' : 'Select and copy';
      copyStatus.textContent = ok ? 'BibTeX copied to the clipboard.' : 'Copy failed. Select the text and copy it.';
      setTimeout(() => { copyBtn.classList.remove('is-done'); copyLabel.textContent = 'Copy'; }, 2200);
    });
  }
})();
