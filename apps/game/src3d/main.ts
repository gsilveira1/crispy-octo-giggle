import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { TileManifest } from "@bigriver/shared";
import { occlusion, setWindowGlow } from "./world/buildings";
import { Chunks3D } from "./world/chunks";
import { Combat } from "./combat/combat";
import { Player } from "./world/player";
import { loadModel } from "./world/models";
import { Survivors } from "./world/npcs";
import { KINDS } from "./combat/enemies";
import { hash, radialTexture } from "./world/util";
import { setLampGlow } from "./world/props";
import { Sky } from "./world/sky";
import { CityImage, Markers, streetAnchors, type MapState } from "./ui/citymap";
import { BigMap, Minimap } from "./ui/minimap";
import { MarkerBeacons, StreetLabels } from "./ui/worldlabels";
import { PHASE_LABEL } from "@bigriver/shared";
import { GameShell } from "./ui/shell";
import { isMobileDevice } from "./ui/settings";
import { GameInput, autoAim, prefersTouch } from "./input/actions";
import { installKeyboardMouse } from "./input/keyboard";
import { TouchControls } from "./input/touch";

const city = new URLSearchParams(location.search).get("city") ?? "taquara";
const FOG = 0x161d29;
/** Inclinação da câmera em relação ao chão (90° = vista de cima). */
const PITCH = THREE.MathUtils.degToRad(62);
/** Quantas luzes de poste reais acompanham o jogador; o resto é só a poça de luz pintada. */
const LAMP_LIGHTS = 8;
/** Distância da câmera: perto (padrão) e o máximo, longe o bastante para ver a cidade inteira. */
const ZOOM_DEFAULT = 17;
const ZOOM_MIN = 8;
const ZOOM_MAX = 1500;

async function main() {
  const manifest = (await (await fetch(`maps/${city}/manifest.json`)).json()) as TileManifest;
  const m = manifest.metersPerTile;

  // Celular: sem MSAA (a resolução já é alta) e mapa de sombra menor; o resto fica nas configurações.
  const mobile = isMobileDevice();
  const renderer = new THREE.WebGLRenderer({ antialias: !mobile, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  document.getElementById("game")!.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG);
  scene.fog = new THREE.FogExp2(FOG, 0.011);

  // Noite da Cerração: céu azulado fraco, lua fria fazendo as sombras e postes quentes.
  const hemi = new THREE.HemisphereLight(0x3d4c6e, 0x0e1016, 0.9);
  scene.add(hemi);
  const params = new URLSearchParams(location.search);
  const startHour = params.has("hora") ? Number(params.get("hora")) : undefined;
  const sky = new Sky(Number.isFinite(startHour) ? startHour : undefined);
  if (params.get("cerracao") === "1") sky.forcedCerracao = true;
  if (params.get("cerracao") === "0") sky.forcedCerracao = false;
  const fogExp = scene.fog as THREE.FogExp2;
  const vignette = document.getElementById("vignette")!;
  const clockEl = document.getElementById("clock")!;
  const moon = new THREE.DirectionalLight(0x9fb4e0, 2.8);
  moon.castShadow = true;
  moon.shadow.mapSize.setScalar(mobile ? 1024 : 2048);
  Object.assign(moon.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 140 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.04;
  scene.add(moon, moon.target);
  const lampLights = Array.from({ length: LAMP_LIGHTS }, () => {
    const l = new THREE.PointLight(0xffa860, 0, 16, 1.7);
    scene.add(l);
    return l;
  });

  const camera = new THREE.PerspectiveCamera(38, innerWidth / innerHeight, 0.5, 400);
  const cityCenter = new THREE.Vector3((manifest.cols * m) / 2, 0, (manifest.rows * m) / 2);
  const chunks = new Chunks3D(scene, manifest, `maps/${city}`);
  const [sc, sr] = manifest.spawn;
  await chunks.preload(sc * m, sr * m);
  const player = new Player(sc * m, sr * m, chunks.heightAt);
  scene.add(player.root);
  player.attachTrail(scene);
  // O modelo 3D da classe é carregado pela casca (ui/shell.ts) quando o jogador escolhe o personagem.
  const refuge = player.position.clone();
  const combat = new Combat(scene, player, refuge, chunks.isBlocked);
  combat.spawnPacks(refuge);
  // Crias com os modelos 3D (as que não carregarem continuam com a sombra procedural).
  for (const kind of Object.values(KINDS)) {
    loadModel(kind.model)
      .then((a) => combat.enemies.filter((e) => e.kind === kind).forEach((e) => e.useModel(a)))
      .catch((e) => console.warn(`modelo ${kind.model} não carregou`, e));
  }
  const survivors = new Survivors();
  scene.add(survivors.group);
  void survivors.spawn(refuge, chunks.isBlocked);
  // Luz de recorte fraca vinda da câmera, só para o personagem ler bem contra o fundo escuro.
  const rim = new THREE.PointLight(0xb8c8ff, 3, 6, 1.5);
  scene.add(rim);

  // Névoa rasteira: placas grandes e transparentes que derivam devagar em volta do jogador.
  // Mapas: imagem da cidade (montada dos chunks em segundo plano), minimapa, mapa grande e marcas.
  const cityImage = new CityImage(manifest, `maps/${city}`);
  void cityImage.load();
  const anchors = streetAnchors(manifest);
  const markers = new Markers(city);
  const bigMap = new BigMap(manifest, cityImage, markers, anchors);
  const minimap = new Minimap(cityImage, markers, () => bigMap.toggle());
  document.body.append(minimap.el, bigMap.el);
  const labelsRoot = document.getElementById("labels")!;
  const streetLabels = new StreetLabels(labelsRoot, anchors);
  const beacons = new MarkerBeacons(scene, labelsRoot, markers);
  const mapState: MapState = { x: 0, z: 0, facing: 0, yaw: 0, refuge: { x: refuge.x, z: refuge.z }, enemies: [], survivors: [] };

  const mistTex = radialTexture("rgba(170,185,210,0.5)", "rgba(170,185,210,0)");
  const mist = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: mistTex, transparent: true, opacity: 0.09, depthWrite: false, fog: false }),
    70,
  );
  mist.renderOrder = 2;
  scene.add(mist);
  const mistSeeds = Array.from({ length: mist.count }, (_, i) => ({ x: hash(i, 1) * 90 - 45, z: hash(i, 2) * 90 - 45, y: 0.4 + hash(i, 3) * 2.2, s: 8 + hash(i, 4) * 14, v: 0.3 + hash(i, 5) * 0.6 }));

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.45, 0.45, 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // Menu inicial, seleção de personagem, pausa, configurações e builder de cenário.
  const shell = new GameShell({ city, manifest, scene, renderer, composer, bloom, camera, moon, mist, player, combat, survivors, chunks, refuge, sky, bigMap, streetLabels });

  addEventListener("resize", () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    composer.setSize(innerWidth, innerHeight);
  });

  // Controles: teclado/mouse e toque viram as mesmas ações (input/). O mouse só golpeia.
  const input = new GameInput();
  installKeyboardMouse(input, renderer.domElement, { mapOpen: () => bigMap.open });
  const touch = new TouchControls(input, renderer.domElement, { cameraEnabled: () => shell.state === "playing" && !bigMap.open });
  let distance = ZOOM_DEFAULT;
  let yaw = 0;
  let yawTarget = 0;
  const moveReq = new THREE.Vector2();
  /** Movimento pedido (tela) convertido para o chão, pela rotação da câmera. */
  const toWorld = (v: THREE.Vector2, out: THREE.Vector2) => out.set(v.x * Math.cos(yaw) + v.y * Math.sin(yaw), -v.x * Math.sin(yaw) + v.y * Math.cos(yaw));
  input.on("map", () => {
    bigMap.toggle();
    input.release();
  });
  input.on("phase", () => sky.nextPhase());
  input.on("cerracao", () => sky.cycleCerracao());
  input.on("streets", () => (streetLabels.visible = !streetLabels.visible));
  input.on("zoomToggle", () => (distance = distance > ZOOM_DEFAULT * 2 ? ZOOM_DEFAULT : ZOOM_MAX));
  input.on("jump", () => {
    if (combat.alive) player.jump();
  });
  // Esquiva na direção pedida (ou para a frente).
  input.on("dodge", () => {
    if (combat.alive) player.dodge(toWorld(input.move(moveReq), new THREE.Vector2()));
  });
  input.on("camLeft", () => (yawTarget -= Math.PI / 4));
  input.on("camRight", () => (yawTarget += Math.PI / 4));
  input.on("attackE", () => combat.press("E"));
  input.on("attackD", () => combat.press("D"));
  (["skill1", "skill2", "skill3", "skill4"] as const).forEach((a, i) => input.on(a, () => combat.cast(i)));
  input.on("pause", () => shell.togglePause());
  // Modo de controle: automático (troca no primeiro toque ou movimento do mouse), ou fixo nas configurações.
  let controlsPref = shell.settings.values.controls;
  const applyMode = (m: "mouse" | "touch") => document.body.classList.toggle("touch", m === "touch");
  input.onMode(applyMode);
  shell.settings.onChange((st) => {
    controlsPref = st.controls;
    touch.setScale(st.touchScale);
    input.setMode(st.controls === "auto" ? (prefersTouch() ? "touch" : input.mode) : st.controls);
  });
  if (controlsPref === "auto") input.setMode(prefersTouch() ? "touch" : "mouse");
  addEventListener("pointerdown", (e) => {
    if (controlsPref === "auto" && e.pointerType === "touch") input.setMode("touch");
  }, { capture: true });
  addEventListener("pointermove", (e) => {
    if (controlsPref === "auto" && e.pointerType === "mouse" && Math.abs(e.movementX) + Math.abs(e.movementY) > 2) input.setMode("mouse");
  }, { capture: true });
  const ray = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();

  const camTarget = player.position.clone();
  const dir = new THREE.Vector2();
  const clock = new THREE.Timer();
  let lampTimer = 0;

  const where = document.querySelector("#where span")!;
  document.querySelector("#where b")!.textContent = manifest.name;
  document.getElementById("credit")!.textContent = manifest.attribution.join(" · ");
  const labelsEl = document.getElementById("labels")!;
  const landmarks = manifest.pois
    .filter((p) => p.name && ["civic", "religious", "education", "leisure", "health"].includes(p.category))
    .map((p) => {
      const el = document.createElement("div");
      el.className = "poi";
      el.textContent = p.name!;
      el.style.display = "none";
      labelsEl.appendChild(el);
      return { pos: new THREE.Vector3((p.tile[0] + 0.5) * m, 9, (p.tile[1] + 0.5) * m), el };
    });

  const tmp = new THREE.Vector3();
  const o = new THREE.Object3D();
  let streetTimer = 0;

  /** Para testes: câmera lenta (`__world.debug.timeScale = 0.1`). */
  const debug = { timeScale: 1 };

  function frame() {
    clock.update();
    const realDt = Math.min(clock.getDelta(), 0.1) * debug.timeScale;
    // Pausa curta no impacto: o mundo quase para por alguns centésimos de segundo.
    const dt = combat.hitStop > 0 ? realDt * 0.08 : realDt;
    if (combat.hitStop > 0) combat.hitStop = Math.max(0, combat.hitStop - realDt);
    const t = clock.getElapsed();

    // Direção pedida (teclado ou joystick), convertida para o mundo pela rotação da câmera.
    // O joystick é analógico: pouco empurrado, o personagem anda devagar.
    input.move(moveReq);
    dir.set(0, 0);
    if (combat.alive && moveReq.lengthSq() > 0) toWorld(moveReq, dir);
    const cam = input.takeCamera();
    if (cam.yaw) {
      yawTarget += cam.yaw;
      yaw += cam.yaw;
    }
    // Perto o passo do zoom é fino; longe ele cresce, para chegar à cidade inteira em poucos giros.
    if (cam.zoom !== 1) distance = THREE.MathUtils.clamp(distance * Math.pow(cam.zoom, distance > 80 ? 2.34 : 1), ZOOM_MIN, ZOOM_MAX);
    if (input.mode === "touch") {
      // Sem mouse: mira na cria mais perto, de preferência na direção do joystick.
      autoAim(combat.aim, player.position, player.facing, dir, combat.enemies);
    } else {
      // Mira: onde o ponteiro toca o chão, no máximo a 12 m do jogador.
      ray.setFromCamera(input.pointer, camera);
      if (ray.ray.intersectPlane(groundPlane, hit)) {
        tmp.subVectors(hit, player.position).setY(0);
        if (tmp.length() > 12) tmp.setLength(12);
        combat.aim.copy(player.position).add(tmp).setY(0);
      }
    }
    player.update(shell.playerActive ? dt : 0, dir, input.run, t);
    touch.update(realDt, combat.skillView(), combat.alive);
    // Quanto mais longe a câmera, maior o raio carregado e mais chunks montados por quadro.
    const far = THREE.MathUtils.smoothstep(distance, 120, 900);
    chunks.radiusM = Math.max(110, distance * 1.15);
    chunks.update(camTarget.x, camTarget.z, distance > 120 ? 3 : 2);
    combat.update(shell.combatActive ? dt : 0, camera);
    shell.update(t);
    survivors.update(dt, player.position);

    // Câmera: segue com atraso suave, inclinada e um pouco à frente de onde o jogador anda.
    if (shell.orbit) yawTarget += realDt * 0.05;
    yaw += (yawTarget - yaw) * Math.min(1, dt * 8);
    // Bem afastada, a câmera desliza para o centro da cidade para enquadrar tudo.
    tmp.set(player.position.x + dir.x * 1.5, 0.9 + player.position.y * 0.8, player.position.z + dir.y * 1.5).lerp(cityCenter, far);
    camTarget.lerp(tmp, Math.min(1, dt * (far > 0 ? 6 : 4)));
    camera.far = Math.max(400, distance * 3);
    camera.updateProjectionMatrix();
    const back = distance * Math.cos(PITCH);
    camera.position.set(camTarget.x + Math.sin(yaw) * back, camTarget.y + distance * Math.sin(PITCH), camTarget.z + Math.cos(yaw) * back);
    if (combat.shake > 0) {
      const a = combat.shake * combat.shake * 2.5 * shell.shake;
      camera.position.x += (Math.random() - 0.5) * a;
      camera.position.y += (Math.random() - 0.5) * a;
      camera.position.z += (Math.random() - 0.5) * a;
    }
    camera.lookAt(camTarget);
    occlusion.uCam.value.copy(camera.position);
    occlusion.uPlayer.value.set(player.position.x, player.position.y + 1.0, player.position.z);

    rim.position.set(player.position.x + Math.sin(yaw) * 2, 2.6, player.position.z + Math.cos(yaw) * 2);
    sky.update(Date.now(), realDt);
    const sp = sky.p;
    scene.background = sp.fog;
    fogExp.color.copy(sp.fog);
    // A neblina afina quando a câmera se afasta, senão não se veria nada lá de cima.
    fogExp.density = sp.density * Math.min(1, 20 / distance);
    hemi.color.copy(sp.hemiSky);
    hemi.groundColor.copy(sp.hemiGround);
    hemi.intensity = sp.hemi;
    moon.color.copy(sp.sun);
    moon.intensity = sp.sunI;
    renderer.toneMappingExposure = sp.exposure;
    bloom.strength = sp.bloom;
    vignette.style.opacity = String(sp.vignette * (1 - far * 0.7));
    (mist.material as THREE.MeshBasicMaterial).opacity = sp.mist * (1 - far);
    setLampGlow(sp.lamps);
    setWindowGlow(sp.windows);
    player.lanternScale = sp.lantern;
    rim.intensity = 3 * (1 - sky.daylight * 0.7);
    moon.position.copy(player.position).add(sky.lightOffset(tmp));
    moon.target.position.copy(player.position);

    // As luzes reais vão para os postes mais perto do jogador.
    lampTimer -= dt;
    if (lampTimer <= 0) {
      lampTimer = 0.25;
      const near = chunks.lamps
        .map((l) => ({ l, d: (l.x - player.position.x) ** 2 + (l.z - player.position.z) ** 2 }))
        .sort((a, b) => a.d - b.d)
        .slice(0, LAMP_LIGHTS);
      lampLights.forEach((light, i) => {
        const n = near[i];
        light.intensity = n ? 16 * sp.lamps : 0;
        if (n) light.position.set(n.l.x, n.l.y - 0.3, n.l.z);
      });
    }

    mistSeeds.forEach((s, i) => {
      const x = ((s.x + t * s.v - player.position.x) % 90 + 135) % 90 - 45 + player.position.x;
      const z = ((s.z - player.position.z) % 90 + 135) % 90 - 45 + player.position.z;
      o.position.set(x, s.y, z);
      o.scale.set(s.s, 1, s.s);
      o.updateMatrix();
      mist.setMatrixAt(i, o.matrix);
    });
    mist.instanceMatrix.needsUpdate = true;

    const lmBoxes: [number, number, number][] = [];
    for (const lm of landmarks) {
      const reach = Math.max(55, distance * 1.4);
      const d = Math.hypot(lm.pos.x - camTarget.x, lm.pos.z - camTarget.z);
      if (d > reach) {
        lm.el.style.display = "none";
        continue;
      }
      tmp.copy(lm.pos).project(camera);
      const lx = (tmp.x * 0.5 + 0.5) * innerWidth;
      const ly = (-tmp.y * 0.5 + 0.5) * innerHeight;
      // Afastado, os nomes se amontoam: mostra só os que não encostam num já mostrado.
      const lw = (lm.el.textContent?.length ?? 0) * 8.5;
      const clash = lmBoxes.some(([bx, by, bw]) => Math.abs(bx - lx) * 2 < bw + lw && Math.abs(by - ly) < 16);
      lm.el.style.display = tmp.z < 1 && !clash ? "block" : "none";
      if (!clash) lmBoxes.push([lx, ly, lw]);
      lm.el.style.left = `${lx}px`;
      lm.el.style.top = `${ly}px`;
      lm.el.style.opacity = String(Math.min(1, (reach - d) / 15));
    }

    streetTimer -= dt;
    if (streetTimer <= 0) {
      streetTimer = 0.5;
      const c = player.position.x / m;
      const r = player.position.z / m;
      let best: string | undefined;
      let bd = 8;
      for (const s of manifest.streets)
        for (const [pc, pr] of s.points) {
          const d = Math.hypot(pc - c, pr - r);
          if (d < bd) [best, bd] = [s.name, d];
        }
      where.textContent = best ?? "";
    }

    streetLabels.update(camera, camTarget, Math.max(60, distance * 1.3));
    beacons.update(camera, player.position, t);
    clockEl.innerHTML = `<b>${sky.clockText}</b> ${PHASE_LABEL[sky.phase]}${sky.cerracao > 0.05 ? ` · <em>Cerração</em>` : ""}${sky.forcedCerracao !== null || sky.offsetHours ? ' <small>(teste)</small>' : ""}`;

    mapState.x = player.position.x;
    mapState.z = player.position.z;
    mapState.facing = player.facing;
    mapState.yaw = yaw;
    mapState.enemies = combat.enemies.filter((e) => !e.dead).map((e) => ({ x: e.pos.x, z: e.pos.z }));
    mapState.survivors = survivors.positions();
    minimap.draw(mapState);
    bigMap.draw(mapState);

    composer.render();
    requestAnimationFrame(frame);
  }
  frame();
  const loading = document.getElementById("loading")!;
  loading.style.opacity = "0";
  setTimeout(() => loading.remove(), 700);
  // Exposto para testes automatizados e depuração no console.
  Object.assign(window, { __world: { player, chunks, camera, renderer, combat, setDistance: (d: number) => (distance = d), sky, markers, bigMap, debug, shell } });
}

main().catch((err) => {
  console.error(err);
  document.getElementById("loading")!.textContent = "Erro ao carregar: " + String(err);
});
