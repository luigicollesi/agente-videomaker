# Importação privada de modelos 3D (GLB / ZIP)

O Studio permite instalar modelos 3D na biblioteca **Object 3D**, sem publicar os GLBs no repositório de código-fonte.

## Pela interface

1. Abra a aba **Object 3D** da biblioteca.
2. Clique em **Importar ZIP / GLB**.
3. Selecione um arquivo ZIP com GLBs ou um único `.glb`.
4. Os modelos aparecem em **Imported Models** e podem ser arrastados para a timeline pelo mesmo fluxo Saved dos outros componentes.

A instalação é local, persistida na biblioteca compartilhada do usuário (por padrão `sharedHome()/library/object3d-local`). Cada projeto recebe uma cópia independente ao usar um asset.

## Pelo CLI

```bash
videomaker object3d install "/caminho/modelos 3D.zip"
videomaker object3d list
videomaker object3d inspect "object3d-local/<id>"
videomaker object3d take "/caminho/meu-projeto" "object3d-local/<id>"
```

`take` copia o modelo para a pasta Saved do projeto, mas **não** cria um clip na timeline. A inserção deve acontecer pelo fluxo normal de biblioteca, ou pela ferramenta MCP de timeline com revisão válida.

## Ferramentas do agente

A skill única **Object3D** descobre assets locais via `object3d_list` e `object3d_inspect`. `object3d_library_import` importa a cópia para o projeto; `timeline_insert_asset` adiciona o clip à timeline somente como uma operação separada.

Os modelos são carregados com `GLTFLoader` no WebGL do clip 3D existente. Materiais e texturas embutidos no GLB são preservados. O inspector expõe `Materials (JSON)`, que aceita uma configuração como:

```json
{
  "Yang": {"color": "#ffcc00", "roughness": 0.35},
  "Yin": {"color": "#202030", "metalness": 0.1}
}
```

Os nomes devem corresponder aos materiais identificados por `object3d_inspect`; valores inválidos são ignorados. O material original permanece inalterado, e as substituições só afetam a instância.

## Limites e proteções

- Apenas **GLB 2.0 autossuficiente** ou ZIP contendo arquivos GLB; arquivos com dependências externas são recusados.
- Até 128 MiB por envio na interface; 64 MiB por GLB, máximo de 64 GLBs por ZIP.
- A importação valida nomes do ZIP, limites de descompressão, CRC, cabeçalho glTF, referências externas e extensões que exigiriam decodificadores não instalados.
- Reimportar o mesmo modelo é idempotente (identificador pelo hash). Instalados existentes não são sobrescritos.
- A biblioteca e os clips existentes permanecem intactos em caso de arquivo inválido.
- Não são incluídos GLBs baixados do Fab no GitHub, no npm ou nas builds oficiais. O usuário deve conferir se sua licença autoriza o uso pretendido e a eventual distribuição de vídeos.
- A cena de cada GLB ainda é um clip individual; a câmera compartilhada entre **múltiplos clips**, o editor visual de partes, keyframes manuais e a exportação MP4 completa são etapas futuras.

Os testes de CI cobrem instalação ZIP/GLB, validação de segurança, catálogo, imports Saved/MCP, visualização WebGL e regressões Text3D. A exportação final do projeto completo ainda exige validação separada.
