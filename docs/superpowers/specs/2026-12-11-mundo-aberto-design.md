# Mundo aberto procedural — design

## Intenção

O dono quer dar ao jogador **a sensação de liberdade total, num ambiente semelhante ao real**. Hoje o mapa CITY CROSSING tem 170 × 170 m (um cruzamento, 4 prédios-caixa, muros nas bordas) e não parece uma cidade. O pedido é um mapa **imenso, na escala dos mapas de jogos de mundo aberto como GTA**, gerado proceduralmente, com regiões urbanas, rurais e estradas ligando tudo.

O polimento geral (carros, props, cockpit, menu do HUD) é um projeto separado, feito **depois** deste, por decisão do construtor aceita pelo dono: o mundo grande é o que mais muda a percepção do jogo. Este documento é independente de `2026-12-11-psx-grande-atualizacao-design.md` (etapas 1–3), que continua valendo.

## Metas

- Uma região de **8 × 8 km de terra** (≈ 64 km², a escala de um mapa grande de mundo aberto), cercada por fronteiras naturais: mar e serra. Nunca muro ou parede invisível no meio do caminho.
- Ao dirigir, o jogador passa de forma contínua por: **centro de cidade** com prédios altos → bairros de prédios médios → **subúrbio** de casas com quintal → zona industrial/porto → **zona rural** com fazendas, campos, cercas, silos e árvores → **vilarejos** → serra.
- **Malha de estradas com lógica de lugar real:** rodovia de pista dupla ligando a cidade aos vilarejos, um anel viário em volta do centro, avenidas e ruas em quarteirões na cidade, estradas vicinais asfaltadas e de terra no campo. Toda estrada leva a algum lugar; a malha é conexa.
- **Gerado a partir de uma semente**, sempre igual para a mesma semente. Um botão no menu de mapa gera um mundo novo.
- **Trânsito da IA nas estradas:** carros surgem nas faixas à frente do jogador, seguem as vias e somem atrás. Os modos de IA que já existem (tráfego, perseguição, polícia, derby) passam a usar a malha de estradas neste mapa.
- **Minimapa** no HUD e uma **tela de mapa** inteira (a partir do menu), desenhados a partir da malha de estradas, com a posição do jogador.
- Continua com cara de PS1 caprichado: low-poly, texturas pequenas em nearest, neblina. As cores e os materiais vêm de texturas feitas em código; nada é baixado.

## Não-metas

- Pedestres.
- Missões, história ou dinheiro: é liberdade para dirigir e bater.
- Interiores de prédios, ou prédios que desabam.
- Ciclo dia/noite novo: o clima e a iluminação atuais continuam valendo.
- Rios navegáveis ou barcos. Água só como mar na borda (e lagos opcionais, se couberem no orçamento).
- Mudar os outros 4 mapas.

## Anti-metas (falha mesmo que funcione)

- Copiar traçado, nomes, marcas, logos ou locais reconhecíveis de qualquer GTA ou outro jogo. GTA é só referência de **escala**. Nomes de lugares são originais e em inglês.
- Parecer "terreno infinito genérico": blocos iguais repetidos, estradas que não levam a nada.
- Travar ou cair abaixo de 30 FPS num celular médio, ou ficar mais de ~4 s carregando.
- Pop-in agressivo: prédios ou chão aparecendo a poucos metros na frente do carro.
- Quebrar a física, as batidas, o raio-X, a sobrevivência ou o recorde salvo (`psx_pg_survival_best`).

## Restrições

- three.js r128, Vite, módulos ES. Nenhuma dependência nova sem necessidade clara.
- Todo asset é feito em código (texturas em canvas, geometria procedural).
- Texto visível em inglês.
- A física consome o mapa pela interface atual (`getGroundInfo`, `sampleHeight`, `sampleSurface`, `colliders`, `spawns`, `targetPath`, `zones`, `mapBounds`, `group`, `dispose`), vista em `src/world/maps_registry.js` (`buildCityCrossMap`). O mundo aberto implementa essa mesma interface.
- `_resolveStaticColliders` em `src/vehicle/vehicle_physics.js` percorre `track.colliders` inteiro a cada passo. O mundo aberto **mantém `colliders` como uma lista viva só com o que está perto** (atualizada quando o jogador muda de bloco), em vez de uma lista com milhares de itens.
- A câmera tem far = 240 e a neblina fecha em 48–195 m (`src/render/psx_pipeline.js`). Neste mapa a visão precisa ir mais longe, com detalhe reduzido à distância.
- Coordenadas até ±4,5 km: precisão de float32 na GPU (~0,5 mm) é suficiente; física em JS usa double.
- Commits só locais; nada de push ou publicação.

## Abordagens consideradas

- **A. Mundo infinito por coordenada:** cada bloco é gerado sozinho a partir da sua posição. Não tem fim, mas sem visão global é difícil ter estradas com destino e cidades com centro e periferia, e minimapa e rotas da IA ficam difíceis.
- **B. Região finita e grande, gerada inteira ao carregar (escolhida pelo dono):** a semente gera de uma vez o terreno, os assentamentos e a malha de estradas da região toda. Só a geometria 3D é montada aos pedaços em volta do carro. Dá lógica de lugar real, minimapa e trânsito nas vias. O custo é ter borda, resolvido com fronteiras naturais.
- **C. Esqueleto desenhado à mão + recheio procedural:** mais fácil de caprichar, mas sempre o mesmo lugar, e sem referência do dono para o traçado.

O dono escolheu **B**, "se conseguir fazer um mapa imenso tipo os dos GTA".

## Como funciona (decidido)

### 1. Geração da região (uma vez, ao abrir o mapa)

Tudo determinístico a partir de uma semente de 32 bits, em etapas puras e testáveis:

1. **Relevo:** um campo de altura de baixa resolução (ruído em oitavas) sobre 9 × 9 km. Bacia plana no centro para a cidade; morros suaves na zona rural; serra em dois lados (a fronteira terrestre); costa e mar nos outros dois lados (a fronteira marítima, com praia).
2. **Assentamentos:** a metrópole no centro (raio ~1,5 km) e 3–4 vilarejos em terreno plano, afastados entre si. Uma zona industrial e um porto ficam entre a cidade e a costa.
3. **Rodovias e anel:** rodovia de pista dupla ligando a metrópole aos vilarejos e ao porto, traçada por caminho de menor custo sobre o relevo (evita encostas íngremes), suavizada em curvas largas. Um anel viário em volta do centro.
4. **Ruas urbanas:** quarteirões de 80–120 m numa grade levemente distorcida, mais apertada no centro e mais solta no subúrbio. Cada vilarejo tem uma rua principal e algumas transversais.
5. **Estradas rurais:** vicinais asfaltadas entre vilarejos e fazendas; estradas de terra até as sedes das fazendas.
6. **Lotes e conteúdo:**
   - centro: torres altas;
   - bairros: prédios médios;
   - subúrbio: casas com quintal e cerca;
   - indústria: galpões e tanques;
   - porto: contêineres e guindastes;
   - beira de rodovia: postos de gasolina;
   - campo: fazendas com campos de cultivo (manchas de cor), celeiros, silos e cercas;
   - por toda parte: árvores, postes e placas.

   A altura dos prédios vem da densidade (distância ao centro + ruído).
7. **O chão segue as estradas:** o terreno é aplanado ao longo das vias e nos lotes, então os carros andam em superfícies coerentes. `sampleSurface` responde asfalto, terra, grama ou areia conforme o lugar.

A saída é uma estrutura de dados: o relevo, o grafo de estradas (nós, arestas, faixas, tipo) e a lista de objetos por bloco. Nada ainda é geometria.

### 2. Streaming por blocos

- A região é dividida em blocos (ordem de 256 m). Os blocos perto do carro têm geometria completa; os do meio, versão simplificada (caixas sem janelas, árvores como cartazes); os longe, só silhuetas grandes ou nada.
- A geometria de cada bloco é montada sob demanda e mesclada por material (poucos draw calls por bloco); árvores, casas e postes repetidos usam InstancedMesh.
- Blocos são montados e descartados aos poucos, alguns por quadro, para não engasgar.
- `colliders` contém só os colisores dos blocos em volta do jogador.
- A neblina e o far da câmera ficam mais longos neste mapa; o horizonte (`src/render/horizon.js`) ganha um estilo para ele.

### 3. Trânsito

- Os carros de IA surgem em faixas da malha a uma distância do jogador, seguem o grafo (escolhem uma saída em cada cruzamento) e são removidos ao ficarem longe atrás.
- Os modos de IA existentes (`src/game/ai_fleet.js`) são adaptados para seguir o grafo neste mapa; nos outros mapas continuam como estão.
- Quantidade limitada pelo orçamento de desempenho (menos no celular).

### 4. Navegação

- Minimapa no HUD, girando com o carro, desenhado de uma imagem pré-renderizada da malha.
- Tela de mapa inteira, aberta pelo menu: mostra a região toda, os nomes dos lugares e a posição do jogador.
- Placas nas rodovias com nomes de lugares originais.

### 5. Lugar no jogo

- O mundo aberto **substitui** o CITY CROSSING (id `cityCross`), com nome novo e original em inglês.
- O jogador começa no centro da cidade.
- O menu de mapa ganha "new seed"; a semente atual é mostrada e pode ser digitada.

## Decisões do construtor após a revisão (o dono pode mudar)

- **Trânsito ambiente separado dos modos de IA.** Neste mapa sempre há trânsito: dezenas de carros leves e cinemáticos que seguem as faixas, param nos cruzamentos e custam pouco. Ao serem tocados (batida, empurrão), viram um carro com física completa (VehicleSim) e depois de parados e longe voltam a ser leves ou somem. A densidade depende do aparelho (menos no celular). Os modos de IA existentes (até 4 carros de física completa) continuam por cima disso, escolhidos no menu como hoje.
- **Perseguidores continuam indo direto ao jogador.** CHASE e POLICE surgem a algumas centenas de metros do jogador (atrás ou de lado, sobre uma via) e mantêm a direção atual, mirando o jogador, com uma ajuda simples: em via, seguem a faixa enquanto ela leva para perto do alvo. Sem busca de rota completa nesta versão. DERBY acontece onde o jogador estiver. As ondas de sobrevivência usam os mesmos pontos de surgimento perto do jogador, não os `aiSpawns` fixos.
- **Borda do mundo:** entrar no mar além da praia afunda o carro e, depois de um instante com a tela escurecendo, ele volta na via mais próxima da margem. Passar da crista da serra faz o mesmo. Um limite rígido existe só bem além disso (no mar e atrás da serra), onde ninguém chega dirigindo normalmente. O relevo existe até 9 × 9 km para a vista não acabar.
- **Os brinquedos de batida continuam:** semáforos, cones, placas e barris viram mobília urbana espalhada por bloco; muros quebráveis, gêiseres e rampas ficam em alguns pontos marcados (canteiro de obras, pátio industrial, praça); o tornado continua global. Todos passam a nascer e sumir com os blocos.
- **Geração fora do quadro principal:** a geração da região roda num Web Worker, com o resultado guardado em cache por semente nessa sessão. No celular, a mesma geração pode usar menos detalhe (menos lotes no campo, menos árvores). O limite de ~4 s vale para o celular de referência.
- **Celular de referência: iPhone (Safari iOS), escolhido pelo dono.** Modelo não informado: o construtor mira um iPhone de alguns anos atrás (WebGL no Safari, memória de aba limitada ~1 GB), com qualidade reduzida automática em telas de toque.

## Como saber que deu certo

- Mesma semente gera exatamente o mesmo mundo (teste de hash do grafo e dos objetos).
- Malha de estradas conexa; nenhum prédio sobre estrada; alturas sempre finitas; a rodovia não tem rampas absurdas (inclinação máxima).
- Geração da região em ≤ 3 s num desktop médio (medida em teste de Node); montagem de um bloco dentro de um orçamento por quadro.
- 60 FPS no desktop e ≥ 30 FPS num celular médio dirigindo a 150 km/h pela cidade.
- Nenhum pop-in visível dentro de ~150 m na direção da viagem.
- Lint, typecheck e testes sem erros; batidas, raio-X e sobrevivência continuam funcionando neste mapa.

## Fica a critério de quem constrói

Tamanho exato dos blocos, distâncias de LOD, algoritmos de ruído e de traçado das vias, nomes de arquivos e módulos, número exato de vilarejos, a paleta e as texturas dentro de "PS1 caprichado", os nomes dos lugares (originais, em inglês), e se lagos entram.
