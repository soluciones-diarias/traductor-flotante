# Traductor Flotante (extensión para Chrome)

Una bolita flotante, al estilo del traductor de los Samsung Galaxy, para traducir cualquier web en Chrome:

Un clic en la bolita negra despliega las opciones (vuelve a hacer clic o haz clic fuera para cerrarlas). Arrástrala para moverla. Cada opción se enciende o se apaga por separado (borde verde = activa):

1. **Traducir página** (botón azul): traduce la página y también lo que va apareciendo al deslizar. Otro clic vuelve al original.
2. **✋ Traducir imágenes:** lee el texto de las imágenes visibles (OCR) y pone la traducción encima, del color del globo. Si pasas el mouse sobre una traducción, ves el original.
3. **🎬 Video con subtítulos:** traduce los subtítulos existentes (en YouTube los activa solo, incluidos los automáticos).
4. **🎤 Video sin subtítulos:** **escucha el audio del video**, genera los subtítulos y los traduce casi en tiempo real, sobre el video (también en pantalla completa). Si un sitio bloquea el audio, usa **Alt+V** o clic derecho → *Generar subtítulos escuchando esta pestaña*. En Netflix y otros sitios con DRM usa el *Subtitulado instantáneo* de Chrome (botón en Configuración).
5. **💬 Video corrido (1 línea):** como 🎤, pero en una sola línea que fluye: lo que se está diciendo ahora, precedido del final de la frase anterior (máx. ~16 palabras).
6. **👥 Varias voces:** al tocarlo pregunta **cuántas personas hablan** (2 por defecto, hasta 6). Separa a cada persona por su voz (tono, timbre y brillo) y la marca como **P1, P2…** con un color distinto; si la voz cambia a mitad de frase, corta la línea aunque no haya pausa. Funciona muy bien con voces claramente distintas (hombre/mujer, grave/aguda) y regular con voces parecidas o con música de fondo.
7. **Motor de voz local (opcional, en ⚙️ › Motor de voz):** con *Servidor local* 🎤 y 👥 usan WhisperLiveKit en tu PC (puntuación real, frases completas y separación de hablantes con el modelo de NVIDIA). Instalación: [codigo_auditado_Trad](https://github.com/soluciones-diarias/codigo_auditado_Trad). Si el motor está apagado, la extensión avisa y sigue con el motor de Chrome.
8. **⚙️ Configuración:** idioma de destino, idioma del texto de las imágenes, idioma del audio, motor de traducción, mostrar el original en los subtítulos, "Traducir siempre este sitio" y ocultar la bolita.

En los modos de audio los subtítulos se muestran como conversación: las dos últimas frases, la anterior más tenue. Estilo **Ordenado** (por defecto, como YouTube): cada frase aparece completa de una vez; estilo **Inmediato**: palabra por palabra (se elige en Configuración).

Atajos: **Alt+T** (página), **Alt+I** (imágenes), **Alt+V** (escuchar la pestaña). El icono de la barra muestra u oculta la bolita.

**Motor de traducción:** usa el traductor integrado de Chrome (gratis, en tu equipo, sin enviar datos). Si no está disponible para un idioma, usa el traductor de Google como respaldo. Se puede elegir en Opciones.

## Instalar (2 minutos)

1. Descarga **[dist/traductor-flotante.zip](dist/traductor-flotante.zip)** (botón *Download raw file*) y descomprímelo en una carpeta fija, por ejemplo `C:\Users\IVANCSP\Music\traductor-flotante`. No la borres después, porque Chrome la usa desde ahí.
2. En Chrome abre `chrome://extensions`.
3. Activa **Modo de desarrollador** (arriba a la derecha).
4. Pulsa **Cargar descomprimida** y elige la carpeta del paso 1 (la que contiene `manifest.json`).
5. Fija el icono: pieza de rompecabezas 🧩 → 📌 *Traductor Flotante*.
6. Recarga las pestañas que ya tenías abiertas.

Requisito: **Chrome 138 o superior** (`chrome://settings/help`).

### Actualizar
Descarga el zip nuevo, reemplaza los archivos de la carpeta y en `chrome://extensions` pulsa el botón ↻ de la extensión.

## Notas
- La primera vez que traduces un idioma con el motor de Chrome, se descarga el modelo de ese idioma (aparece el porcentaje en la bolita).
- **Imágenes:** el OCR corre en tu PC (Tesseract). Tarda 1–3 s por imagen y funciona mejor con texto nítido. Para manga o manhwa elige *Japonés*, *Coreano* o *Chino* en "Idioma del texto en las imágenes" (la primera vez descarga unos MB). Las imágenes dibujadas en `<canvas>` y las de fondo CSS no se leen.
- No funciona en páginas internas de Chrome (`chrome://`) ni en la Chrome Web Store, porque Chrome lo prohíbe.

## Estructura
```
extension/
  manifest.json      configuración de la extensión (Manifest V3)
  content.js         bolita, traducción en vivo, manito y subtítulos
  background.js      traducción de respaldo, menú contextual, atajos
  offscreen.html/js  OCR de imágenes (Tesseract)
  icons/             icono
  lib/               motor OCR (lo agrega el workflow "Empaquetar extensión")
dist/traductor-flotante.zip   extensión lista para instalar
```
