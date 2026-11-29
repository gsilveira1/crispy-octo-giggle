import type { GameAction, GameInput } from "./actions";
import "./touch.css";

/** O que os botões de habilidade mostram: ícone, nome, recarga (0..1) e se sai encadeada. */
export type SkillView = { icon: string; name: string; cd: number; linked: boolean };

/**
 * Posição dos botões da direita, em px (antes da escala), a partir do centro do botão de golpe:
 * ângulo (graus, 180 = à esquerda, 90 = acima) e raio.
 */
const LAYOUT: { a: GameAction; ang: number; r: number; size: number }[] = [
  { a: "attackD", ang: 185, r: 104, size: 66 },
  { a: "skill1", ang: 150, r: 106, size: 56 },
  { a: "skill2", ang: 117, r: 106, size: 56 },
  { a: "skill3", ang: 84, r: 106, size: 56 },
  { a: "dodge", ang: 178, r: 182, size: 54 },
  { a: "jump", ang: 155, r: 182, size: 54 },
  { a: "skill4", ang: 132, r: 182, size: 54 },
];
const ATTACK_SIZE = 86;
/** Raio do joystick (px, antes da escala). */
const STICK_R = 58;
/** Segurar o golpe repete o clique nesse intervalo (s), para os combos de E saírem sem martelar. */
const HOLD_REPEAT_S = 0.34;
/** Sensibilidade do arrasto para girar a câmera (rad por px). */
const DRAG_YAW = 0.0065;

const ICONS: Partial<Record<GameAction, [string, string]>> = {
  attackE: ["⚔", "E"],
  attackD: ["✊", "D"],
  dodge: ["↻", "Esquiva"],
  jump: ["⤒", "Pular"],
};

/**
 * Controles na tela para celular e tablet: joystick que aparece onde o polegar esquerdo toca,
 * botões de golpe (E e D, os mesmos botões do mouse, então os combos são os mesmos), habilidades,
 * pulo e esquiva à direita; arrastar o mundo gira a câmera e a pinça aproxima.
 */
export class TouchControls {
  readonly el = document.createElement("div");
  private zone: HTMLElement;
  private base: HTMLElement;
  private knob: HTMLElement;
  private act: HTMLElement;
  private buttons = new Map<GameAction, HTMLButtonElement>();
  private stickId?: number;
  private origin = { x: 0, y: 0 };
  private scale = 1;
  /** Escala usada de fato (a da configuração, encolhida em tela pequena). */
  private eff = 1;
  private hold?: { id: number; t: number };
  private cam = new Map<number, { x: number; y: number }>();
  private pinch = 0;

  constructor(
    private input: GameInput,
    canvas: HTMLCanvasElement,
    private opts: { cameraEnabled: () => boolean },
  ) {
    this.el.id = "touch";
    this.el.innerHTML = `
      <div class="t-zone"></div>
      <div class="t-stick"><i></i></div>
      <div class="t-top">
        <button data-t="pause" aria-label="Pausa">❚❚</button>
        <button data-t="zoomToggle" aria-label="Zoom">⤢</button>
        ${document.fullscreenEnabled ? `<button data-t="fullscreen" aria-label="Tela cheia">⛶</button>` : ""}
      </div>
      <div class="t-act"></div>`;
    this.zone = this.el.querySelector(".t-zone")!;
    this.base = this.el.querySelector(".t-stick")!;
    this.knob = this.base.querySelector("i")!;
    this.act = this.el.querySelector(".t-act")!;
    for (const a of ["attackE", ...LAYOUT.map((l) => l.a)] as GameAction[]) {
      const b = document.createElement("button");
      b.className = `t-btn ${a.startsWith("skill") ? "skill" : a.startsWith("attack") ? "attack" : "move"}`;
      b.dataset.t = a;
      const [ico, lbl] = ICONS[a] ?? ["", a.slice(-1)];
      b.innerHTML = `<span class="ico">${ico}</span><small>${lbl}</small><i class="cd"></i>`;
      this.act.appendChild(b);
      this.buttons.set(a, b);
    }
    document.body.appendChild(this.el);
    this.layout();

    // Botões: agem no toque (não no clique, que atrasa e some no multitoque).
    this.el.querySelectorAll<HTMLButtonElement>("button[data-t]").forEach((b) => {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        b.classList.add("down");
        const t = b.dataset.t!;
        if (t === "fullscreen") return void this.fullscreen();
        input.emit(t as GameAction);
        if (t === "attackE") this.hold = { id: e.pointerId, t: HOLD_REPEAT_S };
      });
      const up = (e: PointerEvent) => {
        b.classList.remove("down");
        if (this.hold?.id === e.pointerId) this.hold = undefined;
      };
      b.addEventListener("pointerup", up);
      b.addEventListener("pointercancel", up);
      b.addEventListener("pointerleave", up);
      b.addEventListener("contextmenu", (e) => e.preventDefault());
    });

    // Joystick flutuante: nasce onde o polegar encosta.
    this.zone.addEventListener("pointerdown", (e) => {
      if (this.stickId !== undefined) return;
      e.preventDefault();
      this.zone.setPointerCapture(e.pointerId);
      this.stickId = e.pointerId;
      const r = STICK_R * this.eff;
      this.origin = { x: Math.max(e.clientX, r + 8), y: Math.min(e.clientY, innerHeight - r - 8) };
      this.base.style.left = `${this.origin.x}px`;
      this.base.style.top = `${this.origin.y}px`;
      this.base.classList.add("on");
      this.moveStick(e);
    });
    this.zone.addEventListener("pointermove", (e) => {
      if (e.pointerId === this.stickId) this.moveStick(e);
    });
    const endStick = (e: PointerEvent) => {
      if (e.pointerId !== this.stickId) return;
      this.stickId = undefined;
      input.stick.set(0, 0);
      this.knob.style.transform = "";
      this.base.classList.remove("on");
      this.base.style.left = this.base.style.top = "";
    };
    this.zone.addEventListener("pointerup", endStick);
    this.zone.addEventListener("pointercancel", endStick);

    // Câmera: um dedo arrastando no mundo gira, dois dedos em pinça aproximam.
    canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch" || !opts.cameraEnabled()) return;
      canvas.setPointerCapture(e.pointerId);
      this.cam.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.pinch = this.pinchDist();
    });
    canvas.addEventListener("pointermove", (e) => {
      const prev = this.cam.get(e.pointerId);
      if (!prev) return;
      if (this.cam.size === 1) input.yawDelta -= (e.clientX - prev.x) * DRAG_YAW;
      prev.x = e.clientX;
      prev.y = e.clientY;
      if (this.cam.size >= 2) {
        const d = this.pinchDist();
        if (this.pinch > 0 && d > 0) input.zoomMul *= this.pinch / d;
        this.pinch = d;
      }
    });
    const endCam = (e: PointerEvent) => {
      this.cam.delete(e.pointerId);
      this.pinch = this.pinchDist();
    };
    canvas.addEventListener("pointerup", endCam);
    canvas.addEventListener("pointercancel", endCam);
    // iOS: impede a pinça de dar zoom na página.
    document.addEventListener("gesturestart", (e) => e.preventDefault());
    addEventListener("resize", () => this.layout());
  }

  /** Tamanho dos botões (configuração). */
  setScale(s: number) {
    this.scale = s;
    this.layout();
  }

  /** Por quadro: repete o golpe segurado e mostra recarga e encadeamento das habilidades. */
  update(dt: number, skills: SkillView[], alive: boolean) {
    if (this.hold) {
      this.hold.t -= dt;
      if (this.hold.t <= 0) {
        this.hold.t = HOLD_REPEAT_S;
        this.input.emit("attackE");
      }
    }
    skills.forEach((s, i) => {
      const b = this.buttons.get(`skill${i + 1}` as GameAction);
      if (!b) return;
      if (b.dataset.icon !== s.icon) {
        b.dataset.icon = s.icon;
        b.querySelector(".ico")!.textContent = s.icon;
        b.querySelector("small")!.textContent = s.name;
      }
      (b.querySelector(".cd") as HTMLElement).style.setProperty("--p", `${s.cd * 360}deg`);
      b.classList.toggle("linked", s.cd <= 0 && s.linked);
    });
    this.el.classList.toggle("dead", !alive);
  }

  private moveStick(e: PointerEvent) {
    const r = STICK_R * this.eff;
    let dx = e.clientX - this.origin.x;
    let dy = e.clientY - this.origin.y;
    const l = Math.hypot(dx, dy);
    if (l > r) {
      dx *= r / l;
      dy *= r / l;
    }
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    // Zona morta pequena, para o polegar parado não andar.
    const m = Math.min(1, l / r);
    this.input.stick.set(dx / r, dy / r);
    if (m < 0.15) this.input.stick.set(0, 0);
  }

  private pinchDist() {
    if (this.cam.size < 2) return 0;
    const [a, b] = [...this.cam.values()];
    return Math.hypot(a!.x - b!.x, a!.y - b!.y);
  }

  /** Põe os botões em arco em volta do golpe principal, ajustando a escala para caber na tela. */
  private layout() {
    // Em tela baixa (celular deitado) os botões encolhem para não cobrir o personagem.
    const fit = Math.min(1, innerHeight / 430, innerWidth / 380);
    const s = this.scale * Math.max(0.62, fit);
    this.el.style.setProperty("--s", String(s));
    const place = (b: HTMLElement, cx: number, cy: number, size: number) => {
      b.style.width = b.style.height = `${size * s}px`;
      b.style.right = `${(cx - size / 2) * s}px`;
      b.style.bottom = `${(cy - size / 2) * s}px`;
    };
    const ex = 22 + ATTACK_SIZE / 2;
    const ey = 22 + ATTACK_SIZE / 2;
    place(this.buttons.get("attackE")!, ex, ey, ATTACK_SIZE);
    for (const l of LAYOUT) {
      const a = (l.ang * Math.PI) / 180;
      place(this.buttons.get(l.a)!, ex - Math.cos(a) * l.r, ey + Math.sin(a) * l.r, l.size);
    }
    this.base.style.width = this.base.style.height = `${STICK_R * 2 * s}px`;
    this.eff = s;
  }

  private fullscreen() {
    const doc = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else
      void doc
        .requestFullscreen({ navigationUI: "hide" })
        .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape"))
        .catch(() => {});
  }
}
