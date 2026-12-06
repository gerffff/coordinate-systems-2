'use strict';

const RADAR_WS_URL = 'ws://localhost:21700';
const RADAR_CONFIG_URL = 'http://localhost:21700/config';
const SPEED_OF_LIGHT_M_S = 299_792_458;
const RADIAL_RANGE_KM = 150;
const TRAIL_ROTATIONS = 5;
const OPACITY_BY_AGE = [1, 0.76, 0.54, 0.34, 0.18];
const PLOT_CONFIG = {
  responsive: true,
  displaylogo: false,
  modeBarButtonsToRemove: ['select2d', 'lasso2d'],
  toImageButtonOptions: { format: 'png', filename: 'radar-screenshot', scale: 2 }
};

const elements = {
  connectButton: document.getElementById('connect-button'),
  disconnectButton: document.getElementById('disconnect-button'),
  connectionDot: document.getElementById('connection-dot'),
  connectionStatus: document.getElementById('connection-status'),
  messagesCount: document.getElementById('messages-count'),
  detectionsCount: document.getElementById('detections-count'),
  rotationsCount: document.getElementById('rotations-count'),
  angleValue: document.getElementById('angle-value'),
  lastMessage: document.getElementById('last-message'),
  configForm: document.getElementById('config-form'),
  applyConfigButton: document.getElementById('apply-config-button'),
  reloadConfigButton: document.getElementById('reload-config-button'),
  configStatus: document.getElementById('config-status'),
  measurementsPerRotation: document.getElementById('measurements-per-rotation'),
  rotationSpeed: document.getElementById('rotation-speed'),
  numberOfTargets: document.getElementById('number-of-targets'),
  targetSpeed: document.getElementById('target-speed')
};

const state = {
  socket: null,
  messages: 0,
  detectionsTotal: 0,
  completedRotations: 0,
  previousAngle: null,
  currentAngle: null,
  detections: [],
  chartReady: false
};

const chartLayout = {
  autosize: true,
  paper_bgcolor: '#111b2e',
  plot_bgcolor: '#111b2e',
  font: { family: 'Inter, Segoe UI, sans-serif', color: '#dce8f8', size: 11 },
  margin: { l: 48, r: 64, t: 24, b: 38 },
  showlegend: false,
  hoverlabel: { bgcolor: '#172b43', bordercolor: '#4b7199', font: { color: '#f2f7ff' } },
  coloraxis: {
    cmin: -10,
    cmax: 45,
    colorscale: 'Turbo',
    colorbar: {
      thickness: 12,
      len: 0.72,
      tickfont: { color: '#aabbd2', size: 10 },
      title: { text: 'Потужність, дБ', side: 'right', font: { color: '#dce8f8', size: 10 } },
      outlinecolor: '#40516a'
    }
  },
  polar: {
    bgcolor: '#0d1728',
    radialaxis: {
      range: [0, RADIAL_RANGE_KM],
      tickmode: 'linear',
      dtick: 25,
      ticksuffix: ' км',
      gridcolor: '#30435d',
      linecolor: '#526984',
      tickfont: { color: '#aabbd2', size: 10 },
      title: { text: 'Дальність, км', font: { color: '#c8d7e9', size: 10 } }
    },
    angularaxis: {
      direction: 'clockwise',
      rotation: 90,
      tickmode: 'linear',
      dtick: 30,
      ticksuffix: '°',
      gridcolor: '#30435d',
      linecolor: '#526984',
      tickfont: { color: '#aabbd2', size: 10 }
    }
  }
};

function setConnectionStatus(label, mode) {
  elements.connectionStatus.textContent = label;
  elements.connectionDot.className = `status-dot status-${mode}`;
}

function setMessage(element, message, kind = '') {
  element.textContent = message;
  element.classList.remove('success', 'error');
  if (kind) element.classList.add(kind);
}

function createEmptyTraces() {
  return Array.from({ length: TRAIL_ROTATIONS }, (_, age) => ({
    type: 'scatterpolar',
    mode: 'markers',
    name: `Вік ехо: ${age}`,
    r: [],
    theta: [],
    customdata: [],
    marker: {
      size: age === 0 ? 10 : 8,
      opacity: OPACITY_BY_AGE[age],
      color: [],
      coloraxis: 'coloraxis',
      line: { color: '#d8edff', width: age === 0 ? 0.7 : 0.35 }
    },
    hovertemplate:
      'Азимут: %{theta:.1f}°<br>' +
      'Дальність: %{r:.2f} км<br>' +
      'Потужність: %{customdata[0]:.4g} (відн.)<br>' +
      'Рівень: %{customdata[1]:.1f} дБ<br>' +
      'Час ехо: %{customdata[2]:.7f} с<extra></extra>'
  }));
}

async function initializeChart() {
  if (!window.Plotly) {
    setMessage(elements.lastMessage, 'Не вдалося завантажити Plotly. Перевірте підключення до інтернету та перезавантажте сторінку.', 'error');
    return;
  }
  await Plotly.newPlot('radar-chart', createEmptyTraces(), chartLayout, PLOT_CONFIG);
  state.chartReady = true;
}

function updateChart() {
  if (!state.chartReady) return;

  const traces = createEmptyTraces();
  const retained = [];

  for (const point of state.detections) {
    const age = state.completedRotations - point.rotation;
    if (age >= 0 && age < TRAIL_ROTATIONS) {
      const trace = traces[age];
      trace.r.push(point.rangeKm);
      trace.theta.push(point.angle);
      trace.marker.color.push(point.powerDb);
      trace.customdata.push([point.power, point.powerDb, point.timeSeconds]);
      retained.push(point);
    }
  }

  state.detections = retained;
  Plotly.react('radar-chart', traces, chartLayout, PLOT_CONFIG);
}

function updateMetrics() {
  elements.messagesCount.textContent = state.messages.toLocaleString('uk-UA');
  elements.detectionsCount.textContent = state.detectionsTotal.toLocaleString('uk-UA');
  elements.rotationsCount.textContent = state.completedRotations.toLocaleString('uk-UA');
  elements.angleValue.textContent = state.currentAngle === null ? '—' : `${state.currentAngle.toFixed(1)}°`;
}

function handleRadarMessage(rawMessage) {
  let data;
  try {
    data = JSON.parse(rawMessage);
  } catch (error) {
    console.warn('Отримано некоректне JSON-повідомлення:', error);
    setMessage(elements.lastMessage, 'Отримано повідомлення, яке не вдалося розібрати як JSON.', 'error');
    return;
  }

  const angle = Number(data.scanAngle);
  if (!Number.isFinite(angle)) {
    console.warn('У повідомленні відсутній коректний scanAngle:', data);
    return;
  }

  const normalizedAngle = ((angle % 360) + 360) % 360;
  if (state.previousAngle !== null && state.previousAngle - normalizedAngle > 180) {
    state.completedRotations += 1;
  }
  state.previousAngle = normalizedAngle;
  state.currentAngle = normalizedAngle;
  state.messages += 1;

  const echoes = Array.isArray(data.echoResponses) ? data.echoResponses : [];
  for (const echo of echoes) {
    const timeSeconds = Number(echo.time);
    const power = Number(echo.power);
    if (!Number.isFinite(timeSeconds) || timeSeconds < 0) continue;

    // time — це час проходження сигналу до цілі та назад, тому ділимо на 2.
    // Переводимо метри у кілометри.
    const rangeKm = (SPEED_OF_LIGHT_M_S * timeSeconds) / 2000;
    if (!Number.isFinite(rangeKm) || rangeKm < 0 || rangeKm > RADIAL_RANGE_KM) continue;

    const safePower = Number.isFinite(power) && power > 0 ? power : 0.000001;
    const powerDb = 10 * Math.log10(safePower);

    state.detections.push({
      angle: normalizedAngle,
      rangeKm,
      power: safePower,
      powerDb,
      timeSeconds,
      rotation: state.completedRotations
    });
    state.detectionsTotal += 1;
  }

  state.detections = state.detections.filter(
    point => state.completedRotations - point.rotation < TRAIL_ROTATIONS
  );

  updateMetrics();
  updateChart();
  setMessage(
    elements.lastMessage,
    `Останнє повідомлення: кут ${normalizedAngle.toFixed(1)}°, ехо-сигналів: ${echoes.length}. Порожній масив echoResponses є нормальним.`,
    'success'
  );
}

function connectToRadar() {
  if (state.socket && (state.socket.readyState === WebSocket.OPEN || state.socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  setConnectionStatus('Підключення…', 'connecting');
  elements.connectButton.disabled = true;
  setMessage(elements.lastMessage, `Підключення до ${RADAR_WS_URL}…`);

  let socket;
  try {
    socket = new WebSocket(RADAR_WS_URL);
  } catch (error) {
    elements.connectButton.disabled = false;
    setConnectionStatus('Помилка підключення', 'offline');
    setMessage(elements.lastMessage, `Не вдалося створити WebSocket: ${error.message}`, 'error');
    return;
  }
  state.socket = socket;

  socket.addEventListener('open', () => {
    setConnectionStatus('Підключено', 'online');
    elements.connectButton.disabled = true;
    elements.disconnectButton.disabled = false;
    setMessage(elements.lastMessage, 'WebSocket-з’єднання встановлено. Очікування вимірювань радара.', 'success');
  });

  socket.addEventListener('message', event => handleRadarMessage(event.data));

  socket.addEventListener('error', () => {
    setMessage(elements.lastMessage, 'Помилка WebSocket. Переконайтеся, що Docker-контейнер радара запущений.', 'error');
  });

  socket.addEventListener('close', () => {
    setConnectionStatus('Не підключено', 'offline');
    elements.connectButton.disabled = false;
    elements.disconnectButton.disabled = true;
    if (state.socket === socket) state.socket = null;
    setMessage(elements.lastMessage, 'WebSocket-з’єднання закрито. Перевірте емулятор і натисніть «Підключити».');
  });
}

function disconnectFromRadar() {
  if (state.socket) state.socket.close(1000, 'Відключення користувачем');
}

async function loadRadarConfig() {
  elements.reloadConfigButton.disabled = true;
  setMessage(elements.configStatus, 'Отримання параметрів від емулятора…');
  try {
    const response = await fetch(RADAR_CONFIG_URL, { method: 'GET', cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);

    if (Number.isFinite(Number(result.measurementsPerRotation))) elements.measurementsPerRotation.value = result.measurementsPerRotation;
    if (Number.isFinite(Number(result.rotationSpeed))) elements.rotationSpeed.value = result.rotationSpeed;
    if (Number.isFinite(Number(result.numberOfTargets))) elements.numberOfTargets.value = result.numberOfTargets;
    if (Number.isFinite(Number(result.targetSpeed))) elements.targetSpeed.value = result.targetSpeed;

    setMessage(elements.configStatus, 'Поточні параметри успішно отримано від емулятора.', 'success');
  } catch (error) {
    setMessage(
      elements.configStatus,
      `Не вдалося отримати конфігурацію: ${error.message}. Переконайтеся, що Docker працює. Якщо у консолі браузера є CORS-помилка, див. примітку в README.`,
      'error'
    );
  } finally {
    elements.reloadConfigButton.disabled = false;
  }
}

function readAndValidateConfig() {
  const config = {
    measurementsPerRotation: Number(elements.measurementsPerRotation.value),
    rotationSpeed: Number(elements.rotationSpeed.value),
    numberOfTargets: Number(elements.numberOfTargets.value),
    targetSpeed: Number(elements.targetSpeed.value)
  };

  const rules = [
    ['measurementsPerRotation', 1, 360, true],
    ['rotationSpeed', 0.1, 60, false],
    ['numberOfTargets', 1, 50, true],
    ['targetSpeed', 0, 20000, false]
  ];

  for (const [key, min, max, integerOnly] of rules) {
    const value = config[key];
    if (!Number.isFinite(value) || value < min || value > max || (integerOnly && !Number.isInteger(value))) {
      throw new Error(`Параметр ${key}: значення має бути ${integerOnly ? 'цілим числом ' : ''}від ${min} до ${max}.`);
    }
  }
  return config;
}

async function applyRadarConfig(event) {
  event.preventDefault();
  let config;
  try {
    config = readAndValidateConfig();
  } catch (error) {
    setMessage(elements.configStatus, error.message, 'error');
    return;
  }

  elements.applyConfigButton.disabled = true;
  setMessage(elements.configStatus, 'Надсилання нових параметрів…');
  try {
    const response = await fetch(RADAR_CONFIG_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config)
    });

    let result = {};
    const responseText = await response.text();
    try { result = responseText ? JSON.parse(responseText) : {}; } catch { result = { message: responseText }; }

    if (!response.ok) {
      throw new Error(result.message || result.error || `HTTP ${response.status}`);
    }
    setMessage(elements.configStatus, 'Параметри успішно змінено. Емулятор застосував нові налаштування.', 'success');
  } catch (error) {
    setMessage(
      elements.configStatus,
      `Не вдалося змінити параметри: ${error.message}. Перевірте Docker та повідомлення в консолі браузера.`,
      'error'
    );
  } finally {
    elements.applyConfigButton.disabled = false;
  }
}

async function startApplication() {
  await initializeChart();
  elements.connectButton.addEventListener('click', connectToRadar);
  elements.disconnectButton.addEventListener('click', disconnectFromRadar);
  elements.configForm.addEventListener('submit', applyRadarConfig);
  elements.reloadConfigButton.addEventListener('click', loadRadarConfig);
  loadRadarConfig();
}

startApplication().catch(error => {
  console.error('Помилка ініціалізації застосунку:', error);
  setMessage(elements.lastMessage, `Помилка ініціалізації: ${error.message}`, 'error');
});
