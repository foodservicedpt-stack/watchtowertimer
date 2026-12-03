let paragraphs = [
  { length: 64 }, { length: 76 }, { length: 162 }, { length: 114 }, { length: 104, read: true },
  { length: 129 }, { length: 149 }, { length: 139, read: true, image: true }, { length: 144, read: true }, { length: 103 },
  { length: 86 }, { length: 106 }, { length: 144, read: true }, { length: 100 }, { length: 127 },
  { length: 102 }, { length: 151 }, { length: 85, read: true }, { length: 101, image: true }, { length: 101 },
];

const $ = (id) => document.getElementById(id);
const state = { total: 60 * 60, elapsed: 0, running: false, lastTick: 0, timer: null, schedule: [], notice: "" };
let articleOriginalParagraphs = paragraphs.map((paragraph) => ({ ...paragraph }));
let currentArticleKey = "";
let corrections = { durations: {}, flags: {} };
let correctionsDirty = false;
const els = {
  clock: $("clock"), phase: $("phase-label"), ring: $("progress-ring"), ringValue: $("progress-value"), start: $("start-pause"),
  countdown: document.querySelector(".countdown-meter"), countdownFill: $("countdown-fill"), countdownLabel: $("countdown-label"),
  expected: $("expected-paragraph"), cardNumber: $("paragraph-number"), cardTitle: $("paragraph-title"), eventList: $("event-list"),
  paragraphTime: $("paragraph-time"), fill: $("segment-fill"), list: $("paragraph-list"), note: $("redistribution-note"),
  total: $("total-minutes"), intro: $("intro-seconds"), review: $("review-seconds"), closing: $("closing-seconds"), notes: $("notes"),
  articleTitle: $("article-title"), articleMeta: $("article-meta"), articleBadge: $("article-badge"), articleStatus: $("article-status"),
  kicker: $("current-kicker"), ideal: $("ideal-paragraph"), pace: $("pace-indicator"), paceLabel: $("pace-label"), connection: $("connection-label"),
  prepareTitle: $("prepare-article-title"), prepareMeta: $("prepare-article-meta"), prepareTotal: $("prepare-total"),
  prepareCount: $("prepare-count"), prepareList: $("preparation-list"), playIcon: document.querySelector(".play-icon"),
};

function format(seconds) {
  const value = Math.max(0, Math.round(seconds));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}
function settings() { return { intro: +els.intro.value, review: +els.review.value, closing: +els.closing.value }; }
function isCircuitMode() { return state.total === 30 * 60; }

// Agrupa los párrafos en "bloques de estudio": los párrafos que comparten la
// misma pregunta se analizan juntos (p. ej. la pregunta "1, 2." engloba los
// párrafos 1 y 2, así que forman un único bloque).
function buildBlocks() {
  const blocks = [];
  let current = null;
  paragraphs.forEach((p, index) => {
    const number = p.number || index + 1;
    const question = p.question || number;
    if (!current || current.question !== question) {
      current = { question, paragraphs: [] };
      blocks.push(current);
    }
    current.paragraphs.push({ ...p, number });
  });
  return blocks;
}
function blockFirst(block) { return block.paragraphs[0].number; }
function blockLast(block) { return block.paragraphs[block.paragraphs.length - 1].number; }
function blockParts(block) { return Math.max(1, block.paragraphs[0]?.parts || 1); }
function blockWeight(block) {
  let base = 0;
  for (const p of block.paragraphs) base += p.length + (p.image ? 42 : 0) + (p.read ? 35 : 0) + (p.box ? 35 : 0);
  // Una pregunta con varias partes (a), b), c)...) necesita un poco más de tiempo.
  base += (blockParts(block) - 1) * 40;
  return base;
}
function weights(from = 0) {
  const blocks = buildBlocks();
  const span = Math.max(1, blocks.length - 1);
  return blocks.slice(from).map((block, index) => {
    // Posición 0..1 a lo largo del artículo: los primeros bloques reciben un
    // poco menos de tiempo y los últimos un poco más (la discusión suele
    // desarrollarse y alargarse hacia el final).
    const position = Math.min(1, (from + index) / span);
    return blockWeight(block) * (0.9 + 0.2 * position);
  });
}
function segment(kind, label, start, duration, block = null) {
  return { kind, label, start, end: start + Math.max(0, duration), duration: Math.max(0, duration), block };
}
// Plan inicial: desde "start", las preguntas se reparten el tiempo según su peso y al
// final van el repaso y la conclusión. Al pasar de pregunta el reparto es a partes
// iguales (ver "redistribute").
function addRemainingSchedule(start) {
  const values = settings();
  let available = Math.max(0, state.total - start);
  const blocks = buildBlocks();
  const blockWeights = weights(0);
  const totalWeight = blockWeights.reduce((sum, weight) => sum + weight, 0);
  let review = 0;
  let closing = 0;
  if (totalWeight) {
    closing = Math.min(values.closing, available);
    available -= closing;
    review = Math.min(values.review, available);
    available -= review;
  } else {
    // Sin preguntas (artículo vacío): repaso y conclusión se reparten todo el tiempo.
    const tail = values.review + values.closing;
    review = tail ? available * values.review / tail : 0;
    closing = available - review;
  }
  const savedDurations = typeof corrections === "undefined" ? {} : corrections.durations;
  const manual = blocks.map((block) => {
    const value = Number(savedDurations?.[String(block.question)]);
    return Number.isFinite(value) ? Math.max(15, value) : null;
  });
  const manualTotal = manual.reduce((sum, value) => sum + (value ?? 0), 0);
  const scaleManual = manualTotal > available && manualTotal > 0 ? available / manualTotal : 1;
  const fixedTotal = manualTotal * scaleManual;
  const automaticWeight = blockWeights.reduce((sum, weight, index) => sum + (manual[index] == null ? weight : 0), 0);
  const automaticTime = Math.max(0, available - fixedTotal);
  let cursor = start;
  const schedule = blockWeights.map((weight, index) => {
    const block = blocks[index];
    const first = blockFirst(block);
    const last = blockLast(block);
    const label = first === last ? `Pregunta ${block.question}` : `Pregunta ${block.question} · párrs. ${first}–${last}`;
    const duration = manual[index] != null
      ? manual[index] * scaleManual
      : automaticWeight ? automaticTime * weight / automaticWeight : 0;
    const item = segment("paragraph", label, cursor, duration, index);
    cursor = item.end;
    return item;
  });
  if (totalWeight && automaticWeight === 0 && fixedTotal < available) review += available - fixedTotal;
  schedule.push(segment("review", "Repaso", cursor, review));
  cursor += review;
  schedule.push(segment("closing", "Conclusión", cursor, closing));
  return schedule;
}
function rebuildFullSchedule() {
  const intro = Math.min(settings().intro, state.total);
  state.schedule = [segment("intro", "Introducción", 0, intro), ...addRemainingSchedule(intro)];
}
function activeSegment() {
  return state.schedule.find((item) => state.elapsed < item.end) || state.schedule.at(-1);
}
function progress(segment) {
  if (!segment?.duration) return 1;
  return Math.min(1, Math.max(0, (state.elapsed - segment.start) / segment.duration));
}
function updateCard(current) {
  const blocks = buildBlocks();
  const block = current.block != null ? blocks[current.block] : null;
  const nextBlock = current.block != null ? blocks[current.block + 1] : current.kind === "intro" ? blocks[0] : null;
  if (els.expected) {
    els.expected.textContent = block
      ? `Vas por el párrafo ${blockFirst(block)}${blockLast(block) !== blockFirst(block) ? `–${blockLast(block)}` : ""}`
      : current.kind === "intro" ? "Vas por la introducción" : current.kind === "review" ? "Vas por el repaso" : "Vas por la conclusión";
  }
  if (els.ideal) els.ideal.textContent = nextBlock ? `Lo ideal: párrafo ${blockFirst(nextBlock)}` : block ? "Lo ideal: terminar las preguntas" : current.kind === "intro" ? `Lo ideal: empezar el párrafo ${blocks[0] ? blockFirst(blocks[0]) : 1}` : "Lo ideal: mantener el ritmo";
  els.cardNumber.textContent = block ? (blockFirst(block) === blockLast(block) ? blockFirst(block) : `${blockFirst(block)}–${blockLast(block)}`) : "—";
  if (els.kicker) els.kicker.textContent = block ? `Párrafo ${blockFirst(block)}${blockLast(block) !== blockFirst(block) ? `–${blockLast(block)}` : ""} · pregunta ${block.question}` : current.kind === "intro" ? "Bienvenida" : current.kind === "review" ? "Repaso" : "Conclusión";
  els.cardTitle.textContent = current.kind === "intro" ? "Comienza con tus comentarios iniciales"
    : current.kind === "review" ? "Haz las tres preguntas de repaso"
    : current.kind === "closing" ? "Cierra el estudio con tu conclusión"
    : block.paragraphs.length > 1 ? `Pregunta ${block.question} · párrafos ${blockFirst(block)}–${blockLast(block)}`
    : `Pregunta ${block.question}`;
  els.eventList.innerHTML = "";
  if (block) {
    let flags = 0;
    if (block.paragraphs.some((p) => p.read)) { els.eventList.insertAdjacentHTML("beforeend", '<span class="event-tag"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5c3-.9 5.7-.3 8 1.7v12c-2.3-2-5-2.6-8-1.7v-12Zm16 0c-3-.9-5.7-.3-8 1.7v12c2.3-2 5-2.6 8-1.7v-12Z"/></svg>Lea</span>'); flags++; }
    if (block.paragraphs.some((p) => p.image)) { els.eventList.insertAdjacentHTML("beforeend", '<span class="event-tag is-image"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 6"/></svg>Imagen</span>'); flags++; }
    if (block.paragraphs.some((p) => p.box)) { els.eventList.insertAdjacentHTML("beforeend", '<span class="event-tag is-box">Recuadro</span>'); flags++; }
    const parts = blockParts(block);
    if (parts > 1) els.eventList.insertAdjacentHTML("beforeend", `<span class="event-tag">${Array.from({ length: parts }, (_, i) => String.fromCharCode(97 + i)).join(" · ")}</span>`);
    if (flags === 0 && parts <= 1) els.eventList.insertAdjacentHTML("beforeend", '<span class="event-tag">Comentario</span>');
  }
  els.paragraphTime.innerHTML = `${format(current.end - state.elapsed)}<small>restantes</small>`;
  els.fill.style.width = `${progress(current) * 100}%`;
}
function drawMap(current) {
  els.list.innerHTML = buildBlocks().map((block, blockIndex) => {
    const first = blockFirst(block);
    const last = blockLast(block);
    const hasRead = block.paragraphs.some((p) => p.read);
    const hasImage = block.paragraphs.some((p) => p.image);
    const hasBox = block.paragraphs.some((p) => p.box);
    const selected = current.block === blockIndex ? "is-current" : "";
    const done = state.schedule.some((item) => item.block === blockIndex && item.end <= state.elapsed) ? "is-done" : "";
    const label = first === last ? `${first}` : `${first}–${last}`;
    // El tiempo asignado a cada pregunta se ve en el mapa: al pasar de pregunta los
    // números cambian, que es exactamente lo que se reparte.
    const tramo = state.schedule.find((item) => item.block === blockIndex);
    const asignado = tramo ? format(tramo.duration) : "";
    const cabecera = first === last ? `Pregunta ${block.question} · párr. ${first}` : `Pregunta ${block.question} · párrs. ${first}–${last}`;
    const title = asignado ? `${cabecera} · ${asignado}` : cabecera;
    const eventClass = hasRead ? "has-event has-read" : hasImage || hasBox ? "has-event" : "";
    return `<span class="paragraph-chip ${selected} ${done} ${eventClass}" title="${title}" aria-label="${title}">${label}${asignado ? `<small class="chip-time">${asignado}</small>` : ""}</span>`;
  }).join("");
}
function render() {
  const current = activeSegment();
  const remaining = state.total - state.elapsed;
  const percentage = Math.min(100, state.elapsed / state.total * 100);
  els.clock.textContent = format(remaining);
  els.clock.setAttribute("aria-label", `${format(remaining)} restantes`);
  const remainingPercent = Math.min(100, Math.max(0, remaining / state.total * 100));
  if (els.countdownFill) els.countdownFill.style.width = `${remainingPercent}%`;
  if (els.countdownLabel) els.countdownLabel.textContent = format(remaining);
  if (els.countdown) els.countdown.setAttribute("aria-valuenow", String(Math.round(remainingPercent)));
  els.ring.style.background = `conic-gradient(#d7ad60 ${percentage * 3.6}deg, rgba(255,255,255,.16) 0deg)`;
  els.ringValue.textContent = `${Math.round(percentage)}%`;
  els.phase.textContent = state.running ? current.label : state.elapsed ? "En pausa" : "Listo para empezar";
  els.start.querySelector("span:last-child").textContent = state.running ? "Pausar" : state.elapsed ? "Continuar" : "Iniciar";
  if (els.playIcon) els.playIcon.textContent = state.running ? "Ⅱ" : "▶";
  els.expected.textContent = current.label;
  els.note.textContent = state.notice || (current.block != null ? "La siguiente pregunta empieza automáticamente al terminar esta cuenta atrás." : "El estudio cambiará automáticamente al siguiente tramo.");
  const pace = els.pace;
  if (pace) {
    pace.classList.remove("is-ahead", "is-behind");
    els.paceLabel.textContent = state.elapsed && !state.running ? "En pausa" : "A tiempo";
  }
  updateCard(current); drawMap(current);
}
function stopTimer() {
  state.running = false;
  if (state.timer) window.clearInterval(state.timer);
  state.timer = null;
}
function advanceClock() {
  const now = Date.now();
  const previousSecond = Math.floor(state.elapsed);
  state.elapsed += (now - state.lastTick) / 1000;
  state.lastTick = now;
  if (state.elapsed >= state.total) { state.elapsed = state.total; stopTimer(); releaseWakeLock(); }
  render();
  announceSegmentChange();
  if (Math.floor(state.elapsed) !== previousSecond || !state.running) saveAppState();
}
function startPause() {
  if (state.running) { stopTimer(); render(); releaseWakeLock(); saveAppState(); return; }
  state.running = true;
  state.lastTick = Date.now();
  state.timer = window.setInterval(advanceClock, 200);
  render();
  requestWakeLock();
  saveAppState();
}
function reset() { stopTimer(); state.elapsed = 0; state.notice = ""; rebuildFullSchedule(); render(); releaseWakeLock(); saveAppState(); }
function setTotal(minutes) {
  state.total = minutes * 60;
  els.total.value = minutes;
  document.querySelectorAll(".preset").forEach((button) => button.classList.toggle("is-active", +button.dataset.total === minutes));
  reset();
  savePreferences();
}
// Reparte a partes iguales el tiempo que sobraba entre los tramos que quedan: cada uno
// gana los mismos segundos sobre lo que ya tenía, así que las preguntas conservan su
// peso relativo. Si ya no queda ninguna pregunta, el reparto es entre repaso y
// conclusión (antes ese rato se perdía y el plan terminaba antes que el reloj).
function redistribute(fromIndex, sobrante) {
  const tail = state.schedule.slice(fromIndex);
  const questions = tail.filter((item) => item.kind === "paragraph");
  const heirs = questions.length ? questions : tail.filter((item) => item.kind !== "paragraph");
  const share = heirs.length ? sobrante / heirs.length : 0;
  let cursor = state.elapsed;
  return tail.map((item) => {
    const duration = item.duration + (heirs.includes(item) ? share : 0);
    const laid = { ...item, start: cursor, duration, end: cursor + duration };
    cursor = laid.end;
    return laid;
  });
}
// "Pasar ahora": el tiempo que todavía tenía asignado este tramo se reparte entre los
// que quedan. El tramo que se deja atrás se cierra en el instante del salto: así el plan
// sigue siendo una línea continua, no se pierde el rato ya dedicado y el mapa lo refleja.
function passNow() {
  const current = activeSegment();
  if (!current || current.kind === "closing") return;
  const index = state.schedule.indexOf(current);
  const kept = state.schedule.slice(0, index);
  const spent = { ...current, end: state.elapsed, duration: Math.max(0, state.elapsed - current.start) };
  const sobrante = Math.max(0, current.end - state.elapsed);
  const tail = redistribute(index + 1, sobrante);
  const restantes = tail.filter((item) => item.kind === "paragraph").length;
  state.schedule = [...kept, spent, ...tail];
  if (current.kind === "intro") state.notice = `Introducción acortada: ${format(sobrante)} a partes iguales entre las ${restantes} preguntas.`;
  else if (restantes) state.notice = `${format(sobrante)} a partes iguales entre las ${restantes} preguntas restantes.`;
  else if (current.kind === "paragraph") state.notice = `Última pregunta: ${format(sobrante)} a partes iguales entre el repaso y la conclusión.`;
  else state.notice = `Repaso acortado: ${format(sobrante)} para la conclusión.`;
  render();
}
function isValidArticle(article) {
  return article && typeof article.title === "string" && Array.isArray(article.paragraphs)
    && article.paragraphs.length >= 5 && article.paragraphs.every((item) => Number.isFinite(item.length) && item.length > 0);
}
function displayArticle(article, status) {
  els.articleTitle.textContent = article.title;
  const articleMeta = `${(article.week || "Atalaya de esta semana").toLocaleLowerCase("es")} · ${article.paragraphs.length} párrafos`;
  els.articleMeta.textContent = articleMeta;
  const questionCount = buildBlocks().length;
  els.articleBadge.textContent = questionCount < article.paragraphs.length ? `${questionCount} preguntas · ${article.paragraphs.length} párrs.` : `${article.paragraphs.length} párrafos`;
  els.articleStatus.textContent = status;
  if (els.prepareTitle) els.prepareTitle.textContent = article.title;
  if (els.prepareMeta) els.prepareMeta.textContent = articleMeta;
  if (els.prepareTotal) els.prepareTotal.textContent = `${article.paragraphs.length} párrafos`;
  if (els.prepareCount) els.prepareCount.textContent = `${questionCount} preguntas`;
  renderPreparationList();
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]);
}
function renderPreparationList() {
  if (!els.prepareList) return;
  const blocks = buildBlocks();
  els.prepareList.innerHTML = blocks.map((block, index) => {
    const first = blockFirst(block);
    const last = blockLast(block);
    const question = escapeHTML(block.question);
    const time = state.schedule.find((item) => item.block === index);
    const fixedDuration = Number(corrections.durations[String(block.question)]);
    const hasFixedDuration = Number.isFinite(fixedDuration);
    const duration = hasFixedDuration ? format(fixedDuration) : time ? format(time.duration) : "0:00";
    const paragraphsUI = block.paragraphs.map((item) => {
      const paragraphLabel = `Párrafo ${item.number} · ${Number(item.length) || 0} palabras`;
      const toggle = (flag, label, icon, variant = "") => `<button class="prep-toggle ${variant} ${item[flag] ? "is-selected" : ""}" type="button" data-paragraph="${item.number}" data-flag="${flag}" aria-pressed="${Boolean(item[flag])}" aria-label="${label}, párrafo ${item.number}">${icon}<span>${label}</span></button>`;
      return `<div class="prep-paragraph-row"><p class="prep-paragraph-label">${paragraphLabel}</p><div class="prep-toggles">${toggle("read", "Texto", '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5c3-.9 5.7-.3 8 1.7v12c-2.3-2-5-2.6-8-1.7v-12Zm16 0c-3-.9-5.7-.3-8 1.7v12c2.3-2 5-2.6 8-1.7v-12Z"/></svg>')}${toggle("image", "Imagen", '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-5 3 3 3-4 5 6"/></svg>', "is-image")}${toggle("box", "Recuadro", '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 12h8M8 15h5"/></svg>', "is-box")}</div></div>`;
    }).join("");
    return `<article class="question-group"><div class="question-group-head"><div class="question-label"><span class="question-number">${question}</span><span>Pregunta ${question}</span></div><label class="duration-control"><span>Tiempo · ${hasFixedDuration ? "Ajustado" : "Sugerido"}</span><input type="text" inputmode="numeric" autocomplete="off" pattern="[0-9]{1,2}:[0-5][0-9]" value="${duration}" data-time-question="${question}" aria-label="Tiempo asignado a la pregunta ${question}, minutos y segundos" title="Formato minutos:segundos, por ejemplo 2:45" /></label></div><div class="prep-paragraph-list">${paragraphsUI}</div></article>`;
  }).join("");
}
function applyArticleCorrections(article) {
  const pending = correctionsDirty ? corrections : null;
  articleOriginalParagraphs = article.paragraphs.map((paragraph) => ({ ...paragraph }));
  currentArticleKey = `${article.week || ""}|${article.title}`;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "null"); } catch { /* Usa los datos publicados si las preferencias están dañadas. */ }
  const stored = saved?.articleKey === currentArticleKey && saved.corrections
    ? { durations: { ...(saved.corrections.durations || {}) }, flags: { ...(saved.corrections.flags || {}) } }
    : { durations: {}, flags: {} };
  corrections = pending ? {
    durations: { ...stored.durations, ...pending.durations },
    flags: Object.fromEntries([...new Set([...Object.keys(stored.flags), ...Object.keys(pending.flags)])].map((number) => [number, { ...(stored.flags[number] || {}), ...(pending.flags[number] || {}) }])),
  } : stored;
  correctionsDirty = false;
  paragraphs = articleOriginalParagraphs.map((paragraph) => ({ ...paragraph, ...(corrections.flags[String(paragraph.number)] || {}) }));
  if (pending) savePreferences();
  return { ...article, paragraphs };
}
function saveArticleCorrections() {
  savePreferences();
  rebuildFullSchedule();
  renderPreparationList();
  render();
  saveAppState();
}
function parseDuration(value) {
  const match = String(value).trim().match(/^(\d{1,2}):([0-5]\d)$/);
  if (!match) return null;
  const seconds = Number(match[1]) * 60 + Number(match[2]);
  return seconds >= 15 && seconds <= 30 * 60 ? seconds : null;
}
function commitDuration(input) {
  const seconds = parseDuration(input.value);
  if (seconds == null) return false;
  const key = input.dataset.timeQuestion;
  if (corrections.durations[key] === seconds) return true;
  corrections.durations[key] = seconds;
  correctionsDirty = true;
  savePreferences();
  rebuildFullSchedule();
  render();
  saveAppState();
  return true;
}
function restoreDurationInput(input) {
  const index = buildBlocks().findIndex((block) => String(block.question) === input.dataset.timeQuestion);
  const fixed = Number(corrections.durations[input.dataset.timeQuestion]);
  const current = state.schedule.find((item) => item.block === index);
  input.value = Number.isFinite(fixed) ? format(fixed) : current ? format(current.duration) : "0:15";
}
function toggleParagraphFlag(button) {
  const number = Number(button.dataset.paragraph);
  const flag = button.dataset.flag;
  const original = articleOriginalParagraphs.find((paragraph) => paragraph.number === number);
  const current = paragraphs.find((paragraph) => paragraph.number === number);
  if (!original || !current || !["read", "image", "box"].includes(flag)) return;
  const next = !current[flag];
  const entry = corrections.flags[String(number)] || {};
  if (next === Boolean(original[flag])) delete entry[flag];
  else entry[flag] = next;
  if (Object.keys(entry).length) corrections.flags[String(number)] = entry;
  else delete corrections.flags[String(number)];
  correctionsDirty = true;
  paragraphs = articleOriginalParagraphs.map((paragraph) => ({ ...paragraph, ...(corrections.flags[String(paragraph.number)] || {}) }));
  saveArticleCorrections();
}
async function loadWeeklyArticle() {
  try {
    const response = await fetch("./article.json", { cache: "no-store" });
    if (!response.ok) throw new Error("No se pudo consultar la Atalaya actual");
    const sourceArticle = await response.json();
    if (!isValidArticle(sourceArticle)) throw new Error("La estructura del artículo no es válida");
    const article = applyArticleCorrections(sourceArticle);
    displayArticle(article, "Actualizado automáticamente desde jw.org");
    if (!state.running && state.elapsed === 0) { rebuildFullSchedule(); render(); }
    renderPreparationList();
    if (els.connection) els.connection.textContent = navigator.onLine ? "Artículo actualizado" : "Sin conexión";
  } catch {
    const article = applyArticleCorrections({ title: els.articleTitle.textContent, week: els.articleMeta.textContent.replace(/ · \d+ párrafos$/, ""), paragraphs: articleOriginalParagraphs });
    displayArticle(article, "Usando la copia integrada del artículo");
    if (!state.running && state.elapsed === 0) { rebuildFullSchedule(); render(); }
    if (els.connection) els.connection.textContent = navigator.onLine ? "Artículo guardado" : "Modo sin conexión";
  }
}

const SESSION_KEY = "watchtower-timer-session-v2";
const PREFERENCES_KEY = "watchtower-timer-preferences-v2";
let wakeLock = null;
let deferredInstallPrompt = null;
let lastAnnouncedSegment = null;

function saveAppState() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ total: state.total, elapsed: state.elapsed, schedule: state.schedule, wasRunning: state.running, savedAt: Date.now(), page: document.querySelector(".page.is-active")?.dataset.pagePanel || "conducir" }));
  } catch { /* El temporizador sigue funcionando si el almacenamiento está lleno o bloqueado. */ }
}
function savePreferences() {
  try {
    const previous = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "null") || {};
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify({
      intro: +els.intro.value, review: +els.review.value, closing: +els.closing.value,
      wakeLock: $("wake-lock-toggle").checked, vibration: $("vibration-toggle").checked,
      articleKey: currentArticleKey || previous.articleKey || "",
      corrections: currentArticleKey ? corrections : (previous.corrections || { durations: {}, flags: {} }),
    }));
  } catch { /* Los ajustes actuales siguen en memoria para esta sesión. */ }
}
function restoreAppState() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    if (!saved) return "conducir";
    if (Number.isFinite(saved.total) && saved.total >= 20 * 60 && saved.total <= 70 * 60) state.total = saved.total;
    if (Number.isFinite(saved.elapsed)) state.elapsed = Math.min(state.total, Math.max(0, saved.elapsed));
    if (Array.isArray(saved.schedule) && saved.schedule.length && saved.schedule.every((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && Number.isFinite(item.duration))) state.schedule = saved.schedule;
    if (saved.wasRunning && state.elapsed < state.total) state.notice = "Sesión recuperada. Pulsa Continuar cuando estés listo.";
    els.total.value = Math.round(state.total / 60);
    document.querySelectorAll(".preset").forEach((button) => button.classList.toggle("is-active", +button.dataset.total === Math.round(state.total / 60)));
    return state.elapsed > 0 ? "conducir" : (saved.page || "conducir");
  } catch { return "conducir"; }
}
function restorePreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || "null");
    if (!saved) return;
    for (const [key, input, min, max] of [["intro", els.intro, 0, 600], ["review", els.review, 0, 600], ["closing", els.closing, 0, 600]]) {
      if (Number.isFinite(saved[key])) input.value = Math.min(max, Math.max(min, saved[key]));
    }
    $("wake-lock-toggle").checked = Boolean(saved.wakeLock);
    $("vibration-toggle").checked = Boolean(saved.vibration);
  } catch { /* Mantén los valores iniciales cuando las preferencias no se puedan leer. */ }
}
function setPage(name, trackHistory = true) {
  const valid = ["conducir", "preparar", "settings"].includes(name) ? name : "conducir";
  document.querySelectorAll("[data-page-panel]").forEach((page) => {
    const active = page.dataset.pagePanel === valid;
    page.classList.toggle("is-active", active);
    page.hidden = !active;
  });
  document.querySelectorAll(".nav-link[data-page]").forEach((button) => {
    const active = button.dataset.page === valid;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  const hash = valid === "settings" ? "#ajustes" : `#${valid}`;
  if (trackHistory && window.location.hash !== hash) window.history.pushState(null, "", hash);
  saveAppState();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
async function requestWakeLock() {
  if (!$("wake-lock-toggle").checked || !navigator.wakeLock?.request || !state.running) return;
  try { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); }
  catch { /* El dispositivo puede denegar el bloqueo; el temporizador continúa normalmente. */ }
}
async function releaseWakeLock() {
  if (!wakeLock) return;
  try { await wakeLock.release(); } catch { /* El bloqueo ya puede haberse liberado al cerrar la vista. */ }
  wakeLock = null;
}
function announceSegmentChange() {
  const current = activeSegment();
  if (!current) return;
  if (lastAnnouncedSegment !== null && lastAnnouncedSegment !== current.start && state.running && $("vibration-toggle").checked) navigator.vibrate?.(45);
  lastAnnouncedSegment = current.start;
}
function updateConnectionStatus() {
  const offline = !navigator.onLine;
  const container = $("connection-status");
  container.classList.toggle("is-offline", offline);
  els.connection.textContent = offline ? "Modo sin conexión" : "Conectado";
}
function installApp() {
  const help = $("install-help");
  if (!deferredInstallPrompt) { help.hidden = !help.hidden; return; }
  deferredInstallPrompt.prompt();
  deferredInstallPrompt.userChoice.finally(() => { deferredInstallPrompt = null; });
}
function pageFromHash() {
  if (window.location.hash === "#preparar") return "preparar";
  if (window.location.hash === "#ajustes") return "settings";
  return "conducir";
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

$("start-pause").addEventListener("click", startPause);
$("reset").addEventListener("click", reset);
$("next-paragraph").addEventListener("click", () => { passNow(); announceSegmentChange(); saveAppState(); });
document.querySelectorAll(".preset").forEach((button) => button.addEventListener("click", () => setTotal(+button.dataset.total)));
els.prepareList.addEventListener("click", (event) => {
  const button = event.target.closest(".prep-toggle[data-paragraph][data-flag]");
  if (button) toggleParagraphFlag(button);
});
els.prepareList.addEventListener("change", (event) => {
  const input = event.target.closest("[data-time-question]");
  if (!input) return;
  if (!commitDuration(input)) {
    input.setCustomValidity("Escribe los minutos y segundos, por ejemplo 2:45. El tiempo debe ser de 0:15 a 30:00.");
    input.reportValidity();
    input.setCustomValidity("");
    restoreDurationInput(input);
  }
});
els.prepareList.addEventListener("input", (event) => {
  const input = event.target.closest("[data-time-question]");
  if (input) commitDuration(input);
});
els.prepareList.addEventListener("focusout", (event) => {
  const input = event.target.closest("[data-time-question]");
  if (!input) return;
  if (!parseDuration(input.value)) restoreDurationInput(input);
  renderPreparationList();
});
$("clear-corrections").addEventListener("click", () => {
  corrections = { durations: {}, flags: {} };
  correctionsDirty = true;
  paragraphs = articleOriginalParagraphs.map((paragraph) => ({ ...paragraph }));
  saveArticleCorrections();
});
els.total.addEventListener("change", () => setTotal(Math.min(70, Math.max(20, +els.total.value || 60))));
[els.intro, els.review, els.closing].forEach((input) => {
  input.addEventListener("change", () => { savePreferences(); reset(); });
});
document.querySelectorAll(".nav-link[data-page]").forEach((button) => button.addEventListener("click", () => setPage(button.dataset.page)));
document.querySelectorAll("[data-go-page]").forEach((button) => button.addEventListener("click", () => setPage(button.dataset.goPage)));
window.addEventListener("hashchange", () => setPage(pageFromHash(), false));
els.notes.value = localStorage.getItem("watchtower-timer-notes") || "";
els.notes.addEventListener("input", () => localStorage.setItem("watchtower-timer-notes", els.notes.value));
$("clear-notes").addEventListener("click", () => { els.notes.value = ""; localStorage.removeItem("watchtower-timer-notes"); els.notes.focus(); });
$("prep-notes").value = localStorage.getItem("watchtower-timer-prep-notes") || "";
$("prep-notes").addEventListener("input", () => localStorage.setItem("watchtower-timer-prep-notes", $("prep-notes").value));
$("wake-lock-toggle").addEventListener("change", () => { savePreferences(); if ($("wake-lock-toggle").checked) requestWakeLock(); else releaseWakeLock(); });
$("vibration-toggle").addEventListener("change", savePreferences);
$("install-app").addEventListener("click", installApp);
window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); deferredInstallPrompt = event; });
window.addEventListener("online", updateConnectionStatus);
window.addEventListener("offline", updateConnectionStatus);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.running) requestWakeLock(); });
restorePreferences();
const initialPage = restoreAppState();
if (!state.schedule.length) rebuildFullSchedule();
setPage(window.location.hash ? pageFromHash() : initialPage, false);
renderPreparationList();
lastAnnouncedSegment = activeSegment()?.start ?? null;
render();
updateConnectionStatus();
loadWeeklyArticle();
