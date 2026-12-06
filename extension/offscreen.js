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
  const ctx = lienzo.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, 0, 0, w, h);
  const salida = await lienzo.convertToBlob({ type: "image/png" });
  return { blob: salida, escala, ancho: bmp.width, alto: bmp.height };
}

function bloquesDesdeResultado(data, escala) {
  const bloques = [];
  for (const b of data.blocks || []) {
    for (const p of b.paragraphs || []) {
      const lineas = (p.lines || []).filter(l => l.confidence >= 45 && /[\p{L}]{2,}/u.test(l.text));
      if (!lineas.length) continue;
      const texto = lineas.map(l => l.text.trim()).join(" ").replace(/\s+/g, " ").trim();
      const letras = (texto.match(/\p{L}/gu) || []).length;
      if (letras < 3 || letras / texto.length < 0.5) continue;
      const x0 = Math.min(...lineas.map(l => l.bbox.x0)), y0 = Math.min(...lineas.map(l => l.bbox.y0));
      const x1 = Math.max(...lineas.map(l => l.bbox.x1)), y1 = Math.max(...lineas.map(l => l.bbox.y1));
      bloques.push({
        texto,
        confianza: Math.round(lineas.reduce((s, l) => s + l.confidence, 0) / lineas.length),
        caja: { x: x0 / escala, y: y0 / escala, w: (x1 - x0) / escala, h: (y1 - y0) / escala },
      });
    }
  }
  return bloques;
}

async function ocr({ src, dataUrl, idioma }) {
  const img = await cargarImagen(src, dataUrl);
  const w = await obtenerWorker(idioma || "eng");
  const { data } = await w.recognize(img.blob, {}, { blocks: true, text: false });
  return { ok: true, ancho: img.ancho, alto: img.alto, bloques: bloquesDesdeResultado(data, img.escala) };
}

chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (msg.destino !== "offscreen" || msg.tipo !== "ocr") return false;
  // de a una imagen a la vez
  cola = cola.then(() => ocr(msg)).then(r => responder(r), e => responder({ ok: false, error: String(e.message || e) }));
  return true;
});
