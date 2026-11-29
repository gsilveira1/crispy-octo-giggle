import * as THREE from "three";

/**
 * Camada de ações: o jogo não lê teclas nem toques, lê ações.
 * Teclado + mouse (`keyboard.ts`) e controles na tela (`touch.ts`) alimentam o mesmo `GameInput`,
 * então combos, encadeamento e regras do combate são os mesmos nos dois.
 */
export type GameAction =
  | "attackE" | "attackD"
  | "skill1" | "skill2" | "skill3" | "skill4"
  | "jump" | "dodge"
  | "camLeft" | "camRight" | "zoomToggle"
  | "map" | "streets" | "pause"
  | "phase" | "cerracao";

export type InputMode = "mouse" | "touch";

export class GameInput {
  /** Pedido de movimento do teclado, em coordenadas da tela (x para a direita, y para baixo). */
  readonly keyMove = new THREE.Vector2();
  /** Pedido de movimento do joystick na tela (comprimento até 1). */
  readonly stick = new THREE.Vector2();
  /** Correr segurado no teclado. */
  runHeld = false;
  /** Mira do mouse na tela (coordenadas normalizadas −1..1). Sem mouse, a mira é automática. */
  readonly pointer = new THREE.Vector2();
  /** Giro e zoom pedidos desde o último quadro (arrastar, pinça, roda). O laço principal consome. */
  yawDelta = 0;
  zoomMul = 1;
  /** Qual controle o jogador está usando agora; muda sozinho no modo automático. */
  mode: InputMode = "mouse";
  private handlers = new Map<GameAction, Set<() => void>>();
  private modeListeners: ((m: InputMode) => void)[] = [];

  on(action: GameAction, fn: () => void) {
    let set = this.handlers.get(action);
    if (!set) this.handlers.set(action, (set = new Set()));
    set.add(fn);
  }

  emit(action: GameAction) {
    this.handlers.get(action)?.forEach((fn) => fn());
  }

  onMode(fn: (m: InputMode) => void) {
    this.modeListeners.push(fn);
    fn(this.mode);
  }

  setMode(m: InputMode) {
    if (m === this.mode) return;
    this.mode = m;
    this.release();
    for (const fn of this.modeListeners) fn(m);
  }

  /** Movimento pedido (teclado ou joystick), em coordenadas da tela, comprimento até 1. */
  move(out: THREE.Vector2) {
    out.copy(this.keyMove).add(this.stick);
    if (out.lengthSq() > 1) out.normalize();
    return out;
  }

  /** Correr: Shift segurado, ou o joystick empurrado até a borda. */
  get run() {
    return this.runHeld || this.stick.length() > 0.92;
  }

  /** Solta tudo que estava segurado (troca de tela, aba perdeu o foco). */
  release() {
    this.keyMove.set(0, 0);
    this.stick.set(0, 0);
    this.runHeld = false;
  }

  /** Giro e zoom acumulados; zera depois de ler. */
  takeCamera() {
    const r = { yaw: this.yawDelta, zoom: this.zoomMul };
    this.yawDelta = 0;
    this.zoomMul = 1;
    return r;
  }
}

/** Aparelho de toque como controle principal (celular, tablet). `?toque=1` / `?toque=0` forçam. */
export function prefersTouch() {
  const q = new URLSearchParams(location.search).get("toque");
  if (q === "1") return true;
  if (q === "0") return false;
  return matchMedia("(pointer: coarse)").matches || (navigator.maxTouchPoints > 0 && !matchMedia("(hover: hover)").matches);
}

/**
 * Mira sem mouse: a cria viva mais perto (até 8 m), preferindo as que estão na direção
 * do joystick ou para onde o personagem olha. Sem cria perto, golpeia para a frente.
 */
export function autoAim(
  out: THREE.Vector3,
  from: THREE.Vector3,
  facing: number,
  moveDir: THREE.Vector2,
  enemies: { alive: boolean; pos: THREE.Vector3 }[],
) {
  const fx = moveDir.lengthSq() > 0.01 ? moveDir.x : Math.sin(facing);
  const fz = moveDir.lengthSq() > 0.01 ? moveDir.y : Math.cos(facing);
  const fl = Math.hypot(fx, fz) || 1;
  let best: THREE.Vector3 | undefined;
  let bestScore = Infinity;
  for (const e of enemies) {
    if (!e.alive) continue;
    const dx = e.pos.x - from.x;
    const dz = e.pos.z - from.z;
    const d = Math.hypot(dx, dz);
    if (d > 8 || d < 1e-3) continue;
    // Ângulo pesa: uma cria a 4 m à frente ganha de uma a 3 m atrás.
    const cos = (dx * fx + dz * fz) / (d * fl);
    const score = d * (1.6 - cos * 0.6);
    if (score < bestScore) [best, bestScore] = [e.pos, score];
  }
  if (best) return out.set(best.x, 0, best.z);
  return out.set(from.x + (fx / fl) * 3, 0, from.z + (fz / fl) * 3);
}
