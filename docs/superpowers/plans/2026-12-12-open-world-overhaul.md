# Plano de Atualização do Mundo Aberto — PSX Proving Ground

Data: 2026-12-12
Escopo: `src/world/open/`, `src/game/character.js`, `src/render/horizon.js`, `src/main.js`, `tests/`
Padrão: T3 Retro 3D (PSX `480x360`, `NearestFilter`, Bayer 4×4 + 5-bit RGB, fog linear) + P2 Vehicle Physics + Zero-Allocation Hot Loop.

## 1. Diagnóstico de Escala (Veículos × Mundo Aberto)

Dimensões de referência em `src/vehicle/vehicle_models.js`:
- `sedan90` (Kestrel 92): `1.80 m × 4.56 m × 1.36 m` (`halfWidth: 0.90`, `halfLength: 2.28`)
- `pickup4x4` (Trailboss 88): `2.04 m × 4.96 m × 1.72 m`
- `truckT65` (Brutus T65): `2.36 m × 5.90 m × 2.12 m`
- `bus88` (City Bus 88): `2.36 m × 8.70 m × 2.64 m`

Causas da percepção de maquete / mapa diminuído:
1. **Vias estreitas e colisão estrutural em avenidas:** `avenue` tinha `12 m` (`6 m`/mão), carros estacionados em `I.hw - 1.15 = 4.85 m` (ocupando `3.9–5.8 m`) enquanto o tráfego rodava em `width/4 = 3.0 m` (caminhão `hx=1.25` ocupava `1.75–4.25 m` -> overlap de `35 cm`). `street` tinha `8 m`, `rural` `7 m`, `dirt` `5 m`.
2. **UV de asfalto esticado (`chunk_mesh.js:129-130`):** `wu = 1` esticava 1 tile de `asphalt` (`256px`) na largura inteira da pista (`8..16 m`), deixando a faixa amarela com `50 cm` na rodovia (mais larga que um pneu).
3. **Quarteirões e lotes compactados:** grade urbana `80..120 m` (`roads.js:111`), casas `hx: 4.5..6.5 m` (menores que um `bus88` de `8.70 m`), quintal frontal `4 m` (menor que um `sedan90` de `4.56 m`).
4. **Corte abrupto de LOD1 (`open_world_map.js:36`):** `lod0Radius = 320 m` removia calçadas, postes, vitrines e mobiliário logo após 1–2 quarteirões.

## 2. Defeitos Auditados (P0–P3)

### P0 — Bugs Críticos
- Postes (`lots.js:161-168`) sem `clearOfRoads()`, sem respeito a `I.trim.a/b`, e gravados em `chunk(a.x, a.z)` em vez de `chunk(px, pz)`.
- Semáforos (`lots.js:202-206`) com offset fixo `(+7.5, +7.5)` e `yaw: 0`, ignorando grade distorcida/anéis e com 3 luzes acesas simultaneamente.
- Cercas (`lots.js:155`), placas (`lots.js:226`) e `sites` (`lots.js:118-122`: `plaza`, `construction`, `yard`) sem checagem `clearOfRoads()`.
- `streamer.js:12` só gera colisor para `container`; postes, semáforos, cercas, placas e guindastes não colidem.
- Tráfego atravessa carros estacionados em avenidas e cruza interseções sem ciclo semafórico.
- `paintFloor('tile')` (`materials.js:281`) sobrescreve o piso xadrez com `weathered(..., alpha=1)`.

### P1 — Texturas, NPCs e IA
- Texturas em `materials.js` sem relevo direcional (heightfield + gradiente) presente em `psx_pipeline.js`; materiais sem `map` (`props`, `foliage`, `lamp`, `glow`, mar, pedestres, tráfego distante); `glass` com janela acesa fixa (`hashi(1,1,5) > 0`); `shop-signs` com altura não-potência-de-2.
- NPCs (`character.js`) feitos de 9 caixas sem textura, sem joelhos/cotovelos, rosto de 3 retângulos flutuantes e sem sombra de contato.
- IA de pedestres (`pedestrians.js`, `people.js`) com steering reativo que trava em props, separação O(N²), travessia que se joga na frente de carros após 9 s, sem reação a semáforos/buzina/clima/batidas/grupo.

### P2 — Horizonte, Atmosfera e Frame Pacing
- `horizon.js:24` coloca montanhas em 360° (inclusive atrás do oceano na costa leste/sul).
- Mar plano sem textura/ondas e árvores rurais em cone liso sem textura.
- Alocações por frame em `pedestrians.js` e `traffic.js`.
- Iluminação urbana estática independente de hora/clima.

### P3 — HUD e Prova Visual
- Densidade do HUD acima de 15% e ausência de hook `window.__FORGE_PROOF__`.

## 3. Roadmap em 6 Blocos

### Bloco 1 — Escala Realista (Veículos × Vias × Quarteirões) [CONCLUÍDO]
- Larguras de via: `street: 9.5`, `avenue: 16`, `ring: 18`, `highway: 22`, `rural: 8.5`, `dirt: 6.5`.
- Quarteirões: `110..160 m`; casas `hx: 6..8.5 m`, `hz: 5.5..7.5 m`, recuo frontal `>= 7.5 m`; lojas `hx: 6..10 m`.
- Tráfego e estacionamento com faixas dedicadas em avenidas (`parked` na faixa lateral externa, `traffic` na faixa de rodagem interna com folga `>= 0.4 m`).
- Texturas de asfalto por hierarquia (`asphaltStreet`, `asphaltAvenue`, `asphaltHighway`) com largura de faixa constante em metros reais (`~12-15 cm`), sem esticar `u = 0..1` na rodovia.
- `lod0Radius` desktop elevado para `420 m` + manutenção de silhuetas de calçada/árvores principais no LOD1.

### Bloco 2 — Correção Estrutural de Placement, Semáforos e Colisores [CONCLUÍDO]
- Migrar `streetlight` e `trafficlight` para `streetscape.js`, posicionados dentro de `[I.trim.a[s] + 4, I.len - I.trim.b[s] - 4]` na borda da calçada (`I.hw + 0.45`), validados contra `clearOfRoads()` e `free()`, gravados no chunk real `(px, pz)`.
- Semáforos nos cantos reais (`L.corners`) de cruzamentos com avenidas, orientados pela via, com braço em L e controlador de fases N-S / L-O sincronizado com `traffic.js` e `pedestrians.js`.
- Validar `sites` (`plaza`, `construction`, `yard`), `fence` e `sign` com `clearOfRoads()`.
- Adicionar colisores em `streamer.js` para `streetlight`, `trafficlight`, `sign`, `crane` e `fence`.
- Novos testes automatizados em `tests/open-scale-and-placement.test.js`.

### Bloco 3 — Padronização de Texturas na Norma `psx_pipeline.js` [CONCLUÍDO]
- Helper compartilhado de heightfield + gradiente direcional + fBM + fissuras.
- Corrigir `paintFloor('tile')`, `paintFacade('glass')` e `office` diurno/noturno.
- Texturas para `foliage`, `props`, `lamp`, tráfego distante e água costeira animada; atlas de placas potência-de-2; árvores rurais multi-camadas texturizadas.

### Bloco 4 — Reformulação dos NPCs (Rig, Atlas de Textura, Sombra e IA) [CONCLUÍDO]
- Malha articulada com ombros, cotovelos, quadris e joelhos + atlas `128×128` PSX + variações de roupa/acessórios + sombra blob de contato.
- Steering com lookahead + grade espacial `4×4 m` + respeito a semáforos + reação a buzina/batidas/chuva/grupo + interações sociais.

### Bloco 5 — Horizonte Geográfico, Atmosfera e Zero-Allocation Hot Loop [CONCLUÍDO]
- `horizon.js` com montanhas apenas a oeste/norte e oceano limpo a leste/sul.
- Emissivos urbanos reativos ao clima/hora (`sandbox_weather.js`).
- Pré-alocação de scratch arrays/buffers em `pedestrians.js` e `traffic.js`.

### Bloco 6 — Prova Visual Automatizada (`__FORGE_PROOF__`) e Auditoria Cega [CONCLUÍDO]
- Hook `window.__FORGE_PROOF__` com 6 tomadas determinísticas + grid PNG + revisão cega sem código.

## 4. Status Pós-Auditoria (Ondas 1–4 Concluídas — 2026-12-13)

Todas as 4 ondas de remediação da auditoria técnica (P0–P3) foram concluídas na branch `fix/all-waves-audit-p0-p3`:
- **Onda 1 (`60a6aac`) — Performance, Freezes, VRAM & LoD:** `streetscape(region)` movido para o Web Worker, props instanciados, descarte completo de texturas/materiais, pool de tráfego pré-aquecido, `alphaTest` na folhagem LOD1 e alinhamento de `lod0Radius`/`lod1Radius`/fog/sombras.
- **Onda 2 (`63adadb`) — Geometria Urbana, Texturas & Atmosfera:** quadrantes de esquina de calçada e semáforos apoiados, eliminação de Z-fighting viário/fachadas, alinhamento a declives, `paintFacade` 1 andar/3,2 m com `uNight`, letreiros proporcionais, props industriais (`watertower`, `silo`, `tank`, `chimney`) e correção de chuva/horizonte.
- **Onda 3 (`1521882`) — NPCs, Física de Impacto & Tráfego:** proteção em `routeAt`, assento contínuo em bancos, remoção de imortalidade no stagger, colisão swept e tombamento 3D, `simTime` unificado entre pedestres e tráfego, correção de `hatStyle=2` e comportamentos sociais.
- **Onda 4 — Modo a Pé, Interiores, HUD/Minimapa & Higiene:** snap de descida (`STEP_DOWN`) em `on_foot.js`, `exitCar` seguro contra tráfego/IA/barrancos, exclusão de calçadas de `roadWalkers`, `updateInteriorCamera` sem clipping em móveis, iluminação/janelas noturnas e colisores alinhados em `interiors.js`, `keeper` com `headYaw`, pausa de IA/sirenes em interiores, `doorNear` em 1ª pessoa, `standBlend` suave, `.sb-drawer` sem sobreposição, minimapa `256×256` a 60 Hz, toggle `[H]` de ocultar HUD no Photo Mode/Replay, ícones unificados no título e `window.__FORGE_PROOF__` protegido por `import.meta.env.DEV`.
