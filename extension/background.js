// Traductor Flotante - proceso de fondo
// - Traducción de respaldo con Google (cuando el traductor integrado de Chrome no está disponible)
// - OCR de imágenes en un documento "offscreen" (Tesseract), que puede leer imágenes de cualquier sitio
// - Botón de la barra, atajos de teclado y menú contextual

const OFFSCREEN = "offscreen.html";
let creandoOffscreen = null;

async function asegurarOffscreen() {
  const contextos = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (contextos.length) return;
  if (!creandoOffscreen) {
    creandoOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN,
      reasons: ["WORKERS", "BLOBS"],
      justification: "Leer el texto de las imágenes (OCR) para traducirlo.",
    }).finally(() => { creandoOffscreen = null; });
  }
  await creandoOffscreen;
}

// ------------------------------------------------------------ traducción de respaldo (Google)
const SEP = "\n";
async function traducirGoogle(textos, destino, origen = "auto") {
  // Agrupa los textos en bloques de ~4000 caracteres separados por salto de línea
  const limpios = textos.map(t => t.replace(/\s*\n+\s*/g, " ").trim());
  const resultado = new Array(textos.length);
  let bloque = [], largo = 0;
  const lotes = [];
  limpios.forEach((t, i) => {
    if (largo + t.length > 4000 && bloque.length) { lotes.push(bloque); bloque = []; largo = 0; }
    bloque.push(i); largo += t.length + 1;
  });
  if (bloque.length) lotes.push(bloque);

  let detectado = null;
  await Promise.all(lotes.map(async idxs => {
    const q = idxs.map(i => limpios[i]).join(SEP);
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=${encodeURIComponent(origen)}&tl=${encodeURIComponent(destino)}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: "q=" + encodeURIComponent(q),
    });
    if (!r.ok) throw new Error("Google respondió " + r.status);
    const datos = await r.json();
    detectado = detectado || datos[2];
    const texto = (datos[0] || []).map(s => s[0] || "").join("");
    const partes = texto.split(/\n/);
    if (partes.length === idxs.length) {
      idxs.forEach((i, k) => { resultado[i] = partes[k]; });
    } else {
      // si Google cambió los saltos de línea, traducir uno por uno
      for (const i of idxs) {
        const u = `${url.replace(/&sl=[^&]*/, "&sl=" + encodeURIComponent(origen))}&q=${encodeURIComponent(limpios[i])}`;
        const d = await (await fetch(u)).json();
        resultado[i] = (d[0] || []).map(s => s[0] || "").join("");
      }
    }
  }));
  return { traducciones: resultado, origen: detectado };
}

// ------------------------------------------------------------ mensajes
chrome.runtime.onMessage.addListener((msg, sender, responder) => {
  if (msg.destino === "offscreen") return false; // lo atiende el documento offscreen

  if (msg.tipo === "traducir-google") {
    traducirGoogle(msg.textos, msg.idioma, msg.origen || "auto")
      .then(r => responder({ ok: true, ...r }))
      .catch(e => responder({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.tipo === "ocr") {
    (async () => {
      try {
        await asegurarOffscreen();
        const r = await chrome.runtime.sendMessage({ destino: "offscreen", tipo: "ocr", src: msg.src, dataUrl: msg.dataUrl, idioma: msg.idioma });
        responder(r || { ok: false, error: "Sin respuesta del OCR" });
      } catch (e) { responder({ ok: false, error: String(e.message || e) }); }
    })();
    return true;
  }

  if (msg.tipo === "abrir-subtitulos-chrome") {
    chrome.tabs.create({ url: "chrome://settings/accessibility" });
    responder({ ok: true });
    return false;
  }

  if (msg.tipo === "abrir-atajos") {
    chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
    responder({ ok: true });
    return false;
  }
  return false;
});

// ------------------------------------------------------------ barra, atajos y menú contextual
async function enviarATab(tab, mensaje) {
  if (!tab || !tab.id) return;
  try { await chrome.tabs.sendMessage(tab.id, mensaje); } catch (e) { /* página sin content script (chrome://, tienda) */ }
}

// Plan B para videos sin subtítulos: capturar el audio de toda la pestaña.
// Chrome solo lo permite después de un atajo, el icono o el menú contextual de la extensión.
async function capturarPestana(tab) {
  if (!tab || !tab.id) return;
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id, consumerTabId: tab.id });
    enviarATab(tab, { tipo: "voz-pestana", streamId });
  } catch (e) {
    enviarATab(tab, { tipo: "voz-error", error: "No se pudo capturar la pestaña: " + (e.message || e) });
  }
}

chrome.action.onClicked.addListener(tab => enviarATab(tab, { tipo: "alternar-bolita" }));

chrome.commands.onCommand.addListener(async comando => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (comando === "traducir-pagina") enviarATab(tab, { tipo: "alternar-traduccion" });
  if (comando === "traducir-imagenes") enviarATab(tab, { tipo: "alternar-imagenes" });
  if (comando === "subtitulos-pestana") capturarPestana(tab);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "tf-pagina", title: "Traducir / ver original", contexts: ["page", "selection", "link"] });
    chrome.contextMenus.create({ id: "tf-imagen", title: "Traducir el texto de esta imagen", contexts: ["image"] });
    chrome.contextMenus.create({ id: "tf-seleccion", title: "Traducir selección: “%s”", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "tf-voz", title: "Generar subtítulos escuchando esta pestaña", contexts: ["page", "video", "audio"] });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "tf-pagina") enviarATab(tab, { tipo: "alternar-traduccion" });
  if (info.menuItemId === "tf-imagen") enviarATab(tab, { tipo: "traducir-imagen", src: info.srcUrl });
  if (info.menuItemId === "tf-voz") capturarPestana(tab);
  if (info.menuItemId === "tf-seleccion") enviarATab(tab, { tipo: "traducir-seleccion", texto: info.selectionText });
});
