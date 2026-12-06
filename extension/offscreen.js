// Documento offscreen: lee el texto de las imágenes con Tesseract (OCR) dentro de la extensión.
// Tiene permiso para descargar imágenes de cualquier sitio (sin bloqueo CORS).

const LANG_LOCAL = ["eng"];   // incluido en la extensión
const LANG_REMOTO = "https://cdn.jsdelivr.net/npm/@tesseract.js-data/{lang}/4.0.0_best_int";
let worker = null, idiomaWorker = null, cola = Promise.resolve();

async function obtenerWorker(idioma) {
  if (worker && idiomaWorker === idioma) return worker;
  if (worker) { try { await worker.terminate(); } catch (e) {} worker = null; }
  if (typeof Tesseract === "undefined") throw new Error("Falta el motor OCR (carpeta lib). Descarga la extensión completa desde el .zip del repositorio.");
  const local = idioma.split("+").every(l => LANG_LOCAL.includes(l));
  worker = await Tesseract.createWorker(idioma, 1, {
    workerPath: chrome.runtime.getURL("lib/worker.min.js"),
    corePath: chrome.runtime.getURL("lib/core/"),
    langPath: local ? chrome.runtime.getURL("lib/lang") : LANG_REMOTO.replace("{lang}", idioma.split("+")[0]),
    workerBlobURL: false,
    cacheMethod: local ? "none" : "write",
    gzip: true,
  });
  await worker.setParameters({ preserve_interword_spaces: "1" });
  idiomaWorker = idioma;
  return worker;
}

async function cargarImagen(src, dataUrl) {
  const r = await fetch(dataUrl || src, { credentials: "omit", referrerPolicy: "no-referrer-when-downgrade" });
  if (!r.ok) throw new Error("No se pudo descargar la imagen (" + r.status + ")");
  const blob = await r.blob();
  const bmp = await createImageBitmap(blob);
  // Agrandar imágenes pequeñas mejora mucho el reconocimiento
  const escala = Math.max(1, Math.min(2.5, 1400 / Math.max(bmp.width, 1)));
  const w = Math.round(bmp.width * escala), h = Math.round(bmp.height * escala);
  const lienzo = new OffscreenCanvas(w, h);
  const ctx = lienzo.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, w, h);
  const salida = await lienzo.convertToBlob({ type: "image/png" });
  return { blob: salida, escala, ancho: bmp.width, alto: bmp.height, ctx, w, h };
}

function limpiarLinea(s) {
  return s.replace(/(^|\s)[|!l1](?=\s|$)/g, "$1I").replace(/\s+/g, " ").trim();   // "|" suelto suele ser "I"
}

// Agrupa líneas cercanas (una debajo de otra y solapadas en horizontal) = un globo / párrafo
// Color de fondo alrededor del texto (para que la traducción se vea integrada en el globo)
function colorFondo(ctx, W, H, x0, y0, x1, y1) {
  const m = 5, pts = [];
  for (let i = 0; i <= 10; i++) {
    const x = x0 + (x1 - x0) * i / 10, y = y0 + (y1 - y0) * i / 10;
    pts.push([x, y0 - m], [x, y1 + m], [x0 - m, y], [x1 + m, y]);
  }
  const muestras = [];
  for (const [x, y] of pts) {
    if (x < 0 || y < 0 || x >= W || y >= H) continue;
    const d = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
    muestras.push([d[0], d[1], d[2]]);
  }
  if (!muestras.length) return { fondo: "#fff", tinta: "#111" };
  const lum = c => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  muestras.sort((a, b) => lum(a) - lum(b));
  const medio = muestras.slice(Math.floor(muestras.length * 0.35), Math.ceil(muestras.length * 0.9) || 1);
  const prom = [0, 1, 2].map(k => Math.round(medio.reduce((s, c) => s + c[k], 0) / medio.length));
  return { fondo: `rgb(${prom.join(",")})`, tinta: lum(prom) > 140 ? "#111" : "#fff" };
}

function bloquesDesdeResultado(data, escala, img) {
  const lineas = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const texto = limpiarLinea(l.text || "");
    if (l.confidence < 45 || !/\p{L}{2,}/u.test(texto)) continue;
    lineas.push({ texto, conf: l.confidence, x0: l.bbox.x0, y0: l.bbox.y0, x1: l.bbox.x1, y1: l.bbox.y1 });
  }
  lineas.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const grupos = [];
  for (const l of lineas) {
    const alto = l.y1 - l.y0;
    const g = grupos.find(g => {
      const ultima = g.lineas[g.lineas.length - 1];
      const hueco = l.y0 - ultima.y1;
      const solapeX = Math.min(l.x1, g.x1) - Math.max(l.x0, g.x0);
      const altoMedio = (alto + (ultima.y1 - ultima.y0)) / 2;
      return hueco < altoMedio * 0.9 && hueco > -altoMedio * 0.6 && solapeX > -altoMedio * 0.5 &&
             Math.abs(alto - (ultima.y1 - ultima.y0)) < altoMedio * 0.6;
    });
    if (g) { g.lineas.push(l); g.x0 = Math.min(g.x0, l.x0); g.y0 = Math.min(g.y0, l.y0); g.x1 = Math.max(g.x1, l.x1); g.y1 = Math.max(g.y1, l.y1); }
    else grupos.push({ lineas: [l], x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1 });
  }
  const bloques = [];
  for (const g of grupos) {
    const texto = g.lineas.map(l => l.texto).join(" ").replace(/-\s+(\p{Ll})/gu, "$1").replace(/\s+/g, " ").trim();
    const letras = (texto.match(/\p{L}/gu) || []).length;
    if (letras < 3 || letras / texto.length < 0.5) continue;
    const colores = img ? colorFondo(img.ctx, img.w, img.h, g.x0, g.y0, g.x1, g.y1) : { fondo: "#fff", tinta: "#111" };
    bloques.push({
      texto, lineas: g.lineas.length, ...colores,
      confianza: Math.round(g.lineas.reduce((s, l) => s + l.conf, 0) / g.lineas.length),
      caja: { x: g.x0 / escala, y: g.y0 / escala, w: (g.x1 - g.x0) / escala, h: (g.y1 - g.y0) / escala },
    });
  }
  return bloques;
}

async function ocr({ src, dataUrl, idioma }) {
  const img = await cargarImagen(src, dataUrl);
  const w = await obtenerWorker(idioma || "eng");
  const { data } = await w.recognize(img.blob, {}, { blocks: true, text: false });
  return { ok: true, ancho: img.ancho, alto: img.alto, bloques: bloquesDesdeResultado(data, img.escala, img) };
}

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (msg.destino !== "offscreen" || msg.tipo !== "ocr") return false;
  // de a una imagen a la vez
  cola = cola.then(() => ocr(msg)).then(r => responder(r), e => responder({ ok: false, error: String(e.message || e) }));
  return true;
});
