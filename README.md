# Traductor Flotante (extensión para Chrome)

Una bolita flotante, al estilo del traductor de los Samsung Galaxy, para traducir cualquier web en Chrome:

- **Clic en la bolita** traduce la página al español. Mientras deslizas, también traduce lo que va apareciendo (scroll infinito, comentarios, chats). Otro clic vuelve al original.
- **✋ Manito:** traduce el texto **dentro de las imágenes** (cómics, manga, memes, capturas). Mientras deslizas, cada imagen visible se lee con OCR y la traducción aparece encima, en el mismo lugar del texto. Si pasas el mouse sobre una traducción, ves el original.
- **🎬 Videos:** traduce los subtítulos (en YouTube activa los subtítulos, incluidos los automáticos, y los muestra en español; en otros sitios usa las pistas de subtítulos del video).
- **🎤 Videos sin subtítulos:** el botón abre Accesibilidad para activar los *Subtítulos instantáneos* de Chrome (con traducción), que escuchan el audio y lo traducen.
- **⚙️ Opciones:** idioma de destino, idioma del texto de las imágenes, motor de traducción, "Traducir siempre este sitio" y ocultar la bolita por sitio.
- **Extras:** clic derecho → *Traducir selección* / *Traducir el texto de esta imagen*; atajos **Alt+T** (página) y **Alt+I** (imágenes); el icono de la barra muestra u oculta la bolita.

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
