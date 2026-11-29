import type { GameAction, GameInput } from "./actions";

/**
 * Teclado e mouse → ações. Lê os códigos padrão: as teclas trocadas nas configurações já chegam
 * traduzidas pela casca (`ui/shell.ts`).
 */
const KEY_ACTIONS: Record<string, GameAction> = {
  Space: "jump",
  KeyF: "dodge",
  KeyQ: "camLeft",
  KeyE: "camRight",
  KeyZ: "zoomToggle",
  KeyM: "map",
  KeyN: "streets",
  KeyT: "phase",
  KeyC: "cerracao",
  Digit1: "skill1",
  Digit2: "skill2",
  Digit3: "skill3",
  Digit4: "skill4",
  Numpad1: "skill1",
  Numpad2: "skill2",
  Numpad3: "skill3",
  Numpad4: "skill4",
};
const MOVE_KEYS = ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

export function installKeyboardMouse(input: GameInput, canvas: HTMLCanvasElement, opts: { mapOpen: () => boolean }) {
  const keys = new Set<string>();
  const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  const refresh = () => {
    const has = (...c: string[]) => c.some((k) => keys.has(k));
    input.keyMove.set((has("KeyD", "ArrowRight") ? 1 : 0) - (has("KeyA", "ArrowLeft") ? 1 : 0), (has("KeyS", "ArrowDown") ? 1 : 0) - (has("KeyW", "ArrowUp") ? 1 : 0));
    input.runHeld = has("ShiftLeft", "ShiftRight");
  };
  addEventListener("keydown", (e) => {
    if (typing(e)) return;
    // Com o mapa grande aberto, WASD não anda (o mapa usa o teclado).
    if (!(opts.mapOpen() && MOVE_KEYS.includes(e.code))) keys.add(e.code);
    refresh();
    if (e.code === "Space") e.preventDefault();
    if (e.repeat) return;
    const a = KEY_ACTIONS[e.code];
    if (!a) return;
    // Com o mapa aberto só valem as teclas que não mexem no personagem.
    if (opts.mapOpen() && !["map", "streets", "phase", "cerracao", "zoomToggle"].includes(a)) return;
    input.emit(a);
  });
  addEventListener("keyup", (e) => {
    keys.delete(e.code);
    refresh();
  });
  addEventListener("blur", () => {
    keys.clear();
    input.release();
  });

  canvas.addEventListener("wheel", (e) => {
    // Perto o passo é fino; longe o laço principal aumenta o passo.
    input.zoomMul *= e.deltaY > 0 ? 1.1 : 1 / 1.1;
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  const setPointer = (e: PointerEvent) => input.pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  canvas.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") return;
    setPointer(e);
    if (e.button === 0) input.emit("attackE");
    else if (e.button === 2) input.emit("attackD");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "touch") setPointer(e);
  });
}
