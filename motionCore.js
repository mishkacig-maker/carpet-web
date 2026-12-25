export const DEFAULTS = { brake: 0.4, accel: 0.3, turn: 0.22, bump: 0.35 };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const len = (a) => Math.sqrt(dot(a, a));
const norm = (a) => mul(a, 1 / Math.max(len(a), 1e-6));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export class MotionCore {
    constructor(onEvent) {
        this.th = { ...DEFAULTS };
        this.lon = 0;
        this.lat = 0;
        this.speed = 0; // g, g, м/с
        this.g = null;
        this.h = [0, 0, 0]; // сглаженное горизонтальное ускорение
        this.learn = [0, 0, 0]; // копилка направления «вперёд» по GPS
        this.moved = 0;
        this.t = 0;
        this.settleUntil = 1.5;
        this.hold = {};
        this.armed = { brake: true, accel: true, turn: true, bump: true };
        this.quietUntil = {};
        this.gps = null;
        this.yaw = 0;
        this.hasSpeed = false;
        this.onEvent = onEvent;
    }
    /** Машина стоит: быстро заново найти «вниз» и забыть старое направление. */
    calibrate() { this.g = null; this.learn = [0, 0, 0]; this.moved = 0; this.settleUntil = this.t + 1; }
    /** Вперёд: по умолчанию экран смотрит на водителя, дальше уточняем по GPS. */
    forward(up) {
        const flat = (v) => add(v, up, -dot(v, up));
        let base = flat([0, 0, -1]);
        if (len(base) < 0.25)
            base = flat([0, 1, 0]); // телефон лежит плашмя
        base = norm(base);
        const l = flat(this.learn);
        if (this.moved < 3 || len(l) < 1e-3)
            return base;
        return norm(l);
    }
    onGps(speedMs, tSec) {
        const p = this.gps;
        this.speed = Math.max(0, speedMs);
        this.hasSpeed = true;
        if (p && p.n > 5) {
            const dt = tSec - p.t;
            if (dt > 0.4 && dt < 4) {
                const a = (this.speed - p.v) / dt / 9.81;
                // учимся только на явном разгоне/торможении по прямой
                if (Math.abs(a) > 0.08 && Math.abs(this.yaw) < 0.08) {
                    this.learn = add(mul(this.learn, 0.9), mul(p.h, 1 / p.n), a);
                    this.moved += Math.min(1, Math.abs(a) * 6);
                }
            }
        }
        this.gps = { v: this.speed, t: tSec, h: [0, 0, 0], n: 0 };
    }
    /** a — g, gyro — рад/с, dt — сек */
    onImu(a, gyro, dt) {
        dt = Math.min(Math.max(dt, 0.001), 0.1);
        this.t += dt;
        if (!this.g)
            this.g = a;
        const spin = len(gyro);
        if (spin > 1.8)
            this.settleUntil = this.t + 1.2; // телефон взяли в руку
        const settling = this.t < this.settleUntil;
        const still = this.hasSpeed && this.speed < 0.5 && spin < 0.05;
        const up0 = norm(this.g), l0 = add(a, this.g, -1), h0 = add(l0, up0, -dot(l0, up0));
        // «вниз» уточняем медленно и почти не трогаем во время манёвра; уклон дороги уходит сам
        const tau = settling ? 0.25 : still && len(h0) < 0.08 ? 1.5 : still ? 20 : len(h0) < 0.12 && Math.abs(this.yaw) < 0.06 ? 6 : 60;
        this.g = add(mul(this.g, 1 - Math.min(1, dt / tau)), a, Math.min(1, dt / tau));
        const up = norm(this.g), lin = add(a, this.g, -1), v = dot(lin, up), h = add(lin, up, -v);
        this.h = add(mul(this.h, 1 - dt / (0.12 + dt)), h, dt / (0.12 + dt));
        if (this.gps) {
            this.gps.h = add(this.gps.h, h);
            this.gps.n++;
        }
        const k = dt / (0.2 + dt);
        this.yaw += (dot(gyro, up) - this.yaw) * k; // >0 — влево
        const f = this.forward(up), r = cross(f, up);
        this.lon = dot(this.h, f);
        let lat = dot(this.h, r);
        if (this.hasSpeed && this.speed > 3) {
            // поворот подтверждаем гироскопом: v·ω — это то же самое ускорение, но без вибраций и наклонов
            const c = (-this.yaw * this.speed) / 9.81;
            lat = c * lat > 0 ? Math.sign(c) * Math.min(Math.abs(c), Math.abs(lat) * 1.6) : 0;
        }
        this.lat = lat;
        if (settling) {
            this.lon = this.lat = 0;
            this.hold = {};
            return;
        }
        const T = this.th;
        this.check('brake', -this.lon, T.brake, 0.10, dt, 'hard_brake');
        this.check('accel', this.lon, T.accel, 0.25, dt, 'hard_accel');
        this.check('turn', Math.abs(this.lat), T.turn, 0.25, dt, this.lat > 0 ? 'turn_right' : 'turn_left');
        if (!this.hasSpeed || this.speed > 1.5)
            this.check('bump', Math.abs(v), T.bump, 0.03, dt, 'bump');
    }
    /** порог + выдержка + гистерезис + пауза */
    check(k, x, th, need, dt, e) {
        if (x < th * 0.55)
            this.armed[k] = true;
        this.hold[k] = x >= th ? (this.hold[k] || 0) + dt : 0;
        if (this.hold[k] < need || !this.armed[k] || this.t < (this.quietUntil[k] || 0))
            return;
        this.armed[k] = false;
        this.quietUntil[k] = this.t + 3;
        this.onEvent(e);
    }
}
