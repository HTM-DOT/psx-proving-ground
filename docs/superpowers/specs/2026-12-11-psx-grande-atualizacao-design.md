# PSX Proving Ground — Grande atualização (design)

Data: 2026-12-11 · Base, limpa de bugs e polimento

## Intenção

O jogo hoje é um único `grouder.html` (756 KB, ~20 mil linhas) em Downloads. O objetivo é **publicar o jogo para o mundo todo e fazer ele chamar atenção**. O "uau" que o dono quer:

- **controles incríveis** no celular, no teclado e no controle;
- **batidas detalhadas, em que a construção interna do carro fica visível ao quebrar**;
- **visual que impressione**: hoje há texturas com cara de placeholder e modelos mal acabados.

A tela principal deve ser global: **ícones muito bem feitos no lugar de texto**. O texto que sobrar fica **só em inglês**.

## Respostas do dono (definem o que se constrói)

| Pergunta | Resposta |
|---|---|
| Abordagem | **A**: projeto Vite com módulos ES, three.js mantido em r128 |
| Idioma | **Só inglês** (sem sistema de tradução) |
| Plataformas | Celular, teclado e controle |
| Direção visual | **PS1 caprichado**: low-poly e texturas pixeladas, mas com modelos bem acabados, texturas detalhadas e iluminação melhor |
| Origem dos assets | **Tudo feito em código** (procedural), como hoje |
| Escopo | **Polir os 8 veículos e os 3 mapas** |
| Prioridade do polimento | **1. Visual geral** → 2. batida e interior → 3. controles → 4. tela inicial e ícones |
| Autonomia | Produção sem parar depois das perguntas; commits locais; nada é publicado nem enviado |

## Etapas, nesta ordem

1. **Base**: projeto de verdade, pronto para publicar.
2. **Limpa de bugs**: zerar o que a base passa a detectar.
3. **Polimento**: (a) visual geral → (b) batida e interior → (c) controles → (d) tela inicial e ícones.

Cada etapa termina com o jogo funcionando, verificado no navegador, e com um commit.

## Fora do escopo

- Atualizar o three.js (fica para depois da atualização).
- Texturas ou modelos baixados da internet ou gerados por IA.
- Criar contas, publicar no itch.io ou subir no GitHub: o dono faz.
- Modos de jogo novos, mapas novos e veículos novos.

## Anti-metas (falhou, mesmo que "funcione")

- Perder a identidade PS1: o framebuffer baixo, o pixelado e o low-poly ficam.
- Algum atalho, veículo, mapa ou modo deixar de funcionar.
- O recorde salvo do modo sobrevivência sumir (a chave `psx_pg_survival_best` não muda).
- Cair abaixo de 60 FPS no desktop onde hoje roda a 60. No celular, a meta é 30 FPS ou mais com a qualidade automática.
- Na etapa 1, o jogo parecer ou dirigir diferente. Mudanças visuais e de direção só entram na etapa 3.

## Restrições

- Windows, Node 24, sem Python.
- three.js **fixado em `0.128.0`**.
- O build funciona dentro de uma subpasta/iframe (itch.io) e no GitHub Pages: `base: './'`.
- O `grouder.html` original fica intocado em Downloads, como referência.

## Abordagens consideradas

| | Abordagem | Troca |
|---|---|---|
| **A (escolhida)** | Projeto Vite com módulos ES, three.js mantido em r128 | Prepara o polimento sem arriscar o visual; three.js antigo por mais um tempo |
| B | Manter o arquivo único e só arrumar o essencial | Mais rápido de publicar, mas todo o polimento seria feito num arquivo de 20 mil linhas |
| C | Como A, atualizando o three.js junto | Iluminação e cores mudam desde 2021: o visual mudaria ao mesmo tempo que a separação |
| — | Refazer em Godot/Unity | Descartada: joga fora 20 mil linhas que funcionam e pesa mais no celular |

## Etapa 1: base

1. **Pasta:** `C:\Users\gabri\Documents\psx-proving-ground`, com `git init` local.
2. **Ferramentas:** Vite, ESLint (config flat), Vitest e TypeScript.
3. **Tipagem estática em JS (decisão adotada no repositório):**
   - `allowJs` + `checkJs` com `@types/three@0.128` e declarações globais em `src/env.d.ts`.
   - Todo o código-fonte permanece em módulos ES `.js` com anotações JSDoc (sem migração para `.ts`), mantendo paridade direta com execução em Node/Vite sem etapa de transpilação extra.
4. **Estrutura:**
   ```
   index.html            # marcação do HUD e o <canvas>
   src/main.js           # antes: hud_and_main.js
   src/styles.css        # o <style> atual, com a correção do HUD estreito
   src/render/           # psx_pipeline, volumetric_atmosphere, realism_fx, volumetric_smoke_and_replay
   src/world/            # proving_ground, maps_registry, world_props, world_hazards_and_walls, world_extras_and_tornado, sandbox_weather
   src/vehicle/          # vehicle_models, vehicle_physics, cockpit_view, winch_and_tether, crash_cam_and_thermal
   src/game/             # ai_fleet, survival_and_photomode
   src/audio/            # audio_engine
   src/shared/math.js    # funções repetidas idênticas
   tests/
   docs/superpowers/     # este design e os planos
   ```
   Cada módulo vira um arquivo com o mesmo conteúdo. A separação é mecânica, feita por script a partir dos marcadores `// --- MODULE:`.
5. **Módulos:** o embrulho `(function(root){ … root.X = api; module.exports … })` vira `export default api` (mais exportações nomeadas onde o `main` usa `root.VEHICLE_SPECS` etc.). Cada arquivo importa `three`.
6. **Globais:** saem os `window.PSX*`. Ficam `window.__PSX__` e `window.__FORGE_PROOF__` restritos a `import.meta.env.DEV` (apenas modo de desenvolvimento).
7. **Funções repetidas:** só se juntam as idênticas.
8. **Inglês:** todos os textos visíveis em português são traduzidos direto no código (HUD, botões, zonas, mapas, veículos, mensagens, o `<title>` e `lang="en"`).
9. **Marca:** saem as referências a BeamNG. O nome continua "PSX Proving Ground".
10. **Build:** `npm run build` gera `dist/`, e `npm run zip` gera o zip para o itch.io.

**Valores de ouro:** antes de separar, rodar os módulos originais em Node (o embrulho deles aceita `module.exports`) e gravar as saídas: altura do terreno em pontos fixos, superfície e passos de física de um carro parado. Os testes comparam o código separado com esses valores.

## Etapa 2: limpa de bugs

- Zerar os erros de ESLint (`no-undef`, `no-redeclare`, `no-unused-vars` relevantes) e de TypeScript.
- O `wp` não definido no evento `glass_shatter` de realismo: usar a posição do próprio evento.
- O velocímetro mostra 250 km/h com 0 RPM quando o carro voa depois de uma explosão. Investigar, e corrigir só se for bug.
- Cada correção vem com um teste ou com um passo de verificação no navegador.

## Etapa 3a: visual geral (prioridade 1)

**Direção:** "PS1 caprichado". Fica o framebuffer 480×360, o filtro *nearest*, o low-poly e as texturas pequenas. O que muda é o acabamento:

- **Texturas procedurais redesenhadas**, todas em Canvas2D como hoje, de 64 a 256 px:
  - **asfalto:** agregado, rachaduras, remendos, faixas gastas e marcas de pneu;
  - **concreto:** placas com juntas;
  - **tijolo:** argamassa e variação por tijolo;
  - **natureza:** terra, grama, cascalho e lama;
  - **metal:** pintado, enferrujado e com chapa xadrez;
  - **madeira**;
  - **placas e sinalização:** com pictogramas, sem texto;
  - **pneus:** banda de rodagem e lateral.
  Toda textura que hoje é cor lisa ou ruído genérico ganha desenho.
- **Veículos (os 8):** linhas de painel, faróis e lanternas desenhados, grade, para-choques com volume, rodas com aro e cubo, vidros com reflexo falso PS1 e decalques/pinturas por veículo. Peças que hoje são caixas soltas ou faces faltando viram formas low-poly bem fechadas.
- **Mapas (os 3) e props:** cada prop com modelo fechado e textura própria (barris, cones, barreiras, muros, torre, pórticos, postes), detalhe de borda nas pistas e um horizonte com silhueta.
- **Luz:** AO falso por cor de vértice nos props e veículos, céu e neblina com gradação por mapa e por hora do dia, e sombra de contato embaixo dos carros.
- **Verificação:** capturas antes e depois de cada veículo e de cada mapa, salvas em `docs/screenshots/`.

## Etapa 3b: batida e interior (prioridade 2)

- **Peças internas reconhecíveis em low-poly com textura:**
  - motor com cabeçote, tampa de válvulas, coletor e correias;
  - radiador com colmeia;
  - escapamento e silencioso;
  - molas helicoidais e amortecedores;
  - longarinas com furos;
  - cardã com cruzetas;
  - tanque com cintas;
  - bancos com costura;
  - gaiola tubular.
- **Interior exposto:** painéis que se soltam ou amassam mostram o que está atrás. As faces internas da carroceria ganham textura de chapa crua, e não de pintura.
- **Câmera:** a câmera de batida enquadra o estrago, e nenhuma câmera atravessa os destroços (colisão da câmera com o carro).
- **Raio-X:** mostra as peças internas destacadas por cor de sistema (motor, suspensão, chassi, combustível), e não só a casca em arame.

## Etapa 3c: controles (prioridade 3)

- **Teclado:** direção com rampa dependente da velocidade e retorno ao centro, e acelerador com rampa curta.
- **Controle:** zona morta, curva de resposta, gatilhos analógicos e vibração na batida (refina o que já existe).
- **Celular:**
  - volante ou arrasto na metade esquerda, pedais na direita e botões de câmera e reset com ícones;
  - aparece só em telas de toque;
  - qualidade automática: menos partículas, pixel ratio 1 e sombras simples.
- **Câmera interna:** o painel 2D atual é refeito para ficar legível e proporcional. O HUD duplicado (dois conta-giros) sai no modo cockpit.

## Etapa 3d: tela inicial e ícones (prioridade 4)

- **Tela inicial:** logo, um carro girando, e botões só com ícone: Drive, Vehicle, Map e Options. O nome do item aparece ao passar o mouse ou segurar o dedo.
- **HUD:** a grade de 16 botões vira um menu recolhido, e os ícones são redesenhados em pixel art consistente.
- **Dicas de controle:** pictogramas do dispositivo detectado (teclas, botões do controle ou gestos).

## Como saber que deu certo (vale para toda etapa)

- `npm run lint`, `npm run typecheck` e `npm test` sem erros.
- O roteiro da skill `playtest` passa: 8 veículos, os 18 atalhos, 20 barris e o HUD em 640/800/1280 px, com zero erro no console e 60 FPS no desktop.
- Na etapa 1, a tela inicial fica igual ao `grouder.html`, a não ser pelos textos em inglês.
- O recorde de sobrevivência salvo antes continua aparecendo.

## Fica a critério de quem constrói

Nomes de arquivos, ajuste das regras de lint, testes além dos listados, a ordem interna de cada etapa e o desenho exato de cada textura e modelo, dentro da direção "PS1 caprichado".
