"use strict";

const siteRoot = new URL("./", document.baseURI);
const smallScreen = window.matchMedia("(max-width: 900px)");

class MissingPageElement extends Error {
  constructor(id) {
    super(`页面缺少必需元素 #${id}；HTML 与脚本版本可能不匹配。`);
    this.name = "MissingPageElement";
  }
}

function $(id) {
  const element = document.getElementById(id);
  if (!element) throw new MissingPageElement(id);
  return element;
}

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const owns = (object, key) => isRecord(object) && Object.hasOwn(object, key);
const hasError = (value) => value != null && value !== "" && value !== false;
const cameras = [["agentview", "外部相机"], ["wrist", "腕部相机"]];
const minimalHarness = "minimal-two-tools";
const pythonHarness = "python-tool";
const piHarness = "pi-coding-python";
const robotHarness = "pi-coding-robot";
const simulatorTools = { [pythonHarness]: "python", [piHarness]: "python", [robotHarness]: "bash" };
const historyModes = { retained: "保留历史 · retained", "last-turn": "仅保留上轮 · last-turn" };
const stopLabels = {
  success: "任务成功", step_limit: "步数上限", turn_limit: "轮次上限", env_done: "环境终止",
  agent_finished: "模型结束", no_tool: "未调用工具", max_turns: "轮次上限", done: "运行终止", error: "运行异常",
  running: "运行中…",
};
const poseFields = [
  ["末端位置 eef_pos (m)", "eef_pos"],
  ["末端姿态 eef_quat (xyzw)", "eef_quat"],
  ["夹爪关节 gripper_qpos (m)", "gripper_qpos"],
];
const configFields = [
  ["推理强度", "reasoning_effort"], ["每轮输出 token 上限", "max_tokens"], ["轮次上限", "max_turns"],
  ["控制步上限", "max_steps"], ["工具超时（秒）", "cell_timeout"], ["请求超时（秒）", "request_timeout"],
  ["图像尺寸", "image_size"], ["像素网格", "pixel_grid"], ["初始稳定步", "settle_steps"],
];
const unsetLimits = {
  max_steps: "不设上限", max_turns: "不设上限", cell_timeout: "未设置", request_timeout: "未设置",
  max_tokens: "未设置（由上下文决定）",
};
const samplingFields = ["temperature", "top_p", "top_k", "min_p", "presence_penalty", "frequency_penalty", "repetition_penalty", "seed"];

let runs = [];
let defaultRunID = null;
let indexReady = false;
let activeRun = null;
let trace = null;
let traceRequest = null;
let markers = [];
let marker = null;
let viewMode = "story"; // "story" | "single"
let storyFilter = "all"; // "all" | "action" | "image" | "error"
let showThinking = true;
let showAuditCams = false;
let pauseReplay = null;
let preferModelImages = true;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function valueText(value, missing = "未记录") {
  if (value == null) return missing;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function shortModel(name) {
  if (typeof name !== "string" || !name) return "模型未知";
  return name.includes("/") ? name.split("/").pop() : name;
}

function fmtNum(n, digits = 3) {
  if (!Number.isFinite(n)) return String(n);
  const s = n.toFixed(digits);
  return (n > 0 ? "+" : "") + s;
}

function fmtVec(arr, digits = 3, signed = false) {
  if (!Array.isArray(arr)) return valueText(arr);
  return `[${arr.map((v) => Number.isFinite(v) ? (signed ? fmtNum(v, digits) : v.toFixed(digits)) : valueText(v)).join(", ")}]`;
}

function seconds(value) {
  return Number.isFinite(value) ? `${Number(value.toFixed(2))} s` : "未记录";
}

function historyLabel(mode) {
  return owns(historyModes, mode) ? historyModes[mode] : valueText(mode);
}

function auditCamerasOnly(harness) {
  return harness === minimalHarness || owns(simulatorTools, harness);
}

function hasPiCodingTools(harness) {
  return harness === piHarness || harness === robotHarness;
}

function publicText(value) {
  const text = Array.isArray(value)
    ? value.filter((item) => item?.type === "text" && typeof item.text === "string").map((item) => item.text).join("")
    : value;
  if (typeof text !== "string") return "";
  return text.replace(/<(think|thinking|analysis|reasoning|reasoning_content)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/^[\s\S]*<\/(?:think|thinking|analysis|reasoning|reasoning_content)\s*>/i, "")
    .replace(/<\|channel\|>analysis\b[\s\S]*?(?:<\|channel\|>final(?:<\|message\|>)?|$)/gi, "").trim();
}

function resourceURL(path) {
  if (typeof path !== "string" || !path.trim() || /[\\\u0000-\u001f]/.test(path)) return null;
  const relative = path.trim();
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|[?#])/i.test(relative)) return null;
  try {
    const url = new URL(relative.replace(/^\//, ""), siteRoot);
    if (url.origin !== siteRoot.origin || !url.pathname.startsWith(siteRoot.pathname)) return null;
    const decoded = decodeURIComponent(url.pathname);
    if (decoded.includes("\\") || decoded.split("/").includes("..")) return null;
    return url.href;
  } catch {
    return null;
  }
}

function button(text, handler, className = "button") {
  const result = node("button", className, text);
  result.type = "button";
  result.addEventListener("click", uiEvent(handler));
  return result;
}

function pill(text, tone = "neutral") {
  return node("span", `pill ${tone}`, text);
}

function emptyNote(text) {
  return node("p", "inline-note", text);
}

function disclosure(title, open = false, className = "fold") {
  const details = node("details", className);
  details.open = open;
  details.append(node("summary", "", title));
  return details;
}

function lazyDisclosure(title, build, className = "fold") {
  const details = disclosure(title, false, className);
  details.addEventListener("toggle", function fill() {
    if (!details.open || !details.isConnected) return;
    try {
      details.append(build());
      details.removeEventListener("toggle", fill);
    } catch (error) {
      reportUIError(error, () => showRoute(true));
    }
  });
  return details;
}

function facts(entries) {
  const list = node("dl", "facts");
  for (const [label, value] of entries) {
    const item = node("div");
    item.append(node("dt", "", label), node("dd", "", valueText(value)));
    list.append(item);
  }
  return list;
}

function pretty(value) {
  if (value === undefined) return "未记录";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function labelledLog(label, text, className = "") {
  const block = node("div", "log-block");
  if (label) block.append(node("h5", "field-label", label));
  const pre = node("pre", `log ${className}`);
  pre.append(node("code", "", text));
  block.append(pre);
  return block;
}

function routeURL(runID, turnKey = null) {
  const url = new URL(location.href);
  url.searchParams.set("run", runID);
  if (turnKey == null) url.searchParams.delete("turn");
  else url.searchParams.set("turn", String(turnKey));
  url.hash = "";
  return url;
}

function navigate(runID, turnKey, forceMode = null) {
  if (forceMode) viewMode = forceMode;
  const url = routeURL(runID, turnKey);
  if (url.href !== location.href) history.pushState(null, "", url);
  if (smallScreen.matches) $("library").open = false;
  showRoute();
}

function routeLink(text, runID, turnKey, className, forceMode = null) {
  const anchor = node("a", className, text);
  anchor.href = routeURL(runID, turnKey).href;
  anchor.addEventListener("click", uiEvent((event) => {
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    navigate(runID, turnKey, forceMode);
  }));
  return anchor;
}

function shareButton(runID, turnKey, label = null) {
  const wrap = node("div", "share");
  const copy = button(label ?? (turnKey == null ? "复制运行链接" : "复制本轮链接"), async () => {
    const url = routeURL(runID, turnKey).href;
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = "已复制";
    } catch {
      let field = wrap.querySelector("input");
      if (!field) {
        field = node("input", "share-field");
        field.readOnly = true;
        wrap.append(field);
      }
      field.value = url;
      field.focus();
      field.select();
      copy.textContent = "请按 Ctrl+C";
    }
  }, "button subtle small");
  wrap.append(copy);
  return wrap;
}

function outcome(run) {
  if (run.stop_reason === "running") return { key: "unknown", label: "运行中", tone: "accent" };
  if (run.success === true) return { key: "yes", label: "成功", tone: "good" };
  if (run.success === false) return { key: "no", label: "未成功", tone: "warn" };
  return { key: "unknown", label: "未知", tone: "neutral" };
}

function pageNotice(message = "", tone = "", retry = null) {
  setNotice($("page-notice"), message, tone, retry);
}

function setNotice(notice, message, tone, retry, label = "重试") {
  notice.replaceChildren();
  notice.hidden = !message;
  notice.className = `notice panel ${tone}`;
  notice.setAttribute("role", tone === "problem" ? "alert" : "status");
  if (message) notice.append(node("span", "", message));
  if (retry) notice.append(button(label, retry, "button"));
}

function reportUIError(error, retry) {
  console.error("轨迹阅读器界面错误", error);
  traceRequest?.abort();
  traceRequest = null;
  activeRun = null;
  pauseReplay?.();
  document.getElementById("reader")?.setAttribute("hidden", "");
  document.getElementById("workspace")?.setAttribute("aria-busy", "false");
  const status = document.getElementById("dataset-status");
  if (status) status.textContent = indexReady ? `${runs.length} 条运行索引` : "页面初始化失败";
  let notice = document.getElementById("page-notice") ?? document.getElementById("viewer-error-notice");
  if (!notice) {
    notice = node("div");
    notice.id = "viewer-error-notice";
    document.body.prepend(notice);
  }
  const message = indexReady ? `索引已加载（${runs.length} 条），但界面渲染失败：` : "页面初始化失败：";
  const reload = error instanceof MissingPageElement || !retry;
  setNotice(notice, message + (error?.message ?? String(error)), "problem", reload ? () => location.reload() : retry,
    reload ? "重新加载" : "重试");
}

function uiEvent(handler) {
  return async (event) => {
    try { await handler(event); }
    catch (error) { reportUIError(error, loadIndex); }
  };
}

async function fetchJSON(path, signal) {
  const url = resourceURL(path);
  if (!url) throw new Error("没有有效的站内数据路径。");
  const response = await fetch(url, { signal, cache: "no-cache", mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`HTTP ${response.status} · ${path}`);
  try {
    return await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(`不是有效的 JSON：${path}`);
  }
}

/* ---------- Sidebar Run List ---------- */
function renderRunList() {
  const query = $("search").value.trim().toLowerCase();
  const suite = $("suite-filter").value;
  const result = $("result-filter").value;
  const filtered = runs.filter((run) => {
    const text = [run.id, run.task, run.model, run.suite, run.task_id, run.seed].join(" ").toLowerCase();
    return (!suite || run.suite === suite) && (!result || outcome(run).key === result) && text.includes(query);
  });
  $("match-count").textContent = `${filtered.length} / ${runs.length}`;
  const list = $("run-list");
  list.replaceChildren();
  for (const run of filtered) {
    const link = routeLink(null, run.id, null, "run-link");
    link.title = run.id;
    if (activeRun?.id === run.id) link.setAttribute("aria-current", "page");
    const thumb = node("span", "thumb", "R");
    const url = resourceURL(run.thumbnail);
    if (url) {
      const image = node("img");
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => image.remove(), { once: true });
      image.src = url;
      thumb.append(image);
    }
    const body = node("div", "run-body");
    const status = outcome(run);
    const row = node("div", "run-row");
    row.append(node("span", "suite", valueText(run.suite, "未知")), pill(status.label, status.tone));
    body.append(
      row,
      node("strong", "run-task", valueText(run.task, "任务指令未记录")),
      node("span", "run-stats", `${shortModel(run.model)} · ${valueText(run.turns, "?")} 轮 · ${valueText(run.steps, "?")} 步`),
      node("span", "run-id", run.id),
    );
    link.append(thumb, body);
    list.append(link);
  }
  const note = $("filter-note");
  note.replaceChildren();
  note.hidden = true;
  if (runs.length && (!filtered.length || (activeRun && !filtered.includes(activeRun)))) {
    note.hidden = false;
    note.append(!filtered.length ? "没有匹配的运行。" : "当前查看的运行不在筛选结果中。", button("清除筛选", () => {
      $("search").value = $("suite-filter").value = $("result-filter").value = "";
      renderRunList();
    }, "button subtle small"));
  }
}

/* ---------- Data Helpers ---------- */
function traceMarkers(data) {
  if (!isRecord(data) || !["summary", "turns", "initial", "final", "replay"].some((key) => owns(data, key))) {
    throw new Error("文件不包含轨迹数据。");
  }
  const turns = [...(data.turns ?? [])];
  turns.sort((a, b) => a.turn - b.turn);
  const entries = [{ key: "initial", label: "初始状态", obs: data.initial }];
  let lastObservation = data.initial;
  let lastTurn = 0;
  for (const turn of turns) {
    if (turn.turn !== lastTurn + 1) lastObservation = null;
    const before = turn.calls?.[0]?.before ?? lastObservation;
    const snapshot = auditCamerasOnly(data.summary?.harness) ? before : turn.input ?? before;
    entries.push({ key: String(turn.turn), label: `第 ${turn.turn} 轮`, turn, obs: snapshot });
    lastObservation = Array.isArray(turn.calls) ? snapshot : null;
    for (const call of turn.calls ?? []) {
      if (call.executed !== false) lastObservation = call.after ?? null;
    }
    lastTurn = turn.turn;
  }
  entries.push({ key: "final", label: "最终状态", obs: data.final });
  return entries;
}

function stepRange(call) {
  const before = call.before_step ?? call.before?.step;
  const after = call.after_step ?? call.after?.step;
  const delta = Number.isSafeInteger(before) && Number.isSafeInteger(after) ? after - before : null;
  return { before, after, delta, label: `step ${valueText(before, "?")} → ${valueText(after, "?")}` };
}

function appliedSteps(call) {
  const applied = call.result?.status?.applied_steps;
  if (Number.isSafeInteger(applied) && applied >= 0) return applied;
  const delta = stepRange(call).delta;
  if (delta !== null && delta >= 0) return delta;
  return Array.isArray(call.actions) ? call.actions.length : null;
}

function turnHasAction(turn) {
  return (turn.calls ?? []).some((call) =>
    (appliedSteps(call) ?? 0) > 0 || (call.rpc ?? []).some((r) => r?.method === "execute_action")
  );
}

function turnHasDisplays(turn) {
  return (turn.calls ?? []).some((call) => Array.isArray(call.result?.displays) && call.result.displays.length > 0);
}

function turnHasError(turn) {
  return (turn.calls ?? []).some((call) => hasError(call.result?.error) || (call.rpc ?? []).some((r) => hasError(r?.error)));
}

function turnStepDelta(turn) {
  const calls = (turn.calls ?? []).filter((c) => c.executed !== false);
  if (!calls.length) return { before: null, after: null, delta: 0 };
  const before = calls[0].before_step ?? calls[0].before?.step ?? null;
  const after = calls.at(-1).after_step ?? calls.at(-1).after?.step ?? null;
  const delta = Number.isSafeInteger(before) && Number.isSafeInteger(after) ? after - before : 0;
  return { before, after, delta };
}

/**
 * Resolve the exact images the model actually saw right before generating `turn`.
 * Groups them into `fresh` (from turn - 1) and `carried` (retained from earlier turns).
 */
function resolveModelSeenImages(turn) {
  const context = turn?.input_context;
  const fresh = [];
  const carried = [];
  const earlierCalls = markers
    .filter((entry) => entry.turn && entry.turn.turn < turn.turn)
    .flatMap((entry) => (entry.turn.calls ?? []).map((call) => ({ turn: entry.turn.turn, call })));

  if (isRecord(context) && Array.isArray(context.tool_results)) {
    for (const item of context.tool_results) {
      if (!item || !(item.image_count > 0) || typeof item.id !== "string") continue;
      const origins = earlierCalls.filter(
        (o) => o.call.id === item.id && (!owns(item, "source_turn") || o.turn === item.source_turn)
      );
      if (origins.length !== 1) continue;
      const origin = origins[0];
      const displays = origin.call.result?.displays;
      if (!Array.isArray(displays) || !displays.length) continue;
      const bucket = origin.turn === turn.turn - 1 ? fresh : carried;
      for (const d of displays) {
        bucket.push({ ...d, sourceTurn: origin.turn, toolName: origin.call.name, callId: origin.call.id });
      }
    }
  } else if (turn.turn > 1) {
    // Fallback when input_context was not logged: look at previous turn's displays.
    const prev = markers.find((m) => m.turn?.turn === turn.turn - 1)?.turn;
    for (const call of prev?.calls ?? []) {
      for (const d of call.result?.displays ?? []) {
        fresh.push({ ...d, sourceTurn: prev.turn, toolName: call.name, callId: call.id });
      }
    }
  }
  return { fresh, carried, total: fresh.length + carried.length };
}

/* ---------- Lightbox & Image Figures ---------- */
function closeLightbox() {
  const box = $("lightbox");
  if (!box.open) return;
  if (typeof box.close === "function") box.close();
  else box.removeAttribute("open");
}

function zoom(url, caption) {
  pauseReplay?.();
  const image = $("lightbox-image");
  $("lightbox-title").textContent = caption;
  $("lightbox-error").hidden = true;
  image.alt = caption;
  image.hidden = false;
  image.src = url;
  const box = $("lightbox");
  if (typeof box.showModal === "function") box.showModal();
  else box.setAttribute("open", "");
}

function imageFigure(kind, { path, title, detail, description }) {
  const figure = node("figure", `image-card ${kind}`);
  const caption = node("figcaption");
  caption.append(node("strong", "", title), node("span", "", detail));
  const url = resourceURL(path);
  if (!url) {
    figure.append(node("div", "image-missing", path ? "图像地址无效" : "图像未记录"), caption);
    return figure;
  }
  const enlarge = button(null, () => zoom(url, description), `image-button ${kind}-button`);
  enlarge.setAttribute("aria-label", `放大${description}`);
  const image = node("img");
  image.alt = description;
  image.decoding = "async";
  image.loading = "lazy";
  image.addEventListener("error", () => enlarge.replaceWith(node("div", "image-missing", "图像加载失败")), { once: true });
  image.src = url;
  const affordance = node("span", "zoom-hint", "⤢ 放大");
  affordance.setAttribute("aria-hidden", "true");
  enlarge.append(image, affordance);
  figure.append(enlarge, caption);
  return figure;
}

function displayGallery(displays, sourceLabel) {
  const gallery = node("div", "display-gallery");
  for (const [index, display] of displays.entries()) {
    const title = typeof display?.title === "string" && display.title.trim() ? display.title : `图 ${index + 1}`;
    const { width, height } = display ?? {};
    const size = [width, height].every((n) => Number.isSafeInteger(n) && n > 0) ? `${width}×${height}` : "";
    const detail = [display.sourceTurn ? `第 ${display.sourceTurn} 轮` : null, size].filter(Boolean).join(" · ");
    gallery.append(imageFigure("display", {
      path: display?.url, title, detail, description: `${sourceLabel} · ${title}${detail ? ` (${detail})` : ""}`,
    }));
  }
  return gallery;
}

/* ---------- Overview Header ---------- */
function samplingFacts(source) {
  if (!isRecord(source)) return [];
  return samplingFields.filter((key) => owns(source, key)).map((key) => [key, source[key]]);
}

function renderOverview(run) {
  const overview = $("overview");
  overview.replaceChildren();
  const heading = node("div", "overview-heading");
  const title = node("div");
  title.append(
    node("p", "eyebrow", `EPISODE / ${valueText(run.suite, "未知任务集")} #${valueText(run.task_id, "?")}`),
    node("h2", "task-title", valueText(run.task, "任务指令未记录")),
    node("p", "episode-id", run.id),
  );
  const badges = node("div", "overview-badges");
  const status = outcome(run);
  badges.append(pill(shortModel(run.model), "ink"));
  if (run.reasoning_effort) badges.append(pill(`effort: ${run.reasoning_effort}`, "accent"));
  badges.append(pill(status.label, status.tone));
  heading.append(title, badges);

  const metrics = node("div", "metrics");
  const stop = owns(stopLabels, run.stop_reason) ? stopLabels[run.stop_reason] : valueText(run.stop_reason);
  for (const [label, value, detail] of [
    ["模型轮次", run.turns, "轮"],
    ["控制步数", run.steps, "步"],
    ["运行耗时", seconds(run.seconds), ""],
    ["停止原因", stop, run.stop_reason && run.stop_reason !== stop ? run.stop_reason : ""],
  ]) {
    const metric = node("div", "metric");
    metric.append(node("span", "field-label", label), node("strong", "", valueText(value)));
    if (detail && value != null) metric.append(node("small", "", detail));
    metrics.append(metric);
  }

  const identity = node("div", "overview-identity");
  const params = [["完整模型名", run.model], ["初态 / 种子", `${valueText(run.init_id)} / ${valueText(run.seed)}`]];
  if (run.image_size) params.push(["渲染分辨率", `${run.image_size}×${run.image_size}`]);
  if (run.harness) params.push(["Harness", run.harness]);
  identity.append(facts(params), shareButton(run.id, null));
  overview.append(heading, metrics, identity);

  const config = disclosure("运行配置与采样参数");
  const entries = configFields.map(([label, key]) => [label, run[key] === null && owns(unsetLimits, key) ? unsetLimits[key] : run[key]]);
  if (owns(run, "history_mode")) entries.push(["历史模式", historyLabel(run.history_mode)]);
  if (owns(run, "context_length")) entries.push(["上下文窗口", run.context_length]);
  entries.push(...samplingFacts(run.sampling));
  config.append(facts(entries));
  overview.append(config);

  if (hasError(run.error)) overview.append(labelledLog("运行异常", valueText(run.error), "error-log"));
  document.title = `${valueText(run.task, run.id)} · RUA 轨迹阅读器`;
}

/* ---------- Human-Friendly Robot RPC Summary ---------- */
function renderRpcStrip(rpcs) {
  if (!Array.isArray(rpcs) || !rpcs.length) return null;
  const strip = node("div", "rpc-strip");
  for (const rpc of rpcs) {
    const method = rpc?.method || "rpc";
    const err = hasError(rpc?.error);
    const res = isRecord(rpc?.result) ? rpc.result : null;
    const kind = err ? "err" : method === "execute_action" ? "action" : method === "get_pose" ? "pose" : "";
    const row = node("div", `rpc-row ${kind}`);

    if (method === "execute_action") {
      const act = rpc.params?.action;
      const repeat = rpc.params?.repeat;
      const steps = Number.isSafeInteger(rpc.step_before) && Number.isSafeInteger(rpc.step_after) ? rpc.step_after - rpc.step_before : res?.applied_steps;
      row.append(node("span", "rpc-method", "🦾 execute_action"));
      if (Array.isArray(act) && act.length === 7) {
        const trans = fmtVec(act.slice(0, 3), 3, true);
        const rot = act.slice(3, 6).some((v) => Math.abs(v) > 1e-6) ? ` rot=${fmtVec(act.slice(3, 6), 2, true)}` : "";
        const grip = ` grip=${act[6]}`;
        row.append(node("span", "rpc-detail", `d=${trans}${rot}${grip}${repeat != null ? ` ×${repeat}` : ""}`));
      }
      if (Number.isSafeInteger(steps)) row.append(pill(`+${steps} 步`, "ink"));
      if (err) {
        row.append(pill(`报错: ${rpc.error}`, "bad"));
      } else if (res) {
        if (res.reached === true) row.append(pill("✓ 到位", "good"));
        else if (res.stalled === true) row.append(pill("⚠ 碰撞/停滞", "warn"));
        else if (res.reached === false) row.append(pill("未完全到位", "warn"));
        if (Array.isArray(res.actual_delta) && res.actual_delta.length === 6) {
          row.append(node("span", "rpc-detail", `实走=${fmtVec(res.actual_delta.slice(0, 3), 3, true)}m`));
        }
        if (Number.isFinite(res.gripper_width)) {
          row.append(node("span", "rpc-detail", `夹爪宽=${res.gripper_width.toFixed(4)}m`));
        }
        if (res.success === true) row.append(pill("任务成功!", "good"));
      }
    } else if (method === "get_pose") {
      row.append(node("span", "rpc-method", "📍 get_pose()"));
      if (err) row.append(pill(`报错: ${rpc.error}`, "bad"));
      else if (res) {
        const parts = [];
        if (Array.isArray(res.eef_pos)) parts.push(`eef=${fmtVec(res.eef_pos, 3)}`);
        if (Number.isFinite(res.gripper_width)) parts.push(`grip_w=${res.gripper_width.toFixed(4)}m`);
        if (parts.length) row.append(node("span", "rpc-detail", parts.join(" · ")));
      }
    } else if (method === "getobservation") {
      const cam = rpc.params?.camera ?? "both";
      row.append(node("span", "rpc-method", `📷 getobservation('${cam}')`));
      if (err) row.append(pill(`报错: ${rpc.error}`, "bad"));
      else if (res?.image_shapes) {
        const shapes = Object.entries(res.image_shapes).map(([k, v]) => `${k}:${Array.isArray(v) ? v.slice(0, 2).join("×") : v}`).join(", ");
        row.append(node("span", "rpc-detail", shapes));
      }
    } else {
      row.append(node("span", "rpc-method", `${method}()`), node("span", "rpc-detail", err ? rpc.error : pretty(rpc.params)));
    }
    strip.append(row);
  }
  return strip;
}

/* ---------- Shared Narrative Turn Body (Used in Story Flow AND Single-Turn View) ---------- */
function renderCopyableCode(label, codeText, className = "source-log") {
  const wrap = node("div", "code-wrap");
  const bar = node("div", "code-bar");
  bar.append(node("span", "field-label", label));
  const pre = node("pre", `log ${className}`);
  pre.append(node("code", "", codeText));
  let area = null;
  const copy = button("复制", async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      copy.textContent = "已复制";
    } catch {
      if (!area) {
        area = node("textarea", `${pre.className} bash-command`);
        area.readOnly = true;
        area.rows = Math.min(12, codeText.split("\n").length);
        area.value = codeText;
        pre.replaceWith(area);
      }
      area.focus();
      area.select();
      copy.textContent = "已选中";
    }
  }, "button small subtle");
  bar.append(copy);
  wrap.append(bar, pre);
  return wrap;
}

function renderActionCard(call, index) {
  const result = call.result ?? {};
  const err = hasError(result.error);
  const card = node("div", `action-card${err ? " has-error" : ""}`);

  const head = node("div", "action-card-head");
  const left = node("div", "action-card-left");
  const name = valueText(call.name, "tool");
  left.append(node("span", `tool-tag ${name}`, `${name}`));

  const steps = appliedSteps(call);
  const range = stepRange(call);
  let headline = "";
  if (name === "read") headline = `读取 ${valueText(call.args?.path, "")}`;
  else if (name === "write") headline = `写入 ${valueText(call.args?.path, "")}`;
  else if (name === "edit") headline = `编辑 ${valueText(call.args?.path, "")}`;
  else if (name === "bash") {
    const rpcActions = (call.rpc ?? []).filter((r) => r?.method === "execute_action").length;
    const rpcPoses = (call.rpc ?? []).filter((r) => r?.method === "get_pose").length;
    const rpcObs = (call.rpc ?? []).filter((r) => r?.method === "getobservation").length;
    const bits = [];
    if (rpcActions) bits.push(`执行动作 ${rpcActions} 次`);
    if (rpcObs) bits.push(`采样相机 ${rpcObs} 次`);
    if (rpcPoses) bits.push(`读取位姿 ${rpcPoses} 次`);
    headline = bits.length ? bits.join(" · ") : "运行 Bash / Python 脚本";
  } else {
    headline = `调用 #${index + 1}`;
  }
  left.append(node("span", "action-summary", headline));

  const right = node("div", "action-card-left");
  if (steps && steps > 0) right.append(pill(`step ${range.before} → ${range.after} (+${steps})`, "ink"));
  if (err) right.append(pill("执行报错", "bad"));
  if (result.status?.success === true) right.append(pill("任务成功", "good"));
  head.append(left, right);
  card.append(head);

  // 1. Robot RPC summary right at the top for bash calls
  const rpcStrip = renderRpcStrip(call.rpc);
  if (rpcStrip) card.append(rpcStrip);

  // 2. Directly visible arguments / command / code
  if (name === "bash" && typeof call.args?.command === "string") {
    card.append(renderCopyableCode("执行的命令 / 脚本", call.args.command));
  } else if (name === "write" && typeof call.args?.content === "string") {
    card.append(renderCopyableCode(`写入内容 (${call.args.path})`, call.args.content));
  } else if (name === "edit") {
    card.append(renderCopyableCode(`修改片段 (${call.args?.path ?? ""})`, pretty(call.args?.edits ?? call.args), "wrapped-log"));
  } else if (name === "python" && typeof (call.args?.code ?? call.code) === "string") {
    card.append(renderCopyableCode("Python 代码", call.args?.code ?? call.code));
  }

  // 3. Returned images (especially for `read` — what the model just read!)
  if (Array.isArray(result.displays) && result.displays.length) {
    const label = name === "read" ? "👁 模型通过 read 看到的图像" : "👁 工具返回的图像";
    const obsBox = node("div", "obs-strip");
    obsBox.append(node("span", "field-label", label), displayGallery(result.displays, `${name} 返回`));
    card.append(obsBox);
  }

  // 4. Directly visible stdout / stderr / error (skip boilerplate "Read image file" when displays already shown)
  const stdout = typeof result.stdout === "string" ? result.stdout.trim() : "";
  const isImageBoilerplate = name === "read" && result.displays?.length && /^Read image file/i.test(stdout);
  if (stdout && !isImageBoilerplate) {
    card.append(labelledLog(name === "read" ? "读取到的文本" : "命令输出 · stdout", stdout, "wrapped-log"));
  }
  if (typeof result.value === "string" && result.value.trim()) {
    card.append(labelledLog("返回值 · value", result.value, "wrapped-log"));
  }
  if (typeof result.stderr === "string" && result.stderr.trim()) {
    card.append(labelledLog("标准错误 · stderr", result.stderr, "error-log"));
  }
  if (err) {
    card.append(labelledLog("工具报错 · error", pretty(result.error), "error-log"));
  }

  return card;
}

function renderAuditDrawer(turn) {
  const drawer = lazyDisclosure("底层审计详情（位姿对比 · 原始 7D 动作 · 请求上下文 · Token）", () => {
    const box = node("div", "audit-grid");
    const meta = [
      ["结束原因", turn.finish_reason],
      ["耗时", seconds(turn.seconds)],
      ["Prompt tokens", turn.usage?.prompt_tokens],
      ["Completion tokens", turn.usage?.completion_tokens],
      ["Total tokens", turn.usage?.total_tokens],
      ...samplingFacts(turn.sampling),
    ];
    box.append(facts(meta));

    if (isRecord(turn.input_context)) {
      const ctx = turn.input_context;
      const ctxFold = disclosure(`本轮 HTTP 请求输入审计（${ctx.images?.length ?? 0} 张图 · ${ctx.tool_results?.length ?? 0} 条工具结果）`);
      ctxFold.append(facts([
        ["可用工具", Array.isArray(ctx.tool_names) ? ctx.tool_names.join(", ") : null],
        ["历史模式", historyLabel(ctx.history_mode)],
        ["消息角色数", Array.isArray(ctx.roles) ? ctx.roles.length : null],
      ]));
      if (typeof ctx.latest_tool_text === "string" && ctx.latest_tool_text) {
        ctxFold.append(labelledLog("发给模型的最近一条工具文本", ctx.latest_tool_text, "wrapped-log"));
      }
      box.append(ctxFold);
    }

    for (const [idx, call] of (turn.calls ?? []).entries()) {
      if (Array.isArray(call.actions) && call.actions.length) {
        box.append(lazyDisclosure(`调用 #${idx + 1} 底层 7D 逐 tick 动作（${call.actions.length} 步）`, () => actionsTable(call)));
      }
      if (Array.isArray(call.rpc) && call.rpc.length) {
        box.append(lazyDisclosure(`调用 #${idx + 1} 完整 RPC 载荷（${call.rpc.length} 条）`, () => rpcList(call)));
      }
    }
    return box;
  }, "fold audit-fold");
  return drawer;
}

function populateTurnNarrative(container, entry, { expandedThinking, includeAuditCams }) {
  const turn = entry.turn;
  container.replaceChildren();

  // ① What the model saw going INTO this turn
  const seen = resolveModelSeenImages(turn);
  const obsStage = node("div", "stage-block");
  const obsHead = node("div", "stage-header");
  const obsTitle = node("span", "stage-title");
  obsTitle.append(node("span", "stage-dot obs"), "模型本轮看到的观测（模型输入）");
  obsHead.append(obsTitle);
  if (seen.fresh.length) obsHead.append(pill(`新收到 ${seen.fresh.length} 张图`, "good"));
  else if (seen.carried.length) obsHead.append(pill(`沿用历史 ${seen.carried.length} 张图`, "neutral"));
  else obsHead.append(pill("首轮无输入图", "neutral"));
  obsStage.append(obsHead);

  if (seen.fresh.length) {
    const strip = node("div", "obs-strip");
    strip.append(displayGallery(seen.fresh, "模型本轮新看到的图"));
    if (seen.carried.length) {
      strip.append(lazyDisclosure(`另有 ${seen.carried.length} 张保留在上下文中的更早图像`, () =>
        displayGallery(seen.carried, "上下文历史图像")
      ));
    }
    obsStage.append(strip);
  } else if (seen.carried.length) {
    const latestTurn = seen.carried.at(-1).sourceTurn;
    const latestBatch = seen.carried.filter((im) => im.sourceTurn === latestTurn);
    const bar = node("div", "obs-empty-strip");
    bar.append(node("span", "", `本轮前没有新读图；上下文保留着第 ${latestTurn} 轮等共 ${seen.carried.length} 张历史图。`));
    let previewBox = null;
    const toggle = button(`查看最近看到的 ${latestBatch.length} 张图`, () => {
      if (!previewBox) {
        previewBox = node("div", "obs-strip");
        previewBox.append(displayGallery(latestBatch, `第 ${latestTurn} 轮看到`));
        obsStage.append(previewBox);
        toggle.textContent = "收起历史图";
      } else {
        previewBox.hidden = !previewBox.hidden;
        toggle.textContent = previewBox.hidden ? `查看最近看到的 ${latestBatch.length} 张图` : "收起历史图";
      }
    }, "button small subtle");
    bar.append(toggle);
    obsStage.append(bar);
  } else {
    obsStage.append(node("div", "obs-empty-strip", "首轮仅收到任务文本指令，尚未读取相机图像。"));
  }

  // Optional simulator ground-truth camera comparison
  if (includeAuditCams && isRecord(entry.obs?.images)) {
    const afterObs = (turn.calls ?? []).at(-1)?.after ?? entry.obs;
    const cmp = node("div", "audit-compare-box");
    const cmpHead = node("div", "stage-header");
    cmpHead.append(node("span", "field-label", `仿真真实视角对照（本轮后 step ${valueText(afterObs?.step, "?")} · 非模型自动输入）`),
      pill("仿真审计图", "warn"));
    const grid = node("div", "audit-compare-grid");
    for (const [camKey, camLabel] of cameras) {
      grid.append(imageFigure("camera", {
        path: afterObs?.images?.[camKey], title: camLabel, detail: `step ${valueText(afterObs?.step, "?")}`,
        description: `第 ${turn.turn} 轮仿真审计 · ${camLabel}`,
      }));
    }
    cmp.append(cmpHead, grid);
    obsStage.append(cmp);
  }
  container.append(obsStage);

  // ② What the model thought & said
  const visible = publicText(turn.content);
  const reasoning = typeof turn.reasoning === "string" ? turn.reasoning.trim() : "";
  if (visible || reasoning) {
    const thinkStage = node("div", "stage-block");
    const thinkHead = node("div", "stage-header");
    const thinkTitle = node("span", "stage-title");
    thinkTitle.append(node("span", "stage-dot think"), "模型在想什么（思考与公开说明）");
    thinkHead.append(thinkTitle);
    if (reasoning) thinkHead.append(node("span", "muted", `思考 ${reasoning.length} 字符`));
    thinkStage.append(thinkHead);

    if (visible) thinkStage.append(node("div", "public-callout", visible));
    if (reasoning) {
      if (expandedThinking) {
        const box = node("div", "think-box");
        const long = reasoning.length > 650 || reasoning.split("\n").length > 10;
        const textEl = node("div", `think-text${long ? " clamped" : ""}`, reasoning);
        box.append(textEl);
        if (long) {
          const foot = node("div", "think-footer");
          foot.append(node("span", "muted", "思考内容较长，可滚动或一键展开"));
          const expandBtn = button("展开全部思考", () => {
            const clamped = textEl.classList.toggle("clamped");
            expandBtn.textContent = clamped ? "展开全部思考" : "收起高度";
          }, "button small subtle");
          foot.append(expandBtn);
          box.append(foot);
        }
        thinkStage.append(box);
      } else {
        thinkStage.append(lazyDisclosure(`展开思考过程（${reasoning.length} 字符）`, () => {
          const box = node("div", "think-box");
          box.append(node("div", "think-text", reasoning));
          return box;
        }));
      }
    }
    container.append(thinkStage);
  }

  // ③ What the model did (Tool calls, scripts, robot actions, and read images)
  const actStage = node("div", "stage-block");
  const actHead = node("div", "stage-header");
  const actTitle = node("span", "stage-title");
  actTitle.append(node("span", "stage-dot act"), "模型做了什么（工具调用与执行结果）");
  actHead.append(actTitle);
  actStage.append(actHead);

  const calls = turn.calls ?? [];
  if (!calls.length) {
    actStage.append(emptyNote("本轮未调用工具（模型直接文字回复结束）。"));
  } else {
    const stack = node("div", "action-stack");
    for (const [idx, call] of calls.entries()) stack.append(renderActionCard(call, idx));
    actStage.append(stack);
  }
  container.append(actStage);

  // ④ Optional deep audit drawer
  container.append(renderAuditDrawer(turn));
}

/* ---------- Story Flow View (Default Smooth Human Reading Mode) ---------- */
function renderAnchorCard(entry) {
  const card = node("article", "turn-card is-anchor");
  card.id = `turn-card-${entry.key}`;
  const head = node("div", "turn-card-head");
  const title = node("div", "turn-card-title");
  title.append(node("span", "turn-badge", entry.label), pill(`step ${valueText(entry.obs?.step, "?")}`, "ink"));
  head.append(title, button("在单轮精查中打开", () => navigate(activeRun.id, entry.key, "single"), "button small subtle"));
  const body = node("div", "turn-card-body");
  if (isRecord(entry.obs?.images)) {
    const grid = node("div", "audit-compare-grid");
    for (const [camKey, camLabel] of cameras) {
      grid.append(imageFigure("camera", {
        path: entry.obs.images[camKey], title: camLabel, detail: `step ${valueText(entry.obs.step, "?")}`,
        description: `${entry.label} · ${camLabel}`,
      }));
    }
    body.append(grid);
  }
  if (isRecord(entry.obs?.state)) {
    body.append(facts(poseFields.map(([l, k]) => [l, fmtVec(entry.obs.state[k], 4)])));
  }
  card.append(head, body);
  return card;
}

function renderStoryFilters() {
  const turnEntries = markers.filter((m) => m.turn);
  const counts = {
    all: turnEntries.length,
    action: turnEntries.filter((m) => turnHasAction(m.turn)).length,
    image: turnEntries.filter((m) => turnHasDisplays(m.turn)).length,
    error: turnEntries.filter((m) => turnHasError(m.turn)).length,
  };
  const wrap = $("story-filters");
  wrap.replaceChildren();
  for (const [key, label] of [
    ["all", `全部 (${counts.all})`],
    ["action", `有动作 (${counts.action})`],
    ["image", `有读图 (${counts.image})`],
    ["error", `有报错 (${counts.error})`],
  ]) {
    const chip = button(label, () => {
      storyFilter = key;
      renderStoryFeed();
    }, "chip");
    chip.setAttribute("aria-pressed", String(storyFilter === key));
    wrap.append(chip);
  }

  const jump = $("story-jump");
  jump.replaceChildren();
  const placeholder = node("option", "", "快速跳转轮次…");
  placeholder.value = "";
  jump.append(placeholder);
  for (const entry of markers) {
    const opt = node("option", "", entry.turn ? `${entry.label} (${(entry.turn.calls ?? []).map((c) => c.name).join("+") || "结束"})` : entry.label);
    opt.value = entry.key;
    jump.append(opt);
  }
}

function renderStoryFeed(scrollToKey = null) {
  renderStoryFilters();
  const feed = $("story-feed");
  feed.replaceChildren();

  const initialEntry = markers.find((m) => m.key === "initial");
  const finalEntry = markers.find((m) => m.key === "final");
  if (storyFilter === "all" && initialEntry) feed.append(renderAnchorCard(initialEntry));

  let matched = 0;
  for (const entry of markers) {
    if (!entry.turn) continue;
    const t = entry.turn;
    if (storyFilter === "action" && !turnHasAction(t)) continue;
    if (storyFilter === "image" && !turnHasDisplays(t)) continue;
    if (storyFilter === "error" && !turnHasError(t)) continue;
    matched++;

    const card = node("article", "turn-card");
    card.id = `turn-card-${entry.key}`;
    const head = node("div", "turn-card-head");
    const title = node("div", "turn-card-title");
    title.append(node("span", "turn-badge", entry.label));

    const toolNames = [...new Set((t.calls ?? []).map((c) => c.name))];
    for (const tn of toolNames) title.append(pill(tn, tn === "read" ? "good" : "accent"));
    const span = turnStepDelta(t);
    if (span.delta > 0) title.append(pill(`step ${span.before} → ${span.after} (+${span.delta})`, "ink"));
    if (turnHasError(t)) title.append(pill("有报错", "bad"));

    const meta = node("div", "turn-card-meta");
    if (Number.isFinite(t.seconds)) meta.append(node("span", "", seconds(t.seconds)));
    if (Number.isFinite(t.usage?.completion_tokens)) meta.append(node("span", "", `out ${t.usage.completion_tokens} tok`));
    meta.append(
      button("单轮精查", () => navigate(activeRun.id, entry.key, "single"), "button small subtle"),
      shareButton(activeRun.id, entry.key, "链接"),
    );
    head.append(title, meta);

    const body = node("div", "turn-card-body");
    populateTurnNarrative(body, entry, { expandedThinking: showThinking, includeAuditCams: showAuditCams });
    card.append(head, body);
    feed.append(card);
  }

  if (!matched) {
    feed.append(emptyNote("当前筛选条件下没有匹配的轮次。"));
  }
  if (storyFilter === "all" && finalEntry) feed.append(renderAnchorCard(finalEntry));

  if (scrollToKey) {
    const target = document.getElementById(`turn-card-${scrollToKey}`);
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/* ---------- Single-Turn Mode & Step-by-Step Replay ---------- */
function renderTimeline() {
  const count = markers.length - 2;
  $("turn-count").textContent = `${count} 轮 · 可用 ←/→ 翻页`;
  const list = $("turn-list");
  list.replaceChildren();
  for (const entry of markers) {
    const link = routeLink(null, activeRun.id, entry.key, "turn-link", "single");
    link.dataset.key = entry.key;
    let label = "";
    if (!entry.turn) label = `step ${valueText(entry.obs?.step, "?")}`;
    else {
      const tools = (entry.turn.calls ?? []).map((c) => c.name).join("+") || "结束";
      const delta = turnStepDelta(entry.turn).delta;
      label = delta > 0 ? `${tools} · +${delta}步` : tools;
    }
    link.append(node("strong", "", entry.label), node("span", "", label));
    list.append(link);
  }
}

function showMarker(key) {
  const target = key == null ? (markers.find((e) => e.turn) ?? markers[0]) : markers.find((e) => e.key === key);
  const index = markers.indexOf(target);
  $("prev-turn").disabled = index <= 0;
  $("next-turn").disabled = index < 0 || index >= markers.length - 1;
  const list = $("turn-list");
  for (const link of list.children) {
    if (target && link.dataset.key === target.key) {
      link.setAttribute("aria-current", "step");
      const rect = link.getBoundingClientRect();
      const rail = list.getBoundingClientRect();
      if (rect.right > rail.right) list.scrollLeft += rect.right - rail.right;
      if (rect.left < rail.left) list.scrollLeft += rect.left - rail.left;
    } else link.removeAttribute("aria-current");
  }
  if (!target) {
    stopViewing();
    marker = null;
    $("inspector").hidden = true;
    pageNotice(`本运行没有编号为「${key}」的节点。`, "problem");
    return;
  }
  pageNotice();
  stopViewing();
  marker = target;
  $("inspector").hidden = false;
  const heading = $("turn-heading");
  const lead = node("div");
  lead.append(node("h2", "", target.label), node("p", "muted", valueText(trace.summary?.task ?? activeRun.task, activeRun.id)));
  heading.replaceChildren(lead, shareButton(activeRun.id, target.key));

  const body = $("single-turn-body");
  if (target.turn) {
    populateTurnNarrative(body, target, { expandedThinking: true, includeAuditCams: false });
    $("observation-fold").open = false;
  } else {
    body.replaceChildren();
    $("observation-fold").open = true;
  }
  renderObservations(target);
}

function observationSources(entry, turnLabel) {
  const sources = [{ name: entry.turn ? turnLabel : entry.label, obs: entry.obs }];
  for (const [index, call] of (entry.turn?.calls ?? []).entries()) {
    if (index > 0 || call.before !== entry.obs) sources.push({ name: `调用 ${index + 1} · 执行前`, obs: call.before });
    sources.push({ name: `调用 ${index + 1} · 执行后`, obs: call.after });
  }
  return sources;
}

function renderObservations(entry) {
  const pane = $("observations");
  pane.replaceChildren();
  const auditOnly = auditCamerasOnly(trace.summary?.harness);
  const sources = observationSources(entry, auditOnly ? "本轮前仿真快照" : "本轮模型输入");
  const replay = trace.replay;
  const frames = Array.isArray(replay?.frames) ? replay.frames : [];
  let replaying = false;
  let frameIndex = frames.findIndex((frame) => Number.isSafeInteger(entry.obs?.step) && frame?.step === entry.obs.step);
  if (frameIndex < 0) frameIndex = 0;
  let timer = null;

  const heading = node("div", "section-heading compact");
  heading.append(node("h3", "", "仿真审计视角与逐步重放"));
  const tabs = node("div", "segmented");
  const snapshots = button("快照对比", () => changeMode(false), "segment");
  const replayTab = button(`逐步重放 · ${frames.length} 帧`, () => changeMode(true), "segment");
  if (frames.length) {
    tabs.append(snapshots, replayTab);
    heading.append(tabs);
  } else heading.append(node("span", "muted", "无逐步重放记录"));
  pane.append(heading);

  const toolbar = node("div", "observation-toolbar");
  const sourceLabel = node("label", "source-label", "快照时刻");
  const source = node("select");
  for (const [index, item] of sources.entries()) {
    const option = node("option", "", item.name);
    option.value = String(index);
    source.append(option);
  }
  source.addEventListener("change", paint);
  sourceLabel.append(source);
  toolbar.append(sourceLabel);
  pane.append(toolbar);

  const controls = node("div", "replay-controls");
  const play = button("播放", togglePlay, "button primary");
  play.disabled = frames.length < 2;
  const slider = node("input", "progress");
  slider.type = "range";
  slider.min = "0";
  slider.max = String(Math.max(0, frames.length - 1));
  slider.step = "1";
  slider.addEventListener("input", () => { stop(); setFrame(Number(slider.value)); });
  const progressLabel = node("span", "frame-counter");
  controls.append(play, slider, progressLabel, node("span", "speed", "4 帧/秒"));
  pane.append(controls);

  const observationLabel = node("div", "observation-meta");
  const gallery = node("div", "camera-pair");
  const pose = disclosure("此时机器人位姿");
  const poseBody = node("div");
  pose.append(poseBody);
  pane.append(observationLabel, gallery, pose);

  function stop() {
    clearInterval(timer);
    timer = null;
    play.textContent = "播放";
  }
  function setFrame(index) {
    frameIndex = index;
    paint();
  }
  function togglePlay() {
    if (timer !== null) { stop(); return; }
    if (!replaying || frames.length < 2) return;
    if (frameIndex === frames.length - 1) setFrame(0);
    play.textContent = "暂停";
    timer = setInterval(() => {
      setFrame(frameIndex + 1);
      if (frameIndex === frames.length - 1) stop();
    }, 250);
  }
  function changeMode(replayMode) {
    stop();
    replaying = replayMode;
    snapshots.setAttribute("aria-pressed", String(!replayMode));
    replayTab.setAttribute("aria-pressed", String(replayMode));
    toolbar.hidden = replayMode;
    controls.hidden = !replayMode;
    paint();
  }
  function paint() {
    const snapshot = sources[Number(source.value)];
    const obs = replaying ? frames[frameIndex] : snapshot.obs;
    const raw = obs?.images;
    observationLabel.replaceChildren(pill(`step ${valueText(obs?.step, "?")}`, "ink"));
    if (replaying) {
      slider.value = String(frameIndex);
      progressLabel.textContent = `${frameIndex + 1} / ${frames.length} 帧`;
      if (replay.verified === true) observationLabel.append(pill("已验证 LIBERO 重放", "good"));
    } else {
      observationLabel.append(node("span", "muted", `${snapshot.name} · 仿真审计图（未自动发给模型）`));
    }
    gallery.replaceChildren(...cameras.map(([key, label]) => imageFigure("camera", {
      path: raw?.[key], title: label, detail: key, description: `${label} · step ${valueText(obs?.step, "?")}`,
    })));
    const state = obs?.state;
    poseBody.replaceChildren(isRecord(state) ? facts(poseFields.map(([l, k]) => [l, fmtVec(state[k], 4)])) : emptyNote("无位姿记录。"));
  }

  pauseReplay = stop;
  changeMode(false);
}

/* ---------- Audit Tables ---------- */
function dataTable(headers, caption) {
  const wrap = node("div", "table-scroll");
  const table = node("table");
  table.append(node("caption", "visually-hidden", caption));
  const row = table.createTHead().insertRow();
  for (const title of headers) {
    const th = node("th", "", title);
    th.scope = "col";
    row.append(th);
  }
  wrap.append(table);
  return { wrap, body: table.createTBody() };
}

function actionsTable(call) {
  const actions = call.actions;
  if (!Array.isArray(actions) || !actions.length) return emptyNote("没有逐步动作记录。");
  const { wrap, body } = dataTable(["step", "底层平移 [dx,dy,dz]", "底层旋转 [rx,ry,rz]", "grip", "reward", "success"], "底层 7D 动作");
  for (const action of actions) {
    const row = body.insertRow();
    const v = action?.action ?? [];
    row.append(
      node("th", "", valueText(action?.step)),
      node("td", "vector", fmtVec(v.slice(0, 3), 3, true)),
      node("td", "vector", fmtVec(v.slice(3, 6), 3, true)),
      node("td", "", valueText(v[6])),
      node("td", "", valueText(action?.reward)),
      node("td", "", valueText(action?.success)),
    );
  }
  return wrap;
}

function rpcList(call) {
  if (!Array.isArray(call.rpc) || !call.rpc.length) return emptyNote("没有嵌套 RPC 记录。");
  const list = node("div", "rpc-list");
  for (const rpc of call.rpc) {
    const err = hasError(rpc?.error);
    const item = lazyDisclosure(null, () => {
      const payload = node("div", "rpc-payload");
      payload.append(labelledLog("params", pretty(rpc?.params)));
      if (owns(rpc, "result")) payload.append(labelledLog("result", pretty(rpc.result)));
      if (err) payload.append(labelledLog("error", pretty(rpc.error), "error-log"));
      return payload;
    }, "fold rpc-item");
    const summary = item.firstElementChild;
    summary.append(
      node("span", "rpc-name", `#${valueText(rpc?.seq, "?")} ${valueText(rpc?.method)}`),
      node("span", "rpc-steps", `step ${valueText(rpc?.step_before, "?")} → ${valueText(rpc?.step_after, "?")}`),
      pill(err ? "错误" : "正常", err ? "bad" : "good"),
    );
    list.append(item);
  }
  return list;
}

/* ---------- Mode Switching & Routing ---------- */
function applyViewMode(turnKey = null) {
  const isStory = viewMode === "story";
  $("mode-story").setAttribute("aria-pressed", String(isStory));
  $("mode-single").setAttribute("aria-pressed", String(!isStory));
  $("story-controls").hidden = !isStory;
  $("single-controls").hidden = isStory;
  $("turn-list").hidden = isStory;
  $("story-feed").hidden = !isStory;
  $("inspector").hidden = isStory;
  if (isStory) {
    stopViewing();
    renderStoryFeed(turnKey);
  } else {
    renderTimeline();
    showMarker(turnKey ?? marker?.key ?? null);
  }
}

function stopViewing() {
  pauseReplay?.();
  pauseReplay = null;
  closeLightbox();
}

function clearTrace() {
  traceRequest?.abort();
  traceRequest = null;
  stopViewing();
  trace = null;
  marker = null;
  markers = [];
  $("story-feed").replaceChildren();
  $("turn-list").replaceChildren();
  $("single-turn-body").replaceChildren();
  $("observations").replaceChildren();
}

async function showRoute(force = false) {
  try { await renderRoute(force); }
  catch (error) { reportUIError(error, () => showRoute(true)); }
}

async function renderRoute(force) {
  if (!indexReady || !runs.length) return;
  const params = new URL(location.href).searchParams;
  const id = params.get("run") ?? defaultRunID;
  const turnKey = params.get("turn");
  const run = runs.find((item) => item.id === id);

  if (activeRun === run && !force) {
    if (trace) {
      applyViewMode(turnKey);
      return;
    }
    if (traceRequest) return;
  }

  clearTrace();
  activeRun = run || null;
  storyFilter = "all";
  renderRunList();
  $("reader").hidden = !run;
  $("workspace").setAttribute("aria-busy", "false");
  if (!run) {
    pageNotice(`索引中没有运行「${id}」。请从左侧列表选择。`, "problem");
    $("library").open = true;
    return;
  }
  renderOverview(run);
  if (!run.trace) {
    pageNotice("此条索引缺少轨迹文件路径。", "problem");
    return;
  }

  const controller = new AbortController();
  traceRequest = controller;
  pageNotice("正在加载完整轨迹…");
  $("workspace").setAttribute("aria-busy", "true");
  try {
    let data, entries;
    try {
      data = await fetchJSON(run.trace, controller.signal);
      if (controller.signal.aborted) return;
      entries = traceMarkers(data);
    } catch (error) {
      if (!controller.signal.aborted) pageNotice(`无法读取轨迹：${error.message}`, "problem", () => showRoute(true));
      return;
    }
    trace = data;
    markers = entries;
    pageNotice();
    renderOverview({ ...run, ...data.summary, id: run.id });
    applyViewMode(turnKey);
  } finally {
    if (traceRequest === controller) {
      traceRequest = null;
      $("workspace").setAttribute("aria-busy", "false");
    }
  }
}

async function fetchRunIndex() {
  const data = await fetchJSON("data/runs.json");
  if (data?.version !== 1 || !Array.isArray(data.runs)) throw new Error("需要 version: 1 和 runs 数组。");
  const ids = new Set();
  for (const run of data.runs) {
    if (!isRecord(run) || typeof run.id !== "string" || !run.id || ids.has(run.id)) throw new Error("运行 ID 缺失或重复。");
    ids.add(run.id);
  }
  return { runs: data.runs, defaultRunID: ids.has(data.default_run) ? data.default_run : data.runs[0]?.id };
}

async function loadIndex() {
  try {
    $("workspace").setAttribute("aria-busy", "true");
    if (!indexReady) {
      $("dataset-status").textContent = "正在读取索引…";
      pageNotice("正在读取 data/runs.json…");
      let index;
      try {
        index = await fetchRunIndex();
      } catch (error) {
        $("dataset-status").textContent = "索引加载失败";
        pageNotice(`无法加载 data/runs.json：${error.message}`, "problem", loadIndex);
        return;
      }
      runs = index.runs;
      defaultRunID = index.defaultRunID;
      indexReady = true;
    }
    $("dataset-status").textContent = `${runs.length} 条运行`;
    const filter = $("suite-filter");
    const suites = [...new Set(runs.map((r) => r.suite).filter(Boolean))].sort();
    filter.replaceChildren(...["", ...suites].map((s) => {
      const opt = node("option", "", s || "全部任务集");
      opt.value = s;
      return opt;
    }));
    for (const id of ["search", "suite-filter", "result-filter"]) $(id).disabled = !runs.length;
    renderRunList();
    if (runs.length) await showRoute(true);
    else pageNotice("当前没有可查看的 Episode（runs 为空）。");
  } catch (error) {
    reportUIError(error, loadIndex);
  } finally {
    if (!traceRequest) document.getElementById("workspace")?.setAttribute("aria-busy", "false");
  }
}

function goRelative(delta) {
  const next = markers[markers.indexOf(marker) + delta];
  if (next && activeRun) navigate(activeRun.id, next.key, "single");
}

function startViewer() {
  $("mode-story").addEventListener("click", uiEvent(() => { viewMode = "story"; applyViewMode(); }));
  $("mode-single").addEventListener("click", uiEvent(() => { viewMode = "single"; applyViewMode(marker?.key); }));
  $("toggle-thinking").addEventListener("change", uiEvent((e) => { showThinking = e.target.checked; if (trace && viewMode === "story") renderStoryFeed(); }));
  $("toggle-audit-cams").addEventListener("change", uiEvent((e) => { showAuditCams = e.target.checked; if (trace && viewMode === "story") renderStoryFeed(); }));
  $("story-jump").addEventListener("change", uiEvent((e) => {
    const key = e.target.value;
    if (!key) return;
    if (storyFilter !== "all") {
      storyFilter = "all";
      renderStoryFeed(key);
    } else {
      document.getElementById(`turn-card-${key}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    e.target.value = "";
  }));
  $("prev-turn").addEventListener("click", uiEvent(() => goRelative(-1)));
  $("next-turn").addEventListener("click", uiEvent(() => goRelative(1)));
  $("search").addEventListener("input", uiEvent(renderRunList));
  $("suite-filter").addEventListener("change", uiEvent(renderRunList));
  $("result-filter").addEventListener("change", uiEvent(renderRunList));
  $("close-lightbox").addEventListener("click", closeLightbox);
  $("lightbox").addEventListener("click", (event) => { if (event.target === $("lightbox")) closeLightbox(); });
  $("lightbox").addEventListener("close", () => $("lightbox-image").removeAttribute("src"));
  $("lightbox-image").addEventListener("error", () => {
    $("lightbox-image").hidden = true;
    $("lightbox-error").hidden = false;
  });
  document.addEventListener("keydown", (event) => {
    if (viewMode !== "single" || !trace || $("lightbox").open) return;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
    if (event.key === "ArrowLeft") { event.preventDefault(); goRelative(-1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); goRelative(1); }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) pauseReplay?.(); });
  $("observation-fold").addEventListener("toggle", () => { if (!$("observation-fold").open) pauseReplay?.(); });
  window.addEventListener("popstate", () => showRoute());
  $("library").open = !smallScreen.matches;
  smallScreen.addEventListener("change", (event) => { $("library").open = !event.matches; });
  loadIndex();
}

try { startViewer(); }
catch (error) { reportUIError(error); }
