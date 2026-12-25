(() => {
  const STORAGE_KEY_URL = 'mercado_gas_url_v1';
  const STORAGE_KEY_TOKEN = 'mercado_api_token_v1';

  const state = {
    initialData: null,
    csvHeaders: [],
    csvRows: [],
    simItems: [],
    unknownSkus: [],
    invariantOk: false
  };

  const els = {
    gasUrlInput: document.getElementById('gasUrlInput'),
    apiTokenInput: document.getElementById('apiTokenInput'),
    connectBtn: document.getElementById('connectBtn'),
    statusBanner: document.getElementById('statusBanner'),
    searchInput: document.getElementById('searchInput'),
    onlyMinusFilter: document.getElementById('onlyMinusFilter'),
    summaryCards: document.getElementById('summaryCards'),
    dashboardTbody: document.querySelector('#dashboardTable tbody'),
    targetMonthInput: document.getElementById('targetMonthInput'),
    allocationModeSelect: document.getElementById('allocationModeSelect'),
    exportEncodingSelect: document.getElementById('exportEncodingSelect'),
    dropZone: document.getElementById('dropZone'),
    csvFileInput: document.getElementById('csvFileInput'),
    mappingBox: document.getElementById('mappingBox'),
    colSkuSelect: document.getElementById('colSkuSelect'),
    colQtySelect: document.getElementById('colQtySelect'),
    recalcBtn: document.getElementById('recalcBtn'),
    warningBox: document.getElementById('warningBox'),
    invariantStatus: document.getElementById('invariantStatus'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    commitBtn: document.getElementById('commitBtn'),
    simTbody: document.querySelector('#simTable tbody'),
    batchTbody: document.querySelector('#batchTable tbody'),
    rollbackBtn: document.getElementById('rollbackBtn')
  };

  function init() {
    els.gasUrlInput.value = localStorage.getItem(STORAGE_KEY_URL) || '';
    els.apiTokenInput.value = localStorage.getItem(STORAGE_KEY_TOKEN) || '';

    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    els.targetMonthInput.value = ym;

    bindEvents();
    if (els.gasUrlInput.value.trim()) {
      loadInitialData();
    }
  }

  function bindEvents() {
    document.querySelectorAll('.tab').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
      });
    });

    els.connectBtn.addEventListener('click', () => {
      localStorage.setItem(STORAGE_KEY_URL, els.gasUrlInput.value.trim());
      localStorage.setItem(STORAGE_KEY_TOKEN, els.apiTokenInput.value.trim());
      loadInitialData();
    });

    els.searchInput.addEventListener('input', renderDashboard);
    els.onlyMinusFilter.addEventListener('change', renderDashboard);

    els.dropZone.addEventListener('click', () => els.csvFileInput.click());
    els.dropZone.addEventListener('dragover', e => { e.preventDefault(); els.dropZone.classList.add('dragover'); });
    els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('dragover'));
    els.dropZone.addEventListener('drop', e => {
      e.preventDefault();
      els.dropZone.classList.remove('dragover');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleCsvFile(e.dataTransfer.files[0]);
      }
    });
    els.csvFileInput.addEventListener('change', e => {
      if (e.target.files && e.target.files[0]) {
        handleCsvFile(e.target.files[0]);
      }
    });

    els.recalcBtn.addEventListener('click', runSimulation);
    els.allocationModeSelect.addEventListener('change', runSimulation);
    els.commitBtn.addEventListener('click', commitAllocation);
    els.exportCsvBtn.addEventListener('click', exportResultCsv);
    els.rollbackBtn.addEventListener('click', rollbackLatestBatch);
  }

  function showBanner(msg, type = 'info') {
    els.statusBanner.textContent = msg;
    els.statusBanner.className = `banner ${type}`;
  }

  function getApiConfig() {
    const url = els.gasUrlInput.value.trim();
    const token = els.apiTokenInput.value.trim();
    if (!url) throw new Error('GAS Web App URL を入力してください。');
    return { url, token };
  }

  async function postGas(action, payload = {}) {
    const { url, token } = getApiConfig();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ action, token, ...payload })
    });
    if (!res.ok) throw new Error(`HTTPエラー: ${res.status}`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || 'GAS処理エラー');
    return json.data;
  }

  async function loadInitialData() {
    try {
      showBanner('スプレッドシートからデータを取得中...', 'info');
      const data = await postGas('getInitialData');
      state.initialData = data;
      renderDashboard();
      renderBatches();
      if (state.csvRows.length > 0) runSimulation();
      showBanner(`読込完了：SKU ${data.skus.length}件 / バッチ ${data.batches.length}件`, 'ok');
    } catch (err) {
      showBanner(`読込失敗：${err.message}`, 'err');
    }
  }

  function renderDashboard() {
    if (!state.initialData) return;
    const q = els.searchInput.value.trim().toLowerCase();
    const onlyMinus = els.onlyMinusFilter.checked;
    const skus = state.initialData.skus;

    let minusCount = 0;
    let reservedSkuCount = 0;

    const filtered = skus.filter(s => {
      if (s.wholesale_remain_raw < 0) minusCount++;
      if (s.cum_reserve_qty >= 1) reservedSkuCount++;
      if (onlyMinus && !(s.wholesale_remain_raw < 0)) return false;
      if (!q) return true;
      return s.sku_code.toLowerCase().includes(q) ||
        s.name1.toLowerCase().includes(q) ||
        s.name2.toLowerCase().includes(q);
    });

    els.summaryCards.innerHTML = `
      <span class="chip">全SKU: ${skus.length}</span>
      <span class="chip">過剰納品(マイナス残): ${minusCount}</span>
      <span class="chip">予備確保済SKU: ${reservedSkuCount}</span>
    `;

    els.dashboardTbody.innerHTML = filtered.slice(0, 500).map(s => {
      const isMinus = s.wholesale_remain_raw < 0;
      const badge = isMinus ? '<span class="badge-minus">過剰納品</span>' : '';
      const reserveFlag = s.cum_reserve_qty >= 1 ? '済(1+)' : '未(0)';
      const cumAlloc = `${s.cum_wholesale_first_qty}/${s.cum_event_qty}/${s.cum_web_qty}/${s.cum_consignment_qty}/${s.cum_wholesale_second_qty}`;
      return `
        <tr>
          <td><strong>${escapeHtml(s.sku_code)}</strong></td>
          <td>${escapeHtml(s.name1)} ${escapeHtml(s.name2)}</td>
          <td>${s.mexico_order_total} / ${s.letra_delivered_total} / ${s.letra_remain}</td>
          <td>${s.wholesale_order_total} / ${s.wholesale_delivered_total} / ${s.wholesale_remain_raw}${badge}</td>
          <td>${reserveFlag}</td>
          <td>${s.demand_event} / ${s.demand_web} / ${s.demand_consignment}</td>
          <td>${cumAlloc}</td>
        </tr>
      `;
    }).join('');
  }

  function handleCsvFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const parsed = parseCsv(text);
      if (parsed.length < 2) {
        showBanner('CSVにデータ行がありません。', 'err');
        return;
      }
      state.csvHeaders = parsed[0].map(h => String(h).trim());
      state.csvRows = parsed.slice(1);

      els.colSkuSelect.innerHTML = state.csvHeaders.map((h, i) => `<option value="${i}">${escapeHtml(h || `列${i + 1}`)}</option>`).join('');
      els.colQtySelect.innerHTML = state.csvHeaders.map((h, i) => `<option value="${i}">${escapeHtml(h || `列${i + 1}`)}</option>`).join('');

      const skuGuess = state.csvHeaders.findIndex(h => /商品コード|sku|品番/i.test(h));
      const qtyGuess = state.csvHeaders.findIndex(h => /入荷|数量|仕入/i.test(h));
      if (skuGuess >= 0) els.colSkuSelect.value = String(skuGuess);
      if (qtyGuess >= 0) els.colQtySelect.value = String(qtyGuess);

      els.mappingBox.classList.remove('hidden');
      runSimulation();
    };
    reader.readAsText(file, 'Shift_JIS');
  }

  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') { cur += '"'; i++; }
        else if (ch === '"') { inQuotes = false; }
        else { cur += ch; }
      } else {
        if (ch === '"') { inQuotes = true; }
        else if (ch === ',') { row.push(cur); cur = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && next === '\n') i++;
          row.push(cur);
          if (row.some(c => c.trim() !== '')) rows.push(row);
          row = [];
          cur = '';
        } else {
          cur += ch;
        }
      }
    }
    if (cur.length > 0 || row.length > 0) {
      row.push(cur);
      if (row.some(c => c.trim() !== '')) rows.push(row);
    }
    return rows;
  }

  function runSimulation() {
    if (!state.initialData || state.csvRows.length === 0) return;

    const skuCol = Number(els.colSkuSelect.value || 0);
    const qtyCol = Number(els.colQtySelect.value || 1);
    const mode = els.allocationModeSelect.value;

    const skuMaster = new Map(state.initialData.skus.map(s => [s.sku_code, s]));
    const aggIncoming = new Map();

    for (const r of state.csvRows) {
      const code = String(r[skuCol] || '').trim();
      if (!code) continue;
      const qty = Number(String(r[qtyCol] || '0').replace(/,/g, '').trim()) || 0;
      aggIncoming.set(code, (aggIncoming.get(code) || 0) + qty);
    }

    const unknown = [];
    const simItems = [];
    const settings = state.initialData.settings || {};
    const budgets = [
      Math.max(0, Number(settings.event_budget || 0)),
      Math.max(0, Number(settings.web_budget || 0)),
      Math.max(0, Number(settings.consignment_budget || 0))
    ];
    const budgetSum = budgets.reduce((a, b) => a + b, 0);

    for (const [code, incoming] of aggIncoming.entries()) {
      const master = skuMaster.get(code);
      if (!master) {
        unknown.push({ code, incoming });
        continue;
      }

      const incomingInt = Math.max(0, Math.floor(incoming));

      // ① 予備確保（累計1個ベース）
      const reserve_qty = master.cum_reserve_qty >= 1 ? 0 : (incomingInt >= 1 ? 1 : 0);
      let rem = Math.max(0, incomingInt - reserve_qty);

      // ② 卸受注「前半納期（2・3・4月）」優先引当（フォールバック：max(0, 受注残数)）
      const remainRawClamped = Math.max(0, master.wholesale_remain_raw);
      const firstRemain = Math.max(0, remainRawClamped - master.cum_wholesale_first_qty);
      const wholesale_first_qty = Math.min(rem, firstRemain);
      rem -= wholesale_first_qty;

      let event_qty = 0;
      let web_qty = 0;
      let consignment_qty = 0;
      let wholesale_second_qty = 0;

      // ③ 残余を3部門で按分（端数はすべて自社催事へ）
      if (rem > 0) {
        const dEvent = Math.max(0, Number(master.demand_event || 0));
        const dWeb = Math.max(0, Number(master.demand_web || 0));
        const dCons = Math.max(0, Number(master.demand_consignment || 0));
        const dSum = dEvent + dWeb + dCons;

        let ratios;
        if (dSum > 0) {
          ratios = [dEvent / dSum, dWeb / dSum, dCons / dSum];
        } else if (budgetSum > 0) {
          ratios = [budgets[0] / budgetSum, budgets[1] / budgetSum, budgets[2] / budgetSum];
        } else {
          ratios = [1 / 3, 1 / 3, 1 / 3];
        }

        if (mode === 'capped' && dSum > 0) {
          const capE = Math.max(0, dEvent - master.cum_event_qty);
          const capW = Math.max(0, dWeb - master.cum_web_qty);
          const capC = Math.max(0, dCons - master.cum_consignment_qty);
          event_qty = Math.min(rem, Math.floor(rem * ratios[0]), capE);
          web_qty = Math.min(rem - event_qty, Math.floor(rem * ratios[1]), capW);
          consignment_qty = Math.min(rem - event_qty - web_qty, Math.floor(rem * ratios[2]), capC);
          const leftover = rem - (event_qty + web_qty + consignment_qty);
          if (leftover > 0) {
            event_qty += leftover;
          }
          rem = Math.max(0, incomingInt - reserve_qty - wholesale_first_qty - event_qty - web_qty - consignment_qty);
        } else {
          event_qty = Math.floor(rem * ratios[0]);
          web_qty = Math.floor(rem * ratios[1]);
          consignment_qty = Math.floor(rem * ratios[2]);
          const remainder = rem - (event_qty + web_qty + consignment_qty);
          event_qty += remainder;
          rem = 0;
        }
      }

      // ④ 後半納期（5・6月）引当
      if (rem > 0) {
        const secondRemain = Math.max(0, remainRawClamped - wholesale_first_qty - master.cum_wholesale_second_qty);
        wholesale_second_qty = Math.min(rem, secondRemain);
      }

      simItems.push({
        sku_code: code,
        name: `${master.name1} ${master.name2}`.trim(),
        is_minus_remain: master.wholesale_remain_raw < 0,
        incoming_qty: incomingInt,
        reserve_qty,
        wholesale_first_qty,
        event_qty,
        web_qty,
        consignment_qty,
        wholesale_second_qty
      });
    }

    state.unknownSkus = unknown;
    state.simItems = simItems;
    renderSimulation();
  }

  function renderSimulation() {
    if (state.unknownSkus.length > 0) {
      els.warningBox.classList.remove('hidden');
      els.warningBox.innerHTML = `<strong>未登録商品コード（${state.unknownSkus.length}件）が存在するため確定をロックしました：</strong><br>` +
        state.unknownSkus.map(u => `${escapeHtml(u.code)}（入荷: ${u.incoming}）`).join(', ');
    } else {
      els.warningBox.classList.add('hidden');
      els.warningBox.innerHTML = '';
    }

    els.simTbody.innerHTML = state.simItems.map((it, idx) => {
      const sum = it.reserve_qty + it.wholesale_first_qty + it.event_qty + it.web_qty + it.consignment_qty + it.wholesale_second_qty;
      const valid = sum <= it.incoming_qty;
      return `
        <tr>
          <td><strong>${escapeHtml(it.sku_code)}</strong>${it.is_minus_remain ? '<span class="badge-minus">過剰納品</span>' : ''}</td>
          <td>${escapeHtml(it.name)}</td>
          <td>${it.incoming_qty}</td>
          <td><input class="adj-input" type="number" min="0" data-idx="${idx}" data-field="reserve_qty" value="${it.reserve_qty}" /></td>
          <td><input class="adj-input" type="number" min="0" data-idx="${idx}" data-field="wholesale_first_qty" value="${it.wholesale_first_qty}" /></td>
          <td><input class="adj-input" type="number" min="0" data-idx="${idx}" data-field="event_qty" value="${it.event_qty}" /></td>
          <td><input class="adj-input" type="number" min="0" data-idx="${idx}" data-field="web_qty" value="${it.web_qty}" /></td>
          <td><input class="adj-input" type="number" min="0" data-idx="${idx}" data-field="consignment_qty" value="${it.consignment_qty}" /></td>
          <td><input class="adj-input" type="number" min="0" data-idx="${idx}" data-field="wholesale_second_qty" value="${it.wholesale_second_qty}" /></td>
          <td>${sum} / ${valid ? 'OK' : 'NG'}</td>
        </tr>
      `;
    }).join('');

    els.simTbody.querySelectorAll('.adj-input').forEach(inp => {
      inp.addEventListener('change', e => {
        const idx = Number(e.target.dataset.idx);
        const field = e.target.dataset.field;
        state.simItems[idx][field] = Math.max(0, Math.floor(Number(e.target.value) || 0));
        renderSimulation();
      });
    });

    const allValid = state.simItems.length > 0 && state.simItems.every(it => {
      const sum = it.reserve_qty + it.wholesale_first_qty + it.event_qty + it.web_qty + it.consignment_qty + it.wholesale_second_qty;
      return sum <= it.incoming_qty;
    });

    state.invariantOk = state.unknownSkus.length === 0 && allValid;
    els.invariantStatus.textContent = state.invariantOk
      ? `不変条件OK（${state.simItems.length} SKU）`
      : '不変条件NG または 未登録SKUあり';
    els.invariantStatus.className = `invariant-badge ${state.invariantOk ? 'ok' : 'err'}`;

    els.commitBtn.disabled = !state.invariantOk;
    els.exportCsvBtn.disabled = state.simItems.length === 0;
  }

  async function commitAllocation() {
    if (!state.invariantOk) return;
    const targetMonth = els.targetMonthInput.value;
    if (!targetMonth) {
      showBanner('対象月を選択してください。', 'err');
      return;
    }
    const batchId = `BATCH-${targetMonth.replace('-', '')}-${Date.now()}`;
    try {
      els.commitBtn.disabled = true;
      showBanner('配分を確定して保存中...', 'info');
      const res = await postGas('commitAllocation', {
        batch_id: batchId,
        target_month: targetMonth,
        items: state.simItems
      });
      showBanner(`確定完了：${res.batch_id}（${res.inserted_count}件）`, 'ok');
      await loadInitialData();
    } catch (err) {
      showBanner(`確定失敗：${err.message}`, 'err');
      els.commitBtn.disabled = false;
    }
  }

  function renderBatches() {
    if (!state.initialData) return;
    const batches = state.initialData.batches || [];
    els.batchTbody.innerHTML = batches.map(b => `
      <tr>
        <td>${escapeHtml(b.batch_id)}</td>
        <td>${escapeHtml(b.target_month)}</td>
        <td>${escapeHtml(b.executed_at)}</td>
        <td>${b.sku_count}</td>
        <td>${b.total_allocated}</td>
        <td>${b.total_reserve}</td>
      </tr>
    `).join('');
  }

  async function rollbackLatestBatch() {
    const batches = (state.initialData && state.initialData.batches) || [];
    if (batches.length === 0) {
      showBanner('取消可能なバッチがありません。', 'err');
      return;
    }
    const latest = batches[0];
    if (!confirm(`直近バッチ「${latest.batch_id}」（${latest.target_month} / ${latest.sku_count} SKU）を削除しますか？`)) {
      return;
    }
    try {
      showBanner('ロールバック実行中...', 'info');
      const res = await postGas('rollbackLatestBatch', { batch_id: latest.batch_id });
      showBanner(`取消完了：${res.deleted_batch_id}（${res.removed_rows}行削除）`, 'ok');
      await loadInitialData();
    } catch (err) {
      showBanner(`ロールバック失敗：${err.message}`, 'err');
    }
  }

  function exportResultCsv() {
    const targetMonth = els.targetMonthInput.value || '';
    const lines = ['対象月,商品コード,部門,配分数,予備確保数'];
    for (const it of state.simItems) {
      const rows = [
        ['卸前半', it.wholesale_first_qty],
        ['自社催事', it.event_qty],
        ['自社WEB', it.web_qty],
        ['卸委託', it.consignment_qty],
        ['卸後半', it.wholesale_second_qty]
      ];
      for (const [dept, qty] of rows) {
        if (qty > 0 || it.reserve_qty > 0) {
          lines.push([targetMonth, it.sku_code, dept, qty, it.reserve_qty].join(','));
        }
      }
    }
    const content = lines.join('\r\n');
    const enc = els.exportEncodingSelect.value;

    let blob;
    if (enc === 'sjis') {
      blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' });
      showBanner('Shift_JIS選択時は環境互換のためBOM付きUTF-8で出力しました。', 'info');
    } else {
      blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' });
    }

    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `allocation_${targetMonth || 'export'}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  init();
})();