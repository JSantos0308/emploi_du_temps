(function () {
  'use strict';

  const CONFIG = {
    startDateS1: new Date(2026, 8, 14),
    weeks: 14, // semaines affichées au départ : la liste s'allonge automatiquement
    hours: ["08:00","09:00","10:00","11:00","12:00","13:00","14:00","15:00","16:00","17:00","18:00","19:00","20:00","21:00","22:00","23:00"],
    defaultCatalog: [],
    defaultLocations: [],
    defaultTypes: []
  };

  const DAYS = ["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"];
  const H = CONFIG.hours.length;
  const MAX_WEEKS = 1000; // garde-fou technique (~19 ans), modifiable
  const LS = {
    courses:'timetable_courses_v3', catalog:'timetable_catalog_v3', locations:'timetable_locations_v3',
    strokes:'timetable_strokes_v3', types:'timetable_types_v3', typeColors:'timetable_typecolors_v3'
  };

  const $ = (id) => document.getElementById(id);
  const weekKey = (n) => 'S' + n;
  const weekNum = (k) => parseInt(String(k).slice(1), 10);
  let idc = 0; const uid = () => 'c' + (++idc) + '_' + Date.now().toString(36);

  let toastTimer = null;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  function readJSON(key, fallback) {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : fallback; }
    catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { toast("Stockage local plein ou bloqué."); return false; }
  }

  let courses = {};
  let totalWeeks = CONFIG.weeks; // nombre de semaines actuellement construites
  let rangeFilter = null;        // { start, end } (end = null → sans limite)
  let strokes = [];
  let catalog = readJSON(LS.catalog, CONFIG.defaultCatalog);
  let locations = readJSON(LS.locations, CONFIG.defaultLocations);
  let typesListArray = readJSON(LS.types, CONFIG.defaultTypes);
  let typeColors = readJSON(LS.typeColors, {}); // { 'Examen': '#dc3545', ... }

  let filter = { course: '', type: '' };
  let hovered = null;
  let suppressClickUntil = 0; // évite d'ouvrir la fenêtre juste après un étirement
  let dragged = null;
  let modalCtx = { editing: null };
  let currentVisibleWeek = 'S1';
  let viewOnly = false;
  const slotMap = {}, blocks = {}, headerRows = {};

  function normalizeItem(it) {
    const day = parseInt(it.day, 10), hour = parseInt(it.hour, 10), dur = parseInt(it.duration, 10) || 2;
    if (!(day >= 0 && day < 7 && hour >= 0 && hour < H)) return null;
    const title = String(it.title || '').trim().slice(0, 120);
    if (!title) return null;
    return {
      id: uid(), day, hour, duration: Math.min(Math.max(dur, 1), H - hour),
      title, subtitle: String(it.subtitle || '').slice(0, 120),
      type: String(it.type || '').trim().slice(0, 40),
      loc: String(it.loc || '').slice(0, 80)
    };
  }
  function normalizeCourses(raw) {
    const out = {};
    if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach((k) => {
        if (!/^S\d+$/.test(k)) return;
        const n = weekNum(k); if (n < 1 || n > MAX_WEEKS) return;
        out[k] = [];
        const arr = Array.isArray(raw[k]) ? raw[k] : [];
        arr.forEach((it) => { const m = it && typeof it === 'object' ? normalizeItem(it) : null; if (m) out[k].push(m); });
      });
    }
    for (let w = 1; w <= totalWeeks; w++) { const k = weekKey(w); if (!out[k]) out[k] = []; }
    return out;
  }
  function highestWeekWithData() {
    let m = 0;
    Object.keys(courses).forEach((k) => { if (courses[k].length) m = Math.max(m, weekNum(k)); });
    strokes.forEach((st) => { m = Math.max(m, weekNum(st.w)); });
    return m;
  }
  function normalizeStrokes(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter((s) => {
      if (!s || !/^S\d+$/.test(s.w)) return false;
      const n = weekNum(s.w); if (n < 1 || n > MAX_WEEKS) return false;
      if (s.kind !== 'pen' && s.kind !== 'highlight') return false;
      if (!Array.isArray(s.pts) || s.pts.length < 2) return false;
      return s.pts.every((p) => Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1]));
    }).map((s) => ({ w: s.w, kind: s.kind, color: /^#[0-9a-fA-F]{3,8}$/.test(s.color) ? s.color : '#dc3545', pts: s.pts }));
  }
  function normalizeCatalog(raw) {
    if (!Array.isArray(raw)) return [];
    const out = raw.filter((c) => c && typeof c.name === 'string' && c.name.trim()).map((c) => ({
      name: c.name.trim().slice(0, 120),
      subtitle: String(c.subtitle || '').slice(0, 120)
    }));
    return out;
  }
  function normalizeTypes(raw) {
    if (!Array.isArray(raw)) return [];
    const out = raw.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 50)).slice(0, 100);
    return out;
  }
  function normalizeTypeColors(raw, allowedNames) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.keys(raw).forEach((k) => {
      const name = k.trim().slice(0, 50);
      if (!name || /^__.*__$/.test(name)) return;
      if (allowedNames && !allowedNames.includes(name)) return;
      if (typeof raw[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw[k])) out[name] = raw[k].toLowerCase();
    });
    return out;
  }
  function normalizeLocations(raw) {
    if (!Array.isArray(raw)) return [];
    const out = raw.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 80)).slice(0, 300);
    return out;
  }

  function serializeAll() {
    const out = {};
    Object.keys(courses).forEach((k) => { if (!courses[k].length) return; out[k] = courses[k].map((c) => ({ day:c.day, hour:c.hour, duration:c.duration, title:c.title, subtitle:c.subtitle, type:c.type, loc:c.loc })); });
    return { courses: out, strokes, catalog, locations, types: typesListArray, typeColors };
  }
  function saveLocalAll() {
    const s = serializeAll();
    writeJSON(LS.courses, s.courses);
    writeJSON(LS.strokes, s.strokes);
    writeJSON(LS.catalog, s.catalog);
    writeJSON(LS.locations, s.locations);
    writeJSON(LS.types, s.types);
    writeJSON(LS.typeColors, s.typeColors);
  }

  let history = []; let historyIndex = -1; let restoring = false;

  function snapshot() { return JSON.stringify(serializeAll()); }
  function pushHistory() {
    if (restoring) return;
    const s = snapshot();
    if (history[historyIndex] === s) return;
    history = history.slice(0, historyIndex + 1);
    history.push(s);
    if (history.length > 100) history.shift();
    historyIndex = history.length - 1;
    updateHistoryButtons();
  }
  function applySnapshot(s) {
    const data = JSON.parse(s);
    courses = normalizeCourses(data.courses);
    strokes = normalizeStrokes(data.strokes);
    catalog = normalizeCatalog(data.catalog);
    locations = normalizeLocations(data.locations);
    typesListArray = normalizeTypes(data.types);
    typeColors = normalizeTypeColors(data.typeColors);
    restoring = true;
    renderCards(); updateLocationsDatalist(); updateCoursesDatalist(); updateTypesDatalist(); refreshFilterOptions(); redraw();
    restoring = false;
    saveLocalAll(); scheduleCloudSave();
  }
  function undo() { if (historyIndex > 0) { historyIndex--; applySnapshot(history[historyIndex]); updateHistoryButtons(); } }
  function redo() { if (historyIndex < history.length - 1) { historyIndex++; applySnapshot(history[historyIndex]); updateHistoryButtons(); } }
  function updateHistoryButtons() {
    $('btnUndo').disabled = historyIndex <= 0;
    $('btnRedo').disabled = historyIndex >= history.length - 1;
  }

  function placementError(week, day, hour, duration, ignoreId) {
    if (hour + duration > H) return "Ce cours dépasse la fin de la grille.";
    const clash = (courses[week] || []).find((c) => c.id !== ignoreId && c.day === day && hour < c.hour + c.duration && c.hour < hour + duration);
    if (clash) return "Ce créneau chevauche « " + clash.title + " » (" + DAYS[day] + ", " + CONFIG.hours[clash.hour] + ").";
    return '';
  }
  function findItem(week, id) { return (courses[week] || []).find((c) => c.id === id) || null; }
  function findItemAt(week, day, hour) { return (courses[week] || []).find((c) => c.day === day && c.hour === hour) || null; }
  function isSlotCovered(week, day, hour) {
    return (courses[week] || []).some((c) => c.day === day && hour >= c.hour && hour < c.hour + c.duration);
  }
  function removeItem(week, id) { courses[week] = (courses[week] || []).filter((c) => c.id !== id); }
  function moveItem(fromWeek, id, toWeek, day, hour) {
    const item = findItem(fromWeek, id); if (!item) return;
    if (fromWeek === toWeek && item.day === day && item.hour === hour) return;
    const err = placementError(toWeek, day, hour, item.duration, item.id);
    if (err) { toast(err); return; }
    removeItem(fromWeek, id); item.day = day; item.hour = hour; courses[toWeek].push(item);
    saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards();
  }

  const weeksWrapper = $('weeksWrapper'), container = $('scrollContainer');

  function updateRowHeight() {
    const headerH = 22;
    const available = container.clientHeight - headerH;
    const rh = Math.max(30, Math.floor(available / H));
    document.documentElement.style.setProperty('--row-height', rh + 'px');
  }

  function updateToolbarCompact() {
    const controlsBox = document.querySelector('.controls-box');
    if (!controlsBox) return;
    controlsBox.classList.remove('toolbar-compact');
    if (controlsBox.scrollWidth > controlsBox.clientWidth || window.innerWidth <= 768) {
      controlsBox.classList.add('toolbar-compact');
    }
  }

  function fmtShort(d) { return String(d.getDate()).padStart(2,'0') + '/' + String(d.getMonth()+1).padStart(2,'0'); }
  function mondayOf(n) { const d = new Date(CONFIG.startDateS1); d.setDate(d.getDate() + (n-1)*7); return d; }
  
  function updateRangeDisplay(startWk, endWk) {
    const startMon = mondayOf(weekNum(startWk));
    const endMon = mondayOf(weekNum(endWk));
    const endSun = new Date(endMon); endSun.setDate(endSun.getDate() + 6);
    $('startDateText').textContent = fmtShort(startMon) + '/' + startMon.getFullYear();
    $('endDateText').textContent = fmtShort(endSun) + '/' + endSun.getFullYear();
  }

  function buildWeek(w) {
    const now = new Date();
    const todayDateOnly = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const wk = weekKey(w), mon = mondayOf(w), sun = new Date(mon); sun.setDate(sun.getDate()+6);

    const block = document.createElement('div'); block.className = 'week-block'; block.id = 'week-block-' + wk;
    blocks[w] = block;
    if (w > 1) block.appendChild(Object.assign(document.createElement('div'), { className:'week-divider' }));

    const headerRow = document.createElement('div'); headerRow.className = 'header-row';
    headerRows[w] = headerRow;
    const corner = document.createElement('div'); corner.className = 'header-cell'; corner.textContent = wk; headerRow.appendChild(corner);
    
    for (let d = 0; d < 7; d++) {
      const dayDate = new Date(mon); dayDate.setDate(mon.getDate() + d);
      const cell = document.createElement('div'); cell.className = 'header-cell';
      cell.textContent = DAYS[d] + ' ' + fmtShort(dayDate);
      
      const isToday = (dayDate.getTime() === todayDateOnly.getTime());
      if (isToday) cell.classList.add('today-col');
      headerRow.appendChild(cell);
    }
    block.appendChild(headerRow);

    const grid = document.createElement('div'); grid.className = 'timetable-body';
    grid.style.gridTemplateRows = 'repeat(' + H + ', var(--row-height))';
    CONFIG.hours.forEach((label, h) => {
      const timeCell = document.createElement('div'); timeCell.className = 'time-cell'; timeCell.textContent = label;
      grid.appendChild(timeCell);
      for (let day = 0; day < 7; day++) {
        const slot = document.createElement('div'); slot.className = 'slot';
        slotMap[wk + '-' + day + '-' + h] = slot;

        slot.addEventListener('mouseenter', () => {
          hovered = { week: wk, day, hour: h };
          if (!isSlotCovered(wk, day, h)) slot.classList.add('slot-hover');
        });
        slot.addEventListener('mouseleave', () => {
          if (hovered && hovered.week===wk && hovered.day===day && hovered.hour===h) hovered = null;
          slot.classList.remove('slot-hover');
        });
        slot.addEventListener('click', (e) => {
          if (viewOnly || drawMode !== 'none' || Date.now() < suppressClickUntil) return;
          if (e.target.closest('.course-card')) return;
          openModal(wk, day, h);
        });
        slot.addEventListener('dragover', (e) => { if (!dragged || viewOnly) return; e.preventDefault(); slot.classList.add('drag-over'); });
        slot.addEventListener('dragleave', () => slot.classList.remove('drag-over'));
        slot.addEventListener('drop', (e) => {
          e.preventDefault(); slot.classList.remove('drag-over');
          if (!dragged || viewOnly) return;
          const d = dragged; dragged = null; moveItem(d.week, d.id, wk, day, h);
        });
        grid.appendChild(slot);
      }
    });
    block.appendChild(grid);
    if (!courses[wk]) courses[wk] = [];
    weeksWrapper.appendChild(block);
    if (rangeFilter && (w < rangeFilter.start || (rangeFilter.end && w > rangeFilter.end))) block.style.display = 'none';
  }

  function refreshRangeDisplay() {
    const a = rangeFilter ? rangeFilter.start : 1;
    const b = rangeFilter && rangeFilter.end ? rangeFilter.end : totalWeeks;
    updateRangeDisplay(weekKey(a), weekKey(b));
  }

  function buildWeeks() {
    for (let w = 1; w <= totalWeeks; w++) buildWeek(w);
    refreshRangeDisplay();
  }

  // Construit les semaines manquantes jusqu'à la semaine n (illimité, dans la limite de MAX_WEEKS)
  function ensureWeeksUpTo(n) {
    n = Math.min(Math.floor(n), MAX_WEEKS);
    if (n <= totalWeeks) return false;
    for (let w = totalWeeks + 1; w <= n; w++) buildWeek(w);
    totalWeeks = n;
    refreshRangeDisplay();
    resizeCanvas();
    return true;
  }

  function getBaseType(typeStr) {
    const lower = (typeStr || '').toLowerCase().trim();
    if (!lower) return 'default';
    if (lower.includes('theorie') || lower.includes('théorie') || lower.includes('theo')) return 'theorie';
    if (lower.includes('exercice') || lower.includes('ex')) return 'exercices';
    if (lower.includes('labo') || lower.includes('pratique')) return 'labo';
    if (lower.includes('etude') || lower.includes('étude') || lower.includes('perso')) return 'etude';
    return 'default';
  }

  const DEFAULT_TYPE_COLORS = { theorie:'#8bb0e8', exercices:'#98d380', labo:'#c5fa79', etude:'#ff9999', default:'#e9ecef' };
  function getTypeColor(type) {
    const t = (type || '').trim().toLowerCase();
    if (!t) return null;
    const k = Object.keys(typeColors).find((n) => n.trim().toLowerCase() === t);
    return k ? typeColors[k] : null;
  }
  function isDarkColor(hex) {
    const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
    return (0.299*r + 0.587*g + 0.114*b) < 140;
  }

  function cardMatchesFilter(item) {
    if (filter.course && item.title !== filter.course) return false;
    if (filter.type && item.type !== filter.type) return false;
    return true;
  }

  // Étirer un cours verticalement (par pas d'une heure) pour changer sa durée
  function startResize(e, week, item, card) {
    if (viewOnly || drawMode !== 'none') return;
    e.preventDefault(); e.stopPropagation();
    const grip = e.currentTarget;
    try { grip.setPointerCapture(e.pointerId); } catch (_) {}
    const slot = slotMap[week + '-' + item.day + '-' + item.hour];
    const rowH = (slot && slot.offsetHeight) || 56;
    const startY = e.clientY, startDur = item.duration;
    let newDur = startDur;
    card.draggable = false;
    card.classList.add('resizing');

    const onMove = (ev) => {
      let d = startDur + Math.round((ev.clientY - startY) / rowH);
      d = Math.max(1, Math.min(d, H - item.hour));
      while (d > startDur && placementError(week, item.day, item.hour, d, item.id)) d--; // s'arrête au cours suivant
      if (d !== newDur) { newDur = d; card.style.height = 'calc(var(--row-height) * ' + d + ' - 2px)'; }
    };
    const finish = (commit) => {
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onUp);
      grip.removeEventListener('pointercancel', onCancel);
      suppressClickUntil = Date.now() + 300;
      card.classList.remove('resizing');
      if (commit && newDur !== startDur) {
        item.duration = newDur;
        saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards();
      } else {
        card.style.height = 'calc(var(--row-height) * ' + startDur + ' - 2px)';
        card.draggable = true;
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
  }

  function buildCard(week, item) {
    const card = document.createElement('div');
    const baseType = getBaseType(item.type);
    card.className = 'course-card ' + baseType + (cardMatchesFilter(item) ? '' : ' dimmed');
    card.style.height = 'calc(var(--row-height) * ' + item.duration + ' - 2px)';
    card.draggable = !viewOnly;
    const customColor = getTypeColor(item.type);
    const darkText = customColor && isDarkColor(customColor);
    if (customColor) { card.style.background = customColor; if (darkText) card.style.color = '#fff'; }

    const title = document.createElement('div'); 
    title.className = 'header-title';
    title.textContent = item.title + (item.type ? ' - ' + item.type : '');
    card.appendChild(title);

    if (item.subtitle) { 
      const s = document.createElement('div'); 
      s.className = 'subtitle'; 
      s.textContent = item.subtitle; 
      if (darkText) s.style.color = 'inherit';
      card.appendChild(s); 
    }
    
    if (item.loc) { 
      const l = document.createElement('div'); 
      l.className = 'location'; 
      l.textContent = item.loc; 
      card.appendChild(l); 
    }

    if (!viewOnly) {
      const grip = document.createElement('div');
      grip.className = 'resize-handle';
      grip.title = 'Étirer pour changer la durée';
      grip.addEventListener('pointerdown', (e) => startResize(e, week, item, card));
      grip.addEventListener('click', (e) => e.stopPropagation());
      card.appendChild(grip);
    }

    card.addEventListener('click', (e) => { e.stopPropagation(); if (!viewOnly && drawMode === 'none' && Date.now() >= suppressClickUntil) openModal(week, item.day, item.hour); });
    card.addEventListener('dragstart', (e) => {
      if (viewOnly) { e.preventDefault(); return; }
      dragged = { week, id: item.id }; e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', item.id); } catch (_) {}
    });
    card.addEventListener('dragend', () => { dragged = null; document.querySelectorAll('.slot.drag-over').forEach((s) => s.classList.remove('drag-over')); });

    return card;
  }

  function renderCards() {
    document.querySelectorAll('.course-card').forEach((c) => c.remove());
    Object.values(slotMap).forEach((s) => { s.style.pointerEvents = ''; s.classList.remove('slot-hover', 'slot-covered', 'slot-no-inner-border'); });
    Object.keys(courses).forEach((wk) => courses[wk].forEach((item) => {
      const slot = slotMap[wk + '-' + item.day + '-' + item.hour];
      if (slot) slot.appendChild(buildCard(wk, item));
      for (let hh = item.hour; hh < item.hour + item.duration; hh++) {
        const s = slotMap[wk + '-' + item.day + '-' + hh];
        if (!s) continue;
        if (hh < item.hour + item.duration - 1) s.classList.add('slot-no-inner-border');
        if (hh > item.hour) { s.style.pointerEvents = 'none'; s.classList.add('slot-covered'); }
      }
    }));
  }

  function refreshFilterOptions() {
    const selectCourse = $('filterSelectCourse');
    selectCourse.innerHTML = '<option value="">Tous les cours</option>';
    catalog.map((c) => c.name).sort().forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name; opt.textContent = name;
      if (filter.course === name) opt.selected = true;
      selectCourse.appendChild(opt);
    });

    const selectType = $('filterSelectType');
    selectType.innerHTML = '<option value="">Toutes les modalités</option>';
    typesListArray.slice().sort().forEach((t) => {
      const opt = document.createElement('option');
      opt.value = t; opt.textContent = t;
      if (filter.type === t) opt.selected = true;
      selectType.appendChild(opt);
    });
  }

  $('btnFilter').addEventListener('click', () => { refreshFilterOptions(); $('filterPanel').classList.toggle('open'); });
  window.addEventListener('click', (e) => {
    if (!e.target.closest('#btnFilter') && !e.target.closest('#filterPanel')) {
      $('filterPanel').classList.remove('open');
    }
  });
  $('btnAccount').addEventListener('click', () => { $('accountPanel').classList.toggle('open'); });
  window.addEventListener('click', (e) => {
    if (!e.target.closest('#btnAccount') && !e.target.closest('#accountPanel')) {
      $('accountPanel').classList.remove('open');
    }
  });
  $('btnFilterApply').addEventListener('click', () => {
    filter.course = $('filterSelectCourse').value;
    filter.type = $('filterSelectType').value;
    renderCards();
    $('filterPanel').classList.remove('open');
  });
  $('btnFilterClear').addEventListener('click', () => {
    filter.course = ''; filter.type = '';
    refreshFilterOptions(); renderCards();
    $('filterPanel').classList.remove('open');
  });

  function isModalOpen() { return $('courseModal').style.display === 'flex' || $('shareModal').classList.contains('open') || $('configModal').style.display === 'flex' || $('pdfModal').style.display === 'flex'; }

  function fillCoursesDatalist() {
    const list = $('coursesDatalist'); list.innerHTML = '';
    catalog.forEach((c) => { const o = document.createElement('option'); o.value = c.name; list.appendChild(o); });
  }
  function updateCoursesDatalist() { fillCoursesDatalist(); }
  function updateLocationsDatalist() {
    const list = $('locationsList'); list.innerHTML = '';
    locations.forEach((loc) => { const o = document.createElement('option'); o.value = loc; list.appendChild(o); });
  }
  function updateTypesDatalist() {
    const list = $('typesList');
    if (!list) return;
    list.innerHTML = '';
    typesListArray.forEach((t) => {
      const o = document.createElement('option');
      o.value = t;
      list.appendChild(o);
    });
  }

  let catalogPanelOpen = false;
  function toggleCatalogPanel() {
    if (viewOnly) return;
    catalogPanelOpen = !catalogPanelOpen;
    const panel = $('catalogDropdownPanel');
    panel.classList.toggle('open', catalogPanelOpen);
    $('btnCatalogToggle').classList.toggle('btn-active', catalogPanelOpen);

    if (catalogPanelOpen) {
      $('panelCoursesTextarea').value = catalog.map((c) => c.subtitle ? c.name + ' | ' + c.subtitle : c.name).join('\n');
      $('panelTypesTextarea').value = typesListArray.join('\n');
      typeColorsDraft = Object.assign({}, typeColors);
      renderTypeColorRows();
      $('panelLocauxTextarea').value = locations.join('\n');
    }
  }

  // --- Couleur par modalité (onglet « Modalités » du catalogue) ---
  let typeColorsDraft = {};
  function renderTypeColorRows() {
    let box = $('typeColorRows');
    if (!box) {
      box = document.createElement('div');
      box.id = 'typeColorRows';
      box.style.cssText = 'margin-top:8px; max-height:150px; overflow-y:auto; border-top:1px solid #e0e0e0; padding-top:6px;';
      $('panelTypesTextarea').insertAdjacentElement('afterend', box);
    }
    box.innerHTML = '';
    const names = Array.from(new Set($('panelTypesTextarea').value.split('\n').map((l) => l.trim()).filter((l) => l)));
    if (!names.length) return;

    const title = document.createElement('div');
    title.textContent = 'Couleur de chaque modalité';
    title.style.cssText = 'font-weight:bold; margin-bottom:4px;';
    box.appendChild(title);

    names.forEach((name) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; gap:6px; margin-bottom:4px;';

      const label = document.createElement('span');
      label.textContent = name;
      label.style.cssText = 'flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';

      const picker = document.createElement('input');
      picker.type = 'color';
      picker.style.cssText = 'width:32px; height:22px; padding:0; border:1px solid #ccc; border-radius:3px; cursor:pointer; flex:none;';
      picker.value = typeColorsDraft[name] || DEFAULT_TYPE_COLORS[getBaseType(name)] || DEFAULT_TYPE_COLORS.default;

      const state = document.createElement('button');
      state.type = 'button';
      state.style.cssText = 'font-size:10px; border:none; background:none; color:#007bff; text-decoration:underline; cursor:pointer; padding:0; min-width:38px; text-align:left;';
      const refreshState = () => {
        const custom = !!typeColorsDraft[name];
        state.textContent = custom ? '↺ auto' : 'auto';
        state.style.color = custom ? '#007bff' : '#888';
        state.style.textDecoration = custom ? 'underline' : 'none';
        state.style.cursor = custom ? 'pointer' : 'default';
      };

      picker.addEventListener('input', () => { typeColorsDraft[name] = picker.value; refreshState(); });
      state.addEventListener('click', (e) => {
        e.stopPropagation(); // le bouton est retiré du DOM : évite de fermer le panneau
        if (!typeColorsDraft[name]) return;
        delete typeColorsDraft[name];
        renderTypeColorRows();
      });
      refreshState();

      row.appendChild(label); row.appendChild(picker); row.appendChild(state);
      box.appendChild(row);
    });
  }
  $('panelTypesTextarea').addEventListener('input', renderTypeColorRows);

  $('btnCatalogToggle').addEventListener('click', toggleCatalogPanel);

  window.addEventListener('click', (e) => {
    if (!e.target.closest('#btnCatalogToggle') && !e.target.closest('#catalogDropdownPanel')) {
      catalogPanelOpen = false;
      $('catalogDropdownPanel').classList.remove('open');
      $('btnCatalogToggle').classList.remove('btn-active');
    }
  });

  document.querySelectorAll('.catalog-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tabName = btn.getAttribute('data-tab');
      document.querySelectorAll('.catalog-tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('tabContentCourses').style.display = tabName === 'courses' ? 'block' : 'none';
      $('tabContentTypes').style.display = tabName === 'types' ? 'block' : 'none';
      $('tabContentLocaux').style.display = tabName === 'locaux' ? 'block' : 'none';
    });
  });

  $('btnSavePanelCourses').addEventListener('click', () => {
    const lines = $('panelCoursesTextarea').value.split('\n').map((l) => l.trim()).filter((l) => l);
    const parsed = lines.map((line) => {
      const parts = line.split('|').map((p) => p.trim());
      const name = parts[0] || '';
      const subtitle = parts.length > 1 ? parts.slice(1).join(' | ') : '';
      return { name, subtitle };
    }).filter((c) => c.name);

    catalog = normalizeCatalog(parsed);
    updateCoursesDatalist();
    saveLocalAll(); scheduleCloudSave(); pushHistory();
    toast("Catalogue de cours mis à jour.");
    catalogPanelOpen = false;
    $('catalogDropdownPanel').classList.remove('open');
    $('btnCatalogToggle').classList.remove('btn-active');
  });

  $('btnSavePanelTypes').addEventListener('click', () => {
    const lines = $('panelTypesTextarea').value.split('\n').map((l) => l.trim()).filter((l) => l);
    typesListArray = normalizeTypes(lines);
    typeColors = normalizeTypeColors(typeColorsDraft, typesListArray);
    updateTypesDatalist(); renderCards();
    saveLocalAll(); scheduleCloudSave(); pushHistory();
    toast("Liste des modalités mise à jour.");
    catalogPanelOpen = false;
    $('catalogDropdownPanel').classList.remove('open');
    $('btnCatalogToggle').classList.remove('btn-active');
  });

  $('btnSavePanelLocaux').addEventListener('click', () => {
    const lines = $('panelLocauxTextarea').value.split('\n').map((l) => l.trim()).filter((l) => l);
    locations = normalizeLocations(lines);
    updateLocationsDatalist();
    saveLocalAll(); scheduleCloudSave(); pushHistory();
    toast("Liste des locaux mise à jour.");
    catalogPanelOpen = false;
    $('catalogDropdownPanel').classList.remove('open');
    $('btnCatalogToggle').classList.remove('btn-active');
  });

  function openModal(week, day, hour) {
    if (viewOnly) return;
    const item = findItemAt(week, day, hour);
    modalCtx = { editing: item, week, day, hour };
    $('modalError').textContent = '';
    if (item) {
      $('courseSearch').value = item.title; 
      $('courseType').value = item.type || ''; 
      $('courseLocation').value = item.loc; 
      $('courseDuration').value = String(item.duration);
      $('btnModalCopy').style.display = 'inline-block'; $('btnModalPaste').style.display = 'none'; $('btnDeleteCourse').style.display = 'inline-block';
    } else {
      $('courseSearch').value = ''; 
      $('courseType').value = ''; 
      $('courseLocation').value = ''; 
      $('courseDuration').value = String(Math.min(2, H - hour));
      $('btnModalCopy').style.display = 'none'; $('btnModalPaste').style.display = copiedBuffer ? 'inline-block' : 'none';
      $('btnDeleteCourse').style.display = 'none';
    }
    updateLocationsDatalist(); fillCoursesDatalist(); updateTypesDatalist();
    $('courseModal').style.display = 'flex'; $('courseSearch').focus();
  }

  function closeModal() { $('courseModal').style.display = 'none'; }

  function saveCourse() {
    const title = $('courseSearch').value.trim();
    if (!title) { $('modalError').textContent = "Indiquez un nom de cours (ou utilisez « Supprimer »)."; return; }
    
    const week = modalCtx.week, day = modalCtx.day, hour = modalCtx.hour, editing = modalCtx.editing;
    const type = $('courseType').value.trim();
    const loc = $('courseLocation').value.trim();
    const duration = parseDurationInput($('courseDuration').value);
      if (!isFinite(duration) || duration < 1 || duration > 24) {
        $('modalError').textContent = "Indiquez une durée valide entre 1 et 24 heures.";
        return;
      }
    const catalogMatch = catalog.find((c) => c.name.toLowerCase() === title.toLowerCase());
    const subtitle = catalogMatch ? catalogMatch.subtitle : '';

    const err = placementError(week, day, hour, duration, editing ? editing.id : null);
    if (err) { $('modalError').textContent = err; return; }

    if (editing) {
      removeItem(week, editing.id);
      editing.title = title; editing.subtitle = subtitle; editing.type = type; editing.loc = loc; editing.duration = duration;
      courses[week].push(editing);
    } else {
      courses[week].push({ id: uid(), day, hour, duration, title, subtitle, type, loc });
    }
    saveLocation(loc);
    saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards(); refreshFilterOptions(); closeModal();
  }
  function parseDurationInput(val) {
    const num = parseInt(String(val || '').replace(/[^0-9]/g, ''), 10);
    if (!isFinite(num) || num < 1) return NaN;
    return Math.min(num, 24);
  }
  function deleteCourse() {
    const week = modalCtx.week, editing = modalCtx.editing;
    if (editing) { removeItem(week, editing.id); saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards(); refreshFilterOptions(); }
    closeModal();
  }
  let copiedBuffer = null;
  function copyCurrentCourseModal() {
    const it = modalCtx.editing;
    if (it) { copiedBuffer = { title: it.title, subtitle: it.subtitle, type: it.type, loc: it.loc, duration: it.duration }; toast('Cours copié.'); }
    closeModal();
  }
  function pasteCourseModal() {
    if (!copiedBuffer) return;
    const week = modalCtx.week, day = modalCtx.day, hour = modalCtx.hour;
    const err = placementError(week, day, hour, copiedBuffer.duration, null);
    if (err) { $('modalError').textContent = err; return; }
    courses[week].push({ id: uid(), day, hour, duration: copiedBuffer.duration, title: copiedBuffer.title, subtitle: copiedBuffer.subtitle, type: copiedBuffer.type, loc: copiedBuffer.loc });
    saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards(); refreshFilterOptions(); closeModal();
  }
  function saveLocation(loc) {
    if (!loc) return;
    if (!locations.includes(loc)) { locations.push(loc); saveLocalAll(); scheduleCloudSave(); }
  }

  $('btnSaveCourse').addEventListener('click', saveCourse);
  $('btnDeleteCourse').addEventListener('click', deleteCourse);
  $('btnModalCopy').addEventListener('click', copyCurrentCourseModal);
  $('btnModalPaste').addEventListener('click', pasteCourseModal);
  $('btnCancelCourse').addEventListener('click', closeModal);
  $('courseModal').addEventListener('click', (e) => { if (e.target === $('courseModal')) closeModal(); });
  $('courseModal').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
      e.preventDefault();
      saveCourse();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { 
      if (isModalOpen()) { 
        closeModal(); 
        $('shareModal').classList.remove('open'); 
        $('configModal').style.display = 'none'; 
        $('pdfModal').style.display = 'none';
      } 
      $('filterPanel').classList.remove('open'); 
      return; 
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      if (isModalOpen()) return;
      const t = e.target; if (t && t.closest && t.closest('input,textarea,select')) return;
      e.preventDefault(); undo(); return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
      if (isModalOpen()) return;
      const t = e.target; if (t && t.closest && t.closest('input,textarea,select')) return;
      e.preventDefault(); redo(); return;
    }

    if (!(e.ctrlKey || e.metaKey)) return;
    if (isModalOpen() || drawMode !== 'none' || viewOnly) return;
    const t = e.target; if (t && t.closest && t.closest('input,textarea,select,[contenteditable="true"]')) return;
    if (!hovered) return;

    const key = e.key.toLowerCase();
    if (key === 'c') {
      if (String(window.getSelection && window.getSelection()).length > 0) return;
      const it = findItemAt(hovered.week, hovered.day, hovered.hour);
      if (it) { copiedBuffer = { title: it.title, subtitle: it.subtitle, type: it.type, loc: it.loc, duration: it.duration }; toast('Cours copié.'); }
    } else if (key === 'v' && copiedBuffer) {
      e.preventDefault();
      const err = placementError(hovered.week, hovered.day, hovered.hour, copiedBuffer.duration, null);
      if (err) { toast(err); return; }
      courses[hovered.week].push({ id: uid(), day: hovered.day, hour: hovered.hour, duration: copiedBuffer.duration, title: copiedBuffer.title, subtitle: copiedBuffer.subtitle, type: copiedBuffer.type, loc: copiedBuffer.loc });
      saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards(); refreshFilterOptions();
    }
  });

  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);

  const canvas = $('drawingCanvas'), ctx = canvas.getContext('2d');
  let cssW = 0, cssH = 0, drawMode = 'none', current = null, currentTop = 0, erasedSomething = false;
  const round4 = (n) => Math.round(n*10000)/10000, round1 = (n) => Math.round(n*10)/10;

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    cssW = container.clientWidth; cssH = weeksWrapper.offsetHeight;
    canvas.width = Math.round(cssW*dpr); canvas.height = Math.round(cssH*dpr);
    canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
    redraw();
  }
  function contentPts(s) {
    const n = weekNum(s.w); const top = blocks[n] ? blocks[n].offsetTop : 0;
    return s.pts.map((p) => [p[0]*cssW, p[1] + top]);
  }
  function drawStroke(s) {
    const pts = contentPts(s);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color || '#dc3545';
    ctx.globalAlpha = s.kind === 'highlight' ? 0.4 : 1;
    ctx.lineWidth = s.kind === 'highlight' ? 14 : 2.5;
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i=1;i<pts.length;i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke(); ctx.globalAlpha = 1;
  }
  function redraw() { ctx.clearRect(0,0,cssW,cssH); strokes.forEach(drawStroke); if (current && !current.eraser) drawStroke(current); }

  function setMode(mode) {
    if (viewOnly) return;
    const buttons = { pen: $('toolPen'), highlight: $('toolHighlighter'), eraser: $('toolEraser') };
    drawMode = drawMode === mode ? 'none' : mode;
    Object.keys(buttons).forEach((m) => buttons[m].classList.toggle('selected', drawMode === m));
    const active = drawMode !== 'none';
    $('btnPencil').classList.toggle('btn-active', active);
    $('drawingToolbar').classList.toggle('active', active);
    canvas.classList.toggle('active', active);
  }
  $('btnPencil').addEventListener('click', () => setMode(drawMode === 'none' ? 'pen' : 'none'));
  $('toolPen').addEventListener('click', () => setMode('pen'));
  $('toolHighlighter').addEventListener('click', () => setMode('highlight'));
  $('toolEraser').addEventListener('click', () => setMode('eraser'));
  $('btnClearCanvas').addEventListener('click', () => {
    const n = weekNum(currentVisibleWeek);
    const before = strokes.length;
    strokes = strokes.filter((s) => weekNum(s.w) !== n);
    if (strokes.length !== before) { saveLocalAll(); scheduleCloudSave(); pushHistory(); redraw(); }
  });

  function pointerPos(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function weekAtY(y) {
    for (let w = 1; w <= totalWeeks; w++) {
      const b = blocks[w];
      if (b && y >= b.offsetTop && y < b.offsetTop + b.offsetHeight) return { key: weekKey(w), top: b.offsetTop };
    }
    return null;
  }
  function distToSeg(px,py,ax,ay,bx,by) {
    const dx=bx-ax, dy=by-ay, len2=dx*dx+dy*dy;
    let t = len2===0?0:((px-ax)*dx+(py-ay)*dy)/len2; t = Math.max(0,Math.min(1,t));
    return Math.hypot(px-(ax+t*dx), py-(ay+t*dy));
  }
  function hitStroke(s,x,y) { const pts = contentPts(s); for (let i=0;i<pts.length-1;i++) if (distToSeg(x,y,pts[i][0],pts[i][1],pts[i+1][0],pts[i+1][1])<=14) return true; return false; }
  function eraseAt(p) { const before = strokes.length; strokes = strokes.filter((s) => !hitStroke(s,p.x,p.y)); if (strokes.length!==before) { erasedSomething = true; redraw(); } }

  canvas.addEventListener('pointerdown', (e) => {
    if (drawMode === 'none' || viewOnly) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch(_) {}
    const p = pointerPos(e);
    if (drawMode === 'eraser') { erasedSomething = false; current = { eraser:true }; eraseAt(p); return; }
    const wk = weekAtY(p.y); if (!wk) return;
    currentTop = wk.top;
    const pt = [round4(p.x/cssW), round1(p.y - wk.top)];
    current = { w: wk.key, kind: drawMode, color: $('toolColor').value, pts: [pt] };
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!current) return;
    const p = pointerPos(e);
    if (current.eraser) { eraseAt(p); return; }
    const pt = [round4(p.x/cssW), round1(p.y - currentTop)];
    const last = current.pts[current.pts.length-1];
    if (Math.hypot((pt[0]-last[0])*cssW, pt[1]-last[1]) < 1.5) return;
    current.pts.push(pt);
    redraw();
  });
  canvas.addEventListener('pointerup', () => {
    if (!current) return;
    if (current.eraser) { if (erasedSomething) { saveLocalAll(); scheduleCloudSave(); pushHistory(); } current = null; return; }
    if (current.pts.length > 1) { strokes.push(current); saveLocalAll(); scheduleCloudSave(); pushHistory(); }
    current = null; redraw();
  });

  // Liaison avec Firebase / Offline
  window.addEventListener('app:offline-mode', () => { viewOnly = true; initApp(); });
  window.addEventListener('app:signed-in', async (e) => {
    viewOnly = false;
    await loadCloudData(e.detail.uid);
    initApp();
    const dot = $('saveDot'), text = $('saveText');
    if (dot) { dot.className = 'save-dot saved'; text.textContent = 'Connecté'; }
  });
  window.addEventListener('app:signed-out', () => { viewOnly = true; initApp(); });
  window.addEventListener('app:before-logout', () => { saveLocalAll(); });

  let cloudSaveTimer = null;
  function scheduleCloudSave() {
    if (viewOnly || !window.__auth || !window.__auth.currentUser || window.__auth.currentUser.isAnonymous) return;
    const dot = $('saveDot'), text = $('saveText');
    if (dot) { dot.className = 'save-dot saving'; text.textContent = 'Enregistrement...'; }
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = setTimeout(async () => {
      try {
        const user = window.__auth.currentUser;
        if (!user) return;
        const fs = window.__fs;
        await fs.setDoc(fs.doc(fs.db, 'timetables', user.uid), serializeAll());
        if (dot) { dot.className = 'save-dot saved'; text.textContent = 'Enregistré'; }
      } catch (err) {
        console.error('Erreur Firestore:', err);
        if (dot) { dot.className = 'save-dot error'; text.textContent = 'Erreur cloud'; }
      }
    }, 1200);
  }

  async function loadCloudData(uid) {
    try {
      const fs = window.__fs;
      const snap = await fs.getDoc(fs.doc(fs.db, 'timetables', uid));
      if (snap.exists()) {
        const data = snap.data();
        courses = normalizeCourses(data.courses);
        strokes = normalizeStrokes(data.strokes);
        catalog = normalizeCatalog(data.catalog);
        locations = normalizeLocations(data.locations);
        typesListArray = normalizeTypes(data.types);
        typeColors = normalizeTypeColors(data.typeColors);
        saveLocalAll();
      } else {
        courses = normalizeCourses({});
        strokes = [];
        saveLocalAll();
      }
    } catch(e) {}
  }

  function applyViewOnlyUI() {
    const badge = $('viewOnlyBadge'), loginBtn = $('btnGoLogin');
    if (badge) badge.style.display = viewOnly ? 'inline-block' : 'none';
    // En lecture seule (hors ligne), on masque tous les boutons d'édition, de filtre, de partage et de compte
    document.querySelectorAll('.hide-in-viewonly').forEach((el) => { el.style.display = viewOnly ? 'none' : ''; });
    if (loginBtn) loginBtn.style.display = viewOnly ? 'inline-flex' : 'none';
    document.querySelectorAll('.slot').forEach((s) => s.classList.toggle('view-only', viewOnly));
  }
  $('btnGoLogin').addEventListener('click', () => { $('authOverlay').style.display = 'flex'; });
  
  function initApp() {
    courses = normalizeCourses(readJSON(LS.courses, {}));
    strokes = normalizeStrokes(readJSON(LS.strokes, []));
    catalog = normalizeCatalog(readJSON(LS.catalog, CONFIG.defaultCatalog));
    locations = normalizeLocations(readJSON(LS.locations, CONFIG.defaultLocations));
    typesListArray = normalizeTypes(readJSON(LS.types, CONFIG.defaultTypes));
    typeColors = normalizeTypeColors(readJSON(LS.typeColors, {}));

    // Afficher au moins toutes les semaines qui contiennent des données (+1 de marge)
    totalWeeks = Math.min(MAX_WEEKS, Math.max(totalWeeks, CONFIG.weeks, highestWeekWithData() + 1));
    courses = normalizeCourses(serializeAll().courses);

    weeksWrapper.innerHTML = '';
    buildWeeks();
    updateRowHeight();
    renderCards();
    updateCoursesDatalist();
    updateLocationsDatalist();
    updateTypesDatalist();
    pushHistory();
    resizeCanvas();
    applyViewOnlyUI();
  }

  window.addEventListener('resize', () => { updateRowHeight(); resizeCanvas(); updateToolbarCompact(); });
  
  initApp();
  goToWeek(getCurrentWeekKey());
  updateToolbarCompact();

  $('btnShare').addEventListener('click', () => { $('shareModal').classList.toggle('open'); });
  window.addEventListener('click', (e) => {
    if (!e.target.closest('#btnShare') && !e.target.closest('#shareModal')) {
      $('shareModal').classList.remove('open');
    }
  });
  $('btnShareLink').addEventListener('click', () => {
    navigator.clipboard.writeText(window.location.href);
    toast("Lien copié dans le presse-papier !");
    $('shareModal').classList.remove('open');
  });
  $('btnShareJSON').addEventListener('click', () => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(serializeAll(), null, 2));
    const dl = document.createElement('a');
    dl.setAttribute("href", dataStr);
    dl.setAttribute("download", "emploi_du_temps_xl.json");
    document.body.appendChild(dl);
    dl.click();
    dl.remove();
    $('shareModal').classList.remove('open');
  });

  // --- Gestion du PDF ---
  $('btnSharePDF').addEventListener('click', () => {
    $('shareModal').classList.remove('open');
    $('pdfModal').style.display = 'flex';
  });

  $('btnCancelPDF').addEventListener('click', () => {
    $('pdfModal').style.display = 'none';
  });
  $('pdfModal').addEventListener('click', (e) => {
    if (e.target === $('pdfModal')) $('pdfModal').style.display = 'none';
  });

  $('btnGeneratePDF').addEventListener('click', () => {
    $('pdfModal').style.display = 'none';
    toast("Génération du PDF en cours...");

    const customTitle = $('pdfTitleInput').value.trim();
    const orientation = $('pdfOrientation').value;
    const fontSize = $('pdfFontSize').value;
    const colorMode = $('pdfColorMode').value;
    const weeksPerPage = parseInt($('pdfWeeksPerPage').value, 10) || 1;

    const wrapper = weeksWrapper;

    // 1. Application des sauts de page selon le nombre de semaines par page
    const allBlocks = Array.from(wrapper.querySelectorAll('.week-block'));
    // Les semaines vides ajoutées par le défilement infini ne sont pas imprimées
    const lastToPrint = Math.max(CONFIG.weeks, highestWeekWithData());
    const hiddenForPrint = [];
    allBlocks.forEach((b, i) => {
      if (i + 1 > lastToPrint && b.style.display !== 'none') { b.style.display = 'none'; hiddenForPrint.push(b); }
    });
    const weekBlocks = allBlocks.filter((b) => b.style.display !== 'none');
    weekBlocks.forEach((block, index) => {
      if ((index + 1) % weeksPerPage === 0 && index < weekBlocks.length - 1) {
        block.style.pageBreakAfter = 'always';
        block.style.breakAfter = 'page';
      } else {
        block.style.pageBreakAfter = 'auto';
        block.style.breakAfter = 'auto';
      }
    });

    // 2. Injection de styles dynamiques pour la police et le mode noir et blanc
    const styleEl = document.createElement('style');
    styleEl.id = 'temp-pdf-style';
    let cssRules = `
      .course-card .header-title { font-size: ${fontSize}px !important; }
      .course-card .subtitle { font-size: ${Math.max(6, fontSize - 1)}px !important; }
      .course-card .location { font-size: ${Math.max(6, fontSize - 2)}px !important; }
      .header-cell { font-size: ${fontSize}px !important; }
      .time-cell { font-size: ${Math.max(6, fontSize - 1)}px !important; }
      .resize-handle { display: none !important; }
    `;

    if (colorMode === 'grayscale') {
      cssRules += `
        .course-card { background: #f2f2f2 !important; color: #000 !important; border: 1px solid #333 !important; }
        .course-card .subtitle, .course-card .location { color: #333 !important; }
        .header-cell.today-col { background: #ddd !important; color: #000 !important; }
        .time-cell { background: #eaeaea !important; color: #000 !important; }
      `;
    }
    styleEl.innerHTML = cssRules;
    document.head.appendChild(styleEl);

    // 3. Insertion temporaire du titre principal si renseigné
    let titleEl = null;
    if (customTitle) {
      titleEl = document.createElement('h2');
      titleEl.textContent = customTitle;
      titleEl.style.textAlign = 'center';
      titleEl.style.marginBottom = '15px';
      wrapper.prepend(titleEl);
    }

    const opt = {
      margin:       5,
      filename:     'emploi_du_temps.pdf',
      image:        { type: 'jpeg', quality: 0.98 },
      html2canvas:  { scale: 2, useCORS: true, letterRendering: true },
      jsPDF:        { unit: 'mm', format: 'a4', orientation: orientation }
    };

    html2pdf().from(wrapper).set(opt).save().then(() => {
      // Nettoyage après génération
      if (titleEl) titleEl.remove();
      const injectedStyle = $('temp-pdf-style');
      if (injectedStyle) injectedStyle.remove();
      weekBlocks.forEach((block) => {
        block.style.pageBreakAfter = '';
        block.style.breakAfter = '';
      });
      hiddenForPrint.forEach((b) => { b.style.display = ''; });
      toast("PDF téléchargé avec succès !");
    }).catch((err) => {
      if (titleEl) titleEl.remove();
      const injectedStyle = $('temp-pdf-style');
      if (injectedStyle) injectedStyle.remove();
      weekBlocks.forEach((block) => {
        block.style.pageBreakAfter = '';
        block.style.breakAfter = '';
      });
      hiddenForPrint.forEach((b) => { b.style.display = ''; });
      toast("Erreur lors de la génération du PDF.");
      console.error(err);
    });
  });

  function goToWeek(wk) {
    const n = Math.min(Math.max(weekNum(wk) || 1, 1), MAX_WEEKS);
    ensureWeeksUpTo(n + 1);
    currentVisibleWeek = weekKey(n);
    updateNavBarDisplay(currentVisibleWeek);
    const b = blocks[n];
    if (b) container.scrollTop = b.offsetTop - 5;
  }

  $('btnTodayNav').addEventListener('click', () => goToWeek(getCurrentWeekKey()));
  $('btnPrevWeek').addEventListener('click', () => {
    goToWeek(weekKey(Math.max(1, weekNum(currentVisibleWeek) - 1)));
  });
  $('btnNextWeek').addEventListener('click', () => {
    goToWeek(weekKey(Math.min(MAX_WEEKS, weekNum(currentVisibleWeek) + 1)));
  });

  // Défilement infini : on ajoute des semaines en approchant du bas,
  // et on met à jour la semaine « courante » selon ce qui est affiché en haut.
  let scrollTick = false;
  container.addEventListener('scroll', () => {
    if (scrollTick) return;
    scrollTick = true;
    requestAnimationFrame(() => {
      scrollTick = false;
      const unbounded = !rangeFilter || !rangeFilter.end;
      if (unbounded && container.scrollHeight - container.scrollTop - container.clientHeight < 1500) {
        ensureWeeksUpTo(totalWeeks + 4);
      }
      const w = weekAtY(container.scrollTop + 30);
      if (w && w.key !== currentVisibleWeek) { currentVisibleWeek = w.key; updateNavBarDisplay(w.key); }
    });
  }, { passive: true });

  function dateToWeekNum(dateVal) {
    const selectedDate = new Date(dateVal);
    const start = new Date(CONFIG.startDateS1.getFullYear(), CONFIG.startDateS1.getMonth(), CONFIG.startDateS1.getDate());
    const diffTime = selectedDate - start;
    const diffDays = Math.floor(diffTime / 86400000);
    if (diffDays < 0) return 1;
    let n = Math.floor(diffDays / 7) + 1;
    return Math.min(Math.max(n, 1), MAX_WEEKS);
  }

  function applyDateRangeFilter() {
    const startInput = $('startDatePicker').value;
    const endInput = $('endDatePicker').value;

    const startW = startInput ? dateToWeekNum(startInput) : 1;
    const endW = endInput ? dateToWeekNum(endInput) : null; // null = sans limite

    if (endW && startW > endW) {
      toast("La date de début doit être antérieure à la date de fin.");
      return;
    }

    rangeFilter = { start: startW, end: endW };
    if (endW) ensureWeeksUpTo(endW);

    for (let w = 1; w <= totalWeeks; w++) {
      blocks[w].style.display = (w >= startW && (!endW || w <= endW)) ? '' : 'none';
    }
    refreshRangeDisplay();
    resizeCanvas();
    toast(endW ? "Affichage de la semaine " + startW + " à la semaine " + endW : "Affichage à partir de la semaine " + startW);
  }

  $('btnStartDate').addEventListener('click', () => {
    $('startDatePicker').showPicker?.() || $('startDatePicker').click();
  });
  $('startDatePicker').addEventListener('change', applyDateRangeFilter);

  $('btnEndDate').addEventListener('click', () => {
    $('endDatePicker').showPicker?.() || $('endDatePicker').click();
  });
  $('endDatePicker').addEventListener('change', applyDateRangeFilter);

  function getCurrentWeekKey() {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = new Date(CONFIG.startDateS1.getFullYear(), CONFIG.startDateS1.getMonth(), CONFIG.startDateS1.getDate());
    const diffTime = today - start;
    const diffDays = Math.floor(diffTime / 86400000);
    if (diffDays < 0) return 'S1';
    let n = Math.floor(diffDays / 7) + 1; 
    n = Math.min(Math.max(n, 1), MAX_WEEKS);
    return weekKey(n);
  }
  function updateNavBarDisplay(wk) {
    $('currentWeekText').textContent = 's' + weekNum(wk);
  }

  $('btnClearWeek').addEventListener('click', () => {
    if (viewOnly) return;
    if (!confirm("Voulez-vous vraiment effacer tous les cours de cette semaine ?")) return;
    const wk = currentVisibleWeek;
    courses[wk] = [];
    saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards(); refreshFilterOptions();
    toast("Semaine effacée.");
  });

  // Copier la semaine affichée, puis la coller sur n'importe quelle autre semaine
  let weekBuffer = null; // { from: 'S3', items: [...] }

  $('btnCopyWeek').addEventListener('click', () => {
    if (viewOnly) return;
    const wk = currentVisibleWeek;
    const items = (courses[wk] || []).map((c) => { const { id, ...rest } = c; return rest; });
    if (!items.length) { toast("La semaine " + wk.toUpperCase() + " est vide, rien à copier."); return; }
    weekBuffer = { from: wk, items };
    $('btnPasteWeek').style.display = '';
    toast("Semaine " + wk.toUpperCase() + " copiée (" + items.length + " cours). Va sur une autre semaine et clique sur 📥.");
  });

  $('btnPasteWeek').addEventListener('click', () => {
    if (viewOnly || !weekBuffer) return;
    const wk = currentVisibleWeek;
    if (wk === weekBuffer.from) { toast("Choisis une autre semaine que celle copiée."); return; }
    if ((courses[wk] || []).length && !confirm("Cette semaine contient déjà des cours : ils seront remplacés. Continuer ?")) return;
    courses[wk] = weekBuffer.items.map((c) => ({ ...c, id: uid() }));
    saveLocalAll(); scheduleCloudSave(); pushHistory(); renderCards(); refreshFilterOptions();
    toast("Semaine " + weekBuffer.from.toUpperCase() + " collée dans " + wk.toUpperCase() + ".");
  });

})();
