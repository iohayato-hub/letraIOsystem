/**
 * メルカドバッグ 月次在庫配分・注残管理システム (app.js)
 * Vanilla JS / GitHub Pages対応 / GAS Web App通信 (Content-Type: text/plain)
 */

// 運用時にデフォルトURLを埋め込む場合はここに指定可能
const DEFAULT_GAS_URL = '';

const STORAGE_KEYS = {
  GAS_URL: 'mercado_gas_web_app_url',
  API_TOKEN: 'mercado_gas_api_token',
};

const appState = {
  gasUrl: localStorage.getItem(STORAGE_KEYS.GAS_URL) || DEFAULT_GAS_URL,
  apiToken: localStorage.getItem(STORAGE_KEYS.API_TOKEN) || '',

  // サーバー取得データ
  skus: [],
  skuMap: new Map(),
  budgets: { event: 0, web: 0, consignment: 0 },
  batches: [],

  // CSV取込状態
  csvParsed: null, // { headerRowNumber, headers, dataRows, defaultProductColIndex, defaultQtyColIndex }
  csvSummary: null, // { headerRowNumber, detailRowCount, skuCount, totalQuantity }
  currentBatchId: null,
  isCommittedCurrentBatch: false,

  // シミュレーション結果
  simRows: [],
  unknownSkus: [],
};

document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initSettingsModal();
  initDashboardControls();
  initSimulationControls();
  initHistoryControls();

  // デフォルト対象月を当月にセット
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  document.getElementById('simTargetMonth').value = ym;

  if (appState.gasUrl) {
    loadInitialData();
  } else {
    openSettingsModal();
    showGlobalAlert('GAS Web App のURLを設定してください。', 'info');
  }
});

/* ==================== タブ切替 ==================== */

function initTabs() {
  const buttons = document.querySelectorAll('.tab-btn');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      buttons.forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });
}

/* ==================== GAS 通信 ==================== */

async function callGasApi(action, payload = {}) {
  if (!appState.gasUrl) {
    throw new Error('GAS Web App URLが設定されていません。右上の「GAS接続設定」から設定してください。');
  }

  const body = {
    action,
    token: appState.apiToken || '',
    ...payload,
  };

  // プリフライト(OPTIONS)回避のため text/plain でJSON文字列を送信
  const response = await fetch(appState.gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`HTTPエラー: ${response.status} ${response.statusText}`);
  }

  const json = await response.json();
  if (!json || json.ok === false) {
    throw new Error((json && json.error) || 'GAS APIからエラーが返されました。');
  }
  return json;
}

async function loadInitialData() {
  setConnectionStatus('loading', '読込中...');
  try {
    const data = await callGasApi('getInitialData');
    appState.skus = data.skus || [];
    appState.skuMap = new Map(appState.skus.map((s) => [s.sku_code, s]));
    appState.budgets = data.budgets || { event: 0, web: 0, consignment: 0 };
    appState.batches = data.batches || [];

    setConnectionStatus('ok', `接続済 (${data.fetched_at || ''})`);
    renderBudgetSummary();
    renderDashboard();
    renderHistoryTable();

    // CSVが既に読み込まれていれば最新マスターで再計算
    if (appState.csvParsed) {
      runAggregationAndSimulation();
    }
  } catch (err) {
    setConnectionStatus('err', '接続エラー');
    showGlobalAlert(`データ取得失敗: ${err.message}`, 'danger');
  }
}

function setConnectionStatus(type, text) {
  const badge = document.getElementById('connectionBadge');
  badge.className = 'status-badge';
  if (type === 'loading') badge.classList.add('status-loading');
  else if (type === 'ok') badge.classList.add('status-ok');
  else if (type === 'err') badge.classList.add('status-err');
  else badge.classList.add('status-idle');
  badge.textContent = text;
}

/* ==================== 設定モーダル ==================== */

function initSettingsModal() {
  const modal = document.getElementById('settingsModal');
  const openBtn = document.getElementById('btnOpenSettings');
  const closeBtn = document.getElementById('btnCloseSettings');
  const cancelBtn = document.getElementById('btnCancelSettings');
  const saveBtn = document.getElementById('btnSaveSettings');

  openBtn.addEventListener('click', openSettingsModal);
  closeBtn.addEventListener('click', closeSettingsModal);
  cancelBtn.addEventListener('click', closeSettingsModal);
  modal.querySelector('.modal-backdrop').addEventListener('click', closeSettingsModal);

  document.getElementById('btnReloadData').addEventListener('click', loadInitialData);

  saveBtn.addEventListener('click', async () => {
    const url = document.getElementById('inputGasUrl').value.trim();
    const token = document.getElementById('inputApiToken').value.trim();
    if (!url) {
      alert('GAS Web App URLを入力してください。');
      return;
    }
    appState.gasUrl = url;
    appState.apiToken = token;
    localStorage.setItem(STORAGE_KEYS.GAS_URL, url);
    localStorage.setItem(STORAGE_KEYS.API_TOKEN, token);

    closeSettingsModal();
    clearGlobalAlert();
    await loadInitialData();
  });
}

function openSettingsModal() {
  document.getElementById('inputGasUrl').value = appState.gasUrl;
  document.getElementById('inputApiToken').value = appState.apiToken;
  document.getElementById('settingsModal').classList.remove('hidden');
}

function closeSettingsModal() {
  document.getElementById('settingsModal').classList.add('hidden');
}

/* ==================== TAB 1: 統合ダッシュボード ==================== */

function initDashboardControls() {
  document.getElementById('dashSearchInput').addEventListener('input', renderDashboard);
  document.getElementById('dashFilterSelect').addEventListener('change', renderDashboard);
}

function renderDashboard() {
  const skus = appState.skus;
  const search = document.getElementById('dashSearchInput').value.trim().toLowerCase();
  const filter = document.getElementById('dashFilterSelect').value;

  // KPI集計
  let mexicoTotal = 0;
  let letraDelivered = 0;
  let letraRemain = 0;
  let wholesaleRemain = 0;
  let overDeliveredCount = 0;
  let reservedCount = 0;

  for (const s of skus) {
    mexicoTotal += s.mexico_order_total;
    letraDelivered += s.letra_delivered_total;
    letraRemain += s.letra_order_remain;
    wholesaleRemain += s.wholesale_remain;
    if (s.is_over_delivered) overDeliveredCount++;
    if (s.cum_reserve > 0) reservedCount++;
  }

  document.getElementById('kpiTotalSkus').textContent = `${skus.length.toLocaleString()} SKU`;
  document.getElementById('kpiMexicoTotal').textContent = `${mexicoTotal.toLocaleString()} / ${letraDelivered.toLocaleString()}`;
  document.getElementById('kpiLetraRemain').textContent = letraRemain.toLocaleString();
  document.getElementById('kpiWholesaleRemain').textContent = wholesaleRemain.toLocaleString();
  document.getElementById('kpiOverDelivered').textContent = `${overDeliveredCount.toLocaleString()} 件`;
  document.getElementById('kpiReservedCount').textContent = `${reservedCount.toLocaleString()} 件`;

  const filtered = skus.filter((s) => {
    if (search) {
      const hay = `${s.sku_code} ${s.name1} ${s.name2} ${s.catalog}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    if (filter === 'wholesale_remain' && s.wholesale_remain <= 0) return false;
    if (filter === 'over_delivered' && !s.is_over_delivered) return false;
    if (filter === 'unreserved' && s.cum_reserve > 0) return false;
    if (filter === 'reserved' && s.cum_reserve <= 0) return false;
    return true;
  });

  document.getElementById('dashCountLabel').textContent = `${filtered.length} / ${skus.length} 件表示`;
  const tbody = document.getElementById('dashboardTableBody');

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="14" class="empty-cell">該当する商品がありません。</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((s) => {
      const remainCell = s.is_over_delivered
        ? `0 <span class="badge badge-warn" title="実シート値: ${s.wholesale_remain_raw}">過剰納品(マイナス残: ${s.wholesale_remain_raw})</span>`
        : s.wholesale_remain.toLocaleString();

      const reserveBadge = s.cum_reserve > 0
        ? `<span class="badge badge-ok">済 (${s.cum_reserve})</span>`
        : `<span class="badge badge-muted">未 (0)</span>`;

      const dueTitle = s.dated_columns && s.dated_columns.length > 0
        ? s.dated_columns.map((d) => `${d.header}: ${d.qty}`).join(' / ')
        : '日付別列データなし';

      return `
        <tr>
          <td class="sku-code">${escapeHtml(s.sku_code)}</td>
          <td>
            <div>${escapeHtml(s.name1)}</div>
            <div class="muted-text">${escapeHtml(s.name2)}</div>
          </td>
          <td>
            <div>${escapeHtml(s.catalog)}</div>
            <div class="muted-text">${escapeHtml(s.size_category)}</div>
          </td>
          <td class="num">${s.retail_price ? '¥' + s.retail_price.toLocaleString() : '-'}</td>
          <td class="num">${s.mexico_order_total.toLocaleString()}</td>
          <td class="num">${s.letra_delivered_total.toLocaleString()}</td>
          <td class="num">${s.letra_order_remain.toLocaleString()}</td>
          <td class="num">${escapeHtml(s.delivery_rate_display)}</td>
          <td class="num" title="${escapeHtml(dueTitle)}">${s.wholesale_order_total.toLocaleString()}</td>
          <td class="num">${s.wholesale_delivered_total.toLocaleString()}</td>
          <td class="num">${remainCell}</td>
          <td class="center">${reserveBadge}</td>
          <td class="num">${s.event_demand} / ${s.web_demand} / ${s.consignment_demand}</td>
          <td class="num">${s.cum_wholesale_first} / ${s.cum_event} / ${s.cum_web} / ${s.cum_consignment} / ${s.cum_wholesale_second}</td>
        </tr>
      `;
    })
    .join('');
}

/* ==================== TAB 2: CSV取込 & 配分シミュレーション ==================== */

function initSimulationControls() {
  const dropZone = document.getElementById('csvDropZone');
  const fileInput = document.getElementById('csvFileInput');
  const mapSkuCol = document.getElementById('mapSkuCol');
  const mapQtyCol = document.getElementById('mapQtyCol');
  const modeSelect = document.getElementById('simAllocationMode');
  const capRemainCheck = document.getElementById('simCapWholesaleByRemain');

  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleCsvFileSelected(e.dataTransfer.files[0]);
    }
  });

  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      handleCsvFileSelected(e.target.files[0]);
    }
    e.target.value = '';
  });

  // 列マッピングや計算オプション変更時に再集計・再計算
  mapSkuCol.addEventListener('change', () => {
    generateNewBatchId();
    runAggregationAndSimulation();
  });
  mapQtyCol.addEventListener('change', () => {
    generateNewBatchId();
    runAggregationAndSimulation();
  });
  modeSelect.addEventListener('change', runAggregationAndSimulation);
  capRemainCheck.addEventListener('change', runAggregationAndSimulation);
  document.getElementById('btnRecalculate').addEventListener('click', runAggregationAndSimulation);
  document.getElementById('simTargetMonth').addEventListener('change', updateCommitLockState);

  document.getElementById('btnCommitAllocation').addEventListener('click', handleCommitClick);
  document.getElementById('btnExportCsv').addEventListener('click', handleExportReturnCsv);
}

/**
 * Shift_JIS としてFileReaderで読み込み
 */
function readCsvAsShiftJis(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('CSVファイルの読み込みに失敗しました。'));
    reader.readAsText(file, 'Shift_JIS');
  });
}

/**
 * RFC4180準拠 CSVパーサー
 */
function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * アラジンオフィス仕入CSV取込（上部メタ行スキップ＆「商品」「仕入数」ヘッダ自動検出）
 */
async function handleCsvFileSelected(file) {
  try {
    clearGlobalAlert();
    const csvText = await readCsvAsShiftJis(file);
    const rawRows = parseCsvRows(csvText);

    // ヘッダ行を先頭から走査して自動検出（trim後の値に「商品」と「仕入数」の両方を含む行）
    let headerRowIndex = -1;
    let headers = [];

    for (let i = 0; i < rawRows.length; i++) {
      const trimmedCells = rawRows[i].map((c) => String(c ?? '').trim());
      if (trimmedCells.includes('商品') && trimmedCells.includes('仕入数')) {
        headerRowIndex = i;
        headers = trimmedCells;
        break;
      }
    }

    if (headerRowIndex === -1) {
      throw new Error('ヘッダ行（「商品」と「仕入数」の両方を含む行）がCSV内に見つかりませんでした。');
    }

    const defaultProductColIndex = headers.indexOf('商品');
    const defaultQtyColIndex = headers.indexOf('仕入数');

    appState.csvParsed = {
      fileName: file.name,
      headerRowNumber: headerRowIndex + 1, // 1始まり表示
      headers,
      defaultProductColIndex,
      defaultQtyColIndex,
      dataRows: rawRows.slice(headerRowIndex + 1),
    };

    // 列マッピングプルダウン生成（デフォルト「商品」「仕入数」を自動選択）
    const mapSkuCol = document.getElementById('mapSkuCol');
    const mapQtyCol = document.getElementById('mapQtyCol');
    const optionsHtml = headers
      .map((name, idx) => `<option value="${idx}">${idx + 1}: ${escapeHtml(name || '(空)')}</option>`)
      .join('');

    mapSkuCol.innerHTML = optionsHtml;
    mapQtyCol.innerHTML = optionsHtml;
    mapSkuCol.value = String(defaultProductColIndex);
    mapQtyCol.value = String(defaultQtyColIndex);
    mapSkuCol.disabled = false;
    mapQtyCol.disabled = false;
    document.getElementById('btnRecalculate').disabled = false;

    generateNewBatchId();
    runAggregationAndSimulation();
  } catch (err) {
    showGlobalAlert(`CSV取込エラー: ${err.message}`, 'danger');
  }
}

function generateNewBatchId() {
  const ym = (document.getElementById('simTargetMonth').value || '0000-00').replace('-', '');
  const now = new Date();
  const ts =
    `${now.getFullYear()}` +
    `${String(now.getMonth() + 1).padStart(2, '0')}` +
    `${String(now.getDate()).padStart(2, '0')}` +
    `${String(now.getHours()).padStart(2, '0')}` +
    `${String(now.getMinutes()).padStart(2, '0')}` +
    `${String(now.getSeconds()).padStart(2, '0')}`;
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  appState.currentBatchId = `BATCH_${ym}_${ts}_${rand}`;
  appState.isCommittedCurrentBatch = false;
}

/**
 * CSV明細の合算（空行・合計行スキップ）と4ステップ配分計算を実行
 */
function runAggregationAndSimulation() {
  if (!appState.csvParsed) return;

  const productColIdx = Number(document.getElementById('mapSkuCol').value);
  const qtyColIdx = Number(document.getElementById('mapQtyCol').value);

  const skuQtyMap = new Map(); // 商品コード(文字列・先頭ゼロ保持) -> 合算入荷数
  let detailRowCount = 0;
  let totalQuantity = 0;

  for (const row of appState.csvParsed.dataRows) {
    // 完全に空の行をスキップ
    if (row.every((c) => String(c ?? '').trim() === '')) continue;

    // 商品コード：trim・文字列固定・先頭ゼロ保持
    const skuCode = String(row[productColIdx] ?? '').trim();

    // 空行や合計行（「商品」が空の行）は自動スキップ
    if (skuCode === '') continue;

    const rawQty = String(row[qtyColIdx] ?? '').replace(/,/g, '').trim();
    const parsedQty = rawQty === '' ? 0 : Number(rawQty);
    const validQty = Number.isFinite(parsedQty) ? Math.round(parsedQty) : 0;

    detailRowCount++;
    totalQuantity += validQty;
    skuQtyMap.set(skuCode, (skuQtyMap.get(skuCode) ?? 0) + validQty);
  }

  appState.csvSummary = {
    headerRowNumber: appState.csvParsed.headerRowNumber,
    detailRowCount,
    skuCount: skuQtyMap.size,
    totalQuantity,
  };

  // 取込サマリー表示
  const summaryEl = document.getElementById('csvImportSummary');
  summaryEl.classList.remove('hidden');
  summaryEl.innerHTML =
    `<strong>取込結果（${escapeHtml(appState.csvParsed.fileName)}）</strong>：` +
    `検出ヘッダ行 <strong>${appState.csvSummary.headerRowNumber}行目</strong> ／ ` +
    `取込明細行数 <strong>${appState.csvSummary.detailRowCount.toLocaleString()}行</strong> ／ ` +
    `合算後SKU数 <strong>${appState.csvSummary.skuCount.toLocaleString()}SKU</strong> ／ ` +
    `総入荷数 <strong>${appState.csvSummary.totalQuantity.toLocaleString()}個</strong>`;

  // 既存マスター存在チェック + 4ステップ配分計算
  const allocationMode = document.getElementById('simAllocationMode').value; // 'full' | 'cap_demand'
  const capByRemain = document.getElementById('simCapWholesaleByRemain').checked;

  const unknownSkus = [];
  const simRows = [];

  skuQtyMap.forEach((incomingQty, skuCode) => {
    const master = appState.skuMap.get(skuCode);
    if (!master) {
      unknownSkus.push({ skuCode, incomingQty });
      return;
    }
    const calc = calculateSkuAllocation(master, incomingQty, appState.budgets, allocationMode, capByRemain);
    simRows.push({
      sku_code: skuCode,
      master,
      incoming_qty: Math.max(0, incomingQty),
      ...calc,
    });
  });

  appState.unknownSkus = unknownSkus;
  appState.simRows = simRows;

  renderUnknownSkuWarning();
  renderSimulationTable();
}

/**
 * 4ステップ配分ロジック（SKU単位）
 */
function calculateSkuAllocation(master, incomingQtyRaw, budgets, allocationMode, capByRemain) {
  const incoming = Math.max(0, incomingQtyRaw);
  let rem = incoming;

  // ステップ① 予備確保（配分履歴上の累計が0の場合のみ1個確保）
  const reserve_qty = (master.cum_reserve === 0 && rem >= 1) ? 1 : 0;
  rem -= reserve_qty;

  // ガード：卸管理J列の受注残数がマイナスなら 0 扱い
  const wholesaleRemainNonNeg = Math.max(0, master.wholesale_remain_raw);

  // ステップ② 卸受注「前半納期（2・3・4月）」の優先引当
  let firstDueRemain = 0;
  let secondDueRemain = 0;

  if (master.has_due_breakdown) {
    firstDueRemain = Math.max(0, master.first_due_order - master.cum_wholesale_first);
    secondDueRemain = Math.max(0, master.second_due_order - master.cum_wholesale_second);
    if (capByRemain) {
      firstDueRemain = Math.min(firstDueRemain, wholesaleRemainNonNeg);
    }
  } else {
    // 前半内訳が無い場合は 卸管理J列の受注残数（0下限）をフォールバック使用
    firstDueRemain = wholesaleRemainNonNeg;
    secondDueRemain = 0;
  }

  const wholesale_first_qty = Math.min(rem, firstDueRemain);
  rem -= wholesale_first_qty;

  // 残余 0 なら終了
  if (rem <= 0) {
    return {
      reserve_qty,
      wholesale_first_qty,
      event_qty: 0,
      web_qty: 0,
      consignment_qty: 0,
      wholesale_second_qty: 0,
    };
  }

  // ステップ③ 残余を「自社催事・自社WEB・卸委託」の3部門で按分
  let event_qty = 0;
  let web_qty = 0;
  let consignment_qty = 0;

  const dEvent = Math.max(0, master.event_demand);
  const dWeb = Math.max(0, master.web_demand);
  const dConsign = Math.max(0, master.consignment_demand);
  const demandSum = dEvent + dWeb + dConsign;

  if (allocationMode === 'cap_demand') {
    // 要望数を上限とするモード（残要望ベース）
    const capEvent = Math.max(0, dEvent - master.cum_event);
    const capWeb = Math.max(0, dWeb - master.cum_web);
    const capConsign = Math.max(0, dConsign - master.cum_consignment);
    const totalCap = capEvent + capWeb + capConsign;

    if (totalCap > 0) {
      if (rem <= totalCap) {
        event_qty = Math.floor(rem * (capEvent / totalCap));
        web_qty = Math.floor(rem * (capWeb / totalCap));
        consignment_qty = Math.floor(rem * (capConsign / totalCap));
        let frac = rem - (event_qty + web_qty + consignment_qty);
        // 催事優先で上限を超えない範囲に端数を割り当て
        const addE = Math.min(frac, capEvent - event_qty);
        event_qty += addE;
        frac -= addE;
        const addW = Math.min(frac, capWeb - web_qty);
        web_qty += addW;
        frac -= addW;
        const addC = Math.min(frac, capConsign - consignment_qty);
        consignment_qty += addC;
      } else {
        event_qty = capEvent;
        web_qty = capWeb;
        consignment_qty = capConsign;
      }
      rem -= (event_qty + web_qty + consignment_qty);
    }
  } else {
    // デフォルト：全量按分（rem をすべて3部門へ割り当て）
    let wEvent = dEvent;
    let wWeb = dWeb;
    let wConsign = dConsign;

    if (demandSum === 0) {
      // 通期要望数合計が0の場合は設定_予算の3部門比率を使用
      wEvent = Math.max(0, budgets.event);
      wWeb = Math.max(0, budgets.web);
      wConsign = Math.max(0, budgets.consignment);
    }

    const wSum = wEvent + wWeb + wConsign;
    if (wSum > 0) {
      event_qty = Math.floor(rem * (wEvent / wSum));
      web_qty = Math.floor(rem * (wWeb / wSum));
      consignment_qty = Math.floor(rem * (wConsign / wSum));
      const frac = rem - (event_qty + web_qty + consignment_qty);
      // 端数はすべて「自社催事（event_qty）」に加算（催事寄せ）
      event_qty += frac;
    } else {
      // 万一予算もすべて0の場合は催事寄せ
      event_qty = rem;
    }
    rem -= (event_qty + web_qty + consignment_qty);
  }

  // ステップ④ さらに残余があれば、卸受注「後半納期（5・6月）」を引当
  let wholesale_second_qty = 0;
  if (rem > 0) {
    let effSecondRemain = secondDueRemain;
    if (capByRemain) {
      const remainingWholesaleTotal = Math.max(0, wholesaleRemainNonNeg - wholesale_first_qty);
      effSecondRemain = Math.min(effSecondRemain, remainingWholesaleTotal);
    }
    wholesale_second_qty = Math.min(rem, effSecondRemain);
    rem -= wholesale_second_qty;
  }

  return {
    reserve_qty,
    wholesale_first_qty,
    event_qty,
    web_qty,
    consignment_qty,
    wholesale_second_qty,
  };
}

function renderBudgetSummary() {
  const { event, web, consignment } = appState.budgets;
  const total = event + web + consignment;
  const pct = (v) => (total > 0 ? ((v / total) * 100).toFixed(1) + '%' : '0.0%');

  document.getElementById('budgetSummaryText').textContent =
    `自社催事: ¥${event.toLocaleString()} (${pct(event)}) ／ ` +
    `自社WEB: ¥${web.toLocaleString()} (${pct(web)}) ／ ` +
    `卸委託: ¥${consignment.toLocaleString()} (${pct(consignment)})`;
}

function renderUnknownSkuWarning() {
  const box = document.getElementById('unknownSkuWarning');
  const list = document.getElementById('unknownSkuList');
  if (appState.unknownSkus.length === 0) {
    box.classList.add('hidden');
    list.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  list.innerHTML = appState.unknownSkus
    .map((u) => `<li>${escapeHtml(u.skuCode)}（CSV合算入荷数: ${u.incomingQty.toLocaleString()}）</li>`)
    .join('');
}

function renderSimulationTable() {
  const tbody = document.getElementById('simulationTableBody');
  const rows = appState.simRows;

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="13" class="empty-cell">配分対象の有効SKUがありません。</td></tr>';
    document.getElementById('simSummaryMetrics').textContent = '対象SKU: 0件';
    updateCommitLockState();
    return;
  }

  tbody.innerHTML = rows
    .map((r, idx) => {
      const m = r.master;
      const sum = getRowAllocatedSum(r);
      const unalloc = r.incoming_qty - sum;
      const isValid = isRowValid(r);

      const remainDisplay = m.is_over_delivered
        ? `0 <span class="badge badge-warn">過剰納品(マイナス残: ${m.wholesale_remain_raw})</span>`
        : m.wholesale_remain.toLocaleString();

      const reserveFlag = m.cum_reserve > 0
        ? `<span class="badge badge-ok">済(${m.cum_reserve})</span>`
        : `<span class="badge badge-muted">未(0)</span>`;

      const checkBadge = isValid
        ? `<span class="badge badge-ok">OK</span>`
        : `<span class="badge badge-danger">NG(超過)</span>`;

      return `
        <tr data-row-index="${idx}" class="${isValid ? '' : 'row-invalid'}">
          <td class="sku-code">${escapeHtml(r.sku_code)}</td>
          <td>${escapeHtml(m.name1 || m.name2)}</td>
          <td class="num"><strong>${r.incoming_qty.toLocaleString()}</strong></td>
          <td class="center">${reserveFlag}</td>
          <td class="num">${remainDisplay}</td>
          <td class="num">${renderQtyInput(idx, 'reserve_qty', r.reserve_qty)}</td>
          <td class="num">${renderQtyInput(idx, 'wholesale_first_qty', r.wholesale_first_qty)}</td>
          <td class="num">${renderQtyInput(idx, 'event_qty', r.event_qty)}</td>
          <td class="num">${renderQtyInput(idx, 'web_qty', r.web_qty)}</td>
          <td class="num">${renderQtyInput(idx, 'consignment_qty', r.consignment_qty)}</td>
          <td class="num">${renderQtyInput(idx, 'wholesale_second_qty', r.wholesale_second_qty)}</td>
          <td class="num row-sum-cell">${sum.toLocaleString()} / ${unalloc.toLocaleString()}</td>
          <td class="center row-check-cell">${checkBadge}</td>
        </tr>
      `;
    })
    .join('');

  // 手動微調整のリアルタイム反映
  tbody.querySelectorAll('.qty-input').forEach((input) => {
    input.addEventListener('input', (e) => {
      const idx = Number(e.target.dataset.idx);
      const field = e.target.dataset.field;
      const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
      appState.simRows[idx][field] = val;

      // 行表示のみ高速更新
      const tr = tbody.querySelector(`tr[data-row-index="${idx}"]`);
      const r = appState.simRows[idx];
      const sum = getRowAllocatedSum(r);
      const unalloc = r.incoming_qty - sum;
      const valid = isRowValid(r);

      tr.classList.toggle('row-invalid', !valid);
      tr.querySelector('.row-sum-cell').textContent = `${sum.toLocaleString()} / ${unalloc.toLocaleString()}`;
      tr.querySelector('.row-check-cell').innerHTML = valid
        ? '<span class="badge badge-ok">OK</span>'
        : '<span class="badge badge-danger">NG(超過)</span>';

      updateSimulationMetricsAndLock();
    });
  });

  updateSimulationMetricsAndLock();
}

function renderQtyInput(idx, field, val) {
  return `<input type="number" min="0" step="1" class="qty-input" data-idx="${idx}" data-field="${field}" value="${val}" />`;
}

function getRowAllocatedSum(r) {
  return (
    Number(r.reserve_qty) +
    Number(r.wholesale_first_qty) +
    Number(r.event_qty) +
    Number(r.web_qty) +
    Number(r.consignment_qty) +
    Number(r.wholesale_second_qty)
  );
}

function isRowValid(r) {
  const fields = [
    r.reserve_qty,
    r.wholesale_first_qty,
    r.event_qty,
    r.web_qty,
    r.consignment_qty,
    r.wholesale_second_qty,
  ];
  if (fields.some((v) => !Number.isInteger(v) || v < 0)) return false;
  return getRowAllocatedSum(r) <= r.incoming_qty;
}

function updateSimulationMetricsAndLock() {
  const rows = appState.simRows;
  let totIn = 0, totRes = 0, totW1 = 0, totEv = 0, totWeb = 0, totCon = 0, totW2 = 0, invalidCount = 0;

  for (const r of rows) {
    totIn += r.incoming_qty;
    totRes += r.reserve_qty;
    totW1 += r.wholesale_first_qty;
    totEv += r.event_qty;
    totWeb += r.web_qty;
    totCon += r.consignment_qty;
    totW2 += r.wholesale_second_qty;
    if (!isRowValid(r)) invalidCount++;
  }

  document.getElementById('simSummaryMetrics').innerHTML =
    `対象SKU: <strong>${rows.length}</strong> ／ 入荷計: <strong>${totIn.toLocaleString()}</strong> ／ ` +
    `予備: <strong>${totRes}</strong> ／ 卸前半: <strong>${totW1}</strong> ／ ` +
    `催事: <strong>${totEv}</strong> ／ WEB: <strong>${totWeb}</strong> ／ ` +
    `委託: <strong>${totCon}</strong> ／ 卸後半: <strong>${totW2}</strong>` +
    (invalidCount > 0 ? ` ／ <span style="color:#dc2626;font-weight:700;">不変条件NG: ${invalidCount}件</span>` : '');

  updateCommitLockState(invalidCount);
}

function updateCommitLockState(invalidCountArg) {
  const btnCommit = document.getElementById('btnCommitAllocation');
  const btnExport = document.getElementById('btnExportCsv');
  const lockBox = document.getElementById('simLockReason');

  const rows = appState.simRows;
  const targetMonth = document.getElementById('simTargetMonth').value;
  const invalidCount =
    typeof invalidCountArg === 'number'
      ? invalidCountArg
      : rows.filter((r) => !isRowValid(r)).length;

  btnExport.disabled = rows.length === 0;

  const reasons = [];
  if (rows.length === 0) reasons.push('有効な配分対象SKUがありません。');
  if (!/^\d{4}-\d{2}$/.test(targetMonth)) reasons.push('対象月（YYYY-MM）を選択してください。');
  if (appState.unknownSkus.length > 0) reasons.push(`既存シート未登録の商品コードが ${appState.unknownSkus.length} 件あります。`);
  if (invalidCount > 0) reasons.push(`配分計が入荷数を超過している行が ${invalidCount} 件あります。`);
  if (appState.isCommittedCurrentBatch) reasons.push('この配分データは既に確定保存済みです（再実行する場合はCSVを再取込してください）。');

  if (reasons.length > 0 && (rows.length > 0 || appState.unknownSkus.length > 0)) {
    lockBox.textContent = '確定ボタンロック理由：' + reasons.join(' / ');
    lockBox.classList.remove('hidden');
  } else {
    lockBox.classList.add('hidden');
  }

  btnCommit.disabled = reasons.length > 0;
}

/* ==================== 確定保存 (GAS POST) ==================== */

async function handleCommitClick() {
  const targetMonth = document.getElementById('simTargetMonth').value;
  const rows = appState.simRows;

  // 最終不変条件アサーション
  for (const r of rows) {
    if (!isRowValid(r)) {
      alert(`不変条件エラー（SKU: ${r.sku_code}）：配分合計が入荷数を超えています。`);
      return;
    }
  }
  if (appState.unknownSkus.length > 0) {
    alert('未登録の商品コードが存在するため確定できません。');
    return;
  }

  if (!confirm(`対象月 ${targetMonth}（${rows.length} SKU / batch_id: ${appState.currentBatchId}）をスプレッドシートへ確定保存しますか？`)) {
    return;
  }

  const btn = document.getElementById('btnCommitAllocation');
  btn.disabled = true;
  btn.textContent = '保存中...';

  try {
    const payloadRows = rows.map((r) => ({
      sku_code: r.sku_code,
      incoming_qty: r.incoming_qty,
      reserve_qty: r.reserve_qty,
      wholesale_first_qty: r.wholesale_first_qty,
      event_qty: r.event_qty,
      web_qty: r.web_qty,
      consignment_qty: r.consignment_qty,
      wholesale_second_qty: r.wholesale_second_qty,
    }));

    const res = await callGasApi('commitAllocation', {
      batch_id: appState.currentBatchId,
      target_month: targetMonth,
      rows: payloadRows,
    });

    appState.isCommittedCurrentBatch = true;
    showGlobalAlert(
      `配分を確定保存しました（batch_id: ${res.batch_id} / ${res.inserted_rows}件 / ${res.executed_at}）。`,
      'success'
    );

    // 最新データ再読込（予備累計や履歴を即時反映）
    await loadInitialData();
  } catch (err) {
    showGlobalAlert(`確定保存エラー: ${err.message}`, 'danger');
  } finally {
    btn.textContent = '配分を確定して保存';
    updateCommitLockState();
  }
}

/* ==================== アラジン戻し用CSV出力 ==================== */

function handleExportReturnCsv() {
  const targetMonth = document.getElementById('simTargetMonth').value || '';
  const encodingType = document.getElementById('exportEncoding').value;
  const rows = appState.simRows;
  if (rows.length === 0) return;

  const lines = [['対象月', '商品コード', '部門', '配分数', '予備確保数']];

  for (const r of rows) {
    const depts = [
      { name: '卸受注(前半)', qty: r.wholesale_first_qty },
      { name: '自社催事', qty: r.event_qty },
      { name: '自社WEB', qty: r.web_qty },
      { name: '卸委託', qty: r.consignment_qty },
      { name: '卸受注(後半)', qty: r.wholesale_second_qty },
    ].filter((d) => d.qty > 0);

    if (depts.length > 0) {
      depts.forEach((d, idx) => {
        // 予備確保数は最初の部門行にのみ出力し、合算時の重複計上を防止
        const resQty = idx === 0 ? r.reserve_qty : 0;
        lines.push([targetMonth, r.sku_code, d.name, String(d.qty), String(resQty)]);
      });
    } else if (r.reserve_qty > 0) {
      lines.push([targetMonth, r.sku_code, '予備確保', '0', String(r.reserve_qty)]);
    }
  }

  const csvString = lines
    .map((cols) => cols.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  const fileName = `aladdin_allocation_${targetMonth || 'export'}.csv`;

  if (encodingType === 'sjis') {
    if (window.Encoding && typeof window.Encoding.convert === 'function') {
      const unicodeArray = window.Encoding.stringToCode(csvString);
      const sjisArray = window.Encoding.convert(unicodeArray, { to: 'SJIS', from: 'UNICODE' });
      const blob = new Blob([new Uint8Array(sjisArray)], { type: 'text/csv;charset=shift_jis' });
      triggerDownload(blob, fileName);
      return;
    }
    alert('Shift_JIS変換ライブラリが未読込（オフライン等）のため、UTF-8(BOM付き)で出力します。');
  }

  const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
  const blob = new Blob([bom, csvString], { type: 'text/csv;charset=utf-8' });
  triggerDownload(blob, fileName);
}

function triggerDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ==================== TAB 3: 配分履歴・ロールバック ==================== */

function initHistoryControls() {
  document.getElementById('btnRollbackLatest').addEventListener('click', handleRollbackClick);
}

function renderHistoryTable() {
  const tbody = document.getElementById('historyTableBody');
  const btnRollback = document.getElementById('btnRollbackLatest');
  const batches = appState.batches;

  btnRollback.disabled = batches.length === 0;

  if (batches.length === 0) {
    tbody.innerHTML = '<tr><td colspan="12" class="empty-cell">確定済みの配分履歴はありません。</td></tr>';
    return;
  }

  tbody.innerHTML = batches
    .map((b, idx) => {
      const latestBadge = idx === 0 ? ' <span class="badge badge-warn">最新</span>' : '';
      return `
        <tr>
          <td class="sku-code">${escapeHtml(b.batch_id)}${latestBadge}</td>
          <td>${escapeHtml(b.target_month)}</td>
          <td>${escapeHtml(b.executed_at)}</td>
          <td class="num">${b.sku_count.toLocaleString()}</td>
          <td class="num">${b.total_incoming.toLocaleString()}</td>
          <td class="num">${b.total_reserve.toLocaleString()}</td>
          <td class="num">${b.total_wholesale_first.toLocaleString()}</td>
          <td class="num">${b.total_event.toLocaleString()}</td>
          <td class="num">${b.total_web.toLocaleString()}</td>
          <td class="num">${b.total_consignment.toLocaleString()}</td>
          <td class="num">${b.total_wholesale_second.toLocaleString()}</td>
          <td class="num"><strong>${b.total_allocated.toLocaleString()}</strong></td>
        </tr>
      `;
    })
    .join('');
}

async function handleRollbackClick() {
  if (appState.batches.length === 0) return;
  const latest = appState.batches[0];

  const msg =
    `直近バッチを取り消して「配分履歴」から一括削除しますか？\n\n` +
    `batch_id: ${latest.batch_id}\n` +
    `対象月: ${latest.target_month}\n` +
    `実行日時: ${latest.executed_at}\n` +
    `削除行数: ${latest.sku_count}行`;

  if (!confirm(msg)) return;

  const btn = document.getElementById('btnRollbackLatest');
  btn.disabled = true;
  btn.textContent = 'ロールバック中...';

  try {
    const res = await callGasApi('rollbackLatestBatch', { batch_id: latest.batch_id });
    showGlobalAlert(
      `ロールバック完了：batch_id「${res.deleted_batch_id}」（${res.deleted_rows}行）を削除しました。`,
      'success'
    );
    await loadInitialData();
  } catch (err) {
    showGlobalAlert(`ロールバックエラー: ${err.message}`, 'danger');
  } finally {
    btn.textContent = '直近バッチの取消（ロールバック）';
  }
}

/* ==================== 共通UIヘルパー ==================== */

function showGlobalAlert(message, type = 'info') {
  const el = document.getElementById('globalAlert');
  el.className = `alert alert-${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
}

function clearGlobalAlert() {
  const el = document.getElementById('globalAlert');
  el.classList.add('hidden');
  el.textContent = '';
}

function escapeHtml(str) {
  return String(str === null || str === undefined ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
