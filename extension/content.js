// Traductor Flotante - se ejecuta dentro de cada página
// Bolita flotante: traducir la página (también lo que aparece al deslizar), manito para traducir
// el texto de las imágenes visibles, y traducción de subtítulos de videos.
(() => {
  if (window.__traductorFlotante || !document.documentElement || document.documentElement.nodeName !== "HTML") return;
  window.__traductorFlotante = true;

  // =============================================================== configuración
  const HOST = location.hostname;
  const CONF_DEF = { idioma: "es", idiomaOCR: "eng", idiomaVoz: "en-US", verOriginal: false, numVoces: 2, estiloSubs: "ordenado", motorVoz: "chrome", motor: "auto", siempre: [], ocultos: [], visible: true };
  let conf = { ...CONF_DEF };
  const IDIOMAS = [["es", "Español"], ["en", "Inglés"], ["pt", "Portugués"], ["fr", "Francés"], ["it", "Italiano"],
    ["de", "Alemán"], ["ja", "Japonés"], ["ko", "Coreano"], ["zh", "Chino"], ["ru", "Ruso"]];
  const IDIOMAS_OCR = [["eng", "Inglés"], ["spa", "Español"], ["jpn", "Japonés"], ["kor", "Coreano"], ["chi_sim", "Chino simplificado"],
    ["chi_tra", "Chino tradicional"], ["fra", "Francés"], ["deu", "Alemán"], ["por", "Portugués"], ["ita", "Italiano"], ["rus", "Ruso"]];
  const OCR_A_ISO = { eng: "en", spa: "es", jpn: "ja", kor: "ko", chi_sim: "zh", chi_tra: "zh-Hant", fra: "fr", deu: "de", por: "pt", ita: "it", rus: "ru" };

  // Sitios con "Trusted Types" (ej. YouTube): usar una política propia para insertar HTML
  let politicaTT = null;
  try { if (self.trustedTypes && trustedTypes.createPolicy) politicaTT = trustedTypes.createPolicy("traductor-flotante", { createHTML: s => s }); } catch (e) {}
  const ponerHTML = (el, html) => { try { el.innerHTML = politicaTT ? politicaTT.createHTML(html) : html; } catch (e) { el.textContent = html.replace(/<[^>]+>/g, " "); } };

  const guardarConf = () => chrome.storage.sync.set({ conf });
  const enviar = msg => new Promise(res => {
    try { chrome.runtime.sendMessage(msg, r => { void chrome.runtime.lastError; res(r); }); }
    catch (e) { res({ ok: false, error: "La extensión se actualizó: recarga la página." }); }
  });

  // =============================================================== motor de traducción
  const cache = new Map();                  // "es|texto" -> traducción
  const traductores = new Map();            // "en>es" -> Translator
  let detector = null, chromeDeshabilitado = false;

  async function detectarIdioma(texto) {
    try {
      if (!("LanguageDetector" in self)) return null;
      if (!detector) detector = await LanguageDetector.create();
      const r = await detector.detect(texto.slice(0, 2000));
      const mejor = r && r[0];
      return mejor && mejor.confidence > 0.4 && mejor.detectedLanguage !== "und" ? mejor.detectedLanguage : null;
    } catch (e) { return null; }
  }

  function traductorChrome(origen, destino) {
    const clave = origen + ">" + destino;
    if (traductores.has(clave)) return traductores.get(clave);
    if (!("Translator" in self) || chromeDeshabilitado) return Promise.resolve(null);
    const promesa = (async () => {
      const opciones = { sourceLanguage: origen, targetLanguage: destino };
      const disp = await Translator.availability(opciones).catch(() => "unavailable");
      if (disp === "unavailable") return null;
      return Translator.create({
        ...opciones,
        monitor(m) {
          m.addEventListener("downloadprogress", e => {
            const pct = Math.round((e.loaded || 0) * 100);
            if (pct < 100) aviso(`Descargando el idioma (${pct}%)… solo la primera vez`, 4000);
          });
        },
      });
    })().catch(e => { traductores.delete(clave); throw e; });
    traductores.set(clave, promesa);
    return promesa;
  }

  // Traducción con tiempo máximo (para subtítulos: si tarda, se muestra el original)
  let limiteTrad = 3000;   // baja a 0,4 s mientras el traductor esté bloqueado (ej. descargando el idioma)
  const conLimite = (promesa, ms) => Promise.race([promesa, new Promise((_, rej) => setTimeout(() => rej(new Error("lento")), Math.min(ms, limiteTrad)))])
    .then(r => { limiteTrad = 3000; return r; }, e => { if (e.message === "lento") limiteTrad = 400; throw e; });

  // Traduce una lista de textos. "pista" = idioma de origen si ya se conoce (ej. OCR).
  async function traducirLote(textos, pista) {
    const destino = conf.idioma;
    const salida = new Array(textos.length);
    const pendientes = [];
    textos.forEach((t, i) => {
      const c = cache.get(destino + "|" + t);
      if (c !== undefined) salida[i] = c; else pendientes.push(i);
    });
    if (!pendientes.length) return salida;

    const lista = pendientes.map(i => textos[i]);
    let hecho = false;
    if (conf.motor !== "google" && "Translator" in self && !chromeDeshabilitado) {
      try {
        const origen = pista || await detectarIdioma(lista.join("\n"));
        if (origen && origen.split("-")[0] === destino) {
          lista.forEach((t, k) => { salida[pendientes[k]] = t; cache.set(destino + "|" + t, t); });
          return salida;
        }
        const tr = origen ? await traductorChrome(origen.split("-")[0] === "zh" ? origen : origen.split("-")[0], destino) : null;
        if (tr) {
          for (let k = 0; k < lista.length; k += 12) {
            const trozo = lista.slice(k, k + 12);
            const res = await Promise.all(trozo.map(t => tr.translate(t).catch(() => null)));
            res.forEach((r, j) => {
              if (r != null) { salida[pendientes[k + j]] = r; cache.set(destino + "|" + trozo[j], r); }
            });
          }
          hecho = pendientes.every(i => salida[i] !== undefined);
        }
      } catch (e) {
        if (e && e.name === "NotAllowedError") chromeDeshabilitado = true;
        console.debug("[Traductor Flotante] traductor de Chrome no disponible:", e);
      }
      if (conf.motor === "chrome" && !hecho) {
        const faltan = pendientes.filter(i => salida[i] === undefined);
        if (faltan.length) aviso("El traductor de Chrome no está disponible para este idioma. Cambia el motor a “Automático”.", 5000);
        faltan.forEach(i => { salida[i] = textos[i]; });
        return salida;
      }
    }
    if (!hecho) {
      const faltan = pendientes.filter(i => salida[i] === undefined);
      const r = await enviar({ tipo: "traducir-google", textos: faltan.map(i => textos[i]), idioma: destino });
      if (r && r.ok) {
        faltan.forEach((i, k) => {
          const t = r.traducciones[k] ?? textos[i];
          salida[i] = t; cache.set(destino + "|" + textos[i], t);
        });
      } else {
        faltan.forEach(i => { salida[i] = textos[i]; });
        throw new Error((r && r.error) || "No se pudo traducir");
      }
    }
    return salida;
  }

  // =============================================================== traducción de la página
  const SALTAR = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE", "KBD",
    "SAMP", "VAR", "SVG", "MATH", "CANVAS", "IFRAME", "OBJECT", "TEMPLATE", "HEAD", "TITLE"]);
  const originales = new WeakMap();   // nodo de texto -> texto original
  const aplicado = new WeakMap();     // nodo de texto -> texto que pusimos nosotros
  const tocados = new Set();          // nodos traducidos (para restaurar)
  const attrsOrig = new Map();        // elemento -> {placeholder, title}
  let paginaActiva = false, tituloOriginal = null;
  let cola = new Set(), temporizador = null, enCurso = 0;

  const esTextoUtil = t => t.length > 1 && /\p{L}{2,}/u.test(t) && !/^[\s\d\p{P}\p{S}]+$/u.test(t);

  function nodoValido(n) {
    const p = n.parentElement;
    if (!p || p.closest("#tf-raiz, #tf-capa, [translate='no'], .notranslate, [contenteditable=''], [contenteditable='true']")) return false;
    for (let e = p; e && e !== document.body; e = e.parentElement) if (SALTAR.has(e.nodeName)) return false;
    return esTextoUtil(n.nodeValue.trim());
  }

  const io = new IntersectionObserver(entradas => {
    for (const en of entradas) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      for (const n of en.target.childNodes) if (n.nodeType === 3 && nodoValido(n) && !tocados.has(n)) cola.add(n);
      const el = en.target;
      if (el.placeholder || el.title) encolarAtributos(el);
    }
    programar();
  }, { rootMargin: "900px 0px 900px 0px" });

  function escanear(raiz) {
    if (!raiz) return;
    if (raiz.nodeType === 3) { if (nodoValido(raiz)) io.observe(raiz.parentElement); return; }
    if (raiz.nodeType !== 1 || raiz.closest?.("#tf-raiz, #tf-capa")) return;
    const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
    const padres = new Set();
    for (let n = w.nextNode(); n; n = w.nextNode()) if (!tocados.has(n) && nodoValido(n)) padres.add(n.parentElement);
    padres.forEach(p => io.observe(p));
    raiz.querySelectorAll?.("[placeholder],[title]").forEach(el => io.observe(el));
  }

  const colaAttrs = new Set();
  function encolarAtributos(el) { if (!attrsOrig.has(el)) colaAttrs.add(el); }

  function programar() {
    clearTimeout(temporizador);
    temporizador = setTimeout(vaciarCola, 120);
  }

  async function vaciarCola() {
    if (!paginaActiva) return;
    const nodos = [...cola].filter(n => n.isConnected).slice(0, 120);
    nodos.forEach(n => cola.delete(n));
    const attrs = [...colaAttrs].slice(0, 30);
    attrs.forEach(e => colaAttrs.delete(e));
    if (!nodos.length && !attrs.length) { estadoCarga(); return; }

    const textos = [], mapa = [];
    nodos.forEach(n => {
      const orig = originales.get(n) ?? n.nodeValue;
      originales.set(n, orig);
      mapa.push({ n, orig }); textos.push(orig.trim());
    });
    attrs.forEach(el => {
      const o = { placeholder: el.getAttribute("placeholder"), title: el.getAttribute("title") };
      attrsOrig.set(el, o);
      if (o.placeholder && esTextoUtil(o.placeholder)) { textos.push(o.placeholder); mapa.push({ el, attr: "placeholder" }); }
      if (o.title && esTextoUtil(o.title)) { textos.push(o.title); mapa.push({ el, attr: "title" }); }
    });

    enCurso++; estadoCarga();
    try {
      const unicos = [...new Set(textos)];
      const trad = await traducirLote(unicos);
      const dic = new Map(unicos.map((t, i) => [t, trad[i]]));
      if (!paginaActiva) return;
      observadorPausado = true;
      mapa.forEach(m => {
        if (m.n) {
          const t = dic.get(m.orig.trim());
          if (t == null || !m.n.isConnected) return;
          const ini = m.orig.match(/^\s*/)[0], fin = m.orig.match(/\s*$/)[0];
          const nuevo = ini + t + fin;
          if (m.n.nodeValue !== nuevo) m.n.nodeValue = nuevo;
          aplicado.set(m.n, nuevo); tocados.add(m.n);
        } else {
          const t = dic.get(m.el.getAttribute(m.attr));
          if (t) m.el.setAttribute(m.attr, t);
        }
      });
      observadorPausado = false;
    } catch (e) {
      aviso("⚠️ " + e.message, 5000);
    } finally {
      enCurso--;
      if (cola.size || colaAttrs.size) programar(); else estadoCarga();
    }
  }

  let observadorPausado = false;
  const mo = new MutationObserver(cambios => {
    if (observadorPausado || !paginaActiva) return;
    for (const c of cambios) {
      if (c.type === "characterData") {
        const n = c.target;
        if (tocados.has(n) && aplicado.get(n) !== n.nodeValue) {      // la web cambió el texto
          originales.set(n, n.nodeValue); tocados.delete(n);
          if (nodoValido(n)) cola.add(n);
        }
      } else {
        c.addedNodes.forEach(escanear);
      }
    }
    if (cola.size) programar();
  });

  async function traducirPagina() {
    if (paginaActiva) return;
    paginaActiva = true;
    actualizarEstado();
    aviso("Traduciendo la página…", 1800);
    escanear(document.body);
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
    if (document.title && esTextoUtil(document.title)) {
      tituloOriginal = document.title;
      traducirLote([document.title]).then(([t]) => { if (paginaActiva && t) document.title = t; }).catch(() => {});
    }
    if (videoActivo) reiniciarVideo();
  }

  function restaurarPagina() {
    paginaActiva = false;
    mo.disconnect(); io.disconnect();
    cola.clear(); colaAttrs.clear();
    tocados.forEach(n => { const o = originales.get(n); if (o != null && n.isConnected) n.nodeValue = o; });
    tocados.clear();
    attrsOrig.forEach((o, el) => {
      if (!el.isConnected) return;
      if (o.placeholder != null) el.setAttribute("placeholder", o.placeholder);
      if (o.title != null) el.setAttribute("title", o.title);
    });
    attrsOrig.clear();
    if (tituloOriginal) document.title = tituloOriginal;
    actualizarEstado();
    estadoCarga();
    aviso("Texto original", 1200);
  }

  const alternarPagina = () => paginaActiva ? restaurarPagina() : traducirPagina();

  // =============================================================== manito: texto en imágenes
  let imagenesActivo = false;
  const estadoImg = new WeakMap();      // img -> "cola" | "leyendo" | "hecho" | "nada" | "error"
  const resultadosOCR = new Map();      // src -> {ancho, alto, bloques:[{caja, trad, texto}]}
  const capas = new Map();              // img -> div superpuesto
  const colaImg = [];
  let procesandoImg = false;

  const ioImg = new IntersectionObserver(entradas => {
    for (const en of entradas) if (en.isIntersecting && en.intersectionRatio >= 0.35) encolarImagen(en.target);
  }, { threshold: [0, 0.35, 0.6] });

  const moImg = new MutationObserver(cambios => {
    for (const c of cambios) {
      if (c.type === "attributes" && c.target.nodeName === "IMG") { estadoImg.delete(c.target); quitarCapa(c.target); ioImg.unobserve(c.target); ioImg.observe(c.target); continue; }
      c.addedNodes.forEach(n => {
        if (n.nodeName === "IMG") ioImg.observe(n);
        else if (n.querySelectorAll) n.querySelectorAll("img").forEach(i => ioImg.observe(i));
      });
    }
  });

  function imagenValida(img) {
    if (!img.isConnected || img.closest("#tf-raiz, #tf-capa")) return false;
    if (!img.complete || img.naturalWidth < 140 || img.naturalHeight < 70) return false;
    const r = img.getBoundingClientRect();
    return r.width >= 110 && r.height >= 60;
  }

  function encolarImagen(img, forzar) {
    if (!forzar && !imagenesActivo) return;
    if (!img.complete) { img.addEventListener("load", () => encolarImagen(img, forzar), { once: true }); return; }
    if (!forzar && !imagenValida(img)) return;
    const est = estadoImg.get(img);
    if (est && est !== "error") { if (est === "hecho") dibujarCapa(img); return; }
    estadoImg.set(img, "cola");
    forzar ? colaImg.unshift(img) : colaImg.push(img);
    procesarImagenes();
  }

  async function datosImagen(img) {
    const src = img.currentSrc || img.src;
    if (src.startsWith("data:")) return { dataUrl: src };
    if (src.startsWith("blob:") || new URL(src, location.href).origin === location.origin) {
      try {
        const c = document.createElement("canvas");
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        return { dataUrl: c.toDataURL("image/png") };
      } catch (e) { /* imagen protegida: que la descargue la extensión */ }
    }
    return { src: new URL(src, location.href).href };
  }

  async function procesarImagenes() {
    if (procesandoImg) return;
    procesandoImg = true;
    estadoCarga();
    try {
      while (colaImg.length) {
        const img = colaImg.shift();
        if (!img.isConnected) continue;
        const r0 = img.getBoundingClientRect();
        const lejos = r0.bottom < -innerHeight || r0.top > innerHeight * 2;
        if (lejos && estadoImg.get(img) === "cola" && imagenesActivo) { estadoImg.delete(img); continue; } // ya pasó de largo
        const src = img.currentSrc || img.src;
        let res = resultadosOCR.get(src + "|" + conf.idioma);
        if (!res) {
          estadoImg.set(img, "leyendo");
          marcarImagen(img, "Leyendo…");
          const datos = await datosImagen(img);
          const ocr = await enviar({ tipo: "ocr", ...datos, idioma: conf.idiomaOCR });
          if (!ocr || !ocr.ok) {
            estadoImg.set(img, "error"); marcarImagen(img, null);
            console.debug("[Traductor Flotante] OCR:", ocr && ocr.error);
            if (ocr && /lib|motor OCR/.test(ocr.error || "")) { aviso("⚠️ " + ocr.error, 7000); break; }
            continue;
          }
          let bloques = ocr.bloques;
          if (bloques.length) {
            const trad = await traducirLote(bloques.map(b => b.texto), OCR_A_ISO[conf.idiomaOCR]).catch(() => null);
            bloques = bloques.map((b, i) => ({ ...b, trad: trad ? trad[i] : b.texto }))
              .filter(b => b.trad && b.trad.trim().toLowerCase() !== b.texto.trim().toLowerCase());
          }
          res = { ancho: ocr.ancho, alto: ocr.alto, bloques };
          resultadosOCR.set(src + "|" + conf.idioma, res);
        }
        marcarImagen(img, null);
        estadoImg.set(img, res.bloques.length ? "hecho" : "nada");
        if (res.bloques.length) dibujarCapa(img);
      }
    } finally {
      procesandoImg = false;
      estadoCarga();
    }
  }

  // capa superpuesta (fuera del flujo de la página, sigue a la imagen al desplazar)
  const capaRaiz = document.createElement("div");
  capaRaiz.id = "tf-capa";
  const capaSombra = capaRaiz.attachShadow({ mode: "open" });
  ponerHTML(capaSombra, `<style>
    :host { all: initial; }
    .img { position: absolute; pointer-events: none; }
    .caja { position: absolute; display: flex; align-items: center; justify-content: center; text-align: center;
      background: #fff; color: #111; border-radius: 8px; padding: 1px 3px; box-sizing: border-box;
      font: 600 14px/1.15 "Segoe UI", "Comic Sans MS", system-ui, sans-serif; overflow: hidden; pointer-events: auto;
      transition: opacity .15s; word-break: break-word; hyphens: auto; }
    .caja:hover { opacity: .06; }
    .marca { position: absolute; background: #111; color: #fff; font: 600 11px system-ui, sans-serif; padding: 3px 8px;
      border-radius: 20px; pointer-events: none; }
    .sub { position: absolute; left: 0; right: 0; text-align: center; pointer-events: none; }
    .sub span { display: inline-block; background: rgba(0,0,0,.82); color: #fff; font: 600 20px/1.3 system-ui, sans-serif;
      padding: 4px 12px; border-radius: 8px; max-width: 90%; }
  </style><div id="contenedor" style="position:absolute;top:0;left:0;width:0;height:0"></div>`);
  const contenedorCapa = capaSombra.getElementById("contenedor");
  document.documentElement.appendChild(capaRaiz);
  Object.assign(capaRaiz.style, { position: "absolute", top: "0", left: "0", width: "0", height: "0", zIndex: "2147483646", pointerEvents: "none" });

  const marcas = new Map();
  function marcarImagen(img, texto) {
    let m = marcas.get(img);
    if (!texto) { if (m) { m.remove(); marcas.delete(img); } return; }
    if (!m) { m = document.createElement("div"); m.className = "marca"; contenedorCapa.appendChild(m); marcas.set(img, m); }
    m.textContent = "🔍 " + texto;
    posicionar();
  }

  function ajustarTexto(caja, altoLinea) {
    let t = Math.min(36, Math.max(10, altoLinea ? altoLinea * 1.1 : caja.clientHeight * 0.45));
    caja.style.fontSize = t + "px";
    while (t > 8 && (caja.scrollHeight > caja.clientHeight + 1 || caja.scrollWidth > caja.clientWidth + 1)) {
      t -= 1; caja.style.fontSize = t + "px";
    }
  }

  function dibujarCapa(img) {
    const res = resultadosOCR.get((img.currentSrc || img.src) + "|" + conf.idioma);
    if (!res || capas.has(img)) { posicionar(); return; }
    const div = document.createElement("div");
    div.className = "img";
    div.dataset.ancho = res.ancho; div.dataset.alto = res.alto;
    res.bloques.forEach(b => {
      const c = document.createElement("div");
      c.className = "caja";
      c.textContent = b.trad;
      c.title = "Original: " + b.texto;
      if (b.fondo) { c.style.background = b.fondo; c.style.color = b.tinta || "#111"; }
      c.dataset.lineas = b.lineas || 1;
      c.dataset.x = b.caja.x; c.dataset.y = b.caja.y; c.dataset.w = b.caja.w; c.dataset.h = b.caja.h;
      div.appendChild(c);
    });
    contenedorCapa.appendChild(div);
    capas.set(img, div);
    posicionar(true);
  }

  function quitarCapa(img) { const d = capas.get(img); if (d) { d.remove(); capas.delete(img); } }
  function quitarTodasLasCapas() { capas.forEach(d => d.remove()); capas.clear(); marcas.forEach(m => m.remove()); marcas.clear(); }

  let rafPos = 0;
  function posicionar(reajustar) {
    if (rafPos) return;
    rafPos = requestAnimationFrame(() => {
      rafPos = 0;
      const sx = scrollX, sy = scrollY;
      capas.forEach((div, img) => {
        if (!img.isConnected) { div.remove(); capas.delete(img); return; }
        const r = img.getBoundingClientRect();
        const visible = r.width > 0 && r.height > 0 && r.bottom > -200 && r.top < innerHeight + 200 && getComputedStyle(img).visibility !== "hidden";
        div.style.display = visible ? "block" : "none";
        if (!visible) return;
        const fx = r.width / div.dataset.ancho, fy = r.height / div.dataset.alto;
        const cambio = div.dataset.fx !== String(fx);
        Object.assign(div.style, { left: r.left + sx + "px", top: r.top + sy + "px", width: r.width + "px", height: r.height + "px" });
        if (cambio || reajustar) {
          div.dataset.fx = fx;
          for (const c of div.children) {
            const w = c.dataset.w * fx, h = c.dataset.h * fy;
            const px = Math.max(4, w * 0.035), py = Math.max(3, h * 0.1);
            Object.assign(c.style, {
              left: c.dataset.x * fx - px + "px", top: c.dataset.y * fy - py + "px",
              width: w + px * 2 + "px", height: h + py * 2 + "px",
            });
            ajustarTexto(c, h / (c.dataset.lineas || 1));
          }
        }
      });
      marcas.forEach((m, img) => {
        const r = img.getBoundingClientRect();
        Object.assign(m.style, { left: r.left + sx + 8 + "px", top: r.top + sy + 8 + "px" });
      });
    });
  }
  addEventListener("scroll", () => posicionar(), { passive: true, capture: true });
  addEventListener("resize", () => posicionar(true), { passive: true });
  setInterval(() => { if (capas.size || marcas.size) posicionar(); }, 600);

  function activarImagenes() {
    imagenesActivo = true;
    actualizarEstado();
    document.querySelectorAll("img").forEach(i => ioImg.observe(i));
    moImg.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset"] });
    aviso("✋ Traducción de imágenes activada: desliza y las imágenes se traducen solas", 3500);
  }
  function desactivarImagenes() {
    imagenesActivo = false;
    actualizarEstado();
    ioImg.disconnect(); moImg.disconnect(); colaImg.length = 0;
    quitarTodasLasCapas();
    aviso("Imágenes en original", 1200);
  }
  const alternarImagenes = () => imagenesActivo ? desactivarImagenes() : activarImagenes();

  // =============================================================== subtítulos de video
  // Capa propia de subtítulos: sigue al video y también funciona en pantalla completa
  const subsRaiz = document.createElement("div");
  subsRaiz.id = "tf-subs";
  const subsSombra = subsRaiz.attachShadow({ mode: "open" });
  ponerHTML(subsSombra, `<style>
    :host { all: initial; }
    .caja { position: fixed; z-index: 2147483647; pointer-events: none; display: none; text-align: center; }
    .caja.ver { display: block; }
    .linea { display: inline-block; max-width: 92%; background: rgba(8,8,8,.84); color: #fff; border-radius: 9px; padding: 5px 14px 6px;
      font: 600 clamp(15px, 2.1vw, 28px)/1.3 "Segoe UI", system-ui, sans-serif; text-shadow: 0 1px 2px #000; }
    .linea.parcial { color: #e5e7eb; }
    .txt { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .filaconv { margin-top: 5px; }
    .filaconv.vieja { opacity: .62; }
    .filaconv.vieja .linea { font-size: clamp(13px, 1.7vw, 23px); }
    .hab { display: inline-block; color: #111; font-size: .62em; font-weight: 800; padding: 1px 6px; border-radius: 6px; margin-right: 8px; vertical-align: .18em; }
    .filaconv .txt { display: inline; }
    .orig { display: block; margin-top: 3px; font: 500 clamp(11px, 1.2vw, 15px)/1.3 "Segoe UI", system-ui, sans-serif; color: #cbd5e1; opacity: .9; }
  </style><div class="caja" id="caja"><span class="linea" id="linea"></span></div>`);
  const subsCaja = subsSombra.getElementById("caja"), subsLinea = subsSombra.getElementById("linea");
  document.documentElement.appendChild(subsRaiz);
  let videoSubs = null, tOcultarSub = null, rafSubs = 0;

  function mostrarSubtitulo(video, texto, original, parcial) {
    videoSubs = video;
    if (!subsCaja.contains(subsLinea)) { subsCaja.textContent = ""; subsCaja.appendChild(subsLinea); }
    subsLinea.textContent = "";
    const tx = document.createElement("span"); tx.className = "txt"; tx.textContent = texto; subsLinea.appendChild(tx);
    subsLinea.classList.toggle("parcial", !!parcial);
    if (original && conf.verOriginal) {
      const o = document.createElement("span"); o.className = "orig"; o.textContent = original; subsLinea.appendChild(o);
    }
    subsCaja.classList.add("ver");
    clearTimeout(tOcultarSub);
    tOcultarSub = setTimeout(ocultarSubtitulo, parcial ? 3500 : 3000);
    seguirVideo();
  }
  // Modo conversación (audio): las 2 últimas frases, con etiqueta P1/P2… si se separan voces
  const COLORES_P = ["#60a5fa", "#f472b6", "#facc15", "#4ade80"];
  let convHist = [], convParcial = null, convSeq = 0, convUltimoFinal = 0;
  function mostrarConversacion(video, item) {
    videoSubs = video;
    if (item.parcial) {
      if (item.seq < convUltimoFinal) return;          // llegó tarde
      convParcial = item;
    } else {
      convUltimoFinal = Math.max(convUltimoFinal, item.seq);
      item.t = Date.now();
      convHist.push(item); convHist.sort((a, b) => a.seq - b.seq); convHist = convHist.slice(-2);
      if (convParcial && convParcial.seq <= item.seq) convParcial = null;
    }
    let lineas = [...convHist, ...(convParcial ? [convParcial] : [])].slice(-2);
    if (modoCorrido) {
      // una sola línea que fluye: últimas frases terminadas + lo que se está diciendo, máx. ~16 palabras
      const recientes = convHist.filter(h => Date.now() - (h.t || 0) < 6000).map(h => h.texto);
      const texto = [...recientes, convParcial ? convParcial.texto : ""].join(" ").replace(/\s+/g, " ").trim();
      const pal = texto.split(" ");
      lineas = texto ? [{ texto: (pal.length > 16 ? "… " : "") + pal.slice(-16).join(" "), parcial: !!convParcial }] : [];
    }
    subsCaja.textContent = "";
    lineas.forEach((l, i) => {
      const fila = document.createElement("div"); fila.className = "filaconv" + (i < lineas.length - 1 ? " vieja" : "");
      const caja = document.createElement("span"); caja.className = "linea" + (l.parcial ? " parcial" : "");
      if (l.hablante) {
        const p = document.createElement("b"); p.className = "hab"; p.textContent = "P" + l.hablante;
        p.style.background = COLORES_P[(l.hablante - 1) % 4]; caja.appendChild(p);
        caja.style.borderLeft = "4px solid " + COLORES_P[(l.hablante - 1) % 4];
      }
      const tx = document.createElement("span"); tx.className = "txt"; tx.textContent = l.texto; caja.appendChild(tx);
      if (l.original && conf.verOriginal) { const o = document.createElement("span"); o.className = "orig"; o.textContent = l.original; caja.appendChild(o); }
      fila.appendChild(caja); subsCaja.appendChild(fila);
    });
    subsCaja.classList.add("ver");
    clearTimeout(tOcultarSub);
    tOcultarSub = setTimeout(() => { convHist = []; convParcial = null; ocultarSubtitulo(); }, 3500);
    seguirVideo();
  }
  function ocultarSubtitulo() {
    subsCaja.classList.remove("ver");
    if (!subsCaja.contains(subsLinea)) { subsCaja.textContent = ""; subsCaja.appendChild(subsLinea); }
  }
  function seguirVideo() {
    if (rafSubs) return;
    const paso = () => {
      rafSubs = 0;
      if (!subsCaja.classList.contains("ver") || !videoSubs) return;
      const fs = document.fullscreenElement;
      const padre = fs && !fs.contains(subsRaiz) ? fs : (!fs && subsRaiz.parentNode !== document.documentElement ? document.documentElement : null);
      if (padre) padre.appendChild(subsRaiz);
      const r = videoSubs.getBoundingClientRect();
      Object.assign(subsCaja.style, { left: r.left + "px", width: r.width + "px", bottom: Math.max(innerHeight - r.bottom + r.height * 0.1, 8) + "px" });
      rafSubs = requestAnimationFrame(paso);
    };
    rafSubs = requestAnimationFrame(paso);
  }

  // ---------- 1) video CON subtítulos: traducir los existentes
  let videoActivo = false, moYT = null;
  const pistasGenericas = new Map();   // video -> pista
  const ytOriginal = new WeakMap(), ytAplicado = new WeakMap();
  const esYouTube = () => /(^|\.)youtube\.com$/.test(HOST);

  async function traducirSegmentosYT() {
    const segs = [...document.querySelectorAll(".ytp-caption-segment")].filter(s => ytAplicado.get(s) !== s.textContent);
    if (!segs.length) return;
    segs.forEach(s => ytOriginal.set(s, s.textContent));
    const textos = [...new Set(segs.map(s => s.textContent.trim()).filter(Boolean))];
    if (!textos.length) return;
    try {
      const trad = await traducirLote(textos);
      const dic = new Map(textos.map((t, i) => [t, trad[i]]));
      segs.forEach(s => {
        const t = dic.get((ytOriginal.get(s) || "").trim());
        if (t && s.isConnected && s.textContent === ytOriginal.get(s)) { s.textContent = t; ytAplicado.set(s, t); }
      });
    } catch (e) { /* siguiente frase */ }
  }

  function activarYouTube() {
    const boton = document.querySelector(".ytp-subtitles-button");
    if (!boton) { aviso("Abre un video para traducir sus subtítulos.", 3000); return false; }
    if (boton.style.display === "none" || boton.getAttribute("aria-disabled") === "true") {
      aviso("Este video no tiene subtítulos. Usa <b>🎤 Video sin subtítulos</b>.", 5000, true);
      return false;
    }
    if (boton.getAttribute("aria-pressed") === "false") boton.click();
    moYT = new MutationObserver(() => traducirSegmentosYT());
    moYT.observe(document.querySelector("#movie_player") || document.body, { childList: true, subtree: true, characterData: true });
    traducirSegmentosYT();
    return true;
  }

  function activarVideosGenericos() {
    let alguno = false;
    document.querySelectorAll("video").forEach(v => {
      const pista = [...v.textTracks].find(t => t.kind === "subtitles" || t.kind === "captions");
      if (!pista) return;
      alguno = true;
      pista.mode = "hidden";
      pistasGenericas.set(v, pista);
      pista.oncuechange = async () => {
        const textos = [...(pista.activeCues || [])].map(c => (c.text || "").replace(/<[^>]+>/g, "").trim()).filter(Boolean);
        if (!textos.length) { ocultarSubtitulo(); return; }
        try { const trad = await traducirLote(textos); mostrarSubtitulo(v, trad.join("\n"), textos.join(" ")); } catch (e) { }
      };
    });
    return alguno;
  }

  function activarVideo() {
    if (!document.querySelector("video")) { aviso("No hay videos en esta página.", 2500); return; }
    if (vozActiva) desactivarVoz(true);
    const ok = esYouTube() ? activarYouTube() : activarVideosGenericos();
    if (!ok) {
      if (!esYouTube()) aviso("Este video no tiene subtítulos. Usa <b>🎤 Video sin subtítulos</b>.", 5000, true);
      return;
    }
    videoActivo = true; actualizarEstado();
    aviso("🎬 Traduciendo los subtítulos del video", 2500);
  }
  function desactivarVideo(silencio) {
    videoActivo = false; actualizarEstado();
    if (moYT) { moYT.disconnect(); moYT = null; }
    document.querySelectorAll(".ytp-caption-segment").forEach(s => { const o = ytOriginal.get(s); if (o && ytAplicado.get(s) === s.textContent) s.textContent = o; });
    pistasGenericas.forEach(p => { p.oncuechange = null; if (p.mode === "hidden") p.mode = "showing"; });
    pistasGenericas.clear();
    ocultarSubtitulo();
    if (!silencio) aviso("Subtítulos originales", 1200);
  }
  function reiniciarVideo() { if (videoActivo) { desactivarVideo(true); activarVideo(); } }
  const alternarVideo = () => videoActivo ? desactivarVideo() : activarVideo();

  // ---------- 2) video SIN subtítulos: escuchar el audio y generarlos
  let vozActiva = false, rec = null, pistaVoz = null, videoVoz = null, flujoPestana = null, ctxAudio = null;
  let tUltimoResultado = 0, huboResultados = false, avisoPlanB = false, vigilante = null;
  let parcialPendiente = "", parcialMostrado = "", tParcial = null;
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;

  function videoPrincipal() {
    const vids = [...document.querySelectorAll("video")].filter(v => { const r = v.getBoundingClientRect(); return r.width > 80 && r.height > 60; });
    vids.sort((a, b) => (!b.paused - !a.paused) || (b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight));
    return vids[0] || null;
  }

  // ---- separar hablantes: tono (F0), timbre (centroide) y brillo de cada tramo de voz
  let modoVoces = false, ultimoModoVoces = false, modoCorrido = false, modoCorridoUltimo = false;
  let ctxAnalisis = null, tAnalisis = null, marcos = [], hablantes = [], hablanteActual = 0;
  let inicioTramo = 0, cambioDetectado = false, tCambio = 0;
  const mediana = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  // escalas para normalizar cada característica (semitonos, Hz, log-ratio)
  const ESCALA = { st: 2.6, c: 520, b: 0.32 };
  function tono(buf, sr) {
    const n = buf.length >> 1, x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = buf[i * 2];
    const fs = sr / 2, minL = Math.floor(fs / 400), maxL = Math.floor(fs / 70);
    let energia = 0; for (let i = 0; i < n; i++) energia += x[i] * x[i];
    if (!energia) return null;
    let mejor = -1, mejorL = 0;
    for (let L = minL; L <= maxL; L++) {
      let s = 0; for (let i = 0; i < n - L; i++) s += x[i] * x[i + L];
      s /= (n - L);
      if (s > mejor) { mejor = s; mejorL = L; }
    }
    return mejor / (energia / n) > 0.35 ? fs / mejorL : null;
  }
  function iniciarAnalisis(pista) {
    try {
      ctxAnalisis = new AudioContext();
      const src = ctxAnalisis.createMediaStreamSource(new MediaStream([pista]));
      const an = ctxAnalisis.createAnalyser(); an.fftSize = 2048; an.smoothingTimeConstant = 0; src.connect(an);
      const td = new Float32Array(2048), fd = new Float32Array(1024), sr = ctxAnalisis.sampleRate;
      tAnalisis = setInterval(() => {
        an.getFloatTimeDomainData(td);
        let rms = 0; for (let i = 0; i < td.length; i++) rms += td[i] * td[i];
        if (Math.sqrt(rms / td.length) < 0.012) return;            // silencio
        const f0 = tono(td, sr);
        if (!f0) return;
        an.getFloatFrequencyData(fd);
        let num = 0, den = 0, bajo = 0, alto = 0;
        for (let i = 2; i < fd.length; i++) {
          const hz = i * sr / 2048; if (hz > 6000) break;
          const m = Math.pow(10, fd[i] / 20);
          num += hz * m; den += m;
          if (hz < 1000) bajo += m; else if (hz > 2000) alto += m;
        }
        const ahora = Date.now();
        marcos.push({ t: ahora, st: 12 * Math.log2(f0 / 100), c: den ? num / den : 0, b: Math.log10((alto + 1e-6) / (bajo + 1e-6)) });
        if (marcos.length > 400) marcos.shift();
        detectarCambio(ahora);
      }, 45);
    } catch (e) { console.debug("[Traductor Flotante] análisis de voz no disponible", e); }
  }
  function detenerAnalisis() {
    clearInterval(tAnalisis); tAnalisis = null;
    if (ctxAnalisis) { ctxAnalisis.close().catch(() => {}); ctxAnalisis = null; }
    marcos = []; hablantes = []; hablanteActual = 0; cambioDetectado = false;
  }
  function perfil(lista) {
    if (lista.length < 5) return null;
    return { st: mediana(lista.map(m => m.st)), c: mediana(lista.map(m => m.c)), b: mediana(lista.map(m => m.b)) };
  }
  const distancia = (a, b) => Math.hypot((a.st - b.st) / ESCALA.st, (a.c - b.c) / ESCALA.c, (a.b - b.b) / ESCALA.b);
  // ¿cambió la voz respecto de lo que va del tramo actual? (corta la línea aunque no haya pausa)
  let tUltimoCambio = 0;
  const cercano = p => hablantes.reduce((m, h, i) => { const d = distancia(p, h); return d < m.d ? { d, i } : m; }, { d: Infinity, i: -1 });
  function detectarCambio(ahora) {
    if (!modoVoces || cambioDetectado || ahora - tUltimoCambio < 1200) return;   // nadie cambia de turno tan rápido
    const tramo = marcos.filter(m => m.t >= inicioTramo && m.t < ahora - 450);
    const reciente = marcos.filter(m => m.t >= ahora - 450);
    const pt = perfil(tramo), pr = perfil(reciente);
    if (!pt || !pr || tramo.length < 12) return;
    if (distancia(pt, pr) <= 1.9) return;
    // comparar a quién se parece lo que va del tramo con a quién se parece la voz reciente
    const ct = cercano(pt), cr = cercano(pr);
    const distintos = ct.i < 0 || ct.i !== cr.i;
    const hayLugar = hablantes.length < conf.numVoces && (cr.d > 1.5 || ct.d > 1.5);
    if (distintos || hayLugar) { cambioDetectado = true; tCambio = ahora; tUltimoCambio = ahora; }
  }
  // asigna el tramo terminado a uno de los N hablantes (N elegido por el usuario)
  function hablanteDe(consumir) {
    const hasta = consumir && cambioDetectado ? tCambio - 250 : Date.now();
    const p = perfil(marcos.filter(m => m.t >= inicioTramo && m.t <= hasta));
    if (!p) { if (consumir) { inicioTramo = hasta; cambioDetectado = false; } return hablanteActual || 1; }
    let mejor = -1, dmin = Infinity;
    hablantes.forEach((h, i) => { const d = distancia(p, h); if (d < dmin) { dmin = d; mejor = i; } });
    const nueva = mejor < 0 || (dmin > 1.5 && hablantes.length < conf.numVoces);
    if (!consumir) return nueva ? hablantes.length + 1 : mejor + 1;
    if (nueva) { hablantes.push({ ...p, n: 1 }); mejor = hablantes.length - 1; }
    else {
      const h = hablantes[mejor]; h.n++;
      const a = Math.max(0.12, 1 / h.n);
      h.st += (p.st - h.st) * a; h.c += (p.c - h.c) * a; h.b += (p.b - h.b) * a;
    }
    hablanteActual = mejor + 1;
    inicioTramo = hasta; cambioDetectado = false;
    return hablanteActual;
  }

  // ---- frases cortas y puntuación deducida
  const MAX_PALABRAS = 9;
  const CORTES = new Set(["and", "but", "so", "because", "then", "that", "which", "or", "when", "if", "while", "after", "before",
    "y", "pero", "entonces", "porque", "que", "o", "cuando", "si", "mientras", "luego", "e", "mas", "ou", "mais", "et", "mais", "und", "aber"]);
  function puntoDeCorte(pal, max = MAX_PALABRAS) {
    for (let i = max; i >= max - 4 && i > 2; i--) if (CORTES.has((pal[i] || "").toLowerCase())) return i;
    return max;
  }
  const PREGUNTA = {
    en: /^(what|why|how|where|who|whom|whose|when|which|is|are|am|was|were|do|does|did|can|could|would|will|should|shall|may|might|have|has|had|isn't|aren't|don't|doesn't|didn't|can't|won't|wouldn't|shouldn't|haven't|hasn't|right|really)\b|\b(right|okay|ok|isn't it|don't you|aren't you)$/i,
    es: /^(qu[ée]|por qu[ée]|c[óo]mo|d[óo]nde|qui[ée]n(es)?|cu[áa]ndo|cu[áa]l(es)?|cu[áa]nto|en serio|verdad)\b|\b(verdad|no|cierto)$/i,
    pt: /^(o que|por que|como|onde|quem|quando|qual|quanto|sério)\b/i,
    fr: /^(quoi|pourquoi|comment|où|qui|quand|quel|quelle|est-ce)\b/i,
    it: /^(cosa|perché|come|dove|chi|quando|quale|quanto)\b/i,
    de: /^(was|warum|wie|wo|wer|wann|welche|ist|sind|hast|kannst)\b/i,
  };
  const EXCLAMA = {
    en: /^(wow|whoa|oh my god|oh my gosh|omg|oh no|oh yeah|surprise|amazing|awesome|incredible|unbelievable|no way|yes|yay|hey|congratulations|happy birthday|watch out|look out|help|stop|come on|let's go|holy|damn|thank you so much|i love it|i love you|perfect|great|nice|cool|oops|ouch)\b/i,
    es: /^(sorpresa|guau|wow|vaya|incre[íi]ble|vamos|ay|cuidado|ayuda|felicidades|no puede ser|qu[ée] bien|genial|perfecto|bravo|hola|gracias|dios m[íi]o|basta|para|ojo)\b/i,
    pt: /^(surpresa|nossa|uau|incrível|vamos|cuidado|socorro|parabéns|que legal|meu deus)\b/i,
    fr: /^(surprise|waouh|incroyable|attention|au secours|félicitations|allez|mon dieu)\b/i,
    it: /^(sorpresa|wow|incredibile|attenzione|aiuto|congratulazioni|andiamo|mamma mia)\b/i,
    de: /^(überraschung|wow|unglaublich|achtung|hilfe|glückwunsch|los geht's|mein gott)\b/i,
  };
  function puntuar(texto, cierre, inicio = true) {
    let s = texto.trim();
    if (!s) return s;
    if (inicio) s = s.charAt(0).toUpperCase() + s.slice(1);
    if (conf.idiomaVoz.startsWith("en")) s = s.replace(/\bi\b/g, "I").replace(/\bi'(m|ll|ve|d)\b/g, "I'$1");
    if (!cierre || /[.!?…]$/.test(s)) return s;
    const l = conf.idiomaVoz.split("-")[0];
    if (PREGUNTA[l] && PREGUNTA[l].test(s)) return s + "?";
    if (EXCLAMA[l] && (EXCLAMA[l].test(s) || s.split(/\s+/).length <= 2 && EXCLAMA[l].test(s.split(/\s+/)[0]))) return s + "!";
    return s + ".";
  }

  async function traducirYMostrar(texto, final) {
    if (!texto) return;
    const seq = final ? ++convSeq : convSeq + 0.5;
    const hablante = modoVoces ? hablanteDe(final) : null;
    let trad = texto;
    try { [trad] = await conLimite(traducirLote([texto], conf.idiomaVoz.split("-")[0]), 3000); } catch (e) { }
    if (vozActiva) mostrarConversacion(videoVoz, { seq, texto: trad, original: texto, parcial: !final, hablante });
  }
  function programarParcial(texto) {
    parcialPendiente = texto;
    if (tParcial) return;
    tParcial = setTimeout(() => {
      tParcial = null;
      if (parcialPendiente && parcialPendiente !== parcialMostrado) { parcialMostrado = parcialPendiente; traducirYMostrar(parcialPendiente, false); }
    }, 350);
  }

  // ---------- motor de voz LOCAL (WhisperLiveKit en tu PC: puntuación real y hablantes)
  let grabador = null, wlkVistas = 0, wlkUltimoHab = 1, forzarChrome = false, colaEnvio = Promise.resolve();
  const usarLocal = () => conf.motorVoz === "local" && !forzarChrome;

  function partirFrase(texto) {
    const pal = texto.split(/\s+/).filter(Boolean);
    if (pal.length <= 14) return [texto];
    const piezas = []; let off = 0;
    while (pal.length - off > 14) { const c = puntoDeCorte(pal.slice(off), 10); piezas.push(pal.slice(off, off + c).join(" ")); off += c; }
    piezas.push(pal.slice(off).join(" "));
    return piezas;
  }
  async function mostrarFraseLocal(texto, hab, final) {
    const piezas = final ? partirFrase(texto) : [texto];
    for (const p of piezas) {
      const seq = final ? ++convSeq : convSeq + 0.5;
      let t = p;
      try { [t] = await conLimite(traducirLote([p], conf.idiomaVoz.split("-")[0]), 3000); } catch (e) { }
      if (vozActiva) mostrarConversacion(videoVoz, { seq, texto: t, original: p, parcial: !final, hablante: modoVoces ? (hab || 1) : null });
    }
  }
  function procesarWLK(d) {
    if (!vozActiva || !usarLocal() || !d) return;
    if (d.type === "config" || d.type === "ready_to_stop") return;
    if (d.type === "error" || d.error) { aviso("⚠️ Motor local: " + (d.error || "error"), 6000); return; }
    const lineas = (d.lines || []).filter(l => l.speaker !== -2 && (l.text || "").trim());
    if (!lineas.length && !d.buffer_transcription) return;
    huboResultados = true; tUltimoResultado = Date.now();
    const completas = []; let pendiente = "", pendHab = wlkUltimoHab;
    lineas.forEach((l, i) => {
      const frases = (l.text.trim().match(/[^.!?…]+[.!?…]+["')\]»]*|[^.!?…]+$/g) || []).map(s => s.trim()).filter(Boolean);
      const ultima = i === lineas.length - 1;
      frases.forEach((f, k) => {
        const terminada = /[.!?…]["')\]»]*$/.test(f) || !ultima;    // las líneas anteriores ya están cerradas
        if (terminada) completas.push({ texto: f, hab: l.speaker });
        else { pendiente = f; pendHab = l.speaker; }
      });
    });
    if (completas.length < wlkVistas) wlkVistas = completas.length;   // el motor corrigió frases anteriores
    for (let i = wlkVistas; i < completas.length; i++) { mostrarFraseLocal(completas[i].texto, completas[i].hab, true); wlkUltimoHab = completas[i].hab; }
    wlkVistas = completas.length;
    const enCurso = [pendiente, d.buffer_transcription || ""].join(" ").replace(/\s+/g, " ").trim();
    if (!ordenadoGlobal() && enCurso) mostrarFraseLocal(enCurso, pendHab, false);
  }
  const ordenadoGlobal = () => conf.estiloSubs !== "inmediato" && !modoCorrido;

  async function iniciarLocal() {
    wlkVistas = 0; wlkUltimoHab = 1;
    const r = await enviar({ tipo: "wlk-inicio", idioma: conf.idiomaVoz.split("-")[0] });
    if (r && r.ok === false) { errorLocal(r.error); return; }
    const tipos = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
    const mt = tipos.find(t => self.MediaRecorder && MediaRecorder.isTypeSupported(t));
    try {
      grabador = new MediaRecorder(new MediaStream([pistaVoz]), mt ? { mimeType: mt, audioBitsPerSecond: 48000 } : undefined);
    } catch (e) { errorLocal("No se pudo grabar el audio del video: " + e.message); return; }
    grabador.ondataavailable = ev => {
      if (!ev.data || !ev.data.size) return;
      // enviar en orden estricto (el motor recibe un único flujo de audio continuo)
      colaEnvio = colaEnvio.then(async () => {
        const b = new Uint8Array(await ev.data.arrayBuffer());
        let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        try { chrome.runtime.sendMessage({ tipo: "wlk-audio", datos: btoa(s) }, () => void chrome.runtime.lastError); } catch (e) { }
      });
    };
    grabador.start(250);
  }
  function detenerLocal() {
    if (grabador) { try { grabador.stop(); } catch (e) { } grabador = null; }
    enviar({ tipo: "wlk-fin" });
  }
  function errorLocal(motivo) {
    if (!vozActiva || forzarChrome) return;
    const modo = modoVoces, corr = modoCorrido;
    aviso(`⚠️ ${motivo || "El motor local no responde."} Uso el motor de Chrome mientras tanto.<br>Para el motor local: ejecuta <b>Iniciar_Subtitulos.bat</b> (Música › SubtitulosIA).`, 9000, true);
    desactivarVoz(true);
    forzarChrome = true;              // dura hasta que apagues y vuelvas a encender 🎤/👥
    activarVoz(null, modo, corr);
  }

  async function iniciarReconocimiento() {
    if (!vozActiva || !pistaVoz || pistaVoz.readyState !== "live") return;
    if (usarLocal()) return iniciarLocal();
    rec = new SR();
    rec.lang = conf.idiomaVoz;
    rec.continuous = true;
    rec.interimResults = true;
    try {
      const disp = await SR.available({ langs: [conf.idiomaVoz], processLocally: true });
      if (disp === "available") rec.processLocally = true;
      else if (disp === "downloadable") SR.install({ langs: [conf.idiomaVoz], processLocally: true }).catch(() => {});
    } catch (e) { /* sin modo local: usa el servicio de Google */ }
    // ---- armado de frases: "ordenado" (frase completa de una vez, como YouTube) o "inmediato"
    const offsets = new Map();
    let pend = null, tPausa = null;            // pend = {j, pal, off, desde} texto aún no mostrado como frase
    const ordenado = () => conf.estiloSubs !== "inmediato" && !modoCorrido;
    const maxPal = () => ordenado() ? 8 : MAX_PALABRAS;
    function cerrarFrase(j, pal, desde, hasta, cierre) {
      const texto = pal.slice(desde, hasta).join(" ");
      if (!texto) return;
      traducirYMostrar(puntuar(texto, cierre, desde === 0 || inicios.has(j + ":" + desde)), true);
      if (cierre) inicios.add(j + ":" + hasta);
      offsets.set(j, hasta);
      parcialPendiente = ""; parcialMostrado = "";
      inicioFrase = Date.now();
    }
    const inicios = new Set();
    let inicioFrase = Date.now();
    function procesar(j, pal, esFinal, porPausa) {
      let off = Math.min(offsets.get(j) || 0, pal.length);
      const ahora = Date.now();
      // la voz cambió (Varias voces): lo que había hasta ahora es de la persona anterior
      if (modoVoces && cambioDetectado && pal.length - off >= 2) {
        const hasta = Math.max(off + 1, pal.length - 1);   // la última palabra probablemente ya es de la nueva voz
        cerrarFrase(j, pal, off, hasta, true); off = hasta;
      }
      while (pal.length - off > maxPal() + (ordenado() ? 0 : 2)) {
        const corte = puntoDeCorte(pal.slice(off), maxPal());
        cerrarFrase(j, pal, off, off + corte, false); off += corte;
      }
      const resto = pal.length - off;
      if (!resto) return;
      if (esFinal || porPausa) cerrarFrase(j, pal, off, pal.length, true);
      else if (ordenado() && resto >= 3 && ahora - inicioFrase > 2600) {
        // cortar antes de un conector ("and", "pero"…) si lo hay, para que la frase quede natural
        let k = -1;
        for (let i = pal.length - 1; i >= off + 2; i--) if (CORTES.has(pal[i].toLowerCase())) { k = i; break; }
        cerrarFrase(j, pal, off, k > 0 ? k : pal.length, false);
      }
      else if (!ordenado()) programarParcial(puntuar(pal.slice(off).join(" "), false, off === 0 || inicios.has(j + ":" + off)));
    }
    rec.onresult = e => {
      huboResultados = true; tUltimoResultado = Date.now();
      for (let j = e.resultIndex; j < e.results.length; j++) {
        const r = e.results[j];
        const pal = r[0].transcript.trim().split(/\s+/).filter(Boolean);
        if (!(offsets.get(j) || 0) && !pend) inicioFrase = Date.now();
        procesar(j, pal, r.isFinal, false);
        pend = r.isFinal ? null : { j, pal };
      }
      // pausa al hablar (sin resultados nuevos ~0,7 s): cerrar la frase en curso
      clearTimeout(tPausa);
      tPausa = setTimeout(() => { if (pend && vozActiva) { procesar(pend.j, pend.pal, false, true); pend = null; } }, 700);
    };
    rec.onerror = e => {
      if (["not-allowed", "service-not-allowed", "audio-capture"].includes(e.error)) {
        aviso("⚠️ Chrome no permitió escuchar el audio de este video. Prueba con <b>Alt+V</b> (escuchar toda la pestaña).", 7000, true);
        desactivarVoz(true);
      } else if (e.error === "language-not-supported") {
        aviso("⚠️ Idioma del audio no disponible. Cámbialo en ⚙️ Configuración.", 6000); desactivarVoz(true);
      } else if (e.error === "network") {
        aviso("⚠️ Sin conexión con el servicio de voz. Reintentando…", 3000);
      }
    };
    rec.onend = () => { if (vozActiva) setTimeout(iniciarReconocimiento, 300); };
    try { rec.start(pistaVoz); }
    catch (err) { aviso("⚠️ No se pudo iniciar el reconocimiento de voz: " + err.message, 6000); desactivarVoz(true); }
  }

  async function activarVoz(flujo, voces = ultimoModoVoces, corrido = modoCorridoUltimo) {
    modoVoces = ultimoModoVoces = !!voces;
    modoCorrido = modoCorridoUltimo = !!corrido && !voces;
    if (!SR && !usarLocal()) { aviso("Tu navegador no tiene reconocimiento de voz. Usa el Subtitulado instantáneo de Chrome (⚙️).", 6000); return; }
    if (!usarLocal() && !("processLocally" in SR.prototype)) {
      aviso("Tu Chrome necesita actualizarse para escuchar videos (chrome://settings/help). Mientras tanto usa el Subtitulado instantáneo (⚙️).", 8000, true);
      return;
    }
    if (videoActivo) desactivarVideo(true);
    videoVoz = videoPrincipal();
    if (flujo) {
      flujoPestana = flujo;
      pistaVoz = flujo.getAudioTracks()[0];
      // al capturar la pestaña Chrome la silencia: volver a reproducir el audio
      try { ctxAudio = new AudioContext(); ctxAudio.createMediaStreamSource(flujo).connect(ctxAudio.destination); } catch (e) { }
    } else {
      if (!videoVoz) { aviso("No hay videos en esta página.", 2500); return; }
      if (videoVoz.paused) {
        aviso("▶️ Reproduce el video y empezaré a escucharlo…", 3500);
        videoVoz.addEventListener("playing", () => { if (!vozActiva) activarVoz(null, voces, corrido); }, { once: true });
        return;
      }
      try {
        const stream = (videoVoz.captureStream || videoVoz.mozCaptureStream).call(videoVoz);
        pistaVoz = stream.getAudioTracks()[0];
      } catch (e) { pistaVoz = null; }
      if (!pistaVoz) {
        aviso("No pude tomar el audio de este video (sitio protegido). Prueba con <b>Alt+V</b> o clic derecho → “Generar subtítulos escuchando esta pestaña”.", 8000, true);
        return;
      }
    }
    if (!videoVoz) videoVoz = { getBoundingClientRect: () => ({ left: innerWidth * 0.1, width: innerWidth * 0.8, bottom: innerHeight - 20, height: 200 }) };
    vozActiva = true; huboResultados = false; avisoPlanB = false; tUltimoResultado = Date.now();
    convHist = []; convParcial = null;
    actualizarEstado();
    if (modoVoces && !usarLocal()) { inicioTramo = Date.now(); iniciarAnalisis(pistaVoz); }
    aviso(`${usarLocal() ? "🖥️ Motor local · " : ""}${modoVoces ? (usarLocal() ? "👥 Separando voces" : `👥 Separando ${conf.numVoces} voces`) : modoCorrido ? "💬 Subtítulo corrido" : "🎤 Escuchando el video"} (${conf.idiomaVoz.split("-")[0]} → ${conf.idioma})…`, 3000);
    iniciarReconocimiento();
    clearInterval(vigilante);
    vigilante = setInterval(() => {
      if (!vozActiva) return;
      if (pistaVoz && pistaVoz.readyState !== "live") { desactivarVoz(); return; }
      const sonando = videoVoz instanceof HTMLMediaElement ? !videoVoz.paused && !videoVoz.muted && videoVoz.volume > 0 : true;
      if (!huboResultados && sonando && Date.now() - tUltimoResultado > 20000 && !avisoPlanB && !flujoPestana) {
        avisoPlanB = true;
        if (usarLocal()) { aviso("El motor local aún no devuelve texto. Si es la primera vez puede estar cargando el modelo (1-2 min). Revisa <b>Estado_Subtitulos.bat</b>.", 9000, true); return; }
        aviso("¿No aparecen subtítulos? Este sitio puede bloquear el audio del video. Prueba con <b>Alt+V</b> (escucha toda la pestaña) o revisa el idioma del audio en ⚙️.", 9000, true);
      }
    }, 2000);
  }

  function desactivarVoz(silencio) {
    vozActiva = false; modoVoces = false; modoCorrido = false; actualizarEstado();
    if (!silencio) forzarChrome = false;
    detenerAnalisis();
    clearInterval(vigilante); clearTimeout(tParcial); tParcial = null;
    if (rec) { rec.onend = null; try { rec.abort(); } catch (e) { } rec = null; }
    if (grabador) detenerLocal();
    if (flujoPestana) { flujoPestana.getTracks().forEach(t => t.stop()); flujoPestana = null; }
    if (ctxAudio) { ctxAudio.close().catch(() => {}); ctxAudio = null; }
    pistaVoz = null;
    ocultarSubtitulo();
    if (!silencio) aviso("Subtítulos generados: apagados", 1200);
  }
  const alternarVoz = () => {
    if (vozActiva && !modoVoces && !modoCorrido) return desactivarVoz();
    if (vozActiva) desactivarVoz(true);
    activarVoz(null, false, false);
  };
  const alternarCorrido = () => {
    if (vozActiva && modoCorrido) return desactivarVoz();
    if (vozActiva) desactivarVoz(true);
    activarVoz(null, false, true);
  };
  const alternarVoces = () => {
    if (vozActiva && modoVoces) return desactivarVoz();
    if (vozActiva) desactivarVoz(true);
    activarVoz(null, true, false);
  };

  async function vozDesdePestana(streamId) {
    try {
      const flujo = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } }, video: false });
      if (vozActiva) desactivarVoz(true);
      activarVoz(flujo, ultimoModoVoces);
    } catch (e) { aviso("⚠️ No se pudo capturar el audio de la pestaña: " + e.message, 6000); }
  }

  // =============================================================== interfaz (bolita)
  const raiz = document.createElement("div");
  raiz.id = "tf-raiz";
  const sombra = raiz.attachShadow({ mode: "open" });
  // icono principal (negro) y de traducir (azul): diseño propio "A / 文"
  const ICONO = (t, fondoTarjeta = "#111") => `<svg viewBox="0 0 64 64" width="${t}" height="${t}" aria-hidden="true">
      <rect x="27" y="9" width="28" height="28" rx="5" fill="#fff"/>
      <path d="M41 13.5v3.5M33.5 18.5h15M44.8 18.8c-1.6 6.6-5.2 11.3-10.8 14.2M37.2 21.6c1.8 5 5.2 9 11.2 11.6" stroke="${fondoTarjeta}" stroke-width="2.6" fill="none" stroke-linecap="round"/>
      <rect x="9.5" y="25.5" width="29" height="29" rx="5.5" fill="${fondoTarjeta}" stroke="#fff" stroke-width="2.6"/>
      <path d="M17 48.5 24 31.5l7 17M19.6 42.4h8.8" stroke="#fff" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
  const opcionesIdioma = (lista, actual) => lista.map(([v, n]) => `<option value="${v}" ${v === actual ? "selected" : ""}>${n}</option>`).join("");
  const IDIOMAS_VOZ = [["en-US", "Inglés"], ["es-ES", "Español"], ["pt-BR", "Portugués"], ["fr-FR", "Francés"], ["it-IT", "Italiano"],
    ["de-DE", "Alemán"], ["ja-JP", "Japonés"], ["ko-KR", "Coreano"], ["zh-CN", "Chino"], ["ru-RU", "Ruso"]];
  ponerHTML(sombra, `<style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Segoe UI", system-ui, -apple-system, sans-serif; }
    .zona { position: fixed; z-index: 2147483647; width: 40px; height: 40px; touch-action: none; user-select: none; }
    .bolita { width: 40px; height: 40px; border-radius: 50%; background: #111; display: grid; place-items: center; cursor: pointer; position: relative;
      box-shadow: 0 3px 10px rgba(0,0,0,.35), 0 0 0 2px rgba(255,255,255,.9); transition: transform .15s; }
    .bolita:hover { transform: scale(1.07); }
    .bolita.arrastrando { cursor: grabbing; transform: scale(1.12); }
    .zona.abierta .bolita { box-shadow: 0 3px 10px rgba(0,0,0,.35), 0 0 0 2px #fff, 0 0 0 4px #1a73e8; }
    .bolita .anillo { position: absolute; inset: -4px; border-radius: 50%; border: 2.5px solid transparent; border-top-color: #1a73e8; border-right-color: #1a73e8; display: none; animation: g .9s linear infinite; }
    .bolita.cargando .anillo { display: block; }
    @keyframes g { to { transform: rotate(360deg); } }
    .bolita .punto { position: absolute; right: -1px; top: -1px; width: 11px; height: 11px; border-radius: 50%; background: #22c55e; border: 2px solid #fff; display: none; }
    .bolita.algo .punto { display: block; }

    .opciones { position: absolute; bottom: 50px; left: 2px; display: flex; flex-direction: column; gap: 9px; opacity: 0; pointer-events: none;
      transform: translateY(10px) scale(.96); transform-origin: bottom center; transition: .18s ease; }
    .zona.abajo .opciones { bottom: auto; top: 50px; transform: translateY(-10px) scale(.96); transform-origin: top center; }
    .zona.abierta .opciones { opacity: 1; pointer-events: auto; transform: none; }
    .op { position: relative; width: 36px; height: 36px; }
    .op button { width: 36px; height: 36px; border-radius: 50%; border: 0; background: #fff; color: #111; display: grid; place-items: center;
      font-size: 17px; cursor: pointer; box-shadow: 0 3px 10px rgba(0,0,0,.28); transition: transform .12s; padding: 0; }
    .op button:hover { transform: scale(1.08); }
    .op.traducir button { background: #1a73e8; }
    .op.on button { box-shadow: 0 0 0 2.5px #fff, 0 0 0 5px #22c55e, 0 3px 10px rgba(0,0,0,.28); }
    .op .etq { position: absolute; top: 50%; right: 44px; transform: translateY(-50%); white-space: nowrap; background: #fff; color: #111;
      font-size: 12.5px; font-weight: 600; padding: 5px 10px; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,.25); cursor: pointer; }
    .zona.izq .op .etq { right: auto; left: 44px; }
    .op .etq small { display: block; font-weight: 500; color: #16a34a; font-size: 11px; }
    .op:not(.on) .etq small { display: none; }

    .selector { position: absolute; top: 50%; right: 44px; transform: translateY(-50%); background: #fff; color: #111; border-radius: 12px; padding: 10px 12px;
      box-shadow: 0 6px 20px rgba(0,0,0,.3); display: none; width: 190px; text-align: center; z-index: 2; }
    .zona.izq .selector { right: auto; left: 44px; }
    .op.eligiendo .selector { display: block; }
    .op.eligiendo .etq { display: none; }
    .selector .st { font-size: 12.5px; font-weight: 600; margin-bottom: 8px; }
    .selector .cnt { display: flex; align-items: center; justify-content: center; gap: 14px; }
    .selector .cnt b { font-size: 22px; min-width: 22px; }
    .selector .mm { width: 32px; height: 32px; border-radius: 50%; border: 1px solid #ddd; background: #f6f6f6; font-size: 18px; cursor: pointer; display: grid; place-items: center; box-shadow: none; }
    .selector .ir { margin-top: 10px; width: 100%; height: auto; border: 0; border-radius: 8px; padding: 7px; background: #1a73e8; color: #fff; font-weight: 600; cursor: pointer; }
    .aviso { position: absolute; right: 50px; top: 50%; transform: translateY(-50%); width: max-content; max-width: 290px; background: #111; color: #fff;
      font-size: 13px; line-height: 1.35; padding: 8px 12px; border-radius: 10px; box-shadow: 0 4px 14px rgba(0,0,0,.3); opacity: 0; pointer-events: none; transition: opacity .2s; }
    .zona.izq .aviso { right: auto; left: 50px; }
    .zona.abierta .aviso { top: auto; bottom: 0; transform: none; }
    .aviso.ver { opacity: 1; pointer-events: auto; }
    .aviso button { margin-top: 6px; background: #fff; color: #111; border: 0; border-radius: 7px; padding: 5px 10px; font-weight: 600; cursor: pointer; font-size: 12px; }

    .menu { position: absolute; right: 50px; bottom: 0; width: 280px; max-height: 80vh; overflow: auto; background: #fff; color: #111; border-radius: 14px;
      padding: 14px; box-shadow: 0 8px 30px rgba(0,0,0,.3); display: none; font-size: 13px; }
    .zona.izq .menu { right: auto; left: 50px; }
    .zona.abajo .menu { bottom: auto; top: 0; }
    .menu.ver { display: block; }
    .menu h4 { margin: 0 0 8px; font-size: 14px; display: flex; align-items: center; gap: 8px; }
    .menu h4 .x { margin-left: auto; cursor: pointer; color: #888; font-size: 16px; }
    .menu label { display: block; margin: 8px 0 3px; color: #555; font-size: 12px; }
    .menu select { width: 100%; padding: 6px 8px; border: 1px solid #ddd; border-radius: 8px; font-size: 13px; background: #fff; color: #111; }
    .menu .fila { display: flex; align-items: center; gap: 8px; margin: 9px 0 0; color: #111; font-size: 13px; cursor: pointer; }
    .menu .btn { display: block; width: 100%; border: 0; border-radius: 8px; background: #f2f2f2; color: #111; padding: 8px; margin-top: 8px; font-weight: 600; font-size: 12.5px; cursor: pointer; text-align: left; }
    .menu .pie { margin-top: 10px; color: #888; font-size: 11px; line-height: 1.45; }
    .menu a { color: #1a73e8; cursor: pointer; }
  </style>
  <div class="zona" id="zona">
    <div class="opciones" id="opciones">
      <div class="op traducir" id="op-pagina"><button title="Alt+T">${ICONO(22, "#1a73e8")}</button><span class="etq">Traducir página<small>Activo · clic para ver original</small></span></div>
      <div class="op" id="op-img"><button title="Alt+I">✋</button><span class="etq">Traducir imágenes<small>Activo · desliza la página</small></span></div>
      <div class="op" id="op-video"><button>🎬</button><span class="etq">Video con subtítulos<small>Activo</small></span></div>
      <div class="op" id="op-voz"><button title="Alt+V: escuchar toda la pestaña">🎤</button><span class="etq">Video sin subtítulos<small>Escuchando el audio…</small></span></div>
      <div class="op" id="op-corrido"><button>💬</button><span class="etq">Video corrido (1 línea)<small>Escuchando el audio…</small></span></div>
      <div class="op" id="op-voces"><button>👥</button><span class="etq">Varias voces<small>Separando P1, P2…</small></span>
        <div class="selector" id="sel-voces">
          <div class="st">¿Cuántas personas hablan?</div>
          <div class="cnt"><button class="mm" data-n="-1">−</button><b id="sel-n">2</b><button class="mm" data-n="1">+</button></div>
          <button class="ir" id="sel-ir">Empezar</button>
        </div>
      </div>
      <div class="op" id="op-conf"><button>⚙️</button><span class="etq">Configuración</span></div>
    </div>
    <div class="bolita" id="bolita" title="Traductor Flotante (clic: opciones · arrastrar: mover)">${ICONO(24)}<span class="anillo"></span><span class="punto"></span></div>
    <div class="aviso" id="aviso"></div>
    <div class="menu" id="menu">
      <h4>${ICONO(20).replace("<svg", '<svg style="background:#111;border-radius:6px;padding:2px"')} Configuración <span class="x" id="m-cerrar">✕</span></h4>
      <label>Traducir al</label>
      <select id="m-idioma">${opcionesIdioma(IDIOMAS, conf.idioma)}</select>
      <label>Idioma del texto en las imágenes</label>
      <select id="m-ocr">${opcionesIdioma(IDIOMAS_OCR, conf.idiomaOCR)}</select>
      <label>Idioma del audio (videos sin subtítulos)</label>
      <select id="m-voz">${opcionesIdioma(IDIOMAS_VOZ, conf.idiomaVoz)}</select>
      <label>Motor de voz (videos sin subtítulos)</label>
      <select id="m-motorvoz">
        <option value="chrome">Chrome (rápido, sin instalar nada)</option>
        <option value="local">Servidor local (WhisperLiveKit: puntuación real y hablantes)</option>
      </select>
      <label>Estilo de subtítulos (videos sin subtítulos)</label>
      <select id="m-estilo">
        <option value="ordenado">Ordenado: frases completas (como YouTube)</option>
        <option value="inmediato">Inmediato: palabra por palabra</option>
      </select>
      <label>Personas en “Varias voces”</label>
      <select id="m-nvoces"><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option><option value="6">6</option></select>
      <label>Motor de traducción</label>
      <select id="m-motor">
        <option value="auto">Automático (Chrome local, si no Google)</option>
        <option value="chrome">Solo Chrome (privado, sin internet)</option>
        <option value="google">Solo Google</option>
      </select>
      <div class="fila"><input type="checkbox" id="m-original"> <span>Mostrar también el original en los subtítulos</span></div>
      <div class="fila"><input type="checkbox" id="m-siempre"> <span>Traducir siempre <b>${HOST.replace(/^www\./, "")}</b></span></div>
      <button class="btn" data-accion="subs-chrome">🎧 Subtitulado instantáneo de Chrome (Netflix y sitios protegidos)</button>
      <button class="btn" data-accion="ocultar">🙈 Ocultar la bolita en este sitio</button>
      <div class="pie">Clic en la bolita: abrir/cerrar opciones · Arrástrala para moverla<br>
        Atajos: Alt+T página · Alt+I imágenes · Alt+V escuchar pestaña · <a data-accion="atajos">cambiar</a><br>
        Clic derecho: traducir selección o una imagen.</div>
    </div>
  </div>`);
  document.documentElement.appendChild(raiz);

  const $ = id => sombra.getElementById(id);
  const zona = $("zona"), bolita = $("bolita"), menu = $("menu"), cajaAviso = $("aviso");
  const opPagina = $("op-pagina"), opImg = $("op-img"), opVideo = $("op-video"), opVoz = $("op-voz"), opVoces = $("op-voces"), opCorrido = $("op-corrido");

  let tAviso = null;
  function aviso(html, ms = 2000, interactivo = false) {
    ponerHTML(cajaAviso, html);
    cajaAviso.classList.add("ver");
    clearTimeout(tAviso);
    tAviso = setTimeout(() => cajaAviso.classList.remove("ver"), ms);
    if (interactivo) cajaAviso.onmouseenter = () => clearTimeout(tAviso);
  }
  function estadoCarga() { bolita.classList.toggle("cargando", enCurso > 0 || procesandoImg); }
  function actualizarEstado() {
    opPagina.classList.toggle("on", paginaActiva);
    opImg.classList.toggle("on", imagenesActivo);
    opVideo.classList.toggle("on", videoActivo);
    opVoz.classList.toggle("on", vozActiva && !modoVoces && !modoCorrido);
    opCorrido.classList.toggle("on", vozActiva && modoCorrido);
    opVoces.classList.toggle("on", vozActiva && modoVoces);
    bolita.classList.toggle("algo", paginaActiva || imagenesActivo || videoActivo || vozActiva);
  }

  const abrirOpciones = abrir => {
    zona.classList.toggle("abierta", abrir);
    if (!abrir) { menu.classList.remove("ver"); opVoces.classList.remove("eligiendo"); }
  };

  // --- posición y arrastre
  let pos = null;
  function colocar(x, y) {
    x = Math.min(Math.max(8, x), innerWidth - 48);
    y = Math.min(Math.max(8, y), innerHeight - 48);
    pos = { x, y };
    zona.style.left = x + "px"; zona.style.top = y + "px";
    zona.classList.toggle("izq", x < innerWidth / 2);
    zona.classList.toggle("abajo", y < 250);
  }
  addEventListener("resize", () => pos && colocar(pos.x, pos.y));

  let arrastre = null;
  bolita.addEventListener("pointerdown", e => {
    if (e.button !== 0 || !pos) return;
    bolita.setPointerCapture(e.pointerId);
    arrastre = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, x0: e.clientX, y0: e.clientY, movio: false };
  });
  bolita.addEventListener("pointermove", e => {
    if (!arrastre) return;
    if (!arrastre.movio && Math.hypot(e.clientX - arrastre.x0, e.clientY - arrastre.y0) < 6) return;
    arrastre.movio = true;
    bolita.classList.add("arrastrando");
    colocar(e.clientX - arrastre.dx, e.clientY - arrastre.dy);
  });
  bolita.addEventListener("pointerup", () => {
    if (!arrastre) return;
    const movio = arrastre.movio;
    arrastre = null;
    bolita.classList.remove("arrastrando");
    if (movio) {
      chrome.storage.local.get("posiciones", d => {
        const p = d.posiciones || {};
        p[HOST] = { x: pos.x / innerWidth, y: pos.y / innerHeight };
        chrome.storage.local.set({ posiciones: p });
      });
    } else {
      abrirOpciones(!zona.classList.contains("abierta"));   // un clic: solo despliega el menú
    }
  });

  // --- opciones (botón o etiqueta)
  const alClic = (op, fn, cerrar = true) => op.addEventListener("click", () => { fn(); if (cerrar) setTimeout(() => abrirOpciones(false), 350); });
  alClic(opPagina, alternarPagina);
  alClic(opImg, alternarImagenes);
  alClic(opVideo, alternarVideo);
  alClic(opVoz, alternarVoz);
  alClic(opCorrido, alternarCorrido);
  // Varias voces: primero preguntar cuántas personas hablan
  const selN = $("sel-n");
  opVoces.querySelector(":scope > button").addEventListener("click", e => { e.stopPropagation(); clicVoces(); });
  opVoces.querySelector(".etq").addEventListener("click", e => { e.stopPropagation(); clicVoces(); });
  function clicVoces() {
    if (vozActiva && modoVoces) { desactivarVoz(); setTimeout(() => abrirOpciones(false), 350); return; }
    if (usarLocal()) {                // el motor local detecta solo cuántas personas hablan
      if (vozActiva) desactivarVoz(true);
      activarVoz(null, true); setTimeout(() => abrirOpciones(false), 350); return;
    }
    selN.textContent = conf.numVoces;
    opVoces.classList.toggle("eligiendo");
  }
  $("sel-voces").addEventListener("click", e => {
    e.stopPropagation();
    const b = e.target.closest("[data-n]");
    if (b) { conf.numVoces = Math.min(6, Math.max(2, conf.numVoces + Number(b.dataset.n))); selN.textContent = conf.numVoces; }
  });
  $("sel-ir").addEventListener("click", e => {
    e.stopPropagation();
    guardarConf(); $("m-nvoces").value = conf.numVoces;
    opVoces.classList.remove("eligiendo");
    if (vozActiva) desactivarVoz(true);
    activarVoz(null, true);
    setTimeout(() => abrirOpciones(false), 350);
  });
  alClic($("op-conf"), () => menu.classList.toggle("ver"), false);
  $("m-cerrar").addEventListener("click", () => menu.classList.remove("ver"));

  sombra.addEventListener("click", e => {
    const a = e.target.closest("[data-accion]");
    if (!a) return;
    const acc = a.dataset.accion;
    if (acc === "subs-chrome") enviar({ tipo: "abrir-subtitulos-chrome" });
    if (acc === "atajos") enviar({ tipo: "abrir-atajos" });
    if (acc === "ocultar") {
      if (!conf.ocultos.includes(HOST)) conf.ocultos.push(HOST);
      guardarConf(); mostrarBolita(false);
      alert("La bolita se ocultó en este sitio. Para volver a verla, haz clic en el icono de Traductor Flotante en la barra de Chrome.");
    }
  });
  document.addEventListener("pointerdown", e => { if (!e.composedPath().includes(raiz)) abrirOpciones(false); });

  $("m-idioma").addEventListener("change", e => {
    conf.idioma = e.target.value; guardarConf();
    if (paginaActiva) { restaurarPagina(); traducirPagina(); }
    if (imagenesActivo) { quitarTodasLasCapas(); document.querySelectorAll("img").forEach(i => estadoImg.delete(i)); desactivarImagenes(); activarImagenes(); }
    reiniciarVideo();
  });
  $("m-ocr").addEventListener("change", e => {
    conf.idiomaOCR = e.target.value; guardarConf(); resultadosOCR.clear();
    if (imagenesActivo) { quitarTodasLasCapas(); document.querySelectorAll("img").forEach(i => estadoImg.delete(i)); desactivarImagenes(); activarImagenes(); }
    if (conf.idiomaOCR !== "eng") aviso("La primera vez se descargan los datos de ese idioma (unos MB).", 3500);
  });
  $("m-voz").addEventListener("change", e => { conf.idiomaVoz = e.target.value; guardarConf(); if (vozActiva) { const v = modoVoces; desactivarVoz(true); activarVoz(null, v); } });
  $("m-motor").addEventListener("change", e => { conf.motor = e.target.value; chromeDeshabilitado = false; cache.clear(); guardarConf(); });
  $("m-motorvoz").addEventListener("change", e => {
    conf.motorVoz = e.target.value; guardarConf();
    if (vozActiva) { const v = modoVoces, c = modoCorrido; desactivarVoz(true); activarVoz(null, v, c); }
    if (conf.motorVoz === "local") aviso("Motor local: ejecuta <b>Iniciar_Subtitulos.bat</b> (Música › SubtitulosIA) antes de usar 🎤 o 👥.", 5000, true);
  });
  $("m-estilo").addEventListener("change", e => { conf.estiloSubs = e.target.value; guardarConf(); });
  $("m-nvoces").addEventListener("change", e => { conf.numVoces = Number(e.target.value); guardarConf(); if (vozActiva && modoVoces) { desactivarVoz(true); activarVoz(null, true); } });
  $("m-original").addEventListener("change", e => { conf.verOriginal = e.target.checked; guardarConf(); });
  $("m-siempre").addEventListener("change", e => {
    conf.siempre = conf.siempre.filter(h => h !== HOST);
    if (e.target.checked) { conf.siempre.push(HOST); if (!paginaActiva) traducirPagina(); }
    guardarConf();
  });

  function mostrarBolita(ver) { zona.style.display = ver ? "block" : "none"; }

  // =============================================================== mensajes del fondo (barra, atajos, menú contextual)
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.tipo === "alternar-bolita") {
      const oculta = zona.style.display === "none";
      if (oculta) { conf.ocultos = conf.ocultos.filter(h => h !== HOST); guardarConf(); }
      mostrarBolita(oculta);
    }
    if (msg.tipo === "alternar-traduccion") alternarPagina();
    if (msg.tipo === "alternar-imagenes") alternarImagenes();
    if (msg.tipo === "voz-pestana" && msg.streamId) vozDesdePestana(msg.streamId);
    if (msg.tipo === "voz-error") aviso("⚠️ " + msg.error, 6000);
    if (msg.tipo === "wlk-datos") procesarWLK(msg.datos);
    if (msg.tipo === "wlk-error") errorLocal(msg.error);
    if (msg.tipo === "traducir-imagen") {
      const img = [...document.images].find(i => (i.currentSrc || i.src) === msg.src);
      if (img) { estadoImg.delete(img); encolarImagen(img, true); aviso("Leyendo la imagen…", 2000); }
    }
    if (msg.tipo === "traducir-seleccion" && msg.texto) {
      traducirLote([msg.texto]).then(([t]) => aviso(`<b>Traducción:</b><br>${t.replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]))}`, 9000, true))
        .catch(e => aviso("⚠️ " + e.message, 4000));
    }
  });

  // =============================================================== inicio
  Promise.all([
    new Promise(r => chrome.storage.sync.get("conf", d => r(d.conf || {}))),
    new Promise(r => chrome.storage.local.get("posiciones", d => r(d.posiciones || {}))),
  ]).then(([c, posiciones]) => {
    conf = { ...CONF_DEF, ...c };
    $("m-idioma").value = conf.idioma; $("m-ocr").value = conf.idiomaOCR; $("m-motor").value = conf.motor;
    $("m-voz").value = conf.idiomaVoz; $("m-original").checked = !!conf.verOriginal;
    $("m-estilo").value = conf.estiloSubs; $("m-motorvoz").value = conf.motorVoz; $("m-nvoces").value = String(conf.numVoces);
    $("m-siempre").checked = conf.siempre.includes(HOST);
    const p = posiciones[HOST];
    colocar(p ? p.x * innerWidth : innerWidth - 64, p ? p.y * innerHeight : innerHeight * 0.7);
    mostrarBolita(!conf.ocultos.includes(HOST));
    if (conf.siempre.includes(HOST)) traducirPagina();
  });
})();
