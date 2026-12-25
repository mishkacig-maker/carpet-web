// Датчики, GPS и погода для браузера. Плеер общается с этим файлом так же, как с приложением.
import { MotionCore, DEFAULTS } from './motionCore.js';
const $ = (i) => document.getElementById(i), iOS = /iPhone|iPad|iPod/.test(navigator.userAgent), G = 9.80665;
const pet = () => window.carpet;
const load = () => { try { return JSON.parse(localStorage.getItem('carpet.th')) || {}; } catch { return {}; } };
const core = new MotionCore((e) => pet()?.event(e));
Object.assign(core.th, DEFAULTS, load());
let samples = 0, place = null, nextWeather = 0, lock = null, gyro = null, last = 0, started = false;

const inbox = (m) => {
  if (m.type === 'gps') startGps(true);
  if (m.type === 'calibrate') core.calibrate();
  if (m.type === 'threshold') { core.th[m.key] = m.value; try { localStorage.setItem('carpet.th', JSON.stringify(core.th)); } catch {} }
  if (m.type === 'ready') for (const k in core.th) { const i = $('th-' + k); if (i) { i.value = core.th[k]; i.nextElementSibling.textContent = (+i.value).toFixed(2); } }
};
window.__pending.splice(0).forEach(inbox); window.__inbox = inbox;

function onMotion(e) {
  const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
  samples++; const s = (iOS ? -1 : 1) / G, now = e.timeStamp / 1000, dt = last ? now - last : 0.016; last = now;
  const r = e.rotationRate, d = Math.PI / 180;
  const w = gyro && gyro.x != null ? [gyro.x, gyro.y, gyro.z] : r && r.alpha != null ? [r.alpha * d, r.beta * d, r.gamma * d] : [0, 0, 0];
  core.onImu([a.x * s, a.y * s, a.z * s], w, dt);
}
async function awake() { try { if (!document.hidden) lock = await navigator.wakeLock?.request('screen'); } catch {} }

let watch = null, path = [], fixAt = 0, startAt = 0;
const diag = { perm: '?', n: 0, acc: null, raw: null, calc: null, err: '' };
// скорость по пройденному пути: берём отрезок 3–12 с, чтобы погрешность места не съедала медленную езду
function byPath(t, y, x, acc) {
  path = path.filter((q) => t - q.t < 12 && t > q.t); let v = null;
  const q = path.find((q) => t - q.t >= 3) && path[0], k = Math.PI / 180 * 6371000;
  if (q && acc < 100) {
    const d = Math.hypot((y - q.y) * k, (x - q.x) * k * Math.cos(y * Math.PI / 180));
    v = d < Math.max(6, Math.min(acc, q.acc) * 0.8) ? 0 : d / (t - q.t); if (v > 70) v = null;
  }
  path.push({ t, y, x, acc }); return v;
}
function showDiag() {
  const e = $('diag'); if (!e) return;
  const f = (v) => v == null ? 'нет' : Math.round(v * 3.6) + ' км/ч';
  e.textContent = `v5 · разрешение: ${{ granted: 'есть', denied: 'ЗАПРЕЩЕНО', prompt: 'не спрошено' }[diag.perm] || diag.perm} · сигналов: ${diag.n}` +
    (fixAt ? ` · последний ${Math.round((Date.now() - fixAt) / 1000)} с назад · точность ${Math.round(diag.acc)} м · от телефона: ${f(diag.raw)} · по пути: ${f(diag.calc)}` : '') + (diag.err ? ` · ошибка: ${diag.err}` : '') + ` · датчики: ${samples ? 'есть' : 'нет'}`;
}
function onFix(p) {
  const c = p.coords, t = p.timestamp / 1000;
  place = [c.latitude, c.longitude]; fixAt = Date.now(); diag.n++; diag.err = ''; diag.acc = c.accuracy;
  diag.raw = c.speed == null || Number.isNaN(c.speed) ? null : c.speed; diag.calc = byPath(t, c.latitude, c.longitude, c.accuracy);
  let v = diag.raw;
  if (v == null || (v < 0.5 && diag.calc > 3)) v = diag.calc;   // телефон молчит или врёт про ноль
  if (v != null) core.onGps(v, t);
  pet()?.gps(c.accuracy > 150 && diag.raw == null ? 'rough' : 'ok'); weather(); showDiag();
}
function startGps(byUser) {
  if (!navigator.geolocation) return pet()?.gps('off');
  if (watch != null) navigator.geolocation.clearWatch(watch);
  startAt = Date.now(); if (!fixAt || byUser) pet()?.gps('wait');
  navigator.permissions?.query({ name: 'geolocation' }).then((q) => { diag.perm = q.state; q.onchange = () => { diag.perm = q.state; if (q.state === 'granted') startGps(); showDiag(); }; showDiag(); }).catch(() => {});
  watch = navigator.geolocation.watchPosition(onFix, (e) => {
    diag.err = ['', 'нет разрешения', 'место недоступно', 'долго нет сигнала'][e.code] || e.message; showDiag();
    if (e.code !== 1) return;
    pet()?.gps('off'); watch = null;
    pet()?.say(diag.perm === 'denied' ? 'Место запрещено: разреши в настройках сайта' : 'Убери кружок Uber и нажми «Включить скорость»');
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
}

async function weather() {
  if (!place || Date.now() < nextWeather) return;
  nextWeather = Date.now() + 30 * 60e3;
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place[0].toFixed(2)}&longitude=${place[1].toFixed(2)}&current=temperature_2m,weather_code&daily=sunrise,sunset&timeformat=unixtime&timezone=auto&forecast_days=1`);
    if (!r.ok) throw 0;
    const j = await r.json(), c = j.current.weather_code, n = Date.now() / 1000, up = j.daily.sunrise[0], dn = j.daily.sunset[0];
    pet()?.ambient({ temp: Math.round(j.current.temperature_2m),
      time: n < up - 1200 || n > dn + 1800 ? 'night' : n > dn - 3600 || n < up + 1800 ? 'sunset' : 'day',
      weather: c >= 95 ? 'storm' : (c >= 71 && c <= 77) || c === 85 || c === 86 ? 'snow' : c >= 51 ? 'rain' : 'clear' });
  } catch { nextWeather = Date.now() + 2 * 60e3; }
}

$('go').onclick = async () => {
  if (started) return; started = true;
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  try { if (window.DeviceMotionEvent?.requestPermission) await DeviceMotionEvent.requestPermission(); } catch {}
  addEventListener('devicemotion', onMotion);
  try { gyro = new Gyroscope({ frequency: 50, referenceFrame: 'device' }); gyro.onerror = () => { gyro = null; }; gyro.start(); } catch { gyro = null; }
  startGps();
  awake(); document.addEventListener('visibilitychange', awake);
  setInterval(() => pet()?.motion(+core.lon.toFixed(3), +core.lat.toFixed(3), Math.round(core.speed * 3.6)), 50);
  setInterval(() => {
    weather(); showDiag();
    if (fixAt && Date.now() - fixAt > 12000) { pet()?.gps('wait'); core.speed = 0; }
    if (watch != null && Date.now() - Math.max(fixAt, startAt) > 25000) startGps();   // приёмник завис: перезапускаем
  }, 2000);
  setTimeout(() => { if (!samples) pet()?.say('Браузер не отдаёт датчики'); }, 4000);
  $('intro').remove();
};
window.__core = core;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
