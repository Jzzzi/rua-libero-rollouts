"use strict";

const siteRoot = new URL("./", document.baseURI);
const smallScreen = window.matchMedia("(max-width: 800px)");
const $ = (id) => document.getElementById(id);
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

let runs = [];
let defaultRunID = null;
let defaultProbe = null;
let prefetched = null;
let indexReady = false;
let activeRun = null;
let trace = null;
let traceRequest = null;
let markers = [];
let marker = null;
let bashTurns = [];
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

function seconds(value) {
  return Number.isFinite(value) ? `${Number(value.toFixed(2))} s` : "未记录";
}

function historyLabel(mode) {
  return owns(historyModes, mode) ? historyModes[mode] : valueText(mode);
}

function auditCamerasOnly(harness) {
  return harness === minimalHarness || owns(simulatorTools, harness);
}

function hasNativePython(harness) {
  return harness === pythonHarness || harness === piHarness;
}

function hasPiCodingTools(harness) {
  return harness === piHarness || harness === robotHarness;
}

function piToolSource(call) {
  if (call.name === "python") return "Python 显示输出";
  if (call.name === "read") return "Pi read · 文件读取";
  return `Pi ${valueText(call.name, "工具")} · 工具返回`;
}

function publicText(value) {
  // Only public text blocks are eligible; never render a whole model message.
  const text = Array.isArray(value)
    ? value.filter((item) => item?.type === "text" && typeof item.text === "string").map((item) => item.text).join("")
    : value;
  if (typeof text !== "string") return "";
  return text.replace(/<(think|thinking|analysis|reasoning|reasoning_content)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/^[\s\S]*<\/(?:think|thinking|analysis|reasoning|reasoning_content)\s*>/i, "")
    .replace(/<\|channel\|>analysis\b[\s\S]*?(?:<\|channel\|>final(?:<\|message\|>)?|$)/gi, "").trim();
}

function resourceURL(path) {
  // A dashboard may be served from / or a subdirectory. Logs only name site assets.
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
  result.addEventListener("click", handler);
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

function lazyDisclosure(title, build) {
  const details = disclosure(title);
  details.addEventListener("toggle", function fill() {
    if (!details.open) return;
    details.removeEventListener("toggle", fill);
    details.append(build());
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

function labelledLog(label, text, className = "") {
  const block = node("div", "log-block");
  block.append(node("h5", "field-label", label));
  const pre = node("pre", `log ${className}`);
  pre.append(node("code", "", text));
  block.append(pre);
  return block;
}

function routeURL(runID, turnKey = null) {
  const url = new URL(location.href);
  url.searchParams.set("run", runID);
  if (turnKey == null) url.searchParams.delete("turn");
  else url.searchParams.set("turn", turnKey);
  url.hash = "";
  return url;
}

function navigate(runID, turnKey) {
  const url = routeURL(runID, turnKey);
  if (url.href !== location.href) history.pushState(null, "", url);
  if (smallScreen.matches) $("library").open = false;
  showRoute();
}

function routeLink(text, runID, turnKey, className) {
  const anchor = node("a", className, text);
  anchor.href = routeURL(runID, turnKey).href;
  anchor.addEventListener("click", (event) => {
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    navigate(runID, turnKey);
  });
  return anchor;
}

function shareButton(runID, turnKey) {
  const wrap = node("div", "share");
  const copy = button(turnKey == null ? "复制运行链接" : "复制节点链接", async () => {
    const url = routeURL(runID, turnKey).href;
    try {
      await navigator.clipboard.writeText(url);
      copy.textContent = "已复制链接";
    } catch {
      let field = wrap.querySelector("input");
      if (!field) {
        field = node("input", "share-field");
        field.readOnly = true;
        field.setAttribute("aria-label", "可复制的直达链接");
        wrap.append(field);
      }
      field.value = url;
      field.focus();
      field.select();
      copy.textContent = "选择并复制链接";
    }
  }, "button subtle");
  wrap.append(copy);
  return wrap;
}

function outcome(run) {
  if (run.success === true) return { key: "yes", label: "成功", tone: "good" };
  if (run.success === false) return { key: "no", label: "未成功", tone: "warn" };
  return { key: "unknown", label: "结果未知", tone: "neutral" };
}

const stopLabels = {
  success: "任务成功", step_limit: "步数上限", turn_limit: "轮次上限", env_done: "环境终止",
  agent_finished: "模型结束", no_tool: "未调用工具", max_turns: "轮次上限", done: "运行终止", error: "运行异常",
};

function pageNotice(message = "", tone = "", retry = null) {
  const notice = $("page-notice");
  notice.replaceChildren();
  notice.hidden = !message;
  notice.className = `notice panel ${tone}`;
  if (message) notice.append(node("span", "", message));
  if (retry) notice.append(button("重试", retry, "button"));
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

function renderRunList() {
  const query = $("search").value.trim().toLowerCase();
  const suite = $("suite-filter").value;
  const result = $("result-filter").value;
  const filtered = runs.filter((run) => {
    const text = [run.id, run.task, run.model, run.suite, run.task_id, run.seed, run.history_mode && historyLabel(run.history_mode)].join(" ").toLowerCase();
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
    row.append(node("span", "suite", valueText(run.suite, "任务集未知")), pill(status.label, status.tone));
    body.append(row, node("strong", "run-task", valueText(run.task, "任务指令未记录")),
      node("span", "run-id", run.id), node("span", "run-stats", `${valueText(run.turns, "?")} 轮 · ${valueText(run.steps, "?")} 步`));
    if (run.history_mode) body.append(node("span", "run-stats", historyLabel(run.history_mode)));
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
    }, "button subtle"));
  }
}

// Older indexes omit tool names. Prefer a trace with an actual Bash call, keeping manifest order as the fallback.
async function findBashDefault() {
  const controller = new AbortController();
  defaultProbe = controller;
  // Keep the site usable if an optional candidate is slow or unavailable.
  const timeout = setTimeout(() => controller.abort(), 8000);
  pageNotice("正在读取运行并定位 Bash 调用…");
  try {
    for (const run of runs) {
      if (controller.signal.aborted) return;
      if (!run.trace) continue;
      let data;
      try { data = await fetchJSON(run.trace, controller.signal); }
      catch { continue; } // An unavailable trace cannot establish the default; selecting it still reports the error.
      if (controller.signal.aborted) return;
      const mode = data?.summary?.history_mode;
      if (typeof mode === "string") run.history_mode = mode;
      const hasBash = Array.isArray(data?.turns) && data.turns.some((turn) => Array.isArray(turn?.calls) && turn.calls.some((call) => call?.name === "bash"));
      if (hasBash) defaultRunID = run.id;
      if (run.id === defaultRunID) prefetched = { id: run.id, data };
      if (hasBash) break;
    }
  } finally {
    clearTimeout(timeout);
    defaultProbe = null;
  }
}

async function loadIndex() {
  indexReady = false;
  $("dataset-status").textContent = "正在读取索引…";
  $("workspace").setAttribute("aria-busy", "true");
  pageNotice("正在读取 data/runs.json…");
  try {
    const data = await fetchJSON("data/runs.json");
    if (data?.version !== 1 || !Array.isArray(data.runs)) throw new Error("需要 version: 1 和 runs 数组。");
    const ids = new Set();
    for (const run of data.runs) {
      if (!isRecord(run) || typeof run.id !== "string" || !run.id || ids.has(run.id)) throw new Error("运行 ID 缺失或重复。");
      ids.add(run.id);
    }
    runs = data.runs;
    defaultRunID = ids.has(data.default_run) ? data.default_run : runs[0]?.id;
    indexReady = true;
    $("dataset-status").textContent = `${runs.length} 条运行索引`;
    const suites = [...new Set(runs.map((run) => run.suite).filter((value) => typeof value === "string" && value))].sort();
    for (const suite of suites) {
      const option = node("option", "", suite);
      option.value = suite;
      $("suite-filter").append(option);
    }
    for (const id of ["search", "suite-filter", "result-filter"]) $(id).disabled = !runs.length;
    renderRunList();
    if (runs.length) {
      if (!new URL(location.href).searchParams.has("run") && !ids.has(data.default_run)) await findBashDefault();
      await showRoute();
    }
    else pageNotice("索引已加载，当前没有可查看的 Episode（runs 为空）。");
  } catch (error) {
    $("dataset-status").textContent = "索引加载失败";
    pageNotice(`无法加载运行索引 data/runs.json。${error.message}`, "problem", loadIndex);
  } finally {
    if (!traceRequest) $("workspace").setAttribute("aria-busy", "false");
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
  bashTurns = [];
  $("timeline-title").closest("section").hidden = true;
  $("inspector").hidden = true;
  renderBashCommands(null);
  for (const id of ["turn-list", "turn-heading", "observations", "model-output", "tool-calls"]) $(id).replaceChildren();
}

async function showRoute(force = false) {
  if (!indexReady || !runs.length) return;
  const params = new URL(location.href).searchParams;
  if (params.has("run")) defaultProbe?.abort();
  const id = params.get("run") ?? defaultRunID;
  const run = runs.find((item) => item.id === id);
  if (activeRun === run && !force) {
    if (trace) {
      showMarker(params.get("turn"));
      return;
    }
    if (traceRequest) return;
  }
  clearTrace();
  activeRun = run || null;
  renderRunList();
  $("reader").hidden = !run;
  $("workspace").setAttribute("aria-busy", "false");
  if (!run) {
    pageNotice(`索引中没有运行「${id}」。请从运行列表选择。`, "problem");
    $("library").open = true;
    return;
  }
  renderOverview(run);
  if (!run.trace) {
    pageNotice("这条索引没有轨迹文件路径，只能查看运行概况。", "problem");
    return;
  }
  const controller = new AbortController();
  traceRequest = controller;
  pageNotice("正在读取所选运行的轨迹…");
  $("workspace").setAttribute("aria-busy", "true");
  try {
    const data = !force && prefetched?.id === run.id ? prefetched.data : await fetchJSON(run.trace, controller.signal);
    if (controller.signal.aborted) return;
    prefetched = null;
    const entries = traceMarkers(data);
    trace = data;
    markers = entries;
    bashTurns = markers.filter((entry) => entry.turn?.calls?.some((call) => call.name === "bash"));
    if (typeof data.summary?.history_mode === "string" && run.history_mode !== data.summary.history_mode) {
      run.history_mode = data.summary.history_mode;
      renderRunList();
    }
    renderOverview({ ...run, ...data.summary, id: run.id });
    renderTimeline();
    showMarker(new URL(location.href).searchParams.get("turn"));
  } catch (error) {
    if (!controller.signal.aborted) {
      clearTrace();
      pageNotice(`无法读取此运行的轨迹。${error.message}`, "problem", () => showRoute(true));
    }
  } finally {
    if (traceRequest === controller || !traceRequest) {
      traceRequest = null;
      $("workspace").setAttribute("aria-busy", "false");
    }
  }
}

const configFields = [
  ["推理强度", "reasoning_effort"], ["每轮输出 token 上限", "max_tokens"], ["轮次上限", "max_turns"],
  ["控制步上限", "max_steps"], ["Python 超时（秒）", "cell_timeout"], ["请求超时（秒）", "request_timeout"],
  ["图像尺寸", "image_size"], ["像素网格", "pixel_grid"], ["初始稳定步", "settle_steps"],
];
const unsetLimits = {
  max_steps: "不设上限", max_turns: "不设上限", cell_timeout: "未设置（不设超时）", request_timeout: "未设置（不设超时）",
  max_tokens: "未设置；由服务剩余上下文决定",
};
const samplingFields = ["temperature", "top_p", "top_k", "min_p", "presence_penalty", "frequency_penalty", "repetition_penalty", "seed", "parallel_tool_calls"];

function samplingFacts(source) {
  if (!isRecord(source)) return [];
  return samplingFields.filter((key) => owns(source, key)).map((key) => [key, source[key]]);
}

function renderOverview(run) {
  const overview = $("overview");
  overview.replaceChildren();
  const heading = node("div", "overview-heading");
  const title = node("div");
  title.append(node("p", "eyebrow", `EPISODE  /  ${valueText(run.suite, "未记录任务集")}`),
    node("h2", "task-title", valueText(run.task, "任务指令未记录")), node("p", "episode-id", run.id));
  const status = outcome(run);
  heading.append(title, pill(status.label, status.tone));
  const metrics = node("div", "metrics");
  const stop = owns(stopLabels, run.stop_reason) ? stopLabels[run.stop_reason] : valueText(run.stop_reason);
  for (const [label, value, detail] of [
    ["模型轮次", run.turns, "轮"], ["控制步数", run.steps, "步"], ["运行耗时", seconds(run.seconds), ""], ["停止原因", stop, run.stop_reason === stop ? "" : run.stop_reason],
  ]) {
    const metric = node("div", "metric");
    metric.append(node("span", "field-label", label), node("strong", "", valueText(value)));
    if (detail && value != null) metric.append(node("small", "", detail));
    metrics.append(metric);
  }
  const identity = node("div", "overview-identity");
  const parameters = [["模型", run.model], ["任务 ID", run.task_id], ["初态 ID", run.init_id], ["环境种子", run.seed]];
  if (run.harness === pythonHarness) parameters.push(["唯一原生工具", "python(code)"]);
  if (hasPiCodingTools(run.harness)) parameters.push(["Pi 原生工具", "read · bash · edit · write"]);
  if (run.harness === piHarness) parameters.push(["额外运行时工具", "python(code)"]);
  if (run.harness === robotHarness) parameters.push(["机器人接口", "bash 脚本内的 robot 模块"]);
  if (owns(run, "history_mode")) parameters.push(["历史模式", historyLabel(run.history_mode)]);
  if (owns(run, "model_seed")) parameters.push(["模型种子", run.model_seed === null ? "未固定" : run.model_seed]);
  identity.append(facts(parameters), shareButton(run.id, null));
  overview.append(heading, metrics, identity);
  const config = disclosure("模型与运行参数");
  const entries = configFields.map(([label, key]) => [key === "cell_timeout" && run.harness === robotHarness ? "工具超时（秒）" : label,
    run[key] === null && owns(unsetLimits, key) ? unsetLimits[key] : run[key]]);
  if (typeof run.harness === "string") entries.unshift(["Harness", run.harness]);
  if (hasPiCodingTools(run.harness) && owns(run, "temperature")) entries.push(["配置的 temperature", run.temperature === null ? "未覆盖" : run.temperature]);
  if (owns(run, "context_length")) entries.push(["上下文长度（token）", run.context_length]);
  entries.push(...samplingFacts(run.sampling));
  config.append(facts(entries));
  overview.append(config);
  if (hasError(run.error)) overview.append(labelledLog("运行异常", valueText(run.error), "error-log"));
  document.title = `${valueText(run.task, run.id)} · RUA 轨迹`;
}

function truncated(turn) {
  return ["length", "max_tokens", "max_output_tokens"].includes(turn.finish_reason) || turn.truncated === true;
}

function traceMarkers(data) {
  if (!isRecord(data) || !["summary", "turns", "initial", "final", "replay"].some((key) => owns(data, key))) {
    throw new Error("文件不包含轨迹数据。");
  }
  if (data.turns != null && !Array.isArray(data.turns)) throw new Error("turns 不是数组。");
  const turns = [...(data.turns ?? [])];
  const seen = new Set();
  for (const turn of turns) {
    if (!isRecord(turn) || !Number.isSafeInteger(turn.turn) || seen.has(turn.turn)) throw new Error("轮次编号无效或重复。");
    if (turn.calls != null && (!Array.isArray(turn.calls) || turn.calls.some((call) => !isRecord(call)))) throw new Error(`第 ${turn.turn} 轮的 calls 无效。`);
    seen.add(turn.turn);
  }
  turns.sort((a, b) => a.turn - b.turn);
  const entries = [{ key: "initial", label: "初始观测", obs: data.initial }];
  let lastObservation = data.initial;
  let lastTurn = 0;
  for (const turn of turns) {
    // Only carry forward a physical snapshot across contiguous turns with no new execution.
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
  entries.push({ key: "final", label: "最终观测", obs: data.final });
  return entries;
}

function markerSubtitle(entry) {
  if (!entry.turn) return isRecord(entry.obs) ? `step ${valueText(entry.obs.step, "?")}` : "未记录";
  const turn = entry.turn;
  if (truncated(turn)) return "输出截断";
  if (!Array.isArray(turn.calls)) return "无调用历史";
  if (owns(simulatorTools, trace.summary?.harness) && turn.calls.length > 1) {
    const errors = turn.calls.filter((call) => hasError(call.result?.error)).length;
    if (errors) return `${turn.calls.length} 条调用 · ${errors} 条异常`;
  }
  if (turn.calls.some((call) => hasError(call.result?.error))) return "工具异常";
  const calls = turn.calls.filter((call) => call.executed !== false);
  if (!calls.length) return "未调用工具";
  const count = calls.every((call) => Array.isArray(call.actions))
    ? calls.reduce((n, call) => n + call.actions.length, 0) : null;
  return `${calls.length} 次调用${count == null ? "" : ` · ${count} 动作`}`;
}

function toolImageCount(calls) {
  if (!Array.isArray(calls) || !calls.every((call) => Array.isArray(call.result?.displays))) return null;
  return calls.reduce((total, call) => total + call.result.displays.length, 0);
}

function imageHistory(turn) {
  const context = turn?.input_context;
  if (!isRecord(context)) return null;
  const images = Array.isArray(context.images) ? context.images : null;
  const policyRecorded = ["history_mode", "retained_turns", "dropped_turns"].some((key) => owns(context, key));
  const sourcesRecorded = images?.some((im) => owns(im, "source_turn"))
    || (Array.isArray(context.tool_results) && context.tool_results.some((r) => owns(r, "source_turn")));
  if (!policyRecorded && !sourcesRecorded && !owns(trace.summary, "history_mode")) return null;
  const previous = [], older = [], other = [], unknown = [];
  for (const image of images ?? []) {
    const source = image?.source_turn;
    if (image?.role && image.role !== "tool") other.push(image);
    else if (image?.role !== "tool" || !Number.isSafeInteger(source) || source < 1 || source >= turn.turn) unknown.push(image);
    else if (source === turn.turn - 1) previous.push(image);
    else older.push(image);
  }
  const calls = turn.calls?.filter((call) => call.executed !== false);
  const harness = trace.summary?.harness;
  const runtime = owns(simulatorTools, harness) ? simulatorTools[harness] : null;
  const actions = calls?.filter((call) => {
    if (!runtime) return call.name === "execute_action";
    if (call.name !== runtime) return false;
    // A runtime call may observe, act, or only print. Classify it by execution evidence, never its source text.
    return call.result?.status?.applied_steps > 0 || (Array.isArray(call.actions) && call.actions.length > 0)
      || (Array.isArray(call.rpc) && call.rpc.some((rpc) => rpc?.method === "execute_action"));
  });
  return { total: images?.length, previous, older, other, unknown, calls, newImages: toolImageCount(calls),
    actionImages: actions?.length ? toolImageCount(actions) : null };
}

function singleHistoricalImage(history) {
  return history?.total === 1 && history.older.length === 1 && history.actionImages === 0 && history.newImages === 0;
}

function describeImageHistory(history) {
  const parts = [];
  if (history.total == null) parts.push("本轮请求的图像数未记录。");
  else if (!history.total) parts.push("本轮请求没有图像。");
  else {
    const groups = [];
    if (history.previous.length) groups.push(`上轮工具新返回 ${history.previous.length} 张（第 ${history.previous[0].source_turn} 轮）`);
    if (history.older.length) {
      const turns = [...new Set(history.older.map((im) => im.source_turn))];
      groups.push(`保留的历史观察 ${history.older.length} 张（第 ${turns.join("、")} 轮）`);
    }
    if (history.other.length) groups.push(`其他消息图 ${history.other.length} 张`);
    if (history.unknown.length) groups.push(`来源轮次未确定 ${history.unknown.length} 张`);
    parts.push(`本轮请求 ${history.total} 张图：${groups.join("；")}。`);
  }
  if (!history.calls) parts.push("本轮工具执行历史未记录。");
  else if (!history.calls.length) parts.push("本轮没有实际工具调用。");
  else {
    if (history.actionImages === 0) parts.push("本轮动作没有返回新图。");
    if (history.newImages == null) parts.push("本轮工具返回的图像数未完整记录。");
    else if (history.actionImages !== 0 || history.newImages > 0) parts.push(`本轮工具返回 ${history.newImages} 张新图。`);
  }
  return parts.join(" ");
}

function renderTimeline() {
  $("timeline-title").closest("section").hidden = false;
  const count = markers.length - 2;
  $("turn-count").textContent = `${count} 轮有记录`;
  const note = $("history-note");
  const reported = trace.summary?.turns ?? activeRun.turns;
  note.hidden = count > 0 && !(Number.isSafeInteger(reported) && reported > count);
  note.textContent = count ? `概况报告 ${valueText(reported)} 轮，逐轮历史仅有 ${count} 轮。`
    : `没有逐轮历史记录。${Number.isSafeInteger(reported) ? `概况报告 ${reported} 轮。` : ""}`;
  const list = $("turn-list");
  list.replaceChildren();
  const example = $("history-example");
  example.replaceChildren();
  example.hidden = true;
  const imageLabel = auditCamerasOnly(trace.summary?.harness) ? "工具返回图" : "代码输出图";
  for (const entry of markers) {
    const link = routeLink(null, activeRun.id, entry.key, "turn-link");
    link.dataset.key = entry.key;
    link.append(node("strong", "", entry.label), node("span", "", markerSubtitle(entry)));
    if (bashTurns.includes(entry)) link.append(node("span", "bash-tag", "Bash"));
    const images = (entry.turn?.calls ?? []).reduce((total, call) => total + (Array.isArray(call.result?.displays) ? call.result.displays.length : 0), 0);
    if (images) link.append(node("span", "", `${images} 张${imageLabel}`));
    const history = imageHistory(entry.turn);
    if (history?.older.length) link.append(node("span", "", `沿用 ${history.older.length} 张历史图`));
    if (example.hidden && singleHistoricalImage(history)) {
      example.hidden = false;
      example.append(routeLink(`查看第 ${entry.key} 轮：仅 1 张历史图，动作无新图 →`, activeRun.id, entry.key, "button subtle"));
    }
    list.append(link);
  }
}

function showMarker(key) {
  const target = key == null ? (bashTurns[0] ?? markers.find((entry) => entry.turn) ?? markers[0]) : markers.find((entry) => entry.key === key);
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
    renderBashCommands(null);
    pageNotice(`本运行没有编号为「${key}」的节点。请选择时间线中的节点。`, "problem");
    return;
  }
  pageNotice();
  if (marker === target) return;
  stopViewing();
  marker = target;
  $("inspector").hidden = false;
  renderBashCommands(target.turn);
  const heading = $("turn-heading");
  const lead = node("div");
  lead.append(node("p", "eyebrow", target.turn ? "MODEL TURN" : "OBSERVATION"), node("h2", "", target.label));
  heading.replaceChildren(lead, shareButton(activeRun.id, target.key));
  const history = imageHistory(target.turn);
  if (history) heading.append(node("p", "turn-images", describeImageHistory(history)));
  if (isRecord(target.turn?.input_context)) heading.append(modelInputFeedback(target.turn));
  renderObservations(target);
  $("model-output").hidden = $("tool-calls").hidden = !target.turn;
  if (target.turn) {
    renderModelOutput(target.turn);
    renderCalls(target.turn);
  }
}

function renderBashCommands(turn) {
  const panel = $("bash-commands");
  panel.replaceChildren();
  panel.hidden = !turn || !bashTurns.length;
  if (panel.hidden) return;
  const calls = (turn.calls ?? []).map((call, index) => ({ call, index })).filter(({ call }) => call.name === "bash");

  const heading = node("div", "section-heading compact");
  heading.append(node("h2", "", `第 ${turn.turn} 轮 · Bash 参数`), shareButton(activeRun.id, String(turn.turn)));
  panel.append(heading);
  if (!calls.length) panel.append(node("p", "muted", Array.isArray(turn.calls) ? "本轮没有 Bash 调用。" : "本轮没有工具调用历史记录。"));
  const previous = bashTurns.findLast((entry) => entry.turn.turn < turn.turn);
  const next = bashTurns.find((entry) => entry.turn.turn > turn.turn);
  if (previous || next) {
    const nav = node("nav", "bash-nav");
    nav.setAttribute("aria-label", "相邻 Bash 轮次");
    if (previous) nav.append(routeLink(`← 上一次 Bash：${previous.label}`, activeRun.id, previous.key, ""));
    if (next) nav.append(routeLink(`下一次 Bash：${next.label} →`, activeRun.id, next.key, ""));
    panel.append(nav);
  }
  for (const { call, index } of calls) {
    const args = call.args;
    const command = args?.command;
    const timeout = !isRecord(args) ? "参数未记录" : !owns(args, "timeout") ? "未传" : args.timeout === null ? "null" : valueText(args.timeout);
    const group = node("div", "bash-call");
    group.id = `bash-command-${index + 1}`;
    const bar = node("div", "bash-meta");
    bar.append(node("strong", "", `调用 ${index + 1} · bash`), node("span", "", `call_id: ${valueText(call.id)}`), node("span", "", `timeout（秒）: ${timeout}`));
    group.append(bar);
    if (typeof command !== "string") {
      group.append(emptyNote(owns(args, "command") ? `command 不是字符串：${pretty(command)}` : "未记录 Bash command。"));
    } else {
      const log = labelledLog(command === "" ? "完整命令 · command（空字符串）" : "完整命令 · command", command, "source-log bash-command");
      const pre = log.querySelector("pre");
      pre.tabIndex = 0;
      pre.setAttribute("aria-label", `调用 ${index + 1} 的完整 Bash 命令`);
      let selectionField;
      const copy = button("复制命令", async () => {
        try {
          await navigator.clipboard.writeText(command);
          copy.textContent = "已复制命令";
        } catch {
          // Native selection in a read-only text field includes the final newline of a heredoc.
          if (!selectionField) {
            selectionField = node("textarea", pre.className);
            selectionField.readOnly = true;
            selectionField.wrap = "off";
            selectionField.spellcheck = false;
            selectionField.rows = Math.min(14, command.split("\n").length);
            selectionField.setAttribute("aria-label", pre.getAttribute("aria-label"));
            selectionField.value = command;
            pre.replaceWith(selectionField);
          }
          selectionField.focus({ preventScroll: true });
          selectionField.select();
          copy.textContent = "已选中命令，请复制";
        }
      }, "button small");
      copy.setAttribute("aria-live", "polite");
      bar.append(copy);
      group.append(log);
    }
    panel.append(group);
  }
}

const poseFields = [["末端位置 eef_pos（米）", "eef_pos"], ["末端姿态 eef_quat（xyzw）", "eef_quat"], ["夹爪关节 gripper_qpos", "gripper_qpos"]];

function poseText(value) {
  return Array.isArray(value) ? `[${value.map((item) => valueText(item)).join(", ")}]` : valueText(value);
}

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
  if (kind === "display") image.loading = "lazy";
  image.addEventListener("error", () => enlarge.replaceWith(node("div", "image-missing", "图像加载失败")), { once: true });
  image.src = url;
  const affordance = node("span", "zoom-hint", "⤢ 放大");
  affordance.setAttribute("aria-hidden", "true");
  enlarge.append(image, affordance);
  figure.append(enlarge, caption);
  return figure;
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
  const sources = observationSources(entry, auditOnly ? "本轮之前的仿真快照" : "本轮模型输入");
  const replay = trace.replay;
  const frames = Array.isArray(replay?.frames) ? replay.frames : [];
  let replaying = false;
  let frameIndex = frames.findIndex((frame) => Number.isSafeInteger(entry.obs?.step) && frame?.step === entry.obs.step);
  if (frameIndex < 0) frameIndex = 0;
  let timer = null;

  const heading = node("div", "section-heading compact");
  heading.append(node("h3", "", auditOnly ? "仿真审计相机" : "相机观测"));
  const tabs = node("div", "segmented");
  const snapshots = button("观测快照", () => changeMode(false), "segment");
  const replayTab = button(`逐步重放 · ${frames.length} 帧`, () => changeMode(true), "segment");
  if (frames.length) {
    tabs.append(snapshots, replayTab);
    heading.append(tabs);
  } else heading.append(node("span", "muted", "无逐步重放记录"));
  pane.append(heading);
  if (auditOnly) {
    let text = "仿真审计相机 / 未自动发送给模型。";
    if (entry.turn) {
      const requestImages = entry.turn.input_context?.images;
      text += Array.isArray(requestImages) ? `本轮实际请求包含 ${requestImages.length} 张图。` : "本轮实际请求的图像数未记录。";
    }
    pane.append(node("p", "muted", text));
  }
  if (!frames.length && hasError(replay?.error)) pane.append(labelledLog("重放错误", valueText(replay.error), "error-log"));

  const toolbar = node("div", "observation-toolbar");
  const sourceLabel = node("label", "source-label", "快照");
  const source = node("select");
  source.setAttribute("aria-label", "观测快照");
  for (const [index, item] of sources.entries()) {
    const option = node("option", "", item.name);
    option.value = String(index);
    source.append(option);
  }
  source.addEventListener("change", paint);
  sourceLabel.append(source);
  const cameraModes = node("div", "segmented camera-modes");
  const modelMode = button("模型图", () => { preferModelImages = true; paint(); }, "segment");
  const rawMode = button("原图", () => { preferModelImages = false; paint(); }, "segment");
  cameraModes.append(modelMode, rawMode);
  toolbar.append(sourceLabel, cameraModes);
  pane.append(toolbar);

  const controls = node("div", "replay-controls");
  const play = button("播放", togglePlay, "button primary");
  play.disabled = frames.length < 2;
  const slider = node("input", "progress");
  slider.type = "range";
  slider.min = "0";
  slider.max = String(Math.max(0, frames.length - 1));
  slider.step = "1";
  slider.setAttribute("aria-label", "逐步重放进度");
  slider.addEventListener("input", () => { stop(); setFrame(Number(slider.value)); });
  const progressLabel = node("span", "frame-counter");
  controls.append(play, slider, progressLabel, node("span", "speed", "4 帧/秒"));
  pane.append(controls);
  const observationLabel = node("div", "observation-meta");
  const gallery = node("div", "camera-pair");
  const pose = disclosure("当前机器人位姿");
  const poseBody = node("div");
  pose.append(poseBody);
  pane.append(observationLabel, gallery, pose);

  function stop() {
    clearInterval(timer);
    timer = null;
    play.textContent = "播放";
    play.setAttribute("aria-pressed", "false");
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
    play.setAttribute("aria-pressed", "true");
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
    sourceLabel.hidden = replayMode;
    controls.hidden = !replayMode;
    paint();
  }

  function paint() {
    const snapshot = sources[Number(source.value)];
    const obs = replaying ? frames[frameIndex] : snapshot.obs;
    const model = obs?.model_images;
    const raw = obs?.images;
    const hasModel = !auditOnly && !replaying && cameras.some(([key]) => model?.[key]);
    const hasRaw = cameras.some(([key]) => raw?.[key]);
    const different = hasModel && hasRaw && cameras.some(([key]) => model?.[key] !== raw?.[key]);
    const useModel = hasModel && (preferModelImages || !hasRaw || !different);
    const modelLabel = different && trace.summary?.pixel_grid === true ? "模型图（网格）" : "模型图";
    modelMode.textContent = modelLabel;
    cameraModes.hidden = !different;
    toolbar.hidden = replaying;
    modelMode.setAttribute("aria-pressed", String(useModel));
    rawMode.setAttribute("aria-pressed", String(!useModel));
    const rawLabel = auditOnly ? "仿真审计原图" : "原图";
    const variant = replaying ? "重放帧" : useModel ? modelLabel : rawLabel;
    observationLabel.replaceChildren(pill(`step ${valueText(obs?.step, "?")}`, "ink"));
    if (replaying) {
      slider.value = String(frameIndex);
      progressLabel.textContent = `${frameIndex + 1} / ${frames.length} 帧`;
      slider.setAttribute("aria-valuetext", `${progressLabel.textContent}，控制步 ${valueText(obs?.step)}`);
      const verification = replay.verified === true ? "已验证重放" : isRecord(replay.validation) ? "重放校验未通过" : "未经验证的重放";
      observationLabel.append(pill(verification, replay.verified === true ? "good" : "warn"));
      if (replay.source === "offline_libero_replay") observationLabel.append(node("span", "muted", "离线 LIBERO 重放"));
      const status = ["reward", "done", "success"].filter((key) => owns(obs, key) && obs[key] != null);
      if (status.length) observationLabel.append(node("span", "muted", status.map((key) => `${key === "success" ? "任务谓词 success" : key}: ${valueText(obs[key])}`).join(" · ")));
    } else {
      let description = `${snapshot.name} · ${variant}`;
      if (!isRecord(obs)) description = `${snapshot.name} · 无观测记录`;
      else if (hasModel && !different && hasRaw) description = `${snapshot.name} · 模型图与原图相同`;
      else if (!auditOnly && !hasModel && entry.turn && Number(source.value) === 0) description = `${snapshot.name} · 原图（未单存模型版）`;
      observationLabel.append(node("span", "muted", description));
    }
    const images = useModel ? model : raw;
    gallery.replaceChildren(...cameras.map(([key, label]) => imageFigure("camera", {
      path: images?.[key], title: label, detail: key, description: `${label} · ${variant} · step ${valueText(obs?.step, "?")}`,
    })));
    const state = obs?.state;
    poseBody.replaceChildren(isRecord(state) ? facts(poseFields.map(([label, key]) => [label, poseText(state[key])]))
      : emptyNote("此观测没有机器人位姿记录。"));
  }

  pauseReplay = stop;
  changeMode(false);
}

function countsByName(records, field) {
  const counts = new Map();
  for (const item of records) {
    const name = valueText(item?.[field], "名称未记录");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => `${name} × ${count}`).join("、");
}

function stepRange(call) {
  const before = call.before_step ?? call.before?.step;
  const after = call.after_step ?? call.after?.step;
  const delta = Number.isSafeInteger(before) && Number.isSafeInteger(after) ? after - before : null;
  return { before, after, delta, label: `step ${valueText(before, "?")} → ${valueText(after, "?")}` };
}

function actionDigest(turn) {
  if (!Array.isArray(turn.calls)) return "没有工具调用历史，无法还原本轮操作。";
  const calls = turn.calls.filter((call) => call.executed !== false);
  if (!calls.length) return "本轮没有实际工具执行记录。";
  const harness = trace.summary?.harness;
  const nativePython = hasNativePython(harness);
  const label = hasPiCodingTools(harness) ? "模型调用的工具" : nativePython ? "原生工具" : "工具";
  const parts = [`${label}：${countsByName(calls, "name")}。`];
  const before = stepRange(calls[0]).before;
  const after = stepRange(calls.at(-1)).after;
  if (before != null || after != null) parts.push(`控制步 ${valueText(before, "?")} → ${valueText(after, "?")}。`);
  const simCalls = hasPiCodingTools(harness) ? calls.filter((call) => call.name === simulatorTools[harness]) : calls;
  const withActions = simCalls.filter((call) => Array.isArray(call.actions));
  const actions = withActions.flatMap((call) => call.actions);
  if (withActions.length) {
    parts.push(`逐步记录 ${actions.length} 个动作。`);
    const vectors = actions.map((action) => action?.action).filter((v) => Array.isArray(v) && v.length === 7 && v.every(Number.isFinite));
    if (vectors.length) {
      const translations = vectors.filter((v) => v.slice(0, 3).some((n) => n !== 0)).length;
      const rotations = vectors.filter((v) => v.slice(3, 6).some((n) => n !== 0)).length;
      parts.push(`其中 ${translations} 步含平移指令，${rotations} 步含旋转指令。`);
    }
  }
  if (withActions.length !== simCalls.length) parts.push("部分或全部调用没有逐步动作历史。");
  const rpc = simCalls.flatMap((call) => Array.isArray(call.rpc) ? call.rpc : []);
  if (rpc.length) {
    const source = harness === robotHarness ? "bash 脚本内的 robot RPC" : nativePython ? "Python 内的模拟器调用" : "嵌套 RPC";
    parts.push(`${source}：${countsByName(rpc, "method")}。`);
  }
  const errors = calls.filter((call) => hasError(call.result?.error)).length;
  if (errors) parts.push(`${errors} 次工具调用报告异常。`);
  return parts.join(" ");
}

function historyTurns(value) {
  if (!Array.isArray(value)) return valueText(value);
  return value.length ? `第 ${value.map((n) => valueText(n)).join("、")} 轮` : "无";
}

function modelInputFeedback(turn) {
  const fold = lazyDisclosure("本轮模型实际收到的反馈", () => {
    const context = turn.input_context;
    const pane = node("div", "input-context");
    const images = Array.isArray(context.images) ? context.images : null;
    const tools = Array.isArray(context.tool_results) ? context.tool_results : null;
    const entries = [["请求图像总数", images?.length], ["携带的历史工具结果数", tools?.length]];
    if (Array.isArray(context.tool_names)) entries.push(["本次请求的可用工具", context.tool_names.join("、")]);
    if (owns(context, "history_mode")) entries.push(["本次请求的历史模式", historyLabel(context.history_mode)]);
    if (owns(context, "retained_turns")) entries.push(["保留的轮次", historyTurns(context.retained_turns)]);
    if (owns(context, "dropped_turns")) entries.push(["移出的轮次", historyTurns(context.dropped_turns)]);
    if (Array.isArray(context.roles)) entries.push(["消息角色（发送顺序）", context.roles.join(" → ") || "（空）"]);
    const provenance = tools?.length ? "工具反馈来自此前调用的返回。" : tools ? "本轮请求未携带历史工具结果。" : "";
    pane.append(node("p", "muted", `来源：本轮发给 SGLang 的 HTTP 请求。${provenance}`), facts(entries));

    const text = context.latest_tool_text;
    if (typeof text === "string") {
      const lastID = tools?.at(-1)?.id;
      let label = text === "" ? "最近的工具反馈文本（空字符串）" : "最近的工具反馈文本";
      if (owns(simulatorTools, trace.summary?.harness) && typeof lastID === "string") label += ` · call_id: ${lastID}`;
      pane.append(labelledLog(label, text, "wrapped-log"));
    } else pane.append(emptyNote(text === null ? "本轮请求没有最近的工具反馈文本。" : "未记录最近的工具反馈文本。"));

    if (tools?.length) {
      const calls = node("ul", "context-calls");
      const galleries = node("div", "context-galleries");
      const earlier = markers.filter((entry) => entry.turn && entry.turn.turn < turn.turn)
        .flatMap((entry) => (entry.turn.calls ?? []).map((call) => ({ turn: entry.turn.turn, call })));
      for (const result of tools) {
        const count = Number.isSafeInteger(result?.image_count) && result.image_count >= 0 ? `${result.image_count} 张图` : "图像数未记录";
        const item = node("li", "", `${valueText(result?.id, "ID 未记录")} · ${count}`);
        if (owns(result, "source_turn")) item.append(` · 来源轮次 ${valueText(result.source_turn)}`);
        if (typeof result?.id === "string" && result.image_count > 0) {
          // IDs may recur in another turn. Treat old ID-only links as lookups, never as image attribution.
          const origins = earlier.filter((origin) => origin.call.id === result.id && (!owns(result, "source_turn") || origin.turn === result.source_turn));
          const origin = origins.length === 1 ? origins[0] : null;
          const displays = origin?.call.result?.displays;
          if (Array.isArray(displays) && displays.length) {
            const linkLabel = owns(result, "source_turn") ? `查看第 ${origin.turn} 轮工具返回图` : `查看第 ${origin.turn} 轮同 ID 的调用`;
            item.append(" · ", routeLink(linkLabel, activeRun.id, origin.turn, ""));
            const sent = images?.filter((im) => im?.role === "tool" && im.source_turn === origin.turn && im.call_id === result.id);
            // The request fingerprints identify PNGs; the separately exported views are WebPs.
            // Show the source call's gallery only when every display from that call is accounted for.
            if (result.source_turn === origin.turn && sent?.length === result.image_count && sent.length === displays.length) {
              const age = origin.turn === turn.turn - 1 ? "上轮工具新图" : "保留的历史观察";
              const name = hasPiCodingTools(trace.summary?.harness) ? piToolSource(origin.call) : valueText(origin.call.name);
              const source = `${age} · 第 ${origin.turn} 轮 ${name} · ${result.id}`;
              galleries.append(node("h5", "field-label", source), displayGallery(displays, source));
            } else if (result.source_turn === origin.turn) item.append(" · 无法逐图对应");
          }
        }
        calls.append(item);
      }
      pane.append(node("h5", "field-label", "请求中的历史工具调用 ID"), calls);
      if (galleries.childElementCount) pane.append(galleries);
    }
    if (images?.length) {
      const hasSources = owns(context, "history_mode") || images.some((im) => owns(im, "source_turn"));
      const headers = ["序号", "消息角色", "绑定的调用 ID", "SHA-256 指纹"];
      if (hasSources) headers.push("来源轮次");
      const { wrap, body } = dataTable(headers, "请求中的图像指纹及归属");
      for (const [index, image] of images.entries()) {
        const binding = image?.call_id === null ? "无绑定" : valueText(image?.call_id);
        const row = body.insertRow();
        row.append(node("td", "", index + 1), node("td", "", valueText(image?.role)), node("td", "", binding), node("td", "", valueText(image?.sha256)));
        if (hasSources) row.append(node("td", "", valueText(image?.source_turn)));
      }
      pane.append(node("h5", "field-label", "请求图像 · 按发送顺序，仅记录指纹"), wrap);
    }
    return pane;
  });
  fold.classList.add("model-feedback");
  return fold;
}

function renderModelOutput(turn) {
  const area = $("model-output");
  const heading = node("div", "section-heading compact");
  heading.append(node("h3", "", "模型公开输出"));
  if (truncated(turn)) heading.append(pill("生成被截断", "warn"));
  area.replaceChildren(heading);
  const visible = publicText(turn.content);
  const intent = publicText(turn.intent ?? turn.action_intent);
  if (visible) area.append(labelledLog("公开回复", visible, "prose-log"));
  if (intent) area.append(labelledLog("公开操作意图", intent, "prose-log"));
  const callIntents = (turn.calls ?? []).map((call) => publicText(call.intent));
  callIntents.forEach((text, index) => {
    if (text) area.append(labelledLog(`公开操作意图 · 调用 ${index + 1}`, text, "prose-log"));
  });
  if (!visible && !intent && !callIntents.some(Boolean)) area.append(node("p", "muted", "本轮未记录公开回复或操作意图。"));
  const digest = node("div", "digest");
  digest.append(node("strong", "field-label", "操作摘要 · 来自执行记录"), node("p", "", actionDigest(turn)));
  area.append(digest);
  const metadata = [["结束原因", turn.finish_reason], ["生成耗时", seconds(turn.seconds)], ["输入 token", turn.usage?.prompt_tokens],
    ["输出 token", turn.usage?.completion_tokens], ["合计 token", turn.usage?.total_tokens]];
  if (owns(turn, "max_output_tokens")) {
    metadata.push(["本轮请求的输出上限", turn.max_output_tokens === null ? "未设置" : turn.max_output_tokens]);
  }
  area.append(facts(metadata));
  const sampling = samplingFacts(turn.sampling);
  if (sampling.length) {
    const fold = disclosure("本轮采样参数");
    fold.append(facts(sampling));
    area.append(fold);
  }
}

function toolFeedback(call, harness) {
  const result = call.result;
  const displays = result.displays;
  const count = Array.isArray(displays) ? displays.length : null;
  const hasText = typeof result.value === "string";
  const native = auditCamerasOnly(harness);
  const source = harness === piHarness ? piToolSource(call) : native ? `工具返回 · ${valueText(call.name)}` : "代码返回 · 模型可见";
  const summary = [source, hasText ? "末尾文本" : null, count == null ? "图像未记录" : `${count} 张输出图`];
  const fold = disclosure(summary.filter(Boolean).join(" · "), hasText || count > 0);
  if (hasText) {
    const label = result.value === "" ? "末尾表达式 · value（空字符串）" : "末尾表达式 · value";
    fold.append(labelledLog(label, result.value, "wrapped-log"));
  } else {
    fold.append(node("p", "muted", result.value === null ? "末尾表达式无文本返回。" : "未记录末尾表达式文本。"));
  }
  if (count) fold.append(displayGallery(displays, native ? source : "Python 代码输出"));
  return fold;
}

function piArguments(call, keys = Object.keys(call.args ?? {})) {
  const fields = call.args;
  if (!isRecord(fields) || !Object.keys(fields).length) return labelledLog("Pi 调用参数 · args", pretty(fields));
  const pane = node("div", "pi-args");
  pane.append(node("h4", "", "Pi 调用参数"));
  const labels = { path: "工作区文件路径 · path", command: "Bash 命令 · command", content: "写入内容 · content",
    oldText: "替换前 · oldText", newText: "替换后 · newText", edits: "替换列表 · edits" };
  for (const key of keys) {
    const value = fields[key];
    const asCode = key === "command" || key === "content" || key === "oldText" || key === "newText";
    pane.append(labelledLog(owns(labels, key) ? labels[key] : key, pretty(value), asCode ? "source-log" : "wrapped-log"));
  }
  return pane;
}

function piFeedback(call) {
  const result = call.result;
  const source = piToolSource(call);
  const displays = Array.isArray(result?.displays) ? result.displays : null;
  const fold = disclosure(`${source} · ${displays ? `${displays.length} 张返回图` : "图像未记录"}`, true);
  if (!isRecord(result)) {
    fold.append(emptyNote("没有工具执行结果记录。"));
    return fold;
  }
  let visibleText = false;
  const outputLabel = call.name === "bash" ? "Bash 命令输出 · stdout" : "Pi 返回文本 · stdout";
  for (const [key, label] of [["stdout", outputLabel], ["value", "返回值 · value"], ["stderr", "错误输出 · stderr"]]) {
    if (typeof result[key] === "string" && result[key].length) {
      fold.append(labelledLog(label, result[key], "wrapped-log"));
      visibleText = true;
    }
  }
  if (hasError(result.error)) fold.append(labelledLog("工具错误 · error", pretty(result.error), "error-log"));
  else if (!visibleText) fold.append(node("p", "muted", result.stdout === "" ? "没有文本输出。" : "文本输出未记录。"));
  if (displays?.length) fold.append(displayGallery(displays, source));
  return fold;
}

function displayGallery(displays, source) {
  const gallery = node("div", "display-gallery");
  for (const [index, display] of displays.entries()) {
    const order = `图 ${index + 1}`;
    const title = typeof display?.title === "string" && display.title.trim() ? `${order} · ${display.title}` : order;
    const { width, height } = display ?? {};
    const size = [width, height].every((n) => Number.isSafeInteger(n) && n > 0) ? `${width} × ${height} px` : "尺寸未记录";
    gallery.append(imageFigure("display", {
      path: display?.url, title, detail: size, description: `${source} · ${title} · ${size}`,
    }));
  }
  return gallery;
}

function outputDetails(result) {
  const error = hasError(result?.error);
  const fold = disclosure("执行输出 · stdout / stderr / 异常", error);
  if (!isRecord(result)) {
    fold.append(emptyNote("没有工具执行结果记录。"));
    return fold;
  }
  for (const key of ["stdout", "stderr", "error"]) {
    const label = key === "error" ? "异常 / traceback" : key;
    const value = result[key];
    let message = valueText(value);
    if (owns(result, key)) {
      if (value === "") message = key === "error" ? "无异常" : "（空输出）";
      if (value === null && key === "error") message = "无异常";
    }
    fold.append(labelledLog(label, message, error && key === "error" ? "error-log" : ""));
  }
  fold.append(facts([["Python 会话重置 · state_reset", result.state_reset]]));
  if (!owns(result, "value") && !owns(result, "displays")) fold.append(emptyNote("此记录没有末尾表达式值或代码输出图字段。"));
  return fold;
}

function dataTable(headers, caption) {
  const wrap = node("div", "table-scroll");
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "region");
  wrap.setAttribute("aria-label", caption);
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

function poseComparison(call) {
  const range = stepRange(call);
  const fold = disclosure(`控制步与位姿 · ${range.label}`);
  const { wrap, body } = dataTable(["记录", "执行前", "执行后"], "调用前后机器人位姿");
  for (const [label, before, after] of [["控制步 step", range.before, range.after],
    ...poseFields.map(([label, key]) => [label, call.before?.state?.[key], call.after?.state?.[key]])]) {
    const row = body.insertRow();
    const th = node("th", "row-label", label);
    th.scope = "row";
    row.append(th, node("td", "vector", poseText(before)), node("td", "vector", poseText(after)));
  }
  fold.append(wrap);
  return fold;
}

function actionsTable(call) {
  const actions = call.actions;
  if (!Array.isArray(actions)) return emptyNote("没有逐步动作历史，不能还原 7 维控制量或奖励。");
  if (!actions.length) return emptyNote("动作列表为空，没有可展示的逐步动作。");
  const pane = node("div");
  const hasState = actions.some((action) => isRecord(action?.state));
  const headers = ["step", "平移 [dx, dy, dz]", "旋转 [rx, ry, rz]", "夹爪 grip", "reward", "done", "任务谓词 success"];
  if (hasState) headers.push("动作后位姿");
  const { wrap, body } = dataTable(headers, "已记录的 7 维动作及环境返回");
  for (const action of actions) {
    const row = body.insertRow();
    const step = node("th", "", valueText(action?.step));
    step.scope = "row";
    row.append(step);
    const v = action?.action;
    if (!Array.isArray(v) || v.length !== 7 || !v.every(Number.isFinite)) {
      const field = node("td", "vector", `非完整 7 维记录：${valueText(v)}`);
      field.colSpan = 3;
      row.append(field);
    } else {
      row.append(node("td", "vector", poseText(v.slice(0, 3))), node("td", "vector", poseText(v.slice(3, 6))), node("td", "", valueText(v[6])));
    }
    for (const key of ["reward", "done", "success"]) row.append(node("td", "", valueText(action?.[key])));
    if (hasState) {
      const cell = row.insertCell();
      if (isRecord(action?.state)) {
        const pose = node("tr", "action-pose");
        pose.hidden = true;
        const payload = pose.insertCell();
        payload.colSpan = headers.length;
        body.append(pose);
        const view = button("查看位姿", () => {
          if (!payload.firstChild) payload.append(facts(poseFields.map(([label, key]) => [label, poseText(action.state[key])])));
          pose.hidden = !pose.hidden;
          view.setAttribute("aria-expanded", String(!pose.hidden));
          view.textContent = pose.hidden ? "查看位姿" : "收起位姿";
        }, "button small");
        view.setAttribute("aria-expanded", "false");
        view.setAttribute("aria-label", `查看控制步 ${valueText(action.step)} 的动作后位姿`);
        cell.append(view);
      } else cell.textContent = "未记录";
    }
  }
  pane.append(node("p", "muted", "7 维控制量按平移 3 维、轴角旋转 3 维、夹爪 1 维分组。夹爪 −1 为打开，+1 为闭合。"), wrap);
  if (!hasState) pane.append(emptyNote("没有逐步位姿记录，可查看调用前后的观测位姿。"));
  return pane;
}

function pretty(value) {
  if (value === undefined) return "未记录";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function rpcList(call) {
  if (!Array.isArray(call.rpc)) return emptyNote("此调用没有嵌套 RPC 历史记录。");
  if (!call.rpc.length) return emptyNote("RPC 列表为空，没有已记录的嵌套调用。");
  const list = node("div", "rpc-list");
  for (const rpc of call.rpc) {
    const error = hasError(rpc?.error);
    const returned = owns(rpc, "result");
    const item = lazyDisclosure(null, () => {
      const payload = node("div", "rpc-payload");
      payload.append(labelledLog("参数 · params", pretty(rpc?.params)));
      if (returned) payload.append(labelledLog("返回 · result", pretty(rpc.result)));
      if (error) payload.append(labelledLog("错误 · error", pretty(rpc.error), "error-log"));
      if (!error && !returned) payload.append(emptyNote("未记录返回值或错误。"));
      return payload;
    });
    item.classList.add("rpc-item");
    const summary = item.firstElementChild;
    summary.append(node("span", "rpc-name", `#${valueText(rpc?.seq, "?")}  ${valueText(rpc?.method)}`),
      node("span", "rpc-steps", `step ${valueText(rpc?.step_before, "?")} → ${valueText(rpc?.step_after, "?")}`),
      pill(error ? "错误" : returned ? "正常返回" : "无返回记录", error ? "bad" : returned ? "good" : "neutral"));
    if (rpc?.method === "execute_action" && Number.isSafeInteger(rpc.params?.repeat)
      && Number.isSafeInteger(rpc.step_before) && Number.isSafeInteger(rpc.step_after)) {
      const committed = rpc.step_after - rpc.step_before;
      if (committed >= 0 && committed < rpc.params.repeat) summary.append(pill(`已走 ${committed} / 请求 ${rpc.params.repeat} 步`, "warn"));
    }
    list.append(item);
  }
  return list;
}

function toolCard(call, index, showIDInHeading) {
  const card = disclosure(null, index === 0, "call-card");
  const harness = trace.summary?.harness;
  const heading = card.firstElementChild;
  const error = hasError(call.result?.error);
  let status = "无返回记录";
  if (call.executed === false) status = "未执行";
  else if (error) status = "异常";
  else if (isRecord(call.result)) status = owns(call.result, "error") ? "正常返回" : "有返回记录";
  heading.append(node("strong", "call-name", `${String(index + 1).padStart(2, "0")}  ${valueText(call.name, "工具名未记录")}`),
    pill(status, error ? "bad" : status === "正常返回" ? "good" : "neutral"));
  const body = node("div", "call-body");
  const idText = `调用 ID  ${valueText(call.id)}`;
  if (showIDInHeading) {
    heading.classList.add("multi-call-heading");
    heading.append(node("span", "call-id", idText));
  } else body.append(node("p", "call-id", idText));
  const piBaseCall = hasPiCodingTools(harness) && (harness === robotHarness || call.name !== "python");
  const robotBash = harness === robotHarness && call.name === "bash";
  if (piBaseCall) {
    if (call.name === "bash") {
      const jump = node("a", "bash-jump", `查看调用 ${index + 1} 的完整 Bash 参数 ↑`);
      jump.href = `#bash-command-${index + 1}`;
      body.append(jump);
      const extra = Object.keys(call.args ?? {}).filter((key) => key !== "command" && key !== "timeout");
      if (extra.length) body.append(piArguments(call, extra));
    } else body.append(piArguments(call));
    body.append(piFeedback(call));
    if (!robotBash) {
      card.append(body);
      return card;
    }
  }
  const range = stepRange(call);
  const n = Array.isArray(call.actions) ? call.actions.length : null;
  const notes = node("div", "call-flags");
  notes.append(pill(range.label, "ink"));
  const committed = call.result?.status?.applied_steps ?? (range.delta > 0 ? range.delta : n);
  if (error && committed > 0) notes.append(pill(`异常前已有 ${committed} 步动作生效`, "warn"));
  if (!robotBash && call.result?.state_reset === true) notes.append(pill("Python 会话已重置", "warn"));
  body.append(notes);
  const env = call.result?.status;
  if (isRecord(env)) {
    const fields = [["本次实际动作步数 · applied_steps", "applied_steps"], ["累计控制步 · step", "step"],
      ["奖励 · reward", "reward"], ["环境终止 · done", "done"], ["LIBERO 任务谓词 · success", "success"]];
    body.append(facts(fields.filter(([, key]) => owns(env, key)).map(([label, key]) => [label, env[key]])));
  }
  if (range.delta != null && n != null && range.delta !== n) {
    body.append(emptyNote(`控制步变化 ${range.delta}，仅有 ${n} 条逐步动作记录；列表按已记录的动作展示。`));
  }
  if (Number.isInteger(call.rpc_omitted) && call.rpc_omitted > 0) body.append(emptyNote(`RPC 历史被截断，另有 ${call.rpc_omitted} 次未保留。`));
  if (hasNativePython(harness)) {
    const source = typeof call.args?.code === "string" ? call.args.code : call.code;
    body.append(labelledLog("模型生成的完整 Python 源码", typeof source === "string" ? source : "源码未记录", "source-log"));
  } else if (harness === minimalHarness) {
    body.append(labelledLog("模型提交的原生工具参数 · args", pretty(call.args), "wrapped-log"));
    if (typeof call.code === "string" && call.code.length) body.append(labelledLog("父端实际执行的 Python 源码", call.code, "source-log"));
    else body.append(node("p", "muted", "此调用未附父端 Python 源码。"));
  } else if (!piBaseCall) {
    body.append(labelledLog(call.name === "run_python" ? "Python 完整源码" : "工具源码", typeof call.code === "string" ? call.code : "源码未记录", "source-log"));
  }
  if (!piBaseCall) {
    if (owns(call.result, "value") || owns(call.result, "displays")) body.append(toolFeedback(call, harness));
    body.append(outputDetails(call.result));
  }
  body.append(poseComparison(call));
  body.append(lazyDisclosure(`逐步动作 · ${n == null ? "无历史记录" : `${n} 条`}`, () => actionsTable(call)));
  const rpcCount = Array.isArray(call.rpc) ? call.rpc.length : null;
  const rpcErrors = rpcCount ? call.rpc.filter((rpc) => hasError(rpc?.error)).length : 0;
  const rpcLabel = robotBash ? "bash 脚本内的 robot RPC" : hasNativePython(harness) ? "Python 内的模拟器调用 · RPC" : "嵌套 RPC";
  const rpcTitle = `${rpcLabel} · ${rpcCount == null ? "无历史记录" : `${rpcCount} 条`}${rpcErrors ? ` · ${rpcErrors} 个错误` : ""}`;
  body.append(lazyDisclosure(rpcTitle, () => rpcList(call)));
  card.append(body);
  return card;
}

function renderCalls(turn) {
  const area = $("tool-calls");
  const heading = node("div", "section-heading compact");
  const harness = trace.summary?.harness;
  const titles = { [robotHarness]: "Pi 原生工具调用", [piHarness]: "Pi 工具与 Python 运行时", [pythonHarness]: "唯一原生工具 · python(code)" };
  const title = owns(titles, harness) ? titles[harness] : "原生工具调用";
  heading.append(node("h3", "", title));
  if (Array.isArray(turn.calls)) heading.append(node("span", "count", owns(simulatorTools, harness) ? `本轮 ${turn.calls.length} 条调用` : `${turn.calls.length} 条`));
  area.replaceChildren(heading);
  if (harness === robotHarness) area.append(node("p", "muted", "write / edit 记录脚本的写入与替换，bash 运行工作区命令。脚本通过 robot 模块进行的实际 getobservation / execute_action 归在该次 bash 的 RPC 下。read(path) 返回的文件图像归在其自己的 call_id 下。"));
  else if (harness === piHarness) area.append(node("p", "muted", "工具共用本次 Episode 的工作区，同轮调用按顺序列出，各自绑定 call_id。Pi read(path) 可返回文件图像；Python 的 view_image / display 返回运行时图像，getobservation / execute_action 是 Python 内的模拟器调用。"));
  else if (harness === pythonHarness) area.append(node("p", "muted", "同一轮可多次调用 python(code)，按提交顺序串行执行；每条结果独立绑定 call_id。getobservation / execute_action 是 Python 内的模拟器调用。view_image、display 或 plt.show() 的返图见对应调用；保存图片或打印路径不会自动发图。"));
  if (Array.isArray(turn.tool_calls) && turn.tool_calls.length) {
    const declared = disclosure(`模型声明的工具调用 · ${turn.tool_calls.length} 条`);
    const actual = new Set((turn.calls ?? []).filter((call) => call.executed !== false).map((call) => call.id));
    for (const item of turn.tool_calls) declared.append(node("p", "call-id", `${valueText(item?.name)} · ${valueText(item?.id)} · ${item?.id && actual.has(item.id) ? "有调用记录" : "未匹配到实际调用"}`));
    area.append(declared);
  }
  if (!turn.calls?.length) {
    const text = !Array.isArray(turn.calls) ? "此轮没有工具调用历史记录。"
      : truncated(turn) ? "模型生成被截断，本轮未见实际工具调用。" : "本轮未见实际工具调用。";
    area.append(emptyNote(text));
    return;
  }
  const showIDInHeading = owns(simulatorTools, harness) && turn.calls.length > 1;
  for (const [index, call] of turn.calls.entries()) area.append(toolCard(call, index, showIDInHeading));
}

function goRelative(delta) {
  const next = markers[markers.indexOf(marker) + delta];
  if (next && activeRun) navigate(activeRun.id, next.key);
}

$("prev-turn").addEventListener("click", () => goRelative(-1));
$("next-turn").addEventListener("click", () => goRelative(1));
$("search").addEventListener("input", renderRunList);
$("suite-filter").addEventListener("change", renderRunList);
$("result-filter").addEventListener("change", renderRunList);
$("close-lightbox").addEventListener("click", closeLightbox);
$("lightbox").addEventListener("click", (event) => { if (event.target === $("lightbox")) closeLightbox(); });
$("lightbox").addEventListener("close", () => $("lightbox-image").removeAttribute("src"));
$("lightbox-image").addEventListener("error", () => {
  $("lightbox-image").hidden = true;
  $("lightbox-error").hidden = false;
});
document.addEventListener("visibilitychange", () => { if (document.hidden) pauseReplay?.(); });
window.addEventListener("popstate", () => showRoute());
$("library").open = !smallScreen.matches;
smallScreen.addEventListener("change", (event) => { $("library").open = !event.matches; });
loadIndex();
