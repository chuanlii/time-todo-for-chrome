(() => {
  "use strict";

  const STORAGE_KEY = "days";
  const UI_KEY = "ui";
  const SCHEMA_VERSION = 1;
  const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const WEEKDAYS = "日一二三四五六";
  const SAVE_DELAY = 150;
  const POPUP_HEIGHT = 520;
  const MIN_POPUP_HEIGHT = 440;
  const MAX_POPUP_HEIGHT = 600;
  const RESIZE_STEP = 20;
  const SCALE = 1.8;
  const TOP_PAD = 12;
  const MIN_DURATION = 30;
  const DRAG_STEP = 5;
  const VIEW_PAD = 30;
  const TINT_COUNT = 5;
  const DAY_START = 5 * 60;
  const DAY_END = 28 * 60;

  const $ = (id) => document.getElementById(id);
  const els = {
    dateLabel: $("dateLabel"),
    weekdayLabel: $("weekdayLabel"),
    todayBtn: $("todayBtn"),
    prevBtn: $("prevBtn"),
    nextBtn: $("nextBtn"),
    top3Rows: Array.from(document.querySelectorAll(".top3-row")),
    topInputs: [0, 1, 2].map((i) => $("topInput" + i)),
    topChecks: [0, 1, 2].map((i) => $("topCheck" + i)),
    top3Count: $("top3Count"),
    top3List: $("top3List"),
    topSection: $("topSection"),
    top3Toggle: $("top3Toggle"),
    planHeading: $("planHeading"),
    addPlanBtn: $("addPlanBtn"),
    timeline: $("timeline"),
    planFormSlot: $("planFormSlot"),
    planCount: $("planCount"),
    main: $("main"),
    popupResize: $("popupResize"),
    toast: $("toast"),
    toastMsg: $("toastMsg"),
    toastAction: $("toastAction"),
    liveStatus: $("liveStatus"),
    timeBlockTpl: $("timeBlockTpl"),
    planEditorTpl: $("planEditorTpl")
  };

  const state = {
    days: {},
    ui: { top3Collapsed: false, popupHeight: POPUP_HEIGHT },
    current: "",
    editor: null,
    saveTimer: 0,
    saveErrorShown: false,
    storageReady: false,
    toastTimer: 0,
    toastUndo: null
  };

  let drag = null;
  let dragFrame = 0;
  let titleEdit = null;

  /* ---------- Dates and time ---------- */

  const pad2 = (n) => String(n).padStart(2, "0");

  function dateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function todayKey() {
    const now = new Date();
    if (now.getHours() < 5) {
      now.setDate(now.getDate() - 1);
    }
    return dateKey(now);
  }

  function dateFromKey(key) {
    const [y, m, d] = key.split("-").map(Number);
    return new Date(y, m - 1, d, 12);
  }

  function shiftDate(key, amount) {
    const date = dateFromKey(key);
    date.setDate(date.getDate() + amount);
    return dateKey(date);
  }

  function humanDate(key) {
    const date = dateFromKey(key);
    const currentYear = new Date().getFullYear();
    const year = date.getFullYear() === currentYear ? "" : `${date.getFullYear()}年`;
    return {
      date: `${year}${date.getMonth() + 1}月${date.getDate()}日`,
      weekday: `周${WEEKDAYS[date.getDay()]}`
    };
  }

  function isDateKey(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
    return dateKey(dateFromKey(key)) === key;
  }

  function minutesOf(hhmm) {
    return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  }

  function dayMinutesOf(hhmm) {
    const minutes = minutesOf(hhmm);
    return minutes < DAY_START ? minutes + 24 * 60 : minutes;
  }

  function formatMinutes(minutes) {
    const normalized = ((minutes % (24 * 60)) + 24 * 60) % (24 * 60);
    return `${pad2(Math.floor(normalized / 60))}:${pad2(normalized % 60)}`;
  }

  function timeLabel(minutes) {
    return `${minutes >= 24 * 60 ? "次日 " : ""}${formatMinutes(minutes)}`;
  }

  function nowMinutes() {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }

  function nowDayMinutes() {
    const minutes = nowMinutes();
    return minutes < DAY_START ? minutes + 24 * 60 : minutes;
  }

  function snapToStep(minutes) {
    return Math.round(minutes / DRAG_STEP) * DRAG_STEP;
  }

  function ceilToStep(minutes) {
    return Math.ceil(minutes / DRAG_STEP) * DRAG_STEP;
  }

  function durationLabel(minutes) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours && rest) return `${hours}h${rest}m`;
    if (hours) return `${hours}h`;
    return `${rest}m`;
  }

  /* ---------- Data ---------- */

  function uid() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function emptyDay() {
    return {
      top3: [0, 1, 2].map(() => ({ text: "", done: false })),
      plans: []
    };
  }

  function normalizePlan(raw) {
    if (!raw || typeof raw !== "object") return null;
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    const start = typeof raw.start === "string" && TIME_RE.test(raw.start) ? raw.start : null;
    const end = typeof raw.end === "string" && TIME_RE.test(raw.end) ? raw.end : null;
    if (!title || !start || !end) return null;
    const startMin = dayMinutesOf(start);
    const endMin = dayMinutesOf(end);
    if (
      startMin < DAY_START ||
      startMin > DAY_END ||
      endMin > DAY_END ||
      endMin <= startMin
    ) {
      return null;
    }
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
      title,
      start,
      end,
      done: raw.done === true
    };
  }

  function resolvePlanTimes(plans) {
    plans.sort(comparePlans);
    let previousEnd = -1;
    for (const plan of plans) {
      let start = dayMinutesOf(plan.start);
      const duration = Math.max(MIN_DURATION, dayMinutesOf(plan.end) - start);
      let end = start + duration;
      if (previousEnd >= 0 && start < previousEnd) {
        start = previousEnd + 10;
        end = start + duration;
      }
      if (end > DAY_END) {
        end = DAY_END;
        start = Math.max(DAY_START, end - duration);
      }
      plan.start = formatMinutes(start);
      plan.end = formatMinutes(end);
      previousEnd = end;
    }
  }

  function overlapsPlan(plans, start, end, ignoreId) {
    return plans.some(
      (plan) =>
        plan.id !== ignoreId &&
        start < dayMinutesOf(plan.end) &&
        end > dayMinutesOf(plan.start)
    );
  }

  function normalizeDay(raw) {
    if (!raw || typeof raw !== "object") return null;
    const top3 = [0, 1, 2].map((i) => {
      const item = Array.isArray(raw.top3) ? raw.top3[i] : null;
      const text = item && typeof item.text === "string" ? item.text.trim() : "";
      return {
        text,
        done: Boolean(item && item.done) && text.length > 0
      };
    });
    const plans = [];
    const seenIds = new Set();
    if (Array.isArray(raw.plans)) {
      for (const rawPlan of raw.plans) {
        const plan = normalizePlan(rawPlan);
        if (!plan) continue;
        if (seenIds.has(plan.id)) plan.id = uid();
        seenIds.add(plan.id);
        plans.push(plan);
      }
    }
    resolvePlanTimes(plans);
    return { top3, plans };
  }

  function normalizeDays(raw) {
    const days = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return days;
    for (const [key, value] of Object.entries(raw)) {
      if (!isDateKey(key)) continue;
      const day = normalizeDay(value);
      if (day) days[key] = day;
    }
    return days;
  }

  function ensureDay(key = state.current) {
    if (!state.days[key]) state.days[key] = emptyDay();
    return state.days[key];
  }

  function comparePlans(a, b) {
    return dayMinutesOf(a.start) - dayMinutesOf(b.start) ||
      dayMinutesOf(a.end) - dayMinutesOf(b.end);
  }

  /* ---------- Storage ---------- */

  function storageApi() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      return null;
    }
    return chrome.storage.local;
  }

  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      state.saveTimer = 0;
      persistNow();
    }, SAVE_DELAY);
  }

  function persistNow() {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
      state.saveTimer = 0;
    }
    if (!state.storageReady) return;
    const storage = storageApi();
    if (!storage) {
      reportSaveError("无法访问本地存储");
      return;
    }
    const payload = {
      version: SCHEMA_VERSION,
      days: state.days
    };
    Promise.resolve(storage.set({ [STORAGE_KEY]: payload })).catch((error) => {
      console.error("保存失败", error);
      reportSaveError("保存失败，请重试");
    });
  }

  function reportSaveError(message) {
    if (state.saveErrorShown) return;
    state.saveErrorShown = true;
    showToast(message);
    setTimeout(() => {
      state.saveErrorShown = false;
    }, 8000);
  }

  /* ---------- Rendering ---------- */

  function renderHeader() {
    const info = humanDate(state.current);
    els.dateLabel.textContent = info.date;
    els.weekdayLabel.textContent = state.current === todayKey() ? `${info.weekday} · 今天` : info.weekday;
    els.todayBtn.hidden = state.current === todayKey();
  }

  function updateTop3Row(index) {
    const item = ensureDay().top3[index];
    const row = els.top3Rows[index];
    const input = els.topInputs[index];
    const check = els.topChecks[index];
    row.classList.toggle("is-done", item.done);
    check.checked = item.done;
    const label = item.text.trim();
    check.setAttribute("aria-label", label ? `完成：${label}` : `完成第 ${index + 1} 件事`);
    if (document.activeElement !== input && input.value !== item.text) {
      input.value = item.text;
    }
  }

  function updateCounts() {
    const day = ensureDay();
    const topTotal = day.top3.filter((item) => item.text.trim()).length;
    const topDone = day.top3.filter((item) => item.done).length;
    els.top3Count.hidden = topTotal === 0;
    els.top3Count.textContent = `${topDone}/${topTotal} 完成`;
    els.top3Count.classList.toggle("is-complete", topTotal > 0 && topDone === topTotal);

    const planDone = day.plans.filter((item) => item.done).length;
    const planTotal = day.plans.length;
    els.planCount.hidden = planTotal === 0;
    els.planCount.textContent = `${planDone}/${planTotal} 完成`;
    els.planCount.setAttribute(
      "aria-label",
      `计划共 ${planTotal} 项，已完成 ${planDone} 项`
    );
    els.planCount.classList.toggle("is-complete", planTotal > 0 && planDone === planTotal);
  }

  function renderTop3(day) {
    for (let i = 0; i < 3; i += 1) {
      els.topInputs[i].value = day.top3[i].text;
      updateTop3Row(i);
    }
    updateCounts();
  }

  function renderTop3Collapse() {
    const collapsed = state.ui.top3Collapsed;
    els.topSection.classList.toggle("is-collapsed", collapsed);
    els.top3List.hidden = collapsed;
    els.top3Toggle.setAttribute("aria-expanded", String(!collapsed));
    els.top3Toggle.setAttribute(
      "aria-label",
      collapsed ? "展开三件最重要的事" : "收起三件最重要的事"
    );
    els.top3Toggle.title = collapsed ? "展开" : "收起";
  }

  function toggleTop3() {
    if (titleEdit) commitTitleEdit();
    state.ui.top3Collapsed = !state.ui.top3Collapsed;
    renderTop3Collapse();
    persistUi();
  }

  function persistUi() {
    if (!state.storageReady) return;
    const storage = storageApi();
    if (!storage) return;
    Promise.resolve(storage.set({ [UI_KEY]: state.ui })).catch((error) => {
      console.error("界面偏好保存失败", error);
    });
  }


  function setPopupHeight(height) {
    const clamped = Math.max(MIN_POPUP_HEIGHT, Math.min(MAX_POPUP_HEIGHT, Math.round(height)));
    state.ui.popupHeight = clamped;
    document.documentElement.style.setProperty("--popup-height", `${clamped}px`);
    els.popupResize.setAttribute("aria-valuenow", String(clamped));
    els.popupResize.setAttribute("aria-valuetext", `${clamped} 像素`);
  }

  function bindPopupResize() {
    const handle = els.popupResize;
    handle.setAttribute("aria-valuemin", String(MIN_POPUP_HEIGHT));
    handle.setAttribute("aria-valuemax", String(MAX_POPUP_HEIGHT));
    setPopupHeight(state.ui.popupHeight);
    let resizing = null;

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || resizing) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      resizing = {
        id: event.pointerId,
        startY: event.screenY,
        height: state.ui.popupHeight
      };
    });

    const updateResize = (event) => {
      if (resizing?.id !== event.pointerId) return;
      setPopupHeight(resizing.height + event.screenY - resizing.startY);
    };
    handle.addEventListener("pointermove", updateResize);
    handle.addEventListener("pointerup", updateResize);
    handle.addEventListener("lostpointercapture", (event) => {
      if (resizing?.id !== event.pointerId) return;
      if (state.ui.popupHeight !== resizing.height) persistUi();
      resizing = null;
    });

    handle.addEventListener("keydown", (event) => {
      if (resizing) return;
      let next = state.ui.popupHeight;
      switch (event.key) {
        case "ArrowDown":
        case "ArrowRight": next += RESIZE_STEP; break;
        case "ArrowUp":
        case "ArrowLeft": next -= RESIZE_STEP; break;
        case "Home": next = MIN_POPUP_HEIGHT; break;
        case "End": next = MAX_POPUP_HEIGHT; break;
        default: return;
      }
      event.preventDefault();
      const before = state.ui.popupHeight;
      setPopupHeight(next);
      if (state.ui.popupHeight !== before) persistUi();
    });
  }

  function timelineBounds(plans, options = {}) {
    let minStart = DAY_END;
    let maxEnd = DAY_START;
    for (const plan of plans) {
      minStart = Math.min(minStart, dayMinutesOf(plan.start));
      maxEnd = Math.max(maxEnd, dayMinutesOf(plan.end));
    }
    const current = nowDayMinutes();
    if (
      state.current === todayKey() &&
      current >= DAY_START &&
      current <= DAY_END
    ) {
      minStart = Math.min(minStart, current);
      maxEnd = Math.max(maxEnd, current);
    }
    const viewStart = options.viewStart != null
      ? Math.max(DAY_START, Math.min(options.viewStart, minStart))
      : Math.max(DAY_START, minStart - VIEW_PAD);
    let viewEnd = Math.max(maxEnd + VIEW_PAD, viewStart + 60);
    if (options.viewEnd != null) viewEnd = Math.max(viewEnd, options.viewEnd);
    viewEnd = Math.min(DAY_END, Math.max(viewEnd, viewStart + 30));
    return { start: viewStart, end: viewEnd };
  }

  

  

  

  function planLimits(plans, index) {
    return {
      floor: index > 0 ? dayMinutesOf(plans[index - 1].end) : DAY_START,
      ceiling: index + 1 < plans.length ? dayMinutesOf(plans[index + 1].start) : DAY_END
    };
  }

  function planChange(plans, planId, edge, delta) {
    const index = plans.findIndex((plan) => plan.id === planId);
    if (index < 0 || !delta) return null;
    const plan = plans[index];
    const { floor, ceiling } = planLimits(plans, index);
    const start = dayMinutesOf(plan.start);
    const end = dayMinutesOf(plan.end);
    const change = Math.sign(delta) * Math.max(0, Math.min(
      Math.abs(delta),
      delta < 0
        ? (edge === "end" ? end - start - MIN_DURATION : start - floor)
        : (edge === "start" ? end - start - MIN_DURATION : ceiling - end)
    ));
    if (!change) return null;
    const draft = plans.slice();
    draft[index] = {
      ...plan,
      start: edge === "end" ? plan.start : formatMinutes(start + change),
      end: edge === "start" ? plan.end : formatMinutes(end + change)
    };
    return draft;
  }

  function startDrag(event, planId, edge) {
    if (event.button !== 0 || drag || state.editor || els.timeline.hidden) return;
    event.preventDefault();
    const target = event.currentTarget;
    if (target && typeof target.focus === "function") {
      target.focus({ preventScroll: true });
    }
    const block = target.closest(".time-block");
    if (block) block.classList.add("is-dragging");

    drag = {
      pointerId: event.pointerId,
      id: planId,
      edge,
      startY: event.clientY,
      lastY: event.clientY,
      viewStart: Number(els.timeline.dataset.viewStart),
      viewEnd: Number(els.timeline.dataset.viewEnd),
      originPlans: ensureDay().plans
    };
    document.body.classList.add("is-dragging");
    window.addEventListener("pointermove", onDragMove);
    window.addEventListener("pointerup", onDragEnd);
    window.addEventListener("pointercancel", onDragCancel);
    window.addEventListener("keydown", onDragKey);
  }

  function onDragMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.lastY = event.clientY;
    if (dragFrame) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      paintDrag();
    });
  }

  function dragPlans(current, y) {
    const delta = snapToStep((y - current.startY) / SCALE);
    return planChange(current.originPlans, current.id, current.edge, delta);
  }

  function paintDrag() {
    if (!drag) return;
    renderTimeline(dragPlans(drag, drag.lastY) || drag.originPlans, {
      viewStart: drag.viewStart,
      viewEnd: drag.viewEnd,
      dragId: drag.id,
      dragEdge: drag.edge
    });
  }

  function onDragEnd(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    finishDrag(dragPlans(drag, event.clientY));
  }

  function onDragCancel(event) {
    if (!drag) return;
    if (event && event.pointerId != null && event.pointerId !== drag.pointerId) return;
    finishDrag();
  }

  function onDragKey(event) {
    if (!drag || event.key !== "Escape") return;
    event.preventDefault();
    finishDrag();
  }

  function finishDrag(plans) {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (dragFrame) {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
    }
    window.removeEventListener("pointermove", onDragMove);
    window.removeEventListener("pointerup", onDragEnd);
    window.removeEventListener("pointercancel", onDragCancel);
    window.removeEventListener("keydown", onDragKey);
    document.body.classList.remove("is-dragging");

    const day = ensureDay();
    if (plans) {
      day.plans = plans;
      scheduleSave();
    }

    renderPlans(day, current);
    const plan = day.plans.find((item) => item.id === current.id);
    if (plan && plans) {
      els.liveStatus.textContent = `${plan.title} 调整为 ${plan.start} 到 ${plan.end}`;
    }
    focusHandle(current.id, current.edge);
  }

  function onHandleKey(event, planId, edge) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    adjustPlanByKeyboard(planId, edge, event.key === "ArrowDown" ? DRAG_STEP : -DRAG_STEP);
  }

  function adjustPlanByKeyboard(planId, edge, delta) {
    if (drag || state.editor) return;
    const day = ensureDay();
    const plans = planChange(day.plans, planId, edge, delta);
    if (!plans) return;
    day.plans = plans;
    scheduleSave();
    renderPlans(day);
    const plan = day.plans.find((item) => item.id === planId);
    if (plan) {
      els.liveStatus.textContent = `${plan.title} 调整为 ${plan.start} 到 ${plan.end}`;
      focusHandle(planId, edge);
    }
  }

  function buildEditor(item) {
    const wrapper = els.planEditorTpl.content.firstElementChild.cloneNode(true);
    const form = wrapper.querySelector(".plan-form");
    const startInput = form.elements.namedItem("start");
    const endInput = form.elements.namedItem("end");
    const titleInput = form.elements.namedItem("title");
    const errorEl = form.querySelector(".form-error");
    const deleteButton = form.querySelector('[data-action="delete"]');
    const cancelButton = form.querySelector('[data-action="cancel"]');
    startInput.value = item.start;
    endInput.value = item.end;
    titleInput.value = item.title;

    const fields = [startInput, endInput, titleInput];
    const clearErrors = () => {
      for (const field of fields) {
        field.classList.remove("field-error");
        field.removeAttribute("aria-invalid");
      }
      errorEl.hidden = true;
    };

    const showError = (message, invalidFields) => {
      errorEl.textContent = message;
      errorEl.hidden = false;
      for (const field of invalidFields) {
        field.classList.add("field-error");
        field.setAttribute("aria-invalid", "true");
      }
      invalidFields[0].focus();
    };

    for (const input of fields) {
      input.addEventListener("input", clearErrors);
    }

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      clearErrors();
      const title = titleInput.value.trim();
      const start = startInput.value;
      const end = endInput.value;

      if (!start || !end) {
        const missing = [startInput, endInput].filter((field) => !field.value);
        showError("请填写完整的时间段", missing);
        return;
      }
      if (!title) {
        showError("填写事项名称", [titleInput]);
        return;
      }

      const startMin = dayMinutesOf(start);
      const endMin = dayMinutesOf(end);
      if (startMin < DAY_START || startMin > DAY_END || endMin > DAY_END) {
        showError("时间需在当日 05:00 到次日 04:00 之间", [endInput]);
        return;
      }
      if (endMin - startMin < MIN_DURATION) {
        showError("每项至少 30 分钟", [endInput]);
        return;
      }

      const day = ensureDay();
      if (overlapsPlan(day.plans, startMin, endMin, item.id)) {
        showError("与已有事项重叠，请选择其他时段", [startInput, endInput]);
        return;
      }

      Object.assign(item, { title, start, end });
      day.plans.sort(comparePlans);
      state.editor = null;
      scheduleSave();
      renderPlans(day);
      els.liveStatus.textContent = `已保存：${title}`;
      focusBlock(item.id);
    });

    cancelButton.addEventListener("click", () => closeEditor());
    deleteButton.addEventListener("click", () => deleteEditedPlan());

    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        closeEditor();
      }
    });

    return wrapper;
  }

  function openEditForm(id) {
    if (drag || state.editor) return;
    const item = ensureDay().plans.find((plan) => plan.id === id);
    if (!item) return;
    if (titleEdit) commitTitleEdit();
    state.editor = item;
    renderPlans(ensureDay());
    focusEditor();
  }

  function closeEditor() {
    const id = state.editor?.id;
    state.editor = null;
    renderPlans(ensureDay());
    if (id) focusBlock(id);
  }

  function deleteEditedPlan() {
    const day = ensureDay();
    const index = day.plans.indexOf(state.editor);
    if (index < 0) {
      closeEditor();
      return;
    }
    const dayKey = state.current;
    const [removed] = day.plans.splice(index, 1);
    state.editor = null;
    scheduleSave();
    renderPlans(day);
    focusPlanHeading();
    showToast("已删除时间段", () => {
      if (state.current !== dayKey) return;
      const target = ensureDay(dayKey);
      if (target.plans.some((plan) => plan.id === removed.id)) return;
      if (overlapsPlan(target.plans, dayMinutesOf(removed.start), dayMinutesOf(removed.end))) {
        showToast("原时段已被占用，无法撤销删除");
        return;
      }
      target.plans.push({ ...removed });
      target.plans.sort(comparePlans);
      scheduleSave();
      renderPlans(target);
      focusBlock(removed.id);
    });
  }

  function focusPlanHeading() {
    setTimeout(() => {
      els.planHeading.focus();
    }, 0);
  }

  function focusEditor() {
    setTimeout(() => {
      const form = els.planFormSlot.querySelector(".plan-form");
      if (!form) return;
      form.scrollIntoView({ block: "nearest" });
      const title = form.querySelector(".form-title");
      title.focus();
      title.setSelectionRange(title.value.length, title.value.length);
    }, 0);
  }

  function focusHandle(planId, edge) {
    setTimeout(() => {
      const block = Array.from(els.timeline.querySelectorAll(".time-block")).find(
        (candidate) => candidate.dataset.planId === planId
      );
      const selector = edge === "start"
        ? ".time-handle-start"
        : edge === "end"
          ? ".time-handle-end"
          : ".time-move-handle";
      const handle = block && block.querySelector(selector);
      if (handle && handle.tabIndex >= 0) {
        handle.focus({ preventScroll: true });
      } else if (block) {
        const editor = block.querySelector(".block-edit-btn");
        if (editor && !editor.disabled) editor.focus({ preventScroll: true });
        else focusPlanHeading();
      } else {
        focusPlanHeading();
      }
    }, 0);
  }

  function focusBlock(planId) {
    setTimeout(() => {
      const block = Array.from(els.timeline.querySelectorAll(".time-block")).find(
        (candidate) => candidate.dataset.planId === planId
      );
      const editor = block && block.querySelector(".block-edit-btn");
      if (editor && !editor.disabled) {
        editor.focus();
      } else {
        focusPlanHeading();
      }
    }, 0);
  }

  function renderPlans(day, view) {
    if (titleEdit) commitTitleEdit();
    els.addPlanBtn.disabled = Boolean(state.editor);
    renderTimeline(day.plans, view);

    els.planFormSlot.textContent = "";
    if (state.editor) els.planFormSlot.appendChild(buildEditor(state.editor));

    updateCounts();
  }

  function renderTimeline(plans, options = {}) {
    const timeline = els.timeline;
    const empty = plans.length === 0;
    let bounds;

    if (empty) {
      let start = state.current === todayKey()
        ? Math.floor((nowDayMinutes() - 60) / 30) * 30
        : 9 * 60;
      start = Math.max(DAY_START, Math.min(start, DAY_END - 180));
      let end = Math.min(DAY_END, start + 180);
      if (end - start < 60) start = Math.max(DAY_START, end - 60);
      bounds = { start, end };
    } else {
      bounds = timelineBounds(plans, options);
    }

    const span = bounds.end - bounds.start;
    timeline.hidden = false;
    timeline.style.height = `${span * SCALE + TOP_PAD * 2}px`;
    timeline.dataset.viewStart = String(bounds.start);
    timeline.dataset.viewEnd = String(bounds.end);
    timeline.dataset.scale = String(SCALE);
    timeline.replaceChildren();

    const firstTick = Math.ceil(bounds.start / 30) * 30;
    for (let tick = firstTick; tick <= bounds.end; tick += 30) {
      const el = document.createElement("div");
      el.dataset.minute = String(tick);
      el.className = `time-tick ${tick % 60 === 0 ? "is-hour" : "is-half"}`;
      el.style.top = `${TOP_PAD + (tick - bounds.start) * SCALE}px`;

      const label = document.createElement("span");
      label.className = "time-tick-label";
      label.textContent = tick === 24 * 60 ? timeLabel(tick) : formatMinutes(tick);
      const line = document.createElement("span");
      line.className = "time-tick-line";

      el.append(label, line);
      timeline.appendChild(el);
    }

    const actionsDisabled = Boolean(state.editor);
    plans.forEach((plan, index) => {
      timeline.appendChild(buildTimeBlock(plans, plan, index, actionsDisabled, options));
    });

    refreshNow();
  }

  function buildTimeBlock(plans, plan, index, actionsDisabled, options) {
    const start = dayMinutesOf(plan.start);
    const end = dayMinutesOf(plan.end);
    const viewStart = Number(els.timeline.dataset.viewStart);
    const block = els.timeBlockTpl.content.firstElementChild.cloneNode(true);

    block.dataset.planId = plan.id;
    block.dataset.startMin = String(start);
    block.dataset.endMin = String(end);
    block.style.top = `${TOP_PAD + (start - viewStart) * SCALE}px`;
    block.style.height = `${Math.max(MIN_DURATION, end - start) * SCALE}px`;
    block.classList.add(`tint-${index % TINT_COUNT}`);
    block.classList.toggle("is-done", plan.done);
    if (state.editor?.id === plan.id) block.classList.add("is-editing");

    const moveHandle = block.querySelector(".time-move-handle");
    const startHandle = block.querySelector(".time-handle-start");
    const endHandle = block.querySelector(".time-handle-end");
    const titleEl = block.querySelector(".block-title");
    const titleInput = block.querySelector(".block-title-input");
    const editButton = block.querySelector(".block-edit-btn");
    const durationEl = block.querySelector(".block-duration");
    const check = block.querySelector(".block-check");

    if (options.dragId === plan.id) {
      block.classList.add("is-dragging");
      if (options.dragEdge === "start") startHandle.classList.add("is-active");
      if (options.dragEdge === "end") endHandle.classList.add("is-active");
      if (options.dragEdge === "move") moveHandle.classList.add("is-active");
    }

    const { floor, ceiling } = planLimits(plans, index);

    moveHandle.setAttribute("aria-label", `移动整个事项：${plan.title}`);
    moveHandle.title = "拖动移动整块";
    moveHandle.setAttribute("aria-valuemin", String(Math.min(floor, start)));
    moveHandle.setAttribute("aria-valuemax", String(Math.max(start, ceiling - (end - start))));
    moveHandle.setAttribute("aria-valuenow", String(start));
    moveHandle.setAttribute("aria-valuetext", timeLabel(start));

    startHandle.setAttribute("aria-label", `调整开始时间：${plan.title}`);
    startHandle.title = "拖动调整开始时间";
    startHandle.setAttribute("aria-valuemin", String(Math.min(floor, start)));
    startHandle.setAttribute("aria-valuemax", String(end - MIN_DURATION));
    startHandle.setAttribute("aria-valuenow", String(start));
    startHandle.setAttribute("aria-valuetext", timeLabel(start));

    endHandle.setAttribute("aria-label", `调整结束时间：${plan.title}`);
    endHandle.title = "拖动调整结束时间";
    endHandle.setAttribute("aria-valuemin", String(start + MIN_DURATION));
    endHandle.setAttribute("aria-valuemax", String(Math.max(end, ceiling)));
    endHandle.setAttribute("aria-valuenow", String(end));
    endHandle.setAttribute("aria-valuetext", timeLabel(end));

    if (actionsDisabled) {
      startHandle.classList.add("is-disabled");
      endHandle.classList.add("is-disabled");
      moveHandle.classList.add("is-disabled");
      startHandle.setAttribute("aria-disabled", "true");
      endHandle.setAttribute("aria-disabled", "true");
      moveHandle.setAttribute("aria-disabled", "true");
      startHandle.tabIndex = -1;
      endHandle.tabIndex = -1;
      moveHandle.tabIndex = -1;
      editButton.disabled = true;
    } else {
      startHandle.addEventListener("pointerdown", (event) => startDrag(event, plan.id, "start"));
      endHandle.addEventListener("pointerdown", (event) => startDrag(event, plan.id, "end"));
      startHandle.addEventListener("keydown", (event) => onHandleKey(event, plan.id, "start"));
      endHandle.addEventListener("keydown", (event) => onHandleKey(event, plan.id, "end"));
      moveHandle.addEventListener("pointerdown", (event) => startDrag(event, plan.id, "move"));
      moveHandle.addEventListener("keydown", (event) => onHandleKey(event, plan.id, "move"));
    }

    titleEl.textContent = plan.title;
    titleEl.title = plan.title;
    titleInput.value = plan.title;
    startHandle.querySelector(".handle-time").textContent = timeLabel(start);
    endHandle.querySelector(".handle-time").textContent = timeLabel(end);
    durationEl.textContent = durationLabel(end - start);

    editButton.setAttribute("aria-label", `编辑时间段：${plan.title}`);
    editButton.title = "编辑时间段";
    editButton.addEventListener("click", () => openEditForm(plan.id));

    titleEl.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (actionsDisabled || state.editor || drag) return;
      beginTitleEdit(plan.id);
    });

    titleInput.addEventListener("input", () => {
      if (!titleEdit || titleEdit.id !== plan.id) return;
      if (titleInput.value.trim()) {
        plan.title = titleInput.value;
        scheduleSave();
      }
    });

    titleInput.addEventListener("keydown", (event) => {
      if (!titleEdit || titleEdit.id !== plan.id || event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        commitTitleEdit(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelTitleEdit();
      }
    });

    titleInput.addEventListener("blur", () => {
      if (titleEdit && titleEdit.id === plan.id) commitTitleEdit(false);
    });

    check.checked = plan.done;
    check.setAttribute("aria-label", `完成：${plan.title}`);
    check.addEventListener("change", () => {
      plan.done = check.checked;
      block.classList.toggle("is-done", plan.done);
      updateCounts();
      refreshNow();
      scheduleSave();
    });

    return block;
  }

  function refreshNow() {
    const timeline = els.timeline;
    if (timeline.hidden) return;

    const viewStart = Number(timeline.dataset.viewStart);
    const viewEnd = Number(timeline.dataset.viewEnd);
    const now = nowDayMinutes();
    const isToday = state.current === todayKey();

    let line = timeline.querySelector(".timeline-now");
    if (isToday && now >= viewStart && now <= viewEnd) {
      if (!line) {
        line = document.createElement("div");
        line.className = "timeline-now";
        const label = document.createElement("span");
        label.textContent = "现在";
        line.appendChild(label);
        timeline.appendChild(line);
      }
      line.style.top = `${TOP_PAD + (now - viewStart) * SCALE}px`;
    } else if (line) {
      line.remove();
    }
    for (const tick of timeline.querySelectorAll(".time-tick")) {
      tick.classList.toggle("is-near-now", Boolean(line?.isConnected) && Math.abs(Number(tick.dataset.minute) - now) < 11);
    }
  }

  function syncPlanAria(plan, block) {
    if (!block) return;
    const startHandle = block.querySelector(".time-handle-start");
    const endHandle = block.querySelector(".time-handle-end");
    const moveHandle = block.querySelector(".time-move-handle");
    const editButton = block.querySelector(".block-edit-btn");
    const check = block.querySelector(".block-check");
    const titleEl = block.querySelector(".block-title");

    startHandle.setAttribute("aria-label", `调整开始时间：${plan.title}`);
    endHandle.setAttribute("aria-label", `调整结束时间：${plan.title}`);
    moveHandle.setAttribute("aria-label", `移动整个事项：${plan.title}`);
    editButton.setAttribute("aria-label", `编辑时间段：${plan.title}`);
    check.setAttribute("aria-label", `完成：${plan.title}`);
    if (titleEl) titleEl.title = plan.title;
  }

  function beginTitleEdit(planId, { selectAll = false, preventScroll = false } = {}) {
    if (drag || state.editor) return;
    if (titleEdit) {
      if (titleEdit.id === planId) return;
      commitTitleEdit(false);
    }

    const plan = ensureDay().plans.find((item) => item.id === planId);
    const block = Array.from(els.timeline.querySelectorAll(".time-block")).find(
      (candidate) => candidate.dataset.planId === planId
    );
    if (!plan || !block) return;

    const titleEl = block.querySelector(".block-title");
    const input = block.querySelector(".block-title-input");
    const editButton = block.querySelector(".block-edit-btn");
    const check = block.querySelector(".block-check");
    const startHandle = block.querySelector(".time-handle-start");
    const endHandle = block.querySelector(".time-handle-end");

    titleEdit = {
      id: planId,
      plan,
      block,
      titleEl,
      input,
      editButton,
      check,
      startHandle,
      endHandle,
      original: plan.title
    };

    titleEl.hidden = true;
    input.hidden = false;
    input.value = plan.title;
    block.classList.add("is-editing-title");
    input.focus({ preventScroll });
    if (selectAll) input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
  }

  function commitTitleEdit(focusPencil) {
    if (!titleEdit) return;
    const edit = titleEdit;
    titleEdit = null;

    const value = edit.input.value.trim() || edit.original;
    edit.plan.title = value;
    edit.titleEl.textContent = value;
    edit.titleEl.hidden = false;
    edit.input.hidden = true;
    edit.block.classList.remove("is-editing-title");
    syncPlanAria(edit.plan, edit.block);

    scheduleSave();
    if (focusPencil) edit.editButton.focus({ preventScroll: true });
  }

  function cancelTitleEdit() {
    if (!titleEdit) return;
    const edit = titleEdit;
    titleEdit = null;

    edit.plan.title = edit.original;
    edit.input.value = edit.original;
    edit.input.hidden = true;
    edit.titleEl.textContent = edit.original;
    edit.titleEl.hidden = false;
    edit.block.classList.remove("is-editing-title");
    syncPlanAria(edit.plan, edit.block);
    scheduleSave();
    edit.editButton.focus({ preventScroll: true });
  }

  function onTimelineDoubleClick(event) {
    if (state.editor || drag) return;
    if (event.target.closest(".time-block")) return;
    event.preventDefault();

    const rect = els.timeline.getBoundingClientRect();
    const viewStart = Number(els.timeline.dataset.viewStart);
    const viewEnd = Number(els.timeline.dataset.viewEnd);
    const minute = viewStart + (event.clientY - rect.top - TOP_PAD) / SCALE;
    const start = Math.max(DAY_START, snapToStep(minute));
    addPlan(start, { viewStart, viewEnd });
  }

  function addPlan(clicked, view) {
    if (state.editor || drag) return;
    const day = ensureDay();
    let start = clicked;
    if (start == null) {
      start = state.current === todayKey() ? ceilToStep(nowDayMinutes()) : 9 * 60;
      for (const plan of day.plans) {
        if (start + MIN_DURATION <= dayMinutesOf(plan.start)) break;
        start = Math.max(start, ceilToStep(dayMinutesOf(plan.end)));
      }
    }
    const end = start + MIN_DURATION;
    if (end > DAY_END || overlapsPlan(day.plans, start, end)) {
      showToast("这个位置放不下 30 分钟，请选更大的空档");
      return;
    }

    const item = {
      id: uid(),
      title: "新事项",
      start: formatMinutes(start),
      end: formatMinutes(end),
      done: false
    };
    day.plans.push(item);
    day.plans.sort(comparePlans);
    scheduleSave();
    renderPlans(day, view);
    els.liveStatus.textContent = `已添加：${timeLabel(start)} 到 ${timeLabel(end)}`;
    beginTitleEdit(item.id, { selectAll: true, preventScroll: Boolean(view) });
  }

  function renderAll() {
    const day = ensureDay();
    renderHeader();
    renderTop3Collapse();
    renderTop3(day);
    renderPlans(day);
    document.documentElement.classList.remove("is-booting");
  }

  /* ---------- Toast ---------- */

  function showToast(message, undo) {
    els.toastMsg.textContent = message;
    els.liveStatus.textContent = message;
    state.toastUndo = typeof undo === "function" ? undo : null;
    els.toastAction.hidden = !state.toastUndo;
    els.toast.hidden = false;
    armToastTimer();
  }

  function armToastTimer() {
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(hideToast, 5000);
  }

  function hideToast() {
    clearTimeout(state.toastTimer);
    state.toastTimer = 0;
    state.toastUndo = null;
    els.toast.hidden = true;
    els.toastMsg.textContent = "";
    els.toastAction.hidden = true;
  }

  /* ---------- Events ---------- */

  function bindTop3() {
    els.topInputs.forEach((input, index) => {
      input.addEventListener("input", () => {
        const item = ensureDay().top3[index];
        item.text = input.value;
        if (!input.value.trim()) item.done = false;
        updateTop3Row(index);
        updateCounts();
        scheduleSave();
      });

      input.addEventListener("blur", () => {
        const item = ensureDay().top3[index];
        const trimmed = input.value.trim();
        if (!trimmed) item.done = false;
        input.value = trimmed;
        item.text = trimmed;
        updateTop3Row(index);
        updateCounts();
        scheduleSave();
      });

      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        if (index < 2) {
          els.topInputs[index + 1].focus();
        } else {
          input.blur();
        }
      });
    });

    els.topChecks.forEach((check, index) => {
      check.addEventListener("change", () => {
        const item = ensureDay().top3[index];
        if (check.checked && !els.topInputs[index].value.trim()) {
          check.checked = false;
          els.topInputs[index].focus();
          return;
        }
        item.done = check.checked;
        updateTop3Row(index);
        updateCounts();
        scheduleSave();
      });
    });
  }

  function bindChrome() {
    els.prevBtn.addEventListener("click", () => changeDay(-1));
    els.nextBtn.addEventListener("click", () => changeDay(1));
    els.todayBtn.addEventListener("click", () => goToDate(todayKey()));
    els.top3Toggle.addEventListener("click", toggleTop3);
    els.addPlanBtn.addEventListener("click", () => addPlan());
    els.timeline.addEventListener("dblclick", onTimelineDoubleClick);

    els.toastAction.addEventListener("click", () => {
      const undo = state.toastUndo;
      hideToast();
      if (undo) undo();
    });

    els.toast.addEventListener("mouseenter", () => clearTimeout(state.toastTimer));
    els.toast.addEventListener("mouseleave", () => {
      if (!els.toast.hidden) armToastTimer();
    });
    els.toast.addEventListener("focusin", () => clearTimeout(state.toastTimer));
    els.toast.addEventListener("focusout", (event) => {
      if (els.toast.hidden) return;
      if (event.relatedTarget && els.toast.contains(event.relatedTarget)) return;
      armToastTimer();
    });

    window.addEventListener("pagehide", () => {
      if (state.saveTimer) persistNow();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && state.saveTimer) {
        persistNow();
      }
      if (document.visibilityState === "visible") refreshNow();
    });

    setInterval(refreshNow, 30000);
  }

  function goToDate(key) {
    if (key === state.current) return;
    if (titleEdit) commitTitleEdit();
    if (drag) finishDrag();
    state.current = key;
    state.editor = null;
    hideToast();
    renderAll();
    els.main.scrollTop = 0;
  }

  function changeDay(amount) {
    goToDate(shiftDate(state.current, amount));
  }

  async function init() {
    state.current = todayKey();
    bindTop3();
    bindChrome();
    bindPopupResize();
    renderHeader();

    try {
      const storage = storageApi();
      if (!storage) throw new Error("chrome.storage.local 不可用");
      const result = await storage.get([STORAGE_KEY, UI_KEY]);
      const payload = result && result[STORAGE_KEY];
      const ui = result && result[UI_KEY];
      state.days = normalizeDays(payload && payload.days);
      state.ui.top3Collapsed = Boolean(ui && ui.top3Collapsed);
      if (Number.isFinite(ui?.popupHeight)) setPopupHeight(ui.popupHeight);
      state.storageReady = true;
    } catch (error) {
      console.error("读取失败", error);
      state.days = {};
      renderAll();
      showToast("无法读取数据，本次修改不会保存");
      return;
    }

    renderAll();
  }

  setTimeout(() => {
    document.documentElement.classList.remove("is-booting");
  }, 1500);

  init();
})();
