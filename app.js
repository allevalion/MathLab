"use strict";

(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const CANVAS = { width: 1000, height: 700 };
  const LIMIT = 1000;
  const MIN_SPAN = 0.5;
  const MAX_SPAN = 4000;
  const DEFAULT_VIEW = Object.freeze({ cx: 0, cy: -1, spanX: 24 });
  const DEFAULT_LAYERS = Object.freeze({
    grid: true,
    axes: true,
    labels: true,
    vertex: true,
    roots: true,
    symmetry: true,
  });
  const PALETTE = Object.freeze([
    { color: "#2b6cb0", name: "синий" },
    { color: "#b8443a", name: "красный" },
    { color: "#2f7d4f", name: "зелёный" },
    { color: "#6b46a8", name: "фиолетовый" },
    { color: "#b05a16", name: "оранжевый" },
    { color: "#187c7c", name: "бирюзовый" },
    { color: "#a63f70", name: "розовый" },
    { color: "#3f4a56", name: "графитовый" },
  ]);
  const INITIAL_FUNCTIONS = Object.freeze([
    { a: 2, b: -4, c: -6, color: PALETTE[0].color },
    { a: -1, b: 0, c: 4, color: PALETTE[1].color },
  ]);

  const els = {};
  const formatterCache = new Map();
  let functions = [];
  let selectedId = null;
  let nextId = 1;
  let view = { ...DEFAULT_VIEW };
  let layers = { ...DEFAULT_LAYERS };
  let drag = null;
  let pinch = null;
  let hover = null;
  let graphRenderFrame = 0;
  let resizeFrame = 0;
  const pointers = new Map();

  function $(id) {
    return document.getElementById(id);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function round(value, digits = 4) {
    const factor = 10 ** digits;
    return Math.round((value + Number.EPSILON) * factor) / factor;
  }

  function fmt(value, digits = 2) {
    if (!Number.isFinite(value)) return "—";
    const threshold = 0.5 * 10 ** -digits;
    const normalized = Math.abs(value) < threshold ? 0 : value;
    let formatter = formatterCache.get(digits);

    if (!formatter) {
      formatter = new Intl.NumberFormat("ru-RU", {
        maximumFractionDigits: digits,
        minimumFractionDigits: 0,
        useGrouping: false,
      });
      formatterCache.set(digits, formatter);
    }

    return formatter.format(normalized).replace(/-/g, "−");
  }

  function inputNumber(value) {
    const normalized = Math.abs(value) < 1e-10 ? 0 : value;
    return String(round(normalized, 6));
  }

  function coordinate(x, y, digits = 2) {
    return `(${fmt(x, digits)}; ${fmt(y, digits)})`;
  }

  function plural(count, one, few, many) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  function formatExpression(values) {
    const terms = [];
    const addTerm = (value, suffix) => {
      if (Math.abs(value) < 1e-10) return;
      const sign = value < 0 ? "−" : "+";
      const absolute = Math.abs(value);
      const showCoefficient = !suffix || Math.abs(absolute - 1) > 1e-10;
      const body = `${showCoefficient ? fmt(absolute, 3) : ""}${suffix}`;
      terms.push({ sign, body });
    };

    addTerm(values.a, "x²");
    addTerm(values.b, "x");
    addTerm(values.c, "");

    if (terms.length === 0) return "0";

    return terms
      .map((term, index) => {
        if (index === 0) return term.sign === "−" ? `−${term.body}` : term.body;
        return ` ${term.sign} ${term.body}`;
      })
      .join("");
  }

  function formatEquation(values) {
    return `y = ${formatExpression(values)}`;
  }

  function parseCoefficient(text) {
    if (text === "" || text === "+") return 1;
    if (text === "-") return -1;
    return Number(text);
  }

  function parseQuadratic(raw) {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new Error("Введите выражение, например 2x² − 4x − 6.");
    }

    let source = raw
      .trim()
      .toLowerCase()
      .replace(/[−–—]/g, "-")
      .replace(/[х]/g, "x")
      .replace(/²/g, "^2")
      .replace(/[×·]/g, "*")
      .replace(/,/g, ".")
      .replace(/\s+/g, "");

    source = source
      .replace(/^(y|f\(x\)|g\(x\)|h\(x\))=/, "")
      .replace(/=0$/, "")
      .replace(/\*\*/g, "^")
      .replace(/\*/g, "");

    if (!source) {
      throw new Error("Введите выражение, например 2x² − 4x − 6.");
    }

    if (!/^[-+0-9x^.]+$/.test(source)) {
      throw new Error("Не удалось разобрать выражение. Пример: 2x² − 4x − 6.");
    }

    const normalized = (source.startsWith("-") ? source : `+${source}`).replace(
      /-/g,
      "+-",
    );
    const terms = normalized.split("+").filter(Boolean);
    let a = 0;
    let b = 0;
    let c = 0;

    for (const term of terms) {
      if (term.includes("x^2")) {
        const match = term.match(/^(-?(?:\d+(?:\.\d*)?|\.\d+)?)x\^2$/);
        if (!match) {
          throw new Error("Поддерживаются только слагаемые с x², x и числом.");
        }
        a += parseCoefficient(match[1]);
      } else if (term.includes("x")) {
        const match = term.match(/^(-?(?:\d+(?:\.\d*)?|\.\d+)?)x$/);
        if (!match) {
          throw new Error("Поддерживаются только слагаемые с x², x и числом.");
        }
        b += parseCoefficient(match[1]);
      } else {
        if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(term)) {
          throw new Error("Поддерживаются только слагаемые с x², x и числом.");
        }
        c += Number(term);
      }
    }

    if (![a, b, c].every(Number.isFinite)) {
      throw new Error("Не удалось вычислить коэффициенты.");
    }

    if (Math.abs(a) < 1e-10) {
      throw new Error("a не может быть 0: это уже не квадратичная функция.");
    }

    if ([a, b, c].some((value) => Math.abs(value) > LIMIT + 1e-10)) {
      throw new Error(
        `Слишком большие коэффициенты. Допустимый диапазон: −${LIMIT}…${LIMIT}.`,
      );
    }

    return { a: round(a, 6), b: round(b, 6), c: round(c, 6) };
  }

  function compute(values) {
    const rawDiscriminant = values.b * values.b - 4 * values.a * values.c;
    const discriminant = Math.abs(rawDiscriminant) < 1e-9 ? 0 : rawDiscriminant;
    const vertexX = -values.b / (2 * values.a);
    const vertexY =
      values.a * vertexX * vertexX + values.b * vertexX + values.c;
    let roots = [];

    if (discriminant > 0) {
      const squareRoot = Math.sqrt(discriminant);
      roots = [
        (-values.b - squareRoot) / (2 * values.a),
        (-values.b + squareRoot) / (2 * values.a),
      ].sort((first, second) => first - second);
    } else if (discriminant === 0) {
      roots = [vertexX];
    }

    return {
      a: values.a,
      b: values.b,
      c: values.c,
      discriminant,
      vertexX,
      vertexY,
      roots,
      yIntercept: values.c,
      branch: values.a > 0 ? "up" : "down",
      rootCount: roots.length,
    };
  }

  function getSelected() {
    return functions.find((item) => item.id === selectedId) || null;
  }

  function getFunction(id) {
    return functions.find((item) => item.id === id) || null;
  }

  function nextColor() {
    const used = new Set(functions.map((item) => item.color));
    const free = PALETTE.find((item) => !used.has(item.color));
    if (free) return free.color;
    return PALETTE[functions.length % PALETTE.length].color;
  }

  function cacheElements() {
    [
      "addFunction",
      "functionList",
      "selectedSection",
      "selectedStatus",
      "selectedFormula",
      "coefA",
      "coefB",
      "coefC",
      "coefficientError",
      "vertexValue",
      "axisValue",
      "discValue",
      "yIntercept",
      "rootsValue",
      "rootsNote",
      "tableDetails",
      "tableRange",
      "valuesBody",
      "customX",
      "customY",
      "styleSection",
      "styleFunctionLabel",
      "colorPalette",
      "lineStyleGroup",
      "lineWidthGroup",
      "showGrid",
      "showAxes",
      "showLabels",
      "showVertex",
      "showRoots",
      "showSymmetry",
      "fitView",
      "resetView",
      "fitViewTop",
      "resetViewTop",
      "zoomIn",
      "zoomOut",
      "graphSubtitle",
      "graphFormulaPill",
      "graphStage",
      "graphSvg",
      "plotClipRect",
      "gridLayer",
      "axesLayer",
      "functionLayer",
      "symmetryLayer",
      "pointLayer",
      "labelsLayer",
      "hoverLayer",
      "coordReadout",
      "emptyGraph",
      "graphHint",
      "resetAll",
    ].forEach((id) => {
      els[id] = $(id);
    });
  }

  function bindEvents() {
    els.addFunction.addEventListener("click", addFunction);
    els.resetAll.addEventListener("click", resetAll);

    els.functionList.addEventListener("input", (event) => {
      const input = event.target.closest(".function-formula");
      if (!input) return;
      handleFormulaInput(input);
    });

    els.functionList.addEventListener(
      "blur",
      (event) => {
        const input = event.target.closest(".function-formula");
        if (!input) return;
        handleFormulaBlur(input);
      },
      true,
    );

    els.functionList.addEventListener("keydown", (event) => {
      const input = event.target.closest(".function-formula");
      if (!input) return;
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        const fn = getFunction(
          Number(input.closest(".function-card").dataset.id),
        );
        if (fn) {
          input.value = formatExpression(fn);
          input.closest(".function-card").classList.remove("is-invalid");
          input.removeAttribute("aria-invalid");
          const error = input
            .closest(".card-main")
            .querySelector(".card-error");
          if (error) error.textContent = "";
          fn.error = null;
          input.blur();
        }
      }
    });

    els.functionList.addEventListener("pointerdown", (event) => {
      const card = event.target.closest(".function-card");
      if (!card) return;
      if (
        event.target.closest(".delete-function") ||
        event.target.closest(".visibility-toggle")
      )
        return;
      selectFunction(Number(card.dataset.id));
    });

    els.functionList.addEventListener("click", (event) => {
      const deleteButton = event.target.closest(".delete-function");
      if (deleteButton) {
        event.preventDefault();
        deleteFunction(
          Number(deleteButton.closest(".function-card").dataset.id),
        );
        return;
      }

      const visibilityButton = event.target.closest(".visibility-toggle");
      if (visibilityButton) {
        event.preventDefault();
        toggleVisibility(
          Number(visibilityButton.closest(".function-card").dataset.id),
        );
      }
    });

    ["a", "b", "c"].forEach((key) => {
      const input = els[`coef${key.toUpperCase()}`];
      input.addEventListener("input", () => handleCoefficientInput(key));
      input.addEventListener("blur", () => handleCoefficientBlur());
    });

    els.customX.addEventListener("input", () => updateCustomValue());
    els.colorPalette.addEventListener("click", (event) => {
      const button = event.target.closest(".color-button");
      if (button) setSelectedColor(button.dataset.color);
    });
    els.lineStyleGroup.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-style]");
      if (button) setSelectedLineStyle(button.dataset.style);
    });
    els.lineWidthGroup.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-width]");
      if (button) setSelectedLineWidth(Number(button.dataset.width));
    });

    [
      ["showGrid", "grid"],
      ["showAxes", "axes"],
      ["showLabels", "labels"],
      ["showVertex", "vertex"],
      ["showRoots", "roots"],
      ["showSymmetry", "symmetry"],
    ].forEach(([id, key]) => {
      els[id].addEventListener("change", () => {
        layers[key] = els[id].checked;
        renderGraph();
      });
    });

    [els.fitView, els.fitViewTop].forEach((button) =>
      button.addEventListener("click", fitViewToFunctions),
    );
    [els.resetView, els.resetViewTop].forEach((button) =>
      button.addEventListener("click", resetView),
    );
    els.zoomIn.addEventListener("click", () => zoomFromCenter(0.8));
    els.zoomOut.addEventListener("click", () => zoomFromCenter(1.25));

    els.graphSvg.addEventListener("pointerdown", handlePointerDown);
    els.graphSvg.addEventListener("pointermove", handlePointerMove);
    els.graphSvg.addEventListener("pointerup", handlePointerUp);
    els.graphSvg.addEventListener("pointercancel", handlePointerUp);
    els.graphSvg.addEventListener("pointerleave", (event) => {
      if (!drag && pointers.size === 0) clearHover();
      if (event.pointerType === "mouse" && pointers.size === 0) clearHover();
    });
    els.graphSvg.addEventListener("wheel", handleWheel, { passive: false });
    els.graphSvg.addEventListener("dblclick", (event) => {
      event.preventDefault();
      fitViewToFunctions();
    });
    els.graphSvg.addEventListener("keydown", handleGraphKeydown);
    els.graphSvg.addEventListener("blur", clearHover);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") clearHover();
    });

    if ("ResizeObserver" in window) {
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(resizeFrame);
        resizeFrame = requestAnimationFrame(resizeCanvas);
      });
      observer.observe(els.graphSvg);
    } else {
      window.addEventListener("resize", resizeCanvas);
    }
  }

  function buildPalette() {
    els.colorPalette.replaceChildren();

    PALETTE.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "color-button";
      button.dataset.color = item.color;
      button.style.setProperty("--color", item.color);
      button.title = item.name;
      button.setAttribute("aria-label", `Цвет: ${item.name}`);
      button.setAttribute("aria-pressed", "false");
      els.colorPalette.append(button);
    });
  }

  function syncLayerInputs() {
    els.showGrid.checked = layers.grid;
    els.showAxes.checked = layers.axes;
    els.showLabels.checked = layers.labels;
    els.showVertex.checked = layers.vertex;
    els.showRoots.checked = layers.roots;
    els.showSymmetry.checked = layers.symmetry;
  }

  function makeFunction(spec, index) {
    return {
      id: nextId++,
      a: spec.a,
      b: spec.b,
      c: spec.c,
      color: spec.color || PALETTE[index % PALETTE.length].color,
      lineStyle: spec.lineStyle || "solid",
      lineWidth: spec.lineWidth || 3,
      visible: spec.visible !== false,
      error: null,
    };
  }

  function resetAll() {
    functions = INITIAL_FUNCTIONS.map((spec, index) =>
      makeFunction(spec, index),
    );
    selectedId = functions[0] ? functions[0].id : null;
    view = { ...DEFAULT_VIEW };
    layers = { ...DEFAULT_LAYERS };
    hover = null;
    pointers.clear();
    drag = null;
    pinch = null;
    els.customX.value = "0";
    syncLayerInputs();
    renderFunctionList();
    renderSelected();
    renderStyle();
    updateGraphChrome();
    renderGraph();
    requestAnimationFrame(() => {
      resizeCanvas();
      fitViewToFunctions();
    });
  }

  function addFunction() {
    const wasEmpty = functions.length === 0;
    const fn = makeFunction(
      { a: 1, b: 0, c: 0, color: nextColor() },
      functions.length,
    );
    functions.push(fn);
    selectedId = fn.id;
    if (wasEmpty) view = { ...DEFAULT_VIEW };
    renderFunctionList();
    renderSelected();
    renderStyle();
    updateGraphChrome();
    renderGraph();

    requestAnimationFrame(() => {
      const card = els.functionList.querySelector(`[data-id="${fn.id}"]`);
      if (!card) return;
      card.scrollIntoView({ block: "nearest", behavior: "smooth" });
      const input = card.querySelector(".function-formula");
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });
  }

  function deleteFunction(id) {
    const index = functions.findIndex((item) => item.id === id);
    if (index === -1) return;
    functions.splice(index, 1);

    if (selectedId === id) {
      const next = functions[Math.min(index, functions.length - 1)];
      selectedId = next ? next.id : null;
    }

    renderFunctionList();
    renderSelected();
    renderStyle();
    updateGraphChrome();
    renderGraph();
  }

  function selectFunction(id) {
    if (!getFunction(id) || selectedId === id) return;
    selectedId = id;
    syncFunctionCards();
    renderSelected();
    renderStyle();
    updateGraphChrome();
    renderGraph();
  }

  function toggleVisibility(id) {
    const fn = getFunction(id);
    if (!fn) return;
    fn.visible = !fn.visible;
    syncFunctionCards();
    updateGraphChrome();
    renderGraph();
  }

  function setSelectedColor(color) {
    const fn = getSelected();
    if (!fn) return;
    fn.color = color;
    syncFunctionCards();
    syncStyleControls();
    updateGraphChrome();
    renderGraph();
  }

  function setSelectedLineStyle(style) {
    const fn = getSelected();
    if (!fn) return;
    fn.lineStyle = style;
    syncStyleControls();
    renderGraph();
  }

  function setSelectedLineWidth(width) {
    const fn = getSelected();
    if (!fn) return;
    fn.lineWidth = width;
    syncStyleControls();
    renderGraph();
  }

  function handleFormulaInput(input) {
    const card = input.closest(".function-card");
    const fn = getFunction(Number(card.dataset.id));
    if (!fn) return;

    try {
      const parsed = parseQuadratic(input.value);
      fn.a = parsed.a;
      fn.b = parsed.b;
      fn.c = parsed.c;
      fn.error = null;
      clearCardError(card, input);
      updateCardPrefix(input);
      renderSelected();
      renderStyle();
      updateGraphChrome();
      renderGraph();
    } catch (error) {
      fn.error = error.message;
      card.classList.add("is-invalid");
      input.setAttribute("aria-invalid", "true");
      const errorNode = card.querySelector(".card-error");
      if (errorNode) errorNode.textContent = error.message;
    }
  }

  function handleFormulaBlur(input) {
    const card = input.closest(".function-card");
    const fn = getFunction(Number(card.dataset.id));
    if (!fn) return;

    if (!fn.error) {
      try {
        const parsed = parseQuadratic(input.value);
        fn.a = parsed.a;
        fn.b = parsed.b;
        fn.c = parsed.c;
        input.value = formatExpression(fn);
        updateCardPrefix(input);
        renderSelected();
        renderStyle();
        updateGraphChrome();
        renderGraph();
      } catch (error) {
        fn.error = error.message;
        card.classList.add("is-invalid");
        input.setAttribute("aria-invalid", "true");
        const errorNode = card.querySelector(".card-error");
        if (errorNode) errorNode.textContent = error.message;
      }
    }
  }

  function clearCardError(card, input) {
    card.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
    const errorNode = card.querySelector(".card-error");
    if (errorNode) errorNode.textContent = "";
  }

  function updateCardPrefix(input) {
    const row = input.closest(".card-formula-row");
    if (!row) return;
    row.classList.toggle(
      "has-own-prefix",
      /^\s*(?:y|f\(x\)|g\(x\)|h\(x\))\s*=/i.test(input.value),
    );
  }

  function handleCoefficientInput(key) {
    const fn = getSelected();
    if (!fn) return;
    const values = readCoefficientInputs();
    if (!values) return;

    if (values.error) {
      markCoefficientInvalid(values.key, true);
      els.coefficientError.textContent = values.error;
      return;
    }

    markCoefficientInvalid(null, false);
    els.coefficientError.textContent = "";
    fn.a = values.a;
    fn.b = values.b;
    fn.c = values.c;
    fn.error = null;

    syncFunctionCards();
    renderSelected(key);
    renderStyle();
    updateGraphChrome();
    renderGraph();
  }

  function handleCoefficientBlur() {
    const fn = getSelected();
    if (!fn) return;

    const values = readCoefficientInputs();
    if (!values || values.error) {
      markCoefficientInvalid(null, false);
      els.coefficientError.textContent = "";
      syncCoefficientInputs();
      return;
    }

    fn.a = values.a;
    fn.b = values.b;
    fn.c = values.c;
    fn.error = null;
    markCoefficientInvalid(null, false);
    els.coefficientError.textContent = "";
    syncCoefficientInputs();
    syncFunctionCards();
    renderSelected();
    renderStyle();
    updateGraphChrome();
    renderGraph();
  }

  function readCoefficientInputs() {
    const result = {};

    for (const key of ["a", "b", "c"]) {
      const input = els[`coef${key.toUpperCase()}`];
      const raw = input.value.trim().replace(",", ".");

      if (!raw) {
        return { error: `Введите число для коэффициента ${key}.`, key };
      }

      const value = Number(raw);

      if (!Number.isFinite(value)) {
        return { error: `Коэффициент ${key} должен быть числом.`, key };
      }

      if (Math.abs(value) > LIMIT + 1e-10) {
        return {
          error: `Коэффициент ${key} должен быть от −${LIMIT} до ${LIMIT}.`,
          key,
        };
      }

      if (key === "a" && Math.abs(value) < 1e-10) {
        return {
          error: "a не может быть 0: это уже не квадратичная функция.",
          key,
        };
      }

      result[key] = round(value, 6);
    }

    return result;
  }

  function markCoefficientInvalid(key, invalid) {
    ["a", "b", "c"].forEach((item) => {
      const input = els[`coef${item.toUpperCase()}`];
      const shouldMark = invalid && item === key;
      input.classList.toggle("is-invalid", shouldMark);
      if (shouldMark) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    });
  }

  function syncCoefficientInputs(skipKey = null) {
    const fn = getSelected();
    if (!fn) return;

    ["a", "b", "c"].forEach((key) => {
      if (key === skipKey) return;
      const input = els[`coef${key.toUpperCase()}`];
      if (document.activeElement !== input) {
        input.value = inputNumber(fn[key]);
      }
    });
  }

  function renderFunctionList() {
    els.functionList.replaceChildren();

    if (functions.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-list";
      empty.textContent =
        "Пока нет парабол. Нажмите «Добавить», чтобы построить первую.";
      els.functionList.append(empty);
      return;
    }

    functions.forEach((fn, index) => {
      const card = document.createElement("article");
      card.className = "function-card";
      card.dataset.id = String(fn.id);
      card.style.setProperty("--fn-color", fn.color);

      if (fn.id === selectedId) card.classList.add("is-selected");
      if (!fn.visible) card.classList.add("is-hidden");
      if (fn.error) card.classList.add("is-invalid");

      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "card-swatch";
      swatch.setAttribute("aria-label", `Выбрать параболу ${index + 1}`);
      swatch.title = "Выбрать параболу";

      const main = document.createElement("div");
      main.className = "card-main";

      const row = document.createElement("div");
      row.className = "card-formula-row";

      const prefix = document.createElement("span");
      prefix.className = "card-prefix";
      prefix.setAttribute("aria-hidden", "true");
      prefix.textContent = "y =";

      const input = document.createElement("input");
      input.className = "function-formula";
      input.type = "text";
      input.value = formatExpression(fn);
      input.spellcheck = false;
      input.autocomplete = "off";
      input.setAttribute("aria-label", `Формула параболы ${index + 1}`);
      if (fn.error) input.setAttribute("aria-invalid", "true");

      row.append(prefix, input);
      updateCardPrefix(input);

      const error = document.createElement("p");
      error.className = "card-error";
      error.textContent = fn.error || "";

      main.append(row, error);

      const actions = document.createElement("div");
      actions.className = "card-actions";

      const visibility = document.createElement("button");
      visibility.type = "button";
      visibility.className = "icon-button visibility-toggle";
      visibility.setAttribute("aria-pressed", String(fn.visible));
      visibility.setAttribute(
        "aria-label",
        fn.visible ? "Скрыть параболу" : "Показать параболу",
      );
      visibility.title = fn.visible ? "Скрыть" : "Показать";
      visibility.innerHTML = `
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M2.6 10s2.7-4.4 7.4-4.4 7.4 4.4 7.4 4.4-2.7 4.4-7.4 4.4S2.6 10 2.6 10Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          <circle cx="10" cy="10" r="2.2" stroke="currentColor" stroke-width="1.5"/>
          <path class="eye-slash" d="M4.2 16.2 15.8 3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        </svg>`;

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-button is-danger delete-function";
      remove.setAttribute("aria-label", "Удалить параболу");
      remove.title = "Удалить";
      remove.innerHTML = `
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M4 6h12M8 6V4.2h4V6M6.2 6l.7 9.8h6.2L13.8 6M8.6 9v4.2M11.4 9v4.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>`;

      actions.append(visibility, remove);
      card.append(swatch, main, actions);
      els.functionList.append(card);
    });
  }

  function syncFunctionCards() {
    functions.forEach((fn, index) => {
      const card = els.functionList.querySelector(
        `.function-card[data-id="${fn.id}"]`,
      );
      if (!card) return;

      card.classList.toggle("is-selected", fn.id === selectedId);
      card.classList.toggle("is-hidden", !fn.visible);
      card.classList.toggle("is-invalid", Boolean(fn.error));
      card.style.setProperty("--fn-color", fn.color);

      const input = card.querySelector(".function-formula");
      if (input) {
        if (document.activeElement !== input)
          input.value = formatExpression(fn);
        input.setAttribute("aria-label", `Формула параболы ${index + 1}`);
        updateCardPrefix(input);
      }

      const error = card.querySelector(".card-error");
      if (error) error.textContent = fn.error || "";

      const visibility = card.querySelector(".visibility-toggle");
      if (visibility) {
        visibility.setAttribute("aria-pressed", String(fn.visible));
        visibility.setAttribute(
          "aria-label",
          fn.visible ? "Скрыть параболу" : "Показать параболу",
        );
        visibility.title = fn.visible ? "Скрыть" : "Показать";
      }
    });
  }

  function renderSelected(activeKey = null) {
    const fn = getSelected();

    if (!fn) {
      els.selectedSection.hidden = true;
      els.styleSection.hidden = true;
      els.selectedFormula.textContent = "—";
      els.selectedStatus.textContent = "";
      els.valuesBody.replaceChildren();
      return;
    }

    els.selectedSection.hidden = false;
    els.styleSection.hidden = false;
    const values = compute(fn);

    els.selectedStatus.textContent =
      values.branch === "up" ? "ветви вверх" : "ветви вниз";
    els.selectedStatus.classList.toggle("is-down", values.branch === "down");
    els.selectedFormula.textContent = formatEquation(fn);

    syncCoefficientInputs(activeKey);
    els.vertexValue.textContent = coordinate(values.vertexX, values.vertexY, 2);
    els.axisValue.textContent = `x = ${fmt(values.vertexX, 2)}`;
    els.discValue.textContent = fmt(values.discriminant, 3);
    els.yIntercept.textContent = coordinate(0, values.yIntercept, 2);

    if (values.roots.length === 2) {
      els.rootsValue.textContent = `x₁ = ${fmt(values.roots[0], 3)}; x₂ = ${fmt(values.roots[1], 3)}`;
    } else if (values.roots.length === 1) {
      els.rootsValue.textContent = `x = ${fmt(values.roots[0], 3)}`;
    } else {
      els.rootsValue.textContent = "нет действительных корней";
    }

    if (values.discriminant > 0) {
      els.rootsNote.textContent = `D = ${fmt(values.discriminant, 3)} > 0 — две точки пересечения с осью Ox.`;
    } else if (values.discriminant === 0) {
      els.rootsNote.textContent =
        "D = 0 — вершина касается оси Ox, корень один.";
    } else {
      els.rootsNote.textContent = `D = ${fmt(values.discriminant, 3)} < 0 — точек пересечения с осью Ox нет.`;
    }

    renderTable(values);
    updateCustomValue(values);
  }

  function renderTable(values) {
    const center = Math.round(values.vertexX);
    const xs = Array.from({ length: 7 }, (_, index) => center - 3 + index);
    els.tableRange.textContent = `x от ${fmt(xs[0], 0)} до ${fmt(xs[xs.length - 1], 0)}`;
    els.valuesBody.replaceChildren();

    xs.forEach((x) => {
      const y = values.a * x * x + values.b * x + values.c;
      const isVertex = Math.abs(x - values.vertexX) < 1e-7;
      const isRoot = values.roots.some((root) => Math.abs(x - root) < 1e-7);
      const isIntercept = Math.abs(x) < 1e-12;
      const labels = [];

      if (isVertex) labels.push("вершина");
      if (isRoot) labels.push("корень");
      if (isIntercept) labels.push("Oy");

      const row = document.createElement("tr");
      if (isVertex) row.classList.add("is-vertex");
      if (isRoot) row.classList.add("is-root");

      const xCell = document.createElement("th");
      xCell.scope = "row";
      xCell.textContent = fmt(x, 0);

      const yCell = document.createElement("td");
      yCell.textContent = fmt(y, 3);

      const tagCell = document.createElement("td");
      const tag = document.createElement("span");
      tag.className = "row-tag";
      tag.textContent = labels.length > 0 ? labels.join(" · ") : "—";
      if (labels.length === 0) tag.classList.add("is-empty");
      tagCell.append(tag);

      row.append(xCell, yCell, tagCell);
      els.valuesBody.append(row);
    });
  }

  function updateCustomValue(
    values = getSelected() ? compute(getSelected()) : null,
  ) {
    if (!values) {
      els.customY.textContent = "—";
      return;
    }

    const raw = els.customX.value.trim().replace(",", ".");
    const x = Number(raw);

    if (!raw || !Number.isFinite(x)) {
      els.customY.textContent = "—";
      return;
    }

    const y = values.a * x * x + values.b * x + values.c;
    els.customY.textContent = fmt(y, 3);
  }

  function renderStyle() {
    const fn = getSelected();

    if (!fn) {
      els.styleSection.hidden = true;
      return;
    }

    els.styleSection.hidden = false;
    els.styleFunctionLabel.textContent = formatEquation(fn);
    syncStyleControls();
  }

  function syncStyleControls() {
    const fn = getSelected();
    if (!fn) return;

    els.styleFunctionLabel.textContent = formatEquation(fn);

    [...els.colorPalette.querySelectorAll(".color-button")].forEach(
      (button) => {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.color === fn.color),
        );
      },
    );

    [...els.lineStyleGroup.querySelectorAll("button[data-style]")].forEach(
      (button) => {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.style === fn.lineStyle),
        );
      },
    );

    [...els.lineWidthGroup.querySelectorAll("button[data-width]")].forEach(
      (button) => {
        button.setAttribute(
          "aria-pressed",
          String(Number(button.dataset.width) === fn.lineWidth),
        );
      },
    );
  }

  function updateGraphChrome() {
    const fn = getSelected();
    const visibleCount = functions.filter((item) => item.visible).length;
    const countText = `${visibleCount} ${plural(visibleCount, "парабола", "параболы", "парабол")}`;

    els.graphSubtitle.textContent = `${countText}`;

    if (fn && fn.visible) {
      els.graphFormulaPill.hidden = false;
      els.graphFormulaPill.textContent = formatEquation(fn);
      els.graphFormulaPill.style.setProperty("--pill-color", fn.color);
    } else {
      els.graphFormulaPill.hidden = true;
    }

    const emptyTitle = els.emptyGraph.querySelector("b");
    const emptyText = els.emptyGraph.querySelector("span:last-child");

    if (functions.length === 0) {
      els.emptyGraph.hidden = false;
      if (emptyTitle) emptyTitle.textContent = "На полотне пока пусто";
      if (emptyText)
        emptyText.textContent = "Добавьте параболу в панели управления.";
    } else if (visibleCount === 0) {
      els.emptyGraph.hidden = false;
      if (emptyTitle) emptyTitle.textContent = "Все параболы скрыты";
      if (emptyText)
        emptyText.textContent = "Включите видимость в списке выражений.";
    } else {
      els.emptyGraph.hidden = true;
    }
  }

  function resizeCanvas() {
    const rect = els.graphSvg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));

    if (width === CANVAS.width && height === CANVAS.height) return;

    CANVAS.width = width;
    CANVAS.height = height;
    els.graphSvg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    els.plotClipRect.setAttribute("width", String(width));
    els.plotClipRect.setAttribute("height", String(height));
    renderGraph();
  }

  function getLayout() {
    const spanX = view.spanX;
    const spanY = spanX * (CANVAS.height / CANVAS.width);
    const xMin = view.cx - spanX / 2;
    const xMax = view.cx + spanX / 2;
    const yMin = view.cy - spanY / 2;
    const yMax = view.cy + spanY / 2;

    return {
      spanX,
      spanY,
      xMin,
      xMax,
      yMin,
      yMax,
      mapX: (x) => ((x - xMin) / spanX) * CANVAS.width,
      mapY: (y) => ((yMax - y) / spanY) * CANVAS.height,
      unmapX: (px) => xMin + (px / CANVAS.width) * spanX,
      unmapY: (py) => yMax - (py / CANVAS.height) * spanY,
    };
  }

  function fitViewToFunctions() {
    const visible = functions.filter((fn) => fn.visible);

    if (visible.length === 0) {
      resetView();
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const include = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    };

    visible.forEach((fn) => {
      const values = compute(fn);
      include(values.vertexX, values.vertexY);
      include(0, values.yIntercept);
      values.roots.forEach((root) => include(root, 0));

      [-1.6, 1.6].forEach((offset) => {
        const x = values.vertexX + offset;
        const y = values.a * x * x + values.b * x + values.c;
        include(x, y);
      });
    });

    if (![minX, maxX, minY, maxY].every(Number.isFinite)) {
      resetView();
      return;
    }

    const xRange = Math.max(maxX - minX, 0.5);
    const yRange = Math.max(maxY - minY, 0.5);
    const xPad = Math.max(xRange * 0.26, 1.2);
    const yPad = Math.max(yRange * 0.14, 1.2);
    const aspect = CANVAS.height / CANVAS.width;
    const spanX =
      Math.max(
        xRange + xPad * 2,
        (yRange + yPad * 2) / Math.max(aspect, 0.15),
      ) * 1.04;

    view = {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      spanX: clamp(spanX, 3, 2000),
    };

    renderGraph();
  }

  function resetView() {
    view = { ...DEFAULT_VIEW };
    renderGraph();
  }

  function renderGraph() {
    const layout = getLayout();
    clearHover();

    [
      els.gridLayer,
      els.axesLayer,
      els.functionLayer,
      els.symmetryLayer,
      els.pointLayer,
      els.labelsLayer,
    ].forEach((layer) => layer.replaceChildren());

    if (layers.grid) drawGrid(layout);
    if (layers.axes) drawAxes(layout);
    drawCurves(layout);
    if (layers.symmetry) drawSymmetry(layout);
    if (layers.vertex || layers.roots) drawPoints(layout);
    if (layers.labels) drawPointLabels(layout);
  }

  function niceStep(span, target = 10) {
    const rough = span / target;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const normalized = rough / magnitude;
    let factor = 10;

    if (normalized <= 1) factor = 1;
    else if (normalized <= 2) factor = 2;
    else if (normalized <= 5) factor = 5;

    return factor * magnitude;
  }

  function makeTicks(min, max, step) {
    const ticks = [];
    const first = Math.ceil(min / step - 1e-9);
    const last = Math.floor(max / step + 1e-9);

    for (let index = first; index <= last; index += 1) {
      ticks.push(round(index * step, 10));
      if (ticks.length > 260) break;
    }

    return ticks;
  }

  function tickDigits(step) {
    if (!Number.isFinite(step) || step <= 0) return 0;
    return clamp(Math.ceil(-Math.log10(step)) + 1, 0, 6);
  }

  function formatTick(value, step) {
    if (
      Math.abs(value) >= 1e6 ||
      (Math.abs(value) > 0 && Math.abs(value) < 1e-5)
    ) {
      return value.toExponential(1).replace(".", ",");
    }
    return fmt(value, tickDigits(step));
  }

  function drawGrid(layout) {
    const step = niceStep(layout.spanX, 10);
    const majorPixels = (step / layout.spanX) * CANVAS.width;
    const minorStep = step / 5;
    const minorPixels = majorPixels / 5;

    if (layers.grid && minorPixels >= 8) {
      makeTicks(layout.xMin, layout.xMax, minorStep).forEach((tick) => {
        const x = layout.mapX(tick);
        els.gridLayer.append(
          svgEl("line", {
            x1: x,
            y1: 0,
            x2: x,
            y2: CANVAS.height,
            class: "grid-line-minor",
          }),
        );
      });

      makeTicks(layout.yMin, layout.yMax, minorStep).forEach((tick) => {
        const y = layout.mapY(tick);
        els.gridLayer.append(
          svgEl("line", {
            x1: 0,
            y1: y,
            x2: CANVAS.width,
            y2: y,
            class: "grid-line-minor",
          }),
        );
      });
    }

    if (layers.grid) {
      makeTicks(layout.xMin, layout.xMax, step).forEach((tick) => {
        const x = layout.mapX(tick);
        els.gridLayer.append(
          svgEl("line", {
            x1: x,
            y1: 0,
            x2: x,
            y2: CANVAS.height,
            class: "grid-line",
          }),
        );
      });

      makeTicks(layout.yMin, layout.yMax, step).forEach((tick) => {
        const y = layout.mapY(tick);
        els.gridLayer.append(
          svgEl("line", {
            x1: 0,
            y1: y,
            x2: CANVAS.width,
            y2: y,
            class: "grid-line",
          }),
        );
      });
    }

    if (layers.labels) {
      makeTicks(layout.xMin, layout.xMax, step).forEach((tick) => {
        const x = layout.mapX(tick);
        let labelX = x;
        let anchor = "middle";
        if (x < 16) {
          labelX = 6;
          anchor = "start";
        } else if (x > CANVAS.width - 16) {
          labelX = CANVAS.width - 6;
          anchor = "end";
        }

        els.labelsLayer.append(
          svgEl(
            "text",
            {
              x: labelX,
              y: CANVAS.height - 7,
              class: "tick-label",
              "text-anchor": anchor,
            },
            formatTick(tick, step),
          ),
        );
      });

      makeTicks(layout.yMin, layout.yMax, step).forEach((tick) => {
        const y = layout.mapY(tick);
        els.labelsLayer.append(
          svgEl(
            "text",
            {
              x: 7,
              y: y + 3.5,
              class: "tick-label",
              "text-anchor": "start",
            },
            formatTick(tick, step),
          ),
        );
      });
    }
  }

  function drawAxes(layout) {
    const zeroXVisible = layout.xMin <= 0 && layout.xMax >= 0;
    const zeroYVisible = layout.yMin <= 0 && layout.yMax >= 0;

    if (zeroYVisible) {
      const y = layout.mapY(0);
      els.axesLayer.append(
        svgEl("line", {
          x1: 0,
          y1: y,
          x2: CANVAS.width,
          y2: y,
          class: "axis-line",
        }),
      );
    }

    if (zeroXVisible) {
      const x = layout.mapX(0);
      els.axesLayer.append(
        svgEl("line", {
          x1: x,
          y1: 0,
          x2: x,
          y2: CANVAS.height,
          class: "axis-line",
        }),
      );
    }

    if (layers.labels) {
      const xLabelY = zeroYVisible
        ? clamp(layout.mapY(0) - 9, 14, CANVAS.height - 24)
        : CANVAS.height - 12;

      els.labelsLayer.append(
        svgEl(
          "text",
          {
            x: CANVAS.width - 13,
            y: xLabelY,
            class: "axis-name",
            "text-anchor": "end",
          },
          "x",
        ),
      );

      const yLabelX = zeroXVisible
        ? clamp(layout.mapX(0) + 8, 9, CANVAS.width - 18)
        : 10;
      els.labelsLayer.append(
        svgEl(
          "text",
          {
            x: yLabelX,
            y: 17,
            class: "axis-name",
          },
          "y",
        ),
      );
    }
  }

  function curveDashArray(style) {
    if (style === "dashed") return "9 7";
    if (style === "dotted") return "1 7";
    return null;
  }

  function drawCurves(layout) {
    const sampleCount = clamp(Math.round(CANVAS.width / 2), 220, 820);

    functions.forEach((fn) => {
      if (!fn.visible) return;

      const parts = [];
      for (let index = 0; index <= sampleCount; index += 1) {
        const x = layout.xMin + (index / sampleCount) * layout.spanX;
        const y = fn.a * x * x + fn.b * x + fn.c;
        if (!Number.isFinite(y)) continue;
        const px = layout.mapX(x);
        const py = layout.mapY(y);
        parts.push(
          `${index === 0 ? "M" : "L"} ${px.toFixed(2)} ${py.toFixed(2)}`,
        );
      }

      if (parts.length < 2) return;

      const attributes = {
        d: parts.join(" "),
        class: "parabola-curve",
        stroke: fn.color,
        "stroke-width": fn.lineWidth,
        "data-function-id": fn.id,
      };

      const dash = curveDashArray(fn.lineStyle);
      if (dash) attributes["stroke-dasharray"] = dash;

      els.functionLayer.append(svgEl("path", attributes));
    });
  }

  function drawSymmetry(layout) {
    const fn = getSelected();
    if (!fn || !fn.visible) return;

    const values = compute(fn);
    const x = layout.mapX(values.vertexX);
    if (x < -1 || x > CANVAS.width + 1) return;

    els.symmetryLayer.append(
      svgEl("line", {
        x1: x,
        y1: 0,
        x2: x,
        y2: CANVAS.height,
        class: "symmetry-line",
        stroke: fn.color,
      }),
    );

    if (!layers.labels) return;

    const alignRight = x > CANVAS.width - 120;
    const hintVisible = window.innerWidth > 1280;
    const underHint = hintVisible && x > CANVAS.width - 360;
    els.symmetryLayer.append(
      svgEl(
        "text",
        {
          x: clamp(x + (alignRight ? -7 : 7), 8, CANVAS.width - 8),
          y: underHint ? CANVAS.height - 28 : 17,
          class: "symmetry-label",
          fill: fn.color,
          "text-anchor": alignRight ? "end" : "start",
        },
        `x = ${fmt(values.vertexX, 2)}`,
      ),
    );
  }

  function drawPoint(x, y, color, radius, coreRadius) {
    const group = svgEl("g", { class: "graph-point" });
    group.append(
      svgEl("circle", {
        cx: x,
        cy: y,
        r: radius,
        class: "point-halo",
        stroke: color,
      }),
    );
    group.append(
      svgEl("circle", {
        cx: x,
        cy: y,
        r: coreRadius,
        class: "point-core",
        fill: color,
      }),
    );
    els.pointLayer.append(group);
  }

  function drawPoints(layout) {
    const margin = 24;

    functions.forEach((fn) => {
      if (!fn.visible) return;

      const values = compute(fn);
      const selected = fn.id === selectedId;

      if (layers.vertex) {
        const px = layout.mapX(values.vertexX);
        const py = layout.mapY(values.vertexY);
        if (
          px >= -margin &&
          px <= CANVAS.width + margin &&
          py >= -margin &&
          py <= CANVAS.height + margin
        ) {
          drawPoint(
            px,
            py,
            fn.color,
            selected ? 6.4 : 5.6,
            selected ? 2.8 : 2.4,
          );
        }
      }

      if (layers.roots) {
        values.roots.forEach((root) => {
          if (layers.vertex && Math.abs(root - values.vertexX) < 1e-9) return;
          const px = layout.mapX(root);
          const py = layout.mapY(0);
          if (
            px >= -margin &&
            px <= CANVAS.width + margin &&
            py >= -margin &&
            py <= CANVAS.height + margin
          ) {
            drawPoint(
              px,
              py,
              fn.color,
              selected ? 5.2 : 4.6,
              selected ? 2.3 : 2,
            );
          }
        });
      }
    });
  }

  function drawPointLabels(layout) {
    const fn = getSelected();
    if (!fn || !fn.visible) return;

    const values = compute(fn);
    const vertexX = layout.mapX(values.vertexX);
    const vertexY = layout.mapY(values.vertexY);
    const margin = 40;

    if (
      layers.vertex &&
      vertexX >= -margin &&
      vertexX <= CANVAS.width + margin &&
      vertexY >= -margin &&
      vertexY <= CANVAS.height + margin
    ) {
      const alignRight = vertexX > CANVAS.width - 180;
      const labelX = clamp(
        vertexX + (alignRight ? -13 : 13),
        10,
        CANVAS.width - 10,
      );
      const labelY = vertexY < 42 ? vertexY + 23 : vertexY - 13;
      els.labelsLayer.append(
        svgEl(
          "text",
          {
            x: labelX,
            y: clamp(labelY, 14, CANVAS.height - 8),
            class: "point-label",
            fill: fn.color,
            "text-anchor": alignRight ? "end" : "start",
          },
          `Вершина ${coordinate(values.vertexX, values.vertexY, 2)}`,
        ),
      );
    }

    if (!layers.roots || values.roots.length === 0) return;

    const axisY = layout.mapY(0);
    const rootPixels = values.roots.map((root) => ({
      root,
      x: layout.mapX(root),
    }));
    const closeRoots =
      rootPixels.length === 2 &&
      Math.abs(rootPixels[1].x - rootPixels[0].x) < 96;

    rootPixels.forEach(({ root, x }, index) => {
      if (x < -margin || x > CANVAS.width + margin) return;
      if (layers.vertex && Math.abs(root - values.vertexX) < 1e-9) return;

      let labelY = axisY - 12;
      if (axisY < 34) labelY = axisY + 22;
      if (closeRoots) labelY = index === 0 ? axisY - 13 : axisY + 22;

      const label =
        values.roots.length === 1
          ? `x = ${fmt(root, 2)}`
          : `x${index === 0 ? "₁" : "₂"} = ${fmt(root, 2)}`;

      els.labelsLayer.append(
        svgEl(
          "text",
          {
            x: clamp(x, 34, CANVAS.width - 34),
            y: clamp(labelY, 13, CANVAS.height - 8),
            class: "point-label",
            fill: fn.color,
            "text-anchor": "middle",
          },
          label,
        ),
      );
    });
  }

  function svgEl(tag, attributes = {}, text = "") {
    const element = document.createElementNS(SVG_NS, tag);
    Object.entries(attributes).forEach(([name, value]) => {
      if (value !== undefined && value !== null)
        element.setAttribute(name, String(value));
    });
    if (text) element.textContent = text;
    return element;
  }

  function scheduleGraphRender() {
    if (graphRenderFrame) return;
    graphRenderFrame = requestAnimationFrame(() => {
      graphRenderFrame = 0;
      renderGraph();
    });
  }

  function zoomFromCenter(factor) {
    const rect = els.graphSvg.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = els.graphSvg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = ((clientX - rect.left) / rect.width) * CANVAS.width;
    const py = ((clientY - rect.top) / rect.height) * CANVAS.height;
    const layout = getLayout();
    const worldX = layout.unmapX(px);
    const worldY = layout.unmapY(py);
    const newSpan = clamp(view.spanX * factor, MIN_SPAN, MAX_SPAN);

    if (Math.abs(newSpan - view.spanX) < 1e-9) return;

    const newSpanY = newSpan * (CANVAS.height / CANVAS.width);
    view.spanX = newSpan;
    view.cx = worldX + newSpan * (0.5 - px / CANVAS.width);
    view.cy = worldY + newSpanY * (py / CANVAS.height - 0.5);
    renderGraph();
  }

  function handleWheel(event) {
    event.preventDefault();
    const factor = clamp(Math.exp(event.deltaY * 0.0015), 0.45, 2.2);
    zoomAt(event.clientX, event.clientY, factor);
  }

  function handlePointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    els.graphSvg.focus({ preventScroll: true });
    try {
      els.graphSvg.setPointerCapture(event.pointerId);
    } catch {}
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    clearHover();

    if (pointers.size === 1) {
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startCx: view.cx,
        startCy: view.cy,
        startSpanX: view.spanX,
        moved: false,
      };
      pinch = null;
      els.graphSvg.classList.add("is-dragging");
    } else if (pointers.size === 2) {
      const [first, second] = [...pointers.values()];
      const rect = els.graphSvg.getBoundingClientRect();
      const midX = (first.x + second.x) / 2;
      const midY = (first.y + second.y) / 2;
      const px = ((midX - rect.left) / rect.width) * CANVAS.width;
      const py = ((midY - rect.top) / rect.height) * CANVAS.height;
      const layout = getLayout();

      pinch = {
        distance: Math.hypot(first.x - second.x, first.y - second.y),
        spanX: view.spanX,
        worldX: layout.unmapX(px),
        worldY: layout.unmapY(py),
      };
      drag = null;
      els.graphSvg.classList.remove("is-dragging");
    }
  }

  function handlePointerMove(event) {
    if (pointers.has(event.pointerId)) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }

    if (pinch && pointers.size >= 2) {
      const [first, second] = [...pointers.values()];
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      if (distance < 1 || pinch.distance < 1) return;

      const rect = els.graphSvg.getBoundingClientRect();
      const midX = (first.x + second.x) / 2;
      const midY = (first.y + second.y) / 2;
      const px = ((midX - rect.left) / rect.width) * CANVAS.width;
      const py = ((midY - rect.top) / rect.height) * CANVAS.height;
      const newSpan = clamp(
        pinch.spanX * (pinch.distance / distance),
        MIN_SPAN,
        MAX_SPAN,
      );
      const newSpanY = newSpan * (CANVAS.height / CANVAS.width);

      view.spanX = newSpan;
      view.cx = pinch.worldX + newSpan * (0.5 - px / CANVAS.width);
      view.cy = pinch.worldY + newSpanY * (py / CANVAS.height - 0.5);
      scheduleGraphRender();
      return;
    }

    if (drag && pointers.size === 1) {
      if (event.pointerId !== drag.pointerId) return;

      const rect = els.graphSvg.getBoundingClientRect();
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;

      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;

      const spanY = drag.startSpanX * (CANVAS.height / CANVAS.width);
      view.cx = drag.startCx - (dx / rect.width) * drag.startSpanX;
      view.cy = drag.startCy + (dy / rect.height) * spanY;
      scheduleGraphRender();
      return;
    }

    if (pointers.size === 0) showHover(event.clientX, event.clientY);
  }

  function handlePointerUp(event) {
    pointers.delete(event.pointerId);

    if (pointers.size === 1) {
      const [remainingId, point] = [...pointers.entries()][0];
      drag = {
        pointerId: remainingId,
        startX: point.x,
        startY: point.y,
        startCx: view.cx,
        startCy: view.cy,
        startSpanX: view.spanX,
        moved: true,
      };
      pinch = null;
      els.graphSvg.classList.add("is-dragging");
    } else if (pointers.size === 0) {
      drag = null;
      pinch = null;
      els.graphSvg.classList.remove("is-dragging");
      if (event.pointerType !== "mouse") clearHover();
    }

    if (els.graphSvg.hasPointerCapture(event.pointerId)) {
      try {
        els.graphSvg.releasePointerCapture(event.pointerId);
      } catch {}
    }
  }

  function handleGraphKeydown(event) {
    const spanY = view.spanX * (CANVAS.height / CANVAS.width);
    const stepX = view.spanX * 0.08;
    const stepY = spanY * 0.08;
    let handled = true;

    if (event.key === "ArrowLeft") {
      view.cx -= stepX;
    } else if (event.key === "ArrowRight") {
      view.cx += stepX;
    } else if (event.key === "ArrowUp") {
      view.cy += stepY;
    } else if (event.key === "ArrowDown") {
      view.cy -= stepY;
    } else if (event.key === "+" || event.key === "=") {
      zoomFromCenter(0.8);
      handled = false;
    } else if (event.key === "-" || event.key === "_") {
      zoomFromCenter(1.25);
      handled = false;
    } else if (event.key === "0") {
      resetView();
      handled = false;
    } else if (event.key.toLowerCase() === "f") {
      fitViewToFunctions();
      handled = false;
    } else if (event.key === "Escape") {
      clearHover();
      handled = false;
    } else {
      handled = false;
    }

    if (handled) {
      event.preventDefault();
      clearHover();
      renderGraph();
    }
  }

  function clearHover() {
    if (els.hoverLayer) els.hoverLayer.replaceChildren();
    if (els.coordReadout) els.coordReadout.classList.remove("is-visible");
    hover = null;
  }

  function showHover(clientX, clientY) {
    const rect = els.graphSvg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = ((clientX - rect.left) / rect.width) * CANVAS.width;
    const py = ((clientY - rect.top) / rect.height) * CANVAS.height;

    if (px < 0 || px > CANVAS.width || py < 0 || py > CANVAS.height) {
      clearHover();
      return;
    }

    const layout = getLayout();
    const x = layout.unmapX(px);
    const visible = functions.filter((fn) => fn.visible);
    if (visible.length === 0) {
      clearHover();
      return;
    }

    const selected = getSelected();
    const hoverFn = selected && selected.visible ? selected : visible[0];
    const y = hoverFn.a * x * x + hoverFn.b * x + hoverFn.c;
    const group = els.hoverLayer;
    group.replaceChildren();

    group.append(
      svgEl("line", {
        x1: px,
        y1: 0,
        x2: px,
        y2: CANVAS.height,
        class: "hover-line",
      }),
    );

    visible.forEach((fn) => {
      const fnY = fn.a * x * x + fn.b * x + fn.c;
      if (fnY < layout.yMin || fnY > layout.yMax) return;
      const fnPy = layout.mapY(fnY);
      group.append(
        svgEl("circle", {
          cx: px,
          cy: fnPy,
          r: 5.4,
          class: "hover-dot-halo",
          stroke: fn.color,
        }),
      );
      group.append(
        svgEl("circle", {
          cx: px,
          cy: fnPy,
          r: 2.2,
          class: "hover-dot",
          fill: fn.color,
        }),
      );
    });

    const label = `x = ${fmt(x, 2)} · y = ${fmt(y, 2)}`;
    const text = svgEl(
      "text",
      {
        x: 0,
        y: 0,
        class: "hover-tooltip-text",
      },
      label,
    );
    group.append(text);

    const width = text.getComputedTextLength() + 18;
    const height = 22;
    let left = px + 12;
    if (left + width > CANVAS.width - 4) left = px - width - 12;
    left = clamp(left, 4, CANVAS.width - width - 4);

    let top = py - height - 11;
    if (top < 4) top = py + 12;
    top = clamp(top, 4, CANVAS.height - height - 4);

    text.setAttribute("x", String(left + 9));
    text.setAttribute("y", String(top + 15));

    const background = svgEl("rect", {
      x: left,
      y: top,
      width,
      height,
      rx: 7,
      class: "hover-tooltip-bg",
    });
    group.insertBefore(background, text);

    const readoutValue = els.coordReadout.querySelector("b");
    if (readoutValue) {
      readoutValue.textContent = `x = ${fmt(x, 2)} · y = ${fmt(y, 2)}`;
    }
    els.coordReadout.classList.add("is-visible");
    hover = { x, y };
  }

  cacheElements();
  bindEvents();
  buildPalette();
  syncLayerInputs();
  resetAll();
})();
